/**
 * Integer-cent monetary math and US date formatting helpers.
 * Avoids floating-point rounding drift across multi-hundred-row batches.
 */

export function parseCents(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.trim().replace(/[$,\s]/g, '');
  if (!cleaned) return 0;

  // Handle accounting parentheses e.g. (12.34)
  const parenMatch = /^\((.+)\)$/.exec(cleaned);
  const normalized = parenMatch ? `-${parenMatch[1]}` : cleaned;

  const num = Number(normalized);
  if (!Number.isFinite(num)) return NaN;
  return Math.round(num * 100);
}

/** Format cents as plain CSV decimal string, e.g. 1421325 -> "14213.25" */
export function formatCsvAmount(cents: number): string {
  if (cents === 0) return '';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}${dollars}.${rem.toString().padStart(2, '0')}`;
}

/** Format cents for display with commas and $ sign, e.g. 7585804 -> "$75,858.04" */
export function formatDisplayCurrency(cents: number, signed = false): string {
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  const formatted = `${dollars.toLocaleString('en-US')}.${rem.toString().padStart(2, '0')}`;
  if (cents < 0) return `-$${formatted}`;
  if (signed && cents > 0) return `+$${formatted}`;
  return `$${formatted}`;
}

/** Format cents for tabular columns without $ prefix, e.g. 1421325 -> "14,213.25" */
export function formatTabularAmount(cents: number): string {
  if (cents === 0) return '—';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}${dollars.toLocaleString('en-US')}.${rem.toString().padStart(2, '0')}`;
}

/**
 * Normalize common date strings (YYYY-MM-DD[ HH:MM:SS], MM/DD/YYYY) into US MM/DD/YYYY.
 */
export function formatUsDate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // Already MM/DD/YYYY
  const usMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(trimmed);
  if (usMatch) {
    return `${usMatch[1].padStart(2, '0')}/${usMatch[2].padStart(2, '0')}/${usMatch[3]}`;
  }

  // ISO YYYY-MM-DD...
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(trimmed);
  if (isoMatch) {
    return `${isoMatch[2].padStart(2, '0')}/${isoMatch[3].padStart(2, '0')}/${isoMatch[1]}`;
  }

  return trimmed;
}

/** Sort key (YYYYMMDD) for comparing US or ISO dates chronologically */
export function toDateSortKey(raw: string): number {
  const us = formatUsDate(raw);
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(us);
  if (!m) return 0;
  return Number(`${m[3]}${m[1]}${m[2]}`);
}
