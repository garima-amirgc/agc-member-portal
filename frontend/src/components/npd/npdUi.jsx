// Shared visual primitives for the NPD module (Gates 1–3), introduced
// 2026-11-24 as part of a visual/UX redesign. Rather than inventing a new
// look, these extend conventions that already exist elsewhere in this app
// and already read as polished — the colored-ring stat card from
// components/teamTimeOff/SummaryCards.jsx, and the gradient avatar chip /
// gradient header bar from NpdRequestBoardTable.jsx — so the whole NPD
// module (dashboard, Gate 1 form, Gate 2, Gate 3) reads as one consistent
// product instead of three separately-built forms bolted together.

// ── Stat tile (colored ring) ───────────────────────────────────────────────
const TILE_ACCENTS = {
  slate: "bg-white ring-1 ring-slate-200/80 dark:bg-[#141414] dark:ring-white/10",
  blue: "bg-blue-50 ring-1 ring-blue-200/70 dark:bg-blue-950/20 dark:ring-blue-900/40",
  emerald: "bg-emerald-50 ring-1 ring-emerald-200/70 dark:bg-emerald-950/15 dark:ring-emerald-900/40",
  amber: "bg-amber-50 ring-1 ring-amber-200/70 dark:bg-amber-950/15 dark:ring-amber-900/40",
  rose: "bg-rose-50 ring-1 ring-rose-200/70 dark:bg-rose-950/20 dark:ring-rose-900/40",
  violet: "bg-violet-50 ring-1 ring-violet-200/70 dark:bg-violet-950/15 dark:ring-violet-900/40",
  sky: "bg-sky-50 ring-1 ring-sky-200/70 dark:bg-sky-950/15 dark:ring-sky-900/40",
};
const TILE_VALUE = {
  slate: "text-slate-900 dark:text-white",
  blue: "text-[#0B3EAF] dark:text-sky-300",
  emerald: "text-emerald-700 dark:text-emerald-300",
  amber: "text-amber-700 dark:text-amber-300",
  rose: "text-rose-700 dark:text-rose-300",
  violet: "text-violet-700 dark:text-violet-300",
  sky: "text-sky-700 dark:text-sky-300",
};
const TILE_LABEL = {
  slate: "text-slate-500 dark:text-slate-400",
  blue: "text-[#0B3EAF]/70 dark:text-sky-300/70",
  emerald: "text-emerald-700/80 dark:text-emerald-300/70",
  amber: "text-amber-700/80 dark:text-amber-300/70",
  rose: "text-rose-600/80 dark:text-rose-300/70",
  violet: "text-violet-700/80 dark:text-violet-300/70",
  sky: "text-sky-700/80 dark:text-sky-300/70",
};

export function NpdStatTile({ label, value, accent = "slate" }) {
  return (
    <div
      className={`rounded-2xl p-3 text-center shadow-sm transition hover:-translate-y-0.5 hover:shadow-md sm:p-4 ${
        TILE_ACCENTS[accent] || TILE_ACCENTS.slate
      }`}
    >
      <div className={`text-xl font-extrabold leading-tight tabular-nums sm:text-2xl ${TILE_VALUE[accent] || TILE_VALUE.slate}`}>{value}</div>
      <div className={`mt-1 text-[10px] font-bold uppercase leading-tight tracking-wide sm:text-[11px] ${TILE_LABEL[accent] || TILE_LABEL.slate}`}>
        {label}
      </div>
    </div>
  );
}

// ── Avatar chip ─────────────────────────────────────────────────────────────
// Same gradient-ring recipe as NpdRequestBoardTable.jsx's RequesterCell,
// generalized so Gate 2/3 task rows can show "who's on this" at a glance
// instead of just a bare text field.
export function npdInitials(name) {
  const source = String(name || "").trim();
  if (!source) return "?";
  const parts = source.split(/\s+/).filter(Boolean);
  const a = parts[0]?.[0] || "";
  const b = parts.length > 1 ? parts[parts.length - 1]?.[0] || "" : "";
  return String(a + b).toUpperCase() || "?";
}

