import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOTTLES_PER_LETTER,
  compareBottleIds,
  formatBottleId,
  generateSequenceBottleIds,
  makeBottleDocId,
  parseBottleId,
} from '../src/utils/bottleIds.js';
import {
  ADJUSTMENT_DIRECTION,
  AUDIT_ACTION,
  BOTTLE_STATUS,
  computeBottleEffectiveStatus,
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
  validateStrictFefoSelection,
} from '../src/utils/bottleEngine.js';

const MANAGER_ACTOR = {
  uid: 'test-manager-01',
  displayName: 'Warehouse Manager',
  role: 'MANAGER',
  active: true,
};

const OPERATOR_ACTOR = {
  uid: 'test-operator-01',
  displayName: 'Warehouse Operator',
  role: 'OPERATOR',
  active: true,
};

/**
 * In-memory MVCC transactional Firestore simulator with true optimistic concurrency
 * version checks, Firestore Security Rules invariant enforcement (immutability of
 * movements & stockAudits, no bottle deletion, manager-only audit pairing), async yield
 * points to force interleaving between concurrent calls, and automatic retry on conflict.
 */
class TransactionalMemoryStore {
  constructor() {
    this.references = new Map();
    this.counters = new Map();
    this.bottles = new Map();
    this.movements = new Map();
    this.stockAudits = new Map();
    this.stockAdjustments = new Map();
    this._docVersions = new Map();
    this._moveSeq = 0;
    this._auditSeq = 0;
    this._adjSeq = 0;
  }

  seedReference(id, name, active = true) {
    this.references.set(id, { id, name, active, warehouseId: 'main' });
    this._bumpVersion(`references/${id}`);
  }

  _getVersion(key) {
    return this._docVersions.get(key) || 0;
  }

  _bumpVersion(key) {
    this._docVersions.set(key, (this._docVersions.get(key) || 0) + 1);
  }

  _clone(obj) {
    return obj ? structuredClone(obj) : null;
  }

  // Simulates Firestore rule: allow delete: if false on bottles, movements, stockAudits, stockAdjustments
  attemptDirectDelete(collectionName, docId) {
    if (
      ['bottles', 'movements', 'stockAudits', 'stockAdjustments', 'referenceCounters'].includes(
        collectionName
      )
    ) {
      const err = new Error(`PERMISSION_DENIED: Direct deletion of ${collectionName}/${docId} is forbidden.`);
      err.code = 'permission-denied';
      throw err;
    }
  }

  // Simulates Firestore rule: allow update: if false on movements, stockAudits, stockAdjustments
  attemptDirectUpdate(collectionName, docId) {
    if (['movements', 'stockAudits', 'stockAdjustments'].includes(collectionName)) {
      const err = new Error(`PERMISSION_DENIED: Direct modification of immutable ${collectionName}/${docId} is forbidden.`);
      err.code = 'permission-denied';
      throw err;
    }
  }

  async runTransaction(fn, maxRetries = 30) {
    for (let attempt = 0; attempt < maxRetries; attempt += 1) {
      const tx = {
        readVersions: new Map(),
        writes: [],
      };

      const adapter = {
        getReference: async (t, refId) => {
          await Promise.resolve();
          const key = `references/${refId}`;
          if (!t.readVersions.has(key)) t.readVersions.set(key, this._getVersion(key));
          return this._clone(this.references.get(refId) || null);
        },
        getCounter: async (t, refId) => {
          await new Promise((r) => setTimeout(r, 1));
          const key = `referenceCounters/${refId}`;
          if (!t.readVersions.has(key)) t.readVersions.set(key, this._getVersion(key));
          return this._clone(this.counters.get(refId) || null);
        },
        getBottle: async (t, bottleDocId) => {
          await new Promise((r) => setTimeout(r, 1));
          const key = `bottles/${bottleDocId}`;
          if (!t.readVersions.has(key)) t.readVersions.set(key, this._getVersion(key));
          return this._clone(this.bottles.get(bottleDocId) || null);
        },
        hasBottleIdInReference: async (t, targetRefId, bottleId, excludeDocId) => {
          for (const [docId, b] of this.bottles.entries()) {
            if (docId !== excludeDocId && b.referenceId === targetRefId && b.bottleId === bottleId) {
              const key = `bottles/${docId}`;
              if (!t.readVersions.has(key)) t.readVersions.set(key, this._getVersion(key));
              return true;
            }
          }
          return false;
        },
        getLiveInStockBottlesForReference: async (t, refId) => {
          await new Promise((r) => setTimeout(r, 1));
          const list = [];
          for (const [docId, bottle] of this.bottles.entries()) {
            if (bottle.referenceId === refId && bottle.status === BOTTLE_STATUS.IN_STOCK) {
              const key = `bottles/${docId}`;
              if (!t.readVersions.has(key)) t.readVersions.set(key, this._getVersion(key));
              list.push({ id: docId, ...this._clone(bottle) });
            }
          }
          return list;
        },
        setCounter: (t, refId, data, isCreate) => {
          t.writes.push({ type: 'counter', id: refId, data: this._clone(data), isCreate });
        },
        setBottle: (t, bottleDocId, data) => {
          t.writes.push({ type: 'bottleCreate', id: bottleDocId, data: this._clone(data) });
        },
        updateBottle: (t, bottleDocId, patch) => {
          t.writes.push({ type: 'bottleUpdate', id: bottleDocId, patch: this._clone(patch) });
        },
        updateBottleConsumed: (t, bottleDocId, patch) => {
          t.writes.push({ type: 'bottleConsume', id: bottleDocId, patch: this._clone(patch) });
        },
        setMovement: (t, movementId, data) => {
          t.writes.push({ type: 'movementCreate', id: movementId, data: this._clone(data) });
        },
        setStockAudit: (t, auditId, data) => {
          t.writes.push({ type: 'auditCreate', id: auditId, data: this._clone(data) });
        },
        setStockAdjustment: (t, adjustmentId, data) => {
          t.writes.push({ type: 'adjustmentCreate', id: adjustmentId, data: this._clone(data) });
        },
        makeTimestamp: () => new Date().toISOString(),
        makeExpirationTimestamp: (dateStr) => `${dateStr}T23:59:59.999Z`,
        makeMovementCode: (type) => {
          this._moveSeq += 1;
          const prefix =
            type === 'INCOMING'
              ? 'IN'
              : type === 'OUTGOING'
                ? 'OUT'
                : type === 'ADJUSTMENT_IN'
                  ? 'ADJ-IN'
                  : 'ADJ-OUT';
          return `MOV-${prefix}-${String(this._moveSeq).padStart(5, '0')}`;
        },
        makeAdjustmentCode: () => {
          this._adjSeq += 1;
          return `ADJ-${String(this._adjSeq).padStart(5, '0')}`;
        },
        makeAuditCode: (actionType) => {
          this._auditSeq += 1;
          const prefix =
            actionType === AUDIT_ACTION.EDIT_BOTTLE
              ? 'AUD-EDIT'
              : actionType === AUDIT_ACTION.VOID_BOTTLE
                ? 'AUD-VOID'
                : 'AUD-CORR';
          return `${prefix}-${String(this._auditSeq).padStart(5, '0')}`;
        },
      };

      const result = await fn(tx, adapter);

      // Atomic commit phase: check every read key against current store version
      let conflict = false;
      for (const [key, expectedVersion] of tx.readVersions.entries()) {
        if (this._getVersion(key) !== expectedVersion) {
          conflict = true;
          break;
        }
      }

      if (conflict) {
        continue;
      }

      // Enforce Firestore security rule invariants during commit
      for (const w of tx.writes) {
        if (w.type === 'counter') {
          if (w.isCreate && this.counters.has(w.id)) {
            conflict = true;
            break;
          }
        } else if (w.type === 'bottleCreate') {
          if (this.bottles.has(w.id)) {
            throw new Error(`DUPLICATE BOTTLE DOC ID VIOLATION: ${w.id}`);
          }
        } else if (w.type === 'bottleConsume') {
          const existing = this.bottles.get(w.id);
          if (!existing || existing.status !== BOTTLE_STATUS.IN_STOCK) {
            throw new Error(`DOUBLE CONSUMPTION / INVALID STATUS VIOLATION: ${w.id}`);
          }
        } else if (w.type === 'bottleUpdate') {
          const existing = this.bottles.get(w.id);
          if (!existing || existing.status === BOTTLE_STATUS.VOIDED) {
            throw new Error(`VOIDED BOTTLE IMMUTABILITY VIOLATION: ${w.id}`);
          }
          if (w.patch.bottleId && w.patch.bottleId !== existing.bottleId) {
            throw new Error(`BOTTLE ID IMMUTABILITY VIOLATION: ${w.id}`);
          }
          if (w.patch.sequenceNumber && w.patch.sequenceNumber !== existing.sequenceNumber) {
            throw new Error(`SEQUENCE NUMBER IMMUTABILITY VIOLATION: ${w.id}`);
          }
        } else if (w.type === 'movementCreate') {
          if (this.movements.has(w.id)) {
            throw new Error(`DUPLICATE MOVEMENT VIOLATION: ${w.id}`);
          }
        } else if (w.type === 'auditCreate') {
          if (this.stockAudits.has(w.id)) {
            throw new Error(`DUPLICATE STOCK AUDIT VIOLATION: ${w.id}`);
          }
        } else if (w.type === 'adjustmentCreate') {
          if (this.stockAdjustments.has(w.id)) {
            throw new Error(`DUPLICATE STOCK ADJUSTMENT VIOLATION: ${w.id}`);
          }
        }
      }

      if (conflict) continue;

      for (const w of tx.writes) {
        if (w.type === 'counter') {
          this.counters.set(w.id, w.data);
          this._bumpVersion(`referenceCounters/${w.id}`);
        } else if (w.type === 'bottleCreate') {
          this.bottles.set(w.id, w.data);
          this._bumpVersion(`bottles/${w.id}`);
        } else if (w.type === 'bottleConsume' || w.type === 'bottleUpdate') {
          const existing = this.bottles.get(w.id);
          this.bottles.set(w.id, { ...existing, ...w.patch });
          this._bumpVersion(`bottles/${w.id}`);
        } else if (w.type === 'movementCreate') {
          this.movements.set(w.id, w.data);
          this._bumpVersion(`movements/${w.id}`);
        } else if (w.type === 'auditCreate') {
          this.stockAudits.set(w.id, w.data);
          this._bumpVersion(`stockAudits/${w.id}`);
        } else if (w.type === 'adjustmentCreate') {
          this.stockAdjustments.set(w.id, w.data);
          this._bumpVersion(`stockAdjustments/${w.id}`);
        }
      }

      return result;
    }

    throw new Error('Transaction failed after max retries due to persistent contention.');
  }
}

