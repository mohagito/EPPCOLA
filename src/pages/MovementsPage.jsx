import { useMemo, useState } from 'react';
import {
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  DatabaseBackup,
  Download,
  FileJson,
  Search,
  Square,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useWarehouse } from '../context/WarehouseContext.jsx';
import {
  deleteMovementRecords,
  deleteStockAdjustmentRecords,
} from '../services/warehouseService.js';
import { TableSkeleton } from '../components/LoadingSkeleton.jsx';
import { dateToLocalDateStr, formatDisplayDate, formatTimestamp, getTodayDateStr } from '../utils/dates.js';
import {
  downloadSafeCsv,
  exportWarehouseBackupExcel,
  exportWarehouseBackupJson,
} from '../utils/dataBackup.js';
import {
  confirmDeleteHistoryRecords,
  showSuccessAlert,
  showSystemError,
} from '../utils/alerts.js';

const PAGE_SIZE = 20;

function getMovementMeta(type) {
  if (type === 'INCOMING') {
    return { label: 'Incoming', dateLabel: 'Receiving Date', shortDate: 'Rec', sign: '+', tone: 'text-emerald-700' };
  }
  if (type === 'ADJUSTMENT_IN') {
    return { label: 'Stock Adj (+)', dateLabel: 'Adjustment Date', shortDate: 'Adj', sign: '+', tone: 'text-teal-700' };
  }
  if (type === 'ADJUSTMENT_OUT') {
    return { label: 'Stock Adj (-)', dateLabel: 'Adjustment Date', shortDate: 'Adj', sign: '-', tone: 'text-amber-700' };
  }
  return { label: 'Consumed', dateLabel: 'Consumption Date', shortDate: 'Cons', sign: '-', tone: 'text-slate-700' };
}

