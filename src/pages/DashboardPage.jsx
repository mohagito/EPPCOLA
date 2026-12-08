import { useMemo } from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowRight,
  ArrowUpFromLine,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../context/AuthContext.jsx';
import { useWarehouse } from '../context/WarehouseContext.jsx';
import { DashboardSkeleton } from '../components/LoadingSkeleton.jsx';
import { BottleStatusLabel } from '../components/StatusIndicator.jsx';
import { formatDisplayDate, getRecentDateRange } from '../utils/dates.js';
import { BOTTLE_STATUS, compareFefoBottles } from '../utils/bottleEngine.js';

export function DashboardPage({ onNavigate }) {
  const { isManager } = useAuth();
  const { references, bottles, movements, metrics, todayStr, loading, dataError } =
    useWarehouse();

  const stockByReference = useMemo(() => {
    const totals = new Map();
    references.forEach((ref) => {
      if (ref.active) {
        totals.set(ref.id, {
          name: ref.name,
          bottles: 0,
        });
      }
    });

    bottles.forEach((bottle) => {
      if (bottle.effectiveStatus === BOTTLE_STATUS.IN_STOCK) {
        const entry = totals.get(bottle.referenceId) || {
          name: bottle.liveReferenceName,
          bottles: 0,
        };
        entry.bottles += 1;
        totals.set(bottle.referenceId, entry);
      }
    });

    return Array.from(totals.values()).sort((a, b) => b.bottles - a.bottles);
  }, [references, bottles]);

  const movementTrend = useMemo(() => {
    const dates = getRecentDateRange(14, todayStr);
    const map = new Map(
      dates.map((d) => [
        d,
        {
          date: d,
          label: `${d.slice(8, 10)}/${d.slice(5, 7)}`,
          incoming: 0,
          consumed: 0,
        },
      ])
    );

    movements.forEach((mov) => {
      const entry = map.get(mov.movementDate);
      if (!entry) return;
      if (mov.type === 'INCOMING') entry.incoming += mov.quantity;
      if (mov.type === 'OUTGOING') entry.consumed += mov.quantity;
    });

    return Array.from(map.values());
  }, [movements, todayStr]);

  const expirationAlerts = useMemo(() => {
    return bottles
      .filter(
        (b) =>
          b.effectiveStatus === BOTTLE_STATUS.EXPIRED ||
          (b.effectiveStatus === BOTTLE_STATUS.IN_STOCK && b.isNearExpiration)
      )
      .sort(compareFefoBottles)
      .slice(0, 8);
  }, [bottles]);

  const recentIncoming = useMemo(
    () => movements.filter((m) => m.type === 'INCOMING').slice(0, 5),
    [movements]
  );

  const recentConsumed = useMemo(
    () => movements.filter((m) => m.type === 'OUTGOING').slice(0, 5),
    [movements]
  );

  if (loading) {
    return <DashboardSkeleton />;
  }

  if (dataError) {
    return (
      <div className="bg-white border border-red-200 rounded-xl p-5 flex items-start gap-3">
        <AlertCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Unable to Load Data</h2>
          <p className="text-sm text-slate-600 mt-1">{dataError}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Mobile-first 2-column KPI grid, expanding to 3 columns on desktop */}
      <section aria-label="Warehouse KPIs" className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Bottles in Stock</p>
          <p className="mt-1.5 sm:mt-2 text-2xl sm:text-3xl font-bold text-slate-900 font-mono tabular-nums tracking-tight">
            {metrics.eligibleFefoBottles.toLocaleString()}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Active References</p>
          <p className="mt-1.5 sm:mt-2 text-2xl sm:text-3xl font-bold text-slate-900 font-mono tabular-nums tracking-tight">
            {metrics.activeReferencesCount}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Incoming Today</p>
          <p className="mt-1.5 sm:mt-2 text-2xl sm:text-3xl font-bold text-emerald-700 font-mono tabular-nums tracking-tight">
            +{metrics.incomingToday.toLocaleString()}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Consumed Today</p>
          <p className="mt-1.5 sm:mt-2 text-2xl sm:text-3xl font-bold text-slate-900 font-mono tabular-nums tracking-tight">
            -{metrics.consumedToday.toLocaleString()}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Near Expiration</p>
          <p
            className={`mt-1.5 sm:mt-2 text-2xl sm:text-3xl font-bold font-mono tabular-nums tracking-tight ${
              metrics.nearExpirationBottles > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {metrics.nearExpirationBottles.toLocaleString()}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Expired Bottles</p>
          <p
            className={`mt-1.5 sm:mt-2 text-2xl sm:text-3xl font-bold font-mono tabular-nums tracking-tight ${
              metrics.expiredBottles > 0 ? 'text-red-700' : 'text-slate-900'
            }`}
          >
            {metrics.expiredBottles.toLocaleString()}
          </p>
        </div>
      </section>

      {/* Quick Action Bar on Phones */}
      <section className={`grid ${isManager ? 'grid-cols-2' : 'grid-cols-1'} gap-3 lg:hidden`}>
        {isManager && (
          <button
            type="button"
            onClick={() => onNavigate('incoming')}
            className="min-h-[48px] inline-flex items-center justify-center gap-2 px-4 text-sm font-semibold text-white bg-emerald-700 active:bg-emerald-800 rounded-xl transition-colors whitespace-nowrap"
          >
            <ArrowDownToLine className="w-4 h-4 shrink-0" />
            Incoming
          </button>
        )}
        <button
          type="button"
          onClick={() => onNavigate('outgoing')}
          className={`min-h-[48px] inline-flex items-center justify-center gap-2 px-4 text-sm font-semibold rounded-xl transition-colors whitespace-nowrap ${
            isManager
              ? 'text-slate-900 bg-white border border-slate-300 active:bg-slate-100'
              : 'text-white bg-emerald-700 active:bg-emerald-800'
          }`}
        >
          <ArrowUpFromLine className={`w-4 h-4 shrink-0 ${isManager ? 'text-emerald-700' : 'text-white'}`} />
          Consumed Bottles
        </button>
      </section>

      {/* Charts row */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6">
          <div className="flex items-center justify-between gap-4 mb-4 sm:mb-5">
            <h2 className="text-sm font-semibold text-slate-900">Stock by Reference</h2>
            {isManager && (
              <button
                type="button"
                onClick={() => onNavigate('inventory')}
                className="min-h-[36px] text-xs font-medium text-emerald-700 hover:text-emerald-800 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                Inventory
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {stockByReference.every((s) => s.bottles === 0) ? (
            <div className="h-52 sm:h-64 flex items-center justify-center text-sm text-slate-400">
              No stock data yet.
            </div>
          ) : (
            <div className="h-56 sm:h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={stockByReference} margin={{ top: 8, right: 4, left: -18, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis
                    dataKey="name"
                    height={64}
                    tick={{ fontSize: 10, fill: '#475569' }}
                    axisLine={{ stroke: '#cbd5e1' }}
                    tickLine={false}
                    interval={0}
                    angle={-32}
                    textAnchor="end"
                    tickFormatter={(v) => (v && v.length > 14 ? `${v.slice(0, 13)}…` : v)}
                  />
                  <YAxis
                    tick={{ fontSize: 10, fill: '#475569', fontFamily: 'IBM Plex Mono' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0b1324',
                      border: 'none',
                      borderRadius: '8px',
                      color: '#f8fafc',
                      fontSize: '12px',
                    }}
                    formatter={(val) => [`${Number(val).toLocaleString()} bottles`, 'In Stock']}
                  />
                  <Bar dataKey="bottles" fill="#15803d" radius={[4, 4, 0, 0]} maxBarSize={36} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6">
          <div className="flex items-center justify-between gap-4 mb-4 sm:mb-5">
            <h2 className="text-sm font-semibold text-slate-900">Activity (14 Days)</h2>
            {isManager && (
              <button
                type="button"
                onClick={() => onNavigate('movements')}
                className="min-h-[36px] text-xs font-medium text-emerald-700 hover:text-emerald-800 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                History
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {movements.length === 0 ? (
            <div className="h-52 sm:h-64 flex items-center justify-center text-sm text-slate-400">
              No movements yet.
            </div>
          ) : (
            <div className="h-56 sm:h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={movementTrend} margin={{ top: 8, right: 4, left: -18, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 10, fill: '#475569', fontFamily: 'IBM Plex Mono' }}
                    axisLine={{ stroke: '#cbd5e1' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fontSize: 10, fill: '#475569', fontFamily: 'IBM Plex Mono' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0b1324',
                      border: 'none',
                      borderRadius: '8px',
                      color: '#f8fafc',
                      fontSize: '12px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Bar dataKey="incoming" name="Incoming" fill="#15803d" radius={[3, 3, 0, 0]} maxBarSize={20} />
                  <Bar dataKey="consumed" name="Consumed" fill="#334155" radius={[3, 3, 0, 0]} maxBarSize={20} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </section>

      {/* Active Expiration Alerts (Individual Bottles) */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <h2 className="text-sm font-semibold text-slate-900">Expiration Alerts</h2>
          {isManager && (
            <button
              type="button"
              onClick={() => onNavigate('expiration')}
              className="min-h-[36px] text-xs font-medium text-emerald-700 hover:text-emerald-800 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              View All
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {expirationAlerts.length === 0 ? (
          <div className="px-4 sm:px-6 py-8 text-sm text-slate-400">No active expiration alerts.</div>
        ) : (
          <>
            {/* Mobile card list */}
            <div className="divide-y divide-slate-100 md:hidden">
              {expirationAlerts.map((bottle) => (
                <div key={bottle.id} className="p-4 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900 truncate">
                      {bottle.liveReferenceName}
                    </span>
                    <span className="font-mono text-sm font-bold text-slate-900 shrink-0">
                      {bottle.bottleId}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono tabular-nums text-slate-500">
                      Rec {formatDisplayDate(bottle.receivingDate)}
                    </span>
                    <span className="font-mono tabular-nums text-slate-700">
                      Exp {formatDisplayDate(bottle.expirationDate)}
                    </span>
                  </div>
                  <div className="pt-0.5">
                    <BottleStatusLabel
                      effectiveStatus={bottle.effectiveStatus}
                      isNearExpiration={bottle.isNearExpiration}
                      daysRemaining={bottle.daysRemaining}
                    />
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Reference</th>
                    <th className="py-3 px-4">Bottle ID</th>
                    <th className="py-3 px-4">Receiving Date</th>
                    <th className="py-3 px-4">Expiration Date</th>
                    <th className="py-3 px-6">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {expirationAlerts.map((bottle) => (
                    <tr key={bottle.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-6 font-medium text-slate-900">
                        {bottle.liveReferenceName}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-900">
                        {bottle.bottleId}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600">
                        {formatDisplayDate(bottle.receivingDate)}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs tabular-nums font-medium text-slate-800">
                        {formatDisplayDate(bottle.expirationDate)}
                      </td>
                      <td className="py-3 px-6">
                        <BottleStatusLabel
                          effectiveStatus={bottle.effectiveStatus}
                          isNearExpiration={bottle.isNearExpiration}
                          daysRemaining={bottle.daysRemaining}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Recent Incoming & Recent Consumed */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <h2 className="text-sm font-semibold text-slate-900">Recent Incoming</h2>
            {isManager && (
              <button
                type="button"
                onClick={() => onNavigate('incoming')}
                className="min-h-[36px] text-xs font-medium text-emerald-700 hover:text-emerald-800 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <ArrowDownToLine className="w-3.5 h-3.5" />
                Receive
              </button>
            )}
          </div>
          {recentIncoming.length === 0 ? (
            <div className="px-4 sm:px-6 py-8 text-sm text-slate-400">No incoming transactions.</div>
          ) : (
            <div className="divide-y divide-slate-100">
              {recentIncoming.map((mov) => (
                <div key={mov.id} className="px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">{mov.liveReferenceName}</p>
                    <p className="text-xs font-mono text-slate-500 truncate mt-0.5">
                      {mov.bottleId || '—'} · Rec {formatDisplayDate(mov.movementDate)}
                    </p>
                  </div>
                  <span className="font-mono tabular-nums text-sm font-semibold text-emerald-700 shrink-0">
                    +{mov.quantity.toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <h2 className="text-sm font-semibold text-slate-900">Recent Consumed</h2>
            <button
              type="button"
              onClick={() => onNavigate('outgoing')}
              className="min-h-[36px] text-xs font-medium text-emerald-700 hover:text-emerald-800 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <ArrowUpFromLine className="w-3.5 h-3.5" />
              Record
            </button>
          </div>
          {recentConsumed.length === 0 ? (
            <div className="px-4 sm:px-6 py-8 text-sm text-slate-400">No consumed bottles recorded.</div>
          ) : (
            <div className="divide-y divide-slate-100">
              {recentConsumed.map((mov) => (
                <div key={mov.id} className="px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">{mov.liveReferenceName}</p>
                    <p className="text-xs font-mono text-slate-500 truncate mt-0.5">
                      {mov.bottleId || '—'} · Cons {formatDisplayDate(mov.movementDate)}
                    </p>
                  </div>
                  <span className="font-mono tabular-nums text-sm font-semibold text-slate-900 shrink-0">
                    -{mov.quantity.toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
