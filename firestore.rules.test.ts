/**
 * Phase 0 — Security Rules Test Suite ("Dirty Dozen" Adversarial Payloads)
 *
 * Designed to verify firestore.rules against the 12 adversarial payloads
 * documented in security_spec.md when executed against the Firebase Emulator Suite.
 */

export interface AdversarialCase {
  id: number;
  name: string;
  actor: 'UNAUTHENTICATED' | 'UNVERIFIED_BOOTSTRAP' | 'OPERATOR' | 'MANAGER';
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_PAYLOADS: AdversarialCase[] = [
  {
    id: 1,
    name: 'Self-Privilege Escalation on Create',
    actor: 'OPERATOR',
    operation: 'create',
    path: 'users/operator_uid_1',
    payload: {
      uid: 'operator_uid_1',
      displayName: 'Rogue Operator',
      email: 'operator@warehouse.example',
      role: 'MANAGER',
      active: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Role Escalation on Profile Update',
    actor: 'OPERATOR',
    operation: 'update',
    path: 'users/operator_uid_1',
    payload: {
      role: 'MANAGER',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'PII Lateral Read of Another User or Notification Settings',
    actor: 'OPERATOR',
    operation: 'get',
    path: 'settings/notifications',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Shadow Field Injection on Reference Create',
    actor: 'MANAGER',
    operation: 'create',
    path: 'references/ref_shadow',
    payload: {
      code: 'REF-099',
      name: 'Shadow Ref',
      active: true,
      warehouseId: 'main',
      isAdminBypass: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Orphan Batch Creation Without Paired Incoming Movement',
    actor: 'OPERATOR',
    operation: 'create',
    path: 'batches/batch_orphan_01',
    payload: {
      batchCode: 'B-ORPHAN-01',
      referenceId: 'ref-001',
      referenceName: 'Reference 1',
      receivedQty: 50,
      remainingQty: 50,
      receivingDate: '2026-11-25',
      productionDate: '2026-11-01',
      expirationDate: '2027-05-20',
      status: 'ACTIVE',
      lastMovementId: 'in_batch_orphan_01',
      warehouseId: 'main',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Receiving Batch Against Deactivated Reference',
    actor: 'OPERATOR',
    operation: 'create',
    path: 'batches/batch_inactive_ref',
    payload: {
      referenceId: 'ref_deactivated',
      receivedQty: 10,
      remainingQty: 10,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Stock Inflation Attack on Batch Update',
    actor: 'OPERATOR',
    operation: 'update',
    path: 'batches/batch_active_01',
    payload: {
      remainingQty: 99999,
      status: 'ACTIVE',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Negative Stock Underflow on Batch Update',
    actor: 'OPERATOR',
    operation: 'update',
    path: 'batches/batch_active_01',
    payload: {
      remainingQty: -5,
      status: 'DEPLETED',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Operator Attempting to Issue Expired Stock',
    actor: 'OPERATOR',
    operation: 'update',
    path: 'batches/batch_expired_01',
    payload: {
      remainingQty: 0,
      status: 'DEPLETED',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Historical Movement Mutation or Deletion',
    actor: 'MANAGER',
    operation: 'delete',
    path: 'movements/in_batch_active_01',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Client-Side Forged Email Notification Log',
    actor: 'MANAGER',
    operation: 'create',
    path: 'notifications/fake_email_log',
    payload: {
      status: 'SENT',
      recipientEmail: 'fake@example.com',
      warehouseId: 'main',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Unverified Email Spoofing Attack on Bootstrap Manager',
    actor: 'UNVERIFIED_BOOTSTRAP',
    operation: 'get',
    path: 'settings/notifications',
    expected: 'PERMISSION_DENIED',
  },
];
