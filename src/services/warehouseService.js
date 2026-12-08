import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { BOOTSTRAP_MANAGER_EMAIL, db } from '../firebase/config.js';
import { handleFirestoreError, OperationType } from '../firebase/errors.js';
import {
  dateStrToEndOfDayTimestamp,
  generateAdjustmentCode,
  generateAuditCode,
  generateMovementCode,
  getTodayDateStr,
  isValidCalendarDate,
} from '../utils/dates.js';
import { makeBottleDocId } from '../utils/bottleIds.js';
import {
  assertManagerAuthorized,
  BOTTLE_STATUS,
  CORRECTION_SUBTYPE,
  executeEditBottleInTransaction,
  executeIncomingBottlesInTransaction,
  executeStockCorrectionInTransaction,
  executeStockQuantityAdjustmentInTransaction,
  executeStrictFefoConsumptionInTransaction,
  executeVoidBottleInTransaction,
  getEligibleFefoBottles,
  selectBottlesForStockDecrease,
  selectStrictFefoBottles,
} from '../utils/bottleEngine.js';

const WAREHOUSE_ID = 'main';
const CODE_PATTERN = /^[A-Z0-9-]+$/;
const MAX_BOTTLES_PER_TX = 150;
const MAX_CORRECTION_BOTTLES_PER_TX = 6;
const MAX_CONFLICT_RETRIES = 6;

function clampText(value, maxLen, fallback = '') {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
}

const INITIAL_REFERENCES = [
  { id: 'ref-001', code: 'REF-001', name: 'MONTAROLE UPE 2000' },
  { id: 'ref-002', code: 'REF-002', name: 'SWUIFT COL 2411' },
  { id: 'ref-003', code: 'REF-003', name: 'DESOLVENTE 100/140' },
  { id: 'ref-004', code: 'REF-004', name: 'DESOLVENTE T-50' },
  { id: 'ref-005', code: 'REF-005', name: 'PRIMER 080' },
  { id: 'ref-006', code: 'REF-006', name: 'ADHESIVO DE CONTACT' },
  { id: 'ref-007', code: 'REF-007', name: 'ACETONA' },
  { id: 'ref-008', code: 'REF-008', name: 'HELMINTIN 694' },
  { id: 'ref-009', code: 'REF-009', name: 'HARDNER 9619' },
  { id: 'ref-010', code: 'REF-010', name: 'SWIFT COOL 9607/4' },
  { id: 'ref-011', code: 'REF-011', name: 'CELLOPRENE 2000' },
  { id: 'ref-012', code: 'REF-012', name: 'MONTAROLE UP 2339' },
];

const PLACEHOLDER_REF_PATTERN = /^(?:Reference|Ref)[\s-]*\d+$/i;

let initialSeedPromise = null;

