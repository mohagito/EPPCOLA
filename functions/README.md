# ColaStock Scheduled Cloud Functions (Phase 2)

This directory contains the server-side Firebase Cloud Function (`checkExpiringBatches`) responsible for daily expiration monitoring and automated manager email notifications.

## Setup & Deployment

1. Ensure your Firebase project is on the **Blaze** plan (required for Cloud Functions and Cloud Scheduler).
2. Install dependencies inside `functions/`:
   ```bash
   cd functions && npm install
   ```
3. Store your email provider credentials securely in Firebase Secrets (never put API keys in frontend code):
   ```bash
   firebase functions:secrets:set RESEND_API_KEY
   firebase functions:secrets:set ALERT_FROM_EMAIL
   ```
4. Deploy the scheduled function and Firestore security rules:
   ```bash
   firebase deploy --only functions,firestore:rules
   ```

## Behavior
- Runs daily at `07:00 UTC` via Cloud Scheduler.
- Reads `settings/thresholds` and `settings/notifications` from Firestore.
- Evaluates only active batches (`remainingQty > 0`) using exact calendar-date differences.
- Prevents duplicate emails per `(batchId, thresholdType, thresholdDays)` using deterministic document IDs in `notifications/`.
- Writes server-verified status to `settings/automation` so the Manager dashboard displays real execution status.