// ============================================================================
// PART A: INDIVIDUAL BOTTLE TRACEABILITY & STRICT FEFO (TESTS 1–10)
// ============================================================================

test('1. Generation of 100 sequential IDs under letter A (A-1 through A-100)', () => {
  assert.equal(BOTTLES_PER_LETTER, 100);
  const generated = generateSequenceBottleIds(1, 100);
  assert.equal(generated.length, 100);
  assert.equal(generated[0].bottleId, 'A-1');
  assert.equal(generated[1].bottleId, 'A-2');
  assert.equal(generated[49].bottleId, 'A-50');
  assert.equal(generated[99].bottleId, 'A-100');

  const uniqueIds = new Set(generated.map((g) => g.bottleId));
  assert.equal(uniqueIds.size, 100);
  for (let i = 1; i <= 100; i += 1) {
    assert.equal(generated[i - 1].bottleId, `A-${i}`);
    assert.equal(generated[i - 1].sequenceNumber, i);
  }
});

test('2. Automatic transition from A-100 to B-1 (and B-100 -> C-1, Z-100 -> AA-1)', () => {
  assert.equal(formatBottleId(100), 'A-100');
  assert.equal(formatBottleId(101), 'B-1');
  assert.equal(formatBottleId(200), 'B-100');
  assert.equal(formatBottleId(201), 'C-1');
  assert.equal(formatBottleId(2600), 'Z-100');
  assert.equal(formatBottleId(2601), 'AA-1');

  assert.ok(compareBottleIds('A-2', 'A-10') < 0);
  assert.ok(compareBottleIds('A-100', 'B-1') < 0);
  assert.ok(compareBottleIds('Z-100', 'AA-1') < 0);

  assert.deepEqual(parseBottleId('A-100'), { prefix: 'A', letterIndex: 0, number: 100, sequenceNumber: 100 });
  assert.deepEqual(parseBottleId('B-1'), { prefix: 'B', letterIndex: 1, number: 1, sequenceNumber: 101 });
  assert.deepEqual(parseBottleId('AA-1'), { prefix: 'AA', letterIndex: 26, number: 1, sequenceNumber: 2601 });
});

test('3. Independent sequences for different references (Ref 1 A-1 and Ref 2 A-1 coexist cleanly)', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');
  store.seedReference('ref-002', 'ACETONA');

  const res1 = await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 5,
      productionDate: '2026-01-01',
      receivingDate: '2026-01-05',
      expirationDate: '2026-07-01',
      operatorId: 'op-1',
      operatorName: 'Operator One',
    })
  );

  const res2 = await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-002',
      quantity: 3,
      productionDate: '2026-01-02',
      receivingDate: '2026-01-06',
      expirationDate: '2026-07-02',
      operatorId: 'op-1',
      operatorName: 'Operator One',
    })
  );

  assert.deepEqual(
    res1.bottles.map((b) => b.bottleId),
    ['A-1', 'A-2', 'A-3', 'A-4', 'A-5']
  );
  assert.deepEqual(
    res2.bottles.map((b) => b.bottleId),
    ['A-1', 'A-2', 'A-3']
  );

  assert.ok(store.bottles.has(makeBottleDocId('ref-001', 'A-1')));
  assert.ok(store.bottles.has(makeBottleDocId('ref-002', 'A-1')));
  assert.equal(store.bottles.size, 8);
  assert.equal(store.movements.size, 8);
});

test('4. Concurrent incoming operations without duplicate IDs (including A-100 -> B-1 rollover)', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  const promises = Array.from({ length: 12 }, (_, idx) =>
    store.runTransaction((tx, adapter) =>
      executeIncomingBottlesInTransaction(tx, adapter, {
        referenceId: 'ref-001',
        quantity: 10,
        productionDate: '2026-01-01',
        receivingDate: '2026-01-10',
        expirationDate: '2026-07-01',
        operatorId: `op-${idx + 1}`,
        operatorName: `Operator ${idx + 1}`,
      })
    )
  );

  const results = await Promise.all(promises);
  const allAssignedIds = results.flatMap((r) => r.bottles.map((b) => b.bottleId));

  assert.equal(allAssignedIds.length, 120);
  const uniqueIds = new Set(allAssignedIds);
  assert.equal(uniqueIds.size, 120);

  for (let seq = 1; seq <= 120; seq += 1) {
    const expectedId = formatBottleId(seq);
    assert.ok(uniqueIds.has(expectedId), `Missing expected bottle ID ${expectedId}`);
  }
});

test('5. FEFO selection when Bottle IDs and expiration dates are NOT in the same order (+ tie-breakers)', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 3,
      productionDate: '2026-04-01',
      receivingDate: '2026-04-05',
      expirationDate: '2026-10-01',
      operatorId: 'op-1',
      operatorName: 'Operator One',
    })
  );

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      productionDate: '2026-03-01',
      receivingDate: '2026-04-10',
      expirationDate: '2026-09-01',
      operatorId: 'op-1',
      operatorName: 'Operator One',
    })
  );

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 1,
      productionDate: '2026-04-01',
      receivingDate: '2026-04-02',
      expirationDate: '2026-10-01',
      operatorId: 'op-1',
      operatorName: 'Operator One',
    })
  );

  const consumed = await store.runTransaction((tx, adapter) =>
    executeStrictFefoConsumptionInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 4,
      consumptionDate: '2026-05-01',
      todayStr: '2026-05-01',
      operatorId: 'op-2',
      operatorName: 'Operator Two',
    })
  );

  assert.deepEqual(
    consumed.consumedBottles.map((b) => b.bottleId),
    ['A-4', 'A-5', 'A-6', 'A-1']
  );
});