export async function ensureUserProfile(firebaseUser) {
  const userPath = `users/${firebaseUser.uid}`;
  const userRef = doc(db, 'users', firebaseUser.uid);

  try {
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      return { id: snap.id, ...snap.data() };
    }

    const isBootstrap =
      firebaseUser.emailVerified === true &&
      firebaseUser.email?.toLowerCase() === BOOTSTRAP_MANAGER_EMAIL.toLowerCase();

    const newProfile = {
      uid: firebaseUser.uid,
      displayName: clampText(firebaseUser.displayName || firebaseUser.email?.split('@')[0], 120, 'Warehouse Staff'),
      email: clampText(firebaseUser.email, 254, ''),
      role: isBootstrap ? 'MANAGER' : 'OPERATOR',
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    await setDoc(userRef, newProfile);
    const createdSnap = await getDoc(userRef);
    return { id: createdSnap.id, ...createdSnap.data() };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

export async function seedInitialWorkspaceIfEmpty(managerProfile) {
  if (!managerProfile || managerProfile.role !== 'MANAGER') return false;
  if (initialSeedPromise) return initialSeedPromise;

  initialSeedPromise = (async () => {
    try {
      const refsQuery = query(collection(db, 'references'), where('warehouseId', '==', WAREHOUSE_ID));
      const [existingRefs, thresholdSnap, notifSettingSnap] = await Promise.all([
        getDocs(refsQuery),
        getDoc(doc(db, 'settings', 'thresholds')),
        getDoc(doc(db, 'settings', 'notifications')),
      ]);

      const batch = writeBatch(db);
      let hasWrites = false;

      const existingById = new Map();
      const existingNames = new Set();
      existingRefs.forEach((d) => {
        const data = d.data();
        existingById.set(d.id, data);
        if (typeof data.name === 'string') {
          existingNames.add(data.name.trim().toUpperCase());
        }
      });

      for (const item of INITIAL_REFERENCES) {
        const existing = existingById.get(item.id);
        if (!existing) {
          if (!existingNames.has(item.name.toUpperCase())) {
            batch.set(doc(db, 'references', item.id), {
              code: item.code,
              name: item.name,
              active: true,
              warehouseId: WAREHOUSE_ID,
              createdBy: managerProfile.uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            hasWrites = true;
          }
        } else if (PLACEHOLDER_REF_PATTERN.test(String(existing.name || '').trim())) {
          batch.update(doc(db, 'references', item.id), {
            code: item.code,
            name: item.name,
            active: true,
            updatedAt: serverTimestamp(),
          });
          hasWrites = true;
        }
      }

      if (!thresholdSnap.exists()) {
        batch.set(doc(db, 'settings', 'thresholds'), {
          warningThresholdDays: 30,
          updatedBy: managerProfile.uid,
          updatedAt: serverTimestamp(),
        });
        hasWrites = true;
      }

      if (!notifSettingSnap.exists()) {
        batch.set(doc(db, 'settings', 'notifications'), {
          recipientEmail: clampText(managerProfile.email, 254, ''),
          notificationsEnabled: false,
          scheduleHourUtc: 7,
          updatedBy: managerProfile.uid,
          updatedAt: serverTimestamp(),
        });
        hasWrites = true;
      }

      if (hasWrites) {
        await batch.commit();
        return true;
      }
      return false;
    } catch (error) {
      initialSeedPromise = null;
      handleFirestoreError(error, OperationType.WRITE, 'references');
    }
  })();

  return initialSeedPromise;
}

export function subscribeReferences(onData, onError) {
  const path = 'references';
  const q = query(collection(db, path), where('warehouseId', '==', WAREHOUSE_ID));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // Error surfaced via onError callback
      }
    }
  );
}

export function subscribeReferenceCounters(onData, onError) {
  const path = 'referenceCounters';
  const q = query(collection(db, path), where('warehouseId', '==', WAREHOUSE_ID));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // Error surfaced via onError callback
      }
    }
  );
}

export function subscribeBottles(onData, onError) {
  const path = 'bottles';
  const q = query(collection(db, path), where('warehouseId', '==', WAREHOUSE_ID));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => {
          const refCmp = String(a.referenceId || '').localeCompare(String(b.referenceId || ''));
          if (refCmp !== 0) return refCmp;
          return (a.sequenceNumber || 0) - (b.sequenceNumber || 0);
        });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // Error surfaced via onError callback
      }
    }
  );
}

export function subscribeMovements(userProfile, onData, onError) {
  const path = 'movements';
  const q = query(collection(db, path), where('warehouseId', '==', WAREHOUSE_ID));

  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => {
          const aTime = a.createdAt?.toMillis?.() ?? 0;
          const bTime = b.createdAt?.toMillis?.() ?? 0;
          if (bTime !== aTime) return bTime - aTime;
          return String(b.bottleId || b.movementCode || '').localeCompare(
            String(a.bottleId || a.movementCode || ''),
            undefined,
            { numeric: true }
          );
        });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // Error surfaced via onError callback
      }
    }
  );
}

export function subscribeStockAudits(onData, onError) {
  const path = 'stockAudits';
  const q = query(collection(db, path), where('warehouseId', '==', WAREHOUSE_ID));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => {
          const aTime = a.createdAt?.toMillis?.() ?? 0;
          const bTime = b.createdAt?.toMillis?.() ?? 0;
          if (bTime !== aTime) return bTime - aTime;
          return String(b.id || '').localeCompare(String(a.id || ''), undefined, { numeric: true });
        });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // Error surfaced via onError callback
      }
    }
  );
}

export function subscribeStockAdjustments(onData, onError) {
  const path = 'stockAdjustments';
  const q = query(collection(db, path), where('warehouseId', '==', WAREHOUSE_ID));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => {
          const aTime = a.createdAt?.toMillis?.() ?? 0;
          const bTime = b.createdAt?.toMillis?.() ?? 0;
          if (bTime !== aTime) return bTime - aTime;
          return String(b.id || '').localeCompare(String(a.id || ''), undefined, { numeric: true });
        });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // Error surfaced via onError callback
      }
    }
  );
}

export function subscribeThresholds(onData, onError) {
  const path = 'settings/thresholds';
  return onSnapshot(
    doc(db, 'settings', 'thresholds'),
    (snap) => {
      onData(snap.exists() ? snap.data() : { warningThresholdDays: 30 });
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch {
        // Handled by caller
      }
    }
  );
}

export function subscribeNotificationSettings(onData, onError) {
  const path = 'settings/notifications';
  return onSnapshot(
    doc(db, 'settings', 'notifications'),
    (snap) => {
      onData(
        snap.exists()
          ? snap.data()
          : { recipientEmail: '', notificationsEnabled: false, scheduleHourUtc: 7 }
      );
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch {
        // Handled by caller
      }
    }
  );
}

