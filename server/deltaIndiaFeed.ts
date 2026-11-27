import crypto from 'node:crypto';
import WebSocket from 'ws';
import { quantizePrice } from '../src/quant/orderflow.ts';
import type {
  DeltaAuthStatus,
  DomLevel,
  InstrumentSlotKey,
  MarketTick,
  SmartDomSnapshot,
  TradeSide,
} from '../src/quant/types.ts';

const DELTA_REST_BASE = 'https://api.india.delta.exchange';
const DELTA_WS_URL = 'wss://socket.india.delta.exchange';
const DELTA_SYMBOLS: Array<'BTCUSD' | 'ETHUSD'> = ['BTCUSD', 'ETHUSD'];
const MAX_BUFFER_TICKS = 4000;

interface DeltaLiveState {
  ticks: MarketTick[];
  dom: SmartDomSnapshot | null;
  ltp: number;
  prevClose: number;
  changePct: number;
  dayHigh: number;
  dayLow: number;
  dayVolume: number;
  oi: number;
}

type DeltaLiveListener = (event: {
  slotKey: 'BTCUSD' | 'ETHUSD';
  tick?: MarketTick;
  dom?: SmartDomSnapshot;
}) => void;

export function signDeltaRequest(
  secret: string,
  method: string,
  timestampSec: string,
  pathWithNoQuery: string,
  queryString = '',
  body = ''
): string {
  const prehash = `${method.toUpperCase()}${timestampSec}${pathWithNoQuery}${queryString}${body}`;
  return crypto.createHmac('sha256', secret.trim()).update(prehash).digest('hex');
}

export class DeltaIndiaFeedManager {
  private ws: WebSocket | null = null;
  private wsConnected = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private lastError: string | null = null;
  private tickSeq = 1;

  // Optional authenticated Delta Exchange India API key/secret (held strictly on server)
  private apiKey: string = (process.env.DELTA_INDIA_API_KEY ?? '').trim();
  private apiSecret: string = (process.env.DELTA_INDIA_API_SECRET ?? '').trim();
  private authenticated = false;
  private accountEmail: string | undefined;

  private states: Record<'BTCUSD' | 'ETHUSD', DeltaLiveState> = {
    BTCUSD: {
      ticks: [],
      dom: null,
      ltp: 0,
      prevClose: 0,
      changePct: 0,
      dayHigh: 0,
      dayLow: 0,
      dayVolume: 0,
      oi: 0,
    },
    ETHUSD: {
      ticks: [],
      dom: null,
      ltp: 0,
      prevClose: 0,
      changePct: 0,
      dayHigh: 0,
      dayLow: 0,
      dayVolume: 0,
      oi: 0,
    },
  };

  private listeners = new Set<DeltaLiveListener>();

