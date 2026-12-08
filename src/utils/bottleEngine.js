import { compareBottleIds, generateSequenceBottleIds, makeBottleDocId } from './bottleIds.js';
import { addCalendarMonths, diffCalendarDays, getTodayDateStr, isValidCalendarDate } from './dates.js';

export const BOTTLE_STATUS = {
  IN_STOCK: 'IN_STOCK',
  CONSUMED: 'CONSUMED',
  EXPIRED: 'EXPIRED',
  BLOCKED: 'BLOCKED',
  VOIDED: 'VOIDED',
};

export const AUDIT_ACTION = {
  EDIT_BOTTLE: 'EDIT_BOTTLE',
  VOID_BOTTLE: 'VOID_BOTTLE',
  STOCK_CORRECTION: 'STOCK_CORRECTION',
};

export const CORRECTION_SUBTYPE = {
  DATE_CORRECTION: 'DATE_CORRECTION',
  REFERENCE_TRANSFER: 'REFERENCE_TRANSFER',
  VOID_ADJUSTMENT: 'VOID_ADJUSTMENT',
  CONSUMPTION_REVERSAL: 'CONSUMPTION_REVERSAL',
  BLOCK_ADJUSTMENT: 'BLOCK_ADJUSTMENT',
  UNBLOCK_ADJUSTMENT: 'UNBLOCK_ADJUSTMENT',
};

export const ADJUSTMENT_DIRECTION = {
  INCREASE: 'INCREASE',
  DECREASE: 'DECREASE',
};

export const MAX_ADJUSTMENT_DELTA = 150;

/**
 * Enforces Manager-only authorization at the backend/engine layer.
 * Throws a permission-denied error if invoked by an Operator or unauthenticated caller.
 */
export function assertManagerAuthorized(actor) {
  if (
    !actor ||
    typeof actor.uid !== 'string' ||
    !actor.uid.trim() ||
    actor.active === false ||
    actor.role !== 'MANAGER'
  ) {
    const err = new Error(
      'PERMISSION_DENIED: Manager authorization is required for stock editing, voiding, and corrections.'
    );
    err.code = 'permission-denied';
    throw err;
  }
}

/**
 * Builds the strict 7-field snapshot required by StockAudit schema and Firestore security rules.
 */
export function buildBottleAuditSnapshot(bottle) {
  return {
    referenceId: String(bottle.referenceId || ''),
    referenceName: String(bottle.referenceName || ''),
    productionDate: String(bottle.productionDate || ''),
    receivingDate: String(bottle.receivingDate || ''),
    expirationDate: String(bottle.expirationDate || ''),
    status: String(bottle.status || BOTTLE_STATUS.IN_STOCK),
    outgoingDate: String(bottle.outgoingDate || ''),
  };
}

/**
 * Computes the effective real-time status of an individual bottle.
 * Stored VOIDED, CONSUMED, and BLOCKED statuses take precedence; an IN_STOCK bottle whose
 * expirationDate has passed is immediately treated as EXPIRED.
 */
export function computeBottleEffectiveStatus(bottle, todayStr = getTodayDateStr(), warningThresholdDays = 30) {
  const daysRemaining = diffCalendarDays(bottle.expirationDate, todayStr);

  if (bottle.status === BOTTLE_STATUS.VOIDED) {
    return {
      effectiveStatus: BOTTLE_STATUS.VOIDED,
      daysRemaining,
      isNearExpiration: false,
      isEligibleForFefo: false,
    };
  }

  if (bottle.status === BOTTLE_STATUS.CONSUMED) {
    return {
      effectiveStatus: BOTTLE_STATUS.CONSUMED,
      daysRemaining,
      isNearExpiration: false,
      isEligibleForFefo: false,
    };
  }

  if (bottle.status === BOTTLE_STATUS.BLOCKED) {
    return {
      effectiveStatus: BOTTLE_STATUS.BLOCKED,
      daysRemaining,
      isNearExpiration: false,
      isEligibleForFefo: false,
    };
  }

  if (bottle.status === BOTTLE_STATUS.EXPIRED || (daysRemaining !== null && daysRemaining < 0)) {
    return {
      effectiveStatus: BOTTLE_STATUS.EXPIRED,
      daysRemaining,
      isNearExpiration: false,
      isEligibleForFefo: false,
    };
  }

  const isNearExpiration = daysRemaining !== null && daysRemaining >= 0 && daysRemaining <= warningThresholdDays;

  return {
    effectiveStatus: BOTTLE_STATUS.IN_STOCK,
    daysRemaining,
    isNearExpiration,
    isEligibleForFefo: true,
  };
}

/**
 * Strict FEFO comparator:
 * 1. Earliest expiration date (YYYY-MM-DD ascending)
 * 2. Earliest receiving date when expiration dates are identical (YYYY-MM-DD ascending)
 * 3. Bottle ID natural order as final deterministic tie-breaker (A-1 < A-2 < ... < A-100 < B-1)
 */
export function compareFefoBottles(a, b) {
  const expDiff = String(a.expirationDate || '').localeCompare(String(b.expirationDate || ''));
  if (expDiff !== 0) return expDiff;

  const recDiff = String(a.receivingDate || '').localeCompare(String(b.receivingDate || ''));
  if (recDiff !== 0) return recDiff;

  if (Number.isInteger(a.sequenceNumber) && Number.isInteger(b.sequenceNumber)) {
    const seqDiff = a.sequenceNumber - b.sequenceNumber;
    if (seqDiff !== 0) return seqDiff;
  }

  return compareBottleIds(a.bottleId, b.bottleId);
}

/**
 * Filters eligible non-expired, non-voided, non-blocked IN_STOCK bottles for a single reference
 * and sorts strictly by FEFO.
 */
export function getEligibleFefoBottles(allBottles, referenceId, todayStr = getTodayDateStr()) {
  return allBottles
    .filter((b) => {
      if (!b || b.referenceId !== referenceId) return false;
      if (b.status !== BOTTLE_STATUS.IN_STOCK) return false;
      const days = diffCalendarDays(b.expirationDate, todayStr);
      if (days === null || days < 0) return false;
      return true;
    })
    .sort(compareFefoBottles);
}