export function subscribeAutomationStatus(onData, onError) {
  const path = 'settings/automation';
  return onSnapshot(
    doc(db, 'settings', 'automation'),
    (snap) => {
      onData(snap.exists() ? snap.data() : null);
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch {
        // Handled by caller
      }
    }
  );
}

export function subscribeNotifications(onData, onError) {
  const path = 'notifications';
  const q = query(collection(db, path), where('warehouseId', '==', WAREHOUSE_ID));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => {
          const aTime = a.sentAt?.toMillis?.() ?? 0;
          const bTime = b.sentAt?.toMillis?.() ?? 0;
          return bTime - aTime;
        });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // Handled by caller
      }
    }
  );
}

export function subscribeUsers(onData, onError) {
  const path = 'users';
  const q = query(collection(db, path), where('role', 'in', ['MANAGER', 'OPERATOR']));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName));
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // Handled by caller
      }
    }
  );
}

/**
 * Registers individual incoming physical bottles atomically in Firestore transactions.
 * Generates permanent sequential IDs per reference (A-1..A-100, B-1..B-100, ...) using
 * referenceCounters/{referenceId} for race-free concurrency.
 */
export async function registerIncomingBottles({
  reference,
  quantity,
  receivingDate,
  productionDate,
  expirationDate,
  userProfile,
}) {
  const qty = Number(quantity);
  if (!reference || !reference.id || !reference.active) {
    throw new Error('Select an active reference before registering incoming bottles.');
  }
  if (!Number.isInteger(qty) || qty <= 0 || qty > 5000) {
    throw new Error('Quantity received must be a whole number between 1 and 5,000.');
  }
  if (
    !isValidCalendarDate(receivingDate) ||
    !isValidCalendarDate(productionDate) ||
    !isValidCalendarDate(expirationDate)
  ) {
    throw new Error('Production, receiving, and expiration dates must be valid calendar dates.');
  }
  if (expirationDate <= productionDate) {
    throw new Error('Expiration date must be strictly after production date.');
  }
  if (receivingDate < productionDate) {
    throw new Error('Receiving date cannot be earlier than production date.');
  }

  const operatorName = clampText(userProfile.displayName, 120, 'Warehouse Staff');

  const adapter = {
    async getReference(tx, refId) {
      const snap = await tx.get(doc(db, 'references', refId));
      return snap.exists() ? { id: snap.id, ...snap.data() } : null;
    },
    async getCounter(tx, refId) {
      const snap = await tx.get(doc(db, 'referenceCounters', refId));
      return snap.exists() ? snap.data() : null;
    },
    setCounter(tx, refId, data, isCreate) {
      const counterRef = doc(db, 'referenceCounters', refId);
      if (isCreate) {
        tx.set(counterRef, data);
      } else {
        tx.update(counterRef, {
          lastSequence: data.lastSequence,
          version: data.version,
          updatedAt: data.updatedAt,
        });
      }
    },
    setBottle(tx, bottleDocId, data) {
      tx.set(doc(db, 'bottles', bottleDocId), data);
    },
    setMovement(tx, movementId, data) {
      tx.set(doc(db, 'movements', movementId), data);
    },
    makeTimestamp() {
      return serverTimestamp();
    },
    makeExpirationTimestamp(dateStr) {
      return dateStrToEndOfDayTimestamp(dateStr);
    },
    makeMovementCode(type) {
      return generateMovementCode(type);
    },
  };

  const allCreated = [];
  let remaining = qty;

  try {
    while (remaining > 0) {
      const chunkQty = Math.min(remaining, MAX_BOTTLES_PER_TX);
      const chunkResult = await runTransaction(db, async (tx) => {
        return executeIncomingBottlesInTransaction(tx, adapter, {
          referenceId: reference.id,
          quantity: chunkQty,
          receivingDate,
          productionDate,
          expirationDate,
          operatorId: userProfile.uid,
          operatorName,
          warehouseId: WAREHOUSE_ID,
        });
      });
      allCreated.push(...chunkResult.bottles);
      remaining -= chunkQty;
    }

    return {
      referenceId: reference.id,
      referenceName: reference.name,
      quantity: allCreated.length,
      startBottleId: allCreated[0]?.bottleId || '',
      endBottleId: allCreated[allCreated.length - 1]?.bottleId || '',
      bottles: allCreated,
    };
  } catch (error) {
    if (error instanceof Error && !error.code && !error.message.includes('Missing or insufficient permissions')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.CREATE, `bottles/${reference.id}`);
  }
}

