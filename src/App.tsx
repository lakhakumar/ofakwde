import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, CircleDot, Square } from 'lucide-react';
import { ArkenwellView } from './components/ArkenwellView';
import { ConnectionsModal } from './components/ConnectionsModal';
import { FootprintChartCanvas } from './components/FootprintChartCanvas';
import { MarketProfileView } from './components/MarketProfileView';
import { SmartDomPanel } from './components/SmartDomPanel';
import { SmartTapePanel } from './components/SmartTapePanel';
import { VpsDeployView } from './components/VpsDeployView';
import {
  aggregateSmartTape,
  buildFootprintBars,
  computeTpoProfile,
  computeVolumeProfile,
  detectBigTrades,
} from './quant/orderflow';
import {
  DEFAULT_INSTRUMENT_SLOTS,
  getSlotByKey,
  type ArkenwellSettings,
  type ClusterMode,
  type DeltaAuthStatus,
  type FyersAuthStatus,
  type InstrumentSlotConfig,
  type InstrumentSlotKey,
  type MarketTick,
  type OverlaySettings,
  type RecorderStatus,
  type SmartDomSnapshot,
  type TradeSide,
  type WorkspaceTab,
} from './quant/types';
import {
  formatCompactQty,
  formatIsoIstLabel,
  formatPrice,
  formatSignedQty,
  getTodayIstDateString,
} from './utils/formatters';

const TIMEFRAME_OPTIONS = [
  { label: '1m', seconds: 60 },
  { label: '3m', seconds: 180 },
  { label: '5m', seconds: 300 },
  { label: '15m', seconds: 900 },
];

const CLUSTER_MODES: Array<{ id: ClusterMode; label: string }> = [
  { id: 'bid-ask', label: 'Bid × Ask' },
  { id: 'delta', label: 'Delta' },
  { id: 'volume', label: 'Volume' },
  { id: 'imbalance', label: 'Imbalance' },
  { id: 'candles', label: 'Candles' },
];

interface StoredDateOption {
  dateIst: string;
  tickCount: number;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('footprint');
  const [contracts, setContracts] = useState<InstrumentSlotConfig[]>(
    DEFAULT_INSTRUMENT_SLOTS
  );
  const [contractsUpdatedAt, setContractsUpdatedAt] = useState<number | null>(null);
  const [slotKey, setSlotKey] = useState<InstrumentSlotKey>('NIFTY_FUT');

  const instrument = useMemo(
    () => getSlotByKey(slotKey, contracts),
    [slotKey, contracts]
  );

  const [timeframeSec, setTimeframeSec] = useState<number>(300);
  const [priceStep, setPriceStep] = useState<number>(
    DEFAULT_INSTRUMENT_SLOTS[0].defaultStep
  );
  const [clusterMode, setClusterMode] = useState<ClusterMode>('bid-ask');

  const [overlays, setOverlays] = useState<OverlaySettings>({
    showVolumeProfile: true,
    showVwap: true,
    showBigTrades: true,
    showImbalances: true,
    showStackedZones: true,
    showCvdPane: true,
    showClusterStats: true,
    imbalanceRatio: 3.0,
    imbalanceMinVol: 75,
    bigTradeThreshold: DEFAULT_INSTRUMENT_SLOTS[0].bigTradeDefault,
  });

