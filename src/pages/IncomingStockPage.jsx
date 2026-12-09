import { useEffect, useMemo, useState } from 'react';
import { ArrowDownToLine, Download, FileText, SlidersHorizontal } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useWarehouse } from '../context/WarehouseContext.jsx';
import { registerIncomingBottles } from '../services/warehouseService.js';
import {
  addCalendarMonths,
  diffCalendarDays,
  formatDisplayDate,
  getExpirationStatus,
  getTodayDateStr,
} from '../utils/dates.js';
import { formatBottleId } from '../utils/bottleIds.js';
import {
  downloadBottleLabelsPdf,
  downloadSingleLabelPdfBatch,
  PDF_LABEL_SPEC,
  splitBottlesIntoPdfBatches,
} from '../utils/pdfLabels.js';
import {
  confirmIncomingBottles,
  showIncomingRegisteredWithLabelsAlert,
  showSystemError,
  showValidationError,
} from '../utils/alerts.js';
import { ExpirationStatusLabel } from '../components/StatusIndicator.jsx';

export function IncomingStockPage({ preselectedRefId = '', onNavigate }) {
  const { userProfile, isManager } = useAuth();
  const { references, countersByRefId, warningThresholdDays, todayStr } = useWarehouse();

  const activeReferences = useMemo(() => references.filter((r) => r.active), [references]);

  const [referenceId, setReferenceId] = useState(preselectedRefId || '');
  const [quantity, setQuantity] = useState('');
  const [productionDate, setProductionDate] = useState(() => getTodayDateStr());
  const [receivingDate, setReceivingDate] = useState(() => getTodayDateStr());
  const [expirationDate, setExpirationDate] = useState(() => addCalendarMonths(getTodayDateStr(), 6));
  const [submitting, setSubmitting] = useState(false);
  const [lastReceivedBatch, setLastReceivedBatch] = useState(null);
  const [downloadingKey, setDownloadingKey] = useState('');

  useEffect(() => {
    if (preselectedRefId && activeReferences.some((r) => r.id === preselectedRefId)) {
      setReferenceId(preselectedRefId);
    } else if (
      activeReferences.length > 0 &&
      (!referenceId || !activeReferences.some((r) => r.id === referenceId))
    ) {
      setReferenceId(activeReferences[0].id);
    }
  }, [preselectedRefId, activeReferences, referenceId]);

  const selectedRef = useMemo(
    () => activeReferences.find((r) => r.id === referenceId) || null,
    [activeReferences, referenceId]
  );

  const nextIdPreview = useMemo(() => {
    if (!selectedRef) return null;
    const lastSeq = countersByRefId.get(selectedRef.id)?.lastSequence || 0;
    const qty = Number(quantity);
    const startSeq = lastSeq + 1;
    const startId = formatBottleId(startSeq);
    if (!Number.isInteger(qty) || qty <= 0) {
      return { startId, endId: null, count: 0 };
    }
    const endId = formatBottleId(lastSeq + Math.min(qty, 5000));
    return { startId, endId, count: qty };
  }, [selectedRef, countersByRefId, quantity]);

  const previewExpiration = useMemo(() => {
    if (!expirationDate) return null;
    return getExpirationStatus(expirationDate, warningThresholdDays, 1, todayStr);
  }, [expirationDate, warningThresholdDays, todayStr]);

  const shelfLifeDays = useMemo(() => {
    if (!productionDate || !expirationDate) return null;
    return diffCalendarDays(expirationDate, productionDate);
  }, [productionDate, expirationDate]);

  const lastLabelBatches = useMemo(
    () => (lastReceivedBatch ? splitBottlesIntoPdfBatches(lastReceivedBatch.bottles) : []),
    [lastReceivedBatch]
  );

  function handleProductionDateChange(nextProdDate) {
    setProductionDate(nextProdDate);
    const autoExp = addCalendarMonths(nextProdDate, 6);
    if (autoExp) {
      setExpirationDate(autoExp);
    }
  }

  async function handleDownloadAllLastLabels() {
    if (!lastReceivedBatch?.bottles?.length || downloadingKey) return;
    setDownloadingKey('ALL');
    try {
      await downloadBottleLabelsPdf(lastReceivedBatch.bottles);
    } catch (error) {
      await showSystemError('PDF Label Export Failed', error);
    } finally {
      setDownloadingKey('');
    }
  }

  async function handleDownloadSingleLastBatch(batch) {
    if (downloadingKey) return;
    setDownloadingKey(`PART_${batch.partNumber}`);
    try {
      await downloadSingleLabelPdfBatch(batch);
    } catch (error) {
      await showSystemError('PDF Label Export Failed', error);
    } finally {
      setDownloadingKey('');
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (submitting) return;
    const qty = Number(quantity);

    if (!selectedRef) {
      await showValidationError('Select an active reference.');
      return;
    }
    if (!Number.isInteger(qty) || qty <= 0 || qty > 5000) {
      await showValidationError('Quantity received must be a whole number between 1 and 5,000.');
      return;
    }
    if (!productionDate || !receivingDate || !expirationDate) {
      await showValidationError('Enter valid production, receiving, and expiration dates.');
      return;
    }
    if (receivingDate < productionDate) {
      await showValidationError('Receiving date cannot be earlier than production date.');
      return;
    }
    if (expirationDate <= productionDate) {
      await showValidationError('Expiration date must be after production date.');
      return;
    }

    const confirmed = await confirmIncomingBottles({
      referenceName: selectedRef.name,
      quantity: qty,
      productionDate,
      receivingDate,
      expirationDate,
      previewStartId: nextIdPreview?.startId,
      previewEndId: nextIdPreview?.endId,
    });

    if (!confirmed) return;

    setSubmitting(true);
    try {
      const result = await registerIncomingBottles({
        reference: selectedRef,
        quantity: qty,
        receivingDate,
        productionDate,
        expirationDate,
        userProfile,
      });

      setQuantity('');
      setLastReceivedBatch(result);

      const batches = splitBottlesIntoPdfBatches(result.bottles);
      const shouldDownload = await showIncomingRegisteredWithLabelsAlert({
        referenceName: result.referenceName,
        quantity: result.quantity,
        startBottleId: result.startBottleId,
        endBottleId: result.endBottleId,
        fileCount: batches.length,
      });

      if (shouldDownload && result.bottles?.length > 0) {
        await downloadBottleLabelsPdf(result.bottles);
      }
    } catch (error) {
      await showSystemError('Incoming Registration Failed', error);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-start">
      {/* Main Form */}
      <form
        onSubmit={handleSubmit}
        className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-4 sm:p-8 space-y-5"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">Incoming Delivery</h2>
          {isManager && (
            <button
              type="button"
              onClick={() => onNavigate('adjust', { referenceId: selectedRef?.id || '' })}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-emerald-700 transition-colors whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Adjust Stock
            </button>
          )}
        </div>

        {activeReferences.length === 0 ? (
          <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-800">
            No active references available.
          </div>
        ) : (
          <div className="space-y-4 sm:space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="in-ref" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Reference
                </label>
                <select
                  id="in-ref"
                  value={referenceId}
                  onChange={(e) => setReferenceId(e.target.value)}
                  required
                  className="w-full min-h-[46px] px-3 py-2.5 text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                >
                  {activeReferences.map((ref) => (
                    <option key={ref.id} value={ref.id}>
                      {ref.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="in-qty" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Quantity (Bottles)
                </label>
                <input
                  id="in-qty"
                  type="number"
                  inputMode="numeric"
                  min="1"
                  max="5000"
                  step="1"
                  required
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  placeholder="8"
                  className="w-full min-h-[46px] px-3 py-2.5 text-base sm:text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label htmlFor="in-prod-date" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Production Date
                </label>
                <input
                  id="in-prod-date"
                  type="date"
                  required
                  value={productionDate}
                  onChange={(e) => handleProductionDateChange(e.target.value)}
                  className="w-full min-h-[46px] px-3 py-2.5 text-base sm:text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <label htmlFor="in-rec-date" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Receiving Date
                </label>
                <input
                  id="in-rec-date"
                  type="date"
                  required
                  value={receivingDate}
                  onChange={(e) => setReceivingDate(e.target.value)}
                  className="w-full min-h-[46px] px-3 py-2.5 text-base sm:text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <label htmlFor="in-exp-date" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Expiration Date
                </label>
                <input
                  id="in-exp-date"
                  type="date"
                  required
                  value={expirationDate}
                  onChange={(e) => setExpirationDate(e.target.value)}
                  className="w-full min-h-[46px] px-3 py-2.5 text-base sm:text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                />
              </div>
            </div>

            <div className="pt-2 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => onNavigate('inventory')}
                className="w-full sm:w-auto min-h-[46px] px-4 py-2.5 text-sm font-medium text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
              >
                View Bottles
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="w-full sm:w-auto min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
              >
                <ArrowDownToLine className="w-4 h-4 shrink-0" />
                {submitting ? 'Registering...' : 'Confirm Incoming'}
              </button>
            </div>
          </div>
        )}
      </form>

      {/* Right Column: Live Preview + Recent Delivery PDF Labels */}
      <aside className="lg:col-span-5 space-y-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">Bottle ID Preview</h3>

          <dl className="divide-y divide-slate-100 text-sm">
            <div className="py-2.5 flex items-center justify-between gap-4">
              <dt className="text-slate-500">Reference</dt>
              <dd className="font-medium text-slate-900 text-right">
                {selectedRef ? selectedRef.name : '—'}
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <dt className="text-slate-500">Quantity</dt>
              <dd className="font-mono tabular-nums font-semibold text-emerald-700">
                {Number(quantity) > 0 ? `${Number(quantity).toLocaleString()} bottles` : '—'}
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <dt className="text-slate-500">Assigned Bottle IDs</dt>
              <dd className="font-mono text-xs tabular-nums font-semibold text-slate-900">
                {nextIdPreview?.count > 0
                  ? nextIdPreview.startId === nextIdPreview.endId
                    ? nextIdPreview.startId
                    : `${nextIdPreview.startId} → ${nextIdPreview.endId}`
                  : nextIdPreview?.startId
                    ? `Next: ${nextIdPreview.startId}`
                    : '—'}
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <dt className="text-slate-500">PDF Label Files</dt>
              <dd className="font-mono text-xs tabular-nums text-slate-700 text-right">
                {nextIdPreview?.count > 0
                  ? `${Math.ceil(nextIdPreview.count / PDF_LABEL_SPEC.labelsPerPdf)} PDF${Math.ceil(nextIdPreview.count / PDF_LABEL_SPEC.labelsPerPdf) === 1 ? '' : 's'} (8 labels/PDF · A4)`
                  : '8 labels / PDF · A4 Portrait'}
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <dt className="text-slate-500">Production Date</dt>
              <dd className="font-mono text-xs tabular-nums text-slate-800">
                {formatDisplayDate(productionDate)}
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <dt className="text-slate-500">Receiving Date</dt>
              <dd className="font-mono text-xs tabular-nums text-slate-800">
                {formatDisplayDate(receivingDate)}
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <dt className="text-slate-500">Expiration Date</dt>
              <dd className="font-mono text-xs tabular-nums font-medium text-slate-900">
                {formatDisplayDate(expirationDate)}
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <dt className="text-slate-500">Shelf Life</dt>
              <dd className="font-mono text-xs tabular-nums text-slate-700">
                {shelfLifeDays !== null && shelfLifeDays > 0 ? `${shelfLifeDays} days` : '—'}
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-4">
              <dt className="text-slate-500">Status</dt>
              <dd>
                {previewExpiration ? (
                  <ExpirationStatusLabel
                    status={previewExpiration.status}
                    daysRemaining={previewExpiration.daysRemaining}
                  />
                ) : (
                  <span className="text-xs text-slate-400">—</span>
                )}
              </dd>
            </div>
          </dl>
        </div>

        {lastReceivedBatch && lastLabelBatches.length > 0 && (
          <div className="bg-white border border-emerald-200 rounded-xl p-4 sm:p-5 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900">
                  PDF Labels Ready
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {lastReceivedBatch.referenceName} · {lastReceivedBatch.quantity} bottle
                  {lastReceivedBatch.quantity === 1 ? '' : 's'} (
                  {lastReceivedBatch.startBottleId === lastReceivedBatch.endBottleId
                    ? lastReceivedBatch.startBottleId
                    : `${lastReceivedBatch.startBottleId} → ${lastReceivedBatch.endBottleId}`}
                  )
                </p>
              </div>
              <span className="text-[11px] font-mono text-emerald-700 shrink-0">
                A4 · 2×4
              </span>
            </div>

            <div className="space-y-1.5">
              {lastLabelBatches.map((batch) => {
                const rangeLabel =
                  batch.startBottleId === batch.endBottleId
                    ? batch.startBottleId
                    : `${batch.startBottleId} → ${batch.endBottleId}`;
                const isBusy = downloadingKey === `PART_${batch.partNumber}`;
                return (
                  <div
                    key={batch.partNumber}
                    className="flex items-center justify-between gap-2.5 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-4 h-4 text-emerald-700 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 truncate">
                          {lastLabelBatches.length > 1
                            ? `PDF ${batch.partNumber}/${lastLabelBatches.length}`
                            : 'PDF Label Sheet'}{' '}
                          <span className="font-mono text-emerald-700">({rangeLabel})</span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {batch.count} label{batch.count === 1 ? '' : 's'} · Print at 100% scale
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(downloadingKey)}
                      onClick={() => handleDownloadSingleLastBatch(batch)}
                      className="min-h-[34px] px-2.5 py-1 inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 bg-white hover:bg-emerald-50 border border-slate-200 disabled:opacity-50 rounded-md whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {isBusy ? 'Saving...' : '.pdf'}
                    </button>
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              disabled={Boolean(downloadingKey)}
              onClick={handleDownloadAllLastLabels}
              className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 rounded-lg transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              {downloadingKey === 'ALL'
                ? 'Generating PDF...'
                : lastLabelBatches.length > 1
                  ? `Download All (${lastLabelBatches.length} PDFs)`
                  : 'Download PDF Labels (.pdf)'}
            </button>

            {isManager && (
              <button
                type="button"
                onClick={() =>
                  onNavigate('adjust', { referenceId: lastReceivedBatch.referenceId || '' })
                }
                className="w-full min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Made a mistake on this delivery? Fix in Stock Adjustment
              </button>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
