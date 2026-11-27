import React, { useEffect, useRef } from 'react';
import { Crosshair, Layers } from 'lucide-react';
import type {
  InstrumentSlotConfig,
  SmartDomSnapshot,
  VolumeProfileSummary,
} from '../quant/types';
import { formatCompactQty, formatPrice } from '../utils/formatters';

interface SmartDomPanelProps {
  instrument: InstrumentSlotConfig;
  dom: SmartDomSnapshot | null;
  volumeProfile: VolumeProfileSummary;
  compact?: boolean;
}

export const SmartDomPanel: React.FC<SmartDomPanelProps> = ({
  instrument,
  dom,
  volumeProfile,
  compact = false,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const ltpRowRef = useRef<HTMLTableRowElement | null>(null);
  const lastCenteredSlotRef = useRef<string | null>(null);

  const centerOnLtp = (smooth = true) => {
    const container = scrollContainerRef.current;
    const row = ltpRowRef.current;
    if (!container || !row) return;
    const targetTop =
      row.offsetTop - container.clientHeight / 2 + row.clientHeight / 2;
    container.scrollTo({
      top: Math.max(0, targetTop),
      behavior: smooth ? 'smooth' : 'auto',
    });
  };

  useEffect(() => {
    if (!dom || dom.levels.length === 0) return;
    if (lastCenteredSlotRef.current !== dom.slotKey) {
      lastCenteredSlotRef.current = dom.slotKey;
      requestAnimationFrame(() => centerOnLtp(false));
    }
  }, [dom]);

  if (!dom || dom.levels.length === 0) {
    return (
      <section
        aria-label="Smart DOM Order Book"
        className="flex flex-col h-full min-h-0 bg-[#11151E] border-l border-[#1F2633]"
        data-testid="smart-dom-panel"
      >
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[#1F2633] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-xs font-semibold tracking-tight text-[#E6EDF3] whitespace-nowrap">
              Smart DOM
            </h2>
            <span className="text-[11px] font-mono tabular-nums text-[#8B95A7] truncate">
              {instrument.shortName}
            </span>
          </div>
        </div>
        <div
          className="flex-1 flex flex-col items-center justify-center p-5 text-center"
          data-testid="smart-dom-empty"
        >
          <Layers className="w-5 h-5 text-[#4B5568] mb-2" />
          <div className="text-xs font-medium text-[#C5D0DF]">No Live Depth Available</div>
          <p className="text-[11px] text-[#8B95A7] mt-1 max-w-[240px] leading-relaxed">
            {instrument.provider === 'delta-india'
              ? `Waiting for Delta Exchange India L2 order book for ${instrument.symbol}.`
              : `Live 5-level DOM requires an active FYERS v3 stream during ${instrument.exchange} hours (IST).`}
          </p>
        </div>
      </section>
    );
  }

  const maxDepth = Math.max(
    1,
    ...dom.levels.map((l) => Math.max(l.bidQty, l.askQty))
  );
  const maxSessionVol = Math.max(1, ...dom.levels.map((l) => l.sessionVol));

  const totalBook = Math.max(1, dom.totalBidQty + dom.totalAskQty);
  const bidSharePct = (dom.totalBidQty / totalBook) * 100;

  return (
    <section
      aria-label="Smart DOM Order Book"
      className="flex flex-col h-full min-h-0 bg-[#11151E] border-l border-[#1F2633]"
      data-testid="smart-dom-panel"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[#1F2633] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="text-xs font-semibold tracking-tight text-[#E6EDF3] whitespace-nowrap">
            Smart DOM
          </h2>
          <span className="text-[11px] font-mono tabular-nums text-[#8B95A7] truncate">
            {instrument.shortName}
          </span>
        </div>
        <button
          type="button"
          onClick={() => centerOnLtp(true)}
          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#C5D0DF] hover:text-white bg-[#181E2A] hover:bg-[#232C3D] rounded transition-colors whitespace-nowrap shrink-0"
          aria-label="Center Smart DOM on LTP"
        >
          <Crosshair className="w-3 h-3" />
          Center LTP
        </button>
      </div>

      {/* Bid / Ask Book Imbalance Bar */}
      <div className="px-3 py-2 border-b border-[#1F2633] shrink-0">
        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums mb-1">
          <span className="text-[#34D399]">
            Bids {formatCompactQty(dom.totalBidQty)} ({bidSharePct.toFixed(0)}%)
          </span>
          <span className="text-[#F87171]">
            Asks {formatCompactQty(dom.totalAskQty)} ({(100 - bidSharePct).toFixed(0)}%)
          </span>
        </div>
        <div className="h-1.5 w-full bg-[#EF4444]/35 rounded-sm overflow-hidden flex">
          <div
            className="h-full bg-[#10B981]"
            style={{ width: `${bidSharePct.toFixed(1)}%` }}
          />
        </div>
      </div>

      {/* Price Ladder Table */}
      <div ref={scrollContainerRef} className="flex-1 min-h-0 overflow-y-auto">
        <table className="w-full border-collapse text-[11px] font-mono tabular-nums">
          <thead className="sticky top-0 z-20 bg-[#0E121A] border-b border-[#1F2633] text-[10px] font-sans text-[#8B95A7]">
            <tr>
              <th className="py-1.5 px-1.5 text-left font-medium w-[18%]">VP</th>
              <th className="py-1.5 px-1.5 text-right font-medium w-[24%]">Bid</th>
              <th className="py-1.5 px-1.5 text-center font-medium w-[24%]">Price</th>
              <th className="py-1.5 px-1.5 text-left font-medium w-[24%]">Ask</th>
              {!compact && (
                <th className="py-1.5 px-1.5 text-right font-medium w-[10%]">Δ</th>
              )}
            </tr>
          </thead>
          <tbody>
            {dom.levels.map((lvl, idx) => {
              const isLtpRow =
                dom.ltp > 0 &&
                Math.abs(lvl.price - dom.ltp) <= Math.max(instrument.tickSize, instrument.defaultStep * 0.55);
              const isPocRow =
                volumeProfile.pocPrice > 0 &&
                Math.abs(lvl.price - volumeProfile.pocPrice) < instrument.defaultStep * 0.5;
              const bidW = (lvl.bidQty / maxDepth) * 100;
              const askW = (lvl.askQty / maxDepth) * 100;
              const vpW = (lvl.sessionVol / maxSessionVol) * 100;

              return (
                <tr
                  key={`${lvl.price}-${idx}`}
                  ref={isLtpRow ? ltpRowRef : undefined}
                  className={`border-b border-[#171D28] transition-colors ${
                    isLtpRow ? 'bg-[#2563EB]/20' : 'hover:bg-[#171D28]/70'
                  }`}
                >
                  <td className="relative py-1 px-1.5 text-left text-[#9BA6B8]">
                    <div
                      className="absolute inset-y-0.5 left-0 bg-[#3B82F6]/25 pointer-events-none"
                      style={{ width: `${Math.min(100, vpW).toFixed(1)}%` }}
                    />
                    <span className="relative z-[1] text-[10px]">
                      {lvl.sessionVol > 0 ? formatCompactQty(lvl.sessionVol) : ''}
                    </span>
                  </td>

                  <td className="relative py-1 px-1.5 text-right">
                    {lvl.bidQty > 0 && (
                      <>
                        <div
                          className={`absolute inset-y-0.5 right-0 pointer-events-none ${
                            lvl.isWall ? 'bg-[#10B981]/45' : 'bg-[#10B981]/22'
                          }`}
                          style={{ width: `${Math.min(100, bidW).toFixed(1)}%` }}
                        />
                        <span
                          className={`relative z-[1] ${
                            lvl.isWall ? 'text-white font-semibold' : 'text-[#34D399]'
                          }`}
                        >
                          {formatCompactQty(lvl.bidQty)}
                        </span>
                      </>
                    )}
                  </td>

                  <td
                    className={`py-1 px-1.5 text-center font-medium ${
                      isLtpRow
                        ? 'text-white font-bold'
                        : isPocRow
                        ? 'text-[#F59E0B] font-semibold'
                        : 'text-[#C5D0DF]'
                    }`}
                  >
                    {formatPrice(lvl.price, instrument.decimals, instrument.currency)}
                  </td>

                  <td className="relative py-1 px-1.5 text-left">
                    {lvl.askQty > 0 && (
                      <>
                        <div
                          className={`absolute inset-y-0.5 left-0 pointer-events-none ${
                            lvl.isWall ? 'bg-[#EF4444]/45' : 'bg-[#EF4444]/22'
                          }`}
                          style={{ width: `${Math.min(100, askW).toFixed(1)}%` }}
                        />
                        <span
                          className={`relative z-[1] ${
                            lvl.isWall ? 'text-white font-semibold' : 'text-[#F87171]'
                          }`}
                        >
                          {formatCompactQty(lvl.askQty)}
                        </span>
                      </>
                    )}
                  </td>

                  {!compact && (
                    <td
                      className={`py-1 px-1.5 text-right text-[10px] ${
                        lvl.sessionDelta >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
                      }`}
                    >
                      {lvl.sessionDelta !== 0 ? formatCompactQty(lvl.sessionDelta) : ''}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Footer Session Range & OI */}
      <div className="px-3 py-1.5 border-t border-[#1F2633] flex items-center justify-between text-[11px] font-mono tabular-nums text-[#8B95A7] shrink-0">
        <span>
          H {dom.dayHigh > 0 ? formatPrice(dom.dayHigh, instrument.decimals, instrument.currency) : '—'} · L{' '}
          {dom.dayLow > 0 ? formatPrice(dom.dayLow, instrument.decimals, instrument.currency) : '—'}
        </span>
        {dom.oi > 0 && <span>OI {formatCompactQty(dom.oi)}</span>}
      </div>
    </section>
  );
};
