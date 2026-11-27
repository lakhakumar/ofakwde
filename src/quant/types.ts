export type ExchangeCode = 'NFO' | 'MCX' | 'DELTA';

export type InstrumentSlotKey =
  | 'NIFTY_FUT'
  | 'BANKNIFTY_FUT'
  | 'CRUDEOIL_FUT'
  | 'NATURALGAS_FUT'
  | 'GOLD_NEXT_FUT'
  | 'BTCUSD'
  | 'ETHUSD';

export type DataProvider = 'fyers-nfo' | 'fyers-mcx' | 'delta-india';

export interface InstrumentSlotConfig {
  slotKey: InstrumentSlotKey;
  symbol: string;         // Active resolved contract ticker e.g. NSE:NIFTY26NOVFUT or BTCUSD
  shortName: string;      // Display e.g. NIFTY FUT
  contractLabel: string;  // e.g. "Current Month" | "Next Month" | "Perpetual"
  exchange: ExchangeCode;
  provider: DataProvider;
  persistHistory: boolean;// true ONLY for NIFTY_FUT & BANKNIFTY_FUT
  currency: 'INR' | 'USD';
  tickSize: number;
  defaultStep: number;
  stepOptions: number[];
  lotSize: number;
  bigTradeDefault: number;
  decimals: number;
  expiryEpoch?: number | null;
  resolutionSource?: 'fyers-master' | 'calendar-fallback' | 'delta-static';
}

export const DEFAULT_INSTRUMENT_SLOTS: InstrumentSlotConfig[] = [
  {
    slotKey: 'NIFTY_FUT',
    symbol: 'NSE:NIFTY26NOVFUT',
    shortName: 'NIFTY FUT',
    contractLabel: 'Current Month · Recorded',
    exchange: 'NFO',
    provider: 'fyers-nfo',
    persistHistory: true,
    currency: 'INR',
    tickSize: 0.05,
    defaultStep: 5,
    stepOptions: [2, 5, 10, 20],
    lotSize: 75,
    bigTradeDefault: 1200,
    decimals: 2,
    resolutionSource: 'calendar-fallback',
  },
  {
    slotKey: 'BANKNIFTY_FUT',
    symbol: 'NSE:BANKNIFTY26NOVFUT',
    shortName: 'BANKNIFTY FUT',
    contractLabel: 'Current Month · Recorded',
    exchange: 'NFO',
    provider: 'fyers-nfo',
    persistHistory: true,
    currency: 'INR',
    tickSize: 0.05,
    defaultStep: 10,
    stepOptions: [5, 10, 25, 50],
    lotSize: 30,
    bigTradeDefault: 540,
    decimals: 2,
    resolutionSource: 'calendar-fallback',
  },
  {
    slotKey: 'CRUDEOIL_FUT',
    symbol: 'MCX:CRUDEOIL26DECFUT',
    shortName: 'CRUDEOIL FUT',
    contractLabel: 'Current Month · Live Only',
    exchange: 'MCX',
    provider: 'fyers-mcx',
    persistHistory: false,
    currency: 'INR',
    tickSize: 1,
    defaultStep: 5,
    stepOptions: [2, 5, 10, 20],
    lotSize: 100,
    bigTradeDefault: 1000,
    decimals: 0,
    resolutionSource: 'calendar-fallback',
  },
  {
    slotKey: 'NATURALGAS_FUT',
    symbol: 'MCX:NATURALGAS26DECFUT',
    shortName: 'NATURALGAS FUT',
    contractLabel: 'Current Month · Live Only',
    exchange: 'MCX',
    provider: 'fyers-mcx',
    persistHistory: false,
    currency: 'INR',
    tickSize: 0.1,
    defaultStep: 0.5,
    stepOptions: [0.2, 0.5, 1, 2],
    lotSize: 1250,
    bigTradeDefault: 5000,
    decimals: 1,
    resolutionSource: 'calendar-fallback',
  },
  {
    slotKey: 'GOLD_NEXT_FUT',
    symbol: 'MCX:GOLD27FEBFUT',
    shortName: 'GOLD FUT (Next)',
    contractLabel: 'Next Month · Live Only',
    exchange: 'MCX',
    provider: 'fyers-mcx',
    persistHistory: false,
    currency: 'INR',
    tickSize: 1,
    defaultStep: 25,
    stepOptions: [10, 25, 50, 100],
    lotSize: 100,
    bigTradeDefault: 500,
    decimals: 0,
    resolutionSource: 'calendar-fallback',
  },
  {
    slotKey: 'BTCUSD',
    symbol: 'BTCUSD',
    shortName: 'BTCUSD',
    contractLabel: 'Delta India Perp · Live Only',
    exchange: 'DELTA',
    provider: 'delta-india',
    persistHistory: false,
    currency: 'USD',
    tickSize: 0.5,
    defaultStep: 10,
    stepOptions: [5, 10, 25, 50, 100],
    lotSize: 1,
    bigTradeDefault: 150,
    decimals: 1,
    resolutionSource: 'delta-static',
  },
  {
    slotKey: 'ETHUSD',
    symbol: 'ETHUSD',
    shortName: 'ETHUSD',
    contractLabel: 'Delta India Perp · Live Only',
    exchange: 'DELTA',
    provider: 'delta-india',
    persistHistory: false,
    currency: 'USD',
    tickSize: 0.05,
    defaultStep: 1,
    stepOptions: [0.5, 1, 2, 5, 10],
    lotSize: 1,
    bigTradeDefault: 200,
    decimals: 2,
    resolutionSource: 'delta-static',
  },
];

