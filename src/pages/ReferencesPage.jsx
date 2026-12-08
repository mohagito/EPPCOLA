import { useMemo, useState } from 'react';
import { Check, Pencil, Plus, Power, RotateCcw, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useWarehouse } from '../context/WarehouseContext.jsx';
import {
  createReference,
  seedInitialWorkspaceIfEmpty,
  updateReference,
} from '../services/warehouseService.js';
import {
  confirmAction,
  showSuccessAlert,
  showSystemError,
  showValidationError,
} from '../utils/alerts.js';
import { TableSkeleton } from '../components/LoadingSkeleton.jsx';
import { BOTTLE_STATUS } from '../utils/bottleEngine.js';
import { formatBottleId } from '../utils/bottleIds.js';

function buildInternalCode(name, existingRefs) {
  const existingCodes = new Set(existingRefs.map((r) => String(r.code || '').toUpperCase()));
  const base = String(name || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const seed = base.length >= 2 ? base : 'ITEM';
  if (!existingCodes.has(seed)) return seed;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${seed.slice(0, 27)}-${i}`;
    if (!existingCodes.has(candidate)) return candidate;
  }
  return `ITEM-${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

export function ReferencesPage() {
  const { userProfile, isManager } = useAuth();
  const { references, bottles, countersByRefId, loading } = useWarehouse();

  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState(null);
  const [editName, setEditName] = useState('');
  const [savingId, setSavingId] = useState(null);

  const statsByRefId = useMemo(() => {
    const map = new Map();
    bottles.forEach((b) => {
      const curr = map.get(b.referenceId) || { inStock: 0, totalBottles: 0 };
      curr.totalBottles += 1;
      if (b.effectiveStatus === BOTTLE_STATUS.IN_STOCK) {
        curr.inStock += 1;
      }
      map.set(b.referenceId, curr);
    });
    return map;
  }, [bottles]);

  if (!isManager) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 text-sm text-slate-600">
        Reference management is restricted to Manager accounts.
      </div>
    );
  }

  if (loading) {
    return <TableSkeleton rows={10} cols={5} />;
  }

  async function handleAddReference(e) {
    e.preventDefault();
    if (creating) return;
    const cleanName = newName.trim();

    if (!cleanName) {
      await showValidationError('Reference name is required.');
      return;
    }
    if (references.some((r) => r.name.trim().toUpperCase() === cleanName.toUpperCase())) {
      await showValidationError(`Reference "${cleanName}" already exists.`);
      return;
    }

    const internalCode = buildInternalCode(cleanName, references);

    setCreating(true);
    try {
      await createReference({
        code: internalCode,
        name: cleanName,
        managerUid: userProfile.uid,
        userProfile,
      });
      setNewName('');
      await showSuccessAlert('Reference Added', `${cleanName} is now active.`);
    } catch (error) {
      await showSystemError('Unable to Add Reference', error);
    } finally {
      setCreating(false);
    }
  }

  function startEdit(ref) {
    setEditingId(ref.id);
    setEditName(ref.name);
  }

  async function handleSaveEdit(ref) {
    if (savingId) return;
    const cleanName = editName.trim();

    if (!cleanName) {
      await showValidationError('Reference name cannot be empty.');
      return;
    }
    if (
      references.some(
        (r) => r.id !== ref.id && r.name.trim().toUpperCase() === cleanName.toUpperCase()
      )
    ) {
      await showValidationError(`Another reference named "${cleanName}" already exists.`);
      return;
    }

    setSavingId(ref.id);
    try {
      await updateReference(ref.id, {
        code: ref.code,
        name: cleanName,
        active: ref.active,
        userProfile,
      });
      setEditingId(null);
      await showSuccessAlert('Reference Updated', `Saved changes to ${cleanName}.`);
    } catch (error) {
      await showSystemError('Unable to Update Reference', error);
    } finally {
      setSavingId(null);
    }
  }

  async function handleToggleActive(ref) {
    if (savingId) return;
    const nextState = !ref.active;
    const confirmed = await confirmAction({
      title: nextState ? `Reactivate ${ref.name}?` : `Deactivate ${ref.name}?`,
      text: nextState
        ? 'Operators will be able to receive bottles for this reference again.'
        : 'Historical bottles and movements remain preserved, but new incoming stock cannot be registered against an inactive reference.',
      confirmButtonText: nextState ? 'Reactivate' : 'Deactivate',
      danger: !nextState,
    });
    if (!confirmed) return;

    setSavingId(ref.id);
    try {
      await updateReference(ref.id, {
        code: ref.code,
        name: ref.name,
        active: nextState,
        userProfile,
      });
      await showSuccessAlert(
        nextState ? 'Reference Reactivated' : 'Reference Deactivated',
        `${ref.name} is now ${nextState ? 'active' : 'inactive'}.`
      );
    } catch (error) {
      await showSystemError('Status Change Failed', error);
    } finally {
      setSavingId(null);
    }
  }

  async function handleSeedDefaults() {
    setCreating(true);
    try {
      await seedInitialWorkspaceIfEmpty(userProfile);
      await showSuccessAlert('References Initialized', 'Loaded all 12 starter references.');
    } catch (error) {
      await showSystemError('Initialization Failed', error);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Add Reference Form */}
      <form
        onSubmit={handleAddReference}
        className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 flex flex-col md:flex-row md:items-end gap-3.5 sm:gap-4"
      >
        <div className="flex-1">
          <label htmlFor="ref-name" className="block text-xs font-semibold text-slate-700 mb-1.5">
            Reference Name
          </label>
          <input
            id="ref-name"
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="e.g. NEW PRODUCT"
            maxLength={80}
            className="w-full min-h-[46px] px-3 py-2 text-base sm:text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-emerald-600"
          />
        </div>
        <button
          type="submit"
          disabled={creating}
          className="w-full md:w-auto inline-flex items-center justify-center gap-2 min-h-[46px] px-4 py-2.5 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          Add Reference
        </button>
      </form>

      {/* Mobile Reference Cards */}
      <div className="md:hidden space-y-2.5">
        {references.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-6 text-center space-y-3">
            <p className="text-sm text-slate-500">No references configured.</p>
            <button
              type="button"
              onClick={handleSeedDefaults}
              disabled={creating}
              className="w-full min-h-[44px] px-4 py-2.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg"
            >
              Initialize Default References
            </button>
          </div>
        ) : (
          references.map((ref) => {
            const stats = statsByRefId.get(ref.id) || { inStock: 0, totalBottles: 0 };
            const counter = countersByRefId.get(ref.id);
            const nextId = formatBottleId((counter?.lastSequence || 0) + 1);
            const isEditing = editingId === ref.id;

            return (
              <div
                key={ref.id}
                className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
              >
                {isEditing ? (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Reference Name
                      </label>
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        maxLength={80}
                        className="w-full min-h-[44px] px-3 py-2 text-base border border-emerald-600 rounded-lg bg-white text-slate-900"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <button
                        type="button"
                        disabled={savingId === ref.id}
                        onClick={() => handleSaveEdit(ref)}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg"
                      >
                        <Check className="w-4 h-4" />
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg"
                      >
                        <X className="w-4 h-4" />
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 truncate">{ref.name}</p>
                        <p
                          className={`text-xs font-semibold mt-0.5 ${
                            ref.active ? 'text-emerald-700' : 'text-slate-400'
                          }`}
                        >
                          {ref.active ? 'Active' : 'Inactive'}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-base font-bold font-mono tabular-nums text-slate-900">
                          {stats.inStock.toLocaleString()}
                        </p>
                        <p className="text-[11px] font-mono tabular-nums text-slate-500">
                          Next {nextId} · {stats.totalBottles} total
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-2.5 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => startEdit(ref)}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={savingId === ref.id}
                        onClick={() => handleToggleActive(ref)}
                        className={`inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 text-xs font-medium rounded-lg border ${
                          ref.active
                            ? 'text-red-700 bg-red-50/60 border-red-200'
                            : 'text-emerald-700 bg-emerald-50/60 border-emerald-200'
                        }`}
                      >
                        {ref.active ? (
                          <>
                            <Power className="w-3.5 h-3.5" />
                            Deactivate
                          </>
                        ) : (
                          <>
                            <RotateCcw className="w-3.5 h-3.5" />
                            Reactivate
                          </>
                        )}
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Desktop Catalog Table */}
      <div className="hidden md:block bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <h2 className="text-sm font-semibold text-slate-900">References</h2>
          {references.length === 0 && (
            <button
              type="button"
              onClick={handleSeedDefaults}
              disabled={creating}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg whitespace-nowrap shrink-0"
            >
              Initialize Default References
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                <th className="py-3 px-6">Reference Name</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">In Stock</th>
                <th className="py-3 px-4 text-right">Total Tracked</th>
                <th className="py-3 px-4">Next Bottle ID</th>
                <th className="py-3 px-6 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {references.map((ref) => {
                const stats = statsByRefId.get(ref.id) || { inStock: 0, totalBottles: 0 };
                const counter = countersByRefId.get(ref.id);
                const nextId = formatBottleId((counter?.lastSequence || 0) + 1);
                const isEditing = editingId === ref.id;

                return (
                  <tr key={ref.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-6 font-medium text-slate-900">
                      {isEditing ? (
                        <input
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          maxLength={80}
                          className="w-full max-w-xs px-2.5 py-1 text-sm border border-emerald-600 rounded bg-white"
                        />
                      ) : (
                        ref.name
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs font-semibold">
                      {ref.active ? (
                        <span className="text-emerald-700">Active</span>
                      ) : (
                        <span className="text-slate-400">Inactive</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {stats.inStock.toLocaleString()}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600">
                      {stats.totalBottles.toLocaleString()}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs font-semibold text-emerald-700">
                      {nextId}
                    </td>
                    <td className="py-3 px-6 text-right">
                      {isEditing ? (
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            disabled={savingId === ref.id}
                            onClick={() => handleSaveEdit(ref)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                          >
                            <X className="w-3.5 h-3.5" />
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => startEdit(ref)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            Edit
                          </button>
                          <button
                            type="button"
                            disabled={savingId === ref.id}
                            onClick={() => handleToggleActive(ref)}
                            className={`inline-flex items-center gap-1 text-xs font-medium ${
                              ref.active
                                ? 'text-red-700 hover:text-red-800'
                                : 'text-emerald-700 hover:text-emerald-800'
                            }`}
                          >
                            {ref.active ? (
                              <>
                                <Power className="w-3.5 h-3.5" />
                                Deactivate
                              </>
                            ) : (
                              <>
                                <RotateCcw className="w-3.5 h-3.5" />
                                Reactivate
                              </>
                            )}
                          </button>
                        </div>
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