  onLive(listener: DeltaLiveListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(): void {
    void this.bootstrapRestSnapshots();
    if (this.apiKey && this.apiSecret) {
      void this.verifyCredentials(this.apiKey, this.apiSecret).catch(() => {});
    }
    this.connectWebSocket();
  }

  async verifyCredentials(
    apiKeyInput: string,
    apiSecretInput: string
  ): Promise<{ email: string }> {
    const key = apiKeyInput.trim() || (process.env.DELTA_INDIA_API_KEY ?? '').trim();
    const secret = apiSecretInput.trim() || (process.env.DELTA_INDIA_API_SECRET ?? '').trim();

    if (!key || !secret) {
      throw new Error('Delta Exchange India API Key and API Secret are required.');
    }

    const ts = String(Math.floor(Date.now() / 1000));
    const pathStr = '/v2/profile';
    const signature = signDeltaRequest(secret, 'GET', ts, pathStr);

    const res = await fetch(`${DELTA_REST_BASE}${pathStr}`, {
      method: 'GET',
      headers: {
        'api-key': key,
        timestamp: ts,
        signature,
        Accept: 'application/json',
        'User-Agent': 'atas-flow-india/1.0',
      },
    });

    const payload = (await res.json().catch(() => null)) as {
      success?: boolean;
      result?: { email?: string; first_name?: string };
      error?: { code?: string; message?: string };
    } | null;

    if (!res.ok || !payload?.success) {
      throw new Error(
        payload?.error?.message ||
          payload?.error?.code ||
          'Delta Exchange India rejected the API Key/Secret signature.'
      );
    }

    this.apiKey = key;
    this.apiSecret = secret;
    this.authenticated = true;
    this.accountEmail = payload.result?.email || payload.result?.first_name || 'Verified Account';
    this.sendSocketAuthIfReady();
    return { email: this.accountEmail };
  }

  disconnectAuth(): void {
    this.apiKey = '';
    this.apiSecret = '';
    this.authenticated = false;
    this.accountEmail = undefined;
  }

  private sendSocketAuthIfReady(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (!this.apiKey || !this.apiSecret) return;
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = signDeltaRequest(this.apiSecret, 'GET', ts, '/live');
    this.ws.send(
      JSON.stringify({
        type: 'key-auth',
        payload: {
          'api-key': this.apiKey,
          signature,
          timestamp: ts,
        },
      })
    );
  }

  private async bootstrapRestSnapshots(): Promise<void> {
    for (const symbol of DELTA_SYMBOLS) {
      try {
        const [tradesRes, bookRes, tickerRes] = await Promise.all([
          fetch(`${DELTA_REST_BASE}/v2/trades/${symbol}`),
          fetch(`${DELTA_REST_BASE}/v2/l2orderbook/${symbol}`),
          fetch(`${DELTA_REST_BASE}/v2/tickers/${symbol}`),
        ]);

        const state = this.states[symbol];

        if (tickerRes.ok) {
          const tj = (await tickerRes.json()) as {
            result?: {
              close?: number;
              open?: number;
              high?: number;
              low?: number;
              volume?: number;
              oi?: string | number;
              mark_price?: string | number;
            };
          };
          const r = tj.result;
          if (r) {
            state.ltp = Number(r.close ?? r.mark_price ?? state.ltp) || state.ltp;
            state.prevClose = Number(r.open ?? state.prevClose) || state.prevClose;
            state.dayHigh = Number(r.high ?? state.dayHigh) || state.dayHigh;
            state.dayLow = Number(r.low ?? state.dayLow) || state.dayLow;
            state.dayVolume = Number(r.volume ?? state.dayVolume) || state.dayVolume;
            state.oi = Number(r.oi ?? state.oi) || state.oi;
            if (state.prevClose > 0 && state.ltp > 0) {
              state.changePct = ((state.ltp - state.prevClose) / state.prevClose) * 100;
            }
          }
        }

        if (tradesRes.ok) {
          const trj = (await tradesRes.json()) as {
            result?: Array<{
              price: string | number;
              size: number;
              buyer_role?: string;
              seller_role?: string;
              timestamp?: number;
            }>;
          };
          if (Array.isArray(trj.result) && trj.result.length > 0) {
            const parsed: MarketTick[] = [];
            for (const row of trj.result) {
              const price = Number(row.price);
              const qty = Number(row.size);
              if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0) continue;
              const rawTs = Number(row.timestamp ?? Date.now() * 1000);
              const tsMs = rawTs > 1e14 ? Math.floor(rawTs / 1000) : rawTs > 1e11 ? rawTs : rawTs * 1000;
              const side: TradeSide =
                row.buyer_role === 'taker' || row.seller_role === 'maker' ? 'buy' : 'sell';
              parsed.push({
                id: `delta-rest-${symbol}-${this.tickSeq++}`,
                ts: tsMs,
                price,
                qty,
                side,
                contractSymbol: symbol,
              });
            }
            parsed.sort((a, b) => a.ts - b.ts);
            if (parsed.length > 0) {
              state.ticks = parsed.slice(-MAX_BUFFER_TICKS);
              state.ltp = parsed[parsed.length - 1].price;
            }
          }
        }

        if (bookRes.ok) {
          const bkj = (await bookRes.json()) as {
            result?: {
              buy?: Array<{ price: string | number; size: number }>;
              sell?: Array<{ price: string | number; size: number }>;
            };
          };
          if (bkj.result) {
            this.applyOrderBook(symbol, bkj.result.buy ?? [], bkj.result.sell ?? []);
          }
        }
      } catch (err) {
        this.lastError =
          err instanceof Error ? `Delta REST bootstrap: ${err.message}` : 'Delta REST unreachable';
      }
    }
  }

