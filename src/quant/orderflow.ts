import type {
  BigTradeMarker,
  FootprintBar,
  FootprintLevel,
  MarketTick,
  SmartTapeEntry,
  StackedImbalanceZone,
  TpoProfileSummary,
  TpoRow,
  TradeSide,
  VolumeProfileRow,
  VolumeProfileSummary,
} from './types';

const FYERS_SYMBOL_REGEX = /^(NSE|NFO|MCX|BSE):[A-Z0-9&-]{2,30}$/;

export function isValidFyersSymbol(symbol: string): boolean {
  return FYERS_SYMBOL_REGEX.test(symbol.trim());
}

/**
 * Snap a raw trade price to the nearest footprint row step.
 * Uses integer arithmetic scaling to avoid floating-point drift on 0.05/0.1/0.5 steps.
 */
export function quantizePrice(price: number, priceStep: number): number {
  const safeStep = priceStep > 0 ? priceStep : 1;
  if (safeStep < 1) {
    const inv = Math.round(1 / safeStep);
    return Math.round(price * inv) / inv;
  }
  return Math.round(price / safeStep) * safeStep;
}

/**
 * Lee-Ready Quote Rule + Tick Rule for classifying FYERS aggressor side
 * from LTP against Level-1 best bid/ask quotes.
 */
export function classifyTickAggressor(params: {
  price: number;
  prevPrice: number | null;
  bestBid: number | null;
  bestAsk: number | null;
  lastSide: TradeSide;
}): TradeSide {
  const { price, prevPrice, bestBid, bestAsk, lastSide } = params;
  if (bestAsk && bestAsk > 0 && price >= bestAsk) return 'buy';
  if (bestBid && bestBid > 0 && price <= bestBid) return 'sell';
  if (bestBid && bestAsk && bestAsk > bestBid) {
    const mid = (bestBid + bestAsk) / 2;
    if (price > mid) return 'buy';
    if (price < mid) return 'sell';
  }
  if (prevPrice !== null) {
    if (price > prevPrice) return 'buy';
    if (price < prevPrice) return 'sell';
  }
  return lastSide;
}

export interface ParsedFyersFutureContract {
  ticker: string;
  underlying: string;
  expiryEpoch: number;
  lotSize: number;
  tickSize: number;
}

/**
 * Pure parser for FYERS official public symbol master CSVs (NSE_FO.csv / MCX_COM.csv).
 * Extracts unexpired futures contracts (optionType === 'XX' and ticker ending in 'FUT')
 * sorted ascending by expiry timestamp.
 */
export function parseFyersFuturesMasterCsv(
  csvText: string,
  targetUnderlyings: string[],
  nowSec = Math.floor(Date.now() / 1000)
): Map<string, ParsedFyersFutureContract[]> {
  const result = new Map<string, ParsedFyersFutureContract[]>();
  const targetSet = new Set(targetUnderlyings.map((u) => u.toUpperCase()));
  for (const u of targetSet) {
    result.set(u, []);
  }

  const lines = csvText.split(/\r?\n/);
  for (const rawLine of lines) {
    if (!rawLine || rawLine.length < 20) continue;
    const cols = rawLine.split(',');
    if (cols.length < 17) continue;

    const ticker = (cols[9] ?? '').trim();
    const underlying = (cols[13] ?? '').trim().toUpperCase();
    const optionType = (cols[16] ?? '').trim().toUpperCase();
    const expiryEpoch = Number((cols[8] ?? '').trim());
    const lotSize = Number((cols[3] ?? '').trim());
    const tickSize = Number((cols[4] ?? '').trim());

    if (!targetSet.has(underlying)) continue;
    if (optionType !== 'XX') continue;
    if (!ticker.endsWith('FUT')) continue;
    if (!Number.isFinite(expiryEpoch) || expiryEpoch <= nowSec) continue;

    // Exclude mini/micro variants when matching exact GOLD or NIFTY (e.g. GOLDM, NIFTYNXT50)
    const symbolPart = ticker.includes(':') ? ticker.split(':')[1] : ticker;
    const prefixCheck = new RegExp(`^${underlying}\\d{2}[A-Z]{3}FUT$`);
    if (!prefixCheck.test(symbolPart)) continue;

    result.get(underlying)!.push({
      ticker,
      underlying,
      expiryEpoch,
      lotSize: Number.isFinite(lotSize) && lotSize > 0 ? lotSize : 1,
      tickSize: Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.05,
    });
  }

  for (const [key, list] of result.entries()) {
    list.sort((a, b) => a.expiryEpoch - b.expiryEpoch);
    result.set(key, list);
  }

  return result;
}