test('6. Prevention of skipping earlier-expiring bottles', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 1,
      productionDate: '2026-06-01',
      receivingDate: '2026-06-05',
      expirationDate: '2026-12-01',
      operatorId: 'op-1',
      operatorName: 'Operator One',
    })
  );
  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 1,
      productionDate: '2026-02-01',
      receivingDate: '2026-06-06',
      expirationDate: '2026-08-01',
      operatorId: 'op-1',
      operatorName: 'Operator One',
    })
  );

  await assert.rejects(
    () =>
      store.runTransaction((tx, adapter) =>
        executeStrictFefoConsumptionInTransaction(tx, adapter, {
          referenceId: 'ref-001',
          quantity: 1,
          consumptionDate: '2026-06-10',
          todayStr: '2026-06-10',
          expectedBottleDocIds: ['ref-001__A-1'],
          operatorId: 'op-1',
          operatorName: 'Operator One',
        })
      ),
    /Strict FEFO violation/
  );
});

test('7. Prevention of cross-reference consumption', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');
  store.seedReference('ref-002', 'ACETONA');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      productionDate: '2026-03-01',
      receivingDate: '2026-03-05',
      expirationDate: '2026-09-01',
      operatorId: 'op-1',
      operatorName: 'Operator One',
    })
  );
  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-002',
      quantity: 2,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      operatorId: 'op-1',
      operatorName: 'Operator One',
    })
  );

  const allBottles = Array.from(store.bottles.entries()).map(([id, b]) => ({ id, ...b }));

  assert.throws(
    () =>
      validateStrictFefoSelection({
        allBottles,
        referenceId: 'ref-001',
        requestedBottleDocIds: ['ref-002__A-1'],
        todayStr: '2026-05-01',
      }),
    /Cross-reference consumption blocked/
  );
});

test('8. Prevention of expired bottle consumption (and never allows negative inventory)', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'PRIMER 080');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      productionDate: '2025-10-01',
      receivingDate: '2025-10-05',
      expirationDate: '2026-04-01',
      operatorId: 'op-1',
      operatorName: 'Operator One',
    })
  );
  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 1,
      productionDate: '2026-04-01',
      receivingDate: '2026-04-05',
      expirationDate: '2026-10-01',
      operatorId: 'op-1',
      operatorName: 'Operator One',
    })
  );

  await assert.rejects(
    () =>
      store.runTransaction((tx, adapter) =>
        executeStrictFefoConsumptionInTransaction(tx, adapter, {
          referenceId: 'ref-001',
          quantity: 2,
          consumptionDate: '2026-05-01',
          todayStr: '2026-05-01',
          operatorId: 'op-1',
          operatorName: 'Operator One',
        })
      ),
    /Insufficient eligible non-expired stock/
  );
});

test('9. Complete individual bottle traceability & immutable history preservation', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-007', 'ACETONA');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-007',
      quantity: 3,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-04',
      expirationDate: '2026-08-01',
      operatorId: 'op-in',
      operatorName: 'Receiver Sam',
    })
  );

  await store.runTransaction((tx, adapter) =>
    executeStrictFefoConsumptionInTransaction(tx, adapter, {
      referenceId: 'ref-007',
      quantity: 2,
      consumptionDate: '2026-03-15',
      todayStr: '2026-03-15',
      operatorId: 'op-out',
      operatorName: 'Operator Nadia',
    })
  );

  assert.equal(store.bottles.size, 3);
  const a1 = store.bottles.get('ref-007__A-1');
  assert.equal(a1.status, BOTTLE_STATUS.CONSUMED);
  assert.equal(a1.incomingMovementId, 'in_ref-007__A-1');
  assert.equal(a1.outgoingMovementId, 'out_ref-007__A-1_v2');
});

test('10. Concurrent outgoing operations without double consumption or negative stock', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 10,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-09-01',
      operatorId: 'op-in',
      operatorName: 'Receiver',
    })
  );

  const settled = await Promise.allSettled(
    Array.from({ length: 8 }, (_, idx) =>
      store.runTransaction((tx, adapter) =>
        executeStrictFefoConsumptionInTransaction(tx, adapter, {
          referenceId: 'ref-001',
          quantity: 2,
          consumptionDate: '2026-04-01',
          todayStr: '2026-04-01',
          operatorId: `op-${idx + 1}`,
          operatorName: `Operator ${idx + 1}`,
        })
      )
    )
  );

  const succeeded = settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const failed = settled.filter((r) => r.status === 'rejected');

  assert.equal(succeeded.length, 5);
  assert.equal(failed.length, 3);
});

// ============================================================================
// PART B: MANAGER-ONLY STOCK EDITING, DELETION (VOID), AND CORRECTION (12 TESTS)
// ============================================================================

test('11. [Manager Test 1] Manager can edit a bottle (dates, +6m rule, and controlled reference transfer)', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');
  store.seedReference('ref-002', 'ACETONA');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      productionDate: '2026-01-10',
      receivingDate: '2026-01-15',
      expirationDate: '2026-07-10',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  // Manager edits productionDate -> 2026-02-01, receivingDate -> 2026-02-05, expirationDate -> 2026-08-01 (+6m)
  const editRes = await store.runTransaction((tx, adapter) =>
    executeEditBottleInTransaction(tx, adapter, {
      bottleDocId: 'ref-001__A-1',
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      reason: 'Corrected production and receiving dates from supplier packing slip',
      actor: MANAGER_ACTOR,
    })
  );

  assert.equal(editRes.bottle.bottleId, 'A-1');
  assert.equal(editRes.bottle.productionDate, '2026-02-01');
  assert.equal(editRes.bottle.receivingDate, '2026-02-05');
  assert.equal(editRes.bottle.expirationDate, '2026-08-01');

  // Verify date validation: productionDate > receivingDate is rejected
  await assert.rejects(
    () =>
      store.runTransaction((tx, adapter) =>
        executeEditBottleInTransaction(tx, adapter, {
          bottleDocId: 'ref-001__A-1',
          productionDate: '2026-03-10',
          receivingDate: '2026-03-01',
          expirationDate: '2026-09-10',
          reason: 'Invalid production after receiving',
          actor: MANAGER_ACTOR,
        })
      ),
    /Production date cannot be after receiving date/
  );

  // Verify silent reference change without explicit confirmation is blocked
  await assert.rejects(
    () =>
      store.runTransaction((tx, adapter) =>
        executeEditBottleInTransaction(tx, adapter, {
          bottleDocId: 'ref-001__A-1',
          referenceId: 'ref-002',
          productionDate: '2026-02-01',
          receivingDate: '2026-02-05',
          expirationDate: '2026-08-01',
          reason: 'Attempt silent reference move',
          explicitReferenceChangeConfirmed: false,
          actor: MANAGER_ACTOR,
        })
      ),
    /requires explicit confirmation/
  );
});

test('12. [Manager Test 2] Operator cannot edit a bottle', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 1,
      productionDate: '2026-01-10',
      receivingDate: '2026-01-15',
      expirationDate: '2026-07-10',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  await assert.rejects(
    () =>
      store.runTransaction((tx, adapter) =>
        executeEditBottleInTransaction(tx, adapter, {
          bottleDocId: 'ref-001__A-1',
          productionDate: '2026-02-01',
          receivingDate: '2026-02-05',
          expirationDate: '2026-08-01',
          reason: 'Operator trying to edit bottle',
          actor: OPERATOR_ACTOR,
        })
      ),
    /PERMISSION_DENIED: Manager authorization is required/
  );

  // Bottle dates remain unchanged
  const bottle = store.bottles.get('ref-001__A-1');
  assert.equal(bottle.productionDate, '2026-01-10');
  assert.equal(store.stockAudits.size, 0);
});

test('13. [Manager Test 3] Manager can void an unconsumed bottle (and cannot void an already consumed bottle directly)', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      productionDate: '2026-01-10',
      receivingDate: '2026-01-15',
      expirationDate: '2026-07-10',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  // Void A-1 as Manager
  const voidRes = await store.runTransaction((tx, adapter) =>
    executeVoidBottleInTransaction(tx, adapter, {
      bottleDocId: 'ref-001__A-1',
      reason: 'Container punctured during fork-lift unloading',
      actor: MANAGER_ACTOR,
    })
  );
  assert.equal(voidRes.bottle.status, BOTTLE_STATUS.VOIDED);

  // Consume A-2 via Strict FEFO
  await store.runTransaction((tx, adapter) =>
    executeStrictFefoConsumptionInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 1,
      consumptionDate: '2026-02-01',
      todayStr: '2026-02-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  // Attempting to void already-consumed A-2 through standard voiding MUST be blocked
  await assert.rejects(
    () =>
      store.runTransaction((tx, adapter) =>
        executeVoidBottleInTransaction(tx, adapter, {
          bottleDocId: 'ref-001__A-2',
          reason: 'Try voiding consumed bottle directly',
          actor: MANAGER_ACTOR,
        })
      ),
    /Cannot void already consumed bottle/
  );
});