  private applyOrderBook(
    symbol: 'BTCUSD' | 'ETHUSD',
    rawBids: Array<{ price?: string | number; limit_price?: string | number; size?: number } | [string, string]>,
    rawAsks: Array<{ price?: string | number; limit_price?: string | number; size?: number } | [string, string]>
  ): SmartDomSnapshot {
    const state = this.states[symbol];
    const tickSize = symbol === 'BTCUSD' ? 0.5 : 0.05;

    const extract = (
      arr: Array<{ price?: string | number; limit_price?: string | number; size?: number } | [string, string]>
    ) =>
      arr
        .map((row) => {
          if (Array.isArray(row)) {
            return { price: Number(row[0]), size: Number(row[1]) };
          }
          return {
            price: Number(row.limit_price ?? row.price ?? 0),
            size: Number(row.size ?? 0),
          };
        })
        .filter((r) => Number.isFinite(r.price) && r.price > 0 && Number.isFinite(r.size) && r.size > 0);

    const asks = extract(rawAsks).sort((a, b) => a.price - b.price).slice(0, 10).reverse();
    const bids = extract(rawBids).sort((a, b) => b.price - a.price).slice(0, 10);

    const maxQty = Math.max(1, ...asks.map((a) => a.size), ...bids.map((b) => b.size));
    const levels: DomLevel[] = [];

    for (const a of asks) {
      levels.push({
        price: quantizePrice(a.price, tickSize),
        bidQty: 0,
        bidOrders: 0,
        askQty: a.size,
        askOrders: 0,
        sessionVol: 0,
        sessionDelta: 0,
        recentBidTrades: 0,
        recentAskTrades: 0,
        isWall: a.size >= maxQty * 0.72,
      });
    }
    for (const b of bids) {
      levels.push({
        price: quantizePrice(b.price, tickSize),
        bidQty: b.size,
        bidOrders: 0,
        askQty: 0,
        askOrders: 0,
        sessionVol: 0,
        sessionDelta: 0,
        recentBidTrades: 0,
        recentAskTrades: 0,
        isWall: b.size >= maxQty * 0.72,
      });
    }

    const totalBidQty = bids.reduce((s, r) => s + r.size, 0);
    const totalAskQty = asks.reduce((s, r) => s + r.size, 0);

    const dom: SmartDomSnapshot = {
      slotKey: symbol,
      symbol,
      ts: Date.now(),
      ltp: state.ltp || bids[0]?.price || asks[asks.length - 1]?.price || 0,
      prevClose: state.prevClose,
      changePct: state.changePct,
      totalBidQty,
      totalAskQty,
      oi: state.oi,
      dayHigh: state.dayHigh,
      dayLow: state.dayLow,
      dayVolume: state.dayVolume,
      levels,
    };

    state.dom = dom;
    return dom;
  }

