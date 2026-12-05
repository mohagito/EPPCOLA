import { useMemo, useState } from 'react';
import { CheckSquare, Download, FileSpreadsheet, Square, X } from 'lucide-react';
import { formatDisplayDate } from '../utils/dates.js';
import {
  downloadBottleLabelsExcel,
  downloadSingleLabelExcelBatch,
  LABEL_SPEC,
  splitBottlesIntoLabelBatches,
} from '../utils/excelLabels.js';
import { showSystemError } from '../utils/alerts.js';

export function LabelExportModal({ open, title, bottles = [], onClose }) {
  const [selectedIds, setSelectedIds] = useState(() => bottles.map((b) => b.id || b.bottleId));
  const [downloadingKey, setDownloadingKey] = useState('');

  const bottleKey = (b) => b.id || b.bottleId;

  const validKeySet = useMemo(() => new Set(bottles.map(bottleKey)), [bottles]);
  const effectiveSelectedKeys = useMemo(() => {
    const filtered = selectedIds.filter((k) => validKeySet.has(k));
    return filtered;
  }, [selectedIds, validKeySet]);
  const selectedKeySet = useMemo(() => new Set(effectiveSelectedKeys), [effectiveSelectedKeys]);

  const selectedBottles = useMemo(
    () => bottles.filter((b) => selectedKeySet.has(bottleKey(b))),
    [bottles, selectedKeySet]
  );

  const batches = useMemo(
    () => splitBottlesIntoLabelBatches(selectedBottles),
    [selectedBottles]
  );

  if (!open) return null;

  const allSelected = bottles.length > 0 && effectiveSelectedKeys.length === bottles.length;

  function toggleAll() {
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(bottles.map(bottleKey));
    }
  }

  function toggleOne(key) {
    setSelectedIds((prev) => {
      const validPrev = prev.filter((k) => validKeySet.has(k));
      if (validPrev.includes(key)) {
        return validPrev.filter((k) => k !== key);
      }
      return [...validPrev, key];
    });
  }

  async function handleDownloadAll() {
    if (selectedBottles.length === 0 || downloadingKey) return;
    setDownloadingKey('ALL');
    try {
      await downloadBottleLabelsExcel(selectedBottles);
    } catch (error) {
      await showSystemError('Excel Label Export Failed', error);
    } finally {
      setDownloadingKey('');
    }
  }

  async function handleDownloadBatch(batch) {
    if (downloadingKey) return;
    const key = `PART_${batch.partNumber}`;
    setDownloadingKey(key);
    try {
      await downloadSingleLabelExcelBatch(batch);
    } catch (error) {
      await showSystemError('Excel Label Export Failed', error);
    } finally {
      setDownloadingKey('');
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-xl bg-white rounded-t-2xl sm:rounded-xl border border-slate-200 shadow-xl overflow-hidden max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-900 truncate">
              {title || 'Download Bottle Labels (.xlsx)'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {LABEL_SPEC.widthMm} × {LABEL_SPEC.heightMm} mm · {LABEL_SPEC.labelsPerExcel} labels per Excel · 1 tab (A4)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close label export modal"
            className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {/* Selection Header */}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={toggleAll}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 hover:text-slate-900"
            >
              {allSelected ? (
                <CheckSquare className="w-4 h-4 text-emerald-700" />
              ) : (
                <Square className="w-4 h-4 text-slate-400" />
              )}
              <span>
                {allSelected
                  ? `All Selected (${bottles.length})`
                  : `Select All (${bottles.length})`}
              </span>
            </button>
            <span className="text-xs font-mono text-slate-500">
              {selectedBottles.length} bottle{selectedBottles.length === 1 ? '' : 's'} →{' '}
              {batches.length} Excel file{batches.length === 1 ? '' : 's'}
            </span>
          </div>

          {/* Bottle Checklist */}
          <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-56 overflow-y-auto">
            {bottles.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No bottles available for label export.
              </div>
            ) : (
              bottles.map((bottle) => {
                const key = bottleKey(bottle);
                const checked = selectedKeySet.has(key);
                return (
                  <label
                    key={key}
                    className={`px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer text-xs transition-colors ${
                      checked ? 'bg-emerald-50/40' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleOne(key)}
                        className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                      />
                      <span className="font-mono font-bold text-slate-900 shrink-0">
                        {bottle.bottleId}
                      </span>
                      <span className="text-slate-600 truncate">
                        {bottle.liveReferenceName || bottle.referenceName}
                      </span>
                    </div>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                      Exp {formatDisplayDate(bottle.expirationDate)}
                    </span>
                  </label>
                );
              })
            )}
          </div>

          {/* Generated 8-label Excel Files Preview */}
          {batches.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-700">
                Excel Files Ready ({batches.length})
              </p>
              <div className="space-y-1.5">
                {batches.map((batch) => {
                  const rangeLabel =
                    batch.startBottleId === batch.endBottleId
                      ? batch.startBottleId
                      : `${batch.startBottleId} → ${batch.endBottleId}`;
                  const isBusy = downloadingKey === `PART_${batch.partNumber}`;
                  return (
                    <div
                      key={batch.partNumber}
                      className="flex items-center justify-between gap-3 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileSpreadsheet className="w-4 h-4 text-emerald-700 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 truncate">
                            {batches.length > 1
                              ? `Excel ${batch.partNumber} of ${batches.length}`
                              : 'Excel Label Sheet'}{' '}
                            <span className="font-mono text-emerald-700">({rangeLabel})</span>
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {batch.count} label{batch.count === 1 ? '' : 's'} · 1 tab · 97 × 67.7 mm
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(downloadingKey)}
                        onClick={() => handleDownloadBatch(batch)}
                        className="min-h-[34px] px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 bg-white hover:bg-emerald-50 border border-slate-200 disabled:opacity-50 rounded-md whitespace-nowrap shrink-0"
                      >
                        <Download className="w-3.5 h-3.5" />
                        {isBusy ? 'Saving...' : 'Download'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/60 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] px-4 py-2 text-xs font-medium text-slate-700 hover:text-slate-900 bg-white border border-slate-200 rounded-lg"
          >
            Close
          </button>
          <button
            type="button"
            disabled={selectedBottles.length === 0 || Boolean(downloadingKey)}
            onClick={handleDownloadAll}
            className="min-h-[40px] px-4 py-2 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-lg whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            {downloadingKey === 'ALL'
              ? 'Generating...'
              : batches.length > 1
                ? `Download All (${batches.length} Excel Files)`
                : 'Download Excel (.xlsx)'}
          </button>
        </div>
      </div>
    </div>
  );
}