  // IST Date Filter state (for persisted NIFTY_FUT / BANKNIFTY_FUT)
  const [selectedDate, setSelectedDate] = useState<string>('continuous');
  const [availableDates, setAvailableDates] = useState<StoredDateOption[]>([]);
  const [hasMoreHistory, setHasMoreHistory] = useState<boolean>(false);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);

  // Smart Tape local filters
  const [tapeSide, setTapeSide] = useState<'all' | TradeSide>('all');
  const [tapeMinQty, setTapeMinQty] = useState<number>(0);
  const [tapeAggregate, setTapeAggregate] = useState<boolean>(true);

  // Real market data state (zero dummy data)
  const [ticks, setTicks] = useState<MarketTick[]>([]);
  const [dom, setDom] = useState<SmartDomSnapshot | null>(null);
  const [loadingTicks, setLoadingTicks] = useState<boolean>(true);
  const [feedNotice, setFeedNotice] = useState<string | null>(null);

  // Connections & Recorder state
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [connectionsOpen, setConnectionsOpen] = useState<boolean>(false);
  const [recorderBusy, setRecorderBusy] = useState<boolean>(false);

  const [fyersStatus, setFyersStatus] = useState<FyersAuthStatus>({
    authenticated: false,
    hasEnvCredentials: false,
    redirectUri:
      typeof window !== 'undefined'
        ? `${window.location.origin}/auth/fyers/callback`
        : 'http://localhost:3000/auth/fyers/callback',
  });

  const [deltaStatus, setDeltaStatus] = useState<DeltaAuthStatus>({
    wsConnected: false,
    authenticated: false,
    hasEnvCredentials: false,
    liveCounts: { BTCUSD: 0, ETHUSD: 0 },
  });

  const [recorderStatus, setRecorderStatus] = useState<RecorderStatus>({
    running: false,
    manuallyStopped: false,
    wsConnected: false,
    startedAt: null,
    lastTickAt: null,
    lastError: null,
    recordedSymbols: [],
    sessionTickCounts: { NIFTY_FUT: 0, BANKNIFTY_FUT: 0 },
    persistedTotals: { NIFTY_FUT: 0, BANKNIFTY_FUT: 0 },
  });

  // Arkenwell Integration state
  const [arkenwellSettings, setArkenwellSettings] = useState<ArkenwellSettings>({
    url: '',
    layout: 'full',
  });

  const wsRef = useRef<WebSocket | null>(null);
  const slotKeyRef = useRef<InstrumentSlotKey>(slotKey);
  const selectedDateRef = useRef<string>(selectedDate);
  const persistHistoryRef = useRef<boolean>(instrument.persistHistory);

  useEffect(() => {
    slotKeyRef.current = slotKey;
  }, [slotKey]);

  useEffect(() => {
    selectedDateRef.current = selectedDate;
  }, [selectedDate]);

  useEffect(() => {
    persistHistoryRef.current = instrument.persistHistory;
  }, [instrument.persistHistory]);

  // Load initial contracts, statuses, and Arkenwell settings
  const refreshContracts = useCallback(async () => {
    const res = await fetch('/api/contracts/refresh', { method: 'POST' });
    if (res.ok) {
      const data = (await res.json()) as {
        slots: InstrumentSlotConfig[];
        lastUpdatedAt: number | null;
      };
      if (Array.isArray(data.slots) && data.slots.length > 0) {
        setContracts(data.slots);
        setContractsUpdatedAt(data.lastUpdatedAt ?? null);
      }
    }
  }, []);

  const refreshAllStatuses = useCallback(async (token: string | null) => {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;

    const [contractsRes, fyersRes, deltaRes, recRes, arkRes] = await Promise.allSettled([
      fetch('/api/contracts'),
      fetch('/api/fyers/status', { headers }),
      fetch('/api/delta/status'),
      fetch('/api/recorder/status'),
      fetch('/api/settings/arkenwell'),
    ]);

    if (contractsRes.status === 'fulfilled' && contractsRes.value.ok) {
      const data = (await contractsRes.value.json()) as {
        slots: InstrumentSlotConfig[];
        lastUpdatedAt: number | null;
      };
      if (Array.isArray(data.slots) && data.slots.length > 0) {
        setContracts(data.slots);
        setContractsUpdatedAt(data.lastUpdatedAt ?? null);
      }
    }
    if (fyersRes.status === 'fulfilled' && fyersRes.value.ok) {
      setFyersStatus((await fyersRes.value.json()) as FyersAuthStatus);
    }
    if (deltaRes.status === 'fulfilled' && deltaRes.value.ok) {
      setDeltaStatus((await deltaRes.value.json()) as DeltaAuthStatus);
    }
    if (recRes.status === 'fulfilled' && recRes.value.ok) {
      setRecorderStatus((await recRes.value.json()) as RecorderStatus);
    }
    if (arkRes.status === 'fulfilled' && arkRes.value.ok) {
      setArkenwellSettings((await arkRes.value.json()) as ArkenwellSettings);
    }
  }, []);

  useEffect(() => {
    void refreshAllStatuses(sessionToken);
  }, [sessionToken, refreshAllStatuses]);

  // Periodically refresh Delta status when Connections modal is open
  useEffect(() => {
    if (!connectionsOpen) return;
    const id = window.setInterval(() => {
      fetch('/api/delta/status')
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => d && setDeltaStatus(d as DeltaAuthStatus))
        .catch(() => {});
      fetch('/api/recorder/status')
        .then((r) => (r.ok ? r.json() : null))
        .then((r) => r && setRecorderStatus(r as RecorderStatus))
        .catch(() => {});
    }, 3000);
    return () => window.clearInterval(id);
  }, [connectionsOpen]);

  // Sync step & big trade defaults when instrument slot changes
  const handleInstrumentChange = (nextSlotKey: InstrumentSlotKey) => {
    const nextInst = getSlotByKey(nextSlotKey, contracts);
    setSlotKey(nextInst.slotKey);
    setPriceStep(nextInst.defaultStep);
    setSelectedDate('continuous');
    setTapeMinQty(0);
    setTicks([]);
    setDom(null);
    setHasMoreHistory(false);
    setOverlays((prev) => ({
      ...prev,
      imbalanceMinVol: Math.max(10, nextInst.lotSize),
      bigTradeThreshold: nextInst.bigTradeDefault,
    }));
  };

  // Load available IST dates for persisted slots
  const fetchAvailableDates = useCallback(async (targetSlot: InstrumentSlotKey) => {
    try {
      const res = await fetch(`/api/market/dates?slot=${encodeURIComponent(targetSlot)}`);
      if (!res.ok) return;
      const data = (await res.json()) as {
        persistHistory: boolean;
        dates: StoredDateOption[];
      };
      setAvailableDates(data.persistHistory ? data.dates ?? [] : []);
    } catch {
      setAvailableDates([]);
    }
  }, []);

  useEffect(() => {
    if (instrument.persistHistory) {
      void fetchAvailableDates(slotKey);
    } else {
      setAvailableDates([]);
    }
  }, [slotKey, instrument.persistHistory, fetchAvailableDates]);

  // Load real ticks + DOM snapshot from SQLite / live buffers
  useEffect(() => {
    let cancelled = false;
    setLoadingTicks(true);
    setFeedNotice(null);

    const loadTicks = async () => {
      try {
        const params = new URLSearchParams({ slot: slotKey });
        if (instrument.persistHistory && selectedDate !== 'continuous') {
          params.set('date', selectedDate);
        }
        const res = await fetch(`/api/market/ticks?${params.toString()}`);
        if (!res.ok) {
          const errBody = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(errBody.error ?? 'Failed to load market data.');
        }
        const data = (await res.json()) as {
          ticks: MarketTick[];
          dom: SmartDomSnapshot | null;
          hasMore: boolean;
        };
        if (cancelled) return;
        setTicks(data.ticks ?? []);
        setDom(data.dom ?? null);
        setHasMoreHistory(Boolean(data.hasMore));
      } catch (err) {
        if (!cancelled) {
          setTicks([]);
          setDom(null);
          setFeedNotice(err instanceof Error ? err.message : 'Unable to reach market server.');
        }
      } finally {
        if (!cancelled) setLoadingTicks(false);
      }
    };

    void loadTicks();
    return () => {
      cancelled = true;
    };
  }, [slotKey, selectedDate, instrument.persistHistory]);

  // Left-scroll historical SQLite pagination (seamless multi-day review)
  const handleLoadMoreHistory = useCallback(async () => {
    if (
      !instrument.persistHistory ||
      selectedDate !== 'continuous' ||
      !hasMoreHistory ||
      loadingHistory ||
      ticks.length === 0
    ) {
      return;
    }

    const oldestTs = ticks[0].ts;
    setLoadingHistory(true);
    try {
      const params = new URLSearchParams({
        slot: slotKey,
        beforeTs: String(oldestTs),
        limit: '4000',
      });
      const res = await fetch(`/api/market/ticks?${params.toString()}`);
      if (!res.ok) return;
      const data = (await res.json()) as {
        ticks: MarketTick[];
        hasMore: boolean;
      };
      const older = data.ticks ?? [];
      if (older.length > 0) {
        setTicks((prev) => {
          const seen = new Set(prev.map((t) => t.id));
          const uniqueOlder = older.filter((t) => !seen.has(t.id));
          return uniqueOlder.concat(prev);
        });
      }
      setHasMoreHistory(Boolean(data.hasMore));
    } finally {
      setLoadingHistory(false);
    }
  }, [instrument.persistHistory, selectedDate, hasMoreHistory, loadingHistory, ticks, slotKey]);

  // Persistent /ws/orderflow WebSocket for real-time updates (FYERS + Delta India)
  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (closed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/orderflow`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'subscribe', slotKey: slotKeyRef.current }));
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as {
            type?: string;
            slotKey?: InstrumentSlotKey;
            ticks?: MarketTick[];
            dom?: SmartDomSnapshot | null;
            status?: RecorderStatus;
          };

          if (msg.type === 'recorder_status' && msg.status) {
            setRecorderStatus(msg.status);
            return;
          }

          if (msg.type === 'live_update' && msg.slotKey === slotKeyRef.current) {
            const todayIst = getTodayIstDateString();
            const activeDate = selectedDateRef.current;
            const acceptsLiveTicks =
              !persistHistoryRef.current ||
              activeDate === 'continuous' ||
              activeDate === todayIst;

            if (acceptsLiveTicks && Array.isArray(msg.ticks) && msg.ticks.length > 0) {
              setTicks((prev) => {
                const next = prev.concat(msg.ticks!);
                return next.length > 12000 ? next.slice(next.length - 12000) : next;
              });
            }
            if (msg.dom) {
              setDom(msg.dom);
            }
          }
        } catch {
          // Ignore malformed WS frame
        }
      };

      ws.onclose = () => {
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 2000);
        }
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, []);

  // Notify WS whenever active slot changes
  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'subscribe', slotKey }));
    }
  }, [slotKey]);

  // Quantitative derivations from real ticks only
  const footprintBars = useMemo(
    () =>
      buildFootprintBars(
        ticks,
        timeframeSec,
        priceStep,
        overlays.imbalanceRatio,
        overlays.imbalanceMinVol
      ),
    [ticks, timeframeSec, priceStep, overlays.imbalanceRatio, overlays.imbalanceMinVol]
  );

  const volumeProfile = useMemo(
    () => computeVolumeProfile(footprintBars, 0.7),
    [footprintBars]
  );

  const tpoProfile = useMemo(
    () => computeTpoProfile(footprintBars, 30),
    [footprintBars]
  );

  const bigTrades = useMemo(
    () =>
      detectBigTrades(ticks, footprintBars, timeframeSec, overlays.bigTradeThreshold),
    [ticks, footprintBars, timeframeSec, overlays.bigTradeThreshold]
  );

  const smartTapeEntries = useMemo(
    () =>
      aggregateSmartTape(ticks, {
        minQty: tapeMinQty,
        sideFilter: tapeSide,
        aggregateSweeps: tapeAggregate,
        bigTradeThreshold: overlays.bigTradeThreshold,
        maxRows: 120,
      }),
    [ticks, tapeMinQty, tapeSide, tapeAggregate, overlays.bigTradeThreshold]
  );

  const currentLtp =
    dom && dom.ltp > 0
      ? dom.ltp
      : footprintBars.length > 0
      ? footprintBars[footprintBars.length - 1].close
      : 0;

  const changePct = dom?.changePct ?? 0;

  const toggleOverlay = (key: keyof OverlaySettings) => {
    setOverlays((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleDisconnectFyers = async () => {
    const headers: Record<string, string> = {};
    if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
    await fetch('/api/fyers/disconnect', { method: 'POST', headers }).catch(() => {});
    setSessionToken(null);
    setFyersStatus((prev) => ({
      ...prev,
      authenticated: false,
      profileName: undefined,
      fyId: undefined,
      appIdMasked: undefined,
    }));
    const recRes = await fetch('/api/recorder/status').catch(() => null);
    if (recRes && recRes.ok) {
      setRecorderStatus((await recRes.json()) as RecorderStatus);
    }
  };

  const handleToggleRecorder = async () => {
    if (!fyersStatus.authenticated) {
      setConnectionsOpen(true);
      return;
    }
    setRecorderBusy(true);
    setFeedNotice(null);
    try {
      const headers: Record<string, string> = {};
      if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
      const endpoint = recorderStatus.running
        ? '/api/recorder/stop'
        : '/api/recorder/start';
      const res = await fetch(endpoint, { method: 'POST', headers });
      const data = (await res.json()) as RecorderStatus & { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Recorder toggle failed.');
      }
      setRecorderStatus(data);
    } catch (err) {
      setFeedNotice(err instanceof Error ? err.message : 'Unable to update recorder.');
    } finally {
      setRecorderBusy(false);
    }
  };

  const nfoSlots = contracts.filter((c) => c.provider === 'fyers-nfo');
  const mcxSlots = contracts.filter((c) => c.provider === 'fyers-mcx');
  const deltaSlots = contracts.filter((c) => c.provider === 'delta-india');

  const todayIst = getTodayIstDateString();
  const hasTodayInDates = availableDates.some((d) => d.dateIst === todayIst);

  const showControlStrip =
    activeTab === 'footprint' ||
    activeTab === 'profile' ||
    activeTab === 'dom' ||
    (activeTab === 'arkenwell' && arkenwellSettings.layout === 'split');

  const connectionsLabel = fyersStatus.authenticated
    ? `FYERS: ${fyersStatus.fyId ?? 'Live'}`
    : deltaStatus.wsConnected
    ? 'Connections · Delta Live'
    : 'Connections';

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-[#0B0E14] text-[#E6EDF3]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="flex items-center justify-between gap-6 px-5 h-12 border-b border-[#1F2633] bg-[#0E121A] shrink-0">
        {/* Zone 1: Single-line Brand Wordmark */}
        <a
          href="#footprint"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('footprint');
          }}
          className="text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          ATAS Flow
        </a>

        {/* Zone 2: 5 Clean Single-Line Navigation Links */}
        <nav
          aria-label="Primary workspace views"
          className="flex items-center gap-6 overflow-x-auto"
        >
          {(
            [
              { id: 'footprint', label: 'Footprint' },
              { id: 'profile', label: 'Market Profile' },
              { id: 'dom', label: 'Smart DOM' },
              { id: 'arkenwell', label: 'Arkenwell' },
              { id: 'vps', label: 'VPS Deploy' },
            ] as const
          ).map((navItem) => {
            const isActive = activeTab === navItem.id;
            return (
              <button
                key={navItem.id}
                type="button"
                data-testid={`nav-${navItem.id}`}
                onClick={() => setActiveTab(navItem.id)}
                className={`relative h-12 text-xs font-medium transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                  isActive
                    ? 'text-white border-[#2563EB]'
                    : 'text-[#8B95A7] border-transparent hover:text-[#E6EDF3]'
                }`}
              >
                {navItem.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single Primary Action */}
        <div className="shrink-0">
          <button
            type="button"
            data-testid="open-connections-btn"
            onClick={() => setConnectionsOpen(true)}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap shrink-0 ${
              fyersStatus.authenticated
                ? 'bg-[#10B981]/15 text-[#34D399] border border-[#10B981]/40 hover:bg-[#10B981]/25'
                : 'bg-[#2563EB] text-white hover:bg-[#1D4ED8]'
            }`}
          >
            {connectionsLabel}
          </button>
        </div>
      </header>

      {/* Workspace Control Strip */}
      {showControlStrip && (
        <div className="flex flex-wrap xl:flex-nowrap items-center justify-between gap-x-2 gap-y-1.5 px-3.5 py-1.5 border-b border-[#1F2633] bg-[#11151E] shrink-0">
          {/* Left: Grouped 7-Instrument Selector + IST Date Filter + Real Quote Readout */}
          <div className="flex items-center gap-2 min-w-0">
            <label htmlFor="instrument-select" className="sr-only">
              Select Market Instrument
            </label>
            <select
              id="instrument-select"
              data-testid="instrument-select"
              value={slotKey}
              onChange={(e) =>
                handleInstrumentChange(e.target.value as InstrumentSlotKey)
              }
              className="max-w-[168px] px-2 py-1 text-xs font-semibold font-mono bg-[#0B0E14] border border-[#242D3E] rounded text-white focus:outline-none focus:border-[#2563EB] shrink-0"
            >
              <optgroup label="NSE F&O · SQLite Recorded (IST)">
                {nfoSlots.map((inst) => (
                  <option key={inst.slotKey} value={inst.slotKey}>
                    {inst.shortName}
                  </option>
                ))}
              </optgroup>
              <optgroup label="MCX · Rolling Live Only (IST)">
                {mcxSlots.map((inst) => (
                  <option key={inst.slotKey} value={inst.slotKey}>
                    {inst.shortName}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Delta Exchange India · 24/7 Live (IST)">
                {deltaSlots.map((inst) => (
                  <option key={inst.slotKey} value={inst.slotKey}>
                    {inst.shortName} (DELTA)
                  </option>
                ))}
              </optgroup>
            </select>

            {/* IST Date Filter for Persisted NIFTY/BANKNIFTY OR Live-Only Indicator */}
            {instrument.persistHistory ? (
              <div className="flex items-center gap-1 bg-[#0B0E14] border border-[#1F2633] rounded px-1.5 py-0.5 shrink-0">
                <Calendar className="w-3 h-3 text-[#8B95A7] shrink-0" />
                <label htmlFor="ist-date-select" className="sr-only">
                  Filter stored IST trading date
                </label>
                <select
                  id="ist-date-select"
                  data-testid="ist-date-select"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="max-w-[138px] bg-transparent text-[11px] font-mono text-[#C5D0DF] focus:outline-none"
                  title="Select IST trading date or Continuous multi-day scroll"
                >
                  <option value="continuous" className="bg-[#0B0E14]">
                    Multi-Day (IST)
                  </option>
                  {!hasTodayInDates && (
                    <option value={todayIst} className="bg-[#0B0E14]">
                      Today · {todayIst}
                    </option>
                  )}
                  {availableDates.map((d) => (
                    <option
                      key={d.dateIst}
                      value={d.dateIst}
                      className="bg-[#0B0E14]"
                    >
                      {formatIsoIstLabel(d.dateIst)} ({d.tickCount})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <span
                className="text-[11px] font-mono text-[#8B95A7] whitespace-nowrap shrink-0"
                data-testid="live-only-label"
              >
                Live · IST
              </span>
            )}

            {/* Live / Stored Quote Metadata (strictly real numbers or No Data) */}
            <div
              className="flex items-center gap-1.5 text-xs font-mono tabular-nums whitespace-nowrap min-w-0"
              data-testid="live-quote-strip"
            >
              <span className="text-sm font-bold text-white">
                {currentLtp > 0
                  ? formatPrice(currentLtp, instrument.decimals, instrument.currency)
                  : 'No Data'}
              </span>
              {currentLtp > 0 && dom && (
                <span className={changePct >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'}>
                  {changePct >= 0 ? '+' : ''}
                  {changePct.toFixed(2)}%
                </span>
              )}
              {volumeProfile.pocPrice > 0 && (
                <>
                  <span className="text-[#4B5568] hidden 2xl:inline" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-[#8B95A7] hidden 2xl:inline">
                    POC{' '}
                    <span className="text-[#F59E0B]">
                      {formatPrice(
                        volumeProfile.pocPrice,
                        instrument.decimals,
                        instrument.currency
                      )}
                    </span>
                  </span>
                </>
              )}
              {volumeProfile.totalVolume > 0 && (
                <>
                  <span className="text-[#4B5568] hidden 2xl:inline" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-[#8B95A7] hidden 2xl:inline">
                    Δ{' '}
                    <span
                      className={
                        volumeProfile.totalDelta >= 0
                          ? 'text-[#34D399]'
                          : 'text-[#F87171]'
                      }
                    >
                      {formatSignedQty(volumeProfile.totalDelta)}
                    </span>
                  </span>
                  <span className="text-[#4B5568] hidden 2xl:inline" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-[#8B95A7] hidden 2xl:inline">
                    Vol{' '}
                    <span className="text-[#E6EDF3]">
                      {formatCompactQty(volumeProfile.totalVolume)}
                    </span>
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Right: Timeframe, Cluster Mode, Step, Imbalance, Overlays, Background Recorder */}
          <div className="flex flex-wrap xl:flex-nowrap items-center gap-1.5 shrink-0">
            {/* Timeframe */}
            <div
              className="flex items-center bg-[#0B0E14] p-0.5 rounded border border-[#1F2633]"
              role="group"
              aria-label="Chart timeframe"
            >
              {TIMEFRAME_OPTIONS.map((tf) => (
                <button
                  key={tf.seconds}
                  type="button"
                  onClick={() => setTimeframeSec(tf.seconds)}
                  className={`px-1.5 py-1 text-[11px] font-mono rounded transition-colors whitespace-nowrap ${
                    timeframeSec === tf.seconds
                      ? 'bg-[#1D2535] text-white font-semibold'
                      : 'text-[#8B95A7] hover:text-[#E6EDF3]'
                  }`}
                >
                  {tf.label}
                </button>
              ))}
            </div>

            {/* Cluster Mode */}
            <div
              className="flex items-center bg-[#0B0E14] p-0.5 rounded border border-[#1F2633]"
              role="group"
              aria-label="Footprint cluster display mode"
            >
              {CLUSTER_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setClusterMode(m.id)}
                  className={`px-1.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                    clusterMode === m.id
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#8B95A7] hover:text-[#E6EDF3]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {/* Row Step */}
            <label htmlFor="step-select" className="sr-only">
              Footprint row price step
            </label>
            <select
              id="step-select"
              value={priceStep}
              onChange={(e) => setPriceStep(Number(e.target.value))}
              className="px-1.5 py-1 text-[11px] font-mono bg-[#0B0E14] border border-[#1F2633] rounded text-[#C5D0DF] focus:outline-none focus:border-[#2563EB]"
              title="Footprint Price Step"
            >
              {instrument.stepOptions.map((opt) => (
                <option key={opt} value={opt}>
                  Step {opt}
                </option>
              ))}
            </select>

            {/* Imbalance Ratio */}
            <label htmlFor="imbalance-ratio-select" className="sr-only">
              Diagonal imbalance ratio threshold
            </label>
            <select
              id="imbalance-ratio-select"
              value={overlays.imbalanceRatio}
              onChange={(e) =>
                setOverlays((prev) => ({
                  ...prev,
                  imbalanceRatio: Number(e.target.value),
                }))
              }
              className="px-1.5 py-1 text-[11px] font-mono bg-[#0B0E14] border border-[#1F2633] rounded text-[#C5D0DF] focus:outline-none focus:border-[#2563EB]"
              title="Diagonal Imbalance Ratio"
            >
              <option value={2}>Imb 200%</option>
              <option value={3}>Imb 300%</option>
              <option value={4}>Imb 400%</option>
            </select>

            {/* Overlay Toggles */}
            <div className="hidden lg:flex items-center bg-[#0B0E14] p-0.5 rounded border border-[#1F2633]">
              {(
                [
                  { key: 'showVolumeProfile', label: 'VP' },
                  { key: 'showVwap', label: 'VWAP' },
                  { key: 'showBigTrades', label: 'Big' },
                  { key: 'showStackedZones', label: 'Stacks' },
                  { key: 'showCvdPane', label: 'CVD' },
                  { key: 'showClusterStats', label: 'Stats' },
                ] as const
              ).map((ov) => (
                <button
                  key={ov.key}
                  type="button"
                  onClick={() => toggleOverlay(ov.key)}
                  aria-pressed={Boolean(overlays[ov.key])}
                  className={`px-1.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                    overlays[ov.key]
                      ? 'bg-[#1D2535] text-[#E6EDF3]'
                      : 'text-[#637086] hover:text-[#9BA6B8]'
                  }`}
                >
                  {ov.label}
                </button>
              ))}
            </div>

            {/* Background SQLite Recorder Manual Start / Stop */}
            <button
              type="button"
              onClick={handleToggleRecorder}
              disabled={recorderBusy}
              data-testid="recorder-toggle-btn"
              title={
                fyersStatus.authenticated
                  ? recorderStatus.running
                    ? 'NIFTY & BANKNIFTY futures are recording to SQLite in background. Click to stop manually.'
                    : 'Click to resume background SQLite recording for NIFTY & BANKNIFTY futures.'
                  : 'Connect FYERS API v3 once to start background SQLite recording.'
              }
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap ${
                recorderStatus.running
                  ? 'bg-[#EF4444]/12 text-[#FCA5A5] border-[#EF4444]/35 hover:bg-[#EF4444]/20'
                  : 'bg-[#0B0E14] text-[#C5D0DF] border-[#1F2633] hover:text-white hover:border-[#2E3A4F]'
              }`}
            >
              {recorderStatus.running ? (
                <>
                  <Square className="w-2.5 h-2.5 fill-current" />
                  Stop Rec
                </>
              ) : (
                <>
                  <CircleDot className="w-3 h-3 text-[#34D399]" />
                  {fyersStatus.authenticated ? 'Start Rec' : 'Recorder Off'}
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Optional Non-Intrusive Notice */}
      {feedNotice && activeTab !== 'vps' && (
        <div className="px-4 py-1.5 text-xs text-[#FCD34D] bg-[#F59E0B]/10 border-b border-[#F59E0B]/25 flex items-center justify-between shrink-0">
          <span>{feedNotice}</span>
          <button
            type="button"
            onClick={() => setFeedNotice(null)}
            className="text-[11px] underline hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Workspace Area */}
      <main className="flex-1 min-h-0 overflow-hidden">
        {activeTab === 'footprint' && (
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] xl:grid-cols-[1fr_340px] h-full min-h-0">
            <div className="min-w-0 min-h-0 h-full">
              {loadingTicks && footprintBars.length === 0 ? (
                <div className="flex items-center justify-center h-full text-xs text-[#8B95A7] font-mono">
                  Checking {instrument.shortName} order flow...
                </div>
              ) : (
                <FootprintChartCanvas
                  instrument={instrument}
                  bars={footprintBars}
                  volumeProfile={volumeProfile}
                  bigTrades={bigTrades}
                  clusterMode={clusterMode}
                  priceStep={priceStep}
                  ltp={currentLtp}
                  overlays={overlays}
                  hasMoreHistory={hasMoreHistory && selectedDate === 'continuous'}
                  loadingHistory={loadingHistory}
                  onLoadMoreHistory={handleLoadMoreHistory}
                  selectedDate={selectedDate}
                  onOpenConnections={() => setConnectionsOpen(true)}
                />
              )}
            </div>

            <aside className="hidden lg:grid grid-rows-[56%_44%] h-full min-h-0 overflow-hidden">
              <SmartDomPanel
                instrument={instrument}
                dom={dom}
                volumeProfile={volumeProfile}
                compact
              />
              <SmartTapePanel
                instrument={instrument}
                entries={smartTapeEntries}
                totalTickCount={ticks.length}
                sideFilter={tapeSide}
                onSideFilterChange={setTapeSide}
                minQty={tapeMinQty}
                onMinQtyChange={setTapeMinQty}
                aggregateSweeps={tapeAggregate}
                onAggregateSweepsChange={setTapeAggregate}
              />
            </aside>
          </div>
        )}

        {activeTab === 'profile' && (
          <MarketProfileView
            instrument={instrument}
            tpo={tpoProfile}
            volumeProfile={volumeProfile}
            ltp={currentLtp}
          />
        )}

        {activeTab === 'dom' && (
          <div className="grid grid-cols-1 md:grid-cols-2 h-full min-h-0">
            <SmartDomPanel
              instrument={instrument}
              dom={dom}
              volumeProfile={volumeProfile}
            />
            <SmartTapePanel
              instrument={instrument}
              entries={smartTapeEntries}
              totalTickCount={ticks.length}
              sideFilter={tapeSide}
              onSideFilterChange={setTapeSide}
              minQty={tapeMinQty}
              onMinQtyChange={setTapeMinQty}
              aggregateSweeps={tapeAggregate}
              onAggregateSweepsChange={setTapeAggregate}
            />
          </div>
        )}

        {activeTab === 'arkenwell' &&
          (arkenwellSettings.layout === 'split' ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 h-full min-h-0">
              <div className="min-w-0 min-h-0 h-full">
                <FootprintChartCanvas
                  instrument={instrument}
                  bars={footprintBars}
                  volumeProfile={volumeProfile}
                  bigTrades={bigTrades}
                  clusterMode={clusterMode}
                  priceStep={priceStep}
                  ltp={currentLtp}
                  overlays={overlays}
                  hasMoreHistory={hasMoreHistory && selectedDate === 'continuous'}
                  loadingHistory={loadingHistory}
                  onLoadMoreHistory={handleLoadMoreHistory}
                  selectedDate={selectedDate}
                  onOpenConnections={() => setConnectionsOpen(true)}
                />
              </div>
              <ArkenwellView
                settings={arkenwellSettings}
                onSettingsSaved={setArkenwellSettings}
                activeInstrument={instrument}
                ltp={currentLtp}
                volumeProfile={volumeProfile}
                compact
              />
            </div>
          ) : (
            <ArkenwellView
              settings={arkenwellSettings}
              onSettingsSaved={setArkenwellSettings}
              activeInstrument={instrument}
              ltp={currentLtp}
              volumeProfile={volumeProfile}
            />
          ))}

        {activeTab === 'vps' && <VpsDeployView />}
      </main>

      {/* Unified Connections Modal (FYERS + Rolling Contracts + Delta Exchange India) */}
      <ConnectionsModal
        isOpen={connectionsOpen}
        onClose={() => setConnectionsOpen(false)}
        fyersStatus={fyersStatus}
        deltaStatus={deltaStatus}
        recorderStatus={recorderStatus}
        contracts={contracts}
        contractsUpdatedAt={contractsUpdatedAt}
        onFyersAuthenticated={({
          sessionToken: nextToken,
          profileName,
          fyId,
          appIdMasked,
        }) => {
          setSessionToken(nextToken);
          setFyersStatus((prev) => ({
            ...prev,
            authenticated: true,
            profileName,
            fyId,
            appIdMasked,
          }));
          void refreshAllStatuses(nextToken);
        }}
        onFyersDisconnect={handleDisconnectFyers}
        onDeltaStatusChange={setDeltaStatus}
        onRefreshContracts={refreshContracts}
      />
    </div>
  );
}
