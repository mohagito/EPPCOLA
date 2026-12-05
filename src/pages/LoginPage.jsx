import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Delete, Lock, ShieldCheck, UserCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';

const PIN_LENGTH = 4;

const KEYPAD_ROWS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
];

export function LoginPage() {
  const { verifyPin, signingIn, authError, clearAuthError } = useAuth();
  const [selectedRole, setSelectedRole] = useState(null); // null | 'MANAGER' | 'OPERATOR'
  const [pin, setPin] = useState('');
  const [shakeError, setShakeError] = useState(false);

  const pinRef = useRef('');
  const submittingRef = useRef(false);
  const resetTimerRef = useRef(null);

  const isManagerRole = selectedRole === 'MANAGER';

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const submitPin = useCallback(
    async (roleToVerify, candidatePin) => {
      try {
        const result = await verifyPin(roleToVerify, candidatePin);
        if (!result.ok) {
          setShakeError(true);
          if (resetTimerRef.current !== null) {
            window.clearTimeout(resetTimerRef.current);
          }
          resetTimerRef.current = window.setTimeout(() => {
            pinRef.current = '';
            setPin('');
            setShakeError(false);
            submittingRef.current = false;
            resetTimerRef.current = null;
          }, 420);
        } else {
          submittingRef.current = false;
        }
      } catch {
        submittingRef.current = false;
      }
    },
    [verifyPin]
  );

  const handleDigit = useCallback(
    (digit) => {
      if (!selectedRole || signingIn || shakeError || submittingRef.current) return;
      if (pinRef.current.length >= PIN_LENGTH) return;
      if (authError) clearAuthError();

      const next = pinRef.current + digit;
      pinRef.current = next;
      setPin(next);

      if (next.length === PIN_LENGTH) {
        submittingRef.current = true;
        void submitPin(selectedRole, next);
      }
    },
    [selectedRole, signingIn, shakeError, authError, clearAuthError, submitPin]
  );

  const handleBackspace = useCallback(() => {
    if (!selectedRole || signingIn || submittingRef.current) return;
    if (authError) clearAuthError();
    const next = pinRef.current.slice(0, -1);
    pinRef.current = next;
    setPin(next);
  }, [selectedRole, signingIn, authError, clearAuthError]);

  const handleClear = useCallback(() => {
    if (!selectedRole || signingIn || submittingRef.current) return;
    if (authError) clearAuthError();
    pinRef.current = '';
    setPin('');
  }, [selectedRole, signingIn, authError, clearAuthError]);

  const handleBack = useCallback(() => {
    if (signingIn) return;
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    submittingRef.current = false;
    pinRef.current = '';
    setShakeError(false);
    clearAuthError();
    setPin('');
    setSelectedRole(null);
  }, [signingIn, clearAuthError]);

  // Support physical keyboard entry while on the PIN keypad screen
  useEffect(() => {
    if (!selectedRole) return undefined;

    function onKeyDown(e) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        handleDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleBackspace();
      } else if (e.key === 'Delete') {
        e.preventDefault();
        handleClear();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        handleBack();
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedRole, handleDigit, handleBackspace, handleClear, handleBack]);

  return (
    <div className="min-h-screen bg-[#0B101B] text-white flex flex-col items-center justify-center px-4 py-8 select-none">
      {!selectedRole ? (
        /* Step 1: Role Portal Selection */
        <div className="w-full max-w-md space-y-8">
          <div className="text-center space-y-3">
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-emerald-600 text-white font-bold text-xl shadow-lg shadow-emerald-950/50">
              C
            </div>
            <div>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
                ColaStock
              </h1>
              <p className="mt-1.5 text-sm font-mono text-slate-400">
                Select portal to enter security PIN
              </p>
            </div>
          </div>

          <div className="space-y-3.5">
            <button
              type="button"
              onClick={() => {
                clearAuthError();
                pinRef.current = '';
                submittingRef.current = false;
                setPin('');
                setSelectedRole('MANAGER');
              }}
              className="w-full text-left p-5 rounded-2xl bg-[#131C2E] hover:bg-[#18243B] border border-[#24334F] hover:border-amber-500/50 transition-all flex items-center justify-between gap-4 group active:scale-[0.99]"
            >
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-12 h-12 rounded-xl bg-[#2C1D09] border border-[#784A0D] text-amber-400 flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-6 h-6" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5">
                    <span className="text-base font-bold text-white">Manager</span>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-semibold uppercase tracking-wider bg-[#342209] border border-[#784A0D] text-amber-400">
                      MANAGER
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                    Full inventory, incoming stock, labels, expiration &amp; administration
                  </p>
                </div>
              </div>
              <ChevronRight className="w-5 h-5 text-slate-500 group-hover:text-amber-400 shrink-0 transition-colors" />
            </button>

            <button
              type="button"
              onClick={() => {
                clearAuthError();
                pinRef.current = '';
                submittingRef.current = false;
                setPin('');
                setSelectedRole('OPERATOR');
              }}
              className="w-full text-left p-5 rounded-2xl bg-[#131C2E] hover:bg-[#18243B] border border-[#24334F] hover:border-emerald-500/50 transition-all flex items-center justify-between gap-4 group active:scale-[0.99]"
            >
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-12 h-12 rounded-xl bg-[#0A2C22] border border-[#0F6E50] text-emerald-400 flex items-center justify-center shrink-0">
                  <UserCheck className="w-6 h-6" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5">
                    <span className="text-base font-bold text-white">Operator</span>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-semibold uppercase tracking-wider bg-[#0A2C22] border border-[#0F6E50] text-emerald-400">
                      OPERATOR
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                    Dashboard overview &amp; Consumed Bottles (FEFO)
                  </p>
                </div>
              </div>
              <ChevronRight className="w-5 h-5 text-slate-500 group-hover:text-emerald-400 shrink-0 transition-colors" />
            </button>
          </div>
        </div>
      ) : (
        /* Step 2: 4-Digit Security PIN Keypad (Inspired by reference design) */
        <div className="w-full max-w-md">
          {/* Top Bar: Back pill & Role pill */}
          <div className="flex items-center justify-between gap-4 mb-10">
            <button
              type="button"
              onClick={handleBack}
              disabled={signingIn}
              className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-full bg-[#151F32] hover:bg-[#1C2942] border border-[#2A3A57] text-sm font-medium text-slate-200 transition-colors disabled:opacity-50"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back</span>
            </button>

            <span
              className={`px-3.5 py-1 rounded-full text-xs font-mono font-semibold uppercase tracking-wider border ${
                isManagerRole
                  ? 'bg-[#342209] border-[#784A0D] text-amber-400'
                  : 'bg-[#0A2C22] border-[#0F6E50] text-emerald-400'
              }`}
            >
              {selectedRole}
            </span>
          </div>

          {/* Center Lock Header & PIN Dots */}
          <div className="flex flex-col items-center text-center">
            <div
              className={`w-14 h-14 rounded-2xl border flex items-center justify-center ${
                isManagerRole
                  ? 'bg-[#2C1D09] border-[#784A0D] text-amber-400'
                  : 'bg-[#0A2C22] border-[#0F6E50] text-emerald-400'
              }`}
            >
              <Lock className="w-6 h-6" />
            </div>

            <h2 className="mt-4 text-2xl font-bold tracking-tight text-white">
              {isManagerRole ? 'Manager' : 'Operator'}
            </h2>
            <p className="mt-1.5 font-mono text-sm text-slate-400">
              {signingIn ? 'Verifying PIN...' : 'Enter 4-digit security PIN'}
            </p>

            {/* 4-dot PIN indicator */}
            <div
              className={`mt-6 flex items-center justify-center gap-4 transition-transform ${
                shakeError ? 'translate-x-1' : ''
              }`}
              aria-label={`Entered ${pin.length} of ${PIN_LENGTH} digits`}
            >
              {Array.from({ length: PIN_LENGTH }).map((_, idx) => {
                const filled = idx < pin.length;
                return (
                  <span
                    key={idx}
                    className={`w-4 h-4 rounded-full border-2 transition-all duration-150 ${
                      shakeError
                        ? 'border-red-500 bg-red-500/40'
                        : filled
                          ? isManagerRole
                            ? 'border-amber-400 bg-amber-400 scale-110'
                            : 'border-emerald-400 bg-emerald-400 scale-110'
                          : 'border-slate-500/80 bg-transparent'
                    }`}
                  />
                );
              })}
            </div>

            {/* Inline error feedback */}
            <div className="min-h-[24px] mt-3">
              {authError && (
                <p className="text-xs font-mono text-red-400" role="alert">
                  {authError}
                </p>
              )}
            </div>
          </div>

          {/* 3x4 Numeric Keypad */}
          <div className="mt-5 grid grid-cols-3 gap-3 max-w-[348px] mx-auto">
            {KEYPAD_ROWS.flat().map((digit) => (
              <button
                key={digit}
                type="button"
                disabled={signingIn}
                onClick={() => handleDigit(digit)}
                className="h-15 sm:h-16 rounded-xl bg-[#141E31] hover:bg-[#1C2A44] active:bg-[#223454] active:scale-[0.97] border border-[#243451] text-white font-mono text-xl font-bold transition-all disabled:opacity-50"
              >
                {digit}
              </button>
            ))}

            <button
              type="button"
              disabled={signingIn}
              onClick={handleClear}
              className="h-15 sm:h-16 rounded-xl bg-[#141E31] hover:bg-[#1C2A44] active:bg-[#223454] active:scale-[0.97] border border-[#243451] text-slate-400 hover:text-slate-200 font-mono text-sm font-semibold tracking-wider transition-all disabled:opacity-50"
            >
              CLR
            </button>

            <button
              type="button"
              disabled={signingIn}
              onClick={() => handleDigit('0')}
              className="h-15 sm:h-16 rounded-xl bg-[#141E31] hover:bg-[#1C2A44] active:bg-[#223454] active:scale-[0.97] border border-[#243451] text-white font-mono text-xl font-bold transition-all disabled:opacity-50"
            >
              0
            </button>

            <button
              type="button"
              disabled={signingIn}
              onClick={handleBackspace}
              aria-label="Backspace"
              className="h-15 sm:h-16 rounded-xl bg-[#141E31] hover:bg-[#1C2A44] active:bg-[#223454] active:scale-[0.97] border border-[#243451] text-slate-300 hover:text-white flex items-center justify-center transition-all disabled:opacity-50"
            >
              <Delete className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
