import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Mail, Save, Server } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useWarehouse } from '../context/WarehouseContext.jsx';
import {
  updateNotificationSetting,
  updateThresholdSetting,
} from '../services/warehouseService.js';
import { showSuccessAlert, showSystemError, showValidationError } from '../utils/alerts.js';
import { formatDisplayDate, formatTimestamp } from '../utils/dates.js';

export function NotificationsSettingsPage() {
  const { userProfile, isManager } = useAuth();
  const {
    warningThresholdDays,
    notificationSettings,
    automationStatus,
    notifications,
  } = useWarehouse();

  const [thresholdInput, setThresholdInput] = useState(String(warningThresholdDays));
  const [savingThreshold, setSavingThreshold] = useState(false);

  const [recipientEmail, setRecipientEmail] = useState(notificationSettings?.recipientEmail || '');
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    Boolean(notificationSettings?.notificationsEnabled)
  );
  const [scheduleHourUtc, setScheduleHourUtc] = useState(
    String(notificationSettings?.scheduleHourUtc ?? 7)
  );
  const [savingNotif, setSavingNotif] = useState(false);

  useEffect(() => {
    setThresholdInput(String(warningThresholdDays));
  }, [warningThresholdDays]);

  useEffect(() => {
    setRecipientEmail(notificationSettings?.recipientEmail || '');
    setNotificationsEnabled(Boolean(notificationSettings?.notificationsEnabled));
    setScheduleHourUtc(String(notificationSettings?.scheduleHourUtc ?? 7));
  }, [notificationSettings]);

  if (!isManager) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-600">
        Notification settings and alert history are restricted to Manager accounts.
      </div>
    );
  }

  async function handleSaveThreshold(e) {
    e.preventDefault();
    const days = Number(thresholdInput);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      await showValidationError('Warning threshold must be a whole number between 1 and 365 days.');
      return;
    }

    setSavingThreshold(true);
    try {
      await updateThresholdSetting(days, userProfile.uid);
      await showSuccessAlert(
        'Warning Threshold Updated',
        `Batches with ${days} or fewer calendar days remaining will now be flagged as Near Expiration.`
      );
    } catch (error) {
      await showSystemError('Threshold Update Failed', error);
    } finally {
      setSavingThreshold(false);
    }
  }

  async function handleSaveNotifications(e) {
    e.preventDefault();
    const cleanEmail = recipientEmail.trim();
    const hour = Number(scheduleHourUtc);

    if (notificationsEnabled && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      await showValidationError('Enter a valid manager or supervisor email address.');
      return;
    }

    setSavingNotif(true);
    try {
      await updateNotificationSetting(
        {
          recipientEmail: cleanEmail,
          notificationsEnabled,
          scheduleHourUtc: hour,
        },
        userProfile.uid
      );
      await showSuccessAlert(
        'Alert Preferences Saved',
        'Recipient configuration has been persisted to Firestore for the scheduled Cloud Function.'
      );
    } catch (error) {
      await showSystemError('Settings Save Failed', error);
    } finally {
      setSavingNotif(false);
    }
  }

  const isCloudFunctionLive = Boolean(
    automationStatus && automationStatus.providerConfigured === true
  );

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Expiration Warning Threshold */}
        <form
          onSubmit={handleSaveThreshold}
          className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
        >
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Expiration Warning Threshold</h2>
            <p className="text-xs text-slate-500 mt-1">
              Controls the calendar-day window for NEAR EXPIRATION across the dashboard, expiration monitor, and daily Cloud Function checks.
            </p>
          </div>

          <div>
            <label htmlFor="warn-days" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Warning Window (Calendar Days)
            </label>
            <input
              id="warn-days"
              type="number"
              min="1"
              max="365"
              step="1"
              required
              value={thresholdInput}
              onChange={(e) => setThresholdInput(e.target.value)}
              className="w-full px-3 py-2.5 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
            />
            <p className="text-xs text-slate-500 mt-1.5">Default: 30 days. Safe &gt; threshold · Near Expiration ≤ threshold · Expired &lt; 0 days.</p>
          </div>

          <button
            type="submit"
            disabled={savingThreshold}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
          >
            <Save className="w-4 h-4" />
            {savingThreshold ? 'Saving...' : 'Save Threshold'}
          </button>
        </form>

        {/* Automated Email Settings */}
        <form
          onSubmit={handleSaveNotifications}
          className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
        >
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Daily Email Notification Settings</h2>
            <p className="text-xs text-slate-500 mt-1">
              Read server-side by the scheduled Firebase Cloud Function (<code className="font-mono text-slate-700">functions/index.js</code>). Email credentials are stored exclusively as Firebase Secrets, never in the browser.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2">
              <label htmlFor="notif-email" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Supervisor / Manager Recipient Email
              </label>
              <input
                id="notif-email"
                type="email"
                value={recipientEmail}
                onChange={(e) => setRecipientEmail(e.target.value)}
                placeholder="manager@warehouse.com"
                maxLength={254}
                className="w-full px-3 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
              />
            </div>

            <div>
              <label htmlFor="notif-hour" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Daily Run (UTC Hour)
              </label>
              <select
                id="notif-hour"
                value={scheduleHourUtc}
                onChange={(e) => setScheduleHourUtc(e.target.value)}
                className="w-full px-3 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
              >
                {Array.from({ length: 24 }).map((_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, '0')}:00 UTC
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="inline-flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={notificationsEnabled}
              onChange={(e) => setNotificationsEnabled(e.target.checked)}
              className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
            />
            <span>Enable daily automated expiration alert emails</span>
          </label>

          <div className="pt-2">
            <button
              type="submit"
              disabled={savingNotif}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
            >
              <Mail className="w-4 h-4" />
              {savingNotif ? 'Saving...' : 'Save Alert Configuration'}
            </button>
          </div>
        </form>
      </div>

      {/* Honest Cloud Function Deployment & Email Provider Status */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex items-start gap-3.5">
          {isCloudFunctionLive ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          )}
          <div className="space-y-2 flex-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Scheduled Cloud Function &amp; Email Provider Status
              </h3>
              <span
                className={`text-xs font-semibold ${
                  isCloudFunctionLive ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {isCloudFunctionLive ? 'Verified Active' : 'Pending Cloud Function Deployment'}
              </span>
            </div>

            {isCloudFunctionLive ? (
              <p className="text-xs text-slate-600 leading-relaxed">
                Provider <strong className="font-mono">{automationStatus.provider}</strong> reported status{' '}
                <strong>{automationStatus.lastRunStatus}</strong> on {formatTimestamp(automationStatus.lastRunAt)}.{' '}
                {automationStatus.lastRunMessage}
              </p>
            ) : (
              <div className="space-y-2.5 text-xs text-slate-600 leading-relaxed">
                <p>
                  Email notifications are <strong>not active yet</strong> until you deploy the scheduled Firebase Cloud Function in <code className="font-mono text-slate-800">/functions</code> and configure your email provider secret on Firebase (Blaze plan required for Cloud Functions).
                </p>
                <div className="bg-slate-900 text-slate-100 rounded-lg p-3.5 font-mono text-[11px] overflow-x-auto space-y-1">
                  <div>firebase functions:secrets:set RESEND_API_KEY</div>
                  <div>firebase functions:secrets:set ALERT_FROM_EMAIL</div>
                  <div>firebase deploy --only functions,firestore:rules</div>
                </div>
                <p className="text-slate-500 flex items-center gap-1.5">
                  <Server className="w-3.5 h-3.5 shrink-0" />
                  Once the scheduled function executes, it writes live verification status to <code className="font-mono">settings/automation</code> and logs each dispatched email below.
                </p>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Notification Delivery History */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">Notification History</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Deduplicated email dispatch audit trail written server-side by the scheduled Cloud Function.
          </p>
        </div>

        {notifications.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-slate-500">
            No scheduled email notifications have been logged yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                  <th className="py-3 px-6">Sent At</th>
                  <th className="py-3 px-4">Reference</th>
                  <th className="py-3 px-4">Batch ID</th>
                  <th className="py-3 px-4 text-right">Remaining</th>
                  <th className="py-3 px-4">Expiration</th>
                  <th className="py-3 px-4">Alert Type</th>
                  <th className="py-3 px-4">Recipient</th>
                  <th className="py-3 px-6 text-right">Delivery</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {notifications.map((n) => (
                  <tr key={n.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-6 font-mono tabular-nums text-slate-600">
                      {formatTimestamp(n.sentAt)}
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-900">{n.referenceName}</td>
                    <td className="py-3 px-4 font-mono text-slate-700">{n.batchCode}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                      {Number(n.remainingQty).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-700">
                      {formatDisplayDate(n.expirationDate)} ({n.daysRemaining}d)
                    </td>
                    <td className="py-3 px-4 font-semibold">
                      <span className={n.thresholdType === 'EXPIRED' ? 'text-red-700' : 'text-amber-700'}>
                        {n.thresholdType === 'EXPIRED' ? 'Expired' : `Near (${n.thresholdDays}d)`}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-slate-600">{n.recipientEmail}</td>
                    <td className="py-3 px-6 text-right font-semibold">
                      {n.status === 'SENT' ? (
                        <span className="text-emerald-700">Sent</span>
                      ) : (
                        <span className="text-red-700" title={n.errorMessage}>
                          Failed
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
