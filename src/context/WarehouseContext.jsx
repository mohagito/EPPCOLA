import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useAuth } from './AuthContext.jsx';
import {
  subscribeAutomationStatus,
  subscribeBottles,
  subscribeMovements,
  subscribeNotifications,
  subscribeNotificationSettings,
  subscribeReferenceCounters,
  subscribeReferences,
  subscribeStockAdjustments,
  subscribeStockAudits,
  subscribeThresholds,
  subscribeUsers,
} from '../services/warehouseService.js';
import { getReadableErrorMessage } from '../firebase/errors.js';
import { getTodayDateStr } from '../utils/dates.js';
import { BOTTLE_STATUS, computeBottleEffectiveStatus } from '../utils/bottleEngine.js';

const WarehouseContext = createContext(null);

export function WarehouseProvider({ children }) {
  const { authReady, isActiveStaff, isManager, isAuthDisabled, firebaseUser, userProfile } = useAuth();

  const [references, setReferences] = useState([]);
  const [bottles, setBottles] = useState([]);
  const [referenceCounters, setReferenceCounters] = useState([]);
  const [movements, setMovements] = useState([]);
  const [stockAudits, setStockAudits] = useState([]);
  const [stockAdjustments, setStockAdjustments] = useState([]);
  const [thresholds, setThresholds] = useState({ warningThresholdDays: 30 });
  const [notificationSettings, setNotificationSettings] = useState({
    recipientEmail: '',
    notificationsEnabled: false,
    scheduleHourUtc: 7,
  });
  const [automationStatus, setAutomationStatus] = useState(null);
  const [notifications, setNotifications] = useState([]);
  const [users, setUsers] = useState([]);

  const [loading, setLoading] = useState(true);
  const [dataError, setDataError] = useState(null);
  const [todayStr, setTodayStr] = useState(() => getTodayDateStr());

  // Automatically roll over local calendar date past midnight or when tab regains focus
  useEffect(() => {
    const syncDate = () => {
      const current = getTodayDateStr();
      setTodayStr((prev) => (prev === current ? prev : current));
    };
    const intervalId = window.setInterval(syncDate, 30_000);
    window.addEventListener('focus', syncDate);
    document.addEventListener('visibilitychange', syncDate);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', syncDate);
      document.removeEventListener('visibilitychange', syncDate);
    };
  }, []);

  useEffect(() => {
    if (!authReady || !isActiveStaff || !userProfile) {
      setReferences([]);
      setBottles([]);
      setReferenceCounters([]);
      setMovements([]);
      setStockAudits([]);
      setStockAdjustments([]);
      setNotifications([]);
      setUsers([]);
      setLoading(false);
      setDataError(null);
      return;
    }

    setLoading(true);
    setDataError(null);

    const readyFlags = { refs: false, bottles: false, movements: false };
    const markReady = (key) => {
      readyFlags[key] = true;
      if (readyFlags.refs && readyFlags.bottles && readyFlags.movements) {
        setLoading(false);
      }
    };

    const handleErr = (error) => {
      setDataError(getReadableErrorMessage(error));
      setLoading(false);
    };

    const unsubs = [
      subscribeReferences(
        (items) => {
          setReferences(items);
          setDataError(null);
          markReady('refs');
        },
        handleErr
      ),
      subscribeBottles(
        (items) => {
          setBottles(items);
          setDataError(null);
          markReady('bottles');
        },
        handleErr
      ),
      subscribeReferenceCounters(
        (items) => setReferenceCounters(items),
        (err) => console.warn('Reference counters listener error:', err)
      ),
      subscribeMovements(
        userProfile,
        (items) => {
          setMovements(items);
          setDataError(null);
          markReady('movements');
        },
        handleErr
      ),
      subscribeStockAudits(
        (items) => setStockAudits(items),
        (err) => console.warn('Stock audits listener error:', err)
      ),
      subscribeStockAdjustments(
        (items) => setStockAdjustments(items),
        (err) => console.warn('Stock adjustments listener error:', err)
      ),
      subscribeThresholds(
        (setting) => setThresholds(setting),
        (err) => console.warn('Threshold listener error:', err)
      ),
    ];

    if (isManager) {
      unsubs.push(
        subscribeNotificationSettings(
          (setting) => setNotificationSettings(setting),
          (err) => console.warn('Notification settings listener error:', err)
        ),
        subscribeAutomationStatus(
          (status) => setAutomationStatus(status),
          (err) => console.warn('Automation status listener error:', err)
        ),
        subscribeNotifications(
          (items) => setNotifications(items),
          (err) => console.warn('Notifications history listener error:', err)
        )
      );

      if (firebaseUser && !isAuthDisabled) {
        unsubs.push(
          subscribeUsers(
            (items) => setUsers(items),
            (err) => console.warn('Users listener error:', err)
          )
        );
      }
    }

    return () => {
      unsubs.forEach((unsub) => {
        if (typeof unsub === 'function') unsub();
      });
    };
  }, [authReady, isActiveStaff, isManager, isAuthDisabled, firebaseUser?.uid, userProfile?.uid, userProfile?.role]);

  const warningThresholdDays = thresholds?.warningThresholdDays ?? 30;

  const referencesById = useMemo(() => {
    const map = new Map();
    references.forEach((r) => map.set(r.id, r));
    return map;
  }, [references]);

  const countersByRefId = useMemo(() => {
    const map = new Map();
    referenceCounters.forEach((c) => map.set(c.id, c));
    return map;
  }, [referenceCounters]);

  const movementsById = useMemo(() => {
    const map = new Map();
    movements.forEach((m) => map.set(m.id, m));
    return map;
  }, [movements]);

  const enrichedStockAdjustments = useMemo(() => {
    return stockAdjustments.map((adj) => {
      const liveRef = referencesById.get(adj.referenceId);
      return {
        ...adj,
        liveReferenceName: liveRef ? liveRef.name : adj.referenceName,
      };
    });
  }, [stockAdjustments, referencesById]);

  const bottleDocIdByRefAndBottleId = useMemo(() => {
    const map = new Map();
    bottles.forEach((b) => {
      map.set(`${b.referenceId}::${b.bottleId}`, b.id);
    });
    return map;
  }, [bottles]);

  const auditsByBottleDocId = useMemo(() => {
    const map = new Map();
    stockAudits.forEach((audit) => {
      const list = map.get(audit.bottleDocId) || [];
      list.push(audit);
      map.set(audit.bottleDocId, list);
    });
    // Also surface Stock Quantity Adjustments on every affected individual bottle's history
    enrichedStockAdjustments.forEach((adj) => {
      const ids = Array.isArray(adj.affectedBottleIds) ? adj.affectedBottleIds : [];
      ids.forEach((bottleId) => {
        const docId =
          bottleDocIdByRefAndBottleId.get(`${adj.referenceId}::${bottleId}`) ||
          `${adj.referenceId}__${bottleId}`;
        const list = map.get(docId) || [];
        list.push({
          id: `${adj.id}_${bottleId}`,
          auditCode: adj.adjustmentCode,
          actionType: 'STOCK_QUANTITY_ADJUSTMENT',
          correctionSubType: adj.direction === 'INCREASE' ? 'QUANTITY_INCREASE' : 'QUANTITY_DECREASE',
          bottleDocId: docId,
          bottleId,
          referenceId: adj.referenceId,
          referenceName: adj.liveReferenceName,
          previousQuantity: adj.previousQuantity,
          newQuantity: adj.newQuantity,
          quantityDifference: adj.quantityDifference,
          previousValues: {
            status: adj.direction === 'INCREASE' ? 'NEW' : BOTTLE_STATUS.IN_STOCK,
          },
          newValues: {
            status: adj.direction === 'INCREASE' ? BOTTLE_STATUS.IN_STOCK : BOTTLE_STATUS.VOIDED,
          },
          reason: adj.reason,
          managerId: adj.managerId,
          managerName: adj.managerName,
          createdAt: adj.createdAt,
        });
        map.set(docId, list);
      });
    });

    for (const [key, list] of map.entries()) {
      list.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
      map.set(key, list);
    }
    return map;
  }, [stockAudits, enrichedStockAdjustments, bottleDocIdByRefAndBottleId]);

  // Enrich every individual bottle with live reference name, effective status, movements, and audit history
  const enrichedBottles = useMemo(() => {
    return bottles.map((bottle) => {
      const liveRef = referencesById.get(bottle.referenceId);
      const statusInfo = computeBottleEffectiveStatus(bottle, todayStr, warningThresholdDays);
      const auditHistory = auditsByBottleDocId.get(bottle.id) || [];
      return {
        ...bottle,
        liveReferenceName: liveRef ? liveRef.name : bottle.referenceName,
        effectiveStatus: statusInfo.effectiveStatus,
        daysRemaining: statusInfo.daysRemaining,
        isNearExpiration: statusInfo.isNearExpiration,
        isEligibleForFefo: statusInfo.isEligibleForFefo,
        incomingMovement: movementsById.get(bottle.incomingMovementId) || null,
        outgoingMovement: bottle.outgoingMovementId
          ? movementsById.get(bottle.outgoingMovementId) || null
          : null,
        auditHistory,
      };
    });
  }, [bottles, referencesById, movementsById, auditsByBottleDocId, warningThresholdDays, todayStr]);

  // Enrich movements with live reference name
  const enrichedMovements = useMemo(() => {
    return movements.map((mov) => {
      const liveRef = referencesById.get(mov.referenceId);
      return {
        ...mov,
        liveReferenceName: liveRef ? liveRef.name : mov.referenceName,
      };
    });
  }, [movements, referencesById]);

  // Real-time KPI calculations derived strictly from individual Firestore bottle & movement records.
  // VOIDED bottles are strictly excluded from available stock and alert counts.
  const metrics = useMemo(() => {
    let totalBottlesInStock = 0;
    let eligibleFefoBottles = 0;
    let nearExpirationBottles = 0;
    let expiredBottles = 0;
    let blockedBottles = 0;
    let consumedBottlesTotal = 0;
    let voidedBottlesTotal = 0;

    for (const bottle of enrichedBottles) {
      if (bottle.effectiveStatus === BOTTLE_STATUS.IN_STOCK) {
        totalBottlesInStock += 1;
        eligibleFefoBottles += 1;
        if (bottle.isNearExpiration) {
          nearExpirationBottles += 1;
        }
      } else if (bottle.effectiveStatus === BOTTLE_STATUS.EXPIRED) {
        totalBottlesInStock += 1;
        expiredBottles += 1;
      } else if (bottle.effectiveStatus === BOTTLE_STATUS.BLOCKED) {
        totalBottlesInStock += 1;
        blockedBottles += 1;
      } else if (bottle.effectiveStatus === BOTTLE_STATUS.CONSUMED) {
        consumedBottlesTotal += 1;
      } else if (bottle.effectiveStatus === BOTTLE_STATUS.VOIDED) {
        voidedBottlesTotal += 1;
      }
    }

    let incomingToday = 0;
    let consumedToday = 0;
    for (const mov of enrichedMovements) {
      if (mov.movementDate === todayStr) {
        if (mov.type === 'INCOMING') incomingToday += mov.quantity;
        if (mov.type === 'OUTGOING') consumedToday += mov.quantity;
      }
    }

    const activeReferencesCount = references.filter((r) => r.active).length;

    return {
      totalBottlesInStock,
      eligibleFefoBottles,
      activeReferencesCount,
      totalReferencesCount: references.length,
      incomingToday,
      consumedToday,
      nearExpirationBottles,
      expiredBottles,
      blockedBottles,
      consumedBottlesTotal,
      voidedBottlesTotal,
      alertBottlesCount: expiredBottles + nearExpirationBottles,
    };
  }, [enrichedBottles, enrichedMovements, references, todayStr]);

  return (
    <WarehouseContext.Provider
      value={{
        references,
        referencesById,
        referenceCounters,
        countersByRefId,
        bottles: enrichedBottles,
        movements: enrichedMovements,
        stockAudits,
        stockAdjustments: enrichedStockAdjustments,
        warningThresholdDays,
        notificationSettings,
        automationStatus,
        notifications,
        users,
        metrics,
        todayStr,
        loading,
        dataError,
      }}
    >
      {children}
    </WarehouseContext.Provider>
  );
}

export function useWarehouse() {
  const ctx = useContext(WarehouseContext);
  if (!ctx) {
    throw new Error('useWarehouse must be used inside WarehouseProvider');
  }
  return ctx;
}
