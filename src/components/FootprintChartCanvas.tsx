import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Database,
  Loader2,
  Maximize2,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  BigTradeMarker,
  ClusterMode,
  FootprintBar,
  InstrumentSlotConfig,
  OverlaySettings,
  VolumeProfileSummary,
} from '../quant/types';
import {
  formatCompactQty,
  formatIsoIstLabel,
  formatIstDateTime,
  formatIstShortDate,
  formatIstTime,
  formatPrice,
  formatSignedQty,
  toIstDateString,
} from '../utils/formatters';

interface FootprintChartCanvasProps {
  instrument: InstrumentSlotConfig;
  bars: FootprintBar[];
  volumeProfile: VolumeProfileSummary;
  bigTrades: BigTradeMarker[];
  clusterMode: ClusterMode;
  priceStep: number;
  ltp: number;
  overlays: OverlaySettings;
  hasMoreHistory?: boolean;
  loadingHistory?: boolean;
  onLoadMoreHistory?: () => void;
  selectedDate?: string;
  onOpenConnections?: () => void;
}

interface HoverInfo {
  x: number;
  y: number;
  price: number;
  bar: FootprintBar | null;
}

type DragMode = 'none' | 'pan' | 'price-zoom';

const COLORS = {
  bg: '#0B0E14',
  panelBg: '#0E121A',
  grid: '#181E2A',
  gridStrong: '#222B3B',
  axisText: '#8B95A7',
  axisHoverBg: 'rgba(37, 99, 235, 0.08)',
  textPrimary: '#E6EDF3',
  buy: '#10B981',
  buyBright: '#34D399',
  buyBg: 'rgba(16, 185, 129, 0.22)',
  buyImbBg: 'rgba(16, 185, 129, 0.36)',
  sell: '#EF4444',
  sellBright: '#F87171',
  sellBg: 'rgba(239, 68, 68, 0.22)',
  sellImbBg: 'rgba(239, 68, 68, 0.36)',
  poc: '#F59E0B',
  vaFill: 'rgba(37, 99, 235, 0.06)',
  vaLine: '#60A5FA',
  vwap: '#38BDF8',
  vwapBand: 'rgba(56, 189, 248, 0.35)',
  crosshair: 'rgba(148, 163, 184, 0.45)',
  dayBreak: 'rgba(96, 165, 250, 0.35)',
};

const MIN_PRICE_ZOOM = 0.2;
const MAX_PRICE_ZOOM = 8.0;