test('14. [Manager Test 4] Operator cannot void a bottle', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 1,
      productionDate: '2026-01-10',
      receivingDate: '2026-01-15',
      expirationDate: '2026-07-10',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  await assert.rejects(
    () =>
      store.runTransaction((tx, adapter) =>
        executeVoidBottleInTransaction(tx, adapter, {
          bottleDocId: 'ref-001__A-1',
          reason: 'Operator trying to void bottle',
          actor: OPERATOR_ACTOR,
        })
      ),
    /PERMISSION_DENIED: Manager authorization is required/
  );

  assert.equal(store.bottles.get('ref-001__A-1').status, BOTTLE_STATUS.IN_STOCK);
});

test('15. [Manager Test 5] Voided bottles disappear from available stock and can never be consumed', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 3,
      productionDate: '2026-01-10',
      receivingDate: '2026-01-15',
      expirationDate: '2026-07-10',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  // Void A-1
  await store.runTransaction((tx, adapter) =>
    executeVoidBottleInTransaction(tx, adapter, {
      bottleDocId: 'ref-001__A-1',
      reason: 'Damaged seal',
      actor: MANAGER_ACTOR,
    })
  );

  const allBottles = Array.from(store.bottles.entries()).map(([id, b]) => ({ id, ...b }));
  const eligible = getEligibleFefoBottles(allBottles, 'ref-001', '2026-02-01');

  // Available stock drops from 3 to 2, and A-1 is excluded
  assert.equal(eligible.length, 2);
  assert.deepEqual(
    eligible.map((b) => b.bottleId),
    ['A-2', 'A-3']
  );

  // Explicitly attempting to consume VOIDED bottle A-1 is rejected
  assert.throws(
    () =>
      validateStrictFefoSelection({
        allBottles,
        referenceId: 'ref-001',
        requestedBottleDocIds: ['ref-001__A-1'],
        todayStr: '2026-02-01',
      }),
    /not available for consumption \(current status: VOIDED\)/
  );
});

test('16. [Manager Test 6] Voided bottles remain visible in historical records (never deleted from Firestore)', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      productionDate: '2026-01-10',
      receivingDate: '2026-01-15',
      expirationDate: '2026-07-10',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  await store.runTransaction((tx, adapter) =>
    executeVoidBottleInTransaction(tx, adapter, {
      bottleDocId: 'ref-001__A-1',
      reason: 'Entry duplicate voided by Manager',
      actor: MANAGER_ACTOR,
    })
  );

  // Bottle A-1 still exists in Firestore with full metadata and VOIDED effectiveStatus
  assert.equal(store.bottles.size, 2);
  const voidedBottle = store.bottles.get('ref-001__A-1');
  assert.ok(voidedBottle);
  assert.equal(voidedBottle.bottleId, 'A-1');
  assert.equal(voidedBottle.status, BOTTLE_STATUS.VOIDED);
  const eff = computeBottleEffectiveStatus(voidedBottle, '2026-02-01');
  assert.equal(eff.effectiveStatus, BOTTLE_STATUS.VOIDED);
  assert.equal(eff.isEligibleForFefo, false);

  // Attempting to permanently delete the bottle document is forbidden
  assert.throws(
    () => store.attemptDirectDelete('bottles', 'ref-001__A-1'),
    /PERMISSION_DENIED/
  );
});

test('17. [Manager Test 7] Bottle IDs never change across edits, voids, corrections, or subsequent incoming stock', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 3,
      productionDate: '2026-01-10',
      receivingDate: '2026-01-15',
      expirationDate: '2026-07-10',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  // Void A-1 and edit A-2
  await store.runTransaction((tx, adapter) =>
    executeVoidBottleInTransaction(tx, adapter, {
      bottleDocId: 'ref-001__A-1',
      reason: 'Void A-1',
      actor: MANAGER_ACTOR,
    })
  );
  await store.runTransaction((tx, adapter) =>
    executeEditBottleInTransaction(tx, adapter, {
      bottleDocId: 'ref-001__A-2',
      productionDate: '2026-01-01',
      receivingDate: '2026-01-05',
      expirationDate: '2026-07-01',
      reason: 'Edit A-2 dates',
      actor: MANAGER_ACTOR,
    })
  );

  // Receive 2 more bottles -> must be assigned A-4 and A-5 (never reusing A-1 or renumbering A-2/A-3)
  const nextIn = await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  assert.deepEqual(
    nextIn.bottles.map((b) => b.bottleId),
    ['A-4', 'A-5']
  );
  assert.equal(store.bottles.get('ref-001__A-1').bottleId, 'A-1');
  assert.equal(store.bottles.get('ref-001__A-2').bottleId, 'A-2');
  assert.equal(store.bottles.get('ref-001__A-3').bottleId, 'A-3');
});

test('18. [Manager Test 8] Original incoming movements remain unchanged after edits, voids, and consumption reversals', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      productionDate: '2026-01-10',
      receivingDate: '2026-01-15',
      expirationDate: '2026-07-10',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  const originalMovementA1 = structuredClone(store.movements.get('in_ref-001__A-1'));
  const originalMovementA2 = structuredClone(store.movements.get('in_ref-001__A-2'));

  // Edit A-1 then void A-1
  await store.runTransaction((tx, adapter) =>
    executeEditBottleInTransaction(tx, adapter, {
      bottleDocId: 'ref-001__A-1',
      productionDate: '2026-01-12',
      receivingDate: '2026-01-18',
      expirationDate: '2026-07-12',
      reason: 'Date correction',
      actor: MANAGER_ACTOR,
    })
  );
  await store.runTransaction((tx, adapter) =>
    executeVoidBottleInTransaction(tx, adapter, {
      bottleDocId: 'ref-001__A-1',
      reason: 'Damaged bottle',
      actor: MANAGER_ACTOR,
    })
  );

  // Consume A-2 then reverse consumption via Stock Correction
  const consumeRes = await store.runTransaction((tx, adapter) =>
    executeStrictFefoConsumptionInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 1,
      consumptionDate: '2026-02-10',
      todayStr: '2026-02-10',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );
  const consumedMoveId = consumeRes.consumedBottles[0].outgoingMovementId;
  assert.equal(consumedMoveId, 'out_ref-001__A-2_v4');
  await store.runTransaction((tx, adapter) =>
    executeStockCorrectionInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      bottleDocIds: ['ref-001__A-2'],
      correctionSubType: CORRECTION_SUBTYPE.CONSUMPTION_REVERSAL,
      reason: 'Operator scanned wrong reference during consumption',
      actor: MANAGER_ACTOR,
    })
  );

  // Original incoming movements for A-1 and A-2 are 100% untouched
  assert.deepEqual(store.movements.get('in_ref-001__A-1'), originalMovementA1);
  assert.deepEqual(store.movements.get('in_ref-001__A-2'), originalMovementA2);
  // Historical outgoing movement for A-2 is also preserved
  assert.ok(store.movements.has(consumedMoveId));
});