/**
 * Selects the exact `quantity` bottles required by strict FEFO rules.
 * Throws if quantity is invalid or insufficient eligible non-expired stock exists.
 */
export function selectStrictFefoBottles(allBottles, referenceId, quantity, todayStr = getTodayDateStr()) {
  const qty = Number(quantity);
  if (!referenceId) {
    throw new Error('Reference is required.');
  }
  if (!Number.isInteger(qty) || qty <= 0) {
    throw new Error('Requested quantity must be a positive whole number.');
  }

  const eligible = getEligibleFefoBottles(allBottles, referenceId, todayStr);
  if (eligible.length < qty) {
    throw new Error(
      `Insufficient eligible non-expired stock. Requested ${qty}, but only ${eligible.length} bottle(s) available.`
    );
  }

  return {
    selected: eligible.slice(0, qty),
    eligibleCount: eligible.length,
    remainingEligibleAfter: eligible.length - qty,
  };
}

/**
 * Validates that a proposed list of bottle IDs strictly obeys FEFO, reference isolation,
 * non-expiration, non-voided, and no-skipping rules.
 */
export function validateStrictFefoSelection({
  allBottles,
  referenceId,
  requestedBottleDocIds,
  todayStr = getTodayDateStr(),
}) {
  if (!Array.isArray(requestedBottleDocIds) || requestedBottleDocIds.length === 0) {
    throw new Error('At least one bottle must be selected.');
  }

  const seen = new Set();
  const byDocId = new Map(allBottles.map((b) => [b.id, b]));

  for (const docId of requestedBottleDocIds) {
    if (seen.has(docId)) {
      throw new Error(`Duplicate bottle selection detected: ${docId}.`);
    }
    seen.add(docId);

    const bottle = byDocId.get(docId);
    if (!bottle) {
      throw new Error(`Bottle ${docId} does not exist.`);
    }
    if (bottle.referenceId !== referenceId) {
      throw new Error(
        `Cross-reference consumption blocked: bottle ${bottle.bottleId} does not belong to the selected reference.`
      );
    }
    if (bottle.status !== BOTTLE_STATUS.IN_STOCK) {
      throw new Error(
        `Bottle ${bottle.bottleId} is not available for consumption (current status: ${bottle.status}).`
      );
    }
    const days = diffCalendarDays(bottle.expirationDate, todayStr);
    if (days === null || days < 0) {
      throw new Error(
        `Expired bottle blocked: ${bottle.bottleId} expired on ${bottle.expirationDate}.`
      );
    }
  }

  const { selected: mandatoryFefo } = selectStrictFefoBottles(
    allBottles,
    referenceId,
    requestedBottleDocIds.length,
    todayStr
  );

  const mandatoryIds = new Set(mandatoryFefo.map((b) => b.id));
  for (const docId of requestedBottleDocIds) {
    if (!mandatoryIds.has(docId)) {
      const skipped = mandatoryFefo.find((m) => !seen.has(m.id));
      throw new Error(
        `Strict FEFO violation: cannot skip earlier-expiring bottle ${skipped?.bottleId || ''} (${skipped?.expirationDate || ''}).`
      );
    }
  }

  return mandatoryFefo;
}

/**
 * Pure atomic transaction core for incoming individual bottle registration.
 */
export async function executeIncomingBottlesInTransaction(tx, adapter, params) {
  const {
    referenceId,
    quantity,
    receivingDate,
    productionDate,
    expirationDate,
    operatorId,
    operatorName,
    warehouseId = 'main',
  } = params;

  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty <= 0) {
    throw new Error('Quantity received must be a positive whole number.');
  }
  if (
    !isValidCalendarDate(receivingDate) ||
    !isValidCalendarDate(productionDate) ||
    !isValidCalendarDate(expirationDate)
  ) {
    throw new Error('Receiving, production, and expiration dates must be valid calendar dates.');
  }
  if (expirationDate <= productionDate) {
    throw new Error('Expiration date must be strictly after production date.');
  }
  if (receivingDate < productionDate) {
    throw new Error('Receiving date cannot be earlier than production date.');
  }

  const ref = await adapter.getReference(tx, referenceId);
  if (!ref || ref.active !== true) {
    throw new Error('Selected reference does not exist or is inactive.');
  }

  const counter = await adapter.getCounter(tx, referenceId);
  const currentLastSeq = counter ? counter.lastSequence : 0;
  const currentVersion = counter ? counter.version : 0;

  const startSeq = currentLastSeq + 1;
  const endSeq = currentLastSeq + qty;
  const generated = generateSequenceBottleIds(startSeq, qty);
  const nowTs = adapter.makeTimestamp();
  const expTs = adapter.makeExpirationTimestamp(expirationDate);

  adapter.setCounter(
    tx,
    referenceId,
    {
      referenceId,
      lastSequence: endSeq,
      version: currentVersion + 1,
      warehouseId,
      updatedAt: nowTs,
    },
    !counter
  );

  const createdBottles = [];

  for (const { sequenceNumber, bottleId } of generated) {
    const bottleDocId = makeBottleDocId(referenceId, bottleId);
    const movementId = `in_${bottleDocId}`;
    const movementCode = adapter.makeMovementCode('INCOMING');

    const bottleData = {
      bottleId,
      sequenceNumber,
      referenceId,
      referenceName: ref.name,
      receivingDate,
      productionDate,
      expirationDate,
      expirationTimestamp: expTs,
      incomingMovementId: movementId,
      outgoingMovementId: '',
      outgoingDate: '',
      operatorId,
      operatorName,
      consumedByOperatorId: '',
      consumedByOperatorName: '',
      status: BOTTLE_STATUS.IN_STOCK,
      warehouseId,
      createdAt: nowTs,
      updatedAt: nowTs,
    };

    const movementData = {
      movementCode,
      type: 'INCOMING',
      referenceId,
      referenceName: ref.name,
      bottleDocId,
      bottleId,
      quantity: 1,
      movementDate: receivingDate,
      operatorId,
      operatorName,
      warehouseId,
      createdAt: nowTs,
    };

    adapter.setBottle(tx, bottleDocId, bottleData);
    adapter.setMovement(tx, movementId, movementData);

    createdBottles.push({
      id: bottleDocId,
      ...bottleData,
      incomingMovementCode: movementCode,
    });
  }

  return {
    referenceId,
    referenceName: ref.name,
    startBottleId: generated[0].bottleId,
    endBottleId: generated[generated.length - 1].bottleId,
    bottles: createdBottles,
  };
}

