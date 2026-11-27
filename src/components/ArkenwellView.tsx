import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Columns2,
  Copy,
  ExternalLink,
  Link2,
  Maximize,
  RefreshCw,
} from 'lucide-react';
import type {
  ArkenwellSettings,
  InstrumentSlotConfig,
  VolumeProfileSummary,
} from '../quant/types';

interface ArkenwellViewProps {
  settings: ArkenwellSettings;
  onSettingsSaved: (next: ArkenwellSettings) => void;
  activeInstrument: InstrumentSlotConfig;
  ltp: number;
  volumeProfile: VolumeProfileSummary;
  compact?: boolean;
}

export const ArkenwellView: React.FC<ArkenwellViewProps> = ({
  settings,
  onSettingsSaved,
  activeInstrument,
  ltp,
  volumeProfile,
  compact = false,
}) => {
  const [urlInput, setUrlInput] = useState(settings.url);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState<string | null>(null);
  const [iframeKey, setIframeKey] = useState(0);
  const [copiedBridge, setCopiedBridge] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    setUrlInput(settings.url);
  }, [settings.url]);

  // Push real-time order-flow context into the embedded Arkenwell iframe via postMessage
  useEffect(() => {
    if (!settings.url || !iframeRef.current?.contentWindow) return;
    try {
      const targetOrigin = new URL(settings.url).origin;
      iframeRef.current.contentWindow.postMessage(
        {
          type: 'ATAS_FLOW_CONTEXT',
          payload: {
            timezone: 'Asia/Kolkata',
            slotKey: activeInstrument.slotKey,
            symbol: activeInstrument.symbol,
            exchange: activeInstrument.exchange,
            ltp: ltp > 0 ? ltp : null,
            poc: volumeProfile.pocPrice || null,
            vah: volumeProfile.vahPrice || null,
            val: volumeProfile.valPrice || null,
            sessionDelta: volumeProfile.totalDelta,
            sessionVolume: volumeProfile.totalVolume,
            ts: Date.now(),
          },
        },
        targetOrigin
      );
    } catch {
      // Ignore if iframe origin is not yet ready or URL is empty
    }
  }, [settings.url, activeInstrument, ltp, volumeProfile]);

  const saveSettings = async (nextUrl: string, nextLayout: 'full' | 'split') => {
    setError(null);
    setSavedToast(null);
    setSaving(true);
    try {
      const res = await fetch('/api/settings/arkenwell', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: nextUrl.trim(), layout: nextLayout }),
      });
      const data = (await res.json()) as ArkenwellSettings & { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Invalid Arkenwell URL.');
      }
      onSettingsSaved({ url: data.url, layout: data.layout });
      setSavedToast(
        data.url
          ? 'Arkenwell dashboard URL saved to SQLite.'
          : 'Arkenwell URL cleared.'
      );
      setTimeout(() => setSavedToast(null), 2400);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save Arkenwell settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void saveSettings(urlInput, settings.layout);
  };

  const handleLayoutToggle = (nextLayout: 'full' | 'split') => {
    void saveSettings(settings.url, nextLayout);
  };

  const bridgeUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/bridge/orderflow?slot=${activeInstrument.slotKey}`
      : `/api/bridge/orderflow?slot=${activeInstrument.slotKey}`;

  const copyBridgeUrl = async () => {
    try {
      await navigator.clipboard.writeText(bridgeUrl);
      setCopiedBridge(true);
      setTimeout(() => setCopiedBridge(false), 1600);
    } catch {
      setCopiedBridge(false);
    }
  };

  return (
    <div
      className="flex flex-col h-full min-h-0 bg-[#0B0E14] border-l border-[#1F2633]"
      data-testid="arkenwell-view"
    >
      {/* Top Integration Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-[#1F2633] bg-[#11151E] shrink-0">
        <form
          onSubmit={handleSubmit}
          className="flex items-center gap-2 flex-1 min-w-[260px]"
        >
          <Link2 className="w-3.5 h-3.5 text-[#60A5FA] shrink-0" />
          <label htmlFor="arkenwell-url-input" className="sr-only">
            Arkenwell Dashboard URL
          </label>
          <input
            id="arkenwell-url-input"
            type="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="https://your-arkenwell-app-url (AI Studio shared URL or VPS URL)"
            className="flex-1 min-w-0 px-2.5 py-1 text-xs font-mono bg-[#0B0E14] border border-[#242D3E] rounded text-[#E6EDF3] placeholder-[#525E74] focus:outline-none focus:border-[#2563EB]"
          />
          <button
            type="submit"
            disabled={saving}
            data-testid="arkenwell-save-btn"
            className="px-3 py-1 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 rounded transition-colors whitespace-nowrap shrink-0"
          >
            {saving ? 'Saving...' : 'Save & Load'}
          </button>
        </form>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Layout Switcher: Full View vs Split View */}
          <div className="flex items-center bg-[#0B0E14] p-0.5 rounded border border-[#1F2633]">
            <button
              type="button"
              onClick={() => handleLayoutToggle('full')}
              data-testid="arkenwell-layout-full"
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                settings.layout === 'full'
                  ? 'bg-[#1D2535] text-white'
                  : 'text-[#8B95A7] hover:text-[#E6EDF3]'
              }`}
            >
              <Maximize className="w-3 h-3" />
              Full
            </button>
            <button
              type="button"
              onClick={() => handleLayoutToggle('split')}
              data-testid="arkenwell-layout-split"
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                settings.layout === 'split'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#8B95A7] hover:text-[#E6EDF3]'
              }`}
            >
              <Columns2 className="w-3 h-3" />
              Split + Footprint
            </button>
          </div>

          {settings.url && (
            <>
              <button
                type="button"
                onClick={() => setIframeKey((k) => k + 1)}
                aria-label="Reload Arkenwell dashboard"
                className="p-1.5 text-[#9BA6B8] hover:text-white bg-[#0B0E14] border border-[#1F2633] rounded transition-colors"
                title="Reload Arkenwell iframe"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
              <a
                href={settings.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[#C5D0DF] hover:text-white bg-[#181E2A] hover:bg-[#232C3D] border border-[#253045] rounded transition-colors whitespace-nowrap"
              >
                <ExternalLink className="w-3 h-3" />
                Open
              </a>
            </>
          )}
        </div>
      </div>

      {/* Inline Validation / Save Feedback */}
      {error && (
        <div
          className="px-4 py-1.5 text-xs text-[#FCA5A5] bg-[#EF4444]/10 border-b border-[#EF4444]/30 shrink-0"
          role="alert"
        >
          {error}
        </div>
      )}
      {savedToast && (
        <div className="px-4 py-1.5 text-xs text-[#6EE7B7] bg-[#10B981]/10 border-b border-[#10B981]/30 shrink-0">
          {savedToast}
        </div>
      )}

      {/* Embedded Arkenwell Viewport OR Setup Blueprint */}
      <div className="flex-1 min-h-0 relative bg-[#0B0E14]">
        {settings.url ? (
          <iframe
            key={iframeKey}
            ref={iframeRef}
            src={settings.url}
            title="Arkenwell Dashboard"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            className="w-full h-full border-0 bg-[#0B0E14]"
            data-testid="arkenwell-iframe"
          />
        ) : (
          <div className="h-full overflow-y-auto flex items-center justify-center p-6">
            <div className="max-w-xl w-full space-y-5 bg-[#11151E] border border-[#1F2633] rounded-md p-6">
              <div>
                <h2
                  className="text-base font-semibold text-[#E6EDF3] tracking-tight"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  Connect Your Arkenwell Dashboard
                </h2>
                <p className="text-xs text-[#8B95A7] mt-1 leading-relaxed">
                  Paste your deployed Arkenwell URL (from AI Studio My Apps or your VPS, e.g.{' '}
                  <code className="font-mono text-[#C5D0DF]">https://arkenwell.yourdomain.in</code> or{' '}
                  <code className="font-mono text-[#C5D0DF]">http://localhost:3001</code>) in the bar above
                  and click <span className="text-[#E6EDF3] font-medium">Save &amp; Load</span>.
                </p>
              </div>

              <div className="space-y-2 border-t border-[#1F2633] pt-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#E6EDF3]">
                    Live Order-Flow JSON Bridge (IST)
                  </span>
                  <button
                    type="button"
                    onClick={copyBridgeUrl}
                    className="inline-flex items-center gap-1 text-[11px] text-[#60A5FA] hover:text-white"
                  >
                    {copiedBridge ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedBridge ? 'Copied' : 'Copy URL'}
                  </button>
                </div>
                <p className="text-[11px] text-[#8B95A7]">
                  Arkenwell can fetch active LTP, POC, VAH/VAL, and Session Delta from ATAS Flow via REST
                  or listen to <code className="font-mono text-[#C5D0DF]">window.addEventListener(&apos;message&apos;)</code>{' '}
                  for <code className="font-mono text-[#C5D0DF]">ATAS_FLOW_CONTEXT</code> events.
                </p>
                <div className="px-3 py-2 bg-[#0B0E14] border border-[#1F2633] rounded text-[11px] font-mono text-[#93C5FD] break-all">
                  {bridgeUrl}
                </div>
              </div>

              {!compact && (
                <div className="text-[11px] text-[#8B95A7] border-t border-[#1F2633] pt-3">
                  Tip: You can also pre-configure <code className="font-mono text-[#C5D0DF]">ARKENWELL_URL</code> in your VPS{' '}
                  <code className="font-mono text-[#C5D0DF]">.env</code> file, or host both apps behind the single Nginx reverse proxy config in the{' '}
                  <span className="text-[#E6EDF3]">VPS Deploy</span> tab.
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
