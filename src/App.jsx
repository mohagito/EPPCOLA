import { useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { WarehouseProvider } from './context/WarehouseContext.jsx';
import { ErrorBoundary } from './components/ErrorBoundary.jsx';
import { Layout } from './components/Layout.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { DashboardPage } from './pages/DashboardPage.jsx';
import { InventoryPage } from './pages/InventoryPage.jsx';
import { IncomingStockPage } from './pages/IncomingStockPage.jsx';
import { OutgoingStockPage } from './pages/OutgoingStockPage.jsx';
import { ExpirationPage } from './pages/ExpirationPage.jsx';
import { MovementsPage } from './pages/MovementsPage.jsx';
import { ReferencesPage } from './pages/ReferencesPage.jsx';
import { StockAdjustmentPage } from './pages/StockAdjustmentPage.jsx';

const OPERATOR_ALLOWED_PAGES = new Set(['dashboard', 'outgoing']);

function WorkspaceRouter() {
  const { authReady, isActiveStaff, isManager } = useAuth();
  const [activePage, setActivePage] = useState('dashboard');
  const [navParams, setNavParams] = useState({});

  function handleNavigate(page, params = {}) {
    const safePage = isManager || OPERATOR_ALLOWED_PAGES.has(page) ? page : 'dashboard';
    setNavParams(params);
    setActivePage(safePage);
  }

  function handleConsumeReference(referenceId) {
    setNavParams({ referenceId });
    setActivePage('outgoing');
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#0B101B] flex items-center justify-center">
        <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center font-bold text-sm">
          C
        </div>
      </div>
    );
  }

  if (!isActiveStaff) {
    return <LoginPage />;
  }

  const effectivePage =
    isManager || OPERATOR_ALLOWED_PAGES.has(activePage) ? activePage : 'dashboard';

  return (
    <Layout activePage={effectivePage} onNavigate={(page) => handleNavigate(page)}>
      {effectivePage === 'dashboard' && <DashboardPage onNavigate={handleNavigate} />}
      {isManager && effectivePage === 'inventory' && (
        <InventoryPage
          onNavigate={handleNavigate}
          onConsumeReference={handleConsumeReference}
        />
      )}
      {isManager && effectivePage === 'incoming' && (
        <IncomingStockPage
          preselectedRefId={navParams.referenceId || ''}
          onNavigate={handleNavigate}
        />
      )}
      {effectivePage === 'outgoing' && (
        <OutgoingStockPage preselectedRefId={navParams.referenceId || ''} />
      )}
      {isManager && effectivePage === 'adjust' && (
        <StockAdjustmentPage
          preselectedRefId={navParams.referenceId || ''}
          onNavigate={handleNavigate}
        />
      )}
      {isManager && effectivePage === 'expiration' && (
        <ExpirationPage onConsumeReference={handleConsumeReference} />
      )}
      {isManager && effectivePage === 'movements' && <MovementsPage />}
      {isManager && effectivePage === 'references' && <ReferencesPage />}
    </Layout>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <WarehouseProvider>
          <WorkspaceRouter />
        </WarehouseProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
