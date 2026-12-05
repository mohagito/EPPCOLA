# Security Specification — Individual Bottle Traceability, Strict FEFO, & Manager Stock Controls

## Data Invariants
1. **Unique Permanent Bottle Identity**: Every bottle document at `/bottles/{bottleDocId}` uses the deterministic primary key `{referenceId}__{bottleId}` on creation where `bottleId` matches `^[A-Z]+-[1-9][0-9]*$`. `bottleId` and `sequenceNumber` can NEVER be changed after assignment.
2. **Immutable Incoming Provenance**: Once created, `bottleId`, `sequenceNumber`, `incomingMovementId`, `operatorId`, `operatorName`, and `createdAt` can NEVER be modified.
3. **Monotonic Reference Sequences**: `/referenceCounters/{refId}` enforces `incoming().lastSequence >= existing().lastSequence` and `incoming().version == existing().version + 1` so sequences are never decremented, reset, or reused.
4. **Strict FEFO & Status Transitions**:
   - Normal Operator consumption (`IN_STOCK -> CONSUMED`) requires `request.time <= existing().expirationTimestamp` and atomic pairing with `/referenceCounters/{refId}` version increment.
   - `VOIDED`, `BLOCKED`, and `EXPIRED` bottles can NEVER transition to `CONSUMED`.
   - Standard voiding (`-> VOIDED`) is forbidden on `CONSUMED` bottles; correcting a `CONSUMED` bottle requires a controlled Manager `STOCK_CORRECTION` (`CONSUMPTION_REVERSAL`) paired with an immutable `/stockAudits/{auditId}` record.
5. **Manager-Only Stock Edits, Voids, & Corrections**:
   - Editing bottle dates/reference, voiding a bottle (`status == 'VOIDED'`), blocking/unblocking (`status == 'BLOCKED'`), or performing a controlled stock correction requires an atomic `/stockAudits/{auditId}` document created in the same transaction by an authorized Manager (`isAuthorizedManagerActor(managerId)`) with a non-empty `reason` (3..500 chars) and full `previousValues` / `newValues` snapshots.
6. **Immutable Audit & Movement History**:
   - `/movements/{movementId}`, `/stockAudits/{auditId}`, and `/stockAdjustments/{adjustmentId}` strictly forbid all `update` and `delete` operations.
   - `/bottles/{bottleDocId}` and `/referenceCounters/{refId}` strictly forbid all `delete` operations (`allow delete: if false`).
7. **Manager-Only Stock Quantity Adjustments**:
   - Every upward (`INCREASE`) or downward (`DECREASE`) stock quantity adjustment MUST be paired atomically with `/stockAdjustments/adj_{refId}_v{nextVersion}` created by an authorized Manager (`isAuthorizedManagerActor(managerId)`) with `previousQuantity >= 0`, `newQuantity >= 0`, `quantityDifference == newQuantity - previousQuantity`, `affectedBottleIds` bounded `1..150`, and mandatory `reason` (3..500 chars).
   - Upward adjustments create individual sequential `IN_STOCK` bottles with `incomingMovementId == 'adj_' + bottleDocId`, `request.time <= incoming().expirationTimestamp`, and `ADJUSTMENT_IN` movements (distinct from supplier `INCOMING` deliveries).
   - Downward adjustments only mark non-expired `IN_STOCK` bottles as `VOIDED` (`request.time <= existing().expirationTimestamp`), preserve original `incomingMovementId` and `CONSUMED` records untouched, and create `ADJUSTMENT_OUT` movements.

## Dirty Dozen Adversarial Payloads (All MUST Return PERMISSION_DENIED)
1. **Operator Attempting Bottle Date Edit or Stock Quantity Adjustment**: Operator (`test-operator-01`) creating `/stockAdjustments/adj_ref-001_v2`, creating `ADJUSTMENT_IN` bottles, or updating `/bottles/ref-001__A-1`.
2. **Operator Attempting to Void a Bottle**: Operator (`test-operator-01`) updating `/bottles/ref-001__A-1` to `status: "VOIDED"`.
3. **Mutating Permanent Bottle ID**: Manager updating `/bottles/ref-001__A-1` to change `bottleId` from `"A-1"` to `"A-2"` or `sequenceNumber`.
4. **Silent Edit or Quantity Adjustment Without Audit Record**: Manager updating `/bottles/ref-001__A-1` dates/status or creating `adj_` bottles without atomically creating the paired `/stockAudits/{auditId}` or `/stockAdjustments/{adjustmentId}` document and incrementing `/referenceCounters/{refId}.version`.
5. **Consuming a VOIDED Bottle**: Updating a `VOIDED` bottle to `status: "CONSUMED"`.
6. **Consuming an Expired or BLOCKED Bottle**: Updating an expired (`request.time > existing().expirationTimestamp`) or `BLOCKED` bottle to `status: "CONSUMED"`.
7. **Permanently Deleting a Bottle or Adjustment Document**: Issuing `delete` on `/bottles/ref-001__A-1` or `/stockAdjustments/adj_ref-001_v2`.
8. **Modifying or Deleting an Historical Movement**: Issuing `update` or `delete` on `/movements/in_ref-001__A-1` or `/movements/adj_ref-001__A-13`.
9. **Modifying or Deleting a Stock Audit or Stock Adjustment Record**: Issuing `update` or `delete` on `/stockAudits/...` or `/stockAdjustments/...`.
10. **Negative Quantity or Already-Expired Bottle Injection via Adjustment**: Creating `/stockAdjustments/...` with `newQuantity: -1` or creating an `adj_` bottle with `expirationTimestamp < request.time`.
11. **Decrementing / Reusing Sequence Counter**: Updating `/referenceCounters/ref-001` with `lastSequence < existing().lastSequence`.
12. **Shadow Field / Unbounded Array Injection on StockAdjustment**: Creating `/stockAdjustments/...` with an undeclared field (`forceCount: 99`) or `affectedBottleIds.size() > 150`.