test('19. [Manager Test 9] Every edit, void, and stock correction creates an immutable audit record', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      productionDate: '2026-01-10',
      receivingDate: '2026-01-15',
      expirationDate: '2026-07-10',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  // 1) Edit A-1
  const { audit: editAudit } = await store.runTransaction((tx, adapter) =>
    executeEditBottleInTransaction(tx, adapter, {
      bottleDocId: 'ref-001__A-1',
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      reason: 'Updated production batch dates',
      actor: MANAGER_ACTOR,
    })
  );

  assert.equal(editAudit.actionType, AUDIT_ACTION.EDIT_BOTTLE);
  assert.equal(editAudit.bottleId, 'A-1');
  assert.equal(editAudit.referenceId, 'ref-001');
  assert.equal(editAudit.previousValues.expirationDate, '2026-07-10');
  assert.equal(editAudit.newValues.expirationDate, '2026-08-01');
  assert.equal(editAudit.reason, 'Updated production batch dates');
  assert.equal(editAudit.managerId, 'test-manager-01');
  assert.equal(editAudit.managerName, 'Warehouse Manager');
  assert.ok(editAudit.createdAt);

  // 2) Void A-2
  const { audit: voidAudit } = await store.runTransaction((tx, adapter) =>
    executeVoidBottleInTransaction(tx, adapter, {
      bottleDocId: 'ref-001__A-2',
      reason: 'Broken bottle cap',
      actor: MANAGER_ACTOR,
    })
  );

  assert.equal(voidAudit.actionType, AUDIT_ACTION.VOID_BOTTLE);
  assert.equal(voidAudit.bottleId, 'A-2');
  assert.equal(voidAudit.previousValues.status, BOTTLE_STATUS.IN_STOCK);
  assert.equal(voidAudit.newValues.status, BOTTLE_STATUS.VOIDED);
  assert.equal(voidAudit.reason, 'Broken bottle cap');

  // 3) Stock Correction (Block A-1)
  const corrRes = await store.runTransaction((tx, adapter) =>
    executeStockCorrectionInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      bottleDocIds: ['ref-001__A-1'],
      correctionSubType: CORRECTION_SUBTYPE.BLOCK_ADJUSTMENT,
      reason: 'Quarantine for quality check',
      actor: MANAGER_ACTOR,
    })
  );

  assert.equal(corrRes.audits.length, 1);
  assert.equal(corrRes.audits[0].actionType, AUDIT_ACTION.STOCK_CORRECTION);
  assert.equal(corrRes.audits[0].newValues.status, BOTTLE_STATUS.BLOCKED);
  assert.equal(store.stockAudits.size, 3);

  // Audit records are strictly immutable (no update, no delete)
  assert.throws(
    () => store.attemptDirectUpdate('stockAudits', editAudit.id),
    /PERMISSION_DENIED/
  );
  assert.throws(
    () => store.attemptDirectDelete('stockAudits', editAudit.id),
    /PERMISSION_DENIED/
  );
});

test('20. [Manager Test 10] FEFO continues working correctly after edits, voids, and corrections', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  // Receive A-1, A-2, A-3 all expiring 2026-08-01
  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 3,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  // Manager edits A-3 so it has an EARLIER expiration date (2026-06-15)
  await store.runTransaction((tx, adapter) =>
    executeEditBottleInTransaction(tx, adapter, {
      bottleDocId: 'ref-001__A-3',
      productionDate: '2025-12-15',
      receivingDate: '2026-01-02',
      expirationDate: '2026-06-15',
      reason: 'Corrected label date from older production lot',
      actor: MANAGER_ACTOR,
    })
  );

  // Manager voids A-1
  await store.runTransaction((tx, adapter) =>
    executeVoidBottleInTransaction(tx, adapter, {
      bottleDocId: 'ref-001__A-1',
      reason: 'Damaged during inspection',
      actor: MANAGER_ACTOR,
    })
  );

  // Now eligible bottles are A-3 (exp 2026-06-15) and A-2 (exp 2026-08-01).
  // Requesting 2 bottles via Strict FEFO must select ['A-3', 'A-2'] in that exact order!
  const consumed = await store.runTransaction((tx, adapter) =>
    executeStrictFefoConsumptionInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      consumptionDate: '2026-03-01',
      todayStr: '2026-03-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  assert.deepEqual(
    consumed.consumedBottles.map((b) => b.bottleId),
    ['A-3', 'A-2']
  );
});

test('21. [Manager Test 11] Concurrent corrections and consumptions cannot create inconsistent inventory', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 6,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  // Simultaneously:
  // - Manager voids A-1 and A-2
  // - Manager edits A-6 to expire earlier (2026-07-01)
  // - Two operators each try to consume 2 bottles via FEFO
  const ops = await Promise.allSettled([
    store.runTransaction((tx, adapter) =>
      executeVoidBottleInTransaction(tx, adapter, {
        bottleDocId: 'ref-001__A-1',
        reason: 'Concurrent void A-1',
        actor: MANAGER_ACTOR,
      })
    ),
    store.runTransaction((tx, adapter) =>
      executeVoidBottleInTransaction(tx, adapter, {
        bottleDocId: 'ref-001__A-2',
        reason: 'Concurrent void A-2',
        actor: MANAGER_ACTOR,
      })
    ),
    store.runTransaction((tx, adapter) =>
      executeEditBottleInTransaction(tx, adapter, {
        bottleDocId: 'ref-001__A-6',
        productionDate: '2026-01-01',
        receivingDate: '2026-01-05',
        expirationDate: '2026-07-01',
        reason: 'Concurrent date edit on A-6',
        actor: MANAGER_ACTOR,
      })
    ),
    store.runTransaction((tx, adapter) =>
      executeStrictFefoConsumptionInTransaction(tx, adapter, {
        referenceId: 'ref-001',
        quantity: 2,
        consumptionDate: '2026-03-01',
        todayStr: '2026-03-01',
        operatorId: 'test-operator-01',
        operatorName: 'Operator 1',
      })
    ),
    store.runTransaction((tx, adapter) =>
      executeStrictFefoConsumptionInTransaction(tx, adapter, {
        referenceId: 'ref-001',
        quantity: 2,
        consumptionDate: '2026-03-01',
        todayStr: '2026-03-01',
        operatorId: 'test-operator-01',
        operatorName: 'Operator 2',
      })
    ),
  ]);

  assert.ok(ops.every((o) => o.status === 'fulfilled'));

  // Verify final state consistency:
  // 2 bottles VOIDED (A-1, A-2), 4 bottles CONSUMED (A-3, A-4, A-5, A-6), 0 IN_STOCK, 0 double-consumed
  const bottles = Array.from(store.bottles.values());
  const voided = bottles.filter((b) => b.status === BOTTLE_STATUS.VOIDED);
  const consumed = bottles.filter((b) => b.status === BOTTLE_STATUS.CONSUMED);
  const inStock = bottles.filter((b) => b.status === BOTTLE_STATUS.IN_STOCK);

  assert.equal(voided.length, 2);
  assert.equal(consumed.length, 4);
  assert.equal(inStock.length, 0);
  // Voided bottles were never consumed
  assert.ok(voided.every((b) => b.outgoingMovementId === ''));
});

test('22. [Manager Test 12] Authentication and backend permissions are strictly enforced across all manager workflows', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  const unauthorizedActors = [
    null,
    undefined,
    {},
    OPERATOR_ACTOR,
    { uid: 'test-manager-01', role: 'MANAGER', active: false },
    { uid: 'spoof-user', role: 'ADMIN', active: true },
  ];

  for (const badActor of unauthorizedActors) {
    await assert.rejects(
      () =>
        store.runTransaction((tx, adapter) =>
          executeEditBottleInTransaction(tx, adapter, {
            bottleDocId: 'ref-001__A-1',
            productionDate: '2026-02-02',
            receivingDate: '2026-02-06',
            expirationDate: '2026-08-02',
            reason: 'Unauthorized edit attempt',
            actor: badActor,
          })
        ),
      /PERMISSION_DENIED/
    );

    await assert.rejects(
      () =>
        store.runTransaction((tx, adapter) =>
          executeVoidBottleInTransaction(tx, adapter, {
            bottleDocId: 'ref-001__A-1',
            reason: 'Unauthorized void attempt',
            actor: badActor,
          })
        ),
      /PERMISSION_DENIED/
    );

    await assert.rejects(
      () =>
        store.runTransaction((tx, adapter) =>
          executeStockCorrectionInTransaction(tx, adapter, {
            referenceId: 'ref-001',
            bottleDocIds: ['ref-001__A-1'],
            correctionSubType: CORRECTION_SUBTYPE.VOID_ADJUSTMENT,
            reason: 'Unauthorized correction attempt',
            actor: badActor,
          })
        ),
      /PERMISSION_DENIED/
    );
  }

  assert.equal(store.stockAudits.size, 0);
  assert.equal(store.bottles.get('ref-001__A-1').status, BOTTLE_STATUS.IN_STOCK);
});

// ============================================================================
// PART C: MANAGER STOCK QUANTITY ADJUSTMENT (10 TESTS)
// ============================================================================