/**
 * Pure atomic transaction core for Strict FEFO consumption.
 */
export async function executeStrictFefoConsumptionInTransaction(tx, adapter, params) {
  const {
    referenceId,
    quantity,
    consumptionDate,
    operatorId,
    operatorName,
    todayStr = getTodayDateStr(),
    expectedBottleDocIds = null,
    warehouseId = 'main',
  } = params;

  const qty = Number(quantity);
  if (!referenceId) {
    throw new Error('Select a reference before consuming bottles.');
  }
  if (!Number.isInteger(qty) || qty <= 0) {
    throw new Error('Quantity to consume must be a positive whole number.');
  }
  if (!isValidCalendarDate(consumptionDate)) {
    throw new Error('Consumption date must be a valid calendar date.');
  }

  const counter = await adapter.getCounter(tx, referenceId);
  if (!counter || counter.lastSequence <= 0) {
    throw new Error('Insufficient eligible non-expired stock. No bottles exist for this reference.');
  }

  const liveBottles = await adapter.getLiveInStockBottlesForReference(tx, referenceId, counter.version);

  let chosen;
  if (Array.isArray(expectedBottleDocIds) && expectedBottleDocIds.length > 0) {
    if (expectedBottleDocIds.length !== qty) {
      throw new Error('Selected bottle count does not match requested quantity.');
    }
    chosen = validateStrictFefoSelection({
      allBottles: liveBottles,
      referenceId,
      requestedBottleDocIds: expectedBottleDocIds,
      todayStr,
    });
  } else {
    const result = selectStrictFefoBottles(liveBottles, referenceId, qty, todayStr);
    chosen = result.selected;
  }

  const nowTs = adapter.makeTimestamp();
  const nextVersion = counter.version + 1;

  adapter.setCounter(
    tx,
    referenceId,
    {
      referenceId,
      lastSequence: counter.lastSequence,
      version: nextVersion,
      warehouseId,
      updatedAt: nowTs,
    },
    false
  );

  const consumedRecords = [];

  for (const bottle of chosen) {
    const movementId = `out_${bottle.id}_v${nextVersion}`;
    const movementCode = adapter.makeMovementCode('OUTGOING');

    adapter.updateBottleConsumed(tx, bottle.id, {
      status: BOTTLE_STATUS.CONSUMED,
      outgoingDate: consumptionDate,
      outgoingMovementId: movementId,
      consumedByOperatorId: operatorId,
      consumedByOperatorName: operatorName,
      updatedAt: nowTs,
    });

    adapter.setMovement(tx, movementId, {
      movementCode,
      type: 'OUTGOING',
      referenceId: bottle.referenceId,
      referenceName: bottle.referenceName,
      bottleDocId: bottle.id,
      bottleId: bottle.bottleId,
      quantity: 1,
      movementDate: consumptionDate,
      operatorId,
      operatorName,
      warehouseId,
      createdAt: nowTs,
    });

    consumedRecords.push({
      id: bottle.id,
      bottleId: bottle.bottleId,
      referenceId: bottle.referenceId,
      referenceName: bottle.referenceName,
      expirationDate: bottle.expirationDate,
      receivingDate: bottle.receivingDate,
      productionDate: bottle.productionDate,
      outgoingDate: consumptionDate,
      outgoingMovementId: movementId,
      outgoingMovementCode: movementCode,
    });
  }

  return {
    referenceId,
    quantity: consumedRecords.length,
    consumptionDate,
    consumedBottles: consumedRecords,
  };
}

/**
 * Pure atomic transaction core for Manager-only Bottle Edit.
 * - Preserves permanent Bottle ID, sequenceNumber, and incomingMovementId.
 * - Validates production, receiving, and expiration dates (respecting productionDate + 6m rule).
 * - If reference is changed, enforces explicit confirmation and (referenceId, bottleId) uniqueness.
 * - Creates an immutable StockAudit record atomically paired with referenceCounters/{refId}.version.
 */
