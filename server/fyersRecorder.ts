import { createRequire } from 'node:module';
import { classifyTickAggressor, quantizePrice } from '../src/quant/orderflow.ts';
import type {
  DomLevel,
  InstrumentSlotKey,
  MarketTick,
  RecorderStatus,
  SmartDomSnapshot,
  TradeSide,
} from '../src/quant/types.ts';
import { contractResolver } from './contractResolver.ts';
import { getOrderFlowDb, isSlotPersisted } from './db.ts';
import type { FyersSession } from './fyersService.ts';

const require = createRequire(import.meta.url);
const fyersSdk = require('fyers-api-v3') as {
  fyersDataSocket: new (
    accessToken: string,
    logPath?: string,
    enableLogging?: boolean
  ) => FyersDataSocketLike;
};

interface FyersDataSocketLike {
  on(event: string, cb: (payload: unknown) => void): void;
  connect(): void;
  subscribe(symbols: string[], isDepth?: boolean): void;
  unsubscribe(symbols: string[], isDepth?: boolean): void;
  autoreconnect(retries?: number): void;
  close(): void;
}

interface FyersRawSymbolPacket {
  type?: string;
  symbol?: string;
  ltp?: number;
  last_traded_qty?: number;
  vol_traded_today?: number;
  last_traded_time?: number;
  exch_feed_time?: number;
  open_price?: number;
  high_price?: number;
  low_price?: number;
  prev_close_price?: number;
  chp?: number;
  bid_price?: number;
  ask_price?: number;
  tot_buy_qty?: number;
  tot_sell_qty?: number;
  oi?: number;
  bids?: Array<{ price: number; volume: number; ord?: number }>;
  asks?: Array<{ price: number; volume: number; ord?: number }>;
  ask?: Array<{ price: number; volume: number; ord?: number }>;
  [key: string]: unknown;
}

interface SlotLiveState {
  lastLtp: number | null;
  lastVolToday: number | null;
  lastSide: TradeSide;
  bestBid: number | null;
  bestAsk: number | null;
  prevClose: number;
  changePct: number;
  dayHigh: number;
  dayLow: number;
  dayVolume: number;
  oi: number;
  totalBidQty: number;
  totalAskQty: number;
  dom: SmartDomSnapshot | null;
  ephemeralTicks: MarketTick[]; // Used ONLY for live-only MCX slots (never saved to SQLite)
}

type LiveListener = (event: {
  slotKey: InstrumentSlotKey;
  tick?: MarketTick;
  dom?: SmartDomSnapshot;
}) => void;

type StatusListener = (status: RecorderStatus) => void;

const PERSISTED_SLOTS: InstrumentSlotKey[] = ['NIFTY_FUT', 'BANKNIFTY_FUT'];
const MAX_EPHEMERAL_TICKS = 4000;

export class FyersBackgroundRecorder {
  private socket: FyersDataSocketLike | null = null;
  private activeSession: FyersSession | null = null;
  private running = false;
  private manuallyStopped = false;
  private wsConnected = false;
  private startedAt: number | null = null;
  private lastTickAt: number | null = null;
  private lastError: string | null = null;
  private tickSeq = 1;

  private activeMcxDemand = new Set<InstrumentSlotKey>();
  private subscribedTickers = new Set<string>();
  private slotStates = new Map<InstrumentSlotKey, SlotLiveState>();
  private sessionCounts = { NIFTY_FUT: 0, BANKNIFTY_FUT: 0 };

  private liveListeners = new Set<LiveListener>();
  private statusListeners = new Set<StatusListener>();

  private getOrCreateState(slotKey: InstrumentSlotKey): SlotLiveState {
    let st = this.slotStates.get(slotKey);
    if (!st) {
      st = {
        lastLtp: null,
        lastVolToday: null,
        lastSide: 'buy',
        bestBid: null,
        bestAsk: null,
        prevClose: 0,
        changePct: 0,
        dayHigh: 0,
        dayLow: 0,
        dayVolume: 0,
        oi: 0,
        totalBidQty: 0,
        totalAskQty: 0,
        dom: null,
        ephemeralTicks: [],
      };
      this.slotStates.set(slotKey, st);
    }
    return st;
  }

  onLive(listener: LiveListener): () => void {
    this.liveListeners.add(listener);
    return () => this.liveListeners.delete(listener);
  }

  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private emitStatus() {
    const snap = this.getStatus();
    for (const cb of this.statusListeners) {
      cb(snap);
    }
  }