test('23. [Adjust Stock 1] Increasing stock from 12 to 20 creates 8 individual IN_STOCK bottles recorded as stock adjustment', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 12,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  const res = await store.runTransaction((tx, adapter) =>
    executeStockQuantityAdjustmentInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      newQuantity: 20,
      expectedCurrentQuantity: 12,
      productionDate: '2026-03-01',
      receivingDate: '2026-03-05',
      expirationDate: '2026-09-01',
      todayStr: '2026-03-10',
      reason: 'Cycle count found 8 unrecorded bottles on rack B',
      actor: MANAGER_ACTOR,
    })
  );

  assert.equal(res.direction, ADJUSTMENT_DIRECTION.INCREASE);
  assert.equal(res.previousQuantity, 12);
  assert.equal(res.newQuantity, 20);
  assert.equal(res.quantityDifference, 8);
  assert.deepEqual(res.affectedBottleIds, ['A-13', 'A-14', 'A-15', 'A-16', 'A-17', 'A-18', 'A-19', 'A-20']);

  // Available IN_STOCK count derived strictly from individual bottle records is now 20
  const allBottles = Array.from(store.bottles.entries()).map(([id, b]) => ({ id, ...b }));
  const available = getEligibleFefoBottles(allBottles, 'ref-001', '2026-03-10');
  assert.equal(available.length, 20);

  // Every newly added bottle links to an ADJUSTMENT_IN movement (NOT a supplier INCOMING delivery)
  for (const bid of res.affectedBottleIds) {
    const docId = makeBottleDocId('ref-001', bid);
    const bottle = store.bottles.get(docId);
    assert.equal(bottle.status, BOTTLE_STATUS.IN_STOCK);
    assert.equal(bottle.expirationDate, '2026-09-01');
    assert.equal(bottle.incomingMovementId, `adj_${docId}`);
    const mov = store.movements.get(`adj_${docId}`);
    assert.ok(mov);
    assert.equal(mov.type, 'ADJUSTMENT_IN');
    assert.equal(mov.quantity, 1);
  }

  // Supplier INCOMING movements remain exactly 12
  const incomingOnly = Array.from(store.movements.values()).filter((m) => m.type === 'INCOMING');
  assert.equal(incomingOnly.length, 12);
});

test('24. [Adjust Stock 2] Decreasing stock from 15 to 12 voids 3 exact IN_STOCK bottles while preserving incoming & consumed history', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  // Receive 17 bottles, consume 2 -> 15 available IN_STOCK (A-3..A-17), 2 CONSUMED (A-1, A-2)
  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 17,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );
  await store.runTransaction((tx, adapter) =>
    executeStrictFefoConsumptionInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      consumptionDate: '2026-03-01',
      todayStr: '2026-03-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  const originalIncomingA17 = structuredClone(store.movements.get('in_ref-001__A-17'));

  const res = await store.runTransaction((tx, adapter) =>
    executeStockQuantityAdjustmentInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      newQuantity: 12,
      expectedCurrentQuantity: 15,
      selectedBottleDocIds: ['ref-001__A-15', 'ref-001__A-16', 'ref-001__A-17'],
      todayStr: '2026-03-10',
      reason: '3 leaking bottles found during physical warehouse audit',
      actor: MANAGER_ACTOR,
    })
  );

  assert.equal(res.direction, ADJUSTMENT_DIRECTION.DECREASE);
  assert.equal(res.previousQuantity, 15);
  assert.equal(res.newQuantity, 12);
  assert.equal(res.quantityDifference, -3);
  assert.deepEqual(res.affectedBottleIds, ['A-15', 'A-16', 'A-17']);

  // No bottle records were permanently deleted (still 17 total docs)
  assert.equal(store.bottles.size, 17);

  // Affected 3 are VOIDED, 12 remain IN_STOCK, 2 remain CONSUMED untouched
  const bottles = Array.from(store.bottles.values());
  assert.equal(bottles.filter((b) => b.status === BOTTLE_STATUS.IN_STOCK).length, 12);
  assert.equal(bottles.filter((b) => b.status === BOTTLE_STATUS.VOIDED).length, 3);
  assert.equal(bottles.filter((b) => b.status === BOTTLE_STATUS.CONSUMED).length, 2);

  // Original incoming movement for A-17 is untouched, and ADJUSTMENT_OUT movement was recorded
  assert.deepEqual(store.movements.get('in_ref-001__A-17'), originalIncomingA17);
  assert.equal(store.movements.get('adj_out_ref-001__A-17').type, 'ADJUSTMENT_OUT');

  // Attempting to select a CONSUMED bottle during decrease is strictly rejected
  await assert.rejects(
    () =>
      store.runTransaction((tx, adapter) =>
        executeStockQuantityAdjustmentInTransaction(tx, adapter, {
          referenceId: 'ref-001',
          newQuantity: 11,
          selectedBottleDocIds: ['ref-001__A-1'],
          todayStr: '2026-03-10',
          reason: 'Trying to touch consumed bottle A-1',
          actor: MANAGER_ACTOR,
        })
      ),
    /not an eligible available IN_STOCK bottle/
  );
});

test('25. [Adjust Stock 3] Setting stock to zero marks all available IN_STOCK bottles VOIDED with 0 available remaining', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-002', 'ACETONA');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-002',
      quantity: 5,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  const res = await store.runTransaction((tx, adapter) =>
    executeStockQuantityAdjustmentInTransaction(tx, adapter, {
      referenceId: 'ref-002',
      newQuantity: 0,
      expectedCurrentQuantity: 5,
      todayStr: '2026-03-10',
      reason: 'Entire shelf spilled during pallet accident',
      actor: MANAGER_ACTOR,
    })
  );

  assert.equal(res.previousQuantity, 5);
  assert.equal(res.newQuantity, 0);
  assert.equal(res.quantityDifference, -5);
  assert.equal(res.affectedBottleIds.length, 5);

  const allBottles = Array.from(store.bottles.entries()).map(([id, b]) => ({ id, ...b }));
  assert.equal(getEligibleFefoBottles(allBottles, 'ref-002', '2026-03-10').length, 0);
  assert.equal(store.bottles.size, 5);
  assert.ok(allBottles.every((b) => b.status === BOTTLE_STATUS.VOIDED));
});

test('26. [Adjust Stock 4] Rejects negative quantities, non-integers, expired additions, and zero-difference requests', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 4,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  for (const invalidQty of [-1, -10, 2.5, Number.NaN, 'abc']) {
    await assert.rejects(
      () =>
        store.runTransaction((tx, adapter) =>
          executeStockQuantityAdjustmentInTransaction(tx, adapter, {
            referenceId: 'ref-001',
            newQuantity: invalidQty,
            todayStr: '2026-03-10',
            reason: 'Invalid quantity test',
            actor: MANAGER_ACTOR,
          })
        ),
      /whole number greater than or equal to 0/
    );
  }

  // Zero-diff rejected
  await assert.rejects(
    () =>
      store.runTransaction((tx, adapter) =>
        executeStockQuantityAdjustmentInTransaction(tx, adapter, {
          referenceId: 'ref-001',
          newQuantity: 4,
          todayStr: '2026-03-10',
          reason: 'No change test',
          actor: MANAGER_ACTOR,
        })
      ),
    /already 4 bottle\(s\)/
  );

  // Adding already-expired bottles via increase is strictly rejected
  await assert.rejects(
    () =>
      store.runTransaction((tx, adapter) =>
        executeStockQuantityAdjustmentInTransaction(tx, adapter, {
          referenceId: 'ref-001',
          newQuantity: 6,
          productionDate: '2025-01-01',
          receivingDate: '2025-01-05',
          expirationDate: '2025-07-01',
          todayStr: '2026-03-10',
          reason: 'Attempt to add expired bottles as available stock',
          actor: MANAGER_ACTOR,
        })
      ),
    /Expired bottles cannot be added as available stock/
  );
});

test('27. [Adjust Stock 5] Correct individual bottle ID generation including A-100 -> B-1 rollover', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 98,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  // Increase from 98 -> 103 must generate A-99, A-100, B-1, B-2, B-3
  const res = await store.runTransaction((tx, adapter) =>
    executeStockQuantityAdjustmentInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      newQuantity: 103,
      productionDate: '2026-03-01',
      receivingDate: '2026-03-05',
      expirationDate: '2026-09-01',
      todayStr: '2026-03-10',
      reason: 'Audit found 5 extra bottles at rollover boundary',
      actor: MANAGER_ACTOR,
    })
  );

  assert.deepEqual(res.affectedBottleIds, ['A-99', 'A-100', 'B-1', 'B-2', 'B-3']);
  assert.equal(store.counters.get('ref-001').lastSequence, 103);
});

