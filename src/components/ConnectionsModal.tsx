import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  LogOut,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  DeltaAuthStatus,
  FyersAuthStatus,
  InstrumentSlotConfig,
  RecorderStatus,
} from '../quant/types';
import { formatIstDateTime } from '../utils/formatters';

interface ConnectionsModalProps {
  isOpen: boolean;
  onClose: () => void;
  fyersStatus: FyersAuthStatus;
  deltaStatus: DeltaAuthStatus;
  recorderStatus: RecorderStatus;
  contracts: InstrumentSlotConfig[];
  contractsUpdatedAt: number | null;
  onFyersAuthenticated: (payload: {
    sessionToken: string;
    profileName?: string;
    fyId?: string;
    appIdMasked?: string;
  }) => void;
  onFyersDisconnect: () => Promise<void>;
  onDeltaStatusChange: (status: DeltaAuthStatus) => void;
  onRefreshContracts: () => Promise<void>;
}

type ModalTab = 'fyers-oauth' | 'fyers-code' | 'fyers-token' | 'contracts' | 'delta';

export const ConnectionsModal: React.FC<ConnectionsModalProps> = ({
  isOpen,
  onClose,
  fyersStatus,
  deltaStatus,
  recorderStatus,
  contracts,
  contractsUpdatedAt,
  onFyersAuthenticated,
  onFyersDisconnect,
  onDeltaStatusChange,
  onRefreshContracts,
}) => {
  const [tab, setTab] = useState<ModalTab>('fyers-oauth');

  // FYERS form state
  const [appId, setAppId] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [authCode, setAuthCode] = useState('');
  const [accessToken, setAccessToken] = useState('');

  // Delta Exchange India form state
  const [deltaKey, setDeltaKey] = useState('');
  const [deltaSecret, setDeltaSecret] = useState('');

  const [loading, setLoading] = useState(false);
  const [refreshingContracts, setRefreshingContracts] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);

  const callbackUri =
    typeof window !== 'undefined'
      ? `${window.location.origin}/auth/fyers/callback`
      : fyersStatus.redirectUri;

  useEffect(() => {
    if (!isOpen) return;
    const handleMessage = (event: MessageEvent) => {
      const data = event.data as
        | {
            type?: string;
            sessionToken?: string;
            profileName?: string;
            fyId?: string;
            appIdMasked?: string;
            error?: string;
          }
        | undefined;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'FYERS_OAUTH_SUCCESS' && data.sessionToken) {
        setError(null);
        setLoading(false);
        onFyersAuthenticated({
          sessionToken: data.sessionToken,
          profileName: data.profileName,
          fyId: data.fyId,
          appIdMasked: data.appIdMasked,
        });
        setNotice('FYERS API v3 connected and persistent NIFTY/BANKNIFTY background recorder started.');
      } else if (data.type === 'FYERS_OAUTH_ERROR') {
        setLoading(false);
        setError(data.error ?? 'FYERS OAuth authentication failed.');
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [isOpen, onFyersAuthenticated]);

  if (!isOpen) return null;

  const clearFeedback = () => {
    setError(null);
    setNotice(null);
  };

  const copyRedirectUri = async () => {
    try {
      await navigator.clipboard.writeText(callbackUri);
      setCopiedUri(true);
      setTimeout(() => setCopiedUri(false), 1600);
    } catch {
      setCopiedUri(false);
    }
  };

  const handleStartOAuthPopup = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setLoading(true);
    try {
      const res = await fetch('/api/fyers/auth-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: appId.trim() || undefined,
          secretKey: secretKey.trim() || undefined,
          redirectUri: callbackUri,
        }),
      });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        throw new Error(data.error ?? 'Unable to generate FYERS login URL.');
      }
      const popup = window.open(
        data.url,
        'fyers_v3_oauth',
        'width=540,height=680,noopener=false'
      );
      if (!popup) {
        setError('Browser blocked the FYERS login popup. Allow popups or use the FYERS Auth Code tab.');
        setLoading(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start FYERS OAuth.');
      setLoading(false);
    }
  };

  const handleExchangeCode = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!authCode.trim()) {
      setError('Paste the auth_code parameter returned by FYERS.');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/fyers/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: appId.trim() || undefined,
          secretKey: secretKey.trim() || undefined,
          authCode: authCode.trim(),
        }),
      });
      const data = (await res.json()) as {
        sessionToken?: string;
        profileName?: string;
        fyId?: string;
        appIdMasked?: string;
        error?: string;
      };
      if (!res.ok || !data.sessionToken) {
        throw new Error(data.error ?? 'FYERS auth_code validation failed.');
      }
      onFyersAuthenticated({
        sessionToken: data.sessionToken,
        profileName: data.profileName,
        fyId: data.fyId,
        appIdMasked: data.appIdMasked,
      });
      setAuthCode('');
      setSecretKey('');
      setNotice('FYERS API v3 connected and persistent background recorder started.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Auth code exchange failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyToken = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!accessToken.trim()) {
      setError('Enter a valid FYERS v3 access_token.');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/fyers/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: appId.trim() || undefined,
          accessToken: accessToken.trim(),
        }),
      });
      const data = (await res.json()) as {
        sessionToken?: string;
        profileName?: string;
        fyId?: string;
        appIdMasked?: string;
        error?: string;
      };
      if (!res.ok || !data.sessionToken) {
        throw new Error(data.error ?? 'FYERS access_token verification failed.');
      }
      onFyersAuthenticated({
        sessionToken: data.sessionToken,
        profileName: data.profileName,
        fyId: data.fyId,
        appIdMasked: data.appIdMasked,
      });
      setAccessToken('');
      setNotice('FYERS v3 daily token verified and background recorder started.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Token verification failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleDeltaConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!deltaKey.trim() || !deltaSecret.trim()) {
      setError('Enter both Delta Exchange India API Key and API Secret.');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/delta/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: deltaKey.trim(),
          apiSecret: deltaSecret.trim(),
        }),
      });
      const data = (await res.json()) as {
        status?: DeltaAuthStatus;
        error?: string;
      };
      if (!res.ok || !data.status) {
        throw new Error(data.error ?? 'Delta Exchange India verification failed.');
      }
      onDeltaStatusChange(data.status);
      setDeltaSecret('');
      setNotice('Delta Exchange India API key verified via HMAC-SHA256.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delta Exchange India authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleDeltaDisconnect = async () => {
    clearFeedback();
    setLoading(true);
    try {
      const res = await fetch('/api/delta/disconnect', { method: 'POST' });
      const data = (await res.json()) as { status?: DeltaAuthStatus };
      if (data.status) {
        onDeltaStatusChange(data.status);
      }
      setNotice('Delta Exchange India private key cleared. Public 24/7 BTC/ETH feed stays active.');
    } finally {
      setLoading(false);
    }
  };

  const handleRefreshMaster = async () => {
    clearFeedback();
    setRefreshingContracts(true);
    try {
      await onRefreshContracts();
      setNotice('Rolling contract list refreshed from official FYERS NFO & MCX masters.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to refresh FYERS masters.');
    } finally {
      setRefreshingContracts(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="connections-modal-title"
      data-testid="connections-modal"
    >
      <div className="w-full max-w-2xl bg-[#11151E] border border-[#222B3B] rounded-lg shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#1F2633] shrink-0">
          <div className="flex items-center gap-2.5">
            <KeyRound className="w-4 h-4 text-[#3B82F6]" />
            <div>
              <h2
                id="connections-modal-title"
                className="text-sm font-semibold text-[#E6EDF3]"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                Data Feeds &amp; API Connections
              </h2>
              <p className="text-[11px] text-[#8B95A7]">
                FYERS API v3 (NFO SQLite Recorder + MCX Live) · Delta Exchange India (BTC/ETH 24/7 IST)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Connections dialog"
            className="p-1.5 text-[#8B95A7] hover:text-white rounded hover:bg-[#1B2230] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 5 Functional Sub-Tabs */}
        <div
          className="flex border-b border-[#1F2633] px-5 bg-[#0E121A] overflow-x-auto shrink-0"
          role="tablist"
        >
          {(
            [
              { id: 'fyers-oauth', label: 'FYERS OAuth' },
              { id: 'fyers-code', label: 'FYERS Auth Code' },
              { id: 'fyers-token', label: 'FYERS Token' },
              { id: 'contracts', label: 'Contracts' },
              { id: 'delta', label: 'Delta India' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              data-testid={`connections-tab-${item.id}`}
              onClick={() => {
                setTab(item.id);
                clearFeedback();
              }}
              className={`px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                tab === item.id
                  ? 'border-[#2563EB] text-white'
                  : 'border-transparent text-[#8B95A7] hover:text-[#E6EDF3]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* Scrollable Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {/* Active FYERS Session Banner (shown on FYERS tabs) */}
          {tab.startsWith('fyers') && fyersStatus.authenticated && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-[#10B981]/10 border border-[#10B981]/30 rounded">
              <div className="flex items-center gap-2.5 min-w-0">
                <ShieldCheck className="w-4 h-4 text-[#34D399] shrink-0" />
                <div className="text-xs min-w-0">
                  <div className="font-semibold text-[#34D399] truncate">
                    FYERS Connected — {fyersStatus.profileName ?? fyersStatus.fyId ?? 'Active Session'}
                  </div>
                  <div className="text-[11px] font-mono text-[#9BA6B8]">
                    {fyersStatus.fyId ? `ID: ${fyersStatus.fyId} · ` : ''}
                    Recorder: {recorderStatus.running ? 'Running in Background' : 'Stopped'} ·
                    Saved: {recorderStatus.persistedTotals.NIFTY_FUT + recorderStatus.persistedTotals.BANKNIFTY_FUT} ticks
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  await onFyersDisconnect();
                  setNotice('FYERS session revoked and background recorder stopped.');
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#F87171] bg-[#EF4444]/10 hover:bg-[#EF4444]/20 border border-[#EF4444]/30 rounded transition-colors whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                Disconnect
              </button>
            </div>
          )}

          {/* Tab 1: FYERS OAuth Popup */}
          {tab === 'fyers-oauth' && (
            <form onSubmit={handleStartOAuthPopup} className="space-y-4">
              <div className="p-3 bg-[#0B0E14] border border-[#1F2633] rounded space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[#8B95A7]">
                    FYERS Redirect URI (register in myapi.fyers.in)
                  </span>
                  <button
                    type="button"
                    onClick={copyRedirectUri}
                    className="inline-flex items-center gap-1 text-[11px] text-[#60A5FA] hover:text-white"
                  >
                    {copiedUri ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedUri ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div className="text-[11px] font-mono text-[#C5D0DF] break-all">
                  {callbackUri}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-[#9BA6B8] mb-1">
                    FYERS App ID {fyersStatus.hasEnvCredentials ? '(optional — set on VPS)' : ''}
                  </label>
                  <input
                    type="text"
                    value={appId}
                    onChange={(e) => setAppId(e.target.value)}
                    placeholder="e.g. XXXXXXXX-100"
                    className="w-full px-3 py-2 text-xs font-mono bg-[#0B0E14] border border-[#242D3E] rounded text-[#E6EDF3] placeholder-[#525E74] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#9BA6B8] mb-1">
                    FYERS Secret Key {fyersStatus.hasEnvCredentials ? '(optional — set on VPS)' : ''}
                  </label>
                  <input
                    type="password"
                    value={secretKey}
                    onChange={(e) => setSecretKey(e.target.value)}
                    placeholder="Server-side SHA-256 verification"
                    className="w-full px-3 py-2 text-xs font-mono bg-[#0B0E14] border border-[#242D3E] rounded text-[#E6EDF3] placeholder-[#525E74] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
              </div>

              <p className="text-[11px] text-[#8B95A7] leading-relaxed">
                Authenticating once starts the server-side FYERS v3 WebSocket recorder in the background.
                NIFTY &amp; BANKNIFTY current-month futures are persisted to SQLite even if you close this tab;
                MCX Crude, Natural Gas, and Next-Month Gold stream live-only.
              </p>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded transition-colors"
              >
                {loading ? 'Opening FYERS Login...' : 'Sign in with FYERS API v3'}
              </button>
            </form>
          )}

          {/* Tab 2: FYERS Auth Code Exchange */}
          {tab === 'fyers-code' && (
            <form onSubmit={handleExchangeCode} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-[#9BA6B8] mb-1">
                    FYERS App ID
                  </label>
                  <input
                    type="text"
                    value={appId}
                    onChange={(e) => setAppId(e.target.value)}
                    placeholder="XXXXXXXX-100"
                    className="w-full px-3 py-2 text-xs font-mono bg-[#0B0E14] border border-[#242D3E] rounded text-[#E6EDF3] placeholder-[#525E74] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#9BA6B8] mb-1">
                    FYERS Secret Key
                  </label>
                  <input
                    type="password"
                    value={secretKey}
                    onChange={(e) => setSecretKey(e.target.value)}
                    placeholder="Used on server only"
                    className="w-full px-3 py-2 text-xs font-mono bg-[#0B0E14] border border-[#242D3E] rounded text-[#E6EDF3] placeholder-[#525E74] focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#9BA6B8] mb-1">
                  FYERS auth_code
                </label>
                <textarea
                  rows={3}
                  value={authCode}
                  onChange={(e) => setAuthCode(e.target.value)}
                  placeholder="Paste the auth_code returned in your FYERS redirect URL..."
                  className="w-full px-3 py-2 text-xs font-mono bg-[#0B0E14] border border-[#242D3E] rounded text-[#E6EDF3] placeholder-[#525E74] focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded transition-colors"
              >
                {loading ? 'Validating auth_code...' : 'Validate & Start Background Recorder'}
              </button>
            </form>
          )}

          {/* Tab 3: FYERS Daily Access Token */}
          {tab === 'fyers-token' && (
            <form onSubmit={handleVerifyToken} className="space-y-3">
              <div>
                <label className="block text-[11px] font-medium text-[#9BA6B8] mb-1">
                  FYERS App ID {fyersStatus.hasEnvCredentials ? '(optional if set in .env)' : ''}
                </label>
                <input
                  type="text"
                  value={appId}
                  onChange={(e) => setAppId(e.target.value)}
                  placeholder="XXXXXXXX-100"
                  className="w-full px-3 py-2 text-xs font-mono bg-[#0B0E14] border border-[#242D3E] rounded text-[#E6EDF3] placeholder-[#525E74] focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#9BA6B8] mb-1">
                  Daily FYERS v3 Access Token
                </label>
                <textarea
                  rows={3}
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder="Paste daily FYERS v3 access_token (verified via /api/v3/profile)..."
                  className="w-full px-3 py-2 text-xs font-mono bg-[#0B0E14] border border-[#242D3E] rounded text-[#E6EDF3] placeholder-[#525E74] focus:outline-none focus:border-[#2563EB]"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded transition-colors"
              >
                {loading ? 'Verifying Token...' : 'Verify Token & Start Background Recorder'}
              </button>
            </form>
          )}

          {/* Tab 4: Rolling Contracts Table */}
          {tab === 'contracts' && (
            <div className="space-y-3" data-testid="contracts-tab-panel">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-[#8B95A7]">
                  Active rolling contracts resolved from FYERS official NFO/MCX symbol masters &amp; Delta India.
                  {contractsUpdatedAt && (
                    <span className="ml-1 font-mono text-[#C5D0DF]">
                      Synced {formatIstDateTime(contractsUpdatedAt)}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleRefreshMaster}
                  disabled={refreshingContracts}
                  data-testid="refresh-contracts-btn"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#E6EDF3] bg-[#181E2A] hover:bg-[#232C3D] border border-[#253045] rounded transition-colors"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshingContracts ? 'animate-spin' : ''}`} />
                  Refresh FYERS Master
                </button>
              </div>

              <div className="border border-[#1F2633] rounded overflow-hidden">
                <table className="w-full border-collapse text-[11px] font-mono tabular-nums">
                  <thead className="bg-[#0E121A] border-b border-[#1F2633] text-[10px] font-sans text-[#8B95A7]">
                    <tr>
                      <th className="py-2 px-2.5 text-left font-medium">Slot</th>
                      <th className="py-2 px-2.5 text-left font-medium">Active Ticker</th>
                      <th className="py-2 px-2.5 text-right font-medium">Lot / Tick</th>
                      <th className="py-2 px-2.5 text-left font-medium">Storage</th>
                      <th className="py-2 px-2.5 text-left font-medium">Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {contracts.map((c) => (
                      <tr key={c.slotKey} className="border-b border-[#181E2A] last:border-b-0">
                        <td className="py-2 px-2.5 text-[#E6EDF3] font-sans font-medium">
                          {c.shortName}
                        </td>
                        <td className="py-2 px-2.5 text-[#60A5FA]">{c.symbol}</td>
                        <td className="py-2 px-2.5 text-right text-[#C5D0DF]">
                          {c.lotSize} / {c.tickSize}
                        </td>
                        <td className="py-2 px-2.5 font-sans">
                          <span className={c.persistHistory ? 'text-[#34D399]' : 'text-[#8B95A7]'}>
                            {c.persistHistory ? 'SQLite Recorded' : 'Live Only'}
                          </span>
                        </td>
                        <td className="py-2 px-2.5 font-sans text-[#8B95A7]">
                          {c.resolutionSource === 'fyers-master'
                            ? 'FYERS Master'
                            : c.resolutionSource === 'delta-static'
                            ? 'Delta India'
                            : 'Calendar Fallback'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Tab 5: Delta Exchange India (BTCUSD & ETHUSD) */}
          {tab === 'delta' && (
            <div className="space-y-4" data-testid="delta-tab-panel">
              <div className="p-3.5 bg-[#0B0E14] border border-[#1F2633] rounded space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#E6EDF3]">
                    Delta Exchange India Live Stream (BTCUSD &amp; ETHUSD)
                  </span>
                  <span
                    className={`font-mono text-[11px] font-semibold ${
                      deltaStatus.wsConnected ? 'text-[#34D399]' : 'text-[#F59E0B]'
                    }`}
                  >
                    {deltaStatus.wsConnected ? 'WS Connected (24/7 IST)' : 'Connecting...'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono text-[#8B95A7]">
                  <span>Endpoint: wss://socket.india.delta.exchange</span>
                  <span>BTCUSD ticks: {deltaStatus.liveCounts.BTCUSD}</span>
                  <span>ETHUSD ticks: {deltaStatus.liveCounts.ETHUSD}</span>
                </div>
                {deltaStatus.lastError && (
                  <div className="text-[11px] text-[#F59E0B]">{deltaStatus.lastError}</div>
                )}
              </div>

              {deltaStatus.authenticated && (
                <div className="flex items-center justify-between gap-3 px-4 py-3 bg-[#10B981]/10 border border-[#10B981]/30 rounded">
                  <div className="text-xs">
                    <div className="font-semibold text-[#34D399]">
                      Delta Exchange India API Key Verified
                    </div>
                    <div className="text-[11px] font-mono text-[#9BA6B8]">
                      Account: {deltaStatus.accountEmail ?? 'Authenticated via HMAC-SHA256'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleDeltaDisconnect}
                    disabled={loading}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#F87171] bg-[#EF4444]/10 hover:bg-[#EF4444]/20 border border-[#EF4444]/30 rounded transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Disconnect
                  </button>
                </div>
              )}

              <form onSubmit={handleDeltaConnect} className="space-y-3">
                <p className="text-[11px] text-[#8B95A7] leading-relaxed">
                  Public BTCUSD &amp; ETHUSD trades and L2 order book stream automatically without login.
                  Optionally enter your Delta Exchange India API Key &amp; Secret to verify your account via server-side HMAC-SHA256.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-[#9BA6B8] mb-1">
                      Delta India API Key
                    </label>
                    <input
                      type="text"
                      value={deltaKey}
                      onChange={(e) => setDeltaKey(e.target.value)}
                      placeholder="API key from india.delta.exchange"
                      className="w-full px-3 py-2 text-xs font-mono bg-[#0B0E14] border border-[#242D3E] rounded text-[#E6EDF3] placeholder-[#525E74] focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[#9BA6B8] mb-1">
                      Delta India API Secret
                    </label>
                    <input
                      type="password"
                      value={deltaSecret}
                      onChange={(e) => setDeltaSecret(e.target.value)}
                      placeholder="Signed strictly on backend"
                      className="w-full px-3 py-2 text-xs font-mono bg-[#0B0E14] border border-[#242D3E] rounded text-[#E6EDF3] placeholder-[#525E74] focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  data-testid="delta-connect-btn"
                  className="w-full py-2.5 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded transition-colors"
                >
                  {loading ? 'Verifying with api.india.delta.exchange...' : 'Verify Delta Exchange India API Key'}
                </button>
              </form>
            </div>
          )}

          {/* Feedback Banners */}
          {error && (
            <div
              className="px-3 py-2 text-xs text-[#FCA5A5] bg-[#EF4444]/10 border border-[#EF4444]/30 rounded"
              role="alert"
            >
              {error}
            </div>
          )}
          {notice && (
            <div className="px-3 py-2 text-xs text-[#6EE7B7] bg-[#10B981]/10 border border-[#10B981]/30 rounded">
              {notice}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