export async function executeEditBottleInTransaction(tx, adapter, params) {
  const {
    bottleDocId,
    referenceId,
    productionDate,
    receivingDate,
    expirationDate: rawExpirationDate,
    reason,
    actor,
    allowCustomExpiration = false,
    explicitReferenceChangeConfirmed = false,
    warehouseId = 'main',
  } = params;

  assertManagerAuthorized(actor);
  if (typeof adapter.verifyManagerActor === 'function') {
    await adapter.verifyManagerActor(tx, actor);
  }

  const cleanReason = String(reason ?? '').trim().slice(0, 500);
  if (cleanReason.length < 3) {
    throw new Error('A modification reason (at least 3 characters) is required to edit a bottle.');
  }

  if (!bottleDocId) {
    throw new Error('Bottle document ID is required.');
  }

  const bottle = await adapter.getBottle(tx, bottleDocId);
  if (!bottle) {
    throw new Error(`Bottle ${bottleDocId} does not exist.`);
  }
  if (bottle.status === BOTTLE_STATUS.VOIDED) {
    throw new Error(`Bottle ${bottle.bottleId} has been voided and cannot be edited.`);
  }
  if (bottle.status === BOTTLE_STATUS.CONSUMED) {
    throw new Error(
      `Bottle ${bottle.bottleId} is already consumed. Use Controlled Stock Correction to adjust consumed stock.`
    );
  }

  const nextProductionDate = String(productionDate || bottle.productionDate);
  const nextReceivingDate = String(receivingDate || bottle.receivingDate);
  const expectedSixMonthExp = addCalendarMonths(nextProductionDate, 6);
  const nextExpirationDate = rawExpirationDate
    ? String(rawExpirationDate)
    : expectedSixMonthExp;

  if (
    !isValidCalendarDate(nextProductionDate) ||
    !isValidCalendarDate(nextReceivingDate) ||
    !isValidCalendarDate(nextExpirationDate)
  ) {
    throw new Error('Production, receiving, and expiration dates must be valid calendar dates.');
  }
  if (nextProductionDate > nextReceivingDate) {
    throw new Error('Production date cannot be after receiving date.');
  }
  if (nextExpirationDate <= nextProductionDate) {
    throw new Error('Expiration date must be strictly after production date.');
  }
  if (!allowCustomExpiration && rawExpirationDate && nextExpirationDate !== expectedSixMonthExp) {
    throw new Error(
      `Expiration date must follow the production date + 6 months rule (${expectedSixMonthExp}).`
    );
  }

  const targetReferenceId = referenceId ? String(referenceId) : bottle.referenceId;
  const isReferenceChanged = targetReferenceId !== bottle.referenceId;

  if (isReferenceChanged && !explicitReferenceChangeConfirmed) {
    throw new Error(
      'Changing a bottle reference requires explicit confirmation to prevent silent cross-reference transfers.'
    );
  }

  const targetRef = await adapter.getReference(tx, targetReferenceId);
  if (!targetRef) {
    throw new Error('Target reference does not exist.');
  }
  if (isReferenceChanged && targetRef.active !== true) {
    throw new Error('Cannot transfer a bottle to an inactive reference.');
  }

  const sourceCounter = await adapter.getCounter(tx, bottle.referenceId);
  const nextSourceVersion = (sourceCounter?.version || 0) + 1;
  const nextSourceLastSeq = Math.max(sourceCounter?.lastSequence || 0, bottle.sequenceNumber || 1);

  let targetCounter = null;
  if (isReferenceChanged) {
    targetCounter = await adapter.getCounter(tx, targetReferenceId);
    const hasCollision =
      (targetCounter && targetCounter.lastSequence >= bottle.sequenceNumber) ||
      (typeof adapter.hasBottleIdInReference === 'function' &&
        (await adapter.hasBottleIdInReference(tx, targetReferenceId, bottle.bottleId, bottleDocId)));

    if (hasCollision) {
      throw new Error(
        `Cannot move bottle ${bottle.bottleId} to ${targetRef.name}: Bottle ID ${bottle.bottleId} is already assigned in ${targetRef.name}.`
      );
    }
  }

  const nowTs = adapter.makeTimestamp();
  const nextExpTs = adapter.makeExpirationTimestamp(nextExpirationDate);

  // Keep BLOCKED if currently BLOCKED; otherwise store IN_STOCK so computeBottleEffectiveStatus
  // dynamically evaluates IN_STOCK vs EXPIRED from the updated expirationDate.
  const nextStoredStatus =
    bottle.status === BOTTLE_STATUS.BLOCKED ? BOTTLE_STATUS.BLOCKED : BOTTLE_STATUS.IN_STOCK;

  const previousValues = buildBottleAuditSnapshot(bottle);
  const updatedBottle = {
    ...bottle,
    referenceId: targetReferenceId,
    referenceName: targetRef.name,
    productionDate: nextProductionDate,
    receivingDate: nextReceivingDate,
    expirationDate: nextExpirationDate,
    expirationTimestamp: nextExpTs,
    status: nextStoredStatus,
    updatedAt: nowTs,
  };
  const newValues = buildBottleAuditSnapshot(updatedBottle);

  adapter.setCounter(
    tx,
    bottle.referenceId,
    {
      referenceId: bottle.referenceId,
      lastSequence: nextSourceLastSeq,
      version: nextSourceVersion,
      warehouseId,
      updatedAt: nowTs,
    },
    !sourceCounter
  );

  if (isReferenceChanged) {
    adapter.setCounter(
      tx,
      targetReferenceId,
      {
        referenceId: targetReferenceId,
        lastSequence: Math.max(targetCounter?.lastSequence || 0, bottle.sequenceNumber || 1),
        version: (targetCounter?.version || 0) + 1,
        warehouseId,
        updatedAt: nowTs,
      },
      !targetCounter
    );
  }

  adapter.updateBottle(tx, bottleDocId, {
    referenceId: targetReferenceId,
    referenceName: targetRef.name,
    productionDate: nextProductionDate,
    receivingDate: nextReceivingDate,
    expirationDate: nextExpirationDate,
    expirationTimestamp: nextExpTs,
    status: nextStoredStatus,
    updatedAt: nowTs,
  });

  const auditId = `audit_${bottleDocId}_v${nextSourceVersion}`;
  const auditCode = adapter.makeAuditCode(AUDIT_ACTION.EDIT_BOTTLE);
  const managerName = String(actor.displayName || 'Warehouse Manager').trim().slice(0, 120);

  const auditRecord = {
    auditCode,
    actionType: AUDIT_ACTION.EDIT_BOTTLE,
    correctionSubType: isReferenceChanged
      ? CORRECTION_SUBTYPE.REFERENCE_TRANSFER
      : CORRECTION_SUBTYPE.DATE_CORRECTION,
    bottleDocId,
    bottleId: bottle.bottleId,
    referenceId: bottle.referenceId,
    referenceName: targetRef.name,
    previousValues,
    newValues,
    reason: cleanReason,
    managerId: actor.uid,
    managerName,
    warehouseId,
    createdAt: nowTs,
  };

  adapter.setStockAudit(tx, auditId, auditRecord);

  return {
    bottle: { id: bottleDocId, ...updatedBottle },
    audit: { id: auditId, ...auditRecord },
  };
}

/**
 * Pure atomic transaction core for Manager-only Void / Soft-Delete of an unconsumed bottle.
 * - Never deletes the bottle document or its incoming movement from Firestore.
 * - Rejects voiding an already consumed bottle (must use Controlled Stock Correction).
 * - Marks status as VOIDED and creates an immutable StockAudit record.
 */