  private connectWebSocket(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    try {
      const ws = new WebSocket(DELTA_WS_URL);
      this.ws = ws;

      ws.on('open', () => {
        this.wsConnected = true;
        this.lastError = null;
        this.sendSocketAuthIfReady();

        ws.send(
          JSON.stringify({
            type: 'subscribe',
            payload: {
              channels: [
                { name: 'all_trades', symbols: DELTA_SYMBOLS },
                { name: 'l2_orderbook', symbols: DELTA_SYMBOLS },
                { name: 'v2/ticker', symbols: DELTA_SYMBOLS },
              ],
            },
          })
        );

        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 25000);
        if (typeof this.heartbeatTimer.unref === 'function') {
          this.heartbeatTimer.unref();
        }
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as {
            type?: string;
            symbol?: string;
            price?: string | number;
            size?: number;
            buyer_role?: string;
            seller_role?: string;
            timestamp?: number;
            buy?: Array<{ limit_price?: string | number; price?: string | number; size?: number }>;
            sell?: Array<{ limit_price?: string | number; price?: string | number; size?: number }>;
            bids?: Array<[string, string]>;
            asks?: Array<[string, string]>;
            close?: number;
            open?: number;
            high?: number;
            low?: number;
            volume?: number;
            oi?: string | number;
          };

          const sym = msg.symbol;
          if (sym !== 'BTCUSD' && sym !== 'ETHUSD') return;
          const state = this.states[sym];

          if (msg.type === 'all_trades' || msg.type === 'all_trades_snapshot') {
            const price = Number(msg.price);
            const qty = Number(msg.size);
            if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0) return;
            const rawTs = Number(msg.timestamp ?? Date.now() * 1000);
            const tsMs = rawTs > 1e14 ? Math.floor(rawTs / 1000) : rawTs > 1e11 ? rawTs : rawTs * 1000;
            const side: TradeSide =
              msg.buyer_role === 'taker' || msg.seller_role === 'maker' ? 'buy' : 'sell';

            const tick: MarketTick = {
              id: `delta-${sym}-${this.tickSeq++}`,
              ts: tsMs,
              price,
              qty,
              side,
              oi: state.oi > 0 ? state.oi : undefined,
              contractSymbol: sym,
            };

            state.ltp = price;
            if (state.prevClose > 0) {
              state.changePct = ((price - state.prevClose) / state.prevClose) * 100;
            }
            if (state.dayHigh > 0) state.dayHigh = Math.max(state.dayHigh, price);
            if (state.dayLow > 0) state.dayLow = Math.min(state.dayLow, price);

            state.ticks.push(tick);
            if (state.ticks.length > MAX_BUFFER_TICKS) {
              state.ticks.splice(0, state.ticks.length - MAX_BUFFER_TICKS);
            }

            if (state.dom) {
              state.dom.ltp = price;
              state.dom.changePct = state.changePct;
            }

            for (const listener of this.listeners) {
              listener({ slotKey: sym, tick, dom: state.dom ?? undefined });
            }
          } else if (msg.type === 'l2_orderbook') {
            const rawBids = msg.buy ?? msg.bids ?? [];
            const rawAsks = msg.sell ?? msg.asks ?? [];
            if (rawBids.length > 0 || rawAsks.length > 0) {
              const dom = this.applyOrderBook(sym, rawBids, rawAsks);
              for (const listener of this.listeners) {
                listener({ slotKey: sym, dom });
              }
            }
          } else if (msg.type === 'v2/ticker') {
            if (typeof msg.close === 'number' && msg.close > 0) state.ltp = msg.close;
            if (typeof msg.open === 'number' && msg.open > 0) state.prevClose = msg.open;
            if (typeof msg.high === 'number' && msg.high > 0) state.dayHigh = msg.high;
            if (typeof msg.low === 'number' && msg.low > 0) state.dayLow = msg.low;
            if (typeof msg.volume === 'number') state.dayVolume = msg.volume;
            if (msg.oi !== undefined) state.oi = Number(msg.oi) || state.oi;
            if (state.prevClose > 0 && state.ltp > 0) {
              state.changePct = ((state.ltp - state.prevClose) / state.prevClose) * 100;
            }
          }
        } catch {
          // Ignore malformed WS frame
        }
      });

      ws.on('error', (err) => {
        this.lastError = err instanceof Error ? err.message : 'Delta India WebSocket error';
      });

      ws.on('close', () => {
        this.wsConnected = false;
        if (this.heartbeatTimer) {
          clearInterval(this.heartbeatTimer);
          this.heartbeatTimer = null;
        }
        this.reconnectTimer = setTimeout(() => this.connectWebSocket(), 3500);
        if (typeof this.reconnectTimer.unref === 'function') {
          this.reconnectTimer.unref();
        }
      });
    } catch (err) {
      this.wsConnected = false;
      this.lastError = err instanceof Error ? err.message : 'Failed to open Delta India WebSocket';
    }
  }

  getLiveTicks(slotKey: InstrumentSlotKey): MarketTick[] {
    if (slotKey === 'BTCUSD' || slotKey === 'ETHUSD') {
      return this.states[slotKey].ticks;
    }
    return [];
  }

  getLiveDom(slotKey: InstrumentSlotKey): SmartDomSnapshot | null {
    if (slotKey === 'BTCUSD' || slotKey === 'ETHUSD') {
      return this.states[slotKey].dom;
    }
    return null;
  }

  getStatus(): DeltaAuthStatus {
    return {
      wsConnected: this.wsConnected,
      authenticated: this.authenticated,
      accountEmail: this.accountEmail,
      hasEnvCredentials: Boolean(
        (process.env.DELTA_INDIA_API_KEY ?? '').trim() &&
          (process.env.DELTA_INDIA_API_SECRET ?? '').trim()
      ),
      lastError: this.lastError,
      liveCounts: {
        BTCUSD: this.states.BTCUSD.ticks.length,
        ETHUSD: this.states.ETHUSD.ticks.length,
      },
    };
  }
}

export const deltaIndiaFeed = new DeltaIndiaFeedManager();
