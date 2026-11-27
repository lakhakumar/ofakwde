import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isValidIsoDate, toIstDateString } from '../src/quant/istTime.ts';
import type { ArkenwellSettings, InstrumentSlotKey, MarketTick } from '../src/quant/types.ts';

export type PersistedSlotKey = 'NIFTY_FUT' | 'BANKNIFTY_FUT';

export function isPersistedSlot(slotKey: string): slotKey is PersistedSlotKey {
  return slotKey === 'NIFTY_FUT' || slotKey === 'BANKNIFTY_FUT';
}

interface PendingTickRow {
  slotKey: PersistedSlotKey;
  contractSymbol: string;
  tradingDateIst: string;
  ts: number;
  price: number;
  qty: number;
  side: 'buy' | 'sell';
  oi: number | null;
}

export class OrderFlowDatabase {
  private db: DatabaseSync;
  private writeQueue: PendingTickRow[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private insertStmt;
  private datesStmt;
  private byDateStmt;
  private latestStmt;
  private beforeStmt;
  private countSlotStmt;
  private getSettingStmt;
  private setSettingStmt;

  constructor(dbFilePath?: string) {
    const targetPath =
      dbFilePath ||
      process.env.SQLITE_DB_PATH ||
      path.resolve(process.cwd(), 'data', 'orderflow.sqlite');

    if (targetPath !== ':memory:') {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    }

    this.db = new DatabaseSync(targetPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS recorded_ticks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slot_key TEXT NOT NULL CHECK(slot_key IN ('NIFTY_FUT', 'BANKNIFTY_FUT')),
        contract_symbol TEXT NOT NULL,
        trading_date_ist TEXT NOT NULL,
        ts INTEGER NOT NULL,
        price REAL NOT NULL,
        qty INTEGER NOT NULL,
        side TEXT NOT NULL CHECK(side IN ('buy', 'sell')),
        oi INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_ticks_slot_date_ts
        ON recorded_ticks (slot_key, trading_date_ist, ts);

      CREATE INDEX IF NOT EXISTS idx_ticks_slot_ts
        ON recorded_ticks (slot_key, ts);

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    this.insertStmt = this.db.prepare(`
      INSERT INTO recorded_ticks
        (slot_key, contract_symbol, trading_date_ist, ts, price, qty, side, oi)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.datesStmt = this.db.prepare(`
      SELECT trading_date_ist AS date_ist, COUNT(*) AS tick_count
      FROM recorded_ticks
      WHERE slot_key = ?
      GROUP BY trading_date_ist
      ORDER BY trading_date_ist DESC
    `);

    this.byDateStmt = this.db.prepare(`
      SELECT id, contract_symbol, ts, price, qty, side, oi
      FROM recorded_ticks
      WHERE slot_key = ? AND trading_date_ist = ?
      ORDER BY ts ASC
      LIMIT ?
    `);

    this.latestStmt = this.db.prepare(`
      SELECT id, contract_symbol, ts, price, qty, side, oi
      FROM recorded_ticks
      WHERE slot_key = ?
      ORDER BY ts DESC
      LIMIT ?
    `);

    this.beforeStmt = this.db.prepare(`
      SELECT id, contract_symbol, ts, price, qty, side, oi
      FROM recorded_ticks
      WHERE slot_key = ? AND ts < ?
      ORDER BY ts DESC
      LIMIT ?
    `);

    this.countSlotStmt = this.db.prepare(`
      SELECT COUNT(*) AS cnt FROM recorded_ticks WHERE slot_key = ?
    `);

    this.getSettingStmt = this.db.prepare(`
      SELECT value FROM app_settings WHERE key = ?
    `);

    this.setSettingStmt = this.db.prepare(`
      INSERT INTO app_settings (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `);

    this.flushTimer = setInterval(() => this.flushNow(), 250);
    if (typeof this.flushTimer.unref === 'function') {
      this.flushTimer.unref();
    }
  }

  /**
   * Queue a real tick for batched WAL insert (strictly NIFTY_FUT and BANKNIFTY_FUT only).
   */
  enqueueTick(slotKey: PersistedSlotKey, contractSymbol: string, tick: MarketTick): void {
    if (!isPersistedSlot(slotKey)) return;
    if (!Number.isFinite(tick.price) || !Number.isFinite(tick.qty) || tick.qty <= 0) return;

    this.writeQueue.push({
      slotKey,
      contractSymbol,
      tradingDateIst: toIstDateString(tick.ts),
      ts: Math.round(tick.ts),
      price: tick.price,
      qty: Math.round(tick.qty),
      side: tick.side,
      oi: typeof tick.oi === 'number' && Number.isFinite(tick.oi) ? Math.round(tick.oi) : null,
    });

    if (this.writeQueue.length >= 200) {
      this.flushNow();
    }
  }

  flushNow(): void {
    if (this.writeQueue.length === 0) return;
    const batch = this.writeQueue.splice(0, this.writeQueue.length);
    try {
      this.db.exec('BEGIN IMMEDIATE');
      for (const row of batch) {
        this.insertStmt.run(
          row.slotKey,
          row.contractSymbol,
          row.tradingDateIst,
          row.ts,
          row.price,
          row.qty,
          row.side,
          row.oi
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      console.error('[SQLite] Failed to flush tick batch:', err);
    }
  }

  getAvailableDates(slotKey: PersistedSlotKey): Array<{ dateIst: string; tickCount: number }> {
    this.flushNow();
    const rows = this.datesStmt.all(slotKey) as Array<{ date_ist: string; tick_count: number }>;
    return rows.map((r) => ({
      dateIst: String(r.date_ist),
      tickCount: Number(r.tick_count),
    }));
  }

  private mapTickRows(
    rows: Array<{
      id: number;
      contract_symbol: string;
      ts: number;
      price: number;
      qty: number;
      side: string;
      oi: number | null;
    }>
  ): MarketTick[] {
    return rows.map((r) => ({
      id: `db-${r.id}`,
      ts: Number(r.ts),
      price: Number(r.price),
      qty: Number(r.qty),
      side: r.side === 'buy' ? 'buy' : 'sell',
      oi: r.oi !== null && r.oi !== undefined ? Number(r.oi) : undefined,
      contractSymbol: String(r.contract_symbol),
    }));
  }

  queryTicksByDate(slotKey: PersistedSlotKey, dateIst: string, limit = 15000): MarketTick[] {
    if (!isValidIsoDate(dateIst)) return [];
    this.flushNow();
    const safeLimit = Math.max(100, Math.min(25000, Math.floor(limit)));
    const rows = this.byDateStmt.all(slotKey, dateIst, safeLimit) as Array<{
      id: number;
      contract_symbol: string;
      ts: number;
      price: number;
      qty: number;
      side: string;
      oi: number | null;
    }>;
    return this.mapTickRows(rows);
  }

  queryLatestTicks(slotKey: PersistedSlotKey, limit = 6000): { ticks: MarketTick[]; hasMore: boolean } {
    this.flushNow();
    const safeLimit = Math.max(100, Math.min(20000, Math.floor(limit)));
    const rows = this.latestStmt.all(slotKey, safeLimit + 1) as Array<{
      id: number;
      contract_symbol: string;
      ts: number;
      price: number;
      qty: number;
      side: string;
      oi: number | null;
    }>;
    const hasMore = rows.length > safeLimit;
    const sliced = hasMore ? rows.slice(0, safeLimit) : rows;
    return {
      ticks: this.mapTickRows(sliced.reverse()),
      hasMore,
    };
  }

  queryTicksBefore(
    slotKey: PersistedSlotKey,
    beforeTs: number,
    limit = 5000
  ): { ticks: MarketTick[]; hasMore: boolean } {
    this.flushNow();
    const safeLimit = Math.max(100, Math.min(15000, Math.floor(limit)));
    const rows = this.beforeStmt.all(slotKey, Math.floor(beforeTs), safeLimit + 1) as Array<{
      id: number;
      contract_symbol: string;
      ts: number;
      price: number;
      qty: number;
      side: string;
      oi: number | null;
    }>;
    const hasMore = rows.length > safeLimit;
    const sliced = hasMore ? rows.slice(0, safeLimit) : rows;
    return {
      ticks: this.mapTickRows(sliced.reverse()),
      hasMore,
    };
  }

  getPersistedTotals(): { NIFTY_FUT: number; BANKNIFTY_FUT: number } {
    this.flushNow();
    const nifty = this.countSlotStmt.get('NIFTY_FUT') as { cnt: number } | undefined;
    const bnf = this.countSlotStmt.get('BANKNIFTY_FUT') as { cnt: number } | undefined;
    return {
      NIFTY_FUT: Number(nifty?.cnt ?? 0),
      BANKNIFTY_FUT: Number(bnf?.cnt ?? 0),
    };
  }

  getSetting(key: string): string | null {
    const row = this.getSettingStmt.get(key) as { value: string } | undefined;
    return row ? String(row.value) : null;
  }

  setSetting(key: string, value: string): void {
    this.setSettingStmt.run(key, value, Date.now());
  }

  getArkenwellSettings(): ArkenwellSettings {
    const savedUrl = this.getSetting('arkenwell_url');
    const savedLayout = this.getSetting('arkenwell_layout');
    const envUrl = (process.env.ARKENWELL_URL ?? '').trim();
    return {
      url: savedUrl !== null ? savedUrl : envUrl,
      layout: savedLayout === 'split' ? 'split' : 'full',
    };
  }

  saveArkenwellSettings(settings: Partial<ArkenwellSettings>): ArkenwellSettings {
    if (typeof settings.url === 'string') {
      const trimmed = settings.url.trim();
      if (trimmed.length > 0) {
        let parsed: URL;
        try {
          parsed = new URL(trimmed);
        } catch {
          throw new Error('Arkenwell URL must be a valid http:// or https:// URL.');
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new Error('Arkenwell URL must use https:// or http:// protocol.');
        }
        this.setSetting('arkenwell_url', parsed.toString());
      } else {
        this.setSetting('arkenwell_url', '');
      }
    }
    if (settings.layout === 'full' || settings.layout === 'split') {
      this.setSetting('arkenwell_layout', settings.layout);
    }
    return this.getArkenwellSettings();
  }

  close(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    this.flushNow();
    this.db.close();
  }
}

let sharedDb: OrderFlowDatabase | null = null;

export function getOrderFlowDb(): OrderFlowDatabase {
  if (!sharedDb) {
    sharedDb = new OrderFlowDatabase();
  }
  return sharedDb;
}

export function isSlotPersisted(slotKey: InstrumentSlotKey): slotKey is PersistedSlotKey {
  return isPersistedSlot(slotKey);
}
