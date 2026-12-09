import { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  History,
  Minus,
  Plus,
  RotateCcw,
  Scale,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useWarehouse } from '../context/WarehouseContext.jsx';
import {
  executeStockCorrection,
  executeStockQuantityAdjustment,
} from '../services/warehouseService.js';
import {
  BOTTLE_STATUS,
  compareFefoBottles,
  CORRECTION_SUBTYPE,
  MAX_ADJUSTMENT_DELTA,
  selectBottlesForStockDecrease,
} from '../utils/bottleEngine.js';
import { generateSequenceBottleIds } from '../utils/bottleIds.js';
import {
  addCalendarMonths,
  diffCalendarDays,
  formatDisplayDate,
  formatTimestamp,
  getTodayDateStr,
  isValidCalendarDate,
} from '../utils/dates.js';
import {
  downloadBottleLabelsPdf,
  downloadSingleLabelPdfBatch,
  splitBottlesIntoPdfBatches,
} from '../utils/pdfLabels.js';
import {
  confirmAction,
  confirmStockQuantityAdjustment,
  showSuccessAlert,
  showSystemError,
  showValidationError,
} from '../utils/alerts.js';
import { TableSkeleton } from '../components/LoadingSkeleton.jsx';

const QTY_REASON_CHIPS = [
  'Incoming entry mistake',
  'Physical stock count correction',
  'Damaged / broken bottle',
  'Wrong quantity received',
];

const DATE_REASON_CHIPS = [
  'Wrong date entered on incoming',
  'Supplier label date correction',
  'Expiration date correction',
];

const UNDO_REASON_CHIPS = [
  'Consumed by mistake',
  'Wrong reference scanned',
  'Bottle returned unopened',
];

const MODES = [
  { id: 'quantity', label: 'Change Quantity', desc: 'Add, remove, or set exact stock count', icon: Scale },
  { id: 'dates', label: 'Fix Dates', desc: 'Correct wrong dates on a delivery or bottle', icon: Calendar },
  { id: 'undo', label: 'Undo Consumed', desc: 'Restore bottles marked consumed by mistake', icon: RotateCcw },
];

