import { useState } from 'react';
import { Shield, UserCheck, UserX } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useWarehouse } from '../context/WarehouseContext.jsx';
import { updateUserRoleAndStatus } from '../services/warehouseService.js';
import { confirmAction, showSuccessAlert, showSystemError } from '../utils/alerts.js';
import { formatTimestamp } from '../utils/dates.js';
import { TableSkeleton } from '../components/LoadingSkeleton.jsx';

export function UsersPage() {
  const { userProfile, isManager, isAuthDisabled, firebaseUser } = useAuth();
  const { users, loading } = useWarehouse();
  const [busyUid, setBusyUid] = useState(null);

  if (isAuthDisabled || !firebaseUser) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex items-start gap-3 text-sm text-slate-600">
        <Shield className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
        <div>
          <h2 className="font-semibold text-slate-900">PIN Portal Authentication Active</h2>
          <p className="mt-1 text-xs leading-relaxed">
            Portal access is managed through Manager and Operator security PINs. Use the <strong>Lock / Switch Portal</strong> button in the sidebar to switch between roles.
          </p>
        </div>
      </div>
    );
  }

  if (!isManager) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-600">
        Staff and role management is restricted to Manager accounts.
      </div>
    );
  }

  if (loading) {
    return <TableSkeleton rows={5} cols={6} />;
  }

  async function handleRoleChange(targetUser, nextRole) {
    if (targetUser.uid === userProfile.uid) return;

    const confirmed = await confirmAction({
      title: `Change ${targetUser.displayName} to ${nextRole}?`,
      text:
        nextRole === 'MANAGER'
          ? 'Managers gain full access to reference management, expired stock overrides, alert settings, and staff roles.'
          : 'Operators can view stock and register incoming/outgoing batches, but cannot manage references, users, settings, or expired overrides.',
      confirmButtonText: `Set as ${nextRole}`,
    });
    if (!confirmed) return;

    setBusyUid(targetUser.uid);
    try {
      await updateUserRoleAndStatus(targetUser.uid, {
        displayName: targetUser.displayName,
        role: nextRole,
        active: targetUser.active,
      });
      await showSuccessAlert('Role Updated', `${targetUser.displayName} is now assigned the ${nextRole} role.`);
    } catch (error) {
      await showSystemError('Role Update Failed', error);
    } finally {
      setBusyUid(null);
    }
  }

  async function handleToggleActive(targetUser) {
    if (targetUser.uid === userProfile.uid) return;
    const nextActive = !targetUser.active;

    const confirmed = await confirmAction({
      title: nextActive ? `Restore ${targetUser.displayName}?` : `Deactivate ${targetUser.displayName}?`,
      text: nextActive
        ? 'This account will immediately regain warehouse access according to its assigned role.'
        : 'Deactivating immediately revokes Firestore read/write permissions at the security-rules layer.',
      confirmButtonText: nextActive ? 'Restore Account' : 'Deactivate Account',
      danger: !nextActive,
    });
    if (!confirmed) return;

    setBusyUid(targetUser.uid);
    try {
      await updateUserRoleAndStatus(targetUser.uid, {
        displayName: targetUser.displayName,
        role: targetUser.role,
        active: nextActive,
      });
      await showSuccessAlert(
        nextActive ? 'Account Restored' : 'Account Deactivated',
        `${targetUser.displayName} is now ${nextActive ? 'active' : 'inactive'}.`
      );
    } catch (error) {
      await showSystemError('Account Update Failed', error);
    } finally {
      setBusyUid(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex items-start gap-3 text-xs text-slate-600">
        <Shield className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
        <p>
          New users who sign in with Google are registered automatically as <strong>OPERATOR</strong> accounts. Role changes and account deactivation are enforced immediately by Firestore Security Rules.
        </p>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                <th className="py-3.5 px-6">Staff Member</th>
                <th className="py-3.5 px-4">Email</th>
                <th className="py-3.5 px-4">Role</th>
                <th className="py-3.5 px-4">Access Status</th>
                <th className="py-3.5 px-4">Registered</th>
                <th className="py-3.5 px-6 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {users.map((u) => {
                const isSelf = u.uid === userProfile.uid;
                return (
                  <tr key={u.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3.5 px-6 font-medium text-slate-900">
                      {u.displayName}
                      {isSelf && <span className="ml-2 text-xs text-slate-400">(You)</span>}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600">{u.email}</td>
                    <td className="py-3.5 px-4">
                      {isSelf ? (
                        <span className="text-xs font-semibold text-emerald-700">{u.role}</span>
                      ) : (
                        <select
                          value={u.role}
                          disabled={busyUid === u.uid}
                          onChange={(e) => handleRoleChange(u, e.target.value)}
                          aria-label={`Role for ${u.displayName}`}
                          className="px-2.5 py-1 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:border-emerald-600"
                        >
                          <option value="OPERATOR">OPERATOR</option>
                          <option value="MANAGER">MANAGER</option>
                        </select>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs font-semibold">
                      {u.active ? (
                        <span className="text-emerald-700">Active</span>
                      ) : (
                        <span className="text-red-700">Deactivated</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-slate-500">
                      {formatTimestamp(u.createdAt)}
                    </td>
                    <td className="py-3.5 px-6 text-right">
                      {isSelf ? (
                        <span className="text-xs text-slate-400">Current session</span>
                      ) : (
                        <button
                          type="button"
                          disabled={busyUid === u.uid}
                          onClick={() => handleToggleActive(u)}
                          className={`inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap ${
                            u.active
                              ? 'text-red-700 hover:text-red-800'
                              : 'text-emerald-700 hover:text-emerald-800'
                          }`}
                        >
                          {u.active ? (
                            <>
                              <UserX className="w-3.5 h-3.5" />
                              Deactivate
                            </>
                          ) : (
                            <>
                              <UserCheck className="w-3.5 h-3.5" />
                              Restore
                            </>
                          )}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
