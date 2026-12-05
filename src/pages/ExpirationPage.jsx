import { useMemo, useState } from 'react';
import { ArrowUpFromLine, Ban, Search, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useWarehouse } from '../context/WarehouseContext.jsx';
import { TableSkeleton } from '../components/LoadingSkeleton.jsx';
import { BottleStatusLabel } from '../components/StatusIndicator.jsx';
import { formatDisplayDate } from '../utils/dates.js';
import { BOTTLE_STATUS, CORRECTION_SUBTYPE, compareFefoBottles } from '../utils/bottleEngine.js';
import { executeStockCorrection, voidBottle } from '../services/warehouseService.js';
import {
  confirmRemoveExpiredBottles,
  promptVoidBottleConfirmation,
  showSuccessAlert,
  showSystemError,
} from '../utils/alerts.js';

export function ExpirationPage({ onConsumeReference }) {
  const { isManager, userProfile } = useAuth();
  const { references, bottles, warningThresholdDays, loading } = useWarehouse();

  const [statusFilter, setStatusFilter] = useState('ALL');
  const [referenceFilter, setReferenceFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [removing, setRemoving] = useState(false);

  // Active non-consumed, non-blocked individual bottles sorted strictly in FEFO order
  const monitoredBottles = useMemo(() => {
    return bottles
      .filter(
        (b) =>
          b.effectiveStatus === BOTTLE_STATUS.IN_STOCK ||
          b.effectiveStatus === BOTTLE_STATUS.EXPIRED
      )
      .sort(compareFefoBottles);
  }, [bottles]);

  const counts = useMemo(() => {
    let safe = 0;
    let near = 0;
    let expired = 0;
    monitoredBottles.forEach((b) => {
      if (b.effectiveStatus === BOTTLE_STATUS.EXPIRED) expired += 1;
      else if (b.isNearExpiration) near += 1;
      else safe += 1;
    });
    return { total: monitoredBottles.length, safe, near, expired };
  }, [monitoredBottles]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return monitoredBottles.filter((bottle) => {
      if (statusFilter === 'EXPIRED' && bottle.effectiveStatus !== BOTTLE_STATUS.EXPIRED) {
        return false;
      }
      if (
        statusFilter === 'NEAR_EXPIRATION' &&
        !(bottle.effectiveStatus === BOTTLE_STATUS.IN_STOCK && bottle.isNearExpiration)
      ) {
        return false;
      }
      if (
        statusFilter === 'SAFE' &&
        !(bottle.effectiveStatus === BOTTLE_STATUS.IN_STOCK && !bottle.isNearExpiration)
      ) {
        return false;
      }
      if (referenceFilter !== 'ALL' && bottle.referenceId !== referenceFilter) {
        return false;
      }
      if (!q) return true;
      return (
        bottle.bottleId.toLowerCase().includes(q) ||
        bottle.liveReferenceName.toLowerCase().includes(q)
      );
    });
  }, [monitoredBottles, statusFilter, referenceFilter, search]);

  const expiredInView = useMemo(
    () => filtered.filter((b) => b.effectiveStatus === BOTTLE_STATUS.EXPIRED),
    [filtered]
  );

  async function handleRemoveSingleExpired(bottle) {
    if (!isManager || removing) return;
    const reason = await promptVoidBottleConfirmation({
      bottleId: bottle.bottleId,
      referenceName: bottle.liveReferenceName,
    });
    if (!reason) return;

    setRemoving(true);
    try {
      await voidBottle({
        bottleDocId: bottle.id,
        reason,
        userProfile,
      });
      await showSuccessAlert(
        'Expired Bottle Removed',
        `Bottle ${bottle.bottleId} (${bottle.liveReferenceName}) has been marked VOIDED.`
      );
    } catch (error) {
      showSystemError('Could Not Remove Expired Bottle', error);
    } finally {
      setRemoving(false);
    }
  }

  async function handleRemoveAllExpired() {
    if (!isManager || removing || expiredInView.length === 0) return;
    const confirmed = await confirmRemoveExpiredBottles({
      count: expiredInView.length,
      bottleIds: expiredInView.map((b) => b.bottleId),
    });
    if (!confirmed) return;

    setRemoving(true);
    try {
      const groupedByRef = new Map();
      for (const bottle of expiredInView) {
        const list = groupedByRef.get(bottle.referenceId) || [];
        list.push(bottle.id);
        groupedByRef.set(bottle.referenceId, list);
      }

      let totalRemoved = 0;
      for (const [refId, docIds] of groupedByRef.entries()) {
        const res = await executeStockCorrection({
          referenceId: refId,
          bottleDocIds: docIds,
          correctionSubType: CORRECTION_SUBTYPE.VOID_ADJUSTMENT,
          reason: 'Disposed expired bottles from Expiration Monitor',
          userProfile,
        });
        totalRemoved += res.updatedBottles.length;
      }

      await showSuccessAlert(
        'Expired Bottles Removed',
        `${totalRemoved.toLocaleString()} expired ${totalRemoved === 1 ? 'bottle has' : 'bottles have'} been marked VOIDED and cleared from Expiration Monitor.`
      );
    } catch (error) {
      showSystemError('Could Not Remove Expired Bottles', error);
    } finally {
      setRemoving(false);
    }
  }

  if (loading) {
    return <TableSkeleton rows={8} cols={7} />;
  }

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Status Summary Row */}
      <section className="grid grid-cols-3 gap-2.5 sm:gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-3 sm:p-5">
          <p className="text-[11px] sm:text-xs font-medium text-emerald-700 truncate">
            Safe (&gt;{warningThresholdDays}d)
          </p>
          <p className="mt-1 sm:mt-2 text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900">
            {counts.safe.toLocaleString()}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3 sm:p-5">
          <p className="text-[11px] sm:text-xs font-medium text-amber-700 truncate">
            Near (0–{warningThresholdDays}d)
          </p>
          <p className="mt-1 sm:mt-2 text-xl sm:text-2xl font-bold font-mono tabular-nums text-amber-700">
            {counts.near.toLocaleString()}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3 sm:p-5">
          <p className="text-[11px] sm:text-xs font-medium text-red-700 truncate">Expired</p>
          <p className="mt-1 sm:mt-2 text-xl sm:text-2xl font-bold font-mono tabular-nums text-red-700">
            {counts.expired.toLocaleString()}
          </p>
        </div>
      </section>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3 flex-1">
          <div className="relative flex-1 sm:max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Bottle ID (A-1) or reference..."
              className="w-full min-h-[44px] pl-9 pr-3 py-2 text-base sm:text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600 focus:bg-white"
            />
          </div>

          <select
            value={referenceFilter}
            onChange={(e) => setReferenceFilter(e.target.value)}
            aria-label="Filter by reference"
            className="w-full sm:w-auto min-h-[44px] px-3 py-2 text-base sm:text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-emerald-600"
          >
            <option value="ALL">All References</option>
            {references.map((ref) => (
              <option key={ref.id} value={ref.id}>
                {ref.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          {isManager && expiredInView.length > 0 && (
            <button
              type="button"
              disabled={removing}
              onClick={handleRemoveAllExpired}
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 active:bg-red-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {removing ? 'Removing...' : `Remove All Expired (${expiredInView.length})`}
            </button>
          )}

          <div className="grid grid-cols-4 sm:flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {[
              { id: 'ALL', label: `All (${counts.total})` },
              { id: 'EXPIRED', label: `Exp (${counts.expired})` },
              { id: 'NEAR_EXPIRATION', label: `Near (${counts.near})` },
              { id: 'SAFE', label: `Safe (${counts.safe})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`min-h-[38px] px-2 sm:px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  statusFilter === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Mobile Card List */}
      <div className="md:hidden space-y-2.5">
        {filtered.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl py-10 px-5 text-center text-sm text-slate-500">
            No active bottles match the current filters.
          </div>
        ) : (
          filtered.map((bottle) => {
            const days = bottle.daysRemaining;
            const isExpired = bottle.effectiveStatus === BOTTLE_STATUS.EXPIRED;
            const daysColor = isExpired
              ? 'text-red-700 font-semibold'
              : bottle.isNearExpiration
                ? 'text-amber-700 font-semibold'
                : 'text-emerald-700 font-medium';

            return (
              <div
                key={bottle.id}
                className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">
                      {bottle.liveReferenceName}
                    </p>
                    <p className="text-xs font-mono font-semibold text-slate-700 mt-0.5">
                      Bottle {bottle.bottleId}
                    </p>
                  </div>
                  <p className={`text-xs font-mono tabular-nums shrink-0 ${daysColor}`}>
                    {days < 0 ? `${days}d` : days === 0 ? 'Today' : `+${days}d`}
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-2 pt-2.5 border-t border-slate-100 text-xs">
                  <div>
                    <span className="block text-[11px] text-slate-400">Production</span>
                    <span className="font-mono tabular-nums text-slate-700">
                      {formatDisplayDate(bottle.productionDate)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-slate-400">Receiving</span>
                    <span className="font-mono tabular-nums text-slate-700">
                      {formatDisplayDate(bottle.receivingDate)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-slate-400">Expiration</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900">
                      {formatDisplayDate(bottle.expirationDate)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-slate-100">
                  <BottleStatusLabel
                    effectiveStatus={bottle.effectiveStatus}
                    isNearExpiration={bottle.isNearExpiration}
                    daysRemaining={bottle.daysRemaining}
                  />
                  {isExpired ? (
                    isManager ? (
                      <button
                        type="button"
                        disabled={removing}
                        onClick={() => handleRemoveSingleExpired(bottle)}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 active:bg-red-200 border border-red-200 disabled:opacity-50 rounded-lg whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Remove
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-red-700">
                        <Ban className="w-3.5 h-3.5" />
                        Blocked
                      </span>
                    )
                  ) : (
                    <button
                      type="button"
                      onClick={() => onConsumeReference(bottle.referenceId)}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 active:bg-emerald-800 rounded-lg whitespace-nowrap"
                    >
                      <ArrowUpFromLine className="w-3.5 h-3.5" />
                      FEFO Consume
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Desktop Monitoring Table */}
      <div className="hidden md:block bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                <th className="py-3.5 px-6">Reference</th>
                <th className="py-3.5 px-4">Bottle ID</th>
                <th className="py-3.5 px-4">Production</th>
                <th className="py-3.5 px-4">Receiving</th>
                <th className="py-3.5 px-4">Expiration</th>
                <th className="py-3.5 px-4 text-right">Days</th>
                <th className="py-3.5 px-4">Status</th>
                <th className="py-3.5 px-6 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 px-6 text-center text-slate-500">
                    No active bottles match the current filters.
                  </td>
                </tr>
              ) : (
                filtered.map((bottle) => {
                  const days = bottle.daysRemaining;
                  const isExpired = bottle.effectiveStatus === BOTTLE_STATUS.EXPIRED;
                  const daysColor = isExpired
                    ? 'text-red-700 font-semibold'
                    : bottle.isNearExpiration
                      ? 'text-amber-700 font-semibold'
                      : 'text-emerald-700 font-medium';

                  return (
                    <tr key={bottle.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3.5 px-6 font-medium text-slate-900">
                        {bottle.liveReferenceName}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs font-semibold text-slate-900">
                        {bottle.bottleId}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-slate-600">
                        {formatDisplayDate(bottle.productionDate)}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-slate-600">
                        {formatDisplayDate(bottle.receivingDate)}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs tabular-nums font-medium text-slate-900">
                        {formatDisplayDate(bottle.expirationDate)}
                      </td>
                      <td className={`py-3.5 px-4 text-right font-mono tabular-nums text-xs ${daysColor}`}>
                        {days < 0 ? `${days}d` : days === 0 ? 'Today' : `+${days}d`}
                      </td>
                      <td className="py-3.5 px-4">
                        <BottleStatusLabel
                          effectiveStatus={bottle.effectiveStatus}
                          isNearExpiration={bottle.isNearExpiration}
                          daysRemaining={bottle.daysRemaining}
                        />
                      </td>
                      <td className="py-3.5 px-6 text-right">
                        {isExpired ? (
                          isManager ? (
                            <button
                              type="button"
                              disabled={removing}
                              onClick={() => handleRemoveSingleExpired(bottle)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:text-red-800 disabled:opacity-50 whitespace-nowrap"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Remove
                            </button>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-red-700">
                              <Ban className="w-3.5 h-3.5" />
                              Blocked
                            </span>
                          )
                        ) : (
                          <button
                            type="button"
                            onClick={() => onConsumeReference(bottle.referenceId)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-800 whitespace-nowrap"
                          >
                            <ArrowUpFromLine className="w-3.5 h-3.5" />
                            Consume (FEFO)
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