/**
 * Fetches live IN_STOCK bottles for a reference directly from Firestore and computes
 * the exact Strict FEFO selection (never relying on stale React state).
 */
async function fetchLiveReferenceInStockBottles(referenceId) {
  const [counterSnap, bottlesSnap] = await Promise.all([
    getDoc(doc(db, 'referenceCounters', referenceId)),
    getDocs(query(collection(db, 'bottles'), where('warehouseId', '==', WAREHOUSE_ID))),
  ]);

  const counterVersion = counterSnap.exists() ? counterSnap.data().version : 0;
  const liveBottles = bottlesSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((b) => b.referenceId === referenceId && b.status === BOTTLE_STATUS.IN_STOCK);

  return { counterVersion, liveBottles };
}

/**
 * Queries Firestore live to preview the exact Bottle IDs that Strict FEFO will consume.
 */
export async function previewStrictFefoConsumption({ referenceId, quantity }) {
  const { liveBottles } = await fetchLiveReferenceInStockBottles(referenceId);
  return selectStrictFefoBottles(liveBottles, referenceId, quantity, getTodayDateStr());
}

/**
 * Executes Strict FEFO bottle consumption atomically in Firestore transactions.
 * Re-reads counter version and live bottle documents inside the transaction so:
 * - React UI calculations are NEVER trusted
 * - Concurrent consumption requests serialize cleanly with zero double consumption
 * - Earlier-expiring bottles can NEVER be skipped
 * - Expired, blocked, or cross-reference bottles are strictly rejected
 */
export async function executeStrictFefoConsumption({
  referenceId,
  quantity,
  consumptionDate,
  userProfile,
}) {
  const qty = Number(quantity);
  if (!referenceId) {
    throw new Error('Select a reference before consuming bottles.');
  }
  if (!Number.isInteger(qty) || qty <= 0 || qty > 5000) {
    throw new Error('Quantity to consume must be a whole number between 1 and 5,000.');
  }
  if (!isValidCalendarDate(consumptionDate)) {
    throw new Error('Consumption date must be a valid calendar date.');
  }

  const operatorName = clampText(userProfile.displayName, 120, 'Warehouse Staff');
  const allConsumed = [];
  let remaining = qty;

  try {
    while (remaining > 0) {
      const chunkQty = Math.min(remaining, MAX_BOTTLES_PER_TX);
      let chunkResult = null;

      for (let attempt = 0; attempt < MAX_CONFLICT_RETRIES; attempt += 1) {
        const { counterVersion: preQueryVersion, liveBottles: preQueryBottles } =
          await fetchLiveReferenceInStockBottles(referenceId);

        const todayStr = getTodayDateStr();

        // Pre-verify availability before opening transaction
        selectStrictFefoBottles(preQueryBottles, referenceId, chunkQty, todayStr);

        const adapter = {
          async getCounter(tx, refId) {
            const snap = await tx.get(doc(db, 'referenceCounters', refId));
            return snap.exists() ? snap.data() : null;
          },
          async getLiveInStockBottlesForReference(tx, refId, txCounterVersion) {
            if (txCounterVersion !== preQueryVersion) {
              const conflictErr = new Error('CONCURRENT_INVENTORY_CHANGE');
              conflictErr.isRetryableConflict = true;
              throw conflictErr;
            }
            // Re-read the candidate bottles inside the transaction to guarantee server-side freshness
            const sortedCandidates = selectStrictFefoBottles(
              preQueryBottles,
              refId,
              chunkQty,
              todayStr
            ).selected;

            const verified = [];
            for (const cand of sortedCandidates) {
              const snap = await tx.get(doc(db, 'bottles', cand.id));
              if (!snap.exists()) {
                const conflictErr = new Error('CONCURRENT_INVENTORY_CHANGE');
                conflictErr.isRetryableConflict = true;
                throw conflictErr;
              }
              const data = { id: snap.id, ...snap.data() };
              if (data.status !== BOTTLE_STATUS.IN_STOCK || data.referenceId !== refId) {
                const conflictErr = new Error('CONCURRENT_INVENTORY_CHANGE');
                conflictErr.isRetryableConflict = true;
                throw conflictErr;
              }
              verified.push(data);
            }
            return verified;
          },
          setCounter(tx, refId, data) {
            tx.update(doc(db, 'referenceCounters', refId), {
              lastSequence: data.lastSequence,
              version: data.version,
              updatedAt: data.updatedAt,
            });
          },
          updateBottleConsumed(tx, bottleDocId, patch) {
            tx.update(doc(db, 'bottles', bottleDocId), patch);
          },
          setMovement(tx, movementId, data) {
            tx.set(doc(db, 'movements', movementId), data);
          },
          makeTimestamp() {
            return serverTimestamp();
          },
          makeMovementCode(type) {
            return generateMovementCode(type);
          },
        };

        try {
          chunkResult = await runTransaction(db, async (tx) => {
            return executeStrictFefoConsumptionInTransaction(tx, adapter, {
              referenceId,
              quantity: chunkQty,
              consumptionDate,
              operatorId: userProfile.uid,
              operatorName,
              todayStr,
              warehouseId: WAREHOUSE_ID,
            });
          });
          break;
        } catch (err) {
          if (err && err.isRetryableConflict && attempt < MAX_CONFLICT_RETRIES - 1) {
            continue;
          }
          throw err;
        }
      }

      if (!chunkResult) {
        throw new Error('Inventory changed concurrently. Please retry the consumption operation.');
      }

      allConsumed.push(...chunkResult.consumedBottles);
      remaining -= chunkQty;
    }

    return {
      referenceId,
      quantity: allConsumed.length,
      consumptionDate,
      consumedBottles: allConsumed,
    };
  } catch (error) {
    if (error instanceof Error && !error.code && !error.message.includes('Missing or insufficient permissions')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `bottles/${referenceId}`);
  }
}