  /**
   * Called once FYERS authentication succeeds. Immediately starts the persistent
   * background WebSocket recorder for NIFTY & BANKNIFTY current-month futures.
   */
  startWithSession(session: FyersSession): void {
    this.activeSession = session;
    this.manuallyStopped = false;
    this.lastError = null;
    this.connectSocket();
  }

  startManual(): void {
    if (!this.activeSession) {
      throw new Error('Authenticate with FYERS API v3 first to start background recording.');
    }
    this.manuallyStopped = false;
    this.lastError = null;
    this.connectSocket();
  }

  stopManual(): void {
    this.manuallyStopped = true;
    this.running = false;
    this.wsConnected = false;
    this.subscribedTickers.clear();
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // Ignore close error
      }
      this.socket = null;
    }
    getOrderFlowDb().flushNow();
    this.emitStatus();
  }

  disconnectSession(): void {
    this.stopManual();
    this.activeSession = null;
    this.manuallyStopped = false;
    this.startedAt = null;
    this.sessionCounts = { NIFTY_FUT: 0, BANKNIFTY_FUT: 0 };
    this.emitStatus();
  }

  /**
   * Ensure an active on-demand live-only MCX slot is subscribed when a dashboard client views it.
   */
  requestMcxLiveSlot(slotKey: InstrumentSlotKey): void {
    const slot = contractResolver.getSlot(slotKey);
    if (slot.provider !== 'fyers-mcx') return;
    this.activeMcxDemand.add(slotKey);
    if (this.socket && this.wsConnected && !this.subscribedTickers.has(slot.symbol)) {
      try {
        this.socket.subscribe([slot.symbol], false);
        this.socket.subscribe([slot.symbol], true);
        this.subscribedTickers.add(slot.symbol);
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : 'MCX subscribe error';
      }
    }
  }

  private connectSocket(): void {
    if (!this.activeSession) return;
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // Ignore
      }
      this.socket = null;
    }

    const tokenStr = `${this.activeSession.appId}:${this.activeSession.accessToken}`;
    this.running = true;
    this.startedAt = this.startedAt ?? Date.now();
    this.subscribedTickers.clear();

    try {
      const skt = new fyersSdk.fyersDataSocket(tokenStr, '', false);
      this.socket = skt;

      skt.on('connect', () => {
        this.wsConnected = true;
        this.lastError = null;

        const targets = new Set<string>();
        for (const key of PERSISTED_SLOTS) {
          targets.add(contractResolver.getSlot(key).symbol);
        }
        for (const mcxKey of this.activeMcxDemand) {
          targets.add(contractResolver.getSlot(mcxKey).symbol);
        }

        const list = Array.from(targets);
        if (list.length > 0) {
          skt.subscribe(list, false); // SymbolUpdate (LTP, vol_traded_today, last_traded_qty, L1 bid/ask)
          skt.subscribe(list, true);  // DepthUpdate (5-level bids & asks)
          for (const sym of list) this.subscribedTickers.add(sym);
        }
        try {
          skt.autoreconnect(20);
        } catch {
          // Optional autoreconnect method
        }
        this.emitStatus();
      });

      skt.on('message', (raw: unknown) => {
        if (!this.running) return;
        this.handleRawMessage(raw);
      });

      skt.on('error', (err: unknown) => {
        this.lastError =
          err instanceof Error
            ? err.message
            : typeof err === 'object' && err !== null && 'message' in err
            ? String((err as { message: unknown }).message)
            : 'FYERS WebSocket error';
        this.emitStatus();
      });

      skt.on('close', () => {
        this.wsConnected = false;
        this.emitStatus();
      });

      skt.connect();
      this.emitStatus();
    } catch (err) {
      this.running = false;
      this.wsConnected = false;
      this.lastError = err instanceof Error ? err.message : 'Unable to start FYERS DataSocket.';
      this.emitStatus();
    }
  }

  private handleRawMessage(raw: unknown): void {
    const packets = Array.isArray(raw) ? raw : [raw];
    for (const item of packets) {
      if (!item || typeof item !== 'object') continue;
      const pkt = item as FyersRawSymbolPacket;
      const ticker = typeof pkt.symbol === 'string' ? pkt.symbol.trim() : '';
      if (!ticker) continue;

      const slot = contractResolver.findSlotByTicker(ticker);
      if (!slot) continue;

      const state = this.getOrCreateState(slot.slotKey);
      const nowMs = Date.now();

      // Update quote & depth fields if present
      if (typeof pkt.bid_price === 'number' && pkt.bid_price > 0) state.bestBid = pkt.bid_price;
      if (typeof pkt.ask_price === 'number' && pkt.ask_price > 0) state.bestAsk = pkt.ask_price;
      if (typeof pkt.prev_close_price === 'number' && pkt.prev_close_price > 0) state.prevClose = pkt.prev_close_price;
      if (typeof pkt.chp === 'number') state.changePct = pkt.chp;
      if (typeof pkt.high_price === 'number' && pkt.high_price > 0) state.dayHigh = pkt.high_price;
      if (typeof pkt.low_price === 'number' && pkt.low_price > 0) state.dayLow = pkt.low_price;
      if (typeof pkt.tot_buy_qty === 'number') state.totalBidQty = pkt.tot_buy_qty;
      if (typeof pkt.tot_sell_qty === 'number') state.totalAskQty = pkt.tot_sell_qty;
      if (typeof pkt.oi === 'number') state.oi = pkt.oi;

      // 1. Handle 5-Level DepthUpdate packet (either arrays or flattened bid_price1..5 / ask_price1..5)
      const parsedBids: Array<{ price: number; volume: number; ord: number }> = [];
      const parsedAsks: Array<{ price: number; volume: number; ord: number }> = [];

      if (Array.isArray(pkt.bids)) {
        for (const b of pkt.bids) {
          if (b && Number(b.price) > 0) {
            parsedBids.push({ price: Number(b.price), volume: Number(b.volume || 0), ord: Number(b.ord || 0) });
          }
        }
      }
      const askArr = Array.isArray(pkt.asks) ? pkt.asks : Array.isArray(pkt.ask) ? pkt.ask : null;
      if (askArr) {
        for (const a of askArr) {
          if (a && Number(a.price) > 0) {
            parsedAsks.push({ price: Number(a.price), volume: Number(a.volume || 0), ord: Number(a.ord || 0) });
          }
        }
      }

      if (parsedBids.length === 0 && typeof pkt.bid_price1 === 'number') {
        for (let i = 1; i <= 5; i++) {
          const bp = Number(pkt[`bid_price${i}`] ?? 0);
          const bs = Number(pkt[`bid_size${i}`] ?? 0);
          const bo = Number(pkt[`bid_order${i}`] ?? 0);
          if (bp > 0) parsedBids.push({ price: bp, volume: bs, ord: bo });

          const ap = Number(pkt[`ask_price${i}`] ?? 0);
          const asz = Number(pkt[`ask_size${i}`] ?? 0);
          const ao = Number(pkt[`ask_order${i}`] ?? 0);
          if (ap > 0) parsedAsks.push({ price: ap, volume: asz, ord: ao });
        }
      }

      let updatedDom: SmartDomSnapshot | undefined;
      if (parsedBids.length > 0 || parsedAsks.length > 0) {
        parsedAsks.sort((a, b) => b.price - a.price);
        parsedBids.sort((a, b) => b.price - a.price);
        if (parsedBids[0]?.price) state.bestBid = parsedBids[0].price;
        if (parsedAsks[parsedAsks.length - 1]?.price) {
          state.bestAsk = parsedAsks[parsedAsks.length - 1].price;
        }

        const maxQty = Math.max(
          1,
          ...parsedBids.map((b) => b.volume),
          ...parsedAsks.map((a) => a.volume)
        );
        const levels: DomLevel[] = [];
        for (const a of parsedAsks) {
          levels.push({
            price: quantizePrice(a.price, slot.tickSize),
            bidQty: 0,
            bidOrders: 0,
            askQty: a.volume,
            askOrders: a.ord,
            sessionVol: 0,
            sessionDelta: 0,
            recentBidTrades: 0,
            recentAskTrades: 0,
            isWall: a.volume >= maxQty * 0.72,
          });
        }
        for (const b of parsedBids) {
          levels.push({
            price: quantizePrice(b.price, slot.tickSize),
            bidQty: b.volume,
            bidOrders: b.ord,
            askQty: 0,
            askOrders: 0,
            sessionVol: 0,
            sessionDelta: 0,
            recentBidTrades: 0,
            recentAskTrades: 0,
            isWall: b.volume >= maxQty * 0.72,
          });
        }

        updatedDom = {
          slotKey: slot.slotKey,
          symbol: slot.symbol,
          ts: nowMs,
          ltp: state.lastLtp ?? parsedBids[0]?.price ?? parsedAsks[parsedAsks.length - 1]?.price ?? 0,
          prevClose: state.prevClose,
          changePct: state.changePct,
          totalBidQty: state.totalBidQty || parsedBids.reduce((s, r) => s + r.volume, 0),
          totalAskQty: state.totalAskQty || parsedAsks.reduce((s, r) => s + r.volume, 0),
          oi: state.oi,
          dayHigh: state.dayHigh,
          dayLow: state.dayLow,
          dayVolume: state.dayVolume,
          levels,
        };
        state.dom = updatedDom;
      }

      // 2. Handle SymbolUpdate trade print with strict vol_traded_today delta deduplication
      let emittedTick: MarketTick | undefined;
      if (typeof pkt.ltp === 'number' && pkt.ltp > 0) {
        const volToday = typeof pkt.vol_traded_today === 'number' ? pkt.vol_traded_today : null;
        let tradedQty = 0;

        if (volToday !== null) {
          if (state.lastVolToday === null) {
            tradedQty = typeof pkt.last_traded_qty === 'number' && pkt.last_traded_qty > 0 ? pkt.last_traded_qty : 0;
          } else if (volToday > state.lastVolToday) {
            tradedQty = volToday - state.lastVolToday;
          }
          state.lastVolToday = volToday;
          state.dayVolume = volToday;
        } else if (typeof pkt.last_traded_qty === 'number' && pkt.last_traded_qty > 0 && pkt.ltp !== state.lastLtp) {
          tradedQty = pkt.last_traded_qty;
        }

        if (tradedQty > 0) {
          const side = classifyTickAggressor({
            price: pkt.ltp,
            prevPrice: state.lastLtp,
            bestBid: state.bestBid,
            bestAsk: state.bestAsk,
            lastSide: state.lastSide,
          });
          state.lastSide = side;

          const feedSec =
            typeof pkt.last_traded_time === 'number' && pkt.last_traded_time > 1_000_000_000
              ? pkt.last_traded_time
              : typeof pkt.exch_feed_time === 'number' && pkt.exch_feed_time > 1_000_000_000
              ? pkt.exch_feed_time
              : null;
          const tsMs = feedSec ? feedSec * 1000 : nowMs;

          emittedTick = {
            id: `fyers-${slot.slotKey}-${this.tickSeq++}`,
            ts: tsMs,
            price: pkt.ltp,
            qty: tradedQty,
            side,
            oi: state.oi > 0 ? state.oi : undefined,
            contractSymbol: slot.symbol,
          };

          this.lastTickAt = nowMs;

          // Persist ONLY NIFTY_FUT and BANKNIFTY_FUT to SQLite; MCX stays ephemeral in memory!
          if (isSlotPersisted(slot.slotKey)) {
            getOrderFlowDb().enqueueTick(slot.slotKey, slot.symbol, emittedTick);
            this.sessionCounts[slot.slotKey] += 1;
          } else {
            state.ephemeralTicks.push(emittedTick);
            if (state.ephemeralTicks.length > MAX_EPHEMERAL_TICKS) {
              state.ephemeralTicks.splice(0, state.ephemeralTicks.length - MAX_EPHEMERAL_TICKS);
            }
          }
        }

        state.lastLtp = pkt.ltp;
        if (state.dom) {
          state.dom.ltp = pkt.ltp;
          state.dom.dayHigh = state.dayHigh || state.dom.dayHigh;
          state.dom.dayLow = state.dayLow || state.dom.dayLow;
          state.dom.dayVolume = state.dayVolume || state.dom.dayVolume;
        }
      }

      if (emittedTick || updatedDom) {
        for (const listener of this.liveListeners) {
          listener({
            slotKey: slot.slotKey,
            tick: emittedTick,
            dom: updatedDom ?? state.dom ?? undefined,
          });
        }
      }
    }
  }

  getLiveDom(slotKey: InstrumentSlotKey): SmartDomSnapshot | null {
    return this.slotStates.get(slotKey)?.dom ?? null;
  }

  getEphemeralTicks(slotKey: InstrumentSlotKey): MarketTick[] {
    return this.slotStates.get(slotKey)?.ephemeralTicks ?? [];
  }

  getStatus(): RecorderStatus {
    const persistedTotals = getOrderFlowDb().getPersistedTotals();
    return {
      running: this.running,
      manuallyStopped: this.manuallyStopped,
      wsConnected: this.wsConnected,
      startedAt: this.startedAt,
      lastTickAt: this.lastTickAt,
      lastError: this.lastError,
      recordedSymbols: PERSISTED_SLOTS.map((k) => contractResolver.getSlot(k).symbol),
      sessionTickCounts: { ...this.sessionCounts },
      persistedTotals,
    };
  }
}

export const fyersRecorder = new FyersBackgroundRecorder();