/**
 * Build ATAS-style footprint cluster bars from a chronological stream of real market ticks.
 */
export function buildFootprintBars(
  ticks: MarketTick[],
  timeframeSec: number,
  priceStep: number,
  imbalanceRatio = 3.0,
  imbalanceMinVol = 50
): FootprintBar[] {
  if (ticks.length === 0) return [];

  const tfMs = Math.max(15, timeframeSec) * 1000;
  const step = priceStep > 0 ? priceStep : 1;
  const sorted = [...ticks].sort((a, b) => a.ts - b.ts);

  interface MutableBar {
    ts: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    bidVolume: number;
    askVolume: number;
    runningDelta: number;
    maxDelta: number;
    minDelta: number;
    pvSum: number;
    p2vSum: number;
    levelMap: Map<number, { bidVol: number; askVol: number; trades: number }>;
  }

  const barMap = new Map<number, MutableBar>();

  for (const tick of sorted) {
    const bucketTs = Math.floor(tick.ts / tfMs) * tfMs;
    const qPrice = quantizePrice(tick.price, step);
    let bar = barMap.get(bucketTs);

    if (!bar) {
      bar = {
        ts: bucketTs,
        open: tick.price,
        high: tick.price,
        low: tick.price,
        close: tick.price,
        volume: 0,
        bidVolume: 0,
        askVolume: 0,
        runningDelta: 0,
        maxDelta: 0,
        minDelta: 0,
        pvSum: 0,
        p2vSum: 0,
        levelMap: new Map(),
      };
      barMap.set(bucketTs, bar);
    }

    bar.high = Math.max(bar.high, tick.price);
    bar.low = Math.min(bar.low, tick.price);
    bar.close = tick.price;
    bar.volume += tick.qty;
    bar.pvSum += tick.price * tick.qty;
    bar.p2vSum += tick.price * tick.price * tick.qty;

    if (tick.side === 'buy') {
      bar.askVolume += tick.qty;
      bar.runningDelta += tick.qty;
    } else {
      bar.bidVolume += tick.qty;
      bar.runningDelta -= tick.qty;
    }

    if (bar.runningDelta > bar.maxDelta) bar.maxDelta = bar.runningDelta;
    if (bar.runningDelta < bar.minDelta) bar.minDelta = bar.runningDelta;

    const lvl = bar.levelMap.get(qPrice) ?? { bidVol: 0, askVol: 0, trades: 0 };
    if (tick.side === 'buy') {
      lvl.askVol += tick.qty;
    } else {
      lvl.bidVol += tick.qty;
    }
    lvl.trades += 1;
    bar.levelMap.set(qPrice, lvl);
  }

  const orderedBars = Array.from(barMap.values()).sort((a, b) => a.ts - b.ts);
  let cumDelta = 0;
  let cumPv = 0;
  let cumP2v = 0;
  let cumVol = 0;

  return orderedBars.map((raw, index): FootprintBar => {
    const delta = raw.askVolume - raw.bidVolume;
    cumDelta += delta;
    cumPv += raw.pvSum;
    cumP2v += raw.p2vSum;
    cumVol += raw.volume;

    const vwap = cumVol > 0 ? cumPv / cumVol : raw.close;
    const variance = cumVol > 0 ? Math.max(0, cumP2v / cumVol - vwap * vwap) : 0;
    const stdDev = Math.sqrt(variance);

    const sortedPrices = Array.from(raw.levelMap.keys()).sort((a, b) => a - b);

    let pocPrice = sortedPrices[0] ?? raw.close;
    let pocVolume = -1;

    const levels: FootprintLevel[] = sortedPrices.map((price) => {
      const entry = raw.levelMap.get(price)!;
      const totalVol = entry.bidVol + entry.askVol;
      if (totalVol > pocVolume) {
        pocVolume = totalVol;
        pocPrice = price;
      }
      return {
        price,
        bidVol: entry.bidVol,
        askVol: entry.askVol,
        totalVol,
        delta: entry.askVol - entry.bidVol,
        trades: entry.trades,
        buyImbalance: false,
        sellImbalance: false,
        isPoc: false,
      };
    });

    const priceToLevel = new Map<number, FootprintLevel>();
    for (const lvl of levels) {
      if (lvl.price === pocPrice) {
        lvl.isPoc = true;
      }
      priceToLevel.set(lvl.price, lvl);
    }

    for (const lvl of levels) {
      const belowPrice = quantizePrice(lvl.price - step, step);
      const abovePrice = quantizePrice(lvl.price + step, step);
      const belowLvl = priceToLevel.get(belowPrice);
      const aboveLvl = priceToLevel.get(abovePrice);

      if (belowLvl && lvl.askVol >= imbalanceMinVol) {
        if (belowLvl.bidVol === 0 || lvl.askVol >= belowLvl.bidVol * imbalanceRatio) {
          lvl.buyImbalance = true;
        }
      }

      if (aboveLvl && lvl.bidVol >= imbalanceMinVol) {
        if (aboveLvl.askVol === 0 || lvl.bidVol >= aboveLvl.askVol * imbalanceRatio) {
          lvl.sellImbalance = true;
        }
      }
    }

    const stackedZones: StackedImbalanceZone[] = [];
    const scanStacked = (side: TradeSide) => {
      let runStartIdx = -1;
      let runCount = 0;

      for (let i = 0; i < levels.length; i++) {
        const hasImb = side === 'buy' ? levels[i].buyImbalance : levels[i].sellImbalance;
        const contiguous =
          i === 0 ||
          Math.abs(levels[i].price - levels[i - 1].price - step) < step * 0.15;

        if (hasImb && (runCount === 0 || contiguous)) {
          if (runCount === 0) runStartIdx = i;
          runCount += 1;
        } else {
          if (runCount >= 3 && runStartIdx >= 0) {
            stackedZones.push({
              barIndex: index,
              barTs: raw.ts,
              side,
              lowPrice: levels[runStartIdx].price,
              highPrice: levels[runStartIdx + runCount - 1].price,
              count: runCount,
            });
          }
          runCount = hasImb ? 1 : 0;
          runStartIdx = hasImb ? i : -1;
        }
      }

      if (runCount >= 3 && runStartIdx >= 0) {
        stackedZones.push({
          barIndex: index,
          barTs: raw.ts,
          side,
          lowPrice: levels[runStartIdx].price,
          highPrice: levels[runStartIdx + runCount - 1].price,
          count: runCount,
        });
      }
    };

    scanStacked('buy');
    scanStacked('sell');

    const deltaPercent = raw.volume > 0 ? (delta / raw.volume) * 100 : 0;

    return {
      index,
      ts: raw.ts,
      open: raw.open,
      high: raw.high,
      low: raw.low,
      close: raw.close,
      volume: raw.volume,
      bidVolume: raw.bidVolume,
      askVolume: raw.askVolume,
      delta,
      deltaPercent,
      maxDelta: raw.maxDelta,
      minDelta: raw.minDelta,
      cumDelta,
      pocPrice,
      pocVolume: Math.max(0, pocVolume),
      vwap,
      vwapUpper: vwap + stdDev,
      vwapLower: vwap - stdDev,
      levels,
      stackedZones,
    };
  });
}

