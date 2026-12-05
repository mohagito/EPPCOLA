const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret, defineString } = require('firebase-functions/params');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

initializeApp();

const RESEND_API_KEY = defineSecret('RESEND_API_KEY');
const ALERT_FROM_EMAIL = defineSecret('ALERT_FROM_EMAIL');
const FIRESTORE_DATABASE_ID = defineString('FIRESTORE_DATABASE_ID', {
  default: 'ai-studio-4569d1ae-5836-4881-81d1-bb044fb4caa3',
});

const MS_PER_DAY = 86_400_000;

function getUtcTodayDateStr() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function diffCalendarDaysUtc(expirationDateStr, todayDateStr) {
  const [ey, em, ed] = expirationDateStr.split('-').map(Number);
  const [ty, tm, td] = todayDateStr.split('-').map(Number);
  const expMs = Date.UTC(ey, em - 1, ed);
  const todayMs = Date.UTC(ty, tm - 1, td);
  return Math.round((expMs - todayMs) / MS_PER_DAY);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function sendResendEmail({ apiKey, from, to, subject, html }) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to: [to], subject, html }),
  });

  if (!response.ok) {
    const bodyText = await response.text();
    throw new Error(`Email provider HTTP ${response.status}: ${bodyText.slice(0, 300)}`);
  }

  return response.json();
}

/**
 * Scheduled daily expiration monitor (runs once per day at 07:00 UTC).
 * - Scans active batches with remainingQty > 0
 * - Detects EXPIRED and NEAR_EXPIRATION batches based on exact calendar dates
 * - Deduplicates alerts per (batchId, thresholdType, thresholdDays)
 * - Dispatches a consolidated email via server-side secrets and logs every record in Firestore
 */
