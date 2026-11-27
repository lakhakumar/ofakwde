import React from 'react';
import type {
  InstrumentSlotConfig,
  SmartTapeEntry,
  TradeSide,
} from '../quant/types';
import { formatCompactQty, formatIstTimeSec, formatPrice } from '../utils/formatters';

interface SmartTapePanelProps {
  instrument: InstrumentSlotConfig;
  entries: SmartTapeEntry[];
  totalTickCount: number;
  sideFilter: 'all' | TradeSide;
  onSideFilterChange: (side: 'all' | TradeSide) => void;
  minQty: number;
  onMinQtyChange: (qty: number) => void;
  aggregateSweeps: boolean;
  onAggregateSweepsChange: (enabled: boolean) => void;
}

export const SmartTapePanel: React.FC<SmartTapePanelProps> = ({
  instrument,
  entries,
  totalTickCount,
  sideFilter,
  onSideFilterChange,
  minQty,
  onMinQtyChange,
  aggregateSweeps,
  onAggregateSweepsChange,
}) => {
  const baseUnit = instrument.lotSize >= 5 ? instrument.lotSize : 10;
  const sizePresets = [
    { label: 'All', value: 0 },
    { label: `${baseUnit * 2}+`, value: baseUnit * 2 },
    { label: `${baseUnit * 5}+`, value: baseUnit * 5 },
    { label: 'Big', value: instrument.bigTradeDefault },
  ];

  return (
    <section
      aria-label="Smart Tape Time and Sales"
      className="flex flex-col h-full min-h-0 bg-[#11151E] border-t border-l border-[#1F2633]"
      data-testid="smart-tape-panel"
    >
      {/* Header + Sweep Aggregation Toggle */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[#1F2633] shrink-0">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-semibold tracking-tight text-[#E6EDF3] whitespace-nowrap">
            Smart Tape
          </h2>
          <span className="text-[11px] font-mono tabular-nums text-[#8B95A7]">
            {entries.length} prints
          </span>
        </div>
        <label className="inline-flex items-center gap-1.5 text-[11px] text-[#9BA6B8] cursor-pointer select-none whitespace-nowrap">
          <input
            type="checkbox"
            checked={aggregateSweeps}
            onChange={(e) => onAggregateSweepsChange(e.target.checked)}
            className="rounded border-[#2D3748] bg-[#0B0E14] accent-[#2563EB]"
          />
          Agg. Sweeps
        </label>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 border-b border-[#1F2633] bg-[#0E121A] shrink-0">
        <div className="flex items-center gap-0.5 bg-[#0B0E14] p-0.5 rounded border border-[#1F2633]">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'buy', label: 'Buys' },
              { id: 'sell', label: 'Sells' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSideFilterChange(tab.id)}
              className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                sideFilter === tab.id
                  ? 'bg-[#1D2535] text-white'
                  : 'text-[#8B95A7] hover:text-[#E6EDF3]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-0.5 bg-[#0B0E14] p-0.5 rounded border border-[#1F2633]">
          {sizePresets.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => onMinQtyChange(preset.value)}
              className={`px-1.5 py-0.5 text-[11px] font-mono tabular-nums rounded transition-colors whitespace-nowrap ${
                minQty === preset.value
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#8B95A7] hover:text-[#E6EDF3]'
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* Prints Table */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {entries.length === 0 ? (
          <div
            className="p-5 text-center text-xs text-[#8B95A7]"
            data-testid="smart-tape-empty"
          >
            {totalTickCount === 0
              ? 'No Data Available — no live or stored prints for this selection.'
              : 'No prints match the current Smart Tape size/side filter.'}
          </div>
        ) : (
          <table className="w-full border-collapse text-[11px] font-mono tabular-nums">
            <thead className="sticky top-0 z-10 bg-[#0E121A] border-b border-[#1F2633] text-[10px] font-sans text-[#8B95A7]">
              <tr>
                <th className="py-1 px-2 text-left font-medium">Time (IST)</th>
                <th className="py-1 px-2 text-right font-medium">Price</th>
                <th className="py-1 px-2 text-right font-medium">Qty</th>
                <th className="py-1 px-2 text-right font-medium">Side</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((row) => {
                const isBuy = row.side === 'buy';
                return (
                  <tr
                    key={row.id}
                    className={`border-b border-[#171D28] ${
                      row.isBigTrade
                        ? isBuy
                          ? 'bg-[#10B981]/18'
                          : 'bg-[#EF4444]/18'
                        : ''
                    }`}
                  >
                    <td className="py-1 px-2 text-[#8B95A7]">
                      {formatIstTimeSec(row.ts)}
                    </td>
                    <td className="py-1 px-2 text-right text-[#E6EDF3]">
                      {formatPrice(row.price, instrument.decimals, instrument.currency)}
                    </td>
                    <td
                      className={`py-1 px-2 text-right ${
                        row.isBigTrade ? 'font-bold text-white' : 'text-[#C5D0DF]'
                      }`}
                    >
                      {formatCompactQty(row.qty)}
                      {row.fills > 1 ? ` (${row.fills}x)` : ''}
                    </td>
                    <td
                      className={`py-1 px-2 text-right font-medium ${
                        isBuy ? 'text-[#34D399]' : 'text-[#F87171]'
                      }`}
                    >
                      {isBuy ? 'BUY' : 'SELL'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
};