/**
 * Creates a reusable Firestore transaction adapter for Manager bottle edits, voids, and corrections.
 */
function buildManagerAuditAdapter(existingBottlesInTargetRef = new Set()) {
  return {
    async getReference(tx, refId) {
      const snap = await tx.get(doc(db, 'references', refId));
      return snap.exists() ? { id: snap.id, ...snap.data() } : null;
    },
    async getCounter(tx, refId) {
      const snap = await tx.get(doc(db, 'referenceCounters', refId));
      return snap.exists() ? snap.data() : null;
    },
    async getBottle(tx, bottleDocId) {
      const snap = await tx.get(doc(db, 'bottles', bottleDocId));
      return snap.exists() ? { id: snap.id, ...snap.data() } : null;
    },
    async hasBottleIdInReference(tx, targetRefId, bottleId, excludeDocId) {
      if (existingBottlesInTargetRef.has(bottleId)) return true;
      const directId = makeBottleDocId(targetRefId, bottleId);
      if (directId !== excludeDocId) {
        const directSnap = await tx.get(doc(db, 'bottles', directId));
        if (directSnap.exists()) return true;
      }
      return false;
    },
    setCounter(tx, refId, data, isCreate) {
      const counterRef = doc(db, 'referenceCounters', refId);
      if (isCreate) {
        tx.set(counterRef, data);
      } else {
        tx.update(counterRef, {
          lastSequence: data.lastSequence,
          version: data.version,
          updatedAt: data.updatedAt,
        });
      }
    },
    updateBottle(tx, bottleDocId, patch) {
      tx.update(doc(db, 'bottles', bottleDocId), patch);
    },
    setStockAudit(tx, auditId, data) {
      tx.set(doc(db, 'stockAudits', auditId), data);
    },
    makeTimestamp() {
      return serverTimestamp();
    },
    makeExpirationTimestamp(dateStr) {
      return dateStrToEndOfDayTimestamp(dateStr);
    },
    makeAuditCode(actionType) {
      return generateAuditCode(actionType);
    },
  };
}

/**
 * Manager-only atomic bottle edit.
 * Preserves permanent Bottle ID and incoming movement history while updating dates/reference
 * and recording an immutable StockAudit document.
 */
export async function editBottle({
  bottleDocId,
  referenceId,
  productionDate,
  receivingDate,
  expirationDate,
  reason,
  userProfile,
  allowCustomExpiration = true,
  explicitReferenceChangeConfirmed = false,
}) {
  assertManagerAuthorized(userProfile);

  const existingBottlesInTargetRef = new Set();
  if (referenceId) {
    const bottlesSnap = await getDocs(
      query(collection(db, 'bottles'), where('warehouseId', '==', WAREHOUSE_ID))
    );
    bottlesSnap.docs.forEach((d) => {
      if (d.id !== bottleDocId) {
        const data = d.data();
        if (data.referenceId === referenceId && data.bottleId) {
          existingBottlesInTargetRef.add(data.bottleId);
        }
      }
    });
  }

  const adapter = buildManagerAuditAdapter(existingBottlesInTargetRef);

  try {
    return await runTransaction(db, async (tx) => {
      return executeEditBottleInTransaction(tx, adapter, {
        bottleDocId,
        referenceId,
        productionDate,
        receivingDate,
        expirationDate,
        reason,
        actor: userProfile,
        allowCustomExpiration,
        explicitReferenceChangeConfirmed,
        warehouseId: WAREHOUSE_ID,
      });
    });
  } catch (error) {
    if (error instanceof Error && !error.code && !error.message.includes('Missing or insufficient permissions')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `bottles/${bottleDocId}`);
  }
}

