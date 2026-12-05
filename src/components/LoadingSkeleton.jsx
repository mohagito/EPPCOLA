export function DashboardSkeleton() {
  return (
    <div className="space-y-6 animate-pulse">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div key={idx} className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="h-3.5 w-28 bg-slate-200 rounded mb-4" />
            <div className="h-8 w-24 bg-slate-200 rounded mb-2" />
            <div className="h-3 w-36 bg-slate-100 rounded" />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6 h-80">
          <div className="h-4 w-44 bg-slate-200 rounded mb-6" />
          <div className="h-56 bg-slate-100 rounded" />
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-6 h-80">
          <div className="h-4 w-44 bg-slate-200 rounded mb-6" />
          <div className="h-56 bg-slate-100 rounded" />
        </div>
      </div>
    </div>
  );
}

export function TableSkeleton({ rows = 6, cols = 6 }) {
  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden animate-pulse">
      <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
        <div className="h-4 w-40 bg-slate-200 rounded" />
        <div className="h-8 w-52 bg-slate-100 rounded" />
      </div>
      <div className="divide-y divide-slate-100">
        {Array.from({ length: rows }).map((_, rIdx) => (
          <div key={rIdx} className="px-6 py-3.5 grid gap-4" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
            {Array.from({ length: cols }).map((__, cIdx) => (
              <div key={cIdx} className="h-4 bg-slate-100 rounded" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