export const FootprintChartCanvas: React.FC<FootprintChartCanvasProps> = ({
  instrument,
  bars,
  volumeProfile,
  bigTrades,
  clusterMode,
  priceStep,
  ltp,
  overlays,
  hasMoreHistory = false,
  loadingHistory = false,
  onLoadMoreHistory,
  selectedDate,
  onOpenConnections,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [size, setSize] = useState({ width: 920, height: 540 });
  const [barWidth, setBarWidth] = useState(86);
  const [panOffset, setPanOffset] = useState(0); // number of bars scrolled back from right edge
  const [autoFitY, setAutoFitY] = useState(true);
  const [priceZoom, setPriceZoom] = useState(1);
  const [pricePanOffset, setPricePanOffset] = useState(0); // manual vertical shift in price units
  const [hover, setHover] = useState<HoverInfo | null>(null);
  const [hoverZone, setHoverZone] = useState<'plot' | 'price-axis' | 'other'>('other');

  const dragRef = useRef<{
    mode: DragMode;
    startX: number;
    startY: number;
    startPan: number;
    startPriceZoom: number;
    startPricePan: number;
    startPriceSpan: number;
  }>({
    mode: 'none',
    startX: 0,
    startY: 0,
    startPan: 0,
    startPriceZoom: 1,
    startPricePan: 0,
    startPriceSpan: 100,
  });

  // Reset pan & vertical zoom cleanly when instrument changes
  useEffect(() => {
    setPanOffset(0);
    setAutoFitY(true);
    setPriceZoom(1);
    setPricePanOffset(0);
    setHover(null);
  }, [instrument.slotKey, selectedDate]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(320, Math.floor(entry.contentRect.width));
        const h = Math.max(280, Math.floor(entry.contentRect.height));
        setSize((prev) =>
          prev.width === w && prev.height === h ? prev : { width: w, height: h }
        );
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Clamp panOffset when bars shrink
  useEffect(() => {
    setPanOffset((prev) => Math.max(0, Math.min(prev, Math.max(0, bars.length - 3))));
  }, [bars.length]);

  const layout = useMemo(() => {
    const priceAxisW = 84;
    const vpWidth = overlays.showVolumeProfile ? 92 : 0;
    const plotLeft = 10;
    const plotRight = Math.max(220, size.width - priceAxisW - vpWidth);
    const plotWidth = plotRight - plotLeft;

    const timeAxisH = 22;
    const cvdHeight = overlays.showCvdPane ? 84 : 0;
    const plotTop = 14;
    const mainBottom = Math.max(180, size.height - timeAxisH - cvdHeight);
    const mainHeight = mainBottom - plotTop;

    const visibleCapacity = Math.max(3, Math.floor(plotWidth / barWidth));
    const endIndex = Math.max(0, bars.length - panOffset);
    const startIndex = Math.max(0, endIndex - visibleCapacity);
    const visibleBars = bars.slice(startIndex, endIndex);

    return {
      priceAxisW,
      vpWidth,
      plotLeft,
      plotRight,
      plotWidth,
      plotTop,
      mainBottom,
      mainHeight,
      cvdTop: mainBottom + 4,
      cvdHeight,
      timeAxisY: size.height - timeAxisH,
      axisLeft: plotRight + vpWidth,
      startIndex,
      endIndex,
      visibleBars,
    };
  }, [size, barWidth, panOffset, bars, overlays.showVolumeProfile, overlays.showCvdPane]);

  // Seamless left-scroll pagination for persisted NIFTY / BANKNIFTY SQLite history
  const lastRequestedOldestRef = useRef<number | null>(null);
  useEffect(() => {
    if (!hasMoreHistory || loadingHistory || !onLoadMoreHistory || bars.length === 0) return;
    if (layout.startIndex <= 2) {
      const oldestTs = bars[0].ts;
      if (lastRequestedOldestRef.current !== oldestTs) {
        lastRequestedOldestRef.current = oldestTs;
        onLoadMoreHistory();
      }
    }
  }, [hasMoreHistory, loadingHistory, onLoadMoreHistory, layout.startIndex, bars]);

  // Compute auto-fit price bounds and apply manual Y-axis zoom + vertical pan
  const priceBounds = useMemo(() => {
    const src = layout.visibleBars.length > 0 ? layout.visibleBars : bars;
    if (src.length === 0) {
      return { minP: 0, maxP: priceStep * 20 };
    }
    let autoMin = Infinity;
    let autoMax = -Infinity;
    for (const b of src) {
      autoMin = Math.min(autoMin, b.low);
      autoMax = Math.max(autoMax, b.high);
      for (const l of b.levels) {
        autoMin = Math.min(autoMin, l.price);
        autoMax = Math.max(autoMax, l.price);
      }
    }
    if (ltp > 0 && panOffset === 0) {
      autoMin = Math.min(autoMin, ltp);
      autoMax = Math.max(autoMax, ltp);
    }
    const rawSpan = Math.max(priceStep * 4, autoMax - autoMin);
    const pad = Math.max(priceStep * 2, rawSpan * 0.08);
    const baseMin = autoMin - pad;
    const baseMax = autoMax + pad;

    if (autoFitY) {
      return { minP: baseMin, maxP: baseMax };
    }

    const baseCenter = (baseMin + baseMax) / 2;
    const baseSpan = Math.max(priceStep * 4, baseMax - baseMin);
    const scaledSpan = Math.max(priceStep * 2, baseSpan / priceZoom);
    const center = baseCenter + pricePanOffset;
    return {
      minP: center - scaledSpan / 2,
      maxP: center + scaledSpan / 2,
    };
  }, [layout.visibleBars, bars, priceStep, ltp, panOffset, autoFitY, priceZoom, pricePanOffset]);

  // Draw the full ATAS Footprint + Volume Profile + CVD canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || bars.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(size.width * dpr);
    canvas.height = Math.floor(size.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const {
      plotLeft,
      plotRight,
      plotWidth,
      plotTop,
      mainBottom,
      mainHeight,
      vpWidth,
      axisLeft,
      cvdTop,
      cvdHeight,
      timeAxisY,
      visibleBars,
    } = layout;

    const { minP, maxP } = priceBounds;
    const priceSpan = Math.max(priceStep, maxP - minP);
    const priceToY = (p: number) =>
      plotTop + ((maxP - p) / priceSpan) * mainHeight;

    const rowHeightPx = Math.max(
      8,
      Math.min(46, (priceStep / priceSpan) * mainHeight)
    );

    // 1. Clear background
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, size.width, size.height);

    // Subtle highlight on Price Axis when hovered or actively zoomed vertically
    if (hoverZone === 'price-axis' || dragRef.current.mode === 'price-zoom') {
      ctx.fillStyle = COLORS.axisHoverBg;
      ctx.fillRect(axisLeft, plotTop, size.width - axisLeft, mainHeight);
    }

    // 2. Value Area Shaded Band
    if (overlays.showVolumeProfile && volumeProfile.vahPrice > volumeProfile.valPrice) {
      const yVah = Math.max(plotTop, Math.min(mainBottom, priceToY(volumeProfile.vahPrice)));
      const yVal = Math.max(plotTop, Math.min(mainBottom, priceToY(volumeProfile.valPrice)));
      if (yVal > yVah) {
        ctx.fillStyle = COLORS.vaFill;
        ctx.fillRect(plotLeft, yVah, plotWidth + vpWidth, yVal - yVah);
      }
    }

    // 3. Horizontal price gridlines & right price axis ticks
    const stepCount = Math.max(4, Math.floor(mainHeight / 34));
    const rawInterval = priceSpan / stepCount;
    const niceMult = Math.max(1, Math.ceil(rawInterval / priceStep));
    const gridStep = niceMult * priceStep;
    const firstGridPrice = Math.ceil(minP / gridStep) * gridStep;

    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.textBaseline = 'middle';

    for (let p = firstGridPrice; p <= maxP; p += gridStep) {
      const y = Math.round(priceToY(p)) + 0.5;
      if (y < plotTop || y > mainBottom) continue;
      ctx.beginPath();
      ctx.moveTo(plotLeft, y);
      ctx.lineTo(plotRight + vpWidth, y);
      ctx.stroke();

      ctx.fillStyle = COLORS.axisText;
      ctx.textAlign = 'right';
      ctx.fillText(
        formatPrice(p, instrument.decimals, instrument.currency),
        size.width - 8,
        y
      );
    }

    // 4. Stacked Imbalance Support / Resistance Zones
    if (overlays.showStackedZones && visibleBars.length > 0) {
      const barStartX = (localIdx: number) =>
        plotRight - (visibleBars.length - localIdx) * barWidth;

      ctx.save();
      ctx.beginPath();
      ctx.rect(plotLeft, plotTop, plotWidth, mainHeight);
      ctx.clip();

      for (let i = 0; i < visibleBars.length; i++) {
        const bar = visibleBars[i];
        const x0 = barStartX(i) + 4;
        for (const zone of bar.stackedZones) {
          const yTop = priceToY(zone.highPrice + priceStep * 0.5);
          const yBot = priceToY(zone.lowPrice - priceStep * 0.5);
          const h = Math.max(6, yBot - yTop);
          ctx.fillStyle =
            zone.side === 'buy'
              ? 'rgba(16, 185, 129, 0.12)'
              : 'rgba(239, 68, 68, 0.12)';
          ctx.fillRect(x0, yTop, plotRight - x0, h);

          ctx.strokeStyle =
            zone.side === 'buy'
              ? 'rgba(16, 185, 129, 0.55)'
              : 'rgba(239, 68, 68, 0.55)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x0, yTop);
          ctx.lineTo(plotRight, yTop);
          ctx.moveTo(x0, yBot);
          ctx.lineTo(plotRight, yBot);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 5. Session VAH, VAL, POC horizontal reference lines
    if (overlays.showVolumeProfile && volumeProfile.pocPrice > 0) {
      const drawRefLine = (price: number, color: string, dashed: boolean) => {
        const y = Math.round(priceToY(price)) + 0.5;
        if (y < plotTop || y > mainBottom) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = dashed ? 1 : 1.5;
        if (dashed) ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(plotLeft, y);
        ctx.lineTo(plotRight + vpWidth, y);
        ctx.stroke();
        ctx.restore();
      };
      drawRefLine(volumeProfile.vahPrice, COLORS.vaLine, true);
      drawRefLine(volumeProfile.valPrice, COLORS.vaLine, true);
      drawRefLine(volumeProfile.pocPrice, COLORS.poc, false);
    }

    // 6. Footprint Cluster Bars
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotLeft, plotTop, plotWidth, mainHeight);
    ctx.clip();

    const barStartX = (localIdx: number) =>
      plotRight - (visibleBars.length - localIdx) * barWidth;

    const maxLevelVol = Math.max(
      1,
      ...visibleBars.flatMap((b) => b.levels.map((l) => l.totalVol))
    );

    const compactText = barWidth < 68;
    const showText = barWidth >= 50 && rowHeightPx >= 10;

    let prevDateIst = '';

    for (let i = 0; i < visibleBars.length; i++) {
      const bar = visibleBars[i];
      const bx = barStartX(i);
      const cellLeft = bx + 8;
      const cellWidth = Math.max(12, barWidth - 12);
      const isBull = bar.close >= bar.open;
      const barDateIst = toIstDateString(bar.ts);

      // Highlight IST session day transitions when scrolling across multiple days
      if (prevDateIst && barDateIst !== prevDateIst) {
        ctx.save();
        ctx.strokeStyle = COLORS.dayBreak;
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(bx) + 0.5, plotTop);
        ctx.lineTo(Math.round(bx) + 0.5, mainBottom);
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.strokeStyle = 'rgba(24, 30, 42, 0.7)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(bx) + 0.5, plotTop);
        ctx.lineTo(Math.round(bx) + 0.5, mainBottom);
        ctx.stroke();
      }
      prevDateIst = barDateIst;

      // Thin ATAS candlestick spine on left margin of footprint bar
      const spineX = bx + 3.5;
      const yHigh = priceToY(bar.high);
      const yLow = priceToY(bar.low);
      const yOpen = priceToY(bar.open);
      const yClose = priceToY(bar.close);
      const bodyTop = Math.min(yOpen, yClose);
      const bodyH = Math.max(2, Math.abs(yClose - yOpen));

      ctx.strokeStyle = isBull ? COLORS.buy : COLORS.sell;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(spineX, yHigh);
      ctx.lineTo(spineX, yLow);
      ctx.stroke();

      if (clusterMode === 'candles') {
        const candleW = Math.max(6, Math.min(28, cellWidth * 0.55));
        const cx = bx + barWidth / 2;
        ctx.strokeStyle = isBull ? COLORS.buy : COLORS.sell;
        ctx.beginPath();
        ctx.moveTo(cx, yHigh);
        ctx.lineTo(cx, yLow);
        ctx.stroke();
        ctx.fillStyle = isBull ? COLORS.buy : COLORS.sell;
        ctx.fillRect(cx - candleW / 2, bodyTop, candleW, bodyH);

        const yPoc = priceToY(bar.pocPrice);
        ctx.fillStyle = COLORS.poc;
        ctx.fillRect(cx - candleW / 2 - 2, yPoc - 1.5, candleW + 4, 3);
        continue;
      }

      ctx.fillStyle = isBull ? COLORS.buy : COLORS.sell;
      ctx.fillRect(bx + 1.5, bodyTop, 4, bodyH);

      for (const lvl of bar.levels) {
        const yCenter = priceToY(lvl.price);
        if (yCenter < plotTop - rowHeightPx || yCenter > mainBottom + rowHeightPx) continue;
        const yRowTop = yCenter - rowHeightPx / 2 + 0.5;
        const h = Math.max(4, rowHeightPx - 1);
        const volRatio = Math.min(1, lvl.totalVol / maxLevelVol);

        if (clusterMode === 'bid-ask') {
          const halfW = cellWidth / 2;
          const intensity = 0.08 + volRatio * 0.34;
          ctx.fillStyle =
            lvl.delta >= 0
              ? `rgba(16, 185, 129, ${intensity.toFixed(2)})`
              : `rgba(239, 68, 68, ${intensity.toFixed(2)})`;
          ctx.fillRect(cellLeft, yRowTop, cellWidth, h);

          if (overlays.showImbalances && lvl.sellImbalance) {
            ctx.fillStyle = COLORS.sellImbBg;
            ctx.fillRect(cellLeft, yRowTop, halfW - 1, h);
          }
          if (overlays.showImbalances && lvl.buyImbalance) {
            ctx.fillStyle = COLORS.buyImbBg;
            ctx.fillRect(cellLeft + halfW + 1, yRowTop, halfW - 1, h);
          }

          if (showText) {
            ctx.font = compactText
              ? '9.5px "JetBrains Mono", monospace'
              : '10.5px "JetBrains Mono", monospace';
            ctx.textBaseline = 'middle';

            ctx.textAlign = 'right';
            ctx.fillStyle =
              overlays.showImbalances && lvl.sellImbalance
                ? COLORS.sellBright
                : '#B8C4D4';
            ctx.fillText(
              formatCompactQty(lvl.bidVol),
              cellLeft + halfW - 3,
              yCenter
            );

            ctx.textAlign = 'left';
            ctx.fillStyle =
              overlays.showImbalances && lvl.buyImbalance
                ? COLORS.buyBright
                : '#E6EDF3';
            ctx.fillText(
              formatCompactQty(lvl.askVol),
              cellLeft + halfW + 3,
              yCenter
            );
          }
        } else if (clusterMode === 'delta') {
          const barW = Math.max(
            3,
            cellWidth * Math.min(1, (Math.abs(lvl.delta) / maxLevelVol) * 1.6)
          );
          ctx.fillStyle =
            lvl.delta >= 0
              ? 'rgba(16, 185, 129, 0.34)'
              : 'rgba(239, 68, 68, 0.34)';
          ctx.fillRect(cellLeft, yRowTop, barW, h);

          if (showText) {
            ctx.font = '10px "JetBrains Mono", monospace';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = lvl.delta >= 0 ? COLORS.buyBright : COLORS.sellBright;
            ctx.fillText(formatSignedQty(lvl.delta), cellLeft + 4, yCenter);
          }
        } else if (clusterMode === 'volume') {
          const totalW = Math.max(3, cellWidth * volRatio);
          const askPart = lvl.totalVol > 0 ? lvl.askVol / lvl.totalVol : 0.5;
          const askW = totalW * askPart;
          const bidW = totalW - askW;

          ctx.fillStyle = 'rgba(239, 68, 68, 0.42)';
          ctx.fillRect(cellLeft, yRowTop, bidW, h);
          ctx.fillStyle = 'rgba(16, 185, 129, 0.42)';
          ctx.fillRect(cellLeft + bidW, yRowTop, askW, h);

          if (showText) {
            ctx.font = '10px "JetBrains Mono", monospace';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = COLORS.textPrimary;
            ctx.fillText(formatCompactQty(lvl.totalVol), cellLeft + 4, yCenter);
          }
        } else if (clusterMode === 'imbalance') {
          const hasAny = lvl.buyImbalance || lvl.sellImbalance;
          ctx.fillStyle = lvl.buyImbalance
            ? COLORS.buyImbBg
            : lvl.sellImbalance
            ? COLORS.sellImbBg
            : 'rgba(30, 41, 59, 0.25)';
          ctx.fillRect(cellLeft, yRowTop, cellWidth, h);

          if (showText && (hasAny || lvl.isPoc)) {
            ctx.font = '10px "JetBrains Mono", monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = lvl.buyImbalance
              ? COLORS.buyBright
              : lvl.sellImbalance
              ? COLORS.sellBright
              : COLORS.poc;
            ctx.fillText(
              `${formatCompactQty(lvl.bidVol)} × ${formatCompactQty(lvl.askVol)}`,
              cellLeft + cellWidth / 2,
              yCenter
            );
          }
        }

        if (lvl.isPoc) {
          ctx.strokeStyle = COLORS.poc;
          ctx.lineWidth = 1.25;
          ctx.strokeRect(cellLeft + 0.5, yRowTop + 0.5, cellWidth - 1, h - 1);
        }
      }
    }

    // 7. Session VWAP + ±1σ Bands
    if (overlays.showVwap && visibleBars.length > 1) {
      const drawCurve = (
        getter: (b: FootprintBar) => number,
        color: string,
        width: number,
        dashed: boolean
      ) => {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        if (dashed) ctx.setLineDash([3, 3]);
        ctx.beginPath();
        visibleBars.forEach((b, idx) => {
          const x = barStartX(idx) + barWidth / 2;
          const y = priceToY(getter(b));
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.restore();
      };
      drawCurve((b) => b.vwapUpper, COLORS.vwapBand, 1, true);
      drawCurve((b) => b.vwapLower, COLORS.vwapBand, 1, true);
      drawCurve((b) => b.vwap, COLORS.vwap, 1.8, false);
    }

    // 8. Big Trades Institutional Markers (clean edge dots so Bid×Ask stays legible)
    if (overlays.showBigTrades && bigTrades.length > 0 && visibleBars.length > 0) {
      const minIdx = visibleBars[0].index;
      const maxIdx = visibleBars[visibleBars.length - 1].index;

      const byBar = new Map<
        number,
        Array<{ price: number; qty: number; side: 'buy' | 'sell' }>
      >();
      for (const bt of bigTrades) {
        if (bt.barIndex < minIdx || bt.barIndex > maxIdx) continue;
        const qP = Math.round(bt.price / priceStep) * priceStep;
        const list = byBar.get(bt.barIndex) ?? [];
        const existing = list.find((item) => item.price === qP && item.side === bt.side);
        if (existing) {
          existing.qty += bt.qty;
        } else {
          list.push({ price: qP, qty: bt.qty, side: bt.side });
        }
        byBar.set(bt.barIndex, list);
      }

      for (const [barIdx, list] of byBar.entries()) {
        const topTwo = list.sort((a, b) => b.qty - a.qty).slice(0, 2);
        const localIdx = barIdx - minIdx;
        const bx = barStartX(localIdx);

        for (const bt of topTwo) {
          const cy = priceToY(bt.price);
          const badgeX = bt.side === 'buy' ? bx + barWidth - 3.5 : bx + 3.5;
          ctx.beginPath();
          ctx.arc(badgeX, cy, 4, 0, Math.PI * 2);
          ctx.fillStyle = bt.side === 'buy' ? COLORS.buyBright : COLORS.sellBright;
          ctx.fill();
          ctx.lineWidth = 1.25;
          ctx.strokeStyle = COLORS.bg;
          ctx.stroke();
        }
      }
    }

    ctx.restore(); // End main plot clip

    // 9. Right-side Integrated Session Volume Profile Histogram
    if (overlays.showVolumeProfile && volumeProfile.rows.length > 0) {
      const vpMaxBarW = vpWidth - 8;

      ctx.strokeStyle = COLORS.gridStrong;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotRight + 0.5, plotTop);
      ctx.lineTo(plotRight + 0.5, mainBottom);
      ctx.stroke();

      for (const row of volumeProfile.rows) {
        const yCenter = priceToY(row.price);
        if (yCenter < plotTop - 8 || yCenter > mainBottom + 8) continue;
        const barH = Math.max(3, rowHeightPx - 2);
        const totalW =
          volumeProfile.maxRowVolume > 0
            ? (row.totalVol / volumeProfile.maxRowVolume) * vpMaxBarW
            : 0;

        const askShare = row.totalVol > 0 ? row.askVol / row.totalVol : 0.5;
        const askW = totalW * askShare;
        const bidW = totalW - askW;
        const alpha = row.inValueArea ? 0.72 : 0.3;

        const rightEdge = plotRight + vpWidth - 4;
        ctx.fillStyle = row.isPoc
          ? 'rgba(245, 158, 11, 0.85)'
          : `rgba(16, 185, 129, ${alpha})`;
        ctx.fillRect(rightEdge - askW, yCenter - barH / 2, askW, barH);

        if (!row.isPoc) {
          ctx.fillStyle = `rgba(239, 68, 68, ${alpha})`;
          ctx.fillRect(rightEdge - askW - bidW, yCenter - barH / 2, bidW, barH);
        }
      }

      ctx.font = '10px "DM Sans", sans-serif';
      ctx.fillStyle = COLORS.axisText;
      ctx.textAlign = 'right';
      ctx.fillText('Session VP', plotRight + vpWidth - 4, plotTop + 8);
    }

    // 10. Price Axis Divider + Live LTP & Session POC Tags
    ctx.strokeStyle = COLORS.gridStrong;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(axisLeft + 0.5, 0);
    ctx.lineTo(axisLeft + 0.5, timeAxisY);
    ctx.stroke();

    const drawAxisTag = (price: number, bg: string, fg: string) => {
      const y = priceToY(price);
      if (y < plotTop || y > mainBottom) return;
      ctx.fillStyle = bg;
      ctx.fillRect(axisLeft + 1, y - 9, size.width - axisLeft - 2, 18);
      ctx.fillStyle = fg;
      ctx.font = '600 10.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        formatPrice(price, instrument.decimals, instrument.currency),
        size.width - 6,
        y
      );
    };

    if (overlays.showVolumeProfile && volumeProfile.pocPrice > 0) {
      drawAxisTag(volumeProfile.pocPrice, COLORS.poc, '#0B0E14');
    }
    if (ltp > 0) {
      const lastBar = bars[bars.length - 1];
      const ltpBull = !lastBar || lastBar.close >= lastBar.open;
      drawAxisTag(ltp, ltpBull ? COLORS.buy : COLORS.sell, '#0B0E14');
    }

    // 11. Cumulative Volume Delta (CVD) Sub-Pane
    if (overlays.showCvdPane && cvdHeight > 0) {
      ctx.fillStyle = COLORS.panelBg;
      ctx.fillRect(plotLeft, cvdTop, plotWidth, cvdHeight - 4);
      ctx.strokeStyle = COLORS.gridStrong;
      ctx.beginPath();
      ctx.moveTo(0, mainBottom + 0.5);
      ctx.lineTo(size.width, mainBottom + 0.5);
      ctx.stroke();

      if (visibleBars.length > 0) {
        const cvdVals = visibleBars.map((b) => b.cumDelta);
        const minCvd = Math.min(0, ...cvdVals);
        const maxCvd = Math.max(1, ...cvdVals);
        const spanCvd = Math.max(1, maxCvd - minCvd);
        const cvdToY = (v: number) =>
          cvdTop + 10 + ((maxCvd - v) / spanCvd) * (cvdHeight - 22);

        const zeroY = cvdToY(0);
        ctx.strokeStyle = COLORS.gridStrong;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(plotLeft, zeroY);
        ctx.lineTo(plotRight, zeroY);
        ctx.stroke();
        ctx.setLineDash([]);

        const maxAbsBarDelta = Math.max(1, ...visibleBars.map((b) => Math.abs(b.delta)));
        ctx.beginPath();
        visibleBars.forEach((b, idx) => {
          const x = barStartX(idx) + barWidth / 2;
          const barDeltaH = (Math.abs(b.delta) / maxAbsBarDelta) * (cvdHeight * 0.34);
          ctx.fillStyle =
            b.delta >= 0
              ? 'rgba(16, 185, 129, 0.35)'
              : 'rgba(239, 68, 68, 0.35)';
          const histW = Math.max(4, Math.min(18, barWidth * 0.28));
          if (b.delta >= 0) {
            ctx.fillRect(x - histW / 2, zeroY - barDeltaH, histW, barDeltaH);
          } else {
            ctx.fillRect(x - histW / 2, zeroY, histW, barDeltaH);
          }

          const y = cvdToY(b.cumDelta);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        const latestCvd = visibleBars[visibleBars.length - 1].cumDelta;
        ctx.font = '10px "DM Sans", sans-serif';
        ctx.fillStyle = COLORS.axisText;
        ctx.textAlign = 'left';
        ctx.fillText('Cumulative Delta (CVD)', plotLeft + 6, cvdTop + 10);

        ctx.font = '600 10.5px "JetBrains Mono", monospace';
        ctx.fillStyle = latestCvd >= 0 ? COLORS.buyBright : COLORS.sellBright;
        ctx.textAlign = 'right';
        ctx.fillText(formatSignedQty(latestCvd), size.width - 8, cvdTop + 14);
      }
    }

    // 12. Bottom Time Axis (strictly IST)
    ctx.strokeStyle = COLORS.gridStrong;
    ctx.beginPath();
    ctx.moveTo(0, timeAxisY + 0.5);
    ctx.lineTo(size.width, timeAxisY + 0.5);
    ctx.stroke();

    ctx.font = '10.5px "JetBrains Mono", monospace';
    ctx.fillStyle = COLORS.axisText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const labelStride = barWidth < 56 ? 2 : 1;
    let lastAxisDate = '';
    visibleBars.forEach((b, idx) => {
      const curDate = toIstDateString(b.ts);
      const isDateChange = lastAxisDate !== '' && curDate !== lastAxisDate;
      lastAxisDate = curDate;
      if (!isDateChange && idx % labelStride !== 0) return;
      const cx = barStartX(idx) + barWidth / 2;
      if (cx > plotLeft + 24 && cx < plotRight - 18) {
        const label = isDateChange
          ? `${formatIstShortDate(b.ts)} ${formatIstTime(b.ts)}`
          : formatIstTime(b.ts);
        ctx.fillStyle = isDateChange ? '#60A5FA' : COLORS.axisText;
        ctx.fillText(label, cx, timeAxisY + 11);
      }
    });

    // IST label in bottom-right corner
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillStyle = COLORS.axisText;
    ctx.textAlign = 'right';
    ctx.fillText('IST', size.width - 8, timeAxisY + 11);

    // 13. Interactive Crosshair
    if (
      hover &&
      hover.x >= plotLeft &&
      hover.x <= plotRight &&
      hover.y >= plotTop &&
      hover.y <= mainBottom
    ) {
      ctx.save();
      ctx.strokeStyle = COLORS.crosshair;
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotLeft, Math.round(hover.y) + 0.5);
      ctx.lineTo(axisLeft, Math.round(hover.y) + 0.5);
      ctx.moveTo(Math.round(hover.x) + 0.5, plotTop);
      ctx.lineTo(Math.round(hover.x) + 0.5, timeAxisY);
      ctx.stroke();
      ctx.restore();

      drawAxisTag(hover.price, '#273142', '#FFFFFF');
    }
  }, [
    size,
    layout,
    priceBounds,
    bars,
    volumeProfile,
    bigTrades,
    clusterMode,
    priceStep,
    ltp,
    overlays,
    instrument,
    barWidth,
    hover,
    hoverZone,
  ]);

  const isPointOnPriceAxis = (x: number, y: number) =>
    x >= layout.axisLeft && y >= layout.plotTop && y <= layout.mainBottom;

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (dragRef.current.mode === 'price-zoom') {
      const dy = y - dragRef.current.startY;
      // Dragging UP increases priceZoom (stretches price axis); dragging DOWN compresses it
      const nextZoom = Math.max(
        MIN_PRICE_ZOOM,
        Math.min(MAX_PRICE_ZOOM, dragRef.current.startPriceZoom * Math.exp(-dy * 0.006))
      );
      setAutoFitY(false);
      setPriceZoom(nextZoom);
      return;
    }

    if (dragRef.current.mode === 'pan') {
      const dx = x - dragRef.current.startX;
      const deltaBars = Math.round(dx / Math.max(24, barWidth));
      const maxPan = Math.max(0, bars.length - 3);
      setPanOffset(Math.max(0, Math.min(maxPan, dragRef.current.startPan + deltaBars)));

      // Vertical pan when Auto Y is unlocked
      if (!autoFitY) {
        const dy = y - dragRef.current.startY;
        const priceDelta = (dy / Math.max(1, layout.mainHeight)) * dragRef.current.startPriceSpan;
        setPricePanOffset(dragRef.current.startPricePan + priceDelta);
      }
    }

    const onAxis = isPointOnPriceAxis(x, y);
    const onPlot =
      x >= layout.plotLeft &&
      x <= layout.plotRight &&
      y >= layout.plotTop &&
      y <= layout.mainBottom;
    setHoverZone(onAxis ? 'price-axis' : onPlot ? 'plot' : 'other');

    const { plotLeft, plotRight, plotTop, mainHeight, visibleBars } = layout;
    const { minP, maxP } = priceBounds;
    const price = maxP - ((y - plotTop) / Math.max(1, mainHeight)) * (maxP - minP);

    let bar: FootprintBar | null = null;
    if (x >= plotLeft && x <= plotRight && visibleBars.length > 0) {
      const distFromRight = plotRight - x;
      const idxFromRight = Math.floor(distFromRight / barWidth);
      const localIdx = visibleBars.length - 1 - idxFromRight;
      if (localIdx >= 0 && localIdx < visibleBars.length) {
        bar = visibleBars[localIdx];
      }
    }

    setHover({ x, y, price, bar });
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (isPointOnPriceAxis(x, y)) {
      dragRef.current = {
        mode: 'price-zoom',
        startX: x,
        startY: y,
        startPan: panOffset,
        startPriceZoom: priceZoom,
        startPricePan: pricePanOffset,
        startPriceSpan: Math.max(priceStep, priceBounds.maxP - priceBounds.minP),
      };
      return;
    }

    dragRef.current = {
      mode: 'pan',
      startX: x,
      startY: y,
      startPan: panOffset,
      startPriceZoom: priceZoom,
      startPricePan: pricePanOffset,
      startPriceSpan: Math.max(priceStep, priceBounds.maxP - priceBounds.minP),
    };
  };

  const handleMouseUp = () => {
    dragRef.current.mode = 'none';
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (isPointOnPriceAxis(x, y)) {
      setAutoFitY(true);
      setPriceZoom(1);
      setPricePanOffset(0);
    }
  };

  const axisLeftRef = useRef(layout.axisLeft);
  const plotTopRef = useRef(layout.plotTop);
  const mainBottomRef = useRef(layout.mainBottom);

  useEffect(() => {
    axisLeftRef.current = layout.axisLeft;
    plotTopRef.current = layout.plotTop;
    mainBottomRef.current = layout.mainBottom;
  }, [layout.axisLeft, layout.plotTop, layout.mainBottom]);

  // Attach native non-passive wheel listener so preventDefault works cleanly without browser warnings
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const onAxis =
        x >= axisLeftRef.current &&
        y >= plotTopRef.current &&
        y <= mainBottomRef.current;

      if (onAxis || e.shiftKey || e.altKey) {
        const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
        setAutoFitY(false);
        setPriceZoom((prev) =>
          Math.max(MIN_PRICE_ZOOM, Math.min(MAX_PRICE_ZOOM, prev * factor))
        );
        return;
      }

      const step = e.deltaY < 0 ? 8 : -8;
      setBarWidth((prev) => Math.max(42, Math.min(148, prev + step)));
    };
    canvas.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onNativeWheel);
  }, [bars.length > 0]);

  const adjustPriceZoom = (factor: number) => {
    setAutoFitY(false);
    setPriceZoom((prev) =>
      Math.max(MIN_PRICE_ZOOM, Math.min(MAX_PRICE_ZOOM, prev * factor))
    );
  };

  const toggleAutoY = () => {
    if (autoFitY) {
      setAutoFitY(false);
    } else {
      setAutoFitY(true);
      setPriceZoom(1);
      setPricePanOffset(0);
    }
  };

  const resetView = () => {
    setBarWidth(86);
    setPanOffset(0);
    setAutoFitY(true);
    setPriceZoom(1);
    setPricePanOffset(0);
  };

  const inspectedBar = hover?.bar ?? layout.visibleBars[layout.visibleBars.length - 1] ?? null;

  // Strict Real-Data Empty State (Zero Dummy Fallback)
  if (bars.length === 0) {
    const dateDescription =
      selectedDate && selectedDate !== 'continuous'
        ? ` for ${formatIsoIstLabel(selectedDate)}`
        : '';

    const detailMessage =
      instrument.provider === 'fyers-nfo'
        ? `No live stream or stored SQLite ticks found${dateDescription}. NSE F&O markets may be closed, or connect FYERS API v3 once to start background recording for NIFTY & BANKNIFTY futures.`
        : instrument.provider === 'fyers-mcx'
        ? `Live-only rolling MCX contract (${instrument.symbol}). Connect FYERS API v3 during MCX trading hours (09:00–23:30 IST) to stream real-time ticks (MCX is not saved to SQLite).`
        : `Waiting for live ticks from Delta Exchange India (${instrument.symbol} · 24/7 IST). Verify network connectivity or check Delta Exchange India status in Connections.`;

    return (
      <div
        className="flex flex-col items-center justify-center h-full min-h-[320px] bg-[#0B0E14] px-6 text-center"
        data-testid="footprint-empty-state"
      >
        <div className="max-w-md space-y-3">
          <div className="inline-flex items-center justify-center w-10 h-10 rounded bg-[#11151E] border border-[#1F2633] text-[#8B95A7] mx-auto">
            <Database className="w-5 h-5" />
          </div>
          <h2
            className="text-base font-semibold text-[#E6EDF3] tracking-tight"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            No Data Available — {instrument.shortName}
          </h2>
          <p className="text-xs text-[#8B95A7] leading-relaxed">{detailMessage}</p>
          <div className="pt-1 flex items-center justify-center gap-3 text-[11px] font-mono text-[#6E7A8D]">
            <span>Contract: {instrument.symbol}</span>
            <span>·</span>
            <span>{instrument.persistHistory ? 'SQLite Persisted' : 'Live Only'}</span>
            <span>·</span>
            <span>IST</span>
          </div>
          {onOpenConnections && (
            <div className="pt-2">
              <button
                type="button"
                onClick={onOpenConnections}
                className="px-4 py-1.5 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded transition-colors"
              >
                Open Connections
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const canvasCursorClass =
    hoverZone === 'price-axis' || dragRef.current.mode === 'price-zoom'
      ? 'cursor-ns-resize'
      : dragRef.current.mode === 'pan'
      ? 'cursor-grabbing'
      : 'cursor-crosshair';

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0B0E14]">
      {/* Canvas Viewport */}
      <div
        ref={containerRef}
        className="relative flex-1 min-h-[280px] overflow-hidden select-none"
        data-testid="footprint-canvas-container"
      >
        <canvas
          ref={canvasRef}
          data-testid="footprint-canvas"
          className={`block w-full h-full ${canvasCursorClass}`}
          onMouseMove={handleMouseMove}
          onMouseDown={handleMouseDown}
          onMouseUp={handleMouseUp}
          onDoubleClick={handleDoubleClick}
          onMouseLeave={() => {
            dragRef.current.mode = 'none';
            setHoverZone('other');
            setHover(null);
          }}
        />

        {/* Crisp OHLC + Order Flow Bar Readout (top-left, IST) */}
        {inspectedBar && (
          <div className="pointer-events-none absolute top-2 left-3 max-w-[calc(100%-190px)] flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono tabular-nums bg-[#0B0E14]/90 px-2 py-1 rounded border border-[#1F2633]">
            <span className="text-[#8B95A7]">{formatIstDateTime(inspectedBar.ts)}</span>
            <span className="text-[#8B95A7]">
              O{' '}
              <span className="text-[#E6EDF3]">
                {formatPrice(inspectedBar.open, instrument.decimals, instrument.currency)}
              </span>
            </span>
            <span className="text-[#8B95A7]">
              H{' '}
              <span className="text-[#E6EDF3]">
                {formatPrice(inspectedBar.high, instrument.decimals, instrument.currency)}
              </span>
            </span>
            <span className="text-[#8B95A7]">
              L{' '}
              <span className="text-[#E6EDF3]">
                {formatPrice(inspectedBar.low, instrument.decimals, instrument.currency)}
              </span>
            </span>
            <span className="text-[#8B95A7]">
              C{' '}
              <span
                className={
                  inspectedBar.close >= inspectedBar.open
                    ? 'text-[#34D399]'
                    : 'text-[#F87171]'
                }
              >
                {formatPrice(inspectedBar.close, instrument.decimals, instrument.currency)}
              </span>
            </span>
            <span className="text-[#8B95A7]">
              Vol <span className="text-[#E6EDF3]">{formatCompactQty(inspectedBar.volume)}</span>
            </span>
            <span className="text-[#8B95A7]">
              Delta{' '}
              <span
                className={
                  inspectedBar.delta >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
                }
              >
                {formatSignedQty(inspectedBar.delta)} ({inspectedBar.deltaPercent.toFixed(1)}%)
              </span>
            </span>
            <span className="text-[#8B95A7]">
              POC{' '}
              <span className="text-[#F59E0B]">
                {formatPrice(inspectedBar.pocPrice, instrument.decimals, instrument.currency)}
              </span>
            </span>
          </div>
        )}

        {/* Loading Older SQLite History Indicator */}
        {loadingHistory && (
          <div className="pointer-events-none absolute top-2 right-24 flex items-center gap-1.5 text-[11px] font-mono text-[#93C5FD] bg-[#11151E]/95 border border-[#2563EB]/40 px-2.5 py-1 rounded">
            <Loader2 className="w-3 h-3 animate-spin" />
            Loading earlier IST sessions...
          </div>
        )}

        {/* 2D Zoom Controls (Time X + Price Y + Auto Y + Reset) */}
        <div
          className="absolute bottom-7 left-3 flex items-center gap-1 bg-[#11151E]/95 border border-[#1F2633] rounded p-0.5"
          data-testid="chart-zoom-controls"
        >
          <button
            type="button"
            onClick={() => setBarWidth((w) => Math.min(148, w + 12))}
            aria-label="Zoom in time axis"
            className="p-1.5 text-[#9BA6B8] hover:text-white hover:bg-[#1C2332] rounded transition-colors"
            title="Time Zoom In (X-Axis)"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setBarWidth((w) => Math.max(42, w - 12))}
            aria-label="Zoom out time axis"
            className="p-1.5 text-[#9BA6B8] hover:text-white hover:bg-[#1C2332] rounded transition-colors"
            title="Time Zoom Out (X-Axis)"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>

          <span className="w-px h-4 bg-[#1F2633] mx-0.5" aria-hidden="true" />

          <button
            type="button"
            onClick={() => adjustPriceZoom(1.22)}
            aria-label="Zoom in price axis"
            data-testid="price-zoom-in-btn"
            className="px-1.5 py-1 text-[10.5px] font-mono text-[#9BA6B8] hover:text-white hover:bg-[#1C2332] rounded transition-colors"
            title="Price Zoom In (Y-Axis · or scroll/drag right price axis)"
          >
            Y+
          </button>
          <button
            type="button"
            onClick={() => adjustPriceZoom(1 / 1.22)}
            aria-label="Zoom out price axis"
            data-testid="price-zoom-out-btn"
            className="px-1.5 py-1 text-[10.5px] font-mono text-[#9BA6B8] hover:text-white hover:bg-[#1C2332] rounded transition-colors"
            title="Price Zoom Out (Y-Axis · or scroll/drag right price axis)"
          >
            Y-
          </button>
          <button
            type="button"
            onClick={toggleAutoY}
            aria-pressed={autoFitY}
            data-testid="auto-y-btn"
            className={`inline-flex items-center gap-1 px-2 py-1 text-[10.5px] font-mono rounded transition-colors ${
              autoFitY
                ? 'bg-[#2563EB]/25 text-[#93C5FD]'
                : 'text-[#F59E0B] hover:bg-[#1C2332]'
            }`}
            title={
              autoFitY
                ? 'Auto-fit Price Axis active (drag/scroll right Price Axis to unlock)'
                : `Manual Price Zoom ${priceZoom.toFixed(2)}x — click or double-click Price Axis to restore Auto Y`
            }
          >
            <Maximize2 className="w-3 h-3" />
            {autoFitY ? 'Auto Y' : `${priceZoom.toFixed(1)}x`}
          </button>

          <span className="w-px h-4 bg-[#1F2633] mx-0.5" aria-hidden="true" />

          <button
            type="button"
            onClick={resetView}
            aria-label="Reset chart zoom and scroll"
            className="p-1.5 text-[#9BA6B8] hover:text-white hover:bg-[#1C2332] rounded transition-colors"
            title="Reset X & Y View"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Synchronized ATAS Cluster Statistics Matrix */}
      {overlays.showClusterStats && layout.visibleBars.length > 0 && (
        <div
          className="border-t border-[#1F2633] bg-[#0E121A] overflow-hidden shrink-0"
          data-testid="cluster-stats-table"
        >
          {(
            [
              {
                label: 'Delta',
                getVal: (b: FootprintBar) => formatSignedQty(b.delta),
                getCls: (b: FootprintBar) =>
                  b.delta >= 0
                    ? 'bg-[#10B981]/15 text-[#34D399]'
                    : 'bg-[#EF4444]/15 text-[#F87171]',
              },
              {
                label: 'Delta %',
                getVal: (b: FootprintBar) =>
                  `${b.deltaPercent >= 0 ? '+' : ''}${b.deltaPercent.toFixed(0)}%`,
                getCls: (b: FootprintBar) =>
                  b.deltaPercent >= 0 ? 'text-[#34D399]' : 'text-[#F87171]',
              },
              {
                label: 'Max / Min Δ',
                getVal: (b: FootprintBar) =>
                  `${formatCompactQty(b.maxDelta)} / ${formatCompactQty(b.minDelta)}`,
                getCls: () => 'text-[#9BA6B8]',
              },
              {
                label: 'Cum. Delta',
                getVal: (b: FootprintBar) => formatSignedQty(b.cumDelta),
                getCls: (b: FootprintBar) =>
                  b.cumDelta >= 0 ? 'text-[#38BDF8]' : 'text-[#FB923C]',
              },
              {
                label: 'Volume',
                getVal: (b: FootprintBar) => formatCompactQty(b.volume),
                getCls: () => 'text-[#E6EDF3]',
              },
            ] as const
          ).map((metric) => (
            <div
              key={metric.label}
              className="flex items-stretch border-b border-[#181E2A] last:border-b-0 text-[10.5px] font-mono tabular-nums"
            >
              <div
                className="flex items-stretch justify-end overflow-hidden shrink-0"
                style={{ width: `${layout.plotRight}px` }}
              >
                {layout.visibleBars.map((bar) => (
                  <div
                    key={bar.ts}
                    style={{ width: `${barWidth}px` }}
                    className={`shrink-0 text-center py-1 px-1 border-l border-[#181E2A] truncate ${metric.getCls(
                      bar
                    )}`}
                  >
                    {metric.getVal(bar)}
                  </div>
                ))}
              </div>
              <div
                className="bg-[#11151E] border-l border-[#1F2633] font-sans font-medium text-[10.5px] text-[#8B95A7] px-3 py-1 flex items-center whitespace-nowrap shrink-0"
                style={{ width: `${layout.vpWidth + layout.priceAxisW}px` }}
              >
                {metric.label}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