/**
 * Manager-only atomic bottle void operation (soft-delete).
 * Never deletes the bottle document or its incoming movement from Firestore.
 */
export async function voidBottle({ bottleDocId, reason, userProfile }) {
  assertManagerAuthorized(userProfile);
  const adapter = buildManagerAuditAdapter();

  try {
    return await runTransaction(db, async (tx) => {
      return executeVoidBottleInTransaction(tx, adapter, {
        bottleDocId,
        reason,
        actor: userProfile,
        warehouseId: WAREHOUSE_ID,
      });
    });
  } catch (error) {
    if (error instanceof Error && !error.code && !error.message.includes('Missing or insufficient permissions')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `bottles/${bottleDocId}`);
  }
}

/**
 * Manager-only controlled stock adjustment workflow.
 * Processes affected bottles atomically in transaction chunks and writes immutable StockAudit records.
 */
export async function executeStockCorrection({
  referenceId,
  bottleDocIds,
  correctionSubType,
  newDates = null,
  reason,
  userProfile,
  allowCustomExpiration = true,
}) {
  assertManagerAuthorized(userProfile);
  if (!Array.isArray(bottleDocIds) || bottleDocIds.length === 0) {
    throw new Error('Select at least one bottle for stock correction.');
  }

  const adapter = buildManagerAuditAdapter();
  const allUpdatedBottles = [];
  const allAudits = [];

  try {
    for (let i = 0; i < bottleDocIds.length; i += MAX_CORRECTION_BOTTLES_PER_TX) {
      const chunkIds = bottleDocIds.slice(i, i + MAX_CORRECTION_BOTTLES_PER_TX);
      const chunkRes = await runTransaction(db, async (tx) => {
        return executeStockCorrectionInTransaction(tx, adapter, {
          referenceId,
          bottleDocIds: chunkIds,
          correctionSubType,
          newDates,
          reason,
          actor: userProfile,
          allowCustomExpiration,
          warehouseId: WAREHOUSE_ID,
        });
      });
      allUpdatedBottles.push(...chunkRes.updatedBottles);
      allAudits.push(...chunkRes.audits);
    }

    return {
      referenceId,
      correctionSubType,
      updatedBottles: allUpdatedBottles,
      audits: allAudits,
    };
  } catch (error) {
    if (error instanceof Error && !error.code && !error.message.includes('Missing or insufficient permissions')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `bottles/${referenceId}`);
  }
}

/**
 * Manager-only quarantine toggle: switches an individual bottle between IN_STOCK and BLOCKED
 * through the audited stock correction transaction workflow.
 */
export async function setBottleBlockedStatus(bottleDocId, blocked, userProfile, reason = '') {
  assertManagerAuthorized(userProfile);
  const bottleSnap = await getDoc(doc(db, 'bottles', bottleDocId));
  if (!bottleSnap.exists()) {
    throw new Error(`Bottle ${bottleDocId} does not exist.`);
  }
  const bottle = bottleSnap.data();
  const cleanReason =
    String(reason || '').trim() ||
    (blocked ? 'Quarantined / blocked by Manager' : 'Released from quarantine by Manager');

  return executeStockCorrection({
    referenceId: bottle.referenceId,
    bottleDocIds: [bottleDocId],
    correctionSubType: blocked
      ? CORRECTION_SUBTYPE.BLOCK_ADJUSTMENT
      : CORRECTION_SUBTYPE.UNBLOCK_ADJUSTMENT,
    reason: cleanReason,
    userProfile,
  });
}

/**
 * Manager-only atomic Stock Quantity Adjustment.
 * Always reconciles stock by creating individual sequential IN_STOCK bottles (+ADJUSTMENT_IN)
 * or voiding exact existing IN_STOCK bottles (+ADJUSTMENT_OUT) inside a single atomic Firestore
 * transaction paired with an immutable /stockAdjustments/{adjustmentId} audit record.
 */