export function NpdAvatarChip({ name, size = "sm" }) {
  const dims = size === "md" ? "h-7 w-7 text-[10px]" : "h-6 w-6 text-[9px]";
  if (!name) {
    return (
      <div
        className={`flex shrink-0 items-center justify-center rounded-full border border-dashed border-slate-300 text-slate-400 dark:border-slate-700 dark:text-slate-600 ${dims}`}
      >
        ?
      </div>
    );
  }
  return (
    <div className={`shrink-0 overflow-hidden rounded-full bg-gradient-to-br from-[#0B3EAF] to-[#1a5fd4] p-[2px] ${dims}`} title={name}>
      <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-white font-bold text-[#0B3EAF] dark:bg-[#141414] dark:text-[#A7D344]">
        {npdInitials(name)}
      </div>
    </div>
  );
}

// ── Gradient panel header ───────────────────────────────────────────────────
// Same blue gradient treatment as NpdRequestBoardTable.jsx's header bar,
// generalized so every gate's "hero" header reads as one family. Expects to
// sit at the top of a `card no-title-underline overflow-hidden p-0` wrapper.
export function NpdPanelHeader({ title, subtitle, badge, children }) {
  return (
    <div className="relative border-b border-[#082d82]/30 bg-gradient-to-r from-[#0B3EAF] via-[#0d4bc4] to-[#1a5fd4] text-white">
      <div className="flex flex-col gap-3 px-4 py-4 sm:px-5 sm:py-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <h2 className="text-lg font-bold tracking-tight text-white sm:text-xl">{title}</h2>
          {subtitle ? <p className="mt-0.5 text-xs text-white/75">{subtitle}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {badge}
          {children}
        </div>
      </div>
    </div>
  );
}

export function NpdEmptyState({ title, subtitle }) {
  return (
    <div className="mx-auto my-6 max-w-md rounded-xl border border-dashed border-slate-200 bg-slate-50 px-6 py-10 text-center dark:border-white/10 dark:bg-white/[0.03]">
      <p className="text-sm font-semibold text-slate-800 dark:text-white">{title}</p>
      {subtitle ? <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p> : null}
    </div>
  );
}

// Small chevron used to indicate a collapsed/expandable task row.
export function NpdChevron({ open }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="currentColor"
      className={`h-4 w-4 shrink-0 text-slate-400 transition-transform dark:text-slate-500 ${open ? "rotate-180" : ""}`}
    >
      <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" />
    </svg>
  );
}

// ── Info tooltip ("?" icon) ────────────────────────────────────────────────
// Small question-mark icon placed next to a field label. Hovering (or
// keyboard-focusing) it shows a short explanation of what the field means.
export function NpdInfoTip({ text, className = "" }) {
  if (!text) return null;
  return (
    <span className={`group relative ml-1 inline-flex align-middle ${className}`}>
      <button
        type="button"
        tabIndex={0}
        aria-label={text}
        className="flex h-4 w-4 cursor-help items-center justify-center rounded-full border border-slate-400 text-[10px] font-bold leading-none text-slate-500 transition hover:border-[#0B3EAF] hover:text-[#0B3EAF] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0B3EAF]/40 dark:border-slate-500 dark:text-slate-400 dark:hover:border-[#A7D344] dark:hover:text-[#A7D344]"
      >
        ?
      </button>
      <span
        role="tooltip"
        className="pointer-events-none invisible absolute bottom-full left-1/2 z-50 mb-2 w-56 -translate-x-1/2 rounded-md bg-slate-900 px-3 py-2 text-xs font-normal normal-case leading-snug tracking-normal text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100 dark:bg-slate-700"
      >
        {text}
        <span className="absolute left-1/2 top-full -translate-x-1/2 border-4 border-transparent border-t-slate-900 dark:border-t-slate-700" />
      </span>
    </span>
  );
}