export async function executeVoidBottleInTransaction(tx, adapter, params) {
  const { bottleDocId, reason, actor, warehouseId = 'main' } = params;

  assertManagerAuthorized(actor);
  if (typeof adapter.verifyManagerActor === 'function') {
    await adapter.verifyManagerActor(tx, actor);
  }

  const cleanReason = String(reason ?? '').trim().slice(0, 500);
  if (cleanReason.length < 3) {
    throw new Error('A void reason (at least 3 characters) is required to void a bottle.');
  }

  if (!bottleDocId) {
    throw new Error('Bottle document ID is required.');
  }

  const bottle = await adapter.getBottle(tx, bottleDocId);
  if (!bottle) {
    throw new Error(`Bottle ${bottleDocId} does not exist.`);
  }
  if (bottle.status === BOTTLE_STATUS.VOIDED) {
    throw new Error(`Bottle ${bottle.bottleId} is already voided.`);
  }
  if (bottle.status === BOTTLE_STATUS.CONSUMED) {
    throw new Error(
      `Cannot void already consumed bottle ${bottle.bottleId} through standard stock voiding. Use Controlled Stock Correction instead.`
    );
  }

  const counter = await adapter.getCounter(tx, bottle.referenceId);
  const nextVersion = (counter?.version || 0) + 1;
  const nextLastSeq = Math.max(counter?.lastSequence || 0, bottle.sequenceNumber || 1);
  const nowTs = adapter.makeTimestamp();

  const previousValues = buildBottleAuditSnapshot(bottle);
  const updatedBottle = {
    ...bottle,
    status: BOTTLE_STATUS.VOIDED,
    updatedAt: nowTs,
  };
  const newValues = buildBottleAuditSnapshot(updatedBottle);

  adapter.setCounter(
    tx,
    bottle.referenceId,
    {
      referenceId: bottle.referenceId,
      lastSequence: nextLastSeq,
      version: nextVersion,
      warehouseId,
      updatedAt: nowTs,
    },
    !counter
  );

  adapter.updateBottle(tx, bottleDocId, {
    status: BOTTLE_STATUS.VOIDED,
    updatedAt: nowTs,
  });

  const auditId = `audit_${bottleDocId}_v${nextVersion}`;
  const auditCode = adapter.makeAuditCode(AUDIT_ACTION.VOID_BOTTLE);
  const managerName = String(actor.displayName || 'Warehouse Manager').trim().slice(0, 120);

  const auditRecord = {
    auditCode,
    actionType: AUDIT_ACTION.VOID_BOTTLE,
    correctionSubType: CORRECTION_SUBTYPE.VOID_ADJUSTMENT,
    bottleDocId,
    bottleId: bottle.bottleId,
    referenceId: bottle.referenceId,
    referenceName: bottle.referenceName,
    previousValues,
    newValues,
    reason: cleanReason,
    managerId: actor.uid,
    managerName,
    warehouseId,
    createdAt: nowTs,
  };

  adapter.setStockAudit(tx, auditId, auditRecord);

  return {
    bottle: { id: bottleDocId, ...updatedBottle },
    audit: { id: auditId, ...auditRecord },
  };
}

/**
 * Pure atomic transaction core for Manager-only Controlled Stock Corrections.
 * Supports:
 * - DATE_CORRECTION: batch/single correction of production, receiving, and expiration dates
 * - VOID_ADJUSTMENT: controlled voiding of damaged/missing unconsumed bottles
 * - CONSUMPTION_REVERSAL: controlled reversal of an erroneous consumption back to IN_STOCK while preserving historical movement records
 * - BLOCK_ADJUSTMENT / UNBLOCK_ADJUSTMENT: quarantine or release of unconsumed bottles
 */