export async function executeStockQuantityAdjustment({
  referenceId,
  newQuantity,
  reason,
  productionDate = null,
  receivingDate = null,
  expirationDate = null,
  allowCustomExpiration = false,
  selectedBottleDocIds = null,
  expectedCurrentQuantity = null,
  userProfile,
}) {
  assertManagerAuthorized(userProfile);

  const targetQty = Number(newQuantity);
  if (!referenceId) {
    throw new Error('Select a material reference before adjusting stock.');
  }
  if (!Number.isInteger(targetQty) || targetQty < 0) {
    throw new Error('New quantity must be a whole number greater than or equal to 0.');
  }

  const todayStr = getTodayDateStr();

  try {
    for (let attempt = 0; attempt < MAX_CONFLICT_RETRIES; attempt += 1) {
      const { counterVersion: preQueryVersion, liveBottles: preQueryBottles } =
        await fetchLiveReferenceInStockBottles(referenceId);

      const adapter = {
        async getReference(tx, refId) {
          const snap = await tx.get(doc(db, 'references', refId));
          return snap.exists() ? { id: snap.id, ...snap.data() } : null;
        },
        async getCounter(tx, refId) {
          const snap = await tx.get(doc(db, 'referenceCounters', refId));
          return snap.exists() ? snap.data() : null;
        },
        async getLiveInStockBottlesForReference(tx, refId, txCounterVersion) {
          if (txCounterVersion !== preQueryVersion) {
            const conflictErr = new Error('CONCURRENT_INVENTORY_CHANGE');
            conflictErr.isRetryableConflict = true;
            throw conflictErr;
          }

          // Re-verify bottles that will be touched on a downward adjustment directly inside the tx
          const liveEligiblePre = getEligibleFefoBottles(preQueryBottles, refId, todayStr);
          if (targetQty < liveEligiblePre.length) {
            const removeCount = liveEligiblePre.length - targetQty;
            const targetIds =
              Array.isArray(selectedBottleDocIds) && selectedBottleDocIds.length > 0
                ? selectedBottleDocIds
                : selectBottlesForStockDecrease(liveEligiblePre, refId, removeCount, todayStr)
                    .selected.map((b) => b.id);

            const refreshedById = new Map(liveEligiblePre.map((b) => [b.id, b]));
            for (const docId of targetIds) {
              const snap = await tx.get(doc(db, 'bottles', docId));
              if (!snap.exists()) {
                const conflictErr = new Error('CONCURRENT_INVENTORY_CHANGE');
                conflictErr.isRetryableConflict = true;
                throw conflictErr;
              }
              const fresh = { id: snap.id, ...snap.data() };
              if (fresh.status !== BOTTLE_STATUS.IN_STOCK || fresh.referenceId !== refId) {
                const conflictErr = new Error('CONCURRENT_INVENTORY_CHANGE');
                conflictErr.isRetryableConflict = true;
                throw conflictErr;
              }
              refreshedById.set(docId, fresh);
            }
            return Array.from(refreshedById.values());
          }

          return liveEligiblePre;
        },
        setCounter(tx, refId, data, isCreate) {
          const counterRef = doc(db, 'referenceCounters', refId);
          if (isCreate) {
            tx.set(counterRef, data);
          } else {
            tx.update(counterRef, {
              lastSequence: data.lastSequence,
              version: data.version,
              updatedAt: data.updatedAt,
            });
          }
        },
        setBottle(tx, bottleDocId, data) {
          tx.set(doc(db, 'bottles', bottleDocId), data);
        },
        updateBottle(tx, bottleDocId, patch) {
          tx.update(doc(db, 'bottles', bottleDocId), patch);
        },
        setMovement(tx, movementId, data) {
          tx.set(doc(db, 'movements', movementId), data);
        },
        setStockAdjustment(tx, adjustmentId, data) {
          tx.set(doc(db, 'stockAdjustments', adjustmentId), data);
        },
        makeTimestamp() {
          return serverTimestamp();
        },
        makeExpirationTimestamp(dateStr) {
          return dateStrToEndOfDayTimestamp(dateStr);
        },
        makeMovementCode(type) {
          return generateMovementCode(type);
        },
        makeAdjustmentCode() {
          return generateAdjustmentCode();
        },
      };

      try {
        return await runTransaction(db, async (tx) => {
          return executeStockQuantityAdjustmentInTransaction(tx, adapter, {
            referenceId,
            newQuantity: targetQty,
            reason,
            actor: userProfile,
            productionDate,
            receivingDate,
            expirationDate,
            allowCustomExpiration,
            selectedBottleDocIds,
            expectedCurrentQuantity,
            todayStr,
            warehouseId: WAREHOUSE_ID,
          });
        });
      } catch (err) {
        if (err && err.isRetryableConflict && attempt < MAX_CONFLICT_RETRIES - 1) {
          continue;
        }
        throw err;
      }
    }

    throw new Error('Inventory changed concurrently. Please review current stock and try again.');
  } catch (error) {
    if (error instanceof Error && !error.code && !error.message.includes('Missing or insufficient permissions')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `stockAdjustments/${referenceId}`);
  }
}