export function computeVolumeProfile(
  bars: FootprintBar[],
  valueAreaPct = 0.7
): VolumeProfileSummary {
  const bucketMap = new Map<number, { bidVol: number; askVol: number }>();
  let totalVolume = 0;
  let totalDelta = 0;

  for (const bar of bars) {
    for (const lvl of bar.levels) {
      const existing = bucketMap.get(lvl.price) ?? { bidVol: 0, askVol: 0 };
      existing.bidVol += lvl.bidVol;
      existing.askVol += lvl.askVol;
      bucketMap.set(lvl.price, existing);
      totalVolume += lvl.totalVol;
      totalDelta += lvl.delta;
    }
  }

  const sortedPrices = Array.from(bucketMap.keys()).sort((a, b) => a - b);
  if (sortedPrices.length === 0) {
    return {
      rows: [],
      pocPrice: 0,
      pocVolume: 0,
      vahPrice: 0,
      valPrice: 0,
      totalVolume: 0,
      totalDelta: 0,
      maxRowVolume: 0,
    };
  }

  let pocIndex = 0;
  let maxRowVolume = -1;

  const rows: VolumeProfileRow[] = sortedPrices.map((price, i) => {
    const entry = bucketMap.get(price)!;
    const rowTotal = entry.bidVol + entry.askVol;
    if (rowTotal > maxRowVolume) {
      maxRowVolume = rowTotal;
      pocIndex = i;
    }
    return {
      price,
      bidVol: entry.bidVol,
      askVol: entry.askVol,
      totalVol: rowTotal,
      delta: entry.askVol - entry.bidVol,
      inValueArea: false,
      isPoc: false,
      nodeType: 'normal',
    };
  });

  rows[pocIndex].isPoc = true;
  rows[pocIndex].inValueArea = true;

  const targetVolume = totalVolume * valueAreaPct;
  let accVolume = rows[pocIndex].totalVol;
  let upIdx = pocIndex + 1;
  let downIdx = pocIndex - 1;

  while (accVolume < targetVolume && (upIdx < rows.length || downIdx >= 0)) {
    const upPairVol =
      (upIdx < rows.length ? rows[upIdx].totalVol : 0) +
      (upIdx + 1 < rows.length ? rows[upIdx + 1].totalVol : 0);
    const downPairVol =
      (downIdx >= 0 ? rows[downIdx].totalVol : 0) +
      (downIdx - 1 >= 0 ? rows[downIdx - 1].totalVol : 0);

    if (upIdx < rows.length && (upPairVol >= downPairVol || downIdx < 0)) {
      rows[upIdx].inValueArea = true;
      accVolume += rows[upIdx].totalVol;
      upIdx += 1;
      if (upIdx < rows.length && accVolume < targetVolume) {
        rows[upIdx].inValueArea = true;
        accVolume += rows[upIdx].totalVol;
        upIdx += 1;
      }
    } else if (downIdx >= 0) {
      rows[downIdx].inValueArea = true;
      accVolume += rows[downIdx].totalVol;
      downIdx -= 1;
      if (downIdx >= 0 && accVolume < targetVolume) {
        rows[downIdx].inValueArea = true;
        accVolume += rows[downIdx].totalVol;
        downIdx -= 1;
      }
    } else {
      break;
    }
  }

  const avgVol = totalVolume / rows.length;
  for (const row of rows) {
    if (row.totalVol >= maxRowVolume * 0.72) {
      row.nodeType = 'HVN';
    } else if (row.totalVol <= avgVol * 0.42) {
      row.nodeType = 'LVN';
    }
  }

  let valPrice = rows[pocIndex].price;
  let vahPrice = rows[pocIndex].price;
  for (const row of rows) {
    if (row.inValueArea) {
      valPrice = Math.min(valPrice, row.price);
      vahPrice = Math.max(vahPrice, row.price);
    }
  }

  return {
    rows,
    pocPrice: rows[pocIndex].price,
    pocVolume: rows[pocIndex].totalVol,
    vahPrice,
    valPrice,
    totalVolume,
    totalDelta,
    maxRowVolume,
  };
}