export async function executeStockCorrectionInTransaction(tx, adapter, params) {
  const {
    referenceId,
    bottleDocIds,
    correctionSubType,
    newDates = null,
    reason,
    actor,
    allowCustomExpiration = false,
    warehouseId = 'main',
  } = params;

  assertManagerAuthorized(actor);
  if (typeof adapter.verifyManagerActor === 'function') {
    await adapter.verifyManagerActor(tx, actor);
  }

  const cleanReason = String(reason ?? '').trim().slice(0, 500);
  if (cleanReason.length < 3) {
    throw new Error('A correction reason (at least 3 characters) is required for stock adjustments.');
  }

  if (!referenceId) {
    throw new Error('Reference is required for stock correction.');
  }
  if (!Array.isArray(bottleDocIds) || bottleDocIds.length === 0) {
    throw new Error('Select at least one affected bottle for the stock correction.');
  }

  const validSubTypes = Object.values(CORRECTION_SUBTYPE);
  if (!validSubTypes.includes(correctionSubType)) {
    throw new Error(`Invalid stock correction type: ${correctionSubType}.`);
  }

  const uniqueDocIds = Array.from(new Set(bottleDocIds));
  if (uniqueDocIds.length !== bottleDocIds.length) {
    throw new Error('Duplicate bottle IDs in stock correction request.');
  }

  const counter = await adapter.getCounter(tx, referenceId);
  const nextVersion = (counter?.version || 0) + 1;
  let maxSeq = counter?.lastSequence || 0;

  const loadedBottles = [];
  for (const docId of uniqueDocIds) {
    const bottle = await adapter.getBottle(tx, docId);
    if (!bottle) {
      throw new Error(`Bottle ${docId} does not exist.`);
    }
    if (bottle.referenceId !== referenceId) {
      throw new Error(
        `Bottle ${bottle.bottleId} does not belong to the selected reference.`
      );
    }
    if (bottle.status === BOTTLE_STATUS.VOIDED) {
      throw new Error(
        `Bottle ${bottle.bottleId} is already voided and cannot be modified.`
      );
    }
    maxSeq = Math.max(maxSeq, bottle.sequenceNumber || 1);
    loadedBottles.push({ id: docId, ...bottle });
  }

  const nowTs = adapter.makeTimestamp();
  const managerName = String(actor.displayName || 'Warehouse Manager').trim().slice(0, 120);

  adapter.setCounter(
    tx,
    referenceId,
    {
      referenceId,
      lastSequence: maxSeq,
      version: nextVersion,
      warehouseId,
      updatedAt: nowTs,
    },
    !counter
  );

  const updatedBottles = [];
  const createdAudits = [];

  for (const bottle of loadedBottles) {
    const previousValues = buildBottleAuditSnapshot(bottle);
    let patch = null;

    if (correctionSubType === CORRECTION_SUBTYPE.DATE_CORRECTION) {
      if (bottle.status === BOTTLE_STATUS.CONSUMED) {
        throw new Error(
          `Cannot modify dates on consumed bottle ${bottle.bottleId} without reversing consumption first.`
        );
      }
      const nextProd = String(newDates?.productionDate || bottle.productionDate);
      const nextRec = String(newDates?.receivingDate || bottle.receivingDate);
      const expectedExp = addCalendarMonths(nextProd, 6);
      const nextExp = newDates?.expirationDate ? String(newDates.expirationDate) : expectedExp;

      if (
        !isValidCalendarDate(nextProd) ||
        !isValidCalendarDate(nextRec) ||
        !isValidCalendarDate(nextExp)
      ) {
        throw new Error('All correction dates must be valid calendar dates.');
      }
      if (nextProd > nextRec) {
        throw new Error('Production date cannot be after receiving date.');
      }
      if (nextExp <= nextProd) {
        throw new Error('Expiration date must be strictly after production date.');
      }
      if (!allowCustomExpiration && newDates?.expirationDate && nextExp !== expectedExp) {
        throw new Error(
          `Expiration date must follow the production date + 6 months rule (${expectedExp}).`
        );
      }

      const nextStatus =
        bottle.status === BOTTLE_STATUS.BLOCKED ? BOTTLE_STATUS.BLOCKED : BOTTLE_STATUS.IN_STOCK;

      patch = {
        productionDate: nextProd,
        receivingDate: nextRec,
        expirationDate: nextExp,
        expirationTimestamp: adapter.makeExpirationTimestamp(nextExp),
        status: nextStatus,
        updatedAt: nowTs,
      };
    } else if (correctionSubType === CORRECTION_SUBTYPE.VOID_ADJUSTMENT) {
      if (bottle.status === BOTTLE_STATUS.CONSUMED) {
        throw new Error(
          `Bottle ${bottle.bottleId} is consumed. Reverse erroneous consumption before voiding.`
        );
      }
      patch = {
        status: BOTTLE_STATUS.VOIDED,
        updatedAt: nowTs,
      };
    } else if (correctionSubType === CORRECTION_SUBTYPE.CONSUMPTION_REVERSAL) {
      if (bottle.status !== BOTTLE_STATUS.CONSUMED) {
        throw new Error(
          `Bottle ${bottle.bottleId} is not consumed (current status: ${bottle.status}).`
        );
      }
      // Restore bottle to IN_STOCK while preserving all historical movements in /movements
      patch = {
        status: BOTTLE_STATUS.IN_STOCK,
        outgoingDate: '',
        outgoingMovementId: '',
        consumedByOperatorId: '',
        consumedByOperatorName: '',
        updatedAt: nowTs,
      };
    } else if (correctionSubType === CORRECTION_SUBTYPE.BLOCK_ADJUSTMENT) {
      if (bottle.status === BOTTLE_STATUS.CONSUMED) {
        throw new Error(`Cannot block already consumed bottle ${bottle.bottleId}.`);
      }
      patch = {
        status: BOTTLE_STATUS.BLOCKED,
        updatedAt: nowTs,
      };
    } else if (correctionSubType === CORRECTION_SUBTYPE.UNBLOCK_ADJUSTMENT) {
      if (bottle.status !== BOTTLE_STATUS.BLOCKED) {
        throw new Error(`Bottle ${bottle.bottleId} is not currently blocked.`);
      }
      patch = {
        status: BOTTLE_STATUS.IN_STOCK,
        updatedAt: nowTs,
      };
    }

    const updatedBottle = {
      ...bottle,
      ...patch,
    };
    const newValues = buildBottleAuditSnapshot(updatedBottle);

    adapter.updateBottle(tx, bottle.id, patch);

    const auditId = `audit_${bottle.id}_v${nextVersion}`;
    const auditCode = adapter.makeAuditCode(AUDIT_ACTION.STOCK_CORRECTION);
    const auditRecord = {
      auditCode,
      actionType: AUDIT_ACTION.STOCK_CORRECTION,
      correctionSubType,
      bottleDocId: bottle.id,
      bottleId: bottle.bottleId,
      referenceId: bottle.referenceId,
      referenceName: bottle.referenceName,
      previousValues,
      newValues,
      reason: cleanReason,
      managerId: actor.uid,
      managerName,
      warehouseId,
      createdAt: nowTs,
    };

    adapter.setStockAudit(tx, auditId, auditRecord);

    updatedBottles.push(updatedBottle);
    createdAudits.push({ id: auditId, ...auditRecord });
  }

  return {
    referenceId,
    correctionSubType,
    updatedBottles,
    audits: createdAudits,
  };
}

/**
 * Deterministically selects `removeCount` eligible non-expired IN_STOCK bottles to void
 * during a downward stock quantity adjustment.
 * Uses reverse-FEFO ordering (latest expiration date first, then latest receiving date,
 * then highest Bottle ID sequence) so earlier-expiring FEFO stock stays prioritized unless
 * the Manager explicitly chooses specific bottles to void.
 */
export function selectBottlesForStockDecrease(
  allBottles,
  referenceId,
  removeCount,
  todayStr = getTodayDateStr()
) {
  const count = Number(removeCount);
  if (!referenceId) {
    throw new Error('Reference is required.');
  }
  if (!Number.isInteger(count) || count <= 0) {
    throw new Error('Removal count must be a positive whole number.');
  }

  const eligibleFefo = getEligibleFefoBottles(allBottles, referenceId, todayStr);
  if (eligibleFefo.length < count) {
    throw new Error(
      `Cannot remove ${count} bottle(s): only ${eligibleFefo.length} available IN_STOCK bottle(s) exist.`
    );
  }

  const reverseFefo = [...eligibleFefo].reverse();
  return {
    selected: reverseFefo.slice(0, count),
    eligibleCount: eligibleFefo.length,
    remainingEligibleAfter: eligibleFefo.length - count,
  };
}