export const VALID_SLOT_KEYS: InstrumentSlotKey[] = DEFAULT_INSTRUMENT_SLOTS.map(
  (s) => s.slotKey
);

export function isValidSlotKey(value: string): value is InstrumentSlotKey {
  return VALID_SLOT_KEYS.includes(value as InstrumentSlotKey);
}

export function getSlotByKey(
  slotKey: string,
  slots: InstrumentSlotConfig[] = DEFAULT_INSTRUMENT_SLOTS
): InstrumentSlotConfig {
  return slots.find((s) => s.slotKey === slotKey) ?? slots[0];
}

export type TradeSide = 'buy' | 'sell';

export interface MarketTick {
  id: string;
  ts: number;       // Unix epoch ms
  price: number;
  qty: number;
  side: TradeSide;  // 'buy' = aggressive market buy hitting Ask; 'sell' = hitting Bid
  oi?: number;
  contractSymbol?: string;
}

export interface FootprintLevel {
  price: number;
  bidVol: number;
  askVol: number;
  totalVol: number;
  delta: number;
  trades: number;
  buyImbalance: boolean;
  sellImbalance: boolean;
  isPoc: boolean;
}

export interface StackedImbalanceZone {
  barIndex: number;
  barTs: number;
  side: TradeSide;
  lowPrice: number;
  highPrice: number;
  count: number;
}

export interface FootprintBar {
  index: number;
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  bidVolume: number;
  askVolume: number;
  delta: number;
  deltaPercent: number;
  maxDelta: number;
  minDelta: number;
  cumDelta: number;
  pocPrice: number;
  pocVolume: number;
  vwap: number;
  vwapUpper: number;
  vwapLower: number;
  levels: FootprintLevel[];
  stackedZones: StackedImbalanceZone[];
}

export interface VolumeProfileRow {
  price: number;
  bidVol: number;
  askVol: number;
  totalVol: number;
  delta: number;
  inValueArea: boolean;
  isPoc: boolean;
  nodeType: 'HVN' | 'LVN' | 'normal';
}

export interface VolumeProfileSummary {
  rows: VolumeProfileRow[];
  pocPrice: number;
  pocVolume: number;
  vahPrice: number;
  valPrice: number;
  totalVolume: number;
  totalDelta: number;
  maxRowVolume: number;
}

export interface TpoRow {
  price: number;
  letters: string[];
  tpoCount: number;
  volume: number;
  inValueArea: boolean;
  isPoc: boolean;
  isSinglePrint: boolean;
}

export interface TpoProfileSummary {
  rows: TpoRow[];
  pocPrice: number;
  vahPrice: number;
  valPrice: number;
  ibHigh: number;
  ibLow: number;
  singlePrintCount: number;
  profileShape:
    | 'D-Shape (Balanced)'
    | 'P-Shape (Short Cover)'
    | 'b-Shape (Liquidation)'
    | 'Double Distribution';
}

export interface BigTradeMarker {
  id: string;
  ts: number;
  barIndex: number;
  price: number;
  qty: number;
  side: TradeSide;
}

export interface DomLevel {
  price: number;
  bidQty: number;
  bidOrders: number;
  askQty: number;
  askOrders: number;
  sessionVol: number;
  sessionDelta: number;
  recentBidTrades: number;
  recentAskTrades: number;
  isWall: boolean;
}

export interface SmartDomSnapshot {
  slotKey: InstrumentSlotKey;
  symbol: string;
  ts: number;
  ltp: number;
  prevClose: number;
  changePct: number;
  totalBidQty: number;
  totalAskQty: number;
  oi: number;
  dayHigh: number;
  dayLow: number;
  dayVolume: number;
  levels: DomLevel[];
}

export interface SmartTapeEntry {
  id: string;
  ts: number;
  price: number;
  qty: number;
  side: TradeSide;
  fills: number;
  isBigTrade: boolean;
}

export type ClusterMode = 'bid-ask' | 'delta' | 'volume' | 'imbalance' | 'candles';

export type WorkspaceTab = 'footprint' | 'profile' | 'dom' | 'arkenwell' | 'vps';

export interface OverlaySettings {
  showVolumeProfile: boolean;
  showVwap: boolean;
  showBigTrades: boolean;
  showImbalances: boolean;
  showStackedZones: boolean;
  showCvdPane: boolean;
  showClusterStats: boolean;
  imbalanceRatio: number;
  imbalanceMinVol: number;
  bigTradeThreshold: number;
}

export interface FyersAuthStatus {
  authenticated: boolean;
  profileName?: string;
  fyId?: string;
  appIdMasked?: string;
  hasEnvCredentials: boolean;
  redirectUri: string;
  expiresNote?: string;
}

export interface DeltaAuthStatus {
  wsConnected: boolean;
  authenticated: boolean;
  accountEmail?: string;
  hasEnvCredentials: boolean;
  lastError?: string | null;
  liveCounts: {
    BTCUSD: number;
    ETHUSD: number;
  };
}

export interface RecorderStatus {
  running: boolean;
  manuallyStopped: boolean;
  wsConnected: boolean;
  startedAt: number | null;
  lastTickAt: number | null;
  lastError: string | null;
  recordedSymbols: string[];
  sessionTickCounts: {
    NIFTY_FUT: number;
    BANKNIFTY_FUT: number;
  };
  persistedTotals: {
    NIFTY_FUT: number;
    BANKNIFTY_FUT: number;
  };
}

export interface ArkenwellSettings {
  url: string;
  layout: 'full' | 'split';
}