export function computeTpoProfile(
  bars: FootprintBar[],
  periodMinutes = 30
): TpoProfileSummary {
  if (bars.length === 0) {
    return {
      rows: [],
      pocPrice: 0,
      vahPrice: 0,
      valPrice: 0,
      ibHigh: 0,
      ibLow: 0,
      singlePrintCount: 0,
      profileShape: 'D-Shape (Balanced)',
    };
  }

  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const startTs = bars[0].ts;
  const periodMs = periodMinutes * 60 * 1000;

  const priceLetters = new Map<number, Set<string>>();
  const priceVolume = new Map<number, number>();
  let ibHigh = -Infinity;
  let ibLow = Infinity;

  for (const bar of bars) {
    const periodIdx = Math.min(
      alphabet.length - 1,
      Math.max(0, Math.floor((bar.ts - startTs) / periodMs))
    );
    const letter = alphabet[periodIdx];

    if (periodIdx <= 1) {
      ibHigh = Math.max(ibHigh, bar.high);
      ibLow = Math.min(ibLow, bar.low);
    }

    for (const lvl of bar.levels) {
      const set = priceLetters.get(lvl.price) ?? new Set<string>();
      set.add(letter);
      priceLetters.set(lvl.price, set);
      priceVolume.set(lvl.price, (priceVolume.get(lvl.price) ?? 0) + lvl.totalVol);
    }
  }

  const sortedPrices = Array.from(priceLetters.keys()).sort((a, b) => a - b);
  if (sortedPrices.length === 0) {
    return {
      rows: [],
      pocPrice: 0,
      vahPrice: 0,
      valPrice: 0,
      ibHigh: 0,
      ibLow: 0,
      singlePrintCount: 0,
      profileShape: 'D-Shape (Balanced)',
    };
  }

  let pocIndex = 0;
  let maxTpo = -1;
  let totalTpos = 0;

  const rows: TpoRow[] = sortedPrices.map((price, idx) => {
    const letters = Array.from(priceLetters.get(price)!).sort();
    const tpoCount = letters.length;
    totalTpos += tpoCount;
    if (tpoCount > maxTpo) {
      maxTpo = tpoCount;
      pocIndex = idx;
    }
    return {
      price,
      letters,
      tpoCount,
      volume: priceVolume.get(price) ?? 0,
      inValueArea: false,
      isPoc: false,
      isSinglePrint: false,
    };
  });

  rows[pocIndex].isPoc = true;
  rows[pocIndex].inValueArea = true;

  let singlePrintCount = 0;
  for (let i = 1; i < rows.length - 1; i++) {
    if (rows[i].tpoCount === 1) {
      rows[i].isSinglePrint = true;
      singlePrintCount += 1;
    }
  }

  const targetTpos = totalTpos * 0.7;
  let acc = rows[pocIndex].tpoCount;
  let up = pocIndex + 1;
  let down = pocIndex - 1;

  while (acc < targetTpos && (up < rows.length || down >= 0)) {
    const upVal = up < rows.length ? rows[up].tpoCount : -1;
    const downVal = down >= 0 ? rows[down].tpoCount : -1;
    if (upVal >= downVal && up < rows.length) {
      rows[up].inValueArea = true;
      acc += rows[up].tpoCount;
      up += 1;
    } else if (down >= 0) {
      rows[down].inValueArea = true;
      acc += rows[down].tpoCount;
      down -= 1;
    } else {
      break;
    }
  }

  let valPrice = rows[pocIndex].price;
  let vahPrice = rows[pocIndex].price;
  for (const row of rows) {
    if (row.inValueArea) {
      valPrice = Math.min(valPrice, row.price);
      vahPrice = Math.max(vahPrice, row.price);
    }
  }

  const range = sortedPrices[sortedPrices.length - 1] - sortedPrices[0];
  const pocPos = range > 0 ? (rows[pocIndex].price - sortedPrices[0]) / range : 0.5;
  let profileShape: TpoProfileSummary['profileShape'] = 'D-Shape (Balanced)';
  if (singlePrintCount >= 3) {
    profileShape = 'Double Distribution';
  } else if (pocPos >= 0.65) {
    profileShape = 'P-Shape (Short Cover)';
  } else if (pocPos <= 0.35) {
    profileShape = 'b-Shape (Liquidation)';
  }

  return {
    rows,
    pocPrice: rows[pocIndex].price,
    vahPrice,
    valPrice,
    ibHigh: Number.isFinite(ibHigh) ? ibHigh : sortedPrices[sortedPrices.length - 1],
    ibLow: Number.isFinite(ibLow) ? ibLow : sortedPrices[0],
    singlePrintCount,
    profileShape,
  };
}

