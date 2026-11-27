export {
  formatIsoIstLabel,
  formatIstDateTime,
  formatIstShortDate,
  formatIstTime,
  formatIstTimeSec,
  getTodayIstDateString,
  IST_TIMEZONE,
  toIstDateString,
} from '../quant/istTime';

export function formatPrice(
  value: number,
  decimals = 2,
  currency: 'INR' | 'USD' = 'INR'
): string {
  if (!Number.isFinite(value)) return '—';
  const locale = currency === 'USD' ? 'en-US' : 'en-IN';
  return value.toLocaleString(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatCompactQty(qty: number): string {
  if (!Number.isFinite(qty)) return '0';
  const abs = Math.abs(qty);
  const sign = qty < 0 ? '-' : '';
  if (abs >= 10_000_000) return `${sign}${(abs / 10_000_000).toFixed(2)}Cr`;
  if (abs >= 100_000) return `${sign}${(abs / 100_000).toFixed(2)}L`;
  if (abs >= 10_000) return `${sign}${(abs / 1_000).toFixed(1)}k`;
  if (abs > 0 && abs < 1) return `${sign}${abs.toFixed(2)}`;
  return `${sign}${Math.round(abs).toLocaleString('en-IN')}`;
}

export function formatSignedQty(qty: number): string {
  if (!Number.isFinite(qty) || qty === 0) return '0';
  return qty > 0 ? `+${formatCompactQty(qty)}` : formatCompactQty(qty);
}
