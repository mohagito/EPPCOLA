import { auth, FIREBASE_PROJECT_ID, FIRESTORE_DATABASE_ID } from './config.js';

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

export function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path: path ?? null,
  };

  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function getReadableErrorMessage(error) {
  const raw = error instanceof Error ? error.message : String(error || 'Unexpected error');

  let message = raw;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.error === 'string') {
      message = parsed.error;
    }
  } catch {
    // Not a JSON-wrapped Firestore error
  }

  if (message.includes("Free daily read units per project")) {
    const upgradeUrl = `https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/firestore/databases/${FIRESTORE_DATABASE_ID}/data?openUpgradeDialog=true`;
    return `Firestore free daily read quota has been exceeded. Quota resets tomorrow, or you can upgrade your database here: ${upgradeUrl}`;
  }

  if (message.includes('Quota exceeded')) {
    return 'Firestore daily usage quota exceeded. Quota resets tomorrow (see Spark plan limits in Firebase Console).';
  }

  if (message.includes('Missing or insufficient permissions') || message.includes('permission-denied')) {
    return 'Permission denied by Firestore Security Rules. Verify your assigned role and that your input satisfies warehouse validation constraints.';
  }

  if (message.includes('the client is offline') || message.includes('unavailable')) {
    return 'Unable to reach Firestore right now. Check your network connection and retry.';
  }

  return message;
}