export function StockAdjustmentPage({ preselectedRefId = '', onNavigate }) {
  const { isManager, userProfile } = useAuth();
  const {
    references,
    countersByRefId,
    bottles,
    stockAdjustments,
    todayStr,
    loading,
  } = useWarehouse();

  const [mode, setMode] = useState('quantity');
  const [selectedRefId, setSelectedRefId] = useState(preselectedRefId || '');

  // Mode 1: Quick Quantity State
  const [newQtyInput, setNewQtyInput] = useState('');
  const [qtyProdDate, setQtyProdDate] = useState(() => getTodayDateStr());
  const [qtyRecDate, setQtyRecDate] = useState(() => getTodayDateStr());
  const [qtyExpDate, setQtyExpDate] = useState(() => addCalendarMonths(getTodayDateStr(), 6));
  const [qtyCustomExp, setQtyCustomExp] = useState(false);
  const [qtyReason, setQtyReason] = useState('');
  const [showCustomBottlePicker, setShowCustomBottlePicker] = useState(false);
  const [selectedDecreaseIds, setSelectedDecreaseIds] = useState([]);
  const [savingQty, setSavingQty] = useState(false);
  const [lastAddedBottlesResult, setLastAddedBottlesResult] = useState(null);
  const [downloadingKey, setDownloadingKey] = useState('');

  // Mode 2: Fix Dates State
  const [dateSelectedIds, setDateSelectedIds] = useState([]);
  const [fixProdDate, setFixProdDate] = useState(() => getTodayDateStr());
  const [fixRecDate, setFixRecDate] = useState(() => getTodayDateStr());
  const [fixExpDate, setFixExpDate] = useState(() => addCalendarMonths(getTodayDateStr(), 6));
  const [fixCustomExp, setFixCustomExp] = useState(false);
  const [fixReason, setFixReason] = useState('');
  const [savingDates, setSavingDates] = useState(false);

  // Mode 3: Undo Consumed State
  const [undoSelectedIds, setUndoSelectedIds] = useState([]);
  const [undoReason, setUndoReason] = useState('');
  const [savingUndo, setSavingUndo] = useState(false);

  const activeReferences = useMemo(() => references.filter((r) => r.active), [references]);

  const inStockCountByRef = useMemo(() => {
    const map = new Map();
    for (const b of bottles) {
      if (b.effectiveStatus === BOTTLE_STATUS.IN_STOCK) {
        map.set(b.referenceId, (map.get(b.referenceId) || 0) + 1);
      }
    }
    return map;
  }, [bottles]);

  // Keep reference selection valid and respect preselectedRefId
  useEffect(() => {
    if (preselectedRefId && references.some((r) => r.id === preselectedRefId)) {
      setSelectedRefId(preselectedRefId);
      const count = inStockCountByRef.get(preselectedRefId) || 0;
      setNewQtyInput(String(count));
    } else if (!selectedRefId && references.length > 0) {
      const firstId = activeReferences[0]?.id || references[0].id;
      setSelectedRefId(firstId);
      const count = inStockCountByRef.get(firstId) || 0;
      setNewQtyInput(String(count));
    }
  }, [preselectedRefId, references, activeReferences, selectedRefId, inStockCountByRef]);

  const selectedRef = useMemo(
    () => references.find((r) => r.id === selectedRefId) || null,
    [references, selectedRefId]
  );

  // Eligible IN_STOCK bottles for the chosen reference
  const refInStockBottles = useMemo(() => {
    if (!selectedRefId) return [];
    return bottles
      .filter((b) => b.referenceId === selectedRefId && b.effectiveStatus === BOTTLE_STATUS.IN_STOCK)
      .sort(compareFefoBottles);
  }, [bottles, selectedRefId]);

  const currentQty = refInStockBottles.length;

  function handleReferenceChange(nextRefId) {
    setSelectedRefId(nextRefId);
    const nextCount = inStockCountByRef.get(nextRefId) || 0;
    setNewQtyInput(String(nextCount));
    setShowCustomBottlePicker(false);
    setSelectedDecreaseIds([]);
    setDateSelectedIds([]);
    setUndoSelectedIds([]);
  }

  // Parse new quantity
  const parsedNewQty = useMemo(() => {
    if (newQtyInput === '' || newQtyInput === null || newQtyInput === undefined) return null;
    const trimmed = String(newQtyInput).trim();
    if (!/^-?\d+$/.test(trimmed)) return NaN;
    return Number(trimmed);
  }, [newQtyInput]);

  const qtyDiff = useMemo(() => {
    if (parsedNewQty === null || Number.isNaN(parsedNewQty) || parsedNewQty < 0) return 0;
    return parsedNewQty - currentQty;
  }, [parsedNewQty, currentQty]);

  function applyQuickDelta(delta) {
    const base =
      parsedNewQty !== null && !Number.isNaN(parsedNewQty) && parsedNewQty >= 0
        ? parsedNewQty
        : currentQty;
    const next = Math.max(0, base + delta);
    setNewQtyInput(String(next));
  }

  // Auto-select latest IN_STOCK bottles whenever decreasing
  useEffect(() => {
    if (qtyDiff >= 0) {
      setSelectedDecreaseIds([]);
      return;
    }
    const removeCount = Math.abs(qtyDiff);
    if (removeCount > refInStockBottles.length) {
      setSelectedDecreaseIds([]);
      return;
    }
    const { selected } = selectBottlesForStockDecrease(
      refInStockBottles,
      selectedRefId,
      removeCount,
      todayStr
    );
    setSelectedDecreaseIds(selected.map((b) => b.id));
  }, [qtyDiff, refInStockBottles, selectedRefId, todayStr]);

  const previewNewBottleIds = useMemo(() => {
    if (!selectedRefId || qtyDiff <= 0 || qtyDiff > MAX_ADJUSTMENT_DELTA) return [];
    const lastSeq = countersByRefId.get(selectedRefId)?.lastSequence || 0;
    return generateSequenceBottleIds(lastSeq + 1, qtyDiff).map((item) => item.bottleId);
  }, [selectedRefId, qtyDiff, countersByRefId]);

  const selectedDecreaseBottles = useMemo(() => {
    const idSet = new Set(selectedDecreaseIds);
    return refInStockBottles.filter((b) => idSet.has(b.id));
  }, [refInStockBottles, selectedDecreaseIds]);

  function toggleDecreaseBottle(docId) {
    const requiredCount = Math.abs(qtyDiff);
    setSelectedDecreaseIds((prev) => {
      if (prev.includes(docId)) return prev.filter((id) => id !== docId);
      if (prev.length >= requiredCount) return [...prev.slice(1), docId];
      return [...prev, docId];
    });
  }

  // Mode 2: Unconsumed bottles grouped by delivery (Production + Receiving + Expiration)
  const unconsumedBottles = useMemo(() => {
    if (!selectedRefId) return [];
    return bottles
      .filter(
        (b) =>
          b.referenceId === selectedRefId &&
          (b.effectiveStatus === BOTTLE_STATUS.IN_STOCK ||
            b.effectiveStatus === BOTTLE_STATUS.EXPIRED ||
            b.effectiveStatus === BOTTLE_STATUS.BLOCKED)
      )
      .sort((a, b) => (b.sequenceNumber || 0) - (a.sequenceNumber || 0));
  }, [bottles, selectedRefId]);

  const deliveryGroups = useMemo(() => {
    const map = new Map();
    for (const b of unconsumedBottles) {
      const key = `${b.productionDate}|${b.receivingDate}|${b.expirationDate}`;
      if (!map.has(key)) {
        map.set(key, {
          key,
          productionDate: b.productionDate,
          receivingDate: b.receivingDate,
          expirationDate: b.expirationDate,
          bottles: [],
        });
      }
      map.get(key).bottles.push(b);
    }
    return Array.from(map.values()).map((g) => {
      const sorted = [...g.bottles].sort((a, b) => (a.sequenceNumber || 0) - (b.sequenceNumber || 0));
      return {
        ...g,
        bottles: sorted,
        startId: sorted[0]?.bottleId,
        endId: sorted[sorted.length - 1]?.bottleId,
      };
    });
  }, [unconsumedBottles]);

  function selectDeliveryGroup(group) {
    const ids = group.bottles.map((b) => b.id);
    setDateSelectedIds(ids);
    setFixProdDate(group.productionDate);
    setFixRecDate(group.receivingDate);
    setFixExpDate(group.expirationDate);
    setFixCustomExp(group.expirationDate !== addCalendarMonths(group.productionDate, 6));
  }

  function toggleDateBottle(docId) {
    setDateSelectedIds((prev) => {
      const next = prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId];
      if (next.length === 1) {
        const b = unconsumedBottles.find((x) => x.id === next[0]);
        if (b) {
          setFixProdDate(b.productionDate);
          setFixRecDate(b.receivingDate);
          setFixExpDate(b.expirationDate);
          setFixCustomExp(b.expirationDate !== addCalendarMonths(b.productionDate, 6));
        }
      }
      return next;
    });
  }

  // Mode 3: Recently consumed bottles for Undo Consumed
  const consumedBottles = useMemo(() => {
    if (!selectedRefId) return [];
    return bottles
      .filter(
        (b) => b.referenceId === selectedRefId && b.effectiveStatus === BOTTLE_STATUS.CONSUMED
      )
      .sort((a, b) => {
        const dA = a.outgoingDate || '';
        const dB = b.outgoingDate || '';
        if (dA !== dB) return dB.localeCompare(dA);
        return (b.sequenceNumber || 0) - (a.sequenceNumber || 0);
      });
  }, [bottles, selectedRefId]);

  function toggleUndoBottle(docId) {
    setUndoSelectedIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId]
    );
  }

  // Last added PDF label batches
  const lastAddedPdfBatches = useMemo(
    () =>
      lastAddedBottlesResult?.affectedBottles?.length
        ? splitBottlesIntoPdfBatches(lastAddedBottlesResult.affectedBottles)
        : [],
    [lastAddedBottlesResult]
  );

  // Recent adjustments feed
  const recentAdjustments = useMemo(
    () => (stockAdjustments || []).slice(0, 8),
    [stockAdjustments]
  );

  async function handleDownloadAllAddedPdfs() {
    if (!lastAddedBottlesResult?.affectedBottles?.length || downloadingKey) return;
    setDownloadingKey('ALL');
    try {
      await downloadBottleLabelsPdf(lastAddedBottlesResult.affectedBottles);
    } catch (error) {
      await showSystemError('PDF Label Export Failed', error);
    } finally {
      setDownloadingKey('');
    }
  }

  async function handleDownloadSingleAddedPdf(batch) {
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

  // Submit Mode 1: Quick Quantity Adjustment
  async function handleSubmitQuantity(e) {
    e.preventDefault();
    if (!isManager || savingQty) return;

    if (!selectedRef) {
      await showValidationError('Select a material reference.');
      return;
    }
    if (
      parsedNewQty === null ||
      Number.isNaN(parsedNewQty) ||
      !Number.isInteger(parsedNewQty) ||
      parsedNewQty < 0
    ) {
      await showValidationError('New quantity must be a whole number (0 or more).');
      return;
    }
    if (qtyDiff === 0) {
      await showValidationError(`Stock is already ${currentQty}. Change the quantity first.`);
      return;
    }
    if (Math.abs(qtyDiff) > MAX_ADJUSTMENT_DELTA) {
      await showValidationError(
        `Maximum single adjustment is ${MAX_ADJUSTMENT_DELTA} bottles. Split larger changes into two steps.`
      );
      return;
    }
    const cleanReason = qtyReason.trim();
    if (cleanReason.length < 3) {
      await showValidationError('Select a quick reason chip or type a short reason.');
      return;
    }

    let affectedIds = [];
    if (qtyDiff > 0) {
      if (!selectedRef.active) {
        await showValidationError('Cannot add bottles to an inactive reference.');
        return;
      }
      if (
        !isValidCalendarDate(qtyProdDate) ||
        !isValidCalendarDate(qtyRecDate) ||
        !isValidCalendarDate(qtyExpDate)
      ) {
        await showValidationError('Enter valid production, receiving, and expiration dates.');
        return;
      }
      if (qtyProdDate > qtyRecDate) {
        await showValidationError('Production date cannot be after receiving date.');
        return;
      }
      if (qtyExpDate <= qtyProdDate) {
        await showValidationError('Expiration date must be after production date.');
        return;
      }
      const expectedSixM = addCalendarMonths(qtyProdDate, 6);
      if (!qtyCustomExp && qtyExpDate !== expectedSixM) {
        await showValidationError(
          `Expiration date must equal Production Date + 6 months (${formatDisplayDate(expectedSixM)}).`
        );
        return;
      }
      const expDays = diffCalendarDays(qtyExpDate, todayStr);
      if (expDays === null || expDays < 0) {
        await showValidationError('Expiration date cannot be in the past for added IN_STOCK bottles.');
        return;
      }
      affectedIds = previewNewBottleIds;
    } else {
      const removeCount = Math.abs(qtyDiff);
      if (selectedDecreaseIds.length !== removeCount) {
        await showValidationError(
          `Select exactly ${removeCount} bottle(s) to remove (currently ${selectedDecreaseIds.length}).`
        );
        return;
      }
      affectedIds = selectedDecreaseBottles.map((b) => b.bottleId);
    }

    const confirmed = await confirmStockQuantityAdjustment({
      referenceName: selectedRef.name,
      previousQuantity: currentQty,
      newQuantity: parsedNewQty,
      difference: qtyDiff,
      affectedBottleIds: affectedIds,
      reason: cleanReason,
      productionDate: qtyDiff > 0 ? qtyProdDate : '',
      receivingDate: qtyDiff > 0 ? qtyRecDate : '',
      expirationDate: qtyDiff > 0 ? qtyExpDate : '',
    });
    if (!confirmed) return;

    setSavingQty(true);
    try {
      const result = await executeStockQuantityAdjustment({
        referenceId: selectedRef.id,
        newQuantity: parsedNewQty,
        reason: cleanReason,
        productionDate: qtyDiff > 0 ? qtyProdDate : null,
        receivingDate: qtyDiff > 0 ? qtyRecDate : null,
        expirationDate: qtyDiff > 0 ? qtyExpDate : null,
        allowCustomExpiration: qtyCustomExp,
        selectedBottleDocIds: qtyDiff < 0 ? selectedDecreaseIds : null,
        expectedCurrentQuantity: currentQty,
        userProfile,
      });

      setNewQtyInput(String(result.newQuantity));
      setQtyReason('');
      setShowCustomBottlePicker(false);
      if (result.quantityDifference > 0 && result.affectedBottles?.length > 0) {
        setLastAddedBottlesResult(result);
      } else {
        setLastAddedBottlesResult(null);
      }

      const sign = result.quantityDifference > 0 ? '+' : '';
      await showSuccessAlert(
        'Stock Updated',
        `${result.referenceName}: ${result.previousQuantity} → ${result.newQuantity} bottles (${sign}${result.quantityDifference}).`
      );
    } catch (error) {
      await showSystemError('Stock Adjustment Failed', error);
    } finally {
      setSavingQty(false);
    }
  }

  // Submit Mode 2: Fix Dates
  async function handleSubmitDates(e) {
    e.preventDefault();
    if (!isManager || savingDates) return;

    if (!selectedRef) {
      await showValidationError('Select a material reference.');
      return;
    }
    if (dateSelectedIds.length === 0) {
      await showValidationError('Click a delivery group or choose at least one bottle to fix.');
      return;
    }
    if (
      !isValidCalendarDate(fixProdDate) ||
      !isValidCalendarDate(fixRecDate) ||
      !isValidCalendarDate(fixExpDate)
    ) {
      await showValidationError('Enter valid production, receiving, and expiration dates.');
      return;
    }
    if (fixProdDate > fixRecDate) {
      await showValidationError('Production date cannot be after receiving date.');
      return;
    }
    if (fixExpDate <= fixProdDate) {
      await showValidationError('Expiration date must be after production date.');
      return;
    }
    const expectedSixM = addCalendarMonths(fixProdDate, 6);
    if (!fixCustomExp && fixExpDate !== expectedSixM) {
      await showValidationError(
        `Expiration date must equal Production Date + 6 months (${formatDisplayDate(expectedSixM)}).`
      );
      return;
    }
    const cleanReason = fixReason.trim();
    if (cleanReason.length < 3) {
      await showValidationError('Select a quick reason chip or enter a short reason.');
      return;
    }

    const confirmed = await confirmAction({
      title: `Update Dates for ${dateSelectedIds.length} Bottle${dateSelectedIds.length === 1 ? '' : 's'}?`,
      text: `${selectedRef.name} — Prod: ${formatDisplayDate(fixProdDate)}, Rec: ${formatDisplayDate(fixRecDate)}, Exp: ${formatDisplayDate(fixExpDate)}.`,
      confirmButtonText: 'Save Dates',
    });
    if (!confirmed) return;

    setSavingDates(true);
    try {
      const res = await executeStockCorrection({
        referenceId: selectedRef.id,
        bottleDocIds: dateSelectedIds,
        correctionSubType: CORRECTION_SUBTYPE.DATE_CORRECTION,
        productionDate: fixProdDate,
        receivingDate: fixRecDate,
        expirationDate: fixExpDate,
        allowCustomExpiration: fixCustomExp,
        reason: cleanReason,
        userProfile,
      });

      setDateSelectedIds([]);
      setFixReason('');
      await showSuccessAlert(
        'Dates Updated',
        `Updated dates for ${res.correctedBottles.length} bottle(s) in ${selectedRef.name}.`
      );
    } catch (error) {
      await showSystemError('Date Correction Failed', error);
    } finally {
      setSavingDates(false);
    }
  }

  // Submit Mode 3: Undo Consumed
  async function handleSubmitUndo(e) {
    e.preventDefault();
    if (!isManager || savingUndo) return;

    if (!selectedRef) {
      await showValidationError('Select a material reference.');
      return;
    }
    if (undoSelectedIds.length === 0) {
      await showValidationError('Select at least one consumed bottle to restore to stock.');
      return;
    }
    const cleanReason = undoReason.trim();
    if (cleanReason.length < 3) {
      await showValidationError('Select a quick reason chip or enter a short reason.');
      return;
    }

    const confirmed = await confirmAction({
      title: `Restore ${undoSelectedIds.length} Bottle${undoSelectedIds.length === 1 ? '' : 's'} to Stock?`,
      text: `These consumed bottle(s) in ${selectedRef.name} will return to IN_STOCK with full audit traceability.`,
      confirmButtonText: 'Restore to Stock',
    });
    if (!confirmed) return;

    setSavingUndo(true);
    try {
      const res = await executeStockCorrection({
        referenceId: selectedRef.id,
        bottleDocIds: undoSelectedIds,
        correctionSubType: CORRECTION_SUBTYPE.CONSUMPTION_REVERSAL,
        reason: cleanReason,
        userProfile,
      });

      setUndoSelectedIds([]);
      setUndoReason('');
      await showSuccessAlert(
        'Bottles Restored',
        `Restored ${res.correctedBottles.length} bottle(s) back to IN_STOCK in ${selectedRef.name}.`
      );
    } catch (error) {
      await showSystemError('Restore Failed', error);
    } finally {
      setSavingUndo(false);
    }
  }

  if (loading) {
    return <TableSkeleton rows={6} cols={4} />;
  }

  return (
    <div className="space-y-5">
      {/* Mode Selector Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {MODES.map((m) => {
          const Icon = m.icon;
          const active = mode === m.id;
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => setMode(m.id)}
              className={`text-left p-4 rounded-xl border transition-all flex items-start gap-3 ${
                active
                  ? 'bg-emerald-50/70 border-emerald-600 ring-1 ring-emerald-600/20'
                  : 'bg-white border-slate-200 hover:border-slate-300'
              }`}
            >
              <span
                className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                  active ? 'bg-emerald-700 text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                <Icon className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <div className={`text-sm font-semibold ${active ? 'text-emerald-950' : 'text-slate-900'}`}>
                  {m.label}
                </div>
                <div className="text-xs text-slate-500 mt-0.5">{m.desc}</div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Active Adjustment Form */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
          {/* Shared Reference Selector */}
          <div>
            <label htmlFor="adj-ref-select" className="block text-xs font-semibold text-slate-700 mb-1.5">
              1. Choose Material Reference
            </label>
            <select
              id="adj-ref-select"
              value={selectedRefId}
              onChange={(e) => handleReferenceChange(e.target.value)}
              className="w-full min-h-[46px] px-3 py-2.5 text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 font-medium focus:outline-none focus:border-emerald-600"
            >
              {references.map((ref) => {
                const cnt = inStockCountByRef.get(ref.id) || 0;
                return (
                  <option key={ref.id} value={ref.id}>
                    {ref.name} — {cnt} in stock{ref.active ? '' : ' (Inactive)'}
                  </option>
                );
              })}
            </select>
          </div>

          {/* ================= MODE 1: QUICK QUANTITY CHANGE ================= */}
          {mode === 'quantity' && (
            <form onSubmit={handleSubmitQuantity} className="space-y-5">
              {/* Current / Target / Delta Summary */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs font-semibold text-slate-700">
                    2. Set New Stock Quantity
                  </span>
                  {qtyDiff !== 0 && (
                    <button
                      type="button"
                      onClick={() => setNewQtyInput(String(currentQty))}
                      className="text-xs font-medium text-slate-500 hover:text-slate-800"
                    >
                      Reset to {currentQty}
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                    <span className="block text-[11px] text-slate-500">Current Stock</span>
                    <span className="block font-mono tabular-nums text-xl font-bold text-slate-900 mt-0.5">
                      {currentQty.toLocaleString()}
                    </span>
                  </div>

                  <div className="bg-white border-2 border-emerald-600/70 rounded-lg p-2.5 focus-within:border-emerald-700">
                    <label htmlFor="quick-new-qty" className="block text-[11px] font-semibold text-emerald-800">
                      New Stock Count
                    </label>
                    <input
                      id="quick-new-qty"
                      type="number"
                      inputMode="numeric"
                      min="0"
                      step="1"
                      required
                      value={newQtyInput}
                      onChange={(e) => setNewQtyInput(e.target.value)}
                      className="w-full font-mono tabular-nums text-xl font-bold text-slate-900 bg-transparent focus:outline-none mt-0.5"
                    />
                  </div>

                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                    <span className="block text-[11px] text-slate-500">Adjustment</span>
                    <span
                      className={`block font-mono tabular-nums text-xl font-bold mt-0.5 ${
                        qtyDiff > 0
                          ? 'text-emerald-700'
                          : qtyDiff < 0
                            ? 'text-red-700'
                            : 'text-slate-400'
                      }`}
                    >
                      {parsedNewQty !== null && !Number.isNaN(parsedNewQty) && parsedNewQty >= 0
                        ? `${qtyDiff > 0 ? '+' : ''}${qtyDiff.toLocaleString()}`
                        : '—'}
                    </span>
                  </div>
                </div>

                {/* Fast +/- Stepper Buttons */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {[-10, -5, -1].map((delta) => (
                    <button
                      key={delta}
                      type="button"
                      onClick={() => applyQuickDelta(delta)}
                      disabled={currentQty === 0 && (parsedNewQty || 0) === 0}
                      className="min-h-[38px] px-3 py-1.5 inline-flex items-center gap-1 text-xs font-mono font-semibold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 disabled:opacity-40 rounded-lg transition-colors"
                    >
                      <Minus className="w-3 h-3" />
                      {Math.abs(delta)}
                    </button>
                  ))}
                  <span className="w-px h-6 bg-slate-200 mx-0.5" />
                  {[1, 5, 10].map((delta) => (
                    <button
                      key={delta}
                      type="button"
                      onClick={() => applyQuickDelta(delta)}
                      className="min-h-[38px] px-3 py-1.5 inline-flex items-center gap-1 text-xs font-mono font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors"
                    >
                      <Plus className="w-3 h-3" />
                      {delta}
                    </button>
                  ))}
                </div>
              </div>

              {/* Dynamic Preview Box */}
              {qtyDiff !== 0 && Math.abs(qtyDiff) <= MAX_ADJUSTMENT_DELTA && (
                <div
                  className={`rounded-xl border p-4 space-y-3 ${
                    qtyDiff > 0
                      ? 'bg-emerald-50/50 border-emerald-200'
                      : 'bg-red-50/40 border-red-200'
                  }`}
                >
                  {qtyDiff > 0 ? (
                    <>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-emerald-950">
                          Adding {qtyDiff} new bottle{qtyDiff === 1 ? '' : 's'}
                        </span>
                        <span className="font-mono font-semibold text-emerald-800">
                          {previewNewBottleIds.length === 1
                            ? previewNewBottleIds[0]
                            : `${previewNewBottleIds[0]} → ${previewNewBottleIds[previewNewBottleIds.length - 1]}`}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                            Production Date
                          </label>
                          <input
                            type="date"
                            required
                            value={qtyProdDate}
                            onChange={(e) => {
                              const next = e.target.value;
                              setQtyProdDate(next);
                              if (!qtyCustomExp && isValidCalendarDate(next)) {
                                setQtyExpDate(addCalendarMonths(next, 6));
                              }
                            }}
                            className="w-full min-h-[40px] px-2.5 py-1.5 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                            Receiving Date
                          </label>
                          <input
                            type="date"
                            required
                            min={qtyProdDate || undefined}
                            value={qtyRecDate}
                            onChange={(e) => setQtyRecDate(e.target.value)}
                            className="w-full min-h-[40px] px-2.5 py-1.5 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900"
                          />
                        </div>
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="text-[11px] font-semibold text-slate-700">
                              Expiration
                            </label>
                            <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={qtyCustomExp}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setQtyCustomExp(checked);
                                  if (!checked && isValidCalendarDate(qtyProdDate)) {
                                    setQtyExpDate(addCalendarMonths(qtyProdDate, 6));
                                  }
                                }}
                                className="rounded border-slate-300 text-emerald-700"
                              />
                              Custom
                            </label>
                          </div>
                          <input
                            type="date"
                            required
                            disabled={!qtyCustomExp}
                            value={qtyExpDate}
                            onChange={(e) => setQtyExpDate(e.target.value)}
                            className="w-full min-h-[40px] px-2.5 py-1.5 font-mono text-xs bg-white disabled:bg-slate-100 border border-slate-300 rounded-lg text-slate-900"
                          />
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-red-950">
                          Removing {Math.abs(qtyDiff)} latest bottle{Math.abs(qtyDiff) === 1 ? '' : 's'} (marked VOIDED)
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowCustomBottlePicker((v) => !v)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-red-800 hover:underline"
                        >
                          {showCustomBottlePicker ? 'Hide picker' : 'Pick specific bottles'}
                          {showCustomBottlePicker ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {selectedDecreaseBottles.slice(0, 14).map((b) => (
                          <span
                            key={b.id}
                            className="px-2 py-0.5 font-mono text-xs font-semibold bg-white border border-red-200 text-red-800 rounded"
                          >
                            {b.bottleId}
                          </span>
                        ))}
                        {selectedDecreaseBottles.length > 14 && (
                          <span className="px-2 py-0.5 font-mono text-xs text-red-700">
                            +{selectedDecreaseBottles.length - 14} more
                          </span>
                        )}
                      </div>

                      {showCustomBottlePicker && (
                        <div className="max-h-44 overflow-y-auto border border-red-200 rounded-lg divide-y divide-slate-100 bg-white">
                          {refInStockBottles.map((b) => {
                            const checked = selectedDecreaseIds.includes(b.id);
                            return (
                              <label
                                key={b.id}
                                className="px-3 py-2 flex items-center justify-between gap-2 text-xs cursor-pointer hover:bg-slate-50"
                              >
                                <span className="flex items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleDecreaseBottle(b.id)}
                                    className="rounded border-slate-300 text-red-700"
                                  />
                                  <span className="font-mono font-bold text-slate-900">
                                    {b.bottleId}
                                  </span>
                                </span>
                                <span className="font-mono text-[11px] text-slate-500">
                                  Rec {formatDisplayDate(b.receivingDate)} · Exp {formatDisplayDate(b.expirationDate)}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* One-Tap Reason Chips + Input */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700">
                  3. Reason (One-Tap or Custom)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {QTY_REASON_CHIPS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => setQtyReason(chip)}
                      className={`px-2.5 py-1.5 text-xs rounded-lg border transition-colors ${
                        qtyReason === chip
                          ? 'bg-slate-900 text-white border-slate-900 font-medium'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {chip}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  required
                  maxLength={500}
                  value={qtyReason}
                  onChange={(e) => setQtyReason(e.target.value)}
                  placeholder="Click a reason above or type a short explanation..."
                  className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => onNavigate('inventory')}
                  className="min-h-[44px] px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  Stock &amp; Bottles
                </button>
                <button
                  type="submit"
                  disabled={
                    savingQty ||
                    qtyDiff === 0 ||
                    parsedNewQty === null ||
                    Number.isNaN(parsedNewQty) ||
                    parsedNewQty < 0 ||
                    Math.abs(qtyDiff) > MAX_ADJUSTMENT_DELTA
                  }
                  className="min-h-[46px] px-5 py-2.5 inline-flex items-center gap-2 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-lg transition-colors"
                >
                  <Scale className="w-4 h-4" />
                  {savingQty ? 'Saving...' : 'Apply Stock Adjustment'}
                </button>
              </div>
            </form>
          )}

          {/* ================= MODE 2: FIX DATES ================= */}
          {mode === 'dates' && (
            <form onSubmit={handleSubmitDates} className="space-y-5">
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700">
                    2. Select Delivery Batch or Bottles ({dateSelectedIds.length} selected)
                  </span>
                  {dateSelectedIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setDateSelectedIds([])}
                      className="text-xs text-slate-500 hover:text-slate-800"
                    >
                      Clear selection
                    </button>
                  )}
                </div>

                {deliveryGroups.length === 0 ? (
                  <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-500">
                    No unconsumed bottles available for this reference.
                  </div>
                ) : (
                  <>
                    {/* Quick 1-Click Delivery Group Buttons */}
                    <div className="space-y-1.5">
                      {deliveryGroups.slice(0, 6).map((g) => {
                        const allInGroupSelected = g.bottles.every((b) =>
                          dateSelectedIds.includes(b.id)
                        );
                        const range = g.startId === g.endId ? g.startId : `${g.startId} → ${g.endId}`;
                        return (
                          <button
                            key={g.key}
                            type="button"
                            onClick={() => selectDeliveryGroup(g)}
                            className={`w-full text-left px-3.5 py-2.5 rounded-lg border flex items-center justify-between gap-3 text-xs transition-colors ${
                              allInGroupSelected
                                ? 'bg-emerald-50 border-emerald-500 text-emerald-950'
                                : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-800'
                            }`}
                          >
                            <div className="min-w-0">
                              <span className="font-mono font-bold">{range}</span>
                              <span className="text-slate-500 ml-2">
                                ({g.bottles.length} bottle{g.bottles.length === 1 ? '' : 's'})
                              </span>
                            </div>
                            <span className="font-mono text-[11px] text-slate-600 shrink-0">
                              Rec {formatDisplayDate(g.receivingDate)} · Exp {formatDisplayDate(g.expirationDate)}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Individual Bottle Fine-Tune List */}
                    <details className="text-xs">
                      <summary className="cursor-pointer text-slate-600 hover:text-slate-900 font-medium py-1">
                        Or pick individual bottles ({unconsumedBottles.length})
                      </summary>
                      <div className="mt-2 max-h-40 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                        {unconsumedBottles.map((b) => {
                          const checked = dateSelectedIds.includes(b.id);
                          return (
                            <label
                              key={b.id}
                              className="px-3 py-2 flex items-center justify-between gap-2 cursor-pointer hover:bg-slate-50"
                            >
                              <span className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleDateBottle(b.id)}
                                  className="rounded border-slate-300 text-emerald-700"
                                />
                                <span className="font-mono font-bold text-slate-900">{b.bottleId}</span>
                              </span>
                              <span className="font-mono text-[11px] text-slate-500">
                                Exp {formatDisplayDate(b.expirationDate)}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </details>
                  </>
                )}
              </div>

              {/* Corrected Dates */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Production Date
                  </label>
                  <input
                    type="date"
                    required
                    value={fixProdDate}
                    onChange={(e) => {
                      const next = e.target.value;
                      setFixProdDate(next);
                      if (!fixCustomExp && isValidCalendarDate(next)) {
                        setFixExpDate(addCalendarMonths(next, 6));
                      }
                    }}
                    className="w-full min-h-[42px] px-3 py-2 font-mono text-xs bg-white border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Receiving Date
                  </label>
                  <input
                    type="date"
                    required
                    min={fixProdDate || undefined}
                    value={fixRecDate}
                    onChange={(e) => setFixRecDate(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 font-mono text-xs bg-white border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-semibold text-slate-700">Expiration</label>
                    <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={fixCustomExp}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setFixCustomExp(checked);
                          if (!checked && isValidCalendarDate(fixProdDate)) {
                            setFixExpDate(addCalendarMonths(fixProdDate, 6));
                          }
                        }}
                        className="rounded border-slate-300 text-emerald-700"
                      />
                      Custom
                    </label>
                  </div>
                  <input
                    type="date"
                    required
                    disabled={!fixCustomExp}
                    value={fixExpDate}
                    onChange={(e) => setFixExpDate(e.target.value)}
                    className="w-full min-h-[42px] px-3 py-2 font-mono text-xs bg-white disabled:bg-slate-100 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              {/* Reason Chips */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700">
                  3. Reason (One-Tap or Custom)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {DATE_REASON_CHIPS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => setFixReason(chip)}
                      className={`px-2.5 py-1.5 text-xs rounded-lg border transition-colors ${
                        fixReason === chip
                          ? 'bg-slate-900 text-white border-slate-900 font-medium'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {chip}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  required
                  maxLength={500}
                  value={fixReason}
                  onChange={(e) => setFixReason(e.target.value)}
                  placeholder="Click a reason above or type a short explanation..."
                  className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-3 border-t border-slate-100">
                <button
                  type="submit"
                  disabled={savingDates || dateSelectedIds.length === 0}
                  className="min-h-[46px] px-5 py-2.5 inline-flex items-center gap-2 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-lg transition-colors"
                >
                  <Calendar className="w-4 h-4" />
                  {savingDates ? 'Updating...' : `Save Dates (${dateSelectedIds.length})`}
                </button>
              </div>
            </form>
          )}

          {/* ================= MODE 3: UNDO CONSUMED ================= */}
          {mode === 'undo' && (
            <form onSubmit={handleSubmitUndo} className="space-y-5">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700">
                    2. Select Consumed Bottles to Restore ({undoSelectedIds.length} selected)
                  </span>
                  {consumedBottles.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setUndoSelectedIds([consumedBottles[0].id])}
                      className="text-xs font-medium text-emerald-700 hover:underline"
                    >
                      Select most recent ({consumedBottles[0].bottleId})
                    </button>
                  )}
                </div>

                {consumedBottles.length === 0 ? (
                  <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-500">
                    No consumed bottles found for this reference.
                  </div>
                ) : (
                  <div className="max-h-56 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                    {consumedBottles.slice(0, 40).map((b) => {
                      const checked = undoSelectedIds.includes(b.id);
                      return (
                        <label
                          key={b.id}
                          className={`px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs cursor-pointer transition-colors ${
                            checked ? 'bg-emerald-50/50' : 'hover:bg-slate-50'
                          }`}
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleUndoBottle(b.id)}
                              className="rounded border-slate-300 text-emerald-700"
                            />
                            <span className="font-mono font-bold text-slate-900">{b.bottleId}</span>
                            <span className="text-slate-500 truncate">
                              {b.consumedByOperatorName || 'Operator'}
                            </span>
                          </span>
                          <span className="font-mono text-[11px] text-slate-500 shrink-0">
                            Out {formatDisplayDate(b.outgoingDate)} · Exp {formatDisplayDate(b.expirationDate)}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700">
                  3. Reason (One-Tap or Custom)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {UNDO_REASON_CHIPS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => setUndoReason(chip)}
                      className={`px-2.5 py-1.5 text-xs rounded-lg border transition-colors ${
                        undoReason === chip
                          ? 'bg-slate-900 text-white border-slate-900 font-medium'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {chip}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  required
                  maxLength={500}
                  value={undoReason}
                  onChange={(e) => setUndoReason(e.target.value)}
                  placeholder="Click a reason above or type a short explanation..."
                  className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-3 border-t border-slate-100">
                <button
                  type="submit"
                  disabled={savingUndo || undoSelectedIds.length === 0}
                  className="min-h-[46px] px-5 py-2.5 inline-flex items-center gap-2 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-lg transition-colors"
                >
                  <RotateCcw className="w-4 h-4" />
                  {savingUndo ? 'Restoring...' : `Restore to Stock (${undoSelectedIds.length})`}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Right Sidebar: Newly Added PDF Labels + Recent Adjustment Log */}
        <aside className="lg:col-span-5 space-y-4">
          {lastAddedBottlesResult && lastAddedPdfBatches.length > 0 && (
            <div className="bg-white border border-emerald-200 rounded-xl p-5 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    PDF Labels for Added Bottles
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {lastAddedBottlesResult.referenceName} · +{lastAddedBottlesResult.quantityDifference} bottle(s)
                  </p>
                </div>
                <span className="text-[11px] font-mono text-emerald-700">A4 · 8/PDF</span>
              </div>

              <div className="space-y-1.5">
                {lastAddedPdfBatches.map((batch) => {
                  const range =
                    batch.startBottleId === batch.endBottleId
                      ? batch.startBottleId
                      : `${batch.startBottleId} → ${batch.endBottleId}`;
                  return (
                    <div
                      key={batch.partNumber}
                      className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="w-4 h-4 text-emerald-700 shrink-0" />
                        <span className="text-xs font-mono font-semibold text-slate-800 truncate">
                          {range} ({batch.count})
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(downloadingKey)}
                        onClick={() => handleDownloadSingleAddedPdf(batch)}
                        className="px-2.5 py-1 inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 bg-white hover:bg-emerald-50 border border-slate-200 rounded-md shrink-0"
                      >
                        <Download className="w-3.5 h-3.5" />
                        .pdf
                      </button>
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={Boolean(downloadingKey)}
                onClick={handleDownloadAllAddedPdfs}
                className="w-full min-h-[40px] inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg"
              >
                <Download className="w-3.5 h-3.5" />
                {lastAddedPdfBatches.length > 1
                  ? `Download All (${lastAddedPdfBatches.length} PDFs)`
                  : 'Download PDF Labels (.pdf)'}
              </button>
            </div>
          )}

          {/* Recent Adjustments */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-slate-400" />
                <h3 className="text-sm font-semibold text-slate-900">Recent Stock Adjustments</h3>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('movements')}
                className="text-xs font-medium text-emerald-700 hover:underline"
              >
                Full History →
              </button>
            </div>

            {recentAdjustments.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                No quantity adjustments recorded yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {recentAdjustments.map((adj) => {
                  const isUp = Number(adj.quantityDifference) > 0;
                  return (
                    <div key={adj.id} className="py-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 truncate">
                          {adj.referenceName}
                        </span>
                        <span
                          className={`font-mono text-xs font-bold tabular-nums shrink-0 ${
                            isUp ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {adj.previousQuantity} → {adj.newQuantity} ({isUp ? '+' : ''}
                          {adj.quantityDifference})
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 line-clamp-2">{adj.reason}</p>
                      <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <span>{adj.managerName || 'Manager'}</span>
                        <span className="font-mono">{formatTimestamp(adj.createdAt)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
