import { Timestamp } from 'firebase/firestore';

const MS_PER_DAY = 86_400_000;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Converts a Date or Firestore Timestamp into a local calendar YYYY-MM-DD string.
 */
export function dateToLocalDateStr(input) {
  if (!input) return '';
  const date = typeof input.toDate === 'function' ? input.toDate() : new Date(input);
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Returns the local calendar date formatted as YYYY-MM-DD.
 */
export function getTodayDateStr() {
  return dateToLocalDateStr(new Date());
}

/**
 * Validates that a string is a real calendar date in YYYY-MM-DD format.
 */
export function isValidCalendarDate(dateStr) {
  if (typeof dateStr !== 'string' || !ISO_DATE_PATTERN.test(dateStr)) {
    return false;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  return (
    utc.getUTCFullYear() === y &&
    utc.getUTCMonth() === m - 1 &&
    utc.getUTCDate() === d
  );
}

/**
 * Parses a YYYY-MM-DD string strictly at UTC midnight for pure calendar-day arithmetic.
 */
export function parseCalendarDateUTC(dateStr) {
  if (!isValidCalendarDate(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/**
 * Adds exact calendar months to a YYYY-MM-DD date string (clamping end-of-month dates cleanly).
 * Example: 2026-08-31 + 6 months => 2027-02-28.
 */
export function addCalendarMonths(dateStr, months = 6) {
  if (!isValidCalendarDate(dateStr)) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  const totalMonths = y * 12 + (m - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthIndex = ((totalMonths % 12) + 12) % 12;
  const maxDayInTargetMonth = new Date(Date.UTC(targetYear, targetMonthIndex + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, maxDayInTargetMonth);
  return `${targetYear}-${String(targetMonthIndex + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

/**
 * Computes exact integer calendar days from referenceDateStr (default today) to targetDateStr.
 * Returns < 0 if targetDateStr has passed, 0 if today, > 0 if in the future.
 */
export function diffCalendarDays(targetDateStr, referenceDateStr = getTodayDateStr()) {
  const targetMs = parseCalendarDateUTC(targetDateStr);
  const refMs = parseCalendarDateUTC(referenceDateStr);
  if (targetMs === null || refMs === null) return null;
  return Math.round((targetMs - refMs) / MS_PER_DAY);
}

/**
 * Computes expiration status based strictly on calendar days and remaining stock.
 * - DEPLETED when remainingQty <= 0
 * - EXPIRED when daysRemaining < 0
 * - NEAR_EXPIRATION when 0 <= daysRemaining <= warningThresholdDays
 * - SAFE when daysRemaining > warningThresholdDays
 */
export function getExpirationStatus(
  expirationDateStr,
  warningThresholdDays = 30,
  remainingQty = 1,
  referenceDateStr = getTodayDateStr()
) {
  const daysRemaining = diffCalendarDays(expirationDateStr, referenceDateStr);

  if (remainingQty <= 0) {
    return {
      status: 'DEPLETED',
      daysRemaining,
      label: 'Depleted',
    };
  }

  if (daysRemaining === null) {
    return {
      status: 'SAFE',
      daysRemaining: 0,
      label: 'Unknown',
    };
  }

  if (daysRemaining < 0) {
    return {
      status: 'EXPIRED',
      daysRemaining,
      label: 'Expired',
    };
  }

  if (daysRemaining <= warningThresholdDays) {
    return {
      status: 'NEAR_EXPIRATION',
      daysRemaining,
      label: 'Near Expiration',
    };
  }

  return {
    status: 'SAFE',
    daysRemaining,
    label: 'Safe',
  };
}

/**
 * Converts a calendar date YYYY-MM-DD into a Firestore Timestamp representing
 * the end of that calendar day across all timezones (UTC-12) so same-day batches
 * are not prematurely rejected as expired by server UTC checks.
 */
export function dateStrToEndOfDayTimestamp(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Timestamp.fromDate(new Date(Date.UTC(y, m - 1, d + 1, 11, 59, 59, 999)));
}

/**
 * Formats YYYY-MM-DD as DD/MM/YYYY for industrial warehouse legibility.
 */
export function formatDisplayDate(dateStr) {
  if (!isValidCalendarDate(dateStr)) return '—';
  const [y, m, d] = dateStr.split('-');
  return `${d}/${m}/${y}`;
}

/**
 * Formats a Firestore Timestamp or Date into a clean tabular timestamp string.
 */
export function formatTimestamp(ts) {
  if (!ts) return '—';
  const date = typeof ts.toDate === 'function' ? ts.toDate() : new Date(ts);
  if (Number.isNaN(date.getTime())) return '—';
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${day}/${month}/${year} ${hours}:${minutes}`;
}

/**
 * Generates an array of the last N calendar date strings (YYYY-MM-DD) in ascending order.
 */
export function getRecentDateRange(days = 14, referenceDateStr = getTodayDateStr()) {
  const todayMs = parseCalendarDateUTC(referenceDateStr);
  const dates = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(todayMs - i * MS_PER_DAY);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    dates.push(`${y}-${m}-${day}`);
  }
  return dates;
}

/**
 * Generates a unique human-readable batch code conforming to ^[A-Z0-9\-]+$.
 */
export function generateBatchCode(refCode, productionDate) {
  const cleanRef = String(refCode || 'REF')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  const dateCompact = String(productionDate || getTodayDateStr()).replace(/-/g, '');
  const randomSuffix = Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4).padEnd(4, 'X');
  return `B-${cleanRef}-${dateCompact}-${randomSuffix}`;
}

/**
 * Generates a unique human-readable movement code conforming to ^[A-Z0-9\-]+$.
 */
export function generateMovementCode(type) {
  const prefix =
    type === 'INCOMING'
      ? 'IN'
      : type === 'OUTGOING'
        ? 'OUT'
        : type === 'ADJUSTMENT_IN'
          ? 'ADJ-IN'
          : 'ADJ-OUT';
  const dateCompact = getTodayDateStr().replace(/-/g, '');
  const suffix = Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5).padEnd(5, '0');
  return `${prefix}-${dateCompact}-${suffix}`;
}

/**
 * Generates a unique human-readable stock adjustment code conforming to ^[A-Z0-9\-]+$.
 */
export function generateAdjustmentCode() {
  const dateCompact = getTodayDateStr().replace(/-/g, '');
  const suffix = Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5).padEnd(5, '0');
  return `ADJ-${dateCompact}-${suffix}`;
}

/**
 * Generates a unique human-readable audit code conforming to ^[A-Z0-9\-]+$.
 */
export function generateAuditCode(actionType = 'AUDIT') {
  const prefix =
    actionType === 'EDIT_BOTTLE'
      ? 'AUD-EDIT'
      : actionType === 'VOID_BOTTLE'
        ? 'AUD-VOID'
        : 'AUD-CORR';
  const dateCompact = getTodayDateStr().replace(/-/g, '');
  const suffix = Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5).padEnd(5, '0');
  return `${prefix}-${dateCompact}-${suffix}`;
}