export function MovementsPage() {
  const { isManager, userProfile } = useAuth();
  const {
    references,
    referenceCounters = [],
    bottles = [],
    movements,
    stockAdjustments = [],
    stockAudits = [],
    metrics,
    warningThresholdDays,
    loading,
  } = useWarehouse();

  const [search, setSearch] = useState('');
  const [referenceFilter, setReferenceFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState([]);
  const [removing, setRemoving] = useState(false);
  const [exportingBackup, setExportingBackup] = useState(false);

  const isAdjustmentsView = typeFilter === 'ADJUSTMENTS';

  const filteredMovements = useMemo(() => {
    if (isAdjustmentsView) return [];
    const q = search.trim().toLowerCase();
    return movements.filter((mov) => {
      if (typeFilter !== 'ALL' && mov.type !== typeFilter) return false;
      if (referenceFilter !== 'ALL' && mov.referenceId !== referenceFilter) return false;
      if (dateFrom && mov.movementDate < dateFrom) return false;
      if (dateTo && mov.movementDate > dateTo) return false;
      if (!q) return true;
      const bottleLabel = String(mov.bottleId || '');
      return (
        String(mov.movementCode || '').toLowerCase().includes(q) ||
        bottleLabel.toLowerCase().includes(q) ||
        String(mov.liveReferenceName || '').toLowerCase().includes(q) ||
        String(mov.operatorName || '').toLowerCase().includes(q)
      );
    });
  }, [isAdjustmentsView, movements, search, referenceFilter, typeFilter, dateFrom, dateTo]);

  const filteredAdjustments = useMemo(() => {
    if (!isAdjustmentsView) return [];
    const q = search.trim().toLowerCase();
    return stockAdjustments.filter((adj) => {
      if (referenceFilter !== 'ALL' && adj.referenceId !== referenceFilter) return false;
      const createdDateStr = dateToLocalDateStr(adj.createdAt);
      if (dateFrom && createdDateStr && createdDateStr < dateFrom) return false;
      if (dateTo && createdDateStr && createdDateStr > dateTo) return false;
      if (!q) return true;
      const idsJoined = Array.isArray(adj.affectedBottleIds) ? adj.affectedBottleIds.join(' ') : '';
      return (
        String(adj.adjustmentCode || '').toLowerCase().includes(q) ||
        String(adj.liveReferenceName || '').toLowerCase().includes(q) ||
        String(adj.reason || '').toLowerCase().includes(q) ||
        String(adj.managerName || '').toLowerCase().includes(q) ||
        idsJoined.toLowerCase().includes(q)
      );
    });
  }, [isAdjustmentsView, stockAdjustments, search, referenceFilter, dateFrom, dateTo]);

  const activeList = isAdjustmentsView ? filteredAdjustments : filteredMovements;
  const totalPages = Math.max(1, Math.ceil(activeList.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginated = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return activeList.slice(start, start + PAGE_SIZE);
  }, [activeList, safePage]);

  const activeIdSet = useMemo(() => new Set(activeList.map((item) => item.id)), [activeList]);
  const effectiveSelectedIds = useMemo(
    () => selectedIds.filter((id) => activeIdSet.has(id)),
    [selectedIds, activeIdSet]
  );
  const selectedIdSet = useMemo(() => new Set(effectiveSelectedIds), [effectiveSelectedIds]);
  const allFilteredSelected =
    activeList.length > 0 && effectiveSelectedIds.length === activeList.length;

  function handleToggleSelectAll() {
    if (!isManager || activeList.length === 0) return;
    if (allFilteredSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(activeList.map((item) => item.id));
    }
  }

  function handleToggleRow(id) {
    if (!isManager) return;
    setSelectedIds((prev) => {
      const validPrev = prev.filter((itemId) => activeIdSet.has(itemId));
      if (validPrev.includes(id)) {
        return validPrev.filter((itemId) => itemId !== id);
      }
      return [...validPrev, id];
    });
  }

  async function handleRemoveSelected() {
    if (!isManager || effectiveSelectedIds.length === 0 || removing) return;

    const count = effectiveSelectedIds.length;
    const confirmed = await confirmDeleteHistoryRecords({
      count,
      recordType: isAdjustmentsView ? 'adjustment' : 'movement',
    });
    if (!confirmed) return;

    setRemoving(true);
    try {
      if (isAdjustmentsView) {
        await deleteStockAdjustmentRecords({
          adjustmentIds: effectiveSelectedIds,
          userProfile,
        });
      } else {
        await deleteMovementRecords({
          movementIds: effectiveSelectedIds,
          userProfile,
        });
      }
      setSelectedIds([]);
      await showSuccessAlert(
        'Records Removed',
        `Removed ${count.toLocaleString()} ${isAdjustmentsView ? 'adjustment' : 'movement'} record(s). Your current stock quantities were not affected.`
      );
    } catch (error) {
      await showSystemError('Unable to Remove Records', error);
    } finally {
      setRemoving(false);
    }
  }

  function handleExportCsv() {
    let header;
    let rows;
    let filename;

    if (isAdjustmentsView) {
      header = [
        'Adjustment Code',
        'Reference',
        'Direction',
        'Previous Qty',
        'New Qty',
        'Difference',
        'Affected Bottle IDs',
        'Reason',
        'Manager',
        'Timestamp',
      ];
      rows = filteredAdjustments.map((a) => [
        a.adjustmentCode,
        a.liveReferenceName,
        a.direction,
        a.previousQuantity,
        a.newQuantity,
        a.quantityDifference > 0 ? `+${a.quantityDifference}` : a.quantityDifference,
        Array.isArray(a.affectedBottleIds) ? a.affectedBottleIds.join(', ') : '',
        a.reason,
        a.managerName,
        formatTimestamp(a.createdAt),
      ]);
      filename = `colastock-stock-adjustments-${getTodayDateStr()}.csv`;
    } else {
      header = [
        'Movement ID',
        'Type',
        'Reference',
        'Bottle ID',
        'Quantity',
        'Date Type',
        'Date',
        'Operator',
        'Timestamp',
      ];
      rows = filteredMovements.map((m) => {
        const meta = getMovementMeta(m.type);
        return [
          m.movementCode,
          meta.label.toUpperCase(),
          m.liveReferenceName,
          m.bottleId || '',
          meta.sign === '+' ? m.quantity : -m.quantity,
          meta.dateLabel,
          m.movementDate,
          m.operatorName,
          formatTimestamp(m.createdAt),
        ];
      });
      filename = `colastock-bottle-movements-${getTodayDateStr()}.csv`;
    }

    downloadSafeCsv(header, rows, filename);
  }

  async function handleExportFullExcelBackup() {
    if (!isManager || exportingBackup) return;
    setExportingBackup(true);
    try {
      const { filename } = await exportWarehouseBackupExcel({
        references,
        bottles,
        movements,
        stockAdjustments,
        stockAudits,
        metrics,
        warningThresholdDays,
      });
      await showSuccessAlert(
        'Full Backup Downloaded',
        `Saved ${filename} with Summary, Current Stock, All Bottles, Movements, Stock Adjustments, and Audit Trail.`
      );
    } catch (error) {
      await showSystemError('Backup Export Failed', error);
    } finally {
      setExportingBackup(false);
    }
  }

  async function handleExportFullJsonBackup() {
    if (!isManager || exportingBackup) return;
    try {
      const { filename } = exportWarehouseBackupJson({
        references,
        referenceCounters,
        bottles,
        movements,
        stockAdjustments,
        stockAudits,
        warningThresholdDays,
      });
      await showSuccessAlert(
        'JSON Snapshot Saved',
        `Downloaded complete archive ${filename} (${bottles.length} bottles, ${movements.length} movements).`
      );
    } catch (error) {
      await showSystemError('JSON Backup Failed', error);
    }
  }

  if (loading) {
    return <TableSkeleton rows={10} cols={8} />;
  }

  const hasFilters =
    Boolean(search) ||
    referenceFilter !== 'ALL' ||
    typeFilter !== 'ALL' ||
    Boolean(dateFrom) ||
    Boolean(dateTo);

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-1 lg:max-w-sm">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder={
                  isAdjustmentsView
                    ? 'Search Bottle ID, reason, manager...'
                    : 'Search Bottle ID, reference...'
                }
                className="w-full min-h-[44px] pl-9 pr-3 py-2 text-base sm:text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600 focus:bg-white"
              />
            </div>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={activeList.length === 0}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 hover:bg-slate-100 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              title="Export filtered table to CSV"
            >
              <Download className="w-4 h-4" />
              CSV
            </button>
            {isManager && (
              <>
                <button
                  type="button"
                  onClick={handleExportFullExcelBackup}
                  disabled={exportingBackup}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  title="Download complete multi-sheet Excel backup of all stock, bottles, movements, adjustments, and audits"
                >
                  <DatabaseBackup className="w-4 h-4" />
                  {exportingBackup ? 'Backing up...' : 'Backup (.xlsx)'}
                </button>
                <button
                  type="button"
                  onClick={handleExportFullJsonBackup}
                  disabled={exportingBackup}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-2.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  title="Download lossless JSON data archive"
                >
                  <FileJson className="w-4 h-4 text-slate-500" />
                  JSON
                </button>
              </>
            )}
          </div>

          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5">
            <div className="grid grid-cols-2 sm:flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {[
                { id: 'ALL', label: 'All' },
                { id: 'INCOMING', label: 'Incoming' },
                { id: 'OUTGOING', label: 'Consumed' },
                {
                  id: 'ADJUSTMENTS',
                  label:
                    stockAdjustments.length > 0
                      ? `Adjustments (${stockAdjustments.length})`
                      : 'Adjustments',
                },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setTypeFilter(tab.id);
                    setSelectedIds([]);
                    setPage(1);
                  }}
                  className={`min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    typeFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <select
              value={referenceFilter}
              onChange={(e) => {
                setReferenceFilter(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by reference"
              className="w-full sm:w-auto min-h-[44px] px-3 py-2 text-base sm:text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-emerald-600"
            >
              <option value="ALL">All References</option>
              {references.map((ref) => (
                <option key={ref.id} value={ref.id}>
                  {ref.name}
                </option>
              ))}
            </select>

            <div className="grid grid-cols-2 sm:flex items-center gap-2 text-xs text-slate-500">
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setPage(1);
                }}
                aria-label="From date"
                className="w-full sm:w-auto min-h-[44px] px-2.5 py-1.5 font-mono text-sm sm:text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800"
              />
              <input
                type="date"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setPage(1);
                }}
                aria-label="To date"
                className="w-full sm:w-auto min-h-[44px] px-2.5 py-1.5 font-mono text-sm sm:text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800"
              />
            </div>

            {hasFilters && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setReferenceFilter('ALL');
                  setTypeFilter('ALL');
                  setDateFrom('');
                  setDateTo('');
                  setSelectedIds([]);
                  setPage(1);
                }}
                className="min-h-[40px] text-xs font-medium text-emerald-700 hover:text-emerald-800 px-2 py-1.5 self-start sm:self-auto"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Manager-Only Bulk Selection & History Cleanup Bar (Stock Unaffected) */}
        {isManager && activeList.length > 0 && (
          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleToggleSelectAll}
                disabled={removing}
                className={`inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                  allFilteredSelected
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100/70'
                    : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
              >
                {allFilteredSelected ? (
                  <CheckSquare className="w-4 h-4 text-emerald-700" />
                ) : (
                  <Square className="w-4 h-4 text-slate-400" />
                )}
                <span>
                  {allFilteredSelected
                    ? `Deselect All (${activeList.length})`
                    : `Select All (${activeList.length})`}
                </span>
              </button>

              {effectiveSelectedIds.length > 0 && (
                <span className="text-xs text-slate-500">
                  <strong className="font-mono text-slate-800">{effectiveSelectedIds.length}</strong>{' '}
                  selected · Does not affect stock
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={handleRemoveSelected}
              disabled={effectiveSelectedIds.length === 0 || removing}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors bg-red-600 hover:bg-red-700 text-white disabled:bg-slate-100 disabled:text-slate-400 disabled:border disabled:border-slate-200 disabled:cursor-not-allowed"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>
                {removing
                  ? 'Removing...'
                  : effectiveSelectedIds.length > 0
                    ? `Remove Selected (${effectiveSelectedIds.length})`
                    : 'Remove Selected'}
              </span>
            </button>
          </div>
        )}
      </div>

      {/* Stock Adjustments Audit History View */}
      {isAdjustmentsView ? (
        <>
          {/* Mobile Adjustment Cards */}
          <div className="md:hidden space-y-2.5">
            {paginated.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-xl py-10 px-5 text-center text-sm text-slate-500">
                No stock quantity adjustments match your current filters.
              </div>
            ) : (
              paginated.map((adj) => {
                const isInc = adj.quantityDifference > 0;
                const ids = Array.isArray(adj.affectedBottleIds) ? adj.affectedBottleIds : [];
                const isSelected = selectedIdSet.has(adj.id);
                return (
                  <div
                    key={adj.id}
                    className={`bg-white border rounded-xl p-4 space-y-2.5 transition-colors ${
                      isSelected ? 'border-emerald-400 bg-emerald-50/30' : 'border-slate-200'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        {isManager && (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => handleToggleRow(adj.id)}
                            aria-label={`Select adjustment ${adj.adjustmentCode}`}
                            className="mt-1 h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={`text-xs font-semibold ${
                                isInc ? 'text-emerald-700' : 'text-red-700'
                              }`}
                            >
                              {isInc ? 'Stock Increase' : 'Stock Decrease'}
                            </span>
                            <span className="text-[11px] font-mono text-slate-400 truncate">
                              {adj.adjustmentCode}
                            </span>
                          </div>
                          <p className="text-sm font-semibold text-slate-900 mt-0.5 truncate">
                            {adj.liveReferenceName}
                          </p>
                        </div>
                      </div>
                      <div className="text-right shrink-0 font-mono tabular-nums">
                        <p
                          className={`text-base font-bold ${
                            isInc ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {isInc ? '+' : ''}
                          {adj.quantityDifference}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {adj.previousQuantity} → {adj.newQuantity}
                        </p>
                      </div>
                    </div>

                    <p className="text-xs text-slate-700">{adj.reason}</p>

                    <div className="flex flex-wrap gap-1">
                      {ids.slice(0, 8).map((bid) => (
                        <span
                          key={bid}
                          className="px-1.5 py-0.5 font-mono text-[11px] font-semibold bg-slate-50 border border-slate-200 text-slate-800 rounded"
                        >
                          {bid}
                        </span>
                      ))}
                      {ids.length > 8 && (
                        <span className="text-[11px] font-mono text-slate-500 py-0.5">
                          +{ids.length - 8} more
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-[11px] text-slate-500">
                      <span>{adj.managerName}</span>
                      <span className="font-mono tabular-nums">{formatTimestamp(adj.createdAt)}</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Desktop Adjustments Table */}
          <div className="hidden md:block bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                    {isManager && (
                      <th className="py-3.5 pl-5 pr-2 w-10">
                        <input
                          type="checkbox"
                          checked={allFilteredSelected}
                          onChange={handleToggleSelectAll}
                          aria-label="Select all adjustment records"
                          className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 cursor-pointer"
                        />
                      </th>
                    )}
                    <th className="py-3.5 px-5">Adjustment ID</th>
                    <th className="py-3.5 px-4">Reference</th>
                    <th className="py-3.5 px-4 text-right">Before → After</th>
                    <th className="py-3.5 px-4 text-right">Diff</th>
                    <th className="py-3.5 px-4">Affected Bottle IDs</th>
                    <th className="py-3.5 px-4">Reason</th>
                    <th className="py-3.5 px-4">Manager</th>
                    <th className="py-3.5 px-5 text-right">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {paginated.length === 0 ? (
                    <tr>
                      <td colSpan={isManager ? 9 : 8} className="py-12 px-6 text-center text-slate-500">
                        No stock quantity adjustments recorded yet.
                      </td>
                    </tr>
                  ) : (
                    paginated.map((adj) => {
                      const isInc = adj.quantityDifference > 0;
                      const ids = Array.isArray(adj.affectedBottleIds) ? adj.affectedBottleIds : [];
                      const isSelected = selectedIdSet.has(adj.id);
                      return (
                        <tr
                          key={adj.id}
                          className={`transition-colors ${
                            isSelected ? 'bg-emerald-50/40 hover:bg-emerald-50/70' : 'hover:bg-slate-50/80'
                          }`}
                        >
                          {isManager && (
                            <td className="py-3 pl-5 pr-2 w-10">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => handleToggleRow(adj.id)}
                                aria-label={`Select adjustment ${adj.adjustmentCode}`}
                                className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 cursor-pointer"
                              />
                            </td>
                          )}
                          <td className="py-3 px-5 font-mono text-xs font-medium text-slate-900 whitespace-nowrap">
                            {adj.adjustmentCode}
                          </td>
                          <td className="py-3 px-4 font-medium text-slate-900">
                            {adj.liveReferenceName}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-700 whitespace-nowrap">
                            {adj.previousQuantity} →{' '}
                            <strong className="text-slate-900">{adj.newQuantity}</strong>
                          </td>
                          <td
                            className={`py-3 px-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                              isInc ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            {isInc ? '+' : ''}
                            {adj.quantityDifference}
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-slate-800 max-w-[220px]">
                            {ids.length <= 5
                              ? ids.join(', ')
                              : `${ids.slice(0, 4).join(', ')} … (+${ids.length - 4})`}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-700 max-w-[240px]">
                            {adj.reason}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                            {adj.managerName}
                          </td>
                          <td className="py-3 px-5 text-right font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap">
                            {formatTimestamp(adj.createdAt)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : (
        <>
          {/* Mobile Card Ledger */}
          <div className="md:hidden space-y-2.5">
            {paginated.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-xl py-10 px-5 text-center text-sm text-slate-500">
                No stock movements match your current filters.
              </div>
            ) : (
              paginated.map((mov) => {
                const meta = getMovementMeta(mov.type);
                const isSelected = selectedIdSet.has(mov.id);
                return (
                  <div
                    key={mov.id}
                    className={`bg-white border rounded-xl p-4 space-y-2.5 transition-colors ${
                      isSelected ? 'border-emerald-400 bg-emerald-50/30' : 'border-slate-200'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        {isManager && (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => handleToggleRow(mov.id)}
                            aria-label={`Select movement ${mov.movementCode}`}
                            className="mt-1 h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className={`text-xs font-semibold ${meta.tone}`}>
                              {meta.label}
                            </span>
                            <span className="text-[11px] font-mono text-slate-400 truncate">
                              {mov.movementCode}
                            </span>
                          </div>
                          <p className="text-sm font-semibold text-slate-900 mt-0.5 truncate">
                            {mov.liveReferenceName}
                          </p>
                          <p className="text-xs font-mono font-semibold text-slate-700 truncate">
                            Bottle {mov.bottleId || '—'}
                          </p>
                        </div>
                      </div>
                      <p
                        className={`text-base font-bold font-mono tabular-nums shrink-0 ${
                          meta.sign === '+' ? 'text-emerald-700' : 'text-slate-900'
                        }`}
                      >
                        {meta.sign}
                        {mov.quantity.toLocaleString()}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-2.5 border-t border-slate-100 text-xs">
                      <div>
                        <span className="block text-[11px] text-slate-400">{meta.dateLabel}</span>
                        <span className="font-mono tabular-nums text-slate-800">
                          {formatDisplayDate(mov.movementDate)}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="block text-[11px] text-slate-400 truncate">
                          {mov.operatorName}
                        </span>
                        <span className="font-mono tabular-nums text-[11px] text-slate-500">
                          {formatTimestamp(mov.createdAt)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Desktop Ledger Table */}
          <div className="hidden md:block bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                    {isManager && (
                      <th className="py-3.5 pl-5 pr-2 w-10">
                        <input
                          type="checkbox"
                          checked={allFilteredSelected}
                          onChange={handleToggleSelectAll}
                          aria-label="Select all movement records"
                          className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 cursor-pointer"
                        />
                      </th>
                    )}
                    <th className="py-3.5 px-5">Movement ID</th>
                    <th className="py-3.5 px-4">Type</th>
                    <th className="py-3.5 px-4">Reference</th>
                    <th className="py-3.5 px-4">Bottle ID</th>
                    <th className="py-3.5 px-4 text-right">Qty</th>
                    <th className="py-3.5 px-4">Movement Date</th>
                    <th className="py-3.5 px-4">Operator / Manager</th>
                    <th className="py-3.5 px-5 text-right">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {paginated.length === 0 ? (
                    <tr>
                      <td colSpan={isManager ? 9 : 8} className="py-12 px-6 text-center text-slate-500">
                        No stock movements match your current filters.
                      </td>
                    </tr>
                  ) : (
                    paginated.map((mov) => {
                      const meta = getMovementMeta(mov.type);
                      const isSelected = selectedIdSet.has(mov.id);
                      return (
                        <tr
                          key={mov.id}
                          className={`transition-colors ${
                            isSelected ? 'bg-emerald-50/40 hover:bg-emerald-50/70' : 'hover:bg-slate-50/80'
                          }`}
                        >
                          {isManager && (
                            <td className="py-3 pl-5 pr-2 w-10">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => handleToggleRow(mov.id)}
                                aria-label={`Select movement ${mov.movementCode}`}
                                className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 cursor-pointer"
                              />
                            </td>
                          )}
                          <td className="py-3 px-5 font-mono text-xs font-medium text-slate-900">
                            {mov.movementCode}
                          </td>
                          <td className="py-3 px-4">
                            <span className={`text-xs font-semibold ${meta.tone}`}>
                              {meta.label}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-medium text-slate-900">
                            {mov.liveReferenceName}
                          </td>
                          <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-900">
                            {mov.bottleId || '—'}
                          </td>
                          <td
                            className={`py-3 px-4 text-right font-mono tabular-nums font-semibold ${
                              meta.sign === '+' ? 'text-emerald-700' : 'text-slate-900'
                            }`}
                          >
                            {meta.sign}
                            {mov.quantity.toLocaleString()}
                          </td>
                          <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600">
                            <span className="text-[11px] font-sans text-slate-400 mr-1.5">
                              {meta.shortDate}
                            </span>
                            {formatDisplayDate(mov.movementDate)}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-700">{mov.operatorName}</td>
                          <td className="py-3 px-5 text-right font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap">
                            {formatTimestamp(mov.createdAt)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Shared Pagination */}
      {activeList.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl px-4 sm:px-5 py-3 flex items-center justify-between gap-2 text-xs text-slate-600">
          <span className="tabular-nums hidden sm:inline">
            Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, activeList.length)} of{' '}
            {activeList.length}
          </span>
          <div className="flex items-center justify-between sm:justify-end gap-2 w-full sm:w-auto">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 min-h-[38px] px-3 py-1.5 border border-slate-200 rounded-lg font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Prev
            </button>
            <span className="font-mono tabular-nums px-1">
              {safePage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 min-h-[38px] px-3 py-1.5 border border-slate-200 rounded-lg font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
