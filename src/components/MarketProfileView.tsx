import React from 'react';
import { BarChart3 } from 'lucide-react';
import type {
  InstrumentSlotConfig,
  TpoProfileSummary,
  VolumeProfileSummary,
} from '../quant/types';
import { formatCompactQty, formatPrice, formatSignedQty } from '../utils/formatters';

interface MarketProfileViewProps {
  instrument: InstrumentSlotConfig;
  tpo: TpoProfileSummary;
  volumeProfile: VolumeProfileSummary;
  ltp: number;
}

const LETTER_COLORS: Record<string, string> = {
  A: 'text-[#60A5FA]',
  B: 'text-[#60A5FA]',
  C: 'text-[#34D399]',
  D: 'text-[#34D399]',
  E: 'text-[#A78BFA]',
  F: 'text-[#A78BFA]',
  G: 'text-[#F59E0B]',
  H: 'text-[#F59E0B]',
  I: 'text-[#F472B6]',
  J: 'text-[#F472B6]',
  K: 'text-[#38BDF8]',
  L: 'text-[#38BDF8]',
};

export const MarketProfileView: React.FC<MarketProfileViewProps> = ({
  instrument,
  tpo,
  volumeProfile,
  ltp,
}) => {
  const rowsDesc = [...tpo.rows].reverse();
  const hasData = rowsDesc.length > 0;
  const vpByPrice = new Map(volumeProfile.rows.map((r) => [r.price, r]));

  const tpoHeading =
    instrument.provider === 'delta-india'
      ? 'TPO Distribution (30m IST Blocks · 24/7 Delta India)'
      : instrument.provider === 'fyers-mcx'
      ? 'TPO Distribution (30m IST Blocks · MCX Live)'
      : 'TPO Distribution (30m IST Blocks · NSE F&O)';

  return (
    <div
      className="flex flex-col h-full min-h-0 bg-[#0B0E14] overflow-hidden"
      data-testid="market-profile-view"
    >
      {/* Structural Market Profile Summary Strip */}
      <div className="grid grid-cols-2 md:grid-cols-6 border-b border-[#1F2633] bg-[#11151E] shrink-0">
        {[
          {
            label: 'Profile Structure',
            value: hasData ? tpo.profileShape : '—',
            tone: 'text-[#E6EDF3]',
          },
          {
            label: 'Session POC',
            value:
              hasData && volumeProfile.pocPrice > 0
                ? formatPrice(volumeProfile.pocPrice, instrument.decimals, instrument.currency)
                : '—',
            tone: 'text-[#F59E0B]',
          },
          {
            label: 'Value Area (70%)',
            value:
              hasData && volumeProfile.vahPrice > 0
                ? `${formatPrice(volumeProfile.valPrice, instrument.decimals, instrument.currency)} – ${formatPrice(volumeProfile.vahPrice, instrument.decimals, instrument.currency)}`
                : '—',
            tone: 'text-[#60A5FA]',
          },
          {
            label: 'Initial Balance (A+B)',
            value:
              hasData && tpo.ibHigh > 0
                ? `${formatPrice(tpo.ibLow, instrument.decimals, instrument.currency)} – ${formatPrice(tpo.ibHigh, instrument.decimals, instrument.currency)}`
                : '—',
            tone: 'text-[#E6EDF3]',
          },
          {
            label: 'Single Prints',
            value: hasData ? `${tpo.singlePrintCount} levels` : '—',
            tone: hasData && tpo.singlePrintCount > 0 ? 'text-[#38BDF8]' : 'text-[#8B95A7]',
          },
          {
            label: 'Net Session Delta',
            value: hasData ? formatSignedQty(volumeProfile.totalDelta) : '—',
            tone: !hasData
              ? 'text-[#8B95A7]'
              : volumeProfile.totalDelta >= 0
              ? 'text-[#34D399]'
              : 'text-[#F87171]',
          },
        ].map((item) => (
          <div
            key={item.label}
            className="px-4 py-3 border-r border-b md:border-b-0 border-[#1F2633] last:border-r-0"
          >
            <div className="text-[11px] text-[#8B95A7] mb-1">{item.label}</div>
            <div
              className={`text-sm font-mono font-semibold tabular-nums truncate ${item.tone}`}
            >
              {item.value}
            </div>
          </div>
        ))}
      </div>

      {/* Main TPO Matrix + Volume/Delta Profile Grid */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {!hasData ? (
          <div
            className="flex flex-col items-center justify-center h-full min-h-[260px] p-8 text-center"
            data-testid="market-profile-empty"
          >
            <BarChart3 className="w-6 h-6 text-[#4B5568] mb-2" />
            <div className="text-sm font-medium text-[#E6EDF3]">
              No Data Available — {instrument.shortName}
            </div>
            <p className="text-xs text-[#8B95A7] mt-1 max-w-md leading-relaxed">
              Market Profile &amp; 30-minute IST TPO blocks build automatically once live or
              stored ticks are available for the selected instrument and date.
            </p>
          </div>
        ) : (
          <table className="w-full border-collapse text-xs font-mono tabular-nums">
            <thead className="sticky top-0 z-10 bg-[#0E121A] border-b border-[#1F2633] text-[11px] font-sans text-[#8B95A7]">
              <tr>
                <th className="py-2 px-3 text-right font-medium w-[110px]">Price</th>
                <th className="py-2 px-3 text-left font-medium w-[84px]">Zone</th>
                <th className="py-2 px-3 text-left font-medium">{tpoHeading}</th>
                <th className="py-2 px-3 text-left font-medium w-[240px]">
                  Session Volume Profile
                </th>
                <th className="py-2 px-3 text-right font-medium w-[100px]">Volume</th>
                <th className="py-2 px-3 text-right font-medium w-[100px]">Delta</th>
              </tr>
            </thead>
            <tbody>
              {rowsDesc.map((row) => {
                const vp = vpByPrice.get(row.price);
                const vol = vp?.totalVol ?? row.volume;
                const delta = vp?.delta ?? 0;
                const volPct =
                  volumeProfile.maxRowVolume > 0
                    ? (vol / volumeProfile.maxRowVolume) * 100
                    : 0;
                const askShare =
                  vp && vp.totalVol > 0 ? (vp.askVol / vp.totalVol) * 100 : 50;
                const isLtp =
                  ltp > 0 && Math.abs(row.price - ltp) <= instrument.defaultStep * 0.55;
                const isSessionPoc =
                  Math.abs(row.price - volumeProfile.pocPrice) <
                  instrument.defaultStep * 0.5;
                const isVah =
                  Math.abs(row.price - volumeProfile.vahPrice) <
                  instrument.defaultStep * 0.5;
                const isVal =
                  Math.abs(row.price - volumeProfile.valPrice) <
                  instrument.defaultStep * 0.5;

                const zoneLabel = isSessionPoc
                  ? 'VPOC'
                  : isVah
                  ? 'VAH'
                  : isVal
                  ? 'VAL'
                  : row.isSinglePrint
                  ? 'SP'
                  : vp?.nodeType === 'HVN'
                  ? 'HVN'
                  : vp?.nodeType === 'LVN'
                  ? 'LVN'
                  : row.inValueArea
                  ? 'VA'
                  : '—';

                return (
                  <tr
                    key={row.price}
                    className={`border-b border-[#161C27] transition-colors ${
                      isSessionPoc
                        ? 'bg-[#F59E0B]/10'
                        : isLtp
                        ? 'bg-[#2563EB]/15'
                        : row.inValueArea
                        ? 'bg-[#11151E]/60'
                        : 'hover:bg-[#11151E]/40'
                    }`}
                  >
                    <td
                      className={`py-1.5 px-3 text-right font-medium ${
                        isLtp
                          ? 'text-white font-bold'
                          : isSessionPoc
                          ? 'text-[#F59E0B]'
                          : 'text-[#C5D0DF]'
                      }`}
                    >
                      {formatPrice(row.price, instrument.decimals, instrument.currency)}
                    </td>
                    <td className="py-1.5 px-3 text-left text-[11px]">
                      <span
                        className={
                          isSessionPoc
                            ? 'text-[#F59E0B] font-semibold'
                            : isVah || isVal
                            ? 'text-[#60A5FA] font-semibold'
                            : row.isSinglePrint
                            ? 'text-[#38BDF8]'
                            : 'text-[#6E7A8D]'
                        }
                      >
                        {zoneLabel}
                      </span>
                    </td>
                    <td className="py-1.5 px-3 text-left tracking-widest">
                      {row.letters.map((letter) => (
                        <span
                          key={letter}
                          className={`inline-block w-4 font-semibold ${
                            LETTER_COLORS[letter] ?? 'text-[#C5D0DF]'
                          }`}
                        >
                          {letter}
                        </span>
                      ))}
                    </td>
                    <td className="py-1.5 px-3">
                      <div className="h-3.5 w-full bg-[#161C27] rounded-sm overflow-hidden flex">
                        <div
                          className="h-full flex"
                          style={{ width: `${Math.min(100, volPct).toFixed(1)}%` }}
                        >
                          <div
                            className="h-full bg-[#EF4444]/65"
                            style={{ width: `${(100 - askShare).toFixed(1)}%` }}
                          />
                          <div
                            className="h-full bg-[#10B981]/65"
                            style={{ width: `${askShare.toFixed(1)}%` }}
                          />
                        </div>
                      </div>
                    </td>
                    <td className="py-1.5 px-3 text-right text-[#E6EDF3]">
                      {formatCompactQty(vol)}
                    </td>
                    <td
                      className={`py-1.5 px-3 text-right ${
                        delta >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
                      }`}
                    >
                      {formatSignedQty(delta)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
