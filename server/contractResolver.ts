import { parseFyersFuturesMasterCsv } from '../src/quant/orderflow.ts';
import {
  DEFAULT_INSTRUMENT_SLOTS,
  type InstrumentSlotConfig,
  type InstrumentSlotKey,
} from '../src/quant/types.ts';

const FYERS_NSE_FO_CSV = 'https://public.fyers.in/sym_details/NSE_FO.csv';
const FYERS_MCX_COM_CSV = 'https://public.fyers.in/sym_details/MCX_COM.csv';
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function buildCalendarFallbackSymbol(
  exchangePrefix: 'NSE' | 'MCX',
  underlying: string,
  monthOffset: number,
  nowMs = Date.now()
): string {
  // Shift to IST calendar
  const ist = new Date(nowMs + 5.5 * 60 * 60 * 1000);
  const dt = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + monthOffset, 15));
  const yy = String(dt.getUTCFullYear()).slice(-2);
  const mon = MONTHS[dt.getUTCMonth()];
  return `${exchangePrefix}:${underlying}${yy}${mon}FUT`;
}

export class RollingContractResolver {
  private slots: InstrumentSlotConfig[] = DEFAULT_INSTRUMENT_SLOTS.map((s) => ({ ...s }));
  private lastSyncedAt: number | null = null;
  private lastError: string | null = null;
  private syncing = false;

  constructor() {
    this.applyCalendarFallback();
  }

  private applyCalendarFallback(): void {
    const now = Date.now();
    this.slots = this.slots.map((slot) => {
      if (slot.slotKey === 'NIFTY_FUT') {
        return {
          ...slot,
          symbol: buildCalendarFallbackSymbol('NSE', 'NIFTY', 0, now),
          resolutionSource: 'calendar-fallback',
        };
      }
      if (slot.slotKey === 'BANKNIFTY_FUT') {
        return {
          ...slot,
          symbol: buildCalendarFallbackSymbol('NSE', 'BANKNIFTY', 0, now),
          resolutionSource: 'calendar-fallback',
        };
      }
      if (slot.slotKey === 'CRUDEOIL_FUT') {
        return {
          ...slot,
          symbol: buildCalendarFallbackSymbol('MCX', 'CRUDEOIL', 0, now),
          resolutionSource: 'calendar-fallback',
        };
      }
      if (slot.slotKey === 'NATURALGAS_FUT') {
        return {
          ...slot,
          symbol: buildCalendarFallbackSymbol('MCX', 'NATURALGAS', 0, now),
          resolutionSource: 'calendar-fallback',
        };
      }
      if (slot.slotKey === 'GOLD_NEXT_FUT') {
        return {
          ...slot,
          symbol: buildCalendarFallbackSymbol('MCX', 'GOLD', 1, now),
          resolutionSource: 'calendar-fallback',
        };
      }
      return slot;
    });
  }

  async refreshFromFyersMaster(): Promise<{
    slots: InstrumentSlotConfig[];
    lastSyncedAt: number | null;
    lastError: string | null;
  }> {
    if (this.syncing) {
      return this.getSnapshot();
    }
    this.syncing = true;
    const errors: string[] = [];
    const nowSec = Math.floor(Date.now() / 1000);

    try {
      const fetchCsv = async (url: string): Promise<string | null> => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 9000);
        try {
          const res = await fetch(url, { signal: controller.signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return await res.text();
        } catch (err) {
          errors.push(`${url.split('/').pop()}: ${err instanceof Error ? err.message : 'fetch failed'}`);
          return null;
        } finally {
          clearTimeout(timeout);
        }
      };

      const [nfoCsv, mcxCsv] = await Promise.all([
        fetchCsv(FYERS_NSE_FO_CSV),
        fetchCsv(FYERS_MCX_COM_CSV),
      ]);

      const nfoMap = nfoCsv
        ? parseFyersFuturesMasterCsv(nfoCsv, ['NIFTY', 'BANKNIFTY'], nowSec)
        : null;
      const mcxMap = mcxCsv
        ? parseFyersFuturesMasterCsv(mcxCsv, ['CRUDEOIL', 'NATURALGAS', 'GOLD'], nowSec)
        : null;

      this.slots = this.slots.map((slot) => {
        if (slot.slotKey === 'NIFTY_FUT' && nfoMap) {
          const contract = nfoMap.get('NIFTY')?.[0];
          if (contract) {
            return {
              ...slot,
              symbol: contract.ticker,
              lotSize: contract.lotSize,
              tickSize: contract.tickSize,
              expiryEpoch: contract.expiryEpoch,
              resolutionSource: 'fyers-master',
            };
          }
        }
        if (slot.slotKey === 'BANKNIFTY_FUT' && nfoMap) {
          const contract = nfoMap.get('BANKNIFTY')?.[0];
          if (contract) {
            return {
              ...slot,
              symbol: contract.ticker,
              lotSize: contract.lotSize,
              tickSize: contract.tickSize,
              expiryEpoch: contract.expiryEpoch,
              resolutionSource: 'fyers-master',
            };
          }
        }
        if (slot.slotKey === 'CRUDEOIL_FUT' && mcxMap) {
          const contract = mcxMap.get('CRUDEOIL')?.[0];
          if (contract) {
            return {
              ...slot,
              symbol: contract.ticker,
              lotSize: contract.lotSize,
              tickSize: contract.tickSize,
              expiryEpoch: contract.expiryEpoch,
              resolutionSource: 'fyers-master',
            };
          }
        }
        if (slot.slotKey === 'NATURALGAS_FUT' && mcxMap) {
          const contract = mcxMap.get('NATURALGAS')?.[0];
          if (contract) {
            return {
              ...slot,
              symbol: contract.ticker,
              lotSize: contract.lotSize,
              tickSize: contract.tickSize,
              expiryEpoch: contract.expiryEpoch,
              resolutionSource: 'fyers-master',
            };
          }
        }
        if (slot.slotKey === 'GOLD_NEXT_FUT' && mcxMap) {
          const goldList = mcxMap.get('GOLD') ?? [];
          // Next-month contract (index 1), falling back to index 0 if only one expiry exists
          const contract = goldList[1] ?? goldList[0];
          if (contract) {
            return {
              ...slot,
              symbol: contract.ticker,
              lotSize: contract.lotSize,
              tickSize: contract.tickSize,
              expiryEpoch: contract.expiryEpoch,
              resolutionSource: 'fyers-master',
            };
          }
        }
        return slot;
      });

      this.lastSyncedAt = Date.now();
      this.lastError = errors.length > 0 ? errors.join(' | ') : null;
    } finally {
      this.syncing = false;
    }

    return this.getSnapshot();
  }

  getSlots(): InstrumentSlotConfig[] {
    return this.slots;
  }

  getSlot(slotKey: InstrumentSlotKey): InstrumentSlotConfig {
    return this.slots.find((s) => s.slotKey === slotKey) ?? this.slots[0];
  }

  findSlotByTicker(ticker: string): InstrumentSlotConfig | undefined {
    return this.slots.find((s) => s.symbol === ticker);
  }

  getSnapshot() {
    return {
      slots: this.slots,
      lastSyncedAt: this.lastSyncedAt,
      lastError: this.lastError,
    };
  }
}

export const contractResolver = new RollingContractResolver();