/**
 * Pure atomic transaction core for Manager-only Stock Quantity Adjustment.
 * Never mutates an aggregate stock counter directly — always adds individual IN_STOCK bottles
 * (with sequential IDs and ADJUSTMENT_IN movements) or voids exact existing IN_STOCK bottles
 * (preserving original incoming movements and consumed history, with ADJUSTMENT_OUT movements),
 * paired atomically with an immutable StockAdjustment audit record.
 */
export async function executeStockQuantityAdjustmentInTransaction(tx, adapter, params) {
  const {
    referenceId,
    newQuantity,
    reason,
    actor,
    productionDate = null,
    receivingDate = null,
    expirationDate: rawExpirationDate = null,
    allowCustomExpiration = false,
    selectedBottleDocIds = null,
    expectedCurrentQuantity = null,
    todayStr = getTodayDateStr(),
    warehouseId = 'main',
  } = params;

  assertManagerAuthorized(actor);
  if (typeof adapter.verifyManagerActor === 'function') {
    await adapter.verifyManagerActor(tx, actor);
  }

  if (!referenceId) {
    throw new Error('Reference is required for stock quantity adjustment.');
  }

  const targetQty = Number(newQuantity);
  if (!Number.isInteger(targetQty) || targetQty < 0) {
    throw new Error('New quantity must be a whole number greater than or equal to 0.');
  }

  const cleanReason = String(reason ?? '').trim().slice(0, 500);
  if (cleanReason.length < 3) {
    throw new Error('A correction reason (at least 3 characters) is required to adjust stock.');
  }

  const ref = await adapter.getReference(tx, referenceId);
  if (!ref) {
    throw new Error('Selected reference does not exist.');
  }

  const counter = await adapter.getCounter(tx, referenceId);
  const currentLastSeq = counter ? counter.lastSequence : 0;
  const currentVersion = counter ? counter.version : 0;
  const nextVersion = currentVersion + 1;

  const liveBottles = await adapter.getLiveInStockBottlesForReference(
    tx,
    referenceId,
    currentVersion
  );
  const eligibleInStock = getEligibleFefoBottles(liveBottles, referenceId, todayStr);
  const previousQuantity = eligibleInStock.length;

  if (
    expectedCurrentQuantity !== null &&
    expectedCurrentQuantity !== undefined &&
    previousQuantity !== Number(expectedCurrentQuantity)
  ) {
    throw new Error(
      `Concurrent inventory change detected: available stock is now ${previousQuantity} (expected ${expectedCurrentQuantity}). Please review and confirm again.`
    );
  }

  const quantityDifference = targetQty - previousQuantity;
  if (quantityDifference === 0) {
    throw new Error(`Available stock is already ${previousQuantity} bottle(s). No adjustment needed.`);
  }
  if (Math.abs(quantityDifference) > MAX_ADJUSTMENT_DELTA) {
    throw new Error(
      `Single stock adjustment cannot exceed ${MAX_ADJUSTMENT_DELTA} bottles at once (requested change: ${quantityDifference > 0 ? '+' : ''}${quantityDifference}).`
    );
  }

  const nowTs = adapter.makeTimestamp();
  const managerName = String(actor.displayName || 'Warehouse Manager').trim().slice(0, 120);
  const adjustmentId = `adj_${referenceId}_v${nextVersion}`;
  const adjustmentCode = adapter.makeAdjustmentCode();

  if (quantityDifference > 0) {
    if (ref.active !== true) {
      throw new Error('Cannot add stock to an inactive reference.');
    }

    const prodDate = String(productionDate || todayStr);
    const recDate = String(receivingDate || todayStr);
    const expectedSixMonthExp = addCalendarMonths(prodDate, 6);
    const expDate = rawExpirationDate ? String(rawExpirationDate) : expectedSixMonthExp;

    if (
      !isValidCalendarDate(prodDate) ||
      !isValidCalendarDate(recDate) ||
      !isValidCalendarDate(expDate)
    ) {
      throw new Error('Production, receiving, and expiration dates must be valid calendar dates.');
    }
    if (prodDate > recDate) {
      throw new Error('Production date cannot be after receiving date.');
    }
    if (expDate <= prodDate) {
      throw new Error('Expiration date must be strictly after production date.');
    }
    if (!allowCustomExpiration && rawExpirationDate && expDate !== expectedSixMonthExp) {
      throw new Error(
        `Expiration date must follow the production date + 6 months rule (${expectedSixMonthExp}).`
      );
    }
    const expDays = diffCalendarDays(expDate, todayStr);
    if (expDays === null || expDays < 0) {
      throw new Error(
        `Expired bottles cannot be added as available stock (expiration date ${expDate} is before ${todayStr}).`
      );
    }

    const startSeq = currentLastSeq + 1;
    const endSeq = currentLastSeq + quantityDifference;
    const generated = generateSequenceBottleIds(startSeq, quantityDifference);
    const expTs = adapter.makeExpirationTimestamp(expDate);

    adapter.setCounter(
      tx,
      referenceId,
      {
        referenceId,
        lastSequence: endSeq,
        version: nextVersion,
        warehouseId,
        updatedAt: nowTs,
      },
      !counter
    );

    const affectedBottles = [];
    const affectedBottleIds = [];

    for (const { sequenceNumber, bottleId } of generated) {
      const bottleDocId = makeBottleDocId(referenceId, bottleId);
      const movementId = `adj_${bottleDocId}`;
      const movementCode = adapter.makeMovementCode('ADJUSTMENT_IN');

      const bottleData = {
        bottleId,
        sequenceNumber,
        referenceId,
        referenceName: ref.name,
        receivingDate: recDate,
        productionDate: prodDate,
        expirationDate: expDate,
        expirationTimestamp: expTs,
        incomingMovementId: movementId,
        outgoingMovementId: '',
        outgoingDate: '',
        operatorId: actor.uid,
        operatorName: managerName,
        consumedByOperatorId: '',
        consumedByOperatorName: '',
        status: BOTTLE_STATUS.IN_STOCK,
        warehouseId,
        createdAt: nowTs,
        updatedAt: nowTs,
      };

      const movementData = {
        movementCode,
        type: 'ADJUSTMENT_IN',
        referenceId,
        referenceName: ref.name,
        bottleDocId,
        bottleId,
        quantity: 1,
        movementDate: recDate,
        operatorId: actor.uid,
        operatorName: managerName,
        warehouseId,
        createdAt: nowTs,
      };

      adapter.setBottle(tx, bottleDocId, bottleData);
      adapter.setMovement(tx, movementId, movementData);

      affectedBottleIds.push(bottleId);
      affectedBottles.push({ id: bottleDocId, ...bottleData, movementCode });
    }

    const adjustmentRecord = {
      adjustmentCode,
      referenceId,
      referenceName: ref.name,
      direction: ADJUSTMENT_DIRECTION.INCREASE,
      previousQuantity,
      newQuantity: targetQty,
      quantityDifference,
      affectedCount: affectedBottleIds.length,
      affectedBottleIds,
      previousValues: {
        availableQuantity: previousQuantity,
        lastSequence: currentLastSeq,
      },
      newValues: {
        availableQuantity: targetQty,
        lastSequence: endSeq,
      },
      reason: cleanReason,
      managerId: actor.uid,
      managerName,
      warehouseId,
      createdAt: nowTs,
    };

    adapter.setStockAdjustment(tx, adjustmentId, adjustmentRecord);

    return {
      direction: ADJUSTMENT_DIRECTION.INCREASE,
      referenceId,
      referenceName: ref.name,
      previousQuantity,
      newQuantity: targetQty,
      quantityDifference,
      affectedBottles,
      affectedBottleIds,
      adjustment: { id: adjustmentId, ...adjustmentRecord },
    };
  }

  // DECREASE (quantityDifference < 0)
  const removeCount = Math.abs(quantityDifference);
  if (!counter || previousQuantity < removeCount) {
    throw new Error(
      `Insufficient available IN_STOCK bottles to remove ${removeCount} bottle(s) (available: ${previousQuantity}).`
    );
  }

  let bottlesToVoid;
  if (Array.isArray(selectedBottleDocIds) && selectedBottleDocIds.length > 0) {
    if (selectedBottleDocIds.length !== removeCount) {
      throw new Error(
        `Selected bottle count (${selectedBottleDocIds.length}) must match the stock decrease (${removeCount}).`
      );
    }
    const uniqueIds = new Set(selectedBottleDocIds);
    if (uniqueIds.size !== selectedBottleDocIds.length) {
      throw new Error('Duplicate bottles selected for stock decrease.');
    }

    const eligibleById = new Map(eligibleInStock.map((b) => [b.id, b]));
    bottlesToVoid = [];
    for (const docId of selectedBottleDocIds) {
      const bottle = eligibleById.get(docId);
      if (!bottle) {
        throw new Error(
          `Bottle ${docId} is not an eligible available IN_STOCK bottle for this reference (cannot void consumed, expired, blocked, or already voided bottles).`
        );
      }
      bottlesToVoid.push(bottle);
    }
  } else {
    bottlesToVoid = selectBottlesForStockDecrease(
      eligibleInStock,
      referenceId,
      removeCount,
      todayStr
    ).selected;
  }

  adapter.setCounter(
    tx,
    referenceId,
    {
      referenceId,
      lastSequence: currentLastSeq,
      version: nextVersion,
      warehouseId,
      updatedAt: nowTs,
    },
    false
  );

  const affectedBottles = [];
  const affectedBottleIds = [];

  for (const bottle of bottlesToVoid) {
    const movementId = `adj_out_${bottle.id}`;
    const movementCode = adapter.makeMovementCode('ADJUSTMENT_OUT');

    adapter.updateBottle(tx, bottle.id, {
      status: BOTTLE_STATUS.VOIDED,
      updatedAt: nowTs,
    });

    adapter.setMovement(tx, movementId, {
      movementCode,
      type: 'ADJUSTMENT_OUT',
      referenceId: bottle.referenceId,
      referenceName: bottle.referenceName,
      bottleDocId: bottle.id,
      bottleId: bottle.bottleId,
      quantity: 1,
      movementDate: todayStr,
      operatorId: actor.uid,
      operatorName: managerName,
      warehouseId,
      createdAt: nowTs,
    });

    affectedBottleIds.push(bottle.bottleId);
    affectedBottles.push({
      ...bottle,
      status: BOTTLE_STATUS.VOIDED,
      updatedAt: nowTs,
      movementCode,
    });
  }

  const adjustmentRecord = {
    adjustmentCode,
    referenceId,
    referenceName: ref.name,
    direction: ADJUSTMENT_DIRECTION.DECREASE,
    previousQuantity,
    newQuantity: targetQty,
    quantityDifference,
    affectedCount: affectedBottleIds.length,
    affectedBottleIds,
    previousValues: {
      availableQuantity: previousQuantity,
      lastSequence: currentLastSeq,
    },
    newValues: {
      availableQuantity: targetQty,
      lastSequence: currentLastSeq,
    },
    reason: cleanReason,
    managerId: actor.uid,
    managerName,
    warehouseId,
    createdAt: nowTs,
  };

  adapter.setStockAdjustment(tx, adjustmentId, adjustmentRecord);

  return {
    direction: ADJUSTMENT_DIRECTION.DECREASE,
    referenceId,
    referenceName: ref.name,
    previousQuantity,
    newQuantity: targetQty,
    quantityDifference,
    affectedBottles,
    affectedBottleIds,
    adjustment: { id: adjustmentId, ...adjustmentRecord },
  };
}