test('28. [Adjust Stock 6] No duplicate or reused Bottle IDs across decreases, increases, and deliveries', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  // Receive 5 -> A-1..A-5
  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 5,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  // Decrease 5 -> 2 (voids A-5, A-4, A-3)
  await store.runTransaction((tx, adapter) =>
    executeStockQuantityAdjustmentInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      newQuantity: 2,
      todayStr: '2026-03-10',
      reason: 'Audit decrease by 3',
      actor: MANAGER_ACTOR,
    })
  );

  // Increase 2 -> 5 MUST assign A-6, A-7, A-8 (NEVER reusing A-3, A-4, A-5)
  const incRes = await store.runTransaction((tx, adapter) =>
    executeStockQuantityAdjustmentInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      newQuantity: 5,
      productionDate: '2026-03-01',
      receivingDate: '2026-03-05',
      expirationDate: '2026-09-01',
      todayStr: '2026-03-10',
      reason: 'Audit found 3 bottles on secondary rack',
      actor: MANAGER_ACTOR,
    })
  );

  assert.deepEqual(incRes.affectedBottleIds, ['A-6', 'A-7', 'A-8']);

  // Next supplier delivery gets A-9, A-10
  const nextDel = await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      productionDate: '2026-03-02',
      receivingDate: '2026-03-06',
      expirationDate: '2026-09-02',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );
  assert.deepEqual(
    nextDel.bottles.map((b) => b.bottleId),
    ['A-9', 'A-10']
  );

  const allIds = Array.from(store.bottles.values()).map((b) => b.bottleId);
  assert.equal(new Set(allIds).size, allIds.length);
  assert.equal(allIds.length, 10);
});

test('29. [Adjust Stock 7] Complete immutable adjustment audit history is recorded for every adjustment', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 10,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  const { adjustment } = await store.runTransaction((tx, adapter) =>
    executeStockQuantityAdjustmentInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      newQuantity: 7,
      todayStr: '2026-03-10',
      reason: 'Quarterly cycle count variance reconciliation',
      actor: MANAGER_ACTOR,
    })
  );

  assert.equal(store.stockAdjustments.size, 1);
  assert.equal(adjustment.referenceId, 'ref-001');
  assert.equal(adjustment.referenceName, 'MONTAROLE UPE 2000');
  assert.equal(adjustment.previousQuantity, 10);
  assert.equal(adjustment.newQuantity, 7);
  assert.equal(adjustment.quantityDifference, -3);
  assert.equal(adjustment.affectedBottleIds.length, 3);
  assert.equal(adjustment.reason, 'Quarterly cycle count variance reconciliation');
  assert.equal(adjustment.managerId, 'test-manager-01');
  assert.equal(adjustment.managerName, 'Warehouse Manager');
  assert.equal(adjustment.previousValues.availableQuantity, 10);
  assert.equal(adjustment.newValues.availableQuantity, 7);
  assert.ok(adjustment.createdAt);

  // StockAdjustment audit records are strictly immutable
  assert.throws(
    () => store.attemptDirectUpdate('stockAdjustments', adjustment.id),
    /PERMISSION_DENIED/
  );
  assert.throws(
    () => store.attemptDirectDelete('stockAdjustments', adjustment.id),
    /PERMISSION_DENIED/
  );
});

test('30. [Adjust Stock 8] Operator permission is strictly rejected on stock quantity adjustments', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 5,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  for (const unauthorized of [OPERATOR_ACTOR, null, { uid: 'test-manager-01', role: 'MANAGER', active: false }]) {
    await assert.rejects(
      () =>
        store.runTransaction((tx, adapter) =>
          executeStockQuantityAdjustmentInTransaction(tx, adapter, {
            referenceId: 'ref-001',
            newQuantity: 8,
            productionDate: '2026-03-01',
            receivingDate: '2026-03-05',
            expirationDate: '2026-09-01',
            todayStr: '2026-03-10',
            reason: 'Unauthorized operator adjustment attempt',
            actor: unauthorized,
          })
        ),
      /PERMISSION_DENIED/
    );
  }

  assert.equal(store.bottles.size, 5);
  assert.equal(store.stockAdjustments.size, 0);
});

test('31. [Adjust Stock 9] Strict FEFO remains completely accurate after both upward and downward stock adjustments', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  // Receive A-1, A-2, A-3 expiring 2026-09-01
  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 3,
      productionDate: '2026-03-01',
      receivingDate: '2026-03-05',
      expirationDate: '2026-09-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  // Manager increases stock 3 -> 5 adding A-4, A-5 with EARLIER expiration (2026-06-15)
  await store.runTransaction((tx, adapter) =>
    executeStockQuantityAdjustmentInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      newQuantity: 5,
      productionDate: '2025-12-15',
      receivingDate: '2026-03-06',
      expirationDate: '2026-06-15',
      todayStr: '2026-03-10',
      reason: 'Found 2 older-lot bottles from December production',
      actor: MANAGER_ACTOR,
    })
  );

  // Manager decreases stock 5 -> 4 voiding A-4 specifically
  await store.runTransaction((tx, adapter) =>
    executeStockQuantityAdjustmentInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      newQuantity: 4,
      selectedBottleDocIds: ['ref-001__A-4'],
      todayStr: '2026-03-10',
      reason: 'Bottle A-4 seal cracked',
      actor: MANAGER_ACTOR,
    })
  );

  // Consuming 2 via Strict FEFO MUST pick A-5 (exp 2026-06-15) first, then A-1 (exp 2026-09-01), skipping VOIDED A-4!
  const consumed = await store.runTransaction((tx, adapter) =>
    executeStrictFefoConsumptionInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      consumptionDate: '2026-03-15',
      todayStr: '2026-03-15',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  assert.deepEqual(
    consumed.consumedBottles.map((b) => b.bottleId),
    ['A-5', 'A-1']
  );

  // Verify default decrease helper picks reverse-FEFO (keeps earliest-expiring intact)
  const remainingAll = Array.from(store.bottles.entries()).map(([id, b]) => ({ id, ...b }));
  const decreasePreview = selectBottlesForStockDecrease(remainingAll, 'ref-001', 1, '2026-03-15');
  assert.deepEqual(
    decreasePreview.selected.map((b) => b.bottleId),
    ['A-3']
  );
});

