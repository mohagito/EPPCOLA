/**
 * Clean semantic status indicators — solid colored dot + crisp label, zero pill clutter.
 */
export function ExpirationStatusLabel({ status, daysRemaining }) {
  if (status === 'EXPIRED') {
    const overdue = typeof daysRemaining === 'number' ? Math.abs(daysRemaining) : null;
    return (
      <span className="inline-flex items-center gap-2 text-xs font-medium text-red-700 whitespace-nowrap">
        <span className="w-2 h-2 rounded-full bg-red-600 shrink-0" aria-hidden="true" />
        <span>Expired{overdue !== null ? ` (${overdue}d ago)` : ''}</span>
      </span>
    );
  }

  if (status === 'NEAR_EXPIRATION') {
    const label =
      daysRemaining === 0
        ? 'Expires today'
        : `Near (${daysRemaining}d left)`;
    return (
      <span className="inline-flex items-center gap-2 text-xs font-medium text-amber-700 whitespace-nowrap">
        <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }

  if (status === 'DEPLETED') {
    return (
      <span className="inline-flex items-center gap-2 text-xs font-medium text-slate-400 whitespace-nowrap">
        <span className="w-2 h-2 rounded-full bg-slate-300 shrink-0" aria-hidden="true" />
        <span>Depleted</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-2 text-xs font-medium text-emerald-700 whitespace-nowrap">
      <span className="w-2 h-2 rounded-full bg-emerald-600 shrink-0" aria-hidden="true" />
      <span>Safe{typeof daysRemaining === 'number' ? ` (${daysRemaining}d)` : ''}</span>
    </span>
  );
}

export function BottleStatusLabel({ effectiveStatus, isNearExpiration, daysRemaining }) {
  if (effectiveStatus === 'VOIDED') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-700 whitespace-nowrap">
        <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" aria-hidden="true" />
        <span>VOIDED</span>
      </span>
    );
  }

  if (effectiveStatus === 'CONSUMED') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 whitespace-nowrap">
        <span className="w-2 h-2 rounded-full bg-slate-400 shrink-0" aria-hidden="true" />
        <span>CONSUMED</span>
      </span>
    );
  }

  if (effectiveStatus === 'BLOCKED') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-purple-700 whitespace-nowrap">
        <span className="w-2 h-2 rounded-full bg-purple-600 shrink-0" aria-hidden="true" />
        <span>BLOCKED</span>
      </span>
    );
  }

  if (effectiveStatus === 'EXPIRED') {
    const overdue = typeof daysRemaining === 'number' ? Math.abs(daysRemaining) : null;
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 whitespace-nowrap">
        <span className="w-2 h-2 rounded-full bg-red-600 shrink-0" aria-hidden="true" />
        <span>EXPIRED{overdue !== null ? ` (${overdue}d)` : ''}</span>
      </span>
    );
  }

  if (isNearExpiration) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
        <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" aria-hidden="true" />
        <span>IN_STOCK ({daysRemaining === 0 ? 'today' : `${daysRemaining}d`})</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
      <span className="w-2 h-2 rounded-full bg-emerald-600 shrink-0" aria-hidden="true" />
      <span>IN_STOCK</span>
    </span>
  );
}