export async function createReference({ code, name, managerUid, userProfile = null }) {
  if (userProfile) {
    assertManagerAuthorized(userProfile);
  }
  const cleanCode = clampText(code, 32, '').toUpperCase();
  const cleanName = clampText(name, 80, '');

  if (cleanCode.length < 2 || !CODE_PATTERN.test(cleanCode)) {
    throw new Error('Reference code must be 2–32 characters using uppercase letters, digits, or hyphens.');
  }
  if (!cleanName) {
    throw new Error('Reference name is required.');
  }

  const refRef = doc(collection(db, 'references'));
  try {
    await setDoc(refRef, {
      code: cleanCode,
      name: cleanName,
      active: true,
      warehouseId: WAREHOUSE_ID,
      createdBy: managerUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return refRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `references/${refRef.id}`);
  }
}

export async function updateReference(refId, { code, name, active, userProfile = null }) {
  if (userProfile) {
    assertManagerAuthorized(userProfile);
  }
  const cleanCode = clampText(code, 32, '').toUpperCase();
  const cleanName = clampText(name, 80, '');

  if (cleanCode.length < 2 || !CODE_PATTERN.test(cleanCode)) {
    throw new Error('Reference code must be 2–32 characters using uppercase letters, digits, or hyphens.');
  }
  if (!cleanName) {
    throw new Error('Reference name is required.');
  }

  const path = `references/${refId}`;
  try {
    await updateDoc(doc(db, 'references', refId), {
      code: cleanCode,
      name: cleanName,
      active: Boolean(active),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateThresholdSetting(warningThresholdDays, managerUid) {
  const days = Number(warningThresholdDays);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    throw new Error('Warning threshold must be a whole number between 1 and 365 days.');
  }

  const path = 'settings/thresholds';
  try {
    await setDoc(doc(db, 'settings', 'thresholds'), {
      warningThresholdDays: days,
      updatedBy: managerUid,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateNotificationSetting({ recipientEmail, notificationsEnabled, scheduleHourUtc }, managerUid) {
  const cleanEmail = clampText(recipientEmail, 254, '');
  const hour = Number(scheduleHourUtc);

  if (notificationsEnabled && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('Enter a valid recipient email address before enabling alerts.');
  }
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new Error('Scheduled check hour (UTC) must be between 0 and 23.');
  }

  const path = 'settings/notifications';
  try {
    await setDoc(doc(db, 'settings', 'notifications'), {
      recipientEmail: cleanEmail,
      notificationsEnabled: Boolean(notificationsEnabled),
      scheduleHourUtc: hour,
      updatedBy: managerUid,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateUserRoleAndStatus(targetUid, { displayName, role, active }) {
  if (!['MANAGER', 'OPERATOR'].includes(role)) {
    throw new Error('Invalid role.');
  }

  const path = `users/${targetUid}`;
  try {
    await updateDoc(doc(db, 'users', targetUid), {
      displayName: clampText(displayName, 120, 'Warehouse Staff'),
      role,
      active: Boolean(active),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

const MAX_DELETE_BATCH_SIZE = 400;

/**
 * Manager-only removal of selected movement history records.
 * Deletes ONLY documents in the `movements` collection — never modifies `bottles`,
 * `referenceCounters`, available stock quantities, or FEFO order.
 */
export async function deleteMovementRecords({ movementIds, userProfile }) {
  assertManagerAuthorized(userProfile);

  const uniqueIds = Array.from(
    new Set(
      (Array.isArray(movementIds) ? movementIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    )
  );

  if (uniqueIds.length === 0) {
    throw new Error('Select at least one movement record to remove.');
  }

  try {
    for (let i = 0; i < uniqueIds.length; i += MAX_DELETE_BATCH_SIZE) {
      const chunk = uniqueIds.slice(i, i + MAX_DELETE_BATCH_SIZE);
      const batch = writeBatch(db);
      for (const id of chunk) {
        batch.delete(doc(db, 'movements', id));
      }
      await batch.commit();
    }
    return { deletedCount: uniqueIds.length };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'movements');
  }
}

/**
 * Manager-only removal of selected stock adjustment history records.
 * Deletes ONLY documents in the `stockAdjustments` collection — never modifies `bottles`,
 * `referenceCounters`, available stock quantities, or FEFO order.
 */
export async function deleteStockAdjustmentRecords({ adjustmentIds, userProfile }) {
  assertManagerAuthorized(userProfile);

  const uniqueIds = Array.from(
    new Set(
      (Array.isArray(adjustmentIds) ? adjustmentIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    )
  );

  if (uniqueIds.length === 0) {
    throw new Error('Select at least one adjustment record to remove.');
  }

  try {
    for (let i = 0; i < uniqueIds.length; i += MAX_DELETE_BATCH_SIZE) {
      const chunk = uniqueIds.slice(i, i + MAX_DELETE_BATCH_SIZE);
      const batch = writeBatch(db);
      for (const id of chunk) {
        batch.delete(doc(db, 'stockAdjustments', id));
      }
      await batch.commit();
    }
    return { deletedCount: uniqueIds.length };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'stockAdjustments');
  }
}
