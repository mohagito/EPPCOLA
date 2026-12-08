import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, ArrowUpFromLine, CheckCircle2, Lock } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useWarehouse } from '../context/WarehouseContext.jsx';
import {
  executeStrictFefoConsumption,
  previewStrictFefoConsumption,
} from '../services/warehouseService.js';
import { BOTTLE_STATUS, getEligibleFefoBottles } from '../utils/bottleEngine.js';
import { formatDisplayDate, getTodayDateStr } from '../utils/dates.js';
import {
  confirmStrictFefoConsumption,
  showSuccessAlert,
  showSystemError,
  showValidationError,
} from '../utils/alerts.js';
import { BottleStatusLabel } from '../components/StatusIndicator.jsx';

export function OutgoingStockPage({ preselectedRefId = '' }) {
  const { userProfile } = useAuth();
  const { references, bottles, todayStr } = useWarehouse();

  const [referenceId, setReferenceId] = useState(preselectedRefId || '');
  const [quantity, setQuantity] = useState('');
  const [consumptionDate, setConsumptionDate] = useState(() => getTodayDateStr());
  const [submitting, setSubmitting] = useState(false);

  const eligibleCountByRefId = useMemo(() => {
    const map = new Map();
    bottles.forEach((b) => {
      if (b.isEligibleForFefo) {
        map.set(b.referenceId, (map.get(b.referenceId) || 0) + 1);
      }
    });
    return map;
  }, [bottles]);

  useEffect(() => {
    if (preselectedRefId) {
      setReferenceId(preselectedRefId);
      return;
    }
    if (!referenceId && references.length > 0) {
      const firstWithStock = references.find((r) => (eligibleCountByRefId.get(r.id) || 0) > 0);
      setReferenceId((firstWithStock || references[0]).id);
    }
  }, [preselectedRefId, references, referenceId, eligibleCountByRefId]);

  const selectedRef = useMemo(
    () => references.find((r) => r.id === referenceId) || null,
    [references, referenceId]
  );

  // Authoritative FEFO queue for the selected reference
  const eligibleQueue = useMemo(() => {
    if (!referenceId) return [];
    return getEligibleFefoBottles(bottles, referenceId, todayStr);
  }, [bottles, referenceId, todayStr]);

  const excludedCounts = useMemo(() => {
    let expired = 0;
    let blocked = 0;
    bottles.forEach((b) => {
      if (b.referenceId !== referenceId) return;
      if (b.effectiveStatus === BOTTLE_STATUS.EXPIRED) expired += 1;
      if (b.effectiveStatus === BOTTLE_STATUS.BLOCKED) blocked += 1;
    });
    return { expired, blocked };
  }, [bottles, referenceId]);

  const requestedQty = Number(quantity);
  const isValidQty = Number.isInteger(requestedQty) && requestedQty > 0;
  const hasEnoughStock = isValidQty && requestedQty <= eligibleQueue.length;

  const autoSelectedPreview = useMemo(() => {
    if (!hasEnoughStock) return [];
    return eligibleQueue.slice(0, requestedQty);
  }, [eligibleQueue, requestedQty, hasEnoughStock]);

  async function handleSubmit(e) {
    e.preventDefault();
    if (submitting) return;

    if (!selectedRef) {
      await showValidationError('Select a reference first.');
      return;
    }
    if (!Number.isInteger(requestedQty) || requestedQty <= 0) {
      await showValidationError('Enter a positive whole number of bottles to consume.');
      return;
    }
    if (!consumptionDate) {
      await showValidationError('Select a consumption date.');
      return;
    }

    setSubmitting(true);
    try {
      // Step 1: Query live Firestore for authoritative Strict FEFO selection (never trust stale UI state)
      const liveFefo = await previewStrictFefoConsumption({
        referenceId: selectedRef.id,
        quantity: requestedQty,
      });

      // Step 2: Transparently display every exact Bottle ID + Expiration Date for operator confirmation
      const confirmed = await confirmStrictFefoConsumption({
        referenceName: selectedRef.name,
        quantity: requestedQty,
        consumptionDate,
        selectedBottles: liveFefo.selected,
      });

      if (!confirmed) {
        setSubmitting(false);
        return;
      }

      // Step 3: Execute atomic Strict FEFO transaction on Firestore
      const result = await executeStrictFefoConsumption({
        referenceId: selectedRef.id,
        quantity: requestedQty,
        consumptionDate,
        userProfile,
      });

      setQuantity('');

      const idsSummary = result.consumedBottles.map((b) => b.bottleId).join(', ');
      await showSuccessAlert(
        'Consumed Bottles Recorded',
        `Consumed ${result.quantity} bottle(s) (${idsSummary}) on ${formatDisplayDate(consumptionDate)}.`
      );
    } catch (error) {
      await showSystemError('Consumption Failed', error);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-start">
      {/* Left: Strict FEFO Request Form */}
      <form
        onSubmit={handleSubmit}
        className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-5"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">Strict FEFO Consumption</h2>
          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
            <Lock className="w-3.5 h-3.5" />
            Auto FEFO
          </span>
        </div>

        <div className="space-y-4">
          <div>
            <label htmlFor="out-ref" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Reference
            </label>
            <select
              id="out-ref"
              value={referenceId}
              onChange={(e) => {
                setReferenceId(e.target.value);
                setQuantity('');
              }}
              className="w-full min-h-[46px] px-3 py-2.5 text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
            >
              {references.map((ref) => {
                const avail = eligibleCountByRefId.get(ref.id) || 0;
                return (
                  <option key={ref.id} value={ref.id}>
                    {ref.name} — {avail.toLocaleString()} eligible
                  </option>
                );
              })}
            </select>
          </div>

          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1.5">
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Eligible Non-Expired</span>
              <span className="font-mono tabular-nums font-semibold text-emerald-700">
                {eligibleQueue.length.toLocaleString()} bottles
              </span>
            </div>
            {(excludedCounts.expired > 0 || excludedCounts.blocked > 0) && (
              <div className="flex justify-between gap-2 text-red-700">
                <span>Excluded (Expired / Blocked)</span>
                <span className="font-mono tabular-nums font-semibold">
                  {excludedCounts.expired} exp · {excludedCounts.blocked} blk
                </span>
              </div>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="out-qty" className="text-xs font-semibold text-slate-700">
                Consumed Bottles
              </label>
              {eligibleQueue.length > 0 && (
                <button
                  type="button"
                  onClick={() => setQuantity(String(eligibleQueue.length))}
                  className="min-h-[32px] px-1 text-xs font-medium text-emerald-700 hover:text-emerald-800"
                >
                  All ({eligibleQueue.length})
                </button>
              )}
            </div>
            <input
              id="out-qty"
              type="number"
              inputMode="numeric"
              min="1"
              max={Math.max(1, eligibleQueue.length)}
              step="1"
              required
              disabled={eligibleQueue.length === 0}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              placeholder="1"
              className="w-full min-h-[46px] px-3 py-2.5 text-base sm:text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600 disabled:bg-slate-100"
            />
          </div>

          <div>
            <label htmlFor="out-date" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Consumption Date
            </label>
            <input
              id="out-date"
              type="date"
              required
              value={consumptionDate}
              onChange={(e) => setConsumptionDate(e.target.value)}
              className="w-full min-h-[46px] px-3 py-2.5 text-base sm:text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
            />
          </div>

          {isValidQty && requestedQty > eligibleQueue.length && (
            <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
              <span>
                Insufficient eligible stock: requested {requestedQty}, available {eligibleQueue.length}.
              </span>
            </div>
          )}
        </div>

        <button
          type="submit"
          disabled={submitting || !hasEnoughStock}
          className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap"
        >
          <ArrowUpFromLine className="w-4 h-4 shrink-0" />
          {submitting ? 'Processing FEFO...' : 'Review & Confirm Consumed'}
        </button>
      </form>

      {/* Right: Automatic FEFO Bottle Selection Transparency */}
      <div className="lg:col-span-7 space-y-4">
        {/* Selected Bottles Preview */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-900">
              Selected Automatically (FEFO)
            </h2>
            {autoSelectedPreview.length > 0 && (
              <span className="font-mono text-xs font-semibold text-emerald-700 tabular-nums">
                {autoSelectedPreview.length} bottle(s)
              </span>
            )}
          </div>

          {eligibleQueue.length === 0 ? (
            <div className="py-8 px-4 text-center border border-dashed border-slate-200 rounded-lg text-sm text-slate-500">
              No eligible non-expired bottles in stock for this reference.
            </div>
          ) : autoSelectedPreview.length === 0 ? (
            <div className="py-6 px-4 text-center border border-dashed border-slate-200 rounded-lg text-sm text-slate-500">
              Enter a quantity to see the exact bottles selected by Strict FEFO.
            </div>
          ) : (
            <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
              {autoSelectedPreview.map((bottle, idx) => (
                <div
                  key={bottle.id}
                  className="p-3 rounded-lg border border-emerald-200 bg-emerald-50/40 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-6 h-6 rounded-md bg-emerald-700 text-white font-mono text-xs font-bold flex items-center justify-center shrink-0">
                      {idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm font-bold text-slate-900">
                          {bottle.bottleId}
                        </span>
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500">
                        Prod {formatDisplayDate(bottle.productionDate)} · Rec{' '}
                        {formatDisplayDate(bottle.receivingDate)}
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="block text-[11px] text-slate-500">Expiration</span>
                    <span className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                      {formatDisplayDate(bottle.expirationDate)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Full Read-Only FEFO Priority Queue */}
        {eligibleQueue.length > 0 && (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">FEFO Priority Queue</h3>
              <span className="font-mono text-xs text-slate-500 tabular-nums">
                {eligibleQueue.length} in stock
              </span>
            </div>
            <div className="divide-y divide-slate-100 max-h-[280px] overflow-y-auto">
              {eligibleQueue.slice(0, 50).map((bottle, idx) => {
                const isSelected = idx < autoSelectedPreview.length;
                return (
                  <div
                    key={bottle.id}
                    className={`px-4 sm:px-6 py-2.5 flex items-center justify-between gap-3 text-xs ${
                      isSelected ? 'bg-emerald-50/50' : ''
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="font-mono text-slate-400 w-6 tabular-nums">#{idx + 1}</span>
                      <span className="font-mono font-semibold text-slate-900">
                        {bottle.bottleId}
                      </span>
                      <span className="font-mono text-slate-500 hidden sm:inline">
                        Rec {formatDisplayDate(bottle.receivingDate)}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-mono tabular-nums font-medium text-slate-800">
                        Exp {formatDisplayDate(bottle.expirationDate)}
                      </span>
                      <BottleStatusLabel
                        effectiveStatus={bottle.effectiveStatus}
                        isNearExpiration={bottle.isNearExpiration}
                        daysRemaining={bottle.daysRemaining}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
