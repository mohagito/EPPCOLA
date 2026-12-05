import { createContext, useContext, useEffect, useState } from 'react';
import { BOOTSTRAP_MANAGER_EMAIL } from '../firebase/config.js';
import { seedInitialWorkspaceIfEmpty } from '../services/warehouseService.js';

const AuthContext = createContext(null);

const STAFF_PROFILES = {
  MANAGER: {
    id: 'test-manager-01',
    uid: 'test-manager-01',
    displayName: 'Warehouse Manager',
    email: BOOTSTRAP_MANAGER_EMAIL,
    role: 'MANAGER',
    active: true,
  },
  OPERATOR: {
    id: 'test-operator-01',
    uid: 'test-operator-01',
    displayName: 'Warehouse Operator',
    email: 'operator@warehouse.local',
    role: 'OPERATOR',
    active: true,
  },
};

export function AuthProvider({ children }) {
  // Server-verified session held strictly in React memory (never localStorage/sessionStorage)
  const [session, setSession] = useState(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState(null);

  const activeRole = session?.role || null;
  const userProfile = activeRole ? STAFF_PROFILES[activeRole] || null : null;

  useEffect(() => {
    if (activeRole === 'MANAGER') {
      seedInitialWorkspaceIfEmpty(STAFF_PROFILES.MANAGER).catch((err) => {
        console.warn('Workspace initial reference check notice:', err);
      });
    }
  }, [activeRole]);

  async function verifyPin(role, pin) {
    setSigningIn(true);
    setAuthError(null);

    try {
      const response = await fetch('/api/auth/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role, pin }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.authenticated || !data?.token) {
        const message =
          data?.error ||
          (response.status === 404 || response.status >= 500
            ? 'Verification service unavailable. Please redeploy or try again.'
            : 'Incorrect PIN. Please try again.');
        setAuthError(message);
        return { ok: false, error: message };
      }

      setSession({
        role: data.role,
        token: data.token,
      });
      return { ok: true, role: data.role };
    } catch {
      const message = 'Unable to reach verification server. Please try again.';
      setAuthError(message);
      return { ok: false, error: message };
    } finally {
      setSigningIn(false);
    }
  }

  function clearAuthError() {
    setAuthError(null);
  }

  async function signOutUser() {
    setSession(null);
    setAuthError(null);
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Session is already cleared from memory
    }
  }

  const isManager = userProfile?.role === 'MANAGER';
  const isOperator = userProfile?.role === 'OPERATOR';
  const isActiveStaff = Boolean(userProfile && session?.token);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser: null,
        userProfile,
        sessionToken: session?.token || null,
        authReady: true,
        authError,
        signingIn,
        isManager,
        isOperator,
        isActiveStaff,
        isAuthDisabled: false,
        verifyPin,
        clearAuthError,
        signOutUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