exports.checkExpiringBatches = onSchedule(
  {
    schedule: 'every day 07:00',
    timeZone: 'UTC',
    secrets: [RESEND_API_KEY, ALERT_FROM_EMAIL],
    retryCount: 1,
  },
  async () => {
    const db = getFirestore(FIRESTORE_DATABASE_ID.value());
    const apiKey = RESEND_API_KEY.value();
    const fromEmail = ALERT_FROM_EMAIL.value();

    const automationRef = db.doc('settings/automation');

    if (!apiKey || !fromEmail) {
      await automationRef.set({
        provider: 'RESEND',
        providerConfigured: false,
        lastRunAt: FieldValue.serverTimestamp(),
        lastRunStatus: 'ERROR',
        lastRunMessage: 'Missing RESEND_API_KEY or ALERT_FROM_EMAIL secrets in Firebase Functions.',
      });
      return;
    }

    const [thresholdSnap, notifSnap, refsSnap, batchesSnap] = await Promise.all([
      db.doc('settings/thresholds').get(),
      db.doc('settings/notifications').get(),
      db.collection('references').where('warehouseId', '==', 'main').get(),
      db.collection('batches').where('warehouseId', '==', 'main').where('remainingQty', '>', 0).get(),
    ]);

    const warningThresholdDays = thresholdSnap.exists
      ? Number(thresholdSnap.data().warningThresholdDays || 30)
      : 30;
    const notifConfig = notifSnap.exists ? notifSnap.data() : null;

    if (!notifConfig || !notifConfig.notificationsEnabled || !notifConfig.recipientEmail) {
      await automationRef.set({
        provider: 'RESEND',
        providerConfigured: true,
        lastRunAt: FieldValue.serverTimestamp(),
        lastRunStatus: 'OK',
        lastRunMessage: 'Daily check completed. Email notifications are currently disabled or recipient is empty.',
      });
      return;
    }

    const refMap = new Map();
    refsSnap.forEach((docSnap) => {
      refMap.set(docSnap.id, docSnap.data());
    });

    const todayStr = getUtcTodayDateStr();
    const candidates = [];

    for (const batchDoc of batchesSnap.docs) {
      const batch = batchDoc.data();
      const daysRemaining = diffCalendarDaysUtc(batch.expirationDate, todayStr);

      let thresholdType = null;
      if (daysRemaining < 0) {
        thresholdType = 'EXPIRED';
      } else if (daysRemaining <= warningThresholdDays) {
        thresholdType = 'NEAR_EXPIRATION';
      }

      if (!thresholdType) continue;

      const effectiveThreshold = thresholdType === 'EXPIRED' ? 0 : warningThresholdDays;
      const dedupeKey = `${batchDoc.id}_${thresholdType}_${effectiveThreshold}`;
      const existingLog = await db.collection('notifications').doc(dedupeKey).get();

      if (existingLog.exists && existingLog.data().status === 'SENT') {
        continue;
      }

      const liveRef = refMap.get(batch.referenceId);
      candidates.push({
        dedupeKey,
        batchId: batchDoc.id,
        batchCode: batch.batchCode,
        referenceId: batch.referenceId,
        referenceName: liveRef ? liveRef.name : batch.referenceName,
        remainingQty: batch.remainingQty,
        expirationDate: batch.expirationDate,
        daysRemaining,
        thresholdType,
        thresholdDays: effectiveThreshold,
      });
    }

    if (candidates.length === 0) {
      await automationRef.set({
        provider: 'RESEND',
        providerConfigured: true,
        lastRunAt: FieldValue.serverTimestamp(),
        lastRunStatus: 'OK',
        lastRunMessage: `Daily check completed on ${todayStr}. No new unsent expiration alerts detected.`,
      });
      return;
    }

    const rowsHtml = candidates
      .map(
        (c) => `
          <tr>
            <td style="padding:8px; border-bottom:1px solid #e2e8f0;">${escapeHtml(c.referenceName)}</td>
            <td style="padding:8px; border-bottom:1px solid #e2e8f0; font-family:monospace;">${escapeHtml(c.batchCode)}</td>
            <td style="padding:8px; border-bottom:1px solid #e2e8f0; text-align:right; font-family:monospace;">${Number(c.remainingQty).toLocaleString()}</td>
            <td style="padding:8px; border-bottom:1px solid #e2e8f0; font-family:monospace;">${escapeHtml(c.expirationDate)}</td>
            <td style="padding:8px; border-bottom:1px solid #e2e8f0; font-weight:600; color:${c.thresholdType === 'EXPIRED' ? '#b91c1c' : '#b45309'};">
              ${c.thresholdType === 'EXPIRED' ? `EXPIRED (${c.daysRemaining}d)` : `${c.daysRemaining} days left`}
            </td>
          </tr>`
      )
      .join('');

    const html = `
      <div style="font-family:Arial,sans-serif; color:#0f172a; max-width:680px;">
        <h2 style="margin:0 0 8px;">ColaStock Expiration Alert — ${escapeHtml(todayStr)}</h2>
        <p style="margin:0 0 16px; color:#475569; font-size:14px;">
          The following ${candidates.length} active batch(es) require attention based on your ${warningThresholdDays}-day warning threshold:
        </p>
        <table style="width:100%; border-collapse:collapse; font-size:13px;">
          <thead>
            <tr style="background:#f8fafc; text-align:left; color:#475569;">
              <th style="padding:8px; border-bottom:2px solid #cbd5e1;">Reference</th>
              <th style="padding:8px; border-bottom:2px solid #cbd5e1;">Batch ID</th>
              <th style="padding:8px; border-bottom:2px solid #cbd5e1; text-align:right;">Remaining</th>
              <th style="padding:8px; border-bottom:2px solid #cbd5e1;">Expiration</th>
              <th style="padding:8px; border-bottom:2px solid #cbd5e1;">Status</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    `;

    let deliveryStatus = 'SENT';
    let errorMessage = '';

    try {
      await sendResendEmail({
        apiKey,
        from: fromEmail,
        to: notifConfig.recipientEmail,
        subject: `[ColaStock] Expiration Alert: ${candidates.length} active batch(es) need attention`,
        html,
      });
    } catch (err) {
      deliveryStatus = 'FAILED';
      errorMessage = err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500);
    }

    const writeBatch = db.batch();
    for (const c of candidates) {
      writeBatch.set(db.collection('notifications').doc(c.dedupeKey), {
        ...c,
        recipientEmail: notifConfig.recipientEmail,
        status: deliveryStatus,
        errorMessage,
        warehouseId: 'main',
        sentAt: FieldValue.serverTimestamp(),
      });
    }

    writeBatch.set(automationRef, {
      provider: 'RESEND',
      providerConfigured: true,
      lastRunAt: FieldValue.serverTimestamp(),
      lastRunStatus: deliveryStatus === 'SENT' ? 'OK' : 'ERROR',
      lastRunMessage:
        deliveryStatus === 'SENT'
          ? `Sent ${candidates.length} alert(s) to ${notifConfig.recipientEmail} on ${todayStr}.`
          : `Email dispatch failed: ${errorMessage}`,
    });

    await writeBatch.commit();
  }
);