test('32. [Adjust Stock 10] Concurrent stock adjustments and consumptions serialize cleanly with zero stock inconsistencies', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 10,
      productionDate: '2026-02-01',
      receivingDate: '2026-02-05',
      expirationDate: '2026-08-01',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );

  // Scenario A: Two managers submit adjustments expecting currentQuantity == 10 at the same instant.
  // Exactly ONE succeeds; the second cleanly rejects with a stale-inventory conflict error.
  const staleRace = await Promise.allSettled([
    store.runTransaction((tx, adapter) =>
      executeStockQuantityAdjustmentInTransaction(tx, adapter, {
        referenceId: 'ref-001',
        newQuantity: 14,
        expectedCurrentQuantity: 10,
        productionDate: '2026-03-01',
        receivingDate: '2026-03-05',
        expirationDate: '2026-09-01',
        todayStr: '2026-03-10',
        reason: 'Manager A cycle count +4',
        actor: MANAGER_ACTOR,
      })
    ),
    store.runTransaction((tx, adapter) =>
      executeStockQuantityAdjustmentInTransaction(tx, adapter, {
        referenceId: 'ref-001',
        newQuantity: 8,
        expectedCurrentQuantity: 10,
        todayStr: '2026-03-10',
        reason: 'Manager B cycle count -2',
        actor: MANAGER_ACTOR,
      })
    ),
  ]);

  const raceFulfilled = staleRace.filter((r) => r.status === 'fulfilled');
  const raceRejected = staleRace.filter((r) => r.status === 'rejected');
  assert.equal(raceFulfilled.length, 1);
  assert.equal(raceRejected.length, 1);
  assert.match(raceRejected[0].reason.message, /Concurrent inventory change detected/);

  // Scenario B: Concurrent upward target adjustment (to 15) + FEFO consumption (2) serialize cleanly via MVCC
  // Whether Scenario A left 14 or 8, neither (14-2=12) nor (8-2=6) equals 15, so both must succeed.
  const liveConcurrentUp = await Promise.allSettled([
    store.runTransaction((tx, adapter) =>
      executeStockQuantityAdjustmentInTransaction(tx, adapter, {
        referenceId: 'ref-001',
        newQuantity: 15,
        productionDate: '2026-03-01',
        receivingDate: '2026-03-05',
        expirationDate: '2026-09-01',
        todayStr: '2026-03-10',
        reason: 'Concurrent upward reconciliation to 15',
        actor: MANAGER_ACTOR,
      })
    ),
    store.runTransaction((tx, adapter) =>
      executeStrictFefoConsumptionInTransaction(tx, adapter, {
        referenceId: 'ref-001',
        quantity: 2,
        consumptionDate: '2026-03-10',
        todayStr: '2026-03-10',
        operatorId: 'test-operator-01',
        operatorName: 'Warehouse Operator',
      })
    ),
  ]);

  assert.ok(liveConcurrentUp.every((r) => r.status === 'fulfilled'));
  const afterUpAvailable = Array.from(store.bottles.values()).filter(
    (b) => b.status === BOTTLE_STATUS.IN_STOCK
  ).length;
  assert.ok(afterUpAvailable === 13 || afterUpAvailable === 15);

  // Scenario C: Concurrent downward target adjustment (to 5) + FEFO consumption (2) serialize cleanly
  const liveConcurrentDown = await Promise.allSettled([
    store.runTransaction((tx, adapter) =>
      executeStockQuantityAdjustmentInTransaction(tx, adapter, {
        referenceId: 'ref-001',
        newQuantity: 5,
        todayStr: '2026-03-10',
        reason: 'Concurrent downward reconciliation to 5',
        actor: MANAGER_ACTOR,
      })
    ),
    store.runTransaction((tx, adapter) =>
      executeStrictFefoConsumptionInTransaction(tx, adapter, {
        referenceId: 'ref-001',
        quantity: 2,
        consumptionDate: '2026-03-10',
        todayStr: '2026-03-10',
        operatorId: 'test-operator-01',
        operatorName: 'Warehouse Operator',
      })
    ),
  ]);

  assert.ok(liveConcurrentDown.every((r) => r.status === 'fulfilled'));

  // Verify total mathematical invariants across the entire store:
  // Zero duplicate bottle IDs, zero negative counts, and every bottle has a valid terminal/active status
  const allBottles = Array.from(store.bottles.values());
  const uniqueIds = new Set(allBottles.map((b) => b.bottleId));
  assert.equal(uniqueIds.size, allBottles.length);
  const availableCount = allBottles.filter((b) => b.status === BOTTLE_STATUS.IN_STOCK).length;
  assert.ok(availableCount === 3 || availableCount === 5);
  // Voided bottles were never consumed
  assert.ok(
    allBottles
      .filter((b) => b.status === BOTTLE_STATUS.VOIDED)
      .every((b) => b.outgoingMovementId === '')
  );
});

test('33. Consumption reversal followed by re-consumption creates unique versioned movement IDs without collision', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'MONTAROLE UPE 2000');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 3,
      productionDate: '2026-03-01',
      receivingDate: '2026-03-02',
      expirationDate: '2026-09-01',
      operatorId: 'test-manager-01',
      operatorName: 'Warehouse Manager',
    })
  );

  // First consumption of A-1
  const firstOut = await store.runTransaction((tx, adapter) =>
    executeStrictFefoConsumptionInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 1,
      consumptionDate: '2026-03-10',
      todayStr: '2026-03-10',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );
  assert.equal(firstOut.consumedBottles[0].bottleId, 'A-1');
  const firstMoveId = firstOut.consumedBottles[0].outgoingMovementId;
  assert.ok(store.movements.has(firstMoveId));

  // Reverse erroneous consumption of A-1 back to IN_STOCK
  await store.runTransaction((tx, adapter) =>
    executeStockCorrectionInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      bottleDocIds: ['ref-001__A-1'],
      correctionSubType: CORRECTION_SUBTYPE.CONSUMPTION_REVERSAL,
      reason: 'Operator scanned wrong reference bottle',
      actor: MANAGER_ACTOR,
    })
  );
  assert.equal(store.bottles.get('ref-001__A-1').status, BOTTLE_STATUS.IN_STOCK);
  assert.equal(store.bottles.get('ref-001__A-1').outgoingMovementId, '');

  // Re-consume A-1 later — must NOT collide with firstMoveId
  const secondOut = await store.runTransaction((tx, adapter) =>
    executeStrictFefoConsumptionInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 1,
      consumptionDate: '2026-03-12',
      todayStr: '2026-03-12',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );
  assert.equal(secondOut.consumedBottles[0].bottleId, 'A-1');
  const secondMoveId = secondOut.consumedBottles[0].outgoingMovementId;
  assert.notEqual(secondMoveId, firstMoveId);
  assert.ok(store.movements.has(firstMoveId));
  assert.ok(store.movements.has(secondMoveId));
});

test('34. Cross-reference bottle transfer remains consumable and adjustable in target reference', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'REF ALPHA');
  store.seedReference('ref-002', 'REF BETA');

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 2,
      productionDate: '2026-03-01',
      receivingDate: '2026-03-02',
      expirationDate: '2026-09-01',
      operatorId: 'test-manager-01',
      operatorName: 'Warehouse Manager',
    })
  );

  // Transfer A-1 from ref-001 to ref-002
  await store.runTransaction((tx, adapter) =>
    executeEditBottleInTransaction(tx, adapter, {
      bottleDocId: 'ref-001__A-1',
      referenceId: 'ref-002',
      productionDate: '2026-03-01',
      receivingDate: '2026-03-02',
      expirationDate: '2026-09-01',
      reason: 'Mislabelled under wrong product during receiving',
      actor: MANAGER_ACTOR,
      explicitReferenceChangeConfirmed: true,
    })
  );

  // Consume transferred bottle under ref-002
  const outRes = await store.runTransaction((tx, adapter) =>
    executeStrictFefoConsumptionInTransaction(tx, adapter, {
      referenceId: 'ref-002',
      quantity: 1,
      consumptionDate: '2026-03-15',
      todayStr: '2026-03-15',
      operatorId: 'test-operator-01',
      operatorName: 'Warehouse Operator',
    })
  );
  assert.equal(outRes.consumedBottles.length, 1);
  assert.equal(outRes.consumedBottles[0].id, 'ref-001__A-1');
  assert.equal(outRes.consumedBottles[0].referenceId, 'ref-002');
});

test('35. In-place date edit is allowed on an inactive reference, while transferring to an inactive reference is blocked', async () => {
  const store = new TransactionalMemoryStore();
  store.seedReference('ref-001', 'LEGACY PRODUCT', true);
  store.seedReference('ref-002', 'ARCHIVED TARGET', false);

  await store.runTransaction((tx, adapter) =>
    executeIncomingBottlesInTransaction(tx, adapter, {
      referenceId: 'ref-001',
      quantity: 1,
      productionDate: '2026-03-01',
      receivingDate: '2026-03-02',
      expirationDate: '2026-09-01',
      operatorId: 'test-manager-01',
      operatorName: 'Warehouse Manager',
    })
  );

  // Deactivate ref-001
  store.seedReference('ref-001', 'LEGACY PRODUCT', false);

  // Editing dates in-place on inactive ref-001 must succeed
  const edited = await store.runTransaction((tx, adapter) =>
    executeEditBottleInTransaction(tx, adapter, {
      bottleDocId: 'ref-001__A-1',
      referenceId: 'ref-001',
      productionDate: '2026-03-05',
      receivingDate: '2026-03-06',
      expirationDate: '2026-09-05',
      reason: 'Corrected supplier label date',
      actor: MANAGER_ACTOR,
    })
  );
  assert.equal(edited.bottle.expirationDate, '2026-09-05');

  // Transferring to inactive ref-002 must still be rejected
  await assert.rejects(
    () =>
      store.runTransaction((tx, adapter) =>
        executeEditBottleInTransaction(tx, adapter, {
          bottleDocId: 'ref-001__A-1',
          referenceId: 'ref-002',
          productionDate: '2026-03-05',
          receivingDate: '2026-03-06',
          expirationDate: '2026-09-05',
          reason: 'Should fail on inactive target',
          actor: MANAGER_ACTOR,
          explicitReferenceChangeConfirmed: true,
        })
      ),
    /Cannot transfer a bottle to an inactive reference/
  );
});

