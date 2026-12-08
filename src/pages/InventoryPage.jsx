import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  History,
  MoreVertical,
  Pencil,
  Scale,
  Search,
  ShieldBan,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useWarehouse } from '../context/WarehouseContext.jsx';
import {
  editBottle,
  executeStockCorrection,
  executeStockQuantityAdjustment,
  setBottleBlockedStatus,
  voidBottle,
} from '../services/warehouseService.js';
import { TableSkeleton } from '../components/LoadingSkeleton.jsx';
import { BottleStatusLabel } from '../components/StatusIndicator.jsx';
import { LabelExportModal } from '../components/LabelExportModal.jsx';
import { downloadBottleLabelsExcel } from '../utils/excelLabels.js';
import {
  BOTTLE_STATUS,
  compareFefoBottles,
  computeBottleEffectiveStatus,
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
  confirmAction,
  confirmStockQuantityAdjustment,
  promptVoidBottleConfirmation,
  showSuccessAlert,
  showSystemError,
  showValidationError,
} from '../utils/alerts.js';

const CORRECTION_OPTIONS = [
  {
    id: CORRECTION_SUBTYPE.DATE_CORRECTION,
    label: 'Correct Dates (Production / Receiving / Expiration)',
  },
  {
    id: CORRECTION_SUBTYPE.VOID_ADJUSTMENT,
    label: 'Void Unconsumed Bottles (Damaged / Entry Error)',
  },
  {
    id: CORRECTION_SUBTYPE.CONSUMPTION_REVERSAL,
    label: 'Reverse Erroneous Consumption (Restore to IN_STOCK)',
  },
  {
    id: CORRECTION_SUBTYPE.BLOCK_ADJUSTMENT,
    label: 'Block / Quarantine Bottles (Exclude from FEFO)',
  },
  {
    id: CORRECTION_SUBTYPE.UNBLOCK_ADJUSTMENT,
    label: 'Unblock Bottles (Release to IN_STOCK)',
  },
];

const STATUS_SORT_ORDER = {
  [BOTTLE_STATUS.IN_STOCK]: 0,
  [BOTTLE_STATUS.EXPIRED]: 1,
  [BOTTLE_STATUS.BLOCKED]: 2,
  [BOTTLE_STATUS.CONSUMED]: 3,
  [BOTTLE_STATUS.VOIDED]: 4,
};

