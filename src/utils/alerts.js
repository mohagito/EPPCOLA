import Swal from 'sweetalert2';
import { formatDisplayDate } from './dates.js';
import { getReadableErrorMessage } from '../firebase/errors.js';

const baseConfig = {
  customClass: {
    popup: 'colastock-swal',
  },
  reverseButtons: true,
  focusCancel: false,
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function confirmIncomingBottles({
  referenceName,
  quantity,
  productionDate,
  receivingDate,
  expirationDate,
  previewStartId,
  previewEndId,
}) {
  const idRangeLabel =
    previewStartId && previewEndId
      ? previewStartId === previewEndId
        ? previewStartId
        : `${previewStartId} → ${previewEndId}`
      : `${quantity} sequential IDs`;

  const result = await Swal.fire({
    ...baseConfig,
    title: 'Confirm Incoming Bottles',
    icon: 'question',
    html: `
      <div style="text-align:left; font-size:13px; color:#334155; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:12px 14px; margin-top:8px;">
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
          <span style="color:#64748b;">Reference</span>
          <strong style="color:#0f172a; text-align:right;">${escapeHtml(referenceName)}</strong>
        </div>
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
          <span style="color:#64748b;">Quantity</span>
          <strong style="font-family:IBM Plex Mono,monospace; color:#15803d;">+${Number(quantity).toLocaleString()} bottle(s)</strong>
        </div>
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
          <span style="color:#64748b;">Next Bottle IDs</span>
          <strong style="font-family:IBM Plex Mono,monospace; color:#0f172a;">${escapeHtml(idRangeLabel)}</strong>
        </div>
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
          <span style="color:#64748b;">Production Date</span>
          <span style="font-family:IBM Plex Mono,monospace;">${escapeHtml(formatDisplayDate(productionDate))}</span>
        </div>
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
          <span style="color:#64748b;">Receiving Date</span>
          <span style="font-family:IBM Plex Mono,monospace;">${escapeHtml(formatDisplayDate(receivingDate))}</span>
        </div>
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0;">
          <span style="color:#64748b;">Expiration Date</span>
          <strong style="font-family:IBM Plex Mono,monospace; color:#0f172a;">${escapeHtml(formatDisplayDate(expirationDate))}</strong>
        </div>
      </div>
    `,
    showCancelButton: true,
    confirmButtonText: 'Register Bottles',
    cancelButtonText: 'Cancel',
  });

  return result.isConfirmed;
}

export async function confirmStrictFefoConsumption({
  referenceName,
  quantity,
  consumptionDate,
  selectedBottles,
}) {
  const rowsHtml = selectedBottles
    .map(
      (b) => `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
        <strong style="font-family:IBM Plex Mono,monospace; color:#0f172a;">${escapeHtml(b.bottleId)}</strong>
        <span style="font-family:IBM Plex Mono,monospace; font-size:12px; color:#475569;">Exp ${escapeHtml(formatDisplayDate(b.expirationDate))}</span>
      </div>
    `
    )
    .join('');

  const result = await Swal.fire({
    ...baseConfig,
    title: 'Confirm FEFO Consumption',
    icon: 'question',
    html: `
      <div style="text-align:left; font-size:13px; color:#334155; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:12px 14px; margin-top:8px;">
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
          <span style="color:#64748b;">Reference</span>
          <strong style="color:#0f172a; text-align:right;">${escapeHtml(referenceName)}</strong>
        </div>
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
          <span style="color:#64748b;">Consumed Quantity</span>
          <strong style="font-family:IBM Plex Mono,monospace; color:#b91c1c;">-${Number(quantity).toLocaleString()} bottle(s)</strong>
        </div>
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0;">
          <span style="color:#64748b;">Consumption Date</span>
          <span style="font-family:IBM Plex Mono,monospace;">${escapeHtml(formatDisplayDate(consumptionDate))}</span>
        </div>
      </div>
      <div style="text-align:left; margin-top:10px;">
        <div style="font-size:11px; font-weight:600; color:#475569; margin-bottom:4px;">Selected Bottles (Strict FEFO):</div>
        <div style="max-height:180px; overflow-y:auto; background:#ffffff; border:1px solid #e2e8f0; border-radius:8px; padding:4px 12px; font-size:13px;">
          ${rowsHtml}
        </div>
      </div>
    `,
    showCancelButton: true,
    confirmButtonText: 'Confirm Consumed',
    cancelButtonText: 'Cancel',
  });

  return result.isConfirmed;
}

export function showValidationError(message) {
  return Swal.fire({
    ...baseConfig,
    icon: 'warning',
    title: 'Validation Required',
    text: message,
    confirmButtonText: 'Fix Input',
  });
}

export function showSuccessAlert(title, text) {
  return Swal.fire({
    ...baseConfig,
    icon: 'success',
    title,
    text,
    confirmButtonText: 'Done',
    timer: 3600,
    timerProgressBar: true,
  });
}

export async function confirmAction({ title, text, confirmButtonText = 'Confirm', danger = false }) {
  const result = await Swal.fire({
    ...baseConfig,
    customClass: {
      popup: 'colastock-swal',
      confirmButton: danger ? 'colastock-swal-danger' : '',
    },
    icon: danger ? 'warning' : 'question',
    title,
    text,
    showCancelButton: true,
    confirmButtonText,
    cancelButtonText: 'Cancel',
  });
  return result.isConfirmed;
}

export function showSystemError(title, error) {
  return Swal.fire({
    ...baseConfig,
    icon: 'error',
    title: title || 'Operation Failed',
    text: getReadableErrorMessage(error),
    confirmButtonText: 'Close',
  });
}

/**
 * SweetAlert2 dialog for Manager Bottle Void operation.
 * Displays Bottle ID and Reference and requires a mandatory void reason.
 * Returns the trimmed reason string if confirmed, or null if cancelled.
 */
export async function promptVoidBottleConfirmation({ bottleId, referenceName }) {
  const result = await Swal.fire({
    ...baseConfig,
    customClass: {
      popup: 'colastock-swal',
      confirmButton: 'colastock-swal-danger',
    },
    icon: 'warning',
    title: `Void Bottle ${bottleId}?`,
    html: `
      <div style="text-align:left; font-size:13px; color:#334155; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:10px 14px; margin-top:6px;">
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
          <span style="color:#64748b;">Bottle ID</span>
          <strong style="font-family:IBM Plex Mono,monospace; color:#0f172a;">${escapeHtml(bottleId)}</strong>
        </div>
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0;">
          <span style="color:#64748b;">Reference</span>
          <strong style="color:#0f172a; text-align:right;">${escapeHtml(referenceName)}</strong>
        </div>
      </div>
      <p style="text-align:left; font-size:12px; color:#64748b; margin:10px 0 4px;">
        This marks the bottle as <strong>VOIDED</strong>, excludes it from available stock and FEFO, and preserves its original incoming history.
      </p>
    `,
    input: 'textarea',
    inputLabel: 'Reason for voiding (required)',
    inputPlaceholder: 'e.g. Damaged container, entry error, failed inspection...',
    inputAttributes: {
      'aria-label': 'Reason for voiding',
      maxlength: '500',
    },
    showCancelButton: true,
    confirmButtonText: 'Confirm Void',
    cancelButtonText: 'Cancel',
    inputValidator: (value) => {
      const trimmed = String(value ?? '').trim();
      if (trimmed.length < 3) {
        return 'Please enter a reason (at least 3 characters).';
      }
      return null;
    },
  });

  if (!result.isConfirmed || !result.value) return null;
  return String(result.value).trim();
}

/**
 * SweetAlert2 confirmation dialog for Manager Stock Quantity Adjustment.
 * Displays Material Reference, Current -> New quantity, Difference, exact affected Bottle IDs,
 * and mandatory correction reason before committing the atomic transaction.
 */
export async function confirmStockQuantityAdjustment({
  referenceName,
  previousQuantity,
  newQuantity,
  difference,
  affectedBottleIds = [],
  reason,
  productionDate = '',
  receivingDate = '',
  expirationDate = '',
}) {
  const isIncrease = difference > 0;
  const diffLabel = `${isIncrease ? '+' : ''}${Number(difference).toLocaleString()} bottle(s)`;
  const diffColor = isIncrease ? '#15803d' : '#b91c1c';
  const maxPreview = 24;
  const previewIds = affectedBottleIds.slice(0, maxPreview);
  const extraCount = affectedBottleIds.length - previewIds.length;

  const idsHtml = previewIds
    .map(
      (id) =>
        `<span style="display:inline-block; font-family:IBM Plex Mono,monospace; font-size:12px; font-weight:600; color:#0f172a; background:#f1f5f9; border:1px solid #cbd5e1; border-radius:4px; padding:2px 6px; margin:2px;">${escapeHtml(id)}</span>`
    )
    .join('');

  const datesSection = isIncrease
    ? `
      <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
        <span style="color:#64748b;">Production / Receiving</span>
        <span style="font-family:IBM Plex Mono,monospace; font-size:12px;">${escapeHtml(formatDisplayDate(productionDate))} · ${escapeHtml(formatDisplayDate(receivingDate))}</span>
      </div>
      <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
        <span style="color:#64748b;">Expiration Date</span>
        <strong style="font-family:IBM Plex Mono,monospace; font-size:12px; color:#0f172a;">${escapeHtml(formatDisplayDate(expirationDate))}</strong>
      </div>
    `
    : '';

  const result = await Swal.fire({
    ...baseConfig,
    customClass: {
      popup: 'colastock-swal',
      confirmButton: isIncrease ? '' : 'colastock-swal-danger',
    },
    icon: isIncrease ? 'question' : 'warning',
    title: 'Confirm Stock Adjustment',
    html: `
      <div style="text-align:left; font-size:13px; color:#334155; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:12px 14px; margin-top:8px;">
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
          <span style="color:#64748b;">Reference</span>
          <strong style="color:#0f172a; text-align:right;">${escapeHtml(referenceName)}</strong>
        </div>
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
          <span style="color:#64748b;">Available Stock</span>
          <strong style="font-family:IBM Plex Mono,monospace; color:#0f172a;">${Number(previousQuantity).toLocaleString()} → ${Number(newQuantity).toLocaleString()}</strong>
        </div>
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
          <span style="color:#64748b;">Difference</span>
          <strong style="font-family:IBM Plex Mono,monospace; color:${diffColor};">${escapeHtml(diffLabel)}</strong>
        </div>
        ${datesSection}
        <div style="padding:6px 0 2px;">
          <span style="color:#64748b; display:block; font-size:11px; margin-bottom:2px;">Reason</span>
          <span style="color:#0f172a; font-size:12px;">${escapeHtml(reason)}</span>
        </div>
      </div>
      <div style="text-align:left; margin-top:10px;">
        <div style="font-size:11px; font-weight:600; color:#475569; margin-bottom:4px;">
          ${isIncrease ? 'New Bottle IDs to Create (IN_STOCK):' : 'Exact Bottle IDs to Mark VOIDED:'}
        </div>
        <div style="max-height:130px; overflow-y:auto; background:#ffffff; border:1px solid #e2e8f0; border-radius:8px; padding:6px 8px;">
          ${idsHtml}
          ${extraCount > 0 ? `<span style="display:inline-block; font-size:11px; color:#64748b; padding:2px 6px;">+${extraCount} more</span>` : ''}
        </div>
      </div>
    `,
    showCancelButton: true,
    confirmButtonText: isIncrease ? 'Confirm Increase' : 'Confirm Decrease',
    cancelButtonText: 'Cancel',
  });

  return result.isConfirmed;
}

/**
 * SweetAlert2 confirmation for removing selected movement or stock adjustment history records.
 * Explicitly confirms that current inventory quantities, bottles, and FEFO order remain untouched.
 */
export async function confirmDeleteHistoryRecords({ count, recordType = 'movement' }) {
  const noun =
    recordType === 'adjustment'
      ? count === 1
        ? 'stock adjustment record'
        : 'stock adjustment records'
      : count === 1
        ? 'movement record'
        : 'movement records';

  const result = await Swal.fire({
    ...baseConfig,
    customClass: {
      popup: 'colastock-swal',
      confirmButton: 'colastock-swal-danger',
    },
    icon: 'warning',
    title: `Remove ${Number(count).toLocaleString()} ${noun}?`,
    html: `
      <div style="text-align:left; font-size:13px; color:#334155; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:12px 14px; margin-top:8px;">
        <p style="margin:0 0 8px; color:#0f172a;">
          This permanently removes <strong>${Number(count).toLocaleString()}</strong> selected ${escapeHtml(noun)} from Movement History.
        </p>
        <p style="margin:0; font-size:12px; color:#047857; font-weight:600;">
          Your current stock quantities, individual bottles, Bottle IDs, and FEFO order will NOT be affected.
        </p>
      </div>
    `,
    showCancelButton: true,
    confirmButtonText: `Remove (${Number(count).toLocaleString()})`,
    cancelButtonText: 'Cancel',
  });

  return result.isConfirmed;
}

/**
 * SweetAlert2 confirmation for Manager bulk disposal/voiding of expired bottles
 * directly from the Expiration Monitor.
 */
export async function confirmRemoveExpiredBottles({ count, bottleIds = [] }) {
  const maxPreview = 24;
  const previewIds = bottleIds.slice(0, maxPreview);
  const extraCount = bottleIds.length - previewIds.length;

  const idsHtml = previewIds
    .map(
      (id) =>
        `<span style="display:inline-block; font-family:IBM Plex Mono,monospace; font-size:12px; font-weight:600; color:#991b1b; background:#fef2f2; border:1px solid #fecaca; border-radius:4px; padding:2px 6px; margin:2px;">${escapeHtml(id)}</span>`
    )
    .join('');

  const noun = count === 1 ? 'expired bottle' : 'expired bottles';

  const result = await Swal.fire({
    ...baseConfig,
    customClass: {
      popup: 'colastock-swal',
      confirmButton: 'colastock-swal-danger',
    },
    icon: 'warning',
    title: `Remove ${Number(count).toLocaleString()} ${noun}?`,
    html: `
      <div style="text-align:left; font-size:13px; color:#334155; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:12px 14px; margin-top:8px;">
        <p style="margin:0 0 8px; color:#0f172a;">
          This marks <strong>${Number(count).toLocaleString()}</strong> ${escapeHtml(noun)} as <strong>VOIDED</strong> and clears them from Expiration Monitor and Dashboard alerts.
        </p>
        <p style="margin:0; font-size:12px; color:#64748b;">
          Active non-expired stock and Bottle ID sequences are preserved with full audit traceability.
        </p>
      </div>
      ${
        previewIds.length > 0
          ? `<div style="text-align:left; margin-top:10px;">
              <div style="font-size:11px; font-weight:600; color:#475569; margin-bottom:4px;">
                Expired Bottle IDs to Remove:
              </div>
              <div style="max-height:130px; overflow-y:auto; background:#ffffff; border:1px solid #e2e8f0; border-radius:8px; padding:6px 8px;">
                ${idsHtml}
                ${extraCount > 0 ? `<span style="display:inline-block; font-size:11px; color:#64748b; padding:2px 6px;">+${extraCount} more</span>` : ''}
              </div>
            </div>`
          : ''
      }
    `,
    showCancelButton: true,
    confirmButtonText: `Remove Expired (${Number(count).toLocaleString()})`,
    cancelButtonText: 'Cancel',
  });

  return result.isConfirmed;
}

/**
 * SweetAlert2 success dialog after registering incoming bottles, offering an immediate
 * one-click option to download calibrated 97 × 67.7 mm Excel label sheets (8 labels/file, 1 tab).
 * Returns true if the user clicked "Download Excel Labels".
 */
export async function showIncomingRegisteredWithLabelsAlert({
  referenceName,
  quantity,
  startBottleId,
  endBottleId,
  fileCount,
}) {
  const rangeText =
    startBottleId === endBottleId ? startBottleId : `${startBottleId} → ${endBottleId}`;
  const filesLabel =
    fileCount === 1
      ? '1 Excel file (1 tab · 97 × 67.7 mm)'
      : `${fileCount} Excel files (8 labels/file · 1 tab · 97 × 67.7 mm)`;

  const result = await Swal.fire({
    ...baseConfig,
    icon: 'success',
    title: 'Bottles Registered',
    html: `
      <div style="text-align:left; font-size:13px; color:#334155; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:12px 14px; margin-top:8px;">
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
          <span style="color:#64748b;">Reference</span>
          <strong style="color:#0f172a; text-align:right;">${escapeHtml(referenceName)}</strong>
        </div>
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
          <span style="color:#64748b;">Created</span>
          <strong style="font-family:IBM Plex Mono,monospace; color:#047857;">${Number(quantity).toLocaleString()} bottle(s)</strong>
        </div>
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0; border-bottom:1px solid #e2e8f0;">
          <span style="color:#64748b;">Bottle IDs</span>
          <strong style="font-family:IBM Plex Mono,monospace; color:#0f172a;">${escapeHtml(rangeText)}</strong>
        </div>
        <div style="display:flex; justify-content:space-between; gap:12px; padding:4px 0;">
          <span style="color:#64748b;">Label Sheets</span>
          <span style="font-size:12px; color:#0f172a; text-align:right;">${escapeHtml(filesLabel)}</span>
        </div>
      </div>
    `,
    showCancelButton: true,
    confirmButtonText: fileCount > 1 ? `Download Labels (${fileCount} Excel)` : 'Download Excel Labels',
    cancelButtonText: 'Done',
  });

  return result.isConfirmed;
}
