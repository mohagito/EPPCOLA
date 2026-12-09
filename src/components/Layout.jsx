import { useState } from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Clock,
  History,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Scale,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useWarehouse } from '../context/WarehouseContext.jsx';

const NAV_ITEMS = [
  { id: 'dashboard', label: 'Dashboard', shortLabel: 'Dashboard', icon: LayoutDashboard, managerOnly: false, group: 'Operations' },
  { id: 'inventory', label: 'Stock & Bottles', shortLabel: 'Stock', icon: Layers, managerOnly: true, group: 'Operations' },
  { id: 'incoming', label: 'Incoming Stock', shortLabel: 'Incoming', icon: ArrowDownToLine, managerOnly: true, group: 'Operations' },
  { id: 'outgoing', label: 'Consumed Bottles', shortLabel: 'Consumed', icon: ArrowUpFromLine, managerOnly: false, group: 'Operations' },
  { id: 'adjust', label: 'Stock Adjustment', shortLabel: 'Adjust', icon: Scale, managerOnly: true, group: 'Operations' },
  { id: 'expiration', label: 'Expiration Monitor', shortLabel: 'Expiry', icon: Clock, managerOnly: true, group: 'Monitoring' },
  { id: 'movements', label: 'Movement History', shortLabel: 'History', icon: History, managerOnly: true, group: 'Monitoring' },
  { id: 'references', label: 'References', shortLabel: 'Refs', icon: Package, managerOnly: true, group: 'Administration' },
];

const MANAGER_MOBILE_TAB_IDS = ['dashboard', 'inventory', 'incoming', 'outgoing', 'expiration'];
const OPERATOR_MOBILE_TAB_IDS = ['dashboard', 'outgoing'];

const PAGE_TITLES = {
  dashboard: 'Dashboard',
  inventory: 'Stock & Bottles',
  incoming: 'Incoming Stock',
  outgoing: 'Consumed Bottles',
  adjust: 'Stock Adjustment',
  expiration: 'Expiration Monitor',
  movements: 'Movement History',
  references: 'References',
};