export function InventoryPage({ onNavigate, onConsumeReference }) {
  const { isManager, userProfile } = useAuth();
  const { references, countersByRefId, bottles, warningThresholdDays, todayStr, loading } =
    useWarehouse();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('IN_STOCK');
  const [expandedRefs, setExpandedRefs] = useState({});
  const [selectedBottleId, setSelectedBottleId] = useState(null);
  const [openMenuBottleId, setOpenMenuBottleId] = useState(null);
  const [updatingBlock, setUpdatingBlock] = useState(false);

  // Edit Bottle Modal State
  const [editingBottle, setEditingBottle] = useState(null);
  const [editRefId, setEditRefId] = useState('');
  const [editProdDate, setEditProdDate] = useState('');
  const [editRecDate, setEditRecDate] = useState('');
  const [editExpDate, setEditExpDate] = useState('');
  const [editCustomExp, setEditCustomExp] = useState(false);
  const [editConfirmRefTransfer, setEditConfirmRefTransfer] = useState(false);
  const [editReason, setEditReason] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Controlled Stock Correction Modal State
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [corrRefId, setCorrRefId] = useState('');
  const [corrType, setCorrType] = useState(CORRECTION_SUBTYPE.DATE_CORRECTION);
  const [corrSelectedIds, setCorrSelectedIds] = useState([]);
  const [corrProdDate, setCorrProdDate] = useState('');
  const [corrRecDate, setCorrRecDate] = useState('');
  const [corrExpDate, setCorrExpDate] = useState('');
  const [corrCustomExp, setCorrCustomExp] = useState(false);
  const [corrReason, setCorrReason] = useState('');
  const [savingCorrection, setSavingCorrection] = useState(false);

  // Manager Stock Quantity Adjustment Modal State
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjRefId, setAdjRefId] = useState('');
  const [adjNewQty, setAdjNewQty] = useState('');
  const [adjProdDate, setAdjProdDate] = useState('');
  const [adjRecDate, setAdjRecDate] = useState('');
  const [adjExpDate, setAdjExpDate] = useState('');
  const [adjCustomExp, setAdjCustomExp] = useState(false);
  const [adjSelectedDecreaseIds, setAdjSelectedDecreaseIds] = useState([]);
  const [adjReason, setAdjReason] = useState('');
  const [savingAdjust, setSavingAdjust] = useState(false);

  // Excel Label Export Modal State
  const [labelExportModal, setLabelExportModal] = useState(null);

  async function handleDownloadSingleBottleLabel(bottle) {
    try {
      await downloadBottleLabelsExcel([bottle]);
    } catch (error) {
      await showSystemError('Excel Label Export Failed', error);
    }
  }

  function openReferenceLabelExport(group) {
    const candidates =
      group.visibleBottles.length > 0
        ? group.visibleBottles
        : group.allRefBottles.filter((b) => b.effectiveStatus === BOTTLE_STATUS.IN_STOCK);
    if (candidates.length === 0) return;
    setLabelExportModal({
      title: `${group.ref.name} — Bottle Labels`,
      bottles: candidates,
    });
  }

  // Close 3-dot dropdown when clicking outside
  useEffect(() => {
    if (!openMenuBottleId) return undefined;
    const handleGlobalClick = () => setOpenMenuBottleId(null);
    window.addEventListener('click', handleGlobalClick);
    return () => window.removeEventListener('click', handleGlobalClick);
  }, [openMenuBottleId]);

  const toggleExpand = (refId) => {
    setExpandedRefs((prev) => ({ ...prev, [refId]: !prev[refId] }));
  };

  const selectedBottle = useMemo(
    () => bottles.find((b) => b.id === selectedBottleId) || null,
    [bottles, selectedBottleId]
  );

  const activeReferences = useMemo(
    () => references.filter((r) => r.active),
    [references]
  );

  const groupedReferences = useMemo(() => {
    const queryLower = search.trim().toLowerCase();

    return references
      .map((ref) => {
        const allRefBottles = bottles.filter((b) => b.referenceId === ref.id);
        const inStockBottles = allRefBottles
          .filter((b) => b.effectiveStatus === BOTTLE_STATUS.IN_STOCK)
          .sort(compareFefoBottles);
        const expiredCount = allRefBottles.filter(
          (b) => b.effectiveStatus === BOTTLE_STATUS.EXPIRED
        ).length;
        const blockedCount = allRefBottles.filter(
          (b) => b.effectiveStatus === BOTTLE_STATUS.BLOCKED
        ).length;
        const consumedCount = allRefBottles.filter(
          (b) => b.effectiveStatus === BOTTLE_STATUS.CONSUMED
        ).length;
        const voidedCount = allRefBottles.filter(
          (b) => b.effectiveStatus === BOTTLE_STATUS.VOIDED
        ).length;

        let visibleBottles = allRefBottles;
        if (statusFilter !== 'ALL') {
          visibleBottles = allRefBottles.filter((b) => b.effectiveStatus === statusFilter);
        }

        visibleBottles = [...visibleBottles].sort((a, b) => {
          const rankA = STATUS_SORT_ORDER[a.effectiveStatus] ?? 99;
          const rankB = STATUS_SORT_ORDER[b.effectiveStatus] ?? 99;
          if (rankA !== rankB) return rankA - rankB;
          if (a.effectiveStatus === BOTTLE_STATUS.IN_STOCK) {
            return compareFefoBottles(a, b);
          }
          return (a.sequenceNumber || 0) - (b.sequenceNumber || 0);
        });

        if (queryLower) {
          const refMatches = ref.name.toLowerCase().includes(queryLower);
          if (!refMatches) {
            visibleBottles = visibleBottles.filter((b) =>
              b.bottleId.toLowerCase().includes(queryLower)
            );
          }
        }

        const earliestFefo = inStockBottles[0] || null;

        return {
          ref,
          allRefBottles,
          visibleBottles,
          inStockCount: inStockBottles.length,
          expiredCount,
          blockedCount,
          consumedCount,
          voidedCount,
          earliestFefo,
        };
      })
      .filter((group) => {
        if (!queryLower) return true;
        return (
          group.ref.name.toLowerCase().includes(queryLower) ||
          group.visibleBottles.length > 0
        );
      });
  }, [references, bottles, search, statusFilter]);

  // Open Edit Modal for a specific unconsumed bottle
  function openEditBottleModal(bottle) {
    if (!isManager) return;
    if (bottle.effectiveStatus === BOTTLE_STATUS.VOIDED) {
      showValidationError(`Bottle ${bottle.bottleId} is VOIDED and cannot be edited.`);
      return;
    }
    if (bottle.effectiveStatus === BOTTLE_STATUS.CONSUMED) {
      openStockCorrectionModal({
        referenceId: bottle.referenceId,
        subType: CORRECTION_SUBTYPE.CONSUMPTION_REVERSAL,
        preselectBottleId: bottle.id,
      });
      return;
    }

    const expectedSixM = addCalendarMonths(bottle.productionDate, 6);
    setEditingBottle(bottle);
    setEditRefId(bottle.referenceId);
    setEditProdDate(bottle.productionDate);
    setEditRecDate(bottle.receivingDate);
    setEditExpDate(bottle.expirationDate);
    setEditCustomExp(Boolean(expectedSixM && bottle.expirationDate !== expectedSixM));
    setEditConfirmRefTransfer(false);
    setEditReason('');
  }

  function handleEditProdDateChange(nextProd) {
    setEditProdDate(nextProd);
    if (!editCustomExp && isValidCalendarDate(nextProd)) {
      setEditExpDate(addCalendarMonths(nextProd, 6));
    }
  }

  const editPreviewStatus = useMemo(() => {
    if (!editingBottle || !isValidCalendarDate(editExpDate)) return null;
    return computeBottleEffectiveStatus(
      {
        ...editingBottle,
        expirationDate: editExpDate,
        status:
          editingBottle.status === BOTTLE_STATUS.BLOCKED
            ? BOTTLE_STATUS.BLOCKED
            : BOTTLE_STATUS.IN_STOCK,
      },
      todayStr,
      warningThresholdDays
    );
  }, [editingBottle, editExpDate, todayStr, warningThresholdDays]);

  async function handleSaveEditBottle(e) {
    e.preventDefault();
    if (!editingBottle || !isManager || savingEdit) return;

    const cleanReason = editReason.trim();
    if (cleanReason.length < 3) {
      await showValidationError('Enter a modification reason (at least 3 characters).');
      return;
    }
    if (
      !isValidCalendarDate(editProdDate) ||
      !isValidCalendarDate(editRecDate) ||
      !isValidCalendarDate(editExpDate)
    ) {
      await showValidationError('Enter valid production, receiving, and expiration dates.');
      return;
    }
    if (editProdDate > editRecDate) {
      await showValidationError('Production date cannot be after receiving date.');
      return;
    }
    if (editExpDate <= editProdDate) {
      await showValidationError('Expiration date must be strictly after production date.');
      return;
    }

    const expectedSixM = addCalendarMonths(editProdDate, 6);
    if (!editCustomExp && editExpDate !== expectedSixM) {
      await showValidationError(
        `Expiration date must equal Production Date + 6 months (${formatDisplayDate(expectedSixM)}).`
      );
      return;
    }

    const isRefChanged = editRefId !== editingBottle.referenceId;
    if (isRefChanged && !editConfirmRefTransfer) {
      await showValidationError(
        'Confirm the cross-reference transfer checkbox before changing this bottle’s reference.'
      );
      return;
    }

    setSavingEdit(true);
    try {
      await editBottle({
        bottleDocId: editingBottle.id,
        referenceId: editRefId,
        productionDate: editProdDate,
        receivingDate: editRecDate,
        expirationDate: editExpDate,
        reason: cleanReason,
        userProfile,
        allowCustomExpiration: editCustomExp,
        explicitReferenceChangeConfirmed: editConfirmRefTransfer,
      });
      const updatedBottleId = editingBottle.bottleId;
      setEditingBottle(null);
      await showSuccessAlert(
        'Bottle Updated',
        `Saved changes to bottle ${updatedBottleId} and recorded an immutable audit entry.`
      );
    } catch (error) {
      await showSystemError('Unable to Edit Bottle', error);
    } finally {
      setSavingEdit(false);
    }
  }

  // Void / Soft-Delete an unconsumed bottle
  async function handleVoidBottle(bottle) {
    if (!isManager) return;
    if (bottle.effectiveStatus === BOTTLE_STATUS.VOIDED) {
      await showValidationError(`Bottle ${bottle.bottleId} is already voided.`);
      return;
    }
    if (bottle.effectiveStatus === BOTTLE_STATUS.CONSUMED) {
      const openReversal = await confirmAction({
        title: `Bottle ${bottle.bottleId} is Consumed`,
        text: 'Consumed bottles cannot be voided directly. Open Controlled Stock Correction to reverse the consumption with a preserved audit trail?',
        confirmButtonText: 'Open Stock Correction',
      });
      if (openReversal) {
        openStockCorrectionModal({
          referenceId: bottle.referenceId,
          subType: CORRECTION_SUBTYPE.CONSUMPTION_REVERSAL,
          preselectBottleId: bottle.id,
        });
      }
      return;
    }

    const reason = await promptVoidBottleConfirmation({
      bottleId: bottle.bottleId,
      referenceName: bottle.liveReferenceName,
    });
    if (!reason) return;

    try {
      await voidBottle({
        bottleDocId: bottle.id,
        reason,
        userProfile,
      });
      if (selectedBottleId === bottle.id) {
        setSelectedBottleId(null);
      }
      await showSuccessAlert(
        'Bottle Voided',
        `Bottle ${bottle.bottleId} (${bottle.liveReferenceName}) is now VOIDED and excluded from available stock.`
      );
    } catch (error) {
      await showSystemError('Unable to Void Bottle', error);
    }
  }

  // Open Controlled Stock Correction Modal
  function openStockCorrectionModal({
    referenceId = '',
    subType = CORRECTION_SUBTYPE.DATE_CORRECTION,
    preselectBottleId = null,
  } = {}) {
    if (!isManager) return;
    const defaultRefId = referenceId || references[0]?.id || '';
    const today = getTodayDateStr();
    const preselectedBottle = preselectBottleId
      ? bottles.find((b) => b.id === preselectBottleId)
      : null;

    const prod = preselectedBottle?.productionDate || today;
    const rec = preselectedBottle?.receivingDate || today;
    const exp = preselectedBottle?.expirationDate || addCalendarMonths(prod, 6);

    setCorrRefId(defaultRefId);
    setCorrType(subType);
    setCorrSelectedIds(preselectBottleId ? [preselectBottleId] : []);
    setCorrProdDate(prod);
    setCorrRecDate(rec);
    setCorrExpDate(exp);
    setCorrCustomExp(exp !== addCalendarMonths(prod, 6));
    setCorrReason('');
    setCorrectionOpen(true);
  }

  // Bottles eligible for the currently selected Reference + Correction Type
  const eligibleCorrectionBottles = useMemo(() => {
    if (!corrRefId) return [];
    return bottles
      .filter((b) => {
        if (b.referenceId !== corrRefId) return false;
        if (b.effectiveStatus === BOTTLE_STATUS.VOIDED) return false;
        if (corrType === CORRECTION_SUBTYPE.CONSUMPTION_REVERSAL) {
          return b.effectiveStatus === BOTTLE_STATUS.CONSUMED;
        }
        if (corrType === CORRECTION_SUBTYPE.UNBLOCK_ADJUSTMENT) {
          return b.effectiveStatus === BOTTLE_STATUS.BLOCKED;
        }
        if (corrType === CORRECTION_SUBTYPE.BLOCK_ADJUSTMENT) {
          return (
            b.effectiveStatus === BOTTLE_STATUS.IN_STOCK ||
            b.effectiveStatus === BOTTLE_STATUS.EXPIRED
          );
        }
        // DATE_CORRECTION and VOID_ADJUSTMENT apply to unconsumed bottles
        return b.effectiveStatus !== BOTTLE_STATUS.CONSUMED;
      })
      .sort((a, b) => (a.sequenceNumber || 0) - (b.sequenceNumber || 0));
  }, [bottles, corrRefId, corrType]);

  function toggleCorrectionBottle(docId) {
    setCorrSelectedIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId]
    );
  }

  async function handleExecuteStockCorrection(e) {
    e.preventDefault();
    if (!isManager || savingCorrection) return;

    const cleanReason = corrReason.trim();
    if (!corrRefId) {
      await showValidationError('Select a reference.');
      return;
    }
    if (corrSelectedIds.length === 0) {
      await showValidationError('Select at least one affected bottle.');
      return;
    }
    if (cleanReason.length < 3) {
      await showValidationError('Enter a correction reason (at least 3 characters).');
      return;
    }

    let newDates = null;
    if (corrType === CORRECTION_SUBTYPE.DATE_CORRECTION) {
      if (
        !isValidCalendarDate(corrProdDate) ||
        !isValidCalendarDate(corrRecDate) ||
        !isValidCalendarDate(corrExpDate)
      ) {
        await showValidationError('Enter valid production, receiving, and expiration dates.');
        return;
      }
      if (corrProdDate > corrRecDate) {
        await showValidationError('Production date cannot be after receiving date.');
        return;
      }
      if (corrExpDate <= corrProdDate) {
        await showValidationError('Expiration date must be strictly after production date.');
        return;
      }
      const expectedSixM = addCalendarMonths(corrProdDate, 6);
      if (!corrCustomExp && corrExpDate !== expectedSixM) {
        await showValidationError(
          `Expiration date must equal Production Date + 6 months (${formatDisplayDate(expectedSixM)}).`
        );
        return;
      }
      newDates = {
        productionDate: corrProdDate,
        receivingDate: corrRecDate,
        expirationDate: corrExpDate,
      };
    }

    const refObj = references.find((r) => r.id === corrRefId);
    const confirmed = await confirmAction({
      title: 'Confirm Stock Correction',
      text: `Apply ${corrType.replace(/_/g, ' ')} to ${corrSelectedIds.length} bottle(s) in ${refObj?.name || ''}? An immutable audit record will be created.`,
      confirmButtonText: 'Apply Correction',
      danger: corrType === CORRECTION_SUBTYPE.VOID_ADJUSTMENT,
    });
    if (!confirmed) return;

    setSavingCorrection(true);
    try {
      await executeStockCorrection({
        referenceId: corrRefId,
        bottleDocIds: corrSelectedIds,
        correctionSubType: corrType,
        newDates,
        reason: cleanReason,
        userProfile,
        allowCustomExpiration: corrCustomExp,
      });
      setCorrectionOpen(false);
      await showSuccessAlert(
        'Stock Correction Recorded',
        `Updated ${corrSelectedIds.length} bottle(s) and logged immutable adjustment audit records.`
      );
    } catch (error) {
      await showSystemError('Stock Correction Failed', error);
    } finally {
      setSavingCorrection(false);
    }
  }

  async function handleToggleBlock(bottle) {
    if (
      !isManager ||
      bottle.effectiveStatus === BOTTLE_STATUS.CONSUMED ||
      bottle.effectiveStatus === BOTTLE_STATUS.VOIDED
    ) {
      return;
    }
    const willBlock = bottle.effectiveStatus !== BOTTLE_STATUS.BLOCKED;
    const confirmed = await confirmAction({
      title: willBlock ? `Block bottle ${bottle.bottleId}?` : `Unblock bottle ${bottle.bottleId}?`,
      text: willBlock
        ? 'Blocked bottles are excluded from Strict FEFO consumption.'
        : 'This bottle will return to IN_STOCK and become eligible for FEFO consumption.',
      confirmButtonText: willBlock ? 'Block Bottle' : 'Unblock Bottle',
      danger: willBlock,
    });
    if (!confirmed) return;

    setUpdatingBlock(true);
    try {
      await setBottleBlockedStatus(
        bottle.id,
        willBlock,
        userProfile,
        willBlock
          ? `Bottle ${bottle.bottleId} blocked by Manager`
          : `Bottle ${bottle.bottleId} unblocked by Manager`
      );
      await showSuccessAlert(
        willBlock ? 'Bottle Blocked' : 'Bottle Unblocked',
        `${bottle.bottleId} is now ${willBlock ? 'BLOCKED' : 'IN_STOCK'}.`
      );
    } catch (error) {
      await showSystemError('Status Update Failed', error);
    } finally {
      setUpdatingBlock(false);
    }
  }

  // Open Manager Stock Quantity Adjustment Modal
  function openAdjustStockModal(referenceId = '') {
    if (!isManager) return;
    const defaultRefId = referenceId || activeReferences[0]?.id || references[0]?.id || '';
    const today = getTodayDateStr();
    const currentAvailable = bottles.filter(
      (b) => b.referenceId === defaultRefId && b.effectiveStatus === BOTTLE_STATUS.IN_STOCK
    ).length;

    setAdjRefId(defaultRefId);
    setAdjNewQty(String(currentAvailable));
    setAdjProdDate(today);
    setAdjRecDate(today);
    setAdjExpDate(addCalendarMonths(today, 6));
    setAdjCustomExp(false);
    setAdjSelectedDecreaseIds([]);
    setAdjReason('');
    setAdjustOpen(true);
  }

  const adjEligibleInStockBottles = useMemo(() => {
    if (!adjRefId) return [];
    return bottles
      .filter((b) => b.referenceId === adjRefId && b.effectiveStatus === BOTTLE_STATUS.IN_STOCK)
      .sort(compareFefoBottles);
  }, [bottles, adjRefId]);

  const adjCurrentQty = adjEligibleInStockBottles.length;

  const adjParsedNewQty = useMemo(() => {
    if (adjNewQty === '' || adjNewQty === null || adjNewQty === undefined) return null;
    const trimmed = String(adjNewQty).trim();
    if (!/^-?\d+$/.test(trimmed)) return NaN;
    return Number(trimmed);
  }, [adjNewQty]);

  const adjDifference = useMemo(() => {
    if (adjParsedNewQty === null || Number.isNaN(adjParsedNewQty) || adjParsedNewQty < 0) {
      return 0;
    }
    return adjParsedNewQty - adjCurrentQty;
  }, [adjParsedNewQty, adjCurrentQty]);

  // Automatically identify exact IN_STOCK bottles when stock decreases
  useEffect(() => {
    if (!adjustOpen || adjDifference >= 0) {
      setAdjSelectedDecreaseIds([]);
      return;
    }
    const removeCount = Math.abs(adjDifference);
    if (removeCount > adjEligibleInStockBottles.length) {
      setAdjSelectedDecreaseIds([]);
      return;
    }
    const { selected } = selectBottlesForStockDecrease(
      adjEligibleInStockBottles,
      adjRefId,
      removeCount,
      todayStr
    );
    setAdjSelectedDecreaseIds(selected.map((b) => b.id));
  }, [adjustOpen, adjRefId, adjDifference, adjEligibleInStockBottles, todayStr]);

  const adjPreviewGeneratedIds = useMemo(() => {
    if (!adjustOpen || adjDifference <= 0 || adjDifference > MAX_ADJUSTMENT_DELTA) return [];
    const lastSeq = countersByRefId.get(adjRefId)?.lastSequence || 0;
    return generateSequenceBottleIds(lastSeq + 1, adjDifference).map((item) => item.bottleId);
  }, [adjustOpen, adjRefId, adjDifference, countersByRefId]);

  const adjSelectedDecreaseBottles = useMemo(() => {
    const idSet = new Set(adjSelectedDecreaseIds);
    return adjEligibleInStockBottles.filter((b) => idSet.has(b.id));
  }, [adjEligibleInStockBottles, adjSelectedDecreaseIds]);

  function toggleAdjDecreaseBottle(docId) {
    const requiredCount = Math.abs(adjDifference);
    setAdjSelectedDecreaseIds((prev) => {
      if (prev.includes(docId)) {
        return prev.filter((id) => id !== docId);
      }
      if (prev.length >= requiredCount) {
        return [...prev.slice(1), docId];
      }
      return [...prev, docId];
    });
  }

  function handleAdjRefChange(nextRefId) {
    setAdjRefId(nextRefId);
    const nextCurrent = bottles.filter(
      (b) => b.referenceId === nextRefId && b.effectiveStatus === BOTTLE_STATUS.IN_STOCK
    ).length;
    setAdjNewQty(String(nextCurrent));
    setAdjSelectedDecreaseIds([]);
  }

  async function handleExecuteAdjustStock(e) {
    e.preventDefault();
    if (!isManager || savingAdjust) return;

    if (!adjRefId) {
      await showValidationError('Select a material reference.');
      return;
    }
    if (
      adjParsedNewQty === null ||
      Number.isNaN(adjParsedNewQty) ||
      !Number.isInteger(adjParsedNewQty) ||
      adjParsedNewQty < 0
    ) {
      await showValidationError('New correct quantity must be a whole number greater than or equal to 0.');
      return;
    }
    if (adjDifference === 0) {
      await showValidationError(
        `Current available quantity is already ${adjCurrentQty}. Enter a different quantity to adjust stock.`
      );
      return;
    }
    if (Math.abs(adjDifference) > MAX_ADJUSTMENT_DELTA) {
      await showValidationError(
        `Single stock adjustment is limited to ${MAX_ADJUSTMENT_DELTA} bottles at a time.`
      );
      return;
    }

    const cleanReason = adjReason.trim();
    if (cleanReason.length < 3) {
      await showValidationError('Enter a mandatory correction reason (at least 3 characters).');
      return;
    }

    const refObj = references.find((r) => r.id === adjRefId);
    if (!refObj) {
      await showValidationError('Selected reference does not exist.');
      return;
    }

    const todayStr = getTodayDateStr();
    let affectedIdsForConfirm = [];

    if (adjDifference > 0) {
      if (!refObj.active) {
        await showValidationError('Cannot add bottles to an inactive reference.');
        return;
      }
      if (
        !isValidCalendarDate(adjProdDate) ||
        !isValidCalendarDate(adjRecDate) ||
        !isValidCalendarDate(adjExpDate)
      ) {
        await showValidationError('Enter valid production, receiving, and expiration dates.');
        return;
      }
      if (adjProdDate > adjRecDate) {
        await showValidationError('Production date cannot be after receiving date.');
        return;
      }
      if (adjExpDate <= adjProdDate) {
        await showValidationError('Expiration date must be strictly after production date.');
        return;
      }
      const expectedSixM = addCalendarMonths(adjProdDate, 6);
      if (!adjCustomExp && adjExpDate !== expectedSixM) {
        await showValidationError(
          `Expiration date must equal Production Date + 6 months (${formatDisplayDate(expectedSixM)}).`
        );
        return;
      }
      const expDays = diffCalendarDays(adjExpDate, todayStr);
      if (expDays === null || expDays < 0) {
        await showValidationError('Expiration date cannot be in the past for newly added IN_STOCK bottles.');
        return;
      }
      affectedIdsForConfirm = adjPreviewGeneratedIds;
    } else {
      const removeCount = Math.abs(adjDifference);
      if (adjSelectedDecreaseIds.length !== removeCount) {
        await showValidationError(
          `Select exactly ${removeCount} available IN_STOCK bottle(s) to remove (currently ${adjSelectedDecreaseIds.length} selected).`
        );
        return;
      }
      affectedIdsForConfirm = adjSelectedDecreaseBottles.map((b) => b.bottleId);
    }

    const confirmed = await confirmStockQuantityAdjustment({
      referenceName: refObj.name,
      previousQuantity: adjCurrentQty,
      newQuantity: adjParsedNewQty,
      difference: adjDifference,
      affectedBottleIds: affectedIdsForConfirm,
      reason: cleanReason,
      productionDate: adjDifference > 0 ? adjProdDate : '',
      receivingDate: adjDifference > 0 ? adjRecDate : '',
      expirationDate: adjDifference > 0 ? adjExpDate : '',
    });
    if (!confirmed) return;

    setSavingAdjust(true);
    try {
      const result = await executeStockQuantityAdjustment({
        referenceId: adjRefId,
        newQuantity: adjParsedNewQty,
        reason: cleanReason,
        productionDate: adjDifference > 0 ? adjProdDate : null,
        receivingDate: adjDifference > 0 ? adjRecDate : null,
        expirationDate: adjDifference > 0 ? adjExpDate : null,
        allowCustomExpiration: adjCustomExp,
        selectedBottleDocIds: adjDifference < 0 ? adjSelectedDecreaseIds : null,
        expectedCurrentQuantity: adjCurrentQty,
        userProfile,
      });

      setAdjustOpen(false);
      const diffSign = result.quantityDifference > 0 ? '+' : '';
      const idsSummary =
        result.affectedBottleIds.length <= 6
          ? result.affectedBottleIds.join(', ')
          : `${result.affectedBottleIds[0]} … ${result.affectedBottleIds[result.affectedBottleIds.length - 1]}`;
      await showSuccessAlert(
        'Stock Quantity Adjusted',
        `${result.referenceName}: ${result.previousQuantity} → ${result.newQuantity} (${diffSign}${result.quantityDifference}). Affected bottles: ${idsSummary}.`
      );
    } catch (error) {
      await showSystemError('Stock Adjustment Failed', error);
    } finally {
      setSavingAdjust(false);
    }
  }

  if (loading) {
    return <TableSkeleton rows={8} cols={6} />;
  }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 flex-1 lg:max-w-lg">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search reference or Bottle ID (e.g. A-4)..."
              className="w-full min-h-[44px] pl-9 pr-3 py-2 text-base sm:text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:bg-white transition-colors"
            />
          </div>

          {isManager && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => openAdjustStockModal()}
                className="min-h-[44px] px-3.5 py-2 inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Scale className="w-3.5 h-3.5" />
                <span>Adjust Stock</span>
              </button>
              <button
                type="button"
                onClick={() => openStockCorrectionModal()}
                className="min-h-[44px] px-3 py-2 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-700" />
                <span className="hidden sm:inline">Stock Correction</span>
                <span className="sm:hidden">Correct</span>
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-3 sm:flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {[
            { id: 'IN_STOCK', label: 'In Stock' },
            { id: 'CONSUMED', label: 'Consumed' },
            { id: 'EXPIRED', label: 'Expired' },
            { id: 'BLOCKED', label: 'Blocked' },
            { id: 'VOIDED', label: 'Voided' },
            { id: 'ALL', label: 'All' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`min-h-[36px] px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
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

      {/* Mobile-first Expandable Cards (< md) */}
      <div className="space-y-3 md:hidden">
        {groupedReferences.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
            No matching references or bottles.
          </div>
        ) : (
          groupedReferences.map((group) => {
            const isOpen = Boolean(expandedRefs[group.ref.id]) || Boolean(search.trim());
            return (
              <div
                key={group.ref.id}
                className="bg-white border border-slate-200 rounded-xl overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => toggleExpand(group.ref.id)}
                  className="w-full min-h-[64px] p-4 flex items-center justify-between gap-3 text-left active:bg-slate-50"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {isOpen ? (
                      <ChevronDown className="w-4 h-4 text-slate-700 shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-slate-900 truncate">
                        {group.ref.name}
                      </div>
                      <div className="text-xs font-mono text-slate-500">
                        {group.earliestFefo
                          ? `Next FEFO: ${group.earliestFefo.bottleId} (${formatDisplayDate(group.earliestFefo.expirationDate)})`
                          : `${group.consumedCount} consumed`}
                      </div>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="font-mono tabular-nums text-base font-bold text-slate-900">
                      {group.inStockCount.toLocaleString()}
                    </div>
                    <div className="text-[11px] text-slate-500">in stock</div>
                  </div>
                </button>

                {isOpen && (
                  <div className="border-t border-slate-100 bg-slate-50/70 p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 pb-1">
                      <span className="text-xs font-mono text-slate-500">
                        {group.visibleBottles.length} shown · {group.expiredCount} exp · {group.voidedCount} void
                      </span>
                      <div className="flex items-center gap-1.5 flex-wrap justify-end">
                        {isManager && (
                          <button
                            type="button"
                            onClick={() => openAdjustStockModal(group.ref.id)}
                            className="min-h-[36px] px-2.5 inline-flex items-center gap-1 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg"
                          >
                            <Scale className="w-3.5 h-3.5 text-emerald-700" />
                            Adjust
                          </button>
                        )}
                        {group.visibleBottles.length > 0 && (
                          <button
                            type="button"
                            onClick={() => openReferenceLabelExport(group)}
                            className="min-h-[36px] px-2.5 inline-flex items-center gap-1 text-xs font-semibold text-slate-800 bg-white border border-slate-200 rounded-lg"
                          >
                            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                            Labels
                          </button>
                        )}
                        {group.ref.active && (
                          <button
                            type="button"
                            onClick={() => onNavigate('incoming', { referenceId: group.ref.id })}
                            className="min-h-[36px] px-2.5 inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 bg-white border border-slate-200 rounded-lg"
                          >
                            <ArrowDownToLine className="w-3.5 h-3.5" />
                            Receive
                          </button>
                        )}
                        {group.inStockCount > 0 && (
                          <button
                            type="button"
                            onClick={() => onConsumeReference(group.ref.id)}
                            className="min-h-[36px] px-2.5 inline-flex items-center gap-1 text-xs font-semibold text-white bg-emerald-700 rounded-lg"
                          >
                            <ArrowUpFromLine className="w-3.5 h-3.5" />
                            FEFO
                          </button>
                        )}
                      </div>
                    </div>

                    {group.visibleBottles.length === 0 ? (
                      <div className="py-4 text-center text-xs text-slate-500">
                        No bottles in this filter.
                      </div>
                    ) : (
                      group.visibleBottles.map((bottle) => {
                        const canEditOrVoid =
                          isManager &&
                          bottle.effectiveStatus !== BOTTLE_STATUS.VOIDED &&
                          bottle.effectiveStatus !== BOTTLE_STATUS.CONSUMED;
                        return (
                          <div
                            key={bottle.id}
                            className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => setSelectedBottleId(bottle.id)}
                                className="font-mono text-sm font-bold text-slate-900 hover:text-emerald-700"
                              >
                                {bottle.bottleId}
                              </button>
                              <BottleStatusLabel
                                effectiveStatus={bottle.effectiveStatus}
                                isNearExpiration={bottle.isNearExpiration}
                                daysRemaining={bottle.daysRemaining}
                              />
                            </div>

                            <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs font-mono tabular-nums">
                              <div>
                                <span className="font-sans text-slate-400 block text-[11px]">Production</span>
                                <span className="text-slate-700">{formatDisplayDate(bottle.productionDate)}</span>
                              </div>
                              <div>
                                <span className="font-sans text-slate-400 block text-[11px]">Receiving</span>
                                <span className="text-slate-700">{formatDisplayDate(bottle.receivingDate)}</span>
                              </div>
                              <div>
                                <span className="font-sans text-slate-400 block text-[11px]">Expiration</span>
                                <span className="text-slate-900 font-semibold">{formatDisplayDate(bottle.expirationDate)}</span>
                              </div>
                              <div>
                                <span className="font-sans text-slate-400 block text-[11px]">Consumption</span>
                                <span className="text-slate-700">
                                  {bottle.outgoingDate ? formatDisplayDate(bottle.outgoingDate) : '—'}
                                </span>
                              </div>
                            </div>

                            <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => setSelectedBottleId(bottle.id)}
                                className="min-h-[34px] px-2.5 inline-flex items-center gap-1 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md"
                              >
                                <History className="w-3.5 h-3.5 text-slate-500" />
                                History
                                {bottle.auditHistory?.length > 0 && (
                                  <span className="font-mono text-[10px] text-emerald-700">
                                    ({bottle.auditHistory.length})
                                  </span>
                                )}
                              </button>

                              {isManager && (
                                <div className="flex items-center gap-1.5">
                                  {canEditOrVoid && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => openEditBottleModal(bottle)}
                                        className="min-h-[34px] px-2.5 inline-flex items-center gap-1 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md"
                                      >
                                        <Pencil className="w-3 h-3" />
                                        Edit
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleVoidBottle(bottle)}
                                        className="min-h-[34px] px-2.5 inline-flex items-center gap-1 text-xs font-medium text-red-700 bg-red-50/70 border border-red-200 rounded-md"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                        Void
                                      </button>
                                    </>
                                  )}
                                  {bottle.effectiveStatus === BOTTLE_STATUS.CONSUMED && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        openStockCorrectionModal({
                                          referenceId: bottle.referenceId,
                                          subType: CORRECTION_SUBTYPE.CONSUMPTION_REVERSAL,
                                          preselectBottleId: bottle.id,
                                        })
                                      }
                                      className="min-h-[34px] px-2.5 inline-flex items-center gap-1 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-md"
                                    >
                                      <SlidersHorizontal className="w-3 h-3" />
                                      Correct
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Desktop Expandable Table (>= md) */}
      <div className="hidden md:block bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                <th className="py-3.5 px-5 w-10" aria-label="Expand" />
                <th className="py-3.5 px-3">Reference</th>
                <th className="py-3.5 px-4 text-right">In Stock</th>
                <th className="py-3.5 px-4 text-right">Consumed</th>
                <th className="py-3.5 px-4">Next FEFO Bottle</th>
                <th className="py-3.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {groupedReferences.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 px-6 text-center text-slate-500">
                    No matching references or bottles found.
                  </td>
                </tr>
              ) : (
                groupedReferences.map((group) => {
                  const isOpen = Boolean(expandedRefs[group.ref.id]) || Boolean(search.trim());
                  return (
                    <Fragment key={group.ref.id}>
                      <tr
                        onClick={() => toggleExpand(group.ref.id)}
                        className="hover:bg-slate-50/90 cursor-pointer transition-colors"
                      >
                        <td className="py-3.5 px-5 text-slate-400">
                          {isOpen ? (
                            <ChevronDown className="w-4 h-4 text-slate-700" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </td>
                        <td className="py-3.5 px-3">
                          <div className="flex items-center gap-2.5">
                            <span className="font-semibold text-slate-900">{group.ref.name}</span>
                            {!group.ref.active && (
                              <span className="text-xs text-slate-400">· Inactive</span>
                            )}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                          {group.inStockCount.toLocaleString()}
                          {(group.expiredCount > 0 ||
                            group.blockedCount > 0 ||
                            group.voidedCount > 0) && (
                            <span className="ml-2 text-xs font-normal text-slate-500">
                              (
                              {[
                                group.expiredCount > 0 ? `${group.expiredCount} exp` : '',
                                group.blockedCount > 0 ? `${group.blockedCount} blk` : '',
                                group.voidedCount > 0 ? `${group.voidedCount} void` : '',
                              ]
                                .filter(Boolean)
                                .join(', ')}
                              )
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-600">
                          {group.consumedCount.toLocaleString()}
                        </td>
                        <td className="py-3.5 px-4">
                          {group.earliestFefo ? (
                            <div className="flex items-center gap-2.5 text-xs font-mono tabular-nums">
                              <span className="font-bold text-slate-900">
                                {group.earliestFefo.bottleId}
                              </span>
                              <span className="text-slate-600">
                                Exp {formatDisplayDate(group.earliestFefo.expirationDate)}
                              </span>
                            </div>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                        <td
                          className="py-3.5 px-5 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-3">
                            {group.ref.active && (
                              <button
                                type="button"
                                onClick={() => onNavigate('incoming', { referenceId: group.ref.id })}
                                className="text-xs font-medium text-emerald-700 hover:text-emerald-800 whitespace-nowrap"
                              >
                                Receive
                              </button>
                            )}
                            {group.visibleBottles.length > 0 && (
                              <button
                                type="button"
                                onClick={() => openReferenceLabelExport(group)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-emerald-700 whitespace-nowrap"
                              >
                                <FileSpreadsheet className="w-3.5 h-3.5" />
                                Labels
                              </button>
                            )}
                            {group.inStockCount > 0 && (
                              <button
                                type="button"
                                onClick={() => onConsumeReference(group.ref.id)}
                                className="text-xs font-medium text-slate-700 hover:text-slate-900 whitespace-nowrap"
                              >
                                Consume (FEFO)
                              </button>
                            )}
                            {isManager && (
                              <button
                                type="button"
                                onClick={() => openAdjustStockModal(group.ref.id)}
                                className="text-xs font-semibold text-slate-700 hover:text-emerald-700 whitespace-nowrap"
                              >
                                Adjust Stock
                              </button>
                            )}
                            {isManager && group.allRefBottles.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  openStockCorrectionModal({ referenceId: group.ref.id })
                                }
                                className="text-xs font-medium text-slate-500 hover:text-slate-900 whitespace-nowrap"
                              >
                                Correct
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {isOpen && (
                        <tr className="bg-slate-50/70">
                          <td colSpan={6} className="px-6 py-4">
                            {group.visibleBottles.length === 0 ? (
                              <div className="py-4 text-xs text-slate-500">
                                No bottles match the selected status filter.
                              </div>
                            ) : (
                              <div className="border border-slate-200 rounded-lg bg-white overflow-visible">
                                <table className="w-full text-left border-collapse">
                                  <thead>
                                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                                      <th className="py-2.5 px-4">Bottle ID</th>
                                      <th className="py-2.5 px-3">Production</th>
                                      <th className="py-2.5 px-3">Receiving</th>
                                      <th className="py-2.5 px-3">Expiration</th>
                                      <th className="py-2.5 px-3">Consumption</th>
                                      <th className="py-2.5 px-3">Operator</th>
                                      <th className="py-2.5 px-3">Status</th>
                                      <th className="py-2.5 px-4 text-right">Actions</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 text-xs">
                                    {group.visibleBottles.map((bottle) => {
                                      const isMenuOpen = openMenuBottleId === bottle.id;
                                      const isEditable =
                                        bottle.effectiveStatus !== BOTTLE_STATUS.VOIDED &&
                                        bottle.effectiveStatus !== BOTTLE_STATUS.CONSUMED;

                                      return (
                                        <tr
                                          key={bottle.id}
                                          onClick={() => setSelectedBottleId(bottle.id)}
                                          className="hover:bg-slate-50 cursor-pointer"
                                        >
                                          <td className="py-2.5 px-4 font-mono font-bold text-slate-900">
                                            {bottle.bottleId}
                                            {bottle.auditHistory?.length > 0 && (
                                              <span
                                                className="ml-1.5 font-sans text-[10px] font-medium text-emerald-700"
                                                title={`${bottle.auditHistory.length} manager audit record(s)`}
                                              >
                                                · edited
                                              </span>
                                            )}
                                          </td>
                                          <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600">
                                            {formatDisplayDate(bottle.productionDate)}
                                          </td>
                                          <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600">
                                            {formatDisplayDate(bottle.receivingDate)}
                                          </td>
                                          <td className="py-2.5 px-3 font-mono tabular-nums font-medium text-slate-900">
                                            {formatDisplayDate(bottle.expirationDate)}
                                          </td>
                                          <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600">
                                            {bottle.outgoingDate
                                              ? formatDisplayDate(bottle.outgoingDate)
                                              : '—'}
                                          </td>
                                          <td className="py-2.5 px-3 text-slate-700">
                                            {bottle.consumedByOperatorName || bottle.operatorName}
                                          </td>
                                          <td className="py-2.5 px-3">
                                            <BottleStatusLabel
                                              effectiveStatus={bottle.effectiveStatus}
                                              isNearExpiration={bottle.isNearExpiration}
                                              daysRemaining={bottle.daysRemaining}
                                            />
                                          </td>
                                          <td
                                            className="py-2 px-4 text-right relative"
                                            onClick={(e) => e.stopPropagation()}
                                          >
                                            {!isManager ? (
                                              <button
                                                type="button"
                                                onClick={() => setSelectedBottleId(bottle.id)}
                                                className="font-medium text-emerald-700 hover:text-emerald-800"
                                              >
                                                History
                                              </button>
                                            ) : (
                                              <div className="inline-flex items-center justify-end gap-1">
                                                <button
                                                  type="button"
                                                  onClick={() => setSelectedBottleId(bottle.id)}
                                                  className="px-2 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 rounded hover:bg-slate-100"
                                                >
                                                  History
                                                </button>
                                                <button
                                                  type="button"
                                                  aria-label={`Actions for bottle ${bottle.bottleId}`}
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    setOpenMenuBottleId(
                                                      isMenuOpen ? null : bottle.id
                                                    );
                                                  }}
                                                  className="w-7 h-7 inline-flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md"
                                                >
                                                  <MoreVertical className="w-4 h-4" />
                                                </button>

                                                {isMenuOpen && (
                                                  <div
                                                    onClick={(e) => e.stopPropagation()}
                                                    className="absolute right-4 top-9 z-30 w-48 bg-white border border-slate-200 rounded-lg shadow-lg py-1 text-left"
                                                  >
                                                    <button
                                                      type="button"
                                                      onClick={() => {
                                                        setOpenMenuBottleId(null);
                                                        setSelectedBottleId(bottle.id);
                                                      }}
                                                      className="w-full px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                                                    >
                                                      <History className="w-3.5 h-3.5 text-slate-400" />
                                                      View Complete History
                                                    </button>

                                                    <button
                                                      type="button"
                                                      onClick={() => {
                                                        setOpenMenuBottleId(null);
                                                        handleDownloadSingleBottleLabel(bottle);
                                                      }}
                                                      className="w-full px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                                                    >
                                                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                                                      Download Label (.xlsx)
                                                    </button>

                                                    {isEditable && (
                                                      <button
                                                        type="button"
                                                        onClick={() => {
                                                          setOpenMenuBottleId(null);
                                                          openEditBottleModal(bottle);
                                                        }}
                                                        className="w-full px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                                                      >
                                                        <Pencil className="w-3.5 h-3.5 text-slate-400" />
                                                        Edit Bottle
                                                      </button>
                                                    )}

                                                    {bottle.effectiveStatus !==
                                                      BOTTLE_STATUS.VOIDED && (
                                                      <button
                                                        type="button"
                                                        onClick={() => {
                                                          setOpenMenuBottleId(null);
                                                          openStockCorrectionModal({
                                                            referenceId: bottle.referenceId,
                                                            subType:
                                                              bottle.effectiveStatus ===
                                                              BOTTLE_STATUS.CONSUMED
                                                                ? CORRECTION_SUBTYPE.CONSUMPTION_REVERSAL
                                                                : CORRECTION_SUBTYPE.DATE_CORRECTION,
                                                            preselectBottleId: bottle.id,
                                                          });
                                                        }}
                                                        className="w-full px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                                                      >
                                                        <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400" />
                                                        Stock Correction
                                                      </button>
                                                    )}

                                                    {isEditable && (
                                                      <button
                                                        type="button"
                                                        onClick={() => {
                                                          setOpenMenuBottleId(null);
                                                          handleVoidBottle(bottle);
                                                        }}
                                                        className="w-full px-3 py-2 text-xs text-red-700 hover:bg-red-50/70 flex items-center gap-2 border-t border-slate-100"
                                                      >
                                                        <Trash2 className="w-3.5 h-3.5 text-red-600" />
                                                        Void Bottle
                                                      </button>
                                                    )}
                                                  </div>
                                                )}
                                              </div>
                                            )}
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Manager Edit Bottle Modal */}
      {editingBottle && isManager && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-[1px]"
            onClick={() => !savingEdit && setEditingBottle(null)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-full sm:max-w-lg bg-white rounded-t-2xl sm:rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs text-slate-500">Manager Stock Edit</p>
                <h3 className="text-base font-bold font-mono text-slate-900">
                  Edit Bottle {editingBottle.bottleId}
                </h3>
              </div>
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => setEditingBottle(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-lg"
                aria-label="Close edit modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleSaveEditBottle}
              className="p-5 max-h-[80vh] overflow-y-auto space-y-4"
            >
              {/* Permanent Bottle ID (Read-Only) */}
              <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 flex items-center justify-between">
                <span className="text-xs text-slate-500">Permanent Bottle ID (Immutable)</span>
                <span className="font-mono text-sm font-bold text-slate-900">
                  {editingBottle.bottleId}
                </span>
              </div>

              {/* Reference */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Reference
                </label>
                <select
                  value={editRefId}
                  onChange={(e) => {
                    setEditRefId(e.target.value);
                    setEditConfirmRefTransfer(false);
                  }}
                  className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                >
                  {references
                    .filter((ref) => ref.active || ref.id === editingBottle.referenceId)
                    .map((ref) => (
                      <option key={ref.id} value={ref.id}>
                        {ref.name}
                        {!ref.active ? ' (Inactive)' : ''}
                      </option>
                    ))}
                </select>

                {editRefId !== editingBottle.referenceId && (
                  <label className="mt-2 flex items-start gap-2.5 p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editConfirmRefTransfer}
                      onChange={(e) => setEditConfirmRefTransfer(e.target.checked)}
                      className="mt-0.5 rounded border-amber-400 text-emerald-700"
                    />
                    <span>
                      Confirm controlled reference transfer of bottle{' '}
                      <strong className="font-mono">{editingBottle.bottleId}</strong>. Target
                      reference sequence uniqueness will be verified atomically.
                    </span>
                  </label>
                )}
              </div>

              {/* Production & Receiving Dates */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Production Date
                  </label>
                  <input
                    type="date"
                    required
                    value={editProdDate}
                    onChange={(e) => handleEditProdDateChange(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 font-mono text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Receiving Date
                  </label>
                  <input
                    type="date"
                    required
                    min={editProdDate || undefined}
                    value={editRecDate}
                    onChange={(e) => setEditRecDate(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 font-mono text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              {/* Expiration Date (+6 months rule) */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-semibold text-slate-700">
                    Expiration Date (+6 Months)
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editCustomExp}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setEditCustomExp(checked);
                        if (!checked && isValidCalendarDate(editProdDate)) {
                          setEditExpDate(addCalendarMonths(editProdDate, 6));
                        }
                      }}
                      className="rounded border-slate-300 text-emerald-700"
                    />
                    <span>Custom label expiry</span>
                  </label>
                </div>
                <input
                  type="date"
                  required
                  disabled={!editCustomExp}
                  value={editExpDate}
                  onChange={(e) => setEditExpDate(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 font-mono text-base sm:text-sm bg-white disabled:bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                />
                {editPreviewStatus && (
                  <div className="mt-1.5 flex items-center justify-between text-xs text-slate-500">
                    <span>Recalculated Status:</span>
                    <BottleStatusLabel
                      effectiveStatus={editPreviewStatus.effectiveStatus}
                      isNearExpiration={editPreviewStatus.isNearExpiration}
                      daysRemaining={editPreviewStatus.daysRemaining}
                    />
                  </div>
                )}
              </div>

              {/* Mandatory Modification Reason */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Modification Reason (Required)
                </label>
                <textarea
                  rows={2}
                  required
                  maxLength={500}
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="Explain why this bottle record is being modified..."
                  className="w-full px-3 py-2 text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-slate-100">
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => setEditingBottle(null)}
                  className="min-h-[42px] px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="min-h-[42px] px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 rounded-lg"
                >
                  {savingEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Controlled Stock Correction Modal */}
      {correctionOpen && isManager && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-[1px]"
            onClick={() => !savingCorrection && setCorrectionOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-full sm:max-w-xl bg-white rounded-t-2xl sm:rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs text-slate-500">Audited Manager Workflow</p>
                <h3 className="text-base font-bold text-slate-900">Controlled Stock Correction</h3>
              </div>
              <button
                type="button"
                disabled={savingCorrection}
                onClick={() => setCorrectionOpen(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-lg"
                aria-label="Close stock correction modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleExecuteStockCorrection}
              className="p-5 max-h-[82vh] overflow-y-auto space-y-4"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Reference
                  </label>
                  <select
                    value={corrRefId}
                    onChange={(e) => {
                      setCorrRefId(e.target.value);
                      setCorrSelectedIds([]);
                    }}
                    className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                  >
                    {references.map((ref) => (
                      <option key={ref.id} value={ref.id}>
                        {ref.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Correction Type
                  </label>
                  <select
                    value={corrType}
                    onChange={(e) => {
                      setCorrType(e.target.value);
                      setCorrSelectedIds([]);
                    }}
                    className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                  >
                    {CORRECTION_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Affected Bottles Selector */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="text-xs font-semibold text-slate-700">
                    Affected Bottles ({corrSelectedIds.length} selected)
                  </span>
                  {eligibleCorrectionBottles.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        if (corrSelectedIds.length === eligibleCorrectionBottles.length) {
                          setCorrSelectedIds([]);
                        } else {
                          setCorrSelectedIds(eligibleCorrectionBottles.map((b) => b.id));
                        }
                      }}
                      className="text-xs font-medium text-emerald-700 hover:text-emerald-800"
                    >
                      {corrSelectedIds.length === eligibleCorrectionBottles.length
                        ? 'Clear All'
                        : 'Select All'}
                    </button>
                  )}
                </div>

                {eligibleCorrectionBottles.length === 0 ? (
                  <div className="p-4 text-center text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg">
                    No eligible bottles in this reference match the chosen correction type.
                  </div>
                ) : (
                  <div className="max-h-44 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100 bg-slate-50/50">
                    {eligibleCorrectionBottles.map((b) => {
                      const checked = corrSelectedIds.includes(b.id);
                      return (
                        <label
                          key={b.id}
                          className="px-3 py-2 flex items-center justify-between gap-3 text-xs cursor-pointer hover:bg-white"
                        >
                          <span className="flex items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleCorrectionBottle(b.id)}
                              className="rounded border-slate-300 text-emerald-700"
                            />
                            <span className="font-mono font-bold text-slate-900">
                              {b.bottleId}
                            </span>
                            <span className="font-mono text-slate-500">
                              Exp {formatDisplayDate(b.expirationDate)}
                            </span>
                          </span>
                          <BottleStatusLabel
                            effectiveStatus={b.effectiveStatus}
                            isNearExpiration={b.isNearExpiration}
                            daysRemaining={b.daysRemaining}
                          />
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Date Inputs when DATE_CORRECTION is chosen */}
              {corrType === CORRECTION_SUBTYPE.DATE_CORRECTION && (
                <div className="space-y-3 pt-1 border-t border-slate-100">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Corrected Production Date
                      </label>
                      <input
                        type="date"
                        required
                        value={corrProdDate}
                        onChange={(e) => {
                          const nextProd = e.target.value;
                          setCorrProdDate(nextProd);
                          if (!corrCustomExp && isValidCalendarDate(nextProd)) {
                            setCorrExpDate(addCalendarMonths(nextProd, 6));
                          }
                        }}
                        className="w-full min-h-[42px] px-3 py-2 font-mono text-sm bg-white border border-slate-300 rounded-lg text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Corrected Receiving Date
                      </label>
                      <input
                        type="date"
                        required
                        min={corrProdDate || undefined}
                        value={corrRecDate}
                        onChange={(e) => setCorrRecDate(e.target.value)}
                        className="w-full min-h-[42px] px-3 py-2 font-mono text-sm bg-white border border-slate-300 rounded-lg text-slate-900"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label className="block text-xs font-semibold text-slate-700">
                        Corrected Expiration Date (+6 Months)
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={corrCustomExp}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setCorrCustomExp(checked);
                            if (!checked && isValidCalendarDate(corrProdDate)) {
                              setCorrExpDate(addCalendarMonths(corrProdDate, 6));
                            }
                          }}
                          className="rounded border-slate-300 text-emerald-700"
                        />
                        <span>Custom label expiry</span>
                      </label>
                    </div>
                    <input
                      type="date"
                      required
                      disabled={!corrCustomExp}
                      value={corrExpDate}
                      onChange={(e) => setCorrExpDate(e.target.value)}
                      className="w-full min-h-[42px] px-3 py-2 font-mono text-sm bg-white disabled:bg-slate-50 border border-slate-300 rounded-lg text-slate-900"
                    />
                  </div>
                </div>
              )}

              {corrType === CORRECTION_SUBTYPE.CONSUMPTION_REVERSAL && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg flex items-start gap-2.5 text-xs text-amber-900">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <span>
                    Reversing an erroneous consumption restores the selected bottle(s) to{' '}
                    <strong>IN_STOCK</strong> for FEFO while preserving the original incoming and
                    consumption movement records in the audit ledger.
                  </span>
                </div>
              )}

              {/* Mandatory Correction Reason */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Correction Reason (Required)
                </label>
                <textarea
                  rows={2}
                  required
                  maxLength={500}
                  value={corrReason}
                  onChange={(e) => setCorrReason(e.target.value)}
                  placeholder="Document the physical inventory audit or error reason..."
                  className="w-full px-3 py-2 text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-slate-100">
                <button
                  type="button"
                  disabled={savingCorrection}
                  onClick={() => setCorrectionOpen(false)}
                  className="min-h-[42px] px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingCorrection || corrSelectedIds.length === 0}
                  className="min-h-[42px] px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-lg"
                >
                  {savingCorrection ? 'Applying...' : 'Record Stock Correction'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Individual Bottle History & Audit Trail Modal */}
      {selectedBottle && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-[1px]"
            onClick={() => setSelectedBottleId(null)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-full sm:max-w-lg bg-white rounded-t-2xl sm:rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs text-slate-500">{selectedBottle.liveReferenceName}</p>
                <h3 className="text-base font-bold font-mono text-slate-900">
                  Bottle {selectedBottle.bottleId}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedBottleId(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-lg"
                aria-label="Close bottle history"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 max-h-[78vh] overflow-y-auto space-y-4">
              <dl className="divide-y divide-slate-100 text-sm">
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <dt className="text-slate-500">Current Status</dt>
                  <dd>
                    <BottleStatusLabel
                      effectiveStatus={selectedBottle.effectiveStatus}
                      isNearExpiration={selectedBottle.isNearExpiration}
                      daysRemaining={selectedBottle.daysRemaining}
                    />
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <dt className="text-slate-500">Reference</dt>
                  <dd className="font-medium text-slate-900 text-right">
                    {selectedBottle.liveReferenceName}
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <dt className="text-slate-500">Permanent Bottle ID</dt>
                  <dd className="font-mono font-bold text-slate-900">{selectedBottle.bottleId}</dd>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <dt className="text-slate-500">Production Date</dt>
                  <dd className="font-mono text-xs tabular-nums text-slate-800">
                    {formatDisplayDate(selectedBottle.productionDate)}
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <dt className="text-slate-500">Receiving Date</dt>
                  <dd className="font-mono text-xs tabular-nums text-slate-800">
                    {formatDisplayDate(selectedBottle.receivingDate)}
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <dt className="text-slate-500">Expiration Date</dt>
                  <dd className="font-mono text-xs tabular-nums font-semibold text-slate-900">
                    {formatDisplayDate(selectedBottle.expirationDate)}
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <dt className="text-slate-500">Incoming Movement</dt>
                  <dd className="font-mono text-xs text-slate-800 text-right">
                    {selectedBottle.incomingMovement?.movementCode ||
                      selectedBottle.incomingMovementId}
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <dt className="text-slate-500">Received By</dt>
                  <dd className="text-xs text-slate-800 text-right">
                    {selectedBottle.operatorName} · {formatTimestamp(selectedBottle.createdAt)}
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-4">
                  <dt className="text-slate-500">Consumption Date</dt>
                  <dd className="font-mono text-xs tabular-nums text-slate-800">
                    {selectedBottle.outgoingDate
                      ? formatDisplayDate(selectedBottle.outgoingDate)
                      : '—'}
                  </dd>
                </div>
                {selectedBottle.outgoingMovementId && (
                  <>
                    <div className="py-2.5 flex items-center justify-between gap-4">
                      <dt className="text-slate-500">Outgoing Movement</dt>
                      <dd className="font-mono text-xs text-slate-800 text-right">
                        {selectedBottle.outgoingMovement?.movementCode ||
                          selectedBottle.outgoingMovementId}
                      </dd>
                    </div>
                    <div className="py-2.5 flex items-center justify-between gap-4">
                      <dt className="text-slate-500">Consumed By</dt>
                      <dd className="text-xs text-slate-800 text-right">
                        {selectedBottle.consumedByOperatorName || '—'}
                      </dd>
                    </div>
                  </>
                )}
              </dl>

              {/* Immutable Manager Audit & Correction History */}
              {selectedBottle.auditHistory?.length > 0 && (
                <div className="pt-3 border-t border-slate-200 space-y-2">
                  <h4 className="text-xs font-semibold text-slate-700">
                    Audit &amp; Correction History ({selectedBottle.auditHistory.length})
                  </h4>
                  <div className="space-y-2">
                    {selectedBottle.auditHistory.map((audit) => (
                      <div
                        key={audit.id}
                        className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-slate-900">
                            {audit.actionType.replace(/_/g, ' ')}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500">
                            {formatTimestamp(audit.createdAt)}
                          </span>
                        </div>
                        <p className="text-slate-700">
                          <span className="text-slate-500">Reason:</span> {audit.reason}
                        </p>
                        <div className="font-mono text-[11px] text-slate-600 space-y-0.5">
                          {audit.actionType === 'STOCK_QUANTITY_ADJUSTMENT' && (
                            <div>
                              Stock Qty: {audit.previousQuantity} →{' '}
                              <strong className="text-slate-900">
                                {audit.newQuantity} ({audit.quantityDifference > 0 ? '+' : ''}
                                {audit.quantityDifference})
                              </strong>
                            </div>
                          )}
                          {audit.previousValues?.expirationDate &&
                            audit.newValues?.expirationDate &&
                            (audit.previousValues?.productionDate !==
                              audit.newValues?.productionDate ||
                              audit.previousValues?.receivingDate !==
                                audit.newValues?.receivingDate ||
                              audit.previousValues?.expirationDate !==
                                audit.newValues?.expirationDate) && (
                              <div>
                                Exp: {formatDisplayDate(audit.previousValues?.expirationDate)} →{' '}
                                <strong className="text-slate-900">
                                  {formatDisplayDate(audit.newValues?.expirationDate)}
                                </strong>
                              </div>
                            )}
                          {audit.previousValues?.status !== audit.newValues?.status && (
                            <div>
                              Status: {audit.previousValues?.status} →{' '}
                              <strong className="text-slate-900">{audit.newValues?.status}</strong>
                            </div>
                          )}
                          {audit.previousValues?.referenceName &&
                            audit.newValues?.referenceName &&
                            audit.previousValues?.referenceName !==
                              audit.newValues?.referenceName && (
                              <div>
                                Ref: {audit.previousValues?.referenceName} →{' '}
                                <strong className="text-slate-900">
                                  {audit.newValues?.referenceName}
                                </strong>
                              </div>
                            )}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Manager: {audit.managerName} ({audit.auditCode})
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Label Download Action inside History Modal */}
              <div className="pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => handleDownloadSingleBottleLabel(selectedBottle)}
                  className="w-full min-h-[40px] inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  Download Bottle Label (.xlsx · 97 × 67.7 mm)
                </button>
              </div>

              {/* Manager Quick Actions inside History Modal */}
              {isManager && selectedBottle.effectiveStatus !== BOTTLE_STATUS.VOIDED && (
                <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2">
                  {selectedBottle.effectiveStatus !== BOTTLE_STATUS.CONSUMED && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          const b = selectedBottle;
                          setSelectedBottleId(null);
                          openEditBottleModal(b);
                        }}
                        className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Edit Bottle
                      </button>

                      <button
                        type="button"
                        disabled={updatingBlock}
                        onClick={() => handleToggleBlock(selectedBottle)}
                        className={`flex-1 min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border ${
                          selectedBottle.effectiveStatus === BOTTLE_STATUS.BLOCKED
                            ? 'text-emerald-700 bg-emerald-50 border-emerald-200 hover:bg-emerald-100'
                            : 'text-purple-700 bg-purple-50 border-purple-200 hover:bg-purple-100'
                        }`}
                      >
                        {selectedBottle.effectiveStatus === BOTTLE_STATUS.BLOCKED ? (
                          <>
                            <ShieldCheck className="w-3.5 h-3.5" />
                            Unblock
                          </>
                        ) : (
                          <>
                            <ShieldBan className="w-3.5 h-3.5" />
                            Block
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleVoidBottle(selectedBottle)}
                        className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 rounded-lg"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Void
                      </button>
                    </>
                  )}

                  {selectedBottle.effectiveStatus === BOTTLE_STATUS.CONSUMED && (
                    <button
                      type="button"
                      onClick={() => {
                        const b = selectedBottle;
                        setSelectedBottleId(null);
                        openStockCorrectionModal({
                          referenceId: b.referenceId,
                          subType: CORRECTION_SUBTYPE.CONSUMPTION_REVERSAL,
                          preselectBottleId: b.id,
                        });
                      }}
                      className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-lg"
                    >
                      <SlidersHorizontal className="w-4 h-4" />
                      Controlled Stock Correction (Reverse Erroneous Consumption)
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Manager Adjust Stock Quantity Modal */}
      {adjustOpen && isManager && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-[1px]"
            onClick={() => !savingAdjust && setAdjustOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-full sm:max-w-lg bg-white rounded-t-2xl sm:rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs text-slate-500">Manager Physical Inventory Reconciliation</p>
                <h3 className="text-base font-bold text-slate-900">Adjust Stock</h3>
              </div>
              <button
                type="button"
                disabled={savingAdjust}
                onClick={() => setAdjustOpen(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-lg"
                aria-label="Close adjust stock modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleExecuteAdjustStock}
              className="p-5 max-h-[82vh] overflow-y-auto space-y-4"
            >
              {/* Material Reference */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Material Reference
                </label>
                <select
                  value={adjRefId}
                  onChange={(e) => handleAdjRefChange(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                >
                  {references.map((ref) => {
                    const count = bottles.filter(
                      (b) => b.referenceId === ref.id && b.effectiveStatus === BOTTLE_STATUS.IN_STOCK
                    ).length;
                    return (
                      <option key={ref.id} value={ref.id}>
                        {ref.name} ({count} in stock)
                      </option>
                    );
                  })}
                </select>
              </div>

              {/* Current / New / Difference Summary */}
              <div className="grid grid-cols-3 gap-2.5">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <span className="block text-[11px] text-slate-500">Current Stock</span>
                  <span className="block font-mono tabular-nums text-lg font-bold text-slate-900 mt-0.5">
                    {adjCurrentQty.toLocaleString()}
                  </span>
                </div>

                <div className="bg-white border border-slate-300 rounded-lg p-2.5 focus-within:border-emerald-600">
                  <label
                    htmlFor="adj-new-qty-input"
                    className="block text-[11px] font-semibold text-slate-700"
                  >
                    New Quantity
                  </label>
                  <input
                    id="adj-new-qty-input"
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={adjNewQty}
                    onChange={(e) => setAdjNewQty(e.target.value)}
                    className="w-full font-mono tabular-nums text-lg font-bold text-slate-900 bg-transparent focus:outline-none mt-0.5"
                  />
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <span className="block text-[11px] text-slate-500">Difference</span>
                  <span
                    className={`block font-mono tabular-nums text-lg font-bold mt-0.5 ${
                      adjDifference > 0
                        ? 'text-emerald-700'
                        : adjDifference < 0
                          ? 'text-red-700'
                          : 'text-slate-400'
                    }`}
                  >
                    {adjParsedNewQty !== null && !Number.isNaN(adjParsedNewQty) && adjParsedNewQty >= 0
                      ? `${adjDifference > 0 ? '+' : ''}${adjDifference.toLocaleString()}`
                      : '—'}
                  </span>
                </div>
              </div>

              {/* Before & After Preview */}
              {adjDifference !== 0 && Math.abs(adjDifference) <= MAX_ADJUSTMENT_DELTA && (
                <div
                  className={`rounded-lg border p-3.5 space-y-3 ${
                    adjDifference > 0
                      ? 'bg-emerald-50/50 border-emerald-200'
                      : 'bg-red-50/40 border-red-200'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-800">Before &amp; After Preview</span>
                    <span className="font-mono tabular-nums font-bold text-slate-900">
                      {adjCurrentQty} → {adjParsedNewQty} ({adjDifference > 0 ? '+' : ''}
                      {adjDifference})
                    </span>
                  </div>

                  {adjDifference > 0 ? (
                    <div className="space-y-3">
                      <div className="text-xs text-slate-700">
                        Creates{' '}
                        <strong className="font-mono">{adjDifference}</strong> new individual{' '}
                        <span className="font-mono font-semibold">IN_STOCK</span> bottle(s) recorded
                        as a stock adjustment:
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {adjPreviewGeneratedIds.slice(0, 12).map((id) => (
                            <span
                              key={id}
                              className="px-1.5 py-0.5 font-mono text-[11px] font-semibold bg-white border border-emerald-200 text-slate-900 rounded"
                            >
                              {id}
                            </span>
                          ))}
                          {adjPreviewGeneratedIds.length > 12 && (
                            <span className="px-1.5 py-0.5 font-mono text-[11px] text-slate-500">
                              … {adjPreviewGeneratedIds[adjPreviewGeneratedIds.length - 1]}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Dates for Newly Added Physical Bottles */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-emerald-200/70">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                            Production Date
                          </label>
                          <input
                            type="date"
                            required
                            value={adjProdDate}
                            onChange={(e) => {
                              const nextProd = e.target.value;
                              setAdjProdDate(nextProd);
                              if (!adjCustomExp && isValidCalendarDate(nextProd)) {
                                setAdjExpDate(addCalendarMonths(nextProd, 6));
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
                            min={adjProdDate || undefined}
                            value={adjRecDate}
                            onChange={(e) => setAdjRecDate(e.target.value)}
                            className="w-full min-h-[40px] px-2.5 py-1.5 font-mono text-xs bg-white border border-slate-300 rounded-lg text-slate-900"
                          />
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <label className="block text-[11px] font-semibold text-slate-700">
                            Expiration Date (+6 Months)
                          </label>
                          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={adjCustomExp}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setAdjCustomExp(checked);
                                if (!checked && isValidCalendarDate(adjProdDate)) {
                                  setAdjExpDate(addCalendarMonths(adjProdDate, 6));
                                }
                              }}
                              className="rounded border-slate-300 text-emerald-700"
                            />
                            <span>Custom label expiry</span>
                          </label>
                        </div>
                        <input
                          type="date"
                          required
                          disabled={!adjCustomExp}
                          value={adjExpDate}
                          onChange={(e) => setAdjExpDate(e.target.value)}
                          className="w-full min-h-[40px] px-2.5 py-1.5 font-mono text-xs bg-white disabled:bg-slate-50 border border-slate-300 rounded-lg text-slate-900"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-xs text-slate-700">
                        Review the exact{' '}
                        <strong className="font-mono">{Math.abs(adjDifference)}</strong>{' '}
                        <span className="font-mono font-semibold">IN_STOCK</span> bottle(s) to mark
                        as <span className="font-mono font-semibold text-red-700">VOIDED</span>{' '}
                        (original incoming &amp; consumed records are preserved):
                      </p>

                      <div className="flex flex-wrap gap-1">
                        {adjSelectedDecreaseBottles.map((b) => (
                          <span
                            key={b.id}
                            className="px-1.5 py-0.5 font-mono text-[11px] font-semibold bg-white border border-red-200 text-red-800 rounded"
                          >
                            {b.bottleId}
                          </span>
                        ))}
                      </div>

                      <div className="max-h-36 overflow-y-auto border border-red-200/80 rounded-lg divide-y divide-slate-100 bg-white">
                        {adjEligibleInStockBottles.map((b) => {
                          const checked = adjSelectedDecreaseIds.includes(b.id);
                          return (
                            <label
                              key={b.id}
                              className="px-3 py-2 flex items-center justify-between gap-2 text-xs cursor-pointer hover:bg-slate-50"
                            >
                              <span className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleAdjDecreaseBottle(b.id)}
                                  className="rounded border-slate-300 text-red-700"
                                />
                                <span className="font-mono font-bold text-slate-900">
                                  {b.bottleId}
                                </span>
                              </span>
                              <span className="font-mono text-[11px] text-slate-500">
                                Exp {formatDisplayDate(b.expirationDate)}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Selected {adjSelectedDecreaseIds.length} of {Math.abs(adjDifference)}{' '}
                        required bottle(s). Click any bottle above to adjust which physical units
                        are voided.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {adjParsedNewQty !== null && (Number.isNaN(adjParsedNewQty) || adjParsedNewQty < 0) && (
                <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
                  Quantity must be a whole number greater than or equal to 0. Negative stock is not
                  allowed.
                </div>
              )}

              {Math.abs(adjDifference) > MAX_ADJUSTMENT_DELTA && (
                <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800">
                  Maximum single adjustment is {MAX_ADJUSTMENT_DELTA} bottles. Split larger changes
                  into multiple adjustments.
                </div>
              )}

              {/* Mandatory Correction Reason */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Correction Reason (Required)
                </label>
                <textarea
                  rows={2}
                  required
                  maxLength={500}
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  placeholder="e.g. Physical warehouse cycle count reconciliation, broken bottles found..."
                  className="w-full px-3 py-2 text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-slate-100">
                <button
                  type="button"
                  disabled={savingAdjust}
                  onClick={() => setAdjustOpen(false)}
                  className="min-h-[42px] px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    savingAdjust ||
                    adjDifference === 0 ||
                    adjParsedNewQty === null ||
                    Number.isNaN(adjParsedNewQty) ||
                    adjParsedNewQty < 0 ||
                    Math.abs(adjDifference) > MAX_ADJUSTMENT_DELTA ||
                    (adjDifference < 0 &&
                      adjSelectedDecreaseIds.length !== Math.abs(adjDifference))
                  }
                  className="min-h-[42px] px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-lg"
                >
                  {savingAdjust ? 'Adjusting...' : 'Review & Confirm'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Single-Tab 8-Label Excel Export Modal */}
      {labelExportModal && (
        <LabelExportModal
          open={Boolean(labelExportModal)}
          title={labelExportModal.title}
          bottles={labelExportModal.bottles}
          onClose={() => setLabelExportModal(null)}
        />
      )}
    </div>
  );
}