export function detectBigTrades(
  ticks: MarketTick[],
  bars: FootprintBar[],
  timeframeSec: number,
  thresholdQty: number
): BigTradeMarker[] {
  if (ticks.length === 0 || bars.length === 0) return [];
  const tfMs = Math.max(15, timeframeSec) * 1000;
  const tsToBarIdx = new Map<number, number>();
  for (const bar of bars) {
    tsToBarIdx.set(bar.ts, bar.index);
  }

  const markers: BigTradeMarker[] = [];
  for (const tick of ticks) {
    if (tick.qty < thresholdQty) continue;
    const bucketTs = Math.floor(tick.ts / tfMs) * tfMs;
    const barIndex = tsToBarIdx.get(bucketTs);
    if (barIndex !== undefined) {
      markers.push({
        id: tick.id,
        ts: tick.ts,
        barIndex,
        price: tick.price,
        qty: tick.qty,
        side: tick.side,
      });
    }
  }
  return markers;
}

export function aggregateSmartTape(
  ticks: MarketTick[],
  options: {
    minQty: number;
    sideFilter: 'all' | TradeSide;
    aggregateSweeps: boolean;
    bigTradeThreshold: number;
    maxRows?: number;
  }
): SmartTapeEntry[] {
  const { minQty, sideFilter, aggregateSweeps, bigTradeThreshold, maxRows = 120 } = options;
  if (ticks.length === 0) return [];

  const recent = ticks.slice(-600);
  const aggregated: SmartTapeEntry[] = [];

  for (const tick of recent) {
    const prev = aggregated[aggregated.length - 1];
    if (
      aggregateSweeps &&
      prev &&
      prev.side === tick.side &&
      Math.abs(tick.ts - prev.ts) <= 350
    ) {
      prev.qty += tick.qty;
      prev.price = tick.price;
      prev.ts = tick.ts;
      prev.fills += 1;
      prev.isBigTrade = prev.qty >= bigTradeThreshold;
    } else {
      aggregated.push({
        id: tick.id,
        ts: tick.ts,
        price: tick.price,
        qty: tick.qty,
        side: tick.side,
        fills: 1,
        isBigTrade: tick.qty >= bigTradeThreshold,
      });
    }
  }

  const filtered = aggregated.filter((row) => {
    if (row.qty < minQty) return false;
    if (sideFilter !== 'all' && row.side !== sideFilter) return false;
    return true;
  });

  return filtered.slice(-maxRows).reverse();
}