export function Layout({ activePage, onNavigate, children }) {
  const { userProfile, isManager, signOutUser } = useAuth();
  const { metrics, dataError } = useWarehouse();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const visibleNav = NAV_ITEMS.filter((item) => !item.managerOnly || isManager);
  const mobileTabIds = isManager ? MANAGER_MOBILE_TAB_IDS : OPERATOR_MOBILE_TAB_IDS;
  const mobileTabs = visibleNav.filter((item) => mobileTabIds.includes(item.id));
  const groups = isManager ? ['Operations', 'Monitoring', 'Administration'] : ['Operations'];

  const alertCount = metrics.alertBottlesCount;

  const handleSelectPage = (pageId) => {
    onNavigate(pageId);
    setMobileMenuOpen(false);
  };

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full bg-[#0B1324] text-slate-200 select-none">
      {/* Brand mark */}
      <div className="h-14 sm:h-16 px-5 sm:px-6 flex items-center justify-between border-b border-slate-800/80 shrink-0">
        <button
          type="button"
          onClick={() => handleSelectPage('dashboard')}
          className="flex items-center gap-2.5 text-left focus:outline-none min-h-[44px]"
        >
          <span className="w-7 h-7 rounded-lg bg-emerald-600 flex items-center justify-center text-white font-bold text-sm shrink-0">
            C
          </span>
          <span className="text-base font-bold tracking-tight text-white whitespace-nowrap">
            ColaStock
          </span>
        </button>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-white rounded-lg"
          aria-label="Close navigation menu"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Navigation groups */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5" aria-label="Primary navigation">
        {groups.map((group) => {
          const items = visibleNav.filter((i) => i.group === group);
          if (items.length === 0) return null;
          return (
            <div key={group}>
              <div className="px-3 mb-1.5 text-xs font-medium text-slate-400 tracking-[0.02em]">
                {group}
              </div>
              <ul className="space-y-0.5">
                {items.map((item) => {
                  const Icon = item.icon;
                  const isActive = activePage === item.id;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => handleSelectPage(item.id)}
                        className={`w-full min-h-[44px] flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                          isActive
                            ? 'bg-emerald-600/15 text-emerald-400'
                            : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
                        }`}
                      >
                        <span className="flex items-center gap-3 min-w-0">
                          <Icon
                            className={`w-4 h-4 shrink-0 ${
                              isActive ? 'text-emerald-400' : 'text-slate-400'
                            }`}
                          />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {item.id === 'expiration' && alertCount > 0 && (
                          <span className="font-mono text-xs tabular-nums text-amber-400 shrink-0">
                            {alertCount}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>

      {/* Active Role & Lock / Switch Portal */}
      <div className="p-4 border-t border-slate-800/80 shrink-0 space-y-3">
        <div className="px-1 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-medium text-white truncate">{userProfile?.displayName}</p>
            <p className="text-[11px] font-mono text-slate-400 truncate mt-0.5">
              {isManager ? 'Full Access' : 'Operator Portal'}
            </p>
          </div>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold uppercase tracking-wider border shrink-0 ${
              isManager
                ? 'bg-[#342209] border-[#784A0D] text-amber-400'
                : 'bg-[#0A2C22] border-[#0F6E50] text-emerald-400'
            }`}
          >
            {isManager ? 'MANAGER' : 'OPERATOR'}
          </span>
        </div>

        <button
          type="button"
          onClick={() => {
            setMobileMenuOpen(false);
            signOutUser();
          }}
          className="w-full min-h-[42px] flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-300 hover:text-white bg-slate-800/70 hover:bg-slate-800 border border-slate-700/70 rounded-lg transition-colors whitespace-nowrap"
        >
          <LogOut className="w-3.5 h-3.5 shrink-0" />
          Lock / Switch Portal
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop fixed navy sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {renderSidebarContent()}
      </aside>

      {/* Mobile slide-out drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-[1px]"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-72 max-w-[84vw] h-full z-10 shadow-2xl">
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Main content area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Compact sticky top bar */}
        <header className="h-14 sm:h-16 bg-white/95 backdrop-blur-md border-b border-slate-200 px-3 sm:px-8 flex items-center justify-between gap-3 sticky top-0 z-30">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden min-h-[44px] min-w-[44px] -ml-1 flex items-center justify-center text-slate-700 hover:text-slate-900 rounded-lg active:bg-slate-100"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="text-base sm:text-lg font-semibold text-slate-900 truncate">
              {PAGE_TITLES[activePage] || 'ColaStock'}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isManager && activePage !== 'incoming' && (
              <button
                type="button"
                onClick={() => onNavigate('incoming')}
                className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-[38px] px-3 sm:px-4 py-2 text-xs sm:text-sm font-medium text-white bg-emerald-700 hover:bg-emerald-800 active:scale-[0.98] rounded-lg transition-all whitespace-nowrap shrink-0"
              >
                <ArrowDownToLine className="w-4 h-4 shrink-0" />
                <span>Receive</span>
              </button>
            )}
            {!isManager && activePage !== 'outgoing' && (
              <button
                type="button"
                onClick={() => onNavigate('outgoing')}
                className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-[38px] px-3 sm:px-4 py-2 text-xs sm:text-sm font-medium text-white bg-emerald-700 hover:bg-emerald-800 active:scale-[0.98] rounded-lg transition-all whitespace-nowrap shrink-0"
              >
                <ArrowUpFromLine className="w-4 h-4 shrink-0" />
                <span>Consume</span>
              </button>
            )}
          </div>
        </header>

        {/* Scrollable page body with bottom space for mobile tab bar */}
        <main className="flex-1 px-3 py-4 sm:p-6 lg:p-8 pb-24 lg:pb-8 max-w-[1440px] w-full mx-auto">
          {dataError && (
            <div className="mb-4 bg-white border border-red-200 rounded-xl p-4 flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900">Data Sync Issue</h2>
                <p className="text-xs sm:text-sm text-slate-600 mt-0.5 break-words">{dataError}</p>
              </div>
            </div>
          )}
          {children}
        </main>
      </div>

      {/* Mobile thumb-zone bottom navigation bar */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className={`grid ${isManager ? 'grid-cols-5' : 'grid-cols-2'} h-15`}>
          {mobileTabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activePage === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSelectPage(tab.id)}
                className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] transition-colors ${
                  isActive ? 'text-emerald-700' : 'text-slate-500 active:text-slate-900'
                }`}
              >
                <Icon className="w-5 h-5 shrink-0" />
                <span className="text-[10px] font-medium leading-none tracking-tight whitespace-nowrap">
                  {tab.shortLabel}
                </span>
                {tab.id === 'expiration' && alertCount > 0 && (
                  <span className="absolute top-1.5 right-3 font-mono text-[10px] font-bold text-amber-700 tabular-nums">
                    {alertCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
