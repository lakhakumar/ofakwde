export const IST_TIMEZONE = 'Asia/Kolkata';
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoDate(dateStr: string): boolean {
  return ISO_DATE_REGEX.test(dateStr.trim());
}

/**
 * Convert an epoch ms timestamp to YYYY-MM-DD strictly in IST (Asia/Kolkata, UTC+05:30).
 */
export function toIstDateString(tsMs: number): string {
  const shifted = new Date(tsMs + IST_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getTodayIstDateString(nowMs = Date.now()): string {
  return toIstDateString(nowMs);
}

/**
 * Return exact [startMs, endMs] UTC epoch ms bounds for a given YYYY-MM-DD IST calendar day.
 */
export function getIstDayBounds(dateIst: string): { startMs: number; endMs: number } {
  const [y, m, d] = dateIst.split('-').map(Number);
  const utcMidnight = Date.UTC(y, (m || 1) - 1, d || 1, 0, 0, 0, 0);
  const startMs = utcMidnight - IST_OFFSET_MS;
  const endMs = startMs + 24 * 60 * 60 * 1000 - 1;
  return { startMs, endMs };
}

export function formatIstTime(tsMs: number): string {
  return new Date(tsMs).toLocaleTimeString('en-IN', {
    timeZone: IST_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatIstTimeSec(tsMs: number): string {
  return new Date(tsMs).toLocaleTimeString('en-IN', {
    timeZone: IST_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatIstShortDate(tsMs: number): string {
  return new Date(tsMs).toLocaleDateString('en-IN', {
    timeZone: IST_TIMEZONE,
    day: '2-digit',
    month: 'short',
  });
}

export function formatIstDateTime(tsMs: number): string {
  return `${formatIstShortDate(tsMs)} ${formatIstTime(tsMs)} IST`;
}

/**
 * Format YYYY-MM-DD IST string into readable label e.g. "27 Nov 2026 (IST)"
 */
export function formatIsoIstLabel(dateIst: string): string {
  if (!isValidIsoDate(dateIst)) return dateIst;
  const { startMs } = getIstDayBounds(dateIst);
  // Add 12 hours to stay safely mid-day in IST
  const midDay = startMs + 12 * 60 * 60 * 1000;
  return `${new Date(midDay).toLocaleDateString('en-IN', {
    timeZone: IST_TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })} (IST)`;
}
