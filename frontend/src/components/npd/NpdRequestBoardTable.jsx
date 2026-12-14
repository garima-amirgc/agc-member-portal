import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { npdPriorityBadgeClass } from "../../utils/npdScoring";
import { npdProjectStage, NPD_PROJECT_STAGES } from "./NpdStageTracker";

const FIELD =
  "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 shadow-sm transition focus:border-[#0B3EAF] focus:outline-none focus:ring-2 focus:ring-[#0B3EAF]/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:focus:border-[#A7D344] dark:focus:ring-[#A7D344]/20";

// Stage (Gate 1/2/3/Launched) is the board's primary grouping now — it's
// what tells you where a project actually stands in the pipeline. Priority
// tier is still shown as a per-row badge (see PriorityBadge below), but it's
// a one-time Gate 1 scoring output, not pipeline progress, so it's no longer
// the board's headline stat/filter — moved there 2026-11-24 per Garima's
// own observation that Priority belongs under Gate 1, not on the all-projects board.
const STAGE_TABS = [{ key: "", label: "All" }, ...NPD_PROJECT_STAGES];

const TAB_ACTIVE = "bg-white text-[#0B3EAF] dark:bg-[#A7D344] dark:text-[#0a0a0a]";
const TAB_IDLE = "bg-white/10 text-white/85 hover:bg-white/20";

const TH_BASE =
  "px-2 py-3 text-left text-[9px] font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300";
const TD = "px-2 py-3 align-middle";
const BADGE =
  "inline-flex max-w-full items-center justify-center rounded px-1.5 py-0.5 text-[9px] font-bold uppercase leading-tight tracking-wide";

function vline(isLast) {
  return isLast ? "" : "border-r border-slate-200 dark:border-slate-600/55";
}

const HEADER_COL_BG = {
  id: "bg-slate-200/70 dark:bg-slate-800",
  status: "bg-indigo-100/50 dark:bg-indigo-950/30",
  requester: "bg-[rgba(11,62,175,0.1)] dark:bg-[rgba(11,62,175,0.28)]",
  product: "bg-[rgba(11,62,175,0.06)] dark:bg-[rgba(11,62,175,0.18)]",
  plant: "bg-amber-100/50 dark:bg-amber-950/30",
  channel: "bg-sky-100/55 dark:bg-sky-950/35",
  economics: "bg-emerald-100/45 dark:bg-emerald-950/30",
  start: "bg-violet-100/45 dark:bg-violet-950/30",
  end: "bg-slate-200/55 dark:bg-slate-800/80",
  actions: "bg-slate-200/60 dark:bg-slate-800",
};

function bodyColBg(col, rowIdx) {
  const alt = rowIdx % 2 === 1;
  const map = {
    id: alt ? "bg-slate-200/45 dark:bg-slate-800/70" : "bg-slate-100/80 dark:bg-slate-800/45",
    status: alt ? "bg-indigo-50/85 dark:bg-indigo-950/18" : "bg-indigo-50/45 dark:bg-indigo-950/10",
    requester: alt ? "bg-blue-50 dark:bg-blue-950/25" : "bg-blue-50/45 dark:bg-blue-950/15",
    product: alt ? "bg-[#eef3fa] dark:bg-[#1e2433]" : "bg-white dark:bg-[#141414]",
    plant: alt ? "bg-amber-50/85 dark:bg-amber-950/18" : "bg-amber-50/45 dark:bg-amber-950/10",
    channel: alt ? "bg-sky-50/95 dark:bg-sky-950/20" : "bg-sky-50/55 dark:bg-sky-950/10",
    economics: alt ? "bg-emerald-50/85 dark:bg-emerald-950/18" : "bg-emerald-50/45 dark:bg-emerald-950/10",
    start: alt ? "bg-violet-50/80 dark:bg-violet-950/18" : "bg-violet-50/40 dark:bg-violet-950/10",
    end: alt ? "bg-slate-100 dark:bg-slate-800/55" : "bg-slate-50 dark:bg-slate-800/35",
    actions: alt ? "bg-[#eef3fa] dark:bg-[#1e2433]" : "bg-white dark:bg-[#141414]",
  };
  return `${map[col] || (alt ? "bg-[#eef3fa]" : "bg-white")} group-hover:brightness-[0.98] dark:group-hover:brightness-110`;
}

function thClass(col, extra = "", isLast = false) {
  return [TH_BASE, HEADER_COL_BG[col] || "", vline(isLast), extra].filter(Boolean).join(" ");
}

function tdClass(col, rowIdx, extra = "", isLast = false) {
  return [TD, bodyColBg(col, rowIdx), vline(isLast), extra].filter(Boolean).join(" ");
}

function initialsFromName(name) {
  const source = String(name || "").trim();
  if (!source) return "?";
  const parts = source.split(/\s+/).filter(Boolean);
  const a = parts[0]?.[0] || "";
  const b = parts.length > 1 ? parts[parts.length - 1]?.[0] || "" : "";
  return String(a + b).toUpperCase() || "?";
}

function formatDate(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return "—";
  }
}

// Plant can now hold more than one pick (comma-joined in the one TEXT
// column — see NpdPlantField in NpdScorecardForm.jsx), so every place this
// board displays it needs to split it back out into a list.
function plantList(value) {
  return String(value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

// Compact "$1.2M" / "$450K" style — matches ScorecardKpis' fmtMoney on
// NpdDashboardPage.jsx, reused here for the per-row Economics cell so large
// Annual Revenue/GP$ figures stay readable in a narrow column.
function fmtCompactMoney(n) {
  if (n === null || n === undefined || n === "") return null;
  const num = Number(n);
  if (!Number.isFinite(num)) return null;
  const abs = Math.abs(num);
  if (abs >= 1_000_000) return `$${(num / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `$${(num / 1_000).toFixed(0)}K`;
  return `$${Math.round(num)}`;
}

function fmtVolume(n) {
  if (n === null || n === undefined || n === "") return null;
  const num = Number(n);
  if (!Number.isFinite(num)) return null;
  return `${num.toLocaleString()} kg`;
}

function StatPill({ label, value, accent }) {
  return (
    <div className={`flex min-h-[3rem] min-w-[3.75rem] flex-col items-center justify-center rounded-md px-2 py-1.5 text-center ${accent}`}>
      <div className="text-base font-bold leading-none tabular-nums">{value}</div>
      <div className="mt-0.5 text-[8px] font-semibold uppercase tracking-wide opacity-90">{label}</div>
    </div>
  );
}

function FilterGroup({ label, children, align = "start" }) {
  return (
    <div className={align === "end" ? "text-right" : ""}>
      <p className="mb-1.5 text-[9px] font-bold uppercase tracking-wide text-white/70">{label}</p>
      <div className={["flex flex-wrap gap-1", align === "end" ? "justify-end" : ""].join(" ")}>{children}</div>
    </div>
  );
}

function RequesterCell({ name }) {
  return (
    <div className="flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden">
      <div className="h-7 w-7 shrink-0 overflow-hidden rounded-full bg-gradient-to-br from-[#0B3EAF] to-[#1a5fd4] p-[2px]">
        <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-white text-[9px] font-bold text-[#0B3EAF] dark:bg-[#141414] dark:text-[#A7D344]">
          {initialsFromName(name)}
        </div>
      </div>
      <span className="truncate text-xs font-semibold text-slate-900 dark:text-white">{name || "—"}</span>
    </div>
  );
}

// Gate 1 launch scorecard's weighted score/priority — null until all 8
// scoring inputs are filled in, so this renders nothing rather than a
// misleading badge for a request that just hasn't been scored yet.
function PriorityBadge({ tier, score }) {
  if (!tier) return null;
  return (
    <span className={`${BADGE} ${npdPriorityBadgeClass(tier)}`} title={`Gate 1 Weighted Score: ${score}`}>
      {tier} ({score})
    </span>
  );
}

const STAGE_BADGE_COLORS = {
  slate: "bg-slate-100 text-slate-700 ring-1 ring-slate-200 dark:bg-slate-800/60 dark:text-slate-300 dark:ring-slate-700",
  sky: "bg-sky-100 text-sky-900 ring-1 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-200 dark:ring-sky-800",
  violet: "bg-violet-100 text-violet-900 ring-1 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-200 dark:ring-violet-800",
  emerald: "bg-emerald-100 text-emerald-800 ring-1 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-800",
  amber: "bg-amber-100 text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-800",
};

// Where this project currently stands (Gate 1/2/3/Launched) — the board's
// primary per-row indicator now; see the STAGE_TABS comment above.
function StageBadge({ request }) {
  const stage = npdProjectStage(request);
  return (
    <span className={`${BADGE} ${STAGE_BADGE_COLORS[stage.accent] || STAGE_BADGE_COLORS.slate}`} title={stage.sub}>
      {stage.label}
    </span>
  );
}

// The finer-grained status within whichever gate it's in — "Pending
// Project Manager review", "Pending SLT review", "Rejected", "Not yet
// scored", etc. (see gate1Sub/gate2Sub/gate3Sub in NpdStageTracker.jsx).
// This used to only be visible as a hover tooltip on the Stage badge above;
// it's its own column now so it doesn't need a hover to be seen.
function StatusBadge({ request }) {
  const stage = npdProjectStage(request);
  return (
    <span
      className={`inline-block max-w-full rounded px-1.5 py-1 text-left text-[10px] font-semibold leading-snug ${
        STAGE_BADGE_COLORS[stage.accent] || STAGE_BADGE_COLORS.slate
      }`}
    >
      {stage.sub}
    </span>
  );
}

// Compact Volume/Revenue/GP$ readout so these are visible straight from the
// board without opening a request, per explicit request. Renders nothing
// (a plain dash) once a request has none of the three filled in yet, same
// "quiet until there's something to show" convention as PriorityBadge.
function EconomicsCell({ request }) {
  const vol = fmtVolume(request.annual_volume_kg);
  const rev = fmtCompactMoney(request.annual_revenue);
  const gp = fmtCompactMoney(request.annual_gp_dollars);
  if (!vol && !rev && !gp) {
    return <span className="text-[10px] text-slate-400 dark:text-slate-500">—</span>;
  }
  const rows = [
    ["Vol", vol],
    ["Rev", rev],
    ["GP$", gp],
  ];
  return (
    <div className="space-y-0.5">
      {rows.map(([label, val]) => (
        <div key={label} className="flex items-baseline gap-1 text-[10px] leading-tight">
          <span className="w-6 shrink-0 font-semibold text-slate-500 dark:text-slate-400">{label}</span>
          <span className="truncate font-medium tabular-nums text-slate-800 dark:text-slate-200">{val || "—"}</span>
        </div>
      ))}
    </div>
  );
}

// Delete is shown to everyone (not just admins) because who's actually
// allowed to delete is a separate, admin-configured allowlist the frontend
// doesn't have visibility into (see canDeleteRequest on the backend) — the
// server is the real gate and rejects with a clear message if someone
// without permission clicks it.
function RowActions({ request, deletingId, onDelete }) {
  return (
    <div
      className="inline-flex max-w-full items-stretch overflow-hidden rounded-lg border border-slate-200/90 bg-white shadow-sm dark:border-white/10 dark:bg-[#1a1a1a]"
      role="group"
      aria-label={`Actions for ${request.request_number}`}
    >
      <Link
        to={`/npd/requests/${request.id}`}
        className="inline-flex h-8 shrink-0 items-center justify-center border-r border-slate-200/90 px-2.5 text-[10px] font-semibold text-[#0B3EAF] hover:bg-[#0B3EAF]/5 dark:border-white/10 dark:text-[#A7D344] dark:hover:bg-[#A7D344]/10"
      >
        Open
      </Link>
      <button
        type="button"
        disabled={deletingId === request.id}
        className="inline-flex h-8 shrink-0 items-center justify-center px-2.5 text-[10px] font-semibold text-red-600 transition hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950/40"
        onClick={() => onDelete?.(request)}
      >
        {deletingId === request.id ? "…" : "Delete"}
      </button>
    </div>
  );
}

export default function NpdRequestBoardTable({ requests, loading, onDelete, deletingId = null }) {
  const [stageFilter, setStageFilter] = useState("");
  const [query, setQuery] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const list = Array.isArray(requests) ? requests : [];

  const counts = useMemo(() => {
    const out = { all: list.length };
    for (const stage of NPD_PROJECT_STAGES) out[stage.key] = list.filter((r) => npdProjectStage(r).key === stage.key).length;
    return out;
  }, [list]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return list.filter((r) => {
      if (stageFilter && npdProjectStage(r).key !== stageFilter) return false;
      if (dateFrom || dateTo) {
        const startDate = r.created_at ? String(r.created_at).slice(0, 10) : null;
        if (!startDate) return false;
        if (dateFrom && startDate < dateFrom) return false;
        if (dateTo && startDate > dateTo) return false;
      }
      if (!q) return true;
      return (
        String(r.request_number || "").toLowerCase().includes(q) ||
        String(r.customer_name || "").toLowerCase().includes(q) ||
        String(r.product_name || "").toLowerCase().includes(q)
      );
    });
  }, [list, stageFilter, query, dateFrom, dateTo]);

  const hasActiveFilters = Boolean(stageFilter || query || dateFrom || dateTo);
  const clearAllFilters = () => {
    setStageFilter("");
    setQuery("");
    setDateFrom("");
    setDateTo("");
  };

  return (
    <section className="card no-title-underline min-w-0 overflow-hidden p-0 shadow-lg ring-1 ring-slate-200/80 dark:ring-white/10">
      <div className="relative border-b border-[#082d82]/30 bg-gradient-to-r from-[#0B3EAF] via-[#0d4bc4] to-[#1a5fd4] text-white">
        <div className="relative flex flex-col gap-4 px-4 py-4 sm:px-5 sm:py-5">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
            <div className="it-ticket-board-header min-w-0">
              <h2 className="text-lg font-bold tracking-tight text-white sm:text-xl">All Requests</h2>
              <p className="mt-0.5 text-xs text-white/75">Every project, and where it stands across Gate 1 → 3.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <StatPill label="Total" value={counts.all} accent="bg-white/15 ring-1 ring-white/20" />
              <StatPill label="Gate 1" value={counts.gate1 || 0} accent="bg-slate-300 text-slate-900" />
              <StatPill label="Gate 2" value={counts.gate2 || 0} accent="bg-sky-300 text-sky-950" />
              <StatPill label="Gate 3" value={counts.gate3 || 0} accent="bg-violet-300 text-violet-950" />
              <StatPill label="Launched" value={counts.launched || 0} accent="bg-emerald-300 text-emerald-950" />
            </div>
          </div>

          <div className="grid gap-3 border-t border-white/15 pt-3 sm:grid-cols-1">
            <FilterGroup label="Stage">
              {STAGE_TABS.map((tab) => {
                const count = tab.key ? counts[tab.key] ?? 0 : counts.all;
                const isActive = stageFilter === tab.key;
                return (
                  <button
                    key={tab.key || "all"}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setStageFilter(tab.key)}
                    className={["rounded px-2 py-1 text-[11px] font-semibold transition", isActive ? TAB_ACTIVE : TAB_IDLE].join(" ")}
                  >
                    {tab.label} ({count})
                  </button>
                );
              })}
            </FilterGroup>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-white/5">
        <input
          className={`${FIELD} w-64 max-w-full`}
          placeholder="Search request #, customer, product…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
          From
          <input type="date" className={FIELD} value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
          To
          <input type="date" className={FIELD} value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
        </label>
        {hasActiveFilters ? (
          <button
            type="button"
            onClick={clearAllFilters}
            className="ml-auto text-sm font-semibold text-[#0B3EAF] underline underline-offset-2 dark:text-[#A7D344]"
          >
            Clear filters
          </button>
        ) : null}
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-3 px-6 py-16">
          <span className="h-2 w-2 animate-pulse rounded-full bg-[#0B3EAF] dark:bg-[#A7D344]" />
          <span className="h-2 w-2 animate-pulse rounded-full bg-[#A7D344] [animation-delay:150ms]" />
          <span className="h-2 w-2 animate-pulse rounded-full bg-[#0B3EAF] [animation-delay:300ms] dark:bg-[#A7D344]" />
          <p className="ml-2 text-sm font-medium text-slate-600 dark:text-slate-300">Loading requests…</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="mx-5 my-12 rounded-xl border border-dashed border-slate-200 bg-slate-50 px-6 py-12 text-center dark:border-white/10 dark:bg-white/[0.03]">
          <p className="text-base font-semibold text-slate-800 dark:text-white">
            {hasActiveFilters ? "Nothing in this filter" : "No requests yet"}
          </p>
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
            {hasActiveFilters ? "Try another stage, date range, or search term." : "Start one with “+ New Request” above."}
          </p>
        </div>
      ) : (
        <>
          {/* ── Mobile card list (< md) ─────────────────────────────────── */}
          <div className="md:hidden divide-y divide-slate-200/80 dark:divide-white/10">
            {filtered.map((r, rowIdx) => (
              <div key={r.id} className={`${bodyColBg("product", rowIdx)} px-3 py-3`}>
                <div className="flex items-start justify-between gap-2">
                  <Link to={`/npd/requests/${r.id}`} className="font-semibold text-[#0B3EAF] hover:underline dark:text-[#A7D344]">
                    {r.request_number}
                  </Link>
                  <StageBadge request={r} />
                </div>
                <div className="mt-1 text-[11px] font-semibold leading-snug text-slate-900 dark:text-white">{r.product_name}</div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400">{r.customer_name}</div>
                <div className="mt-1.5">
                  <StatusBadge request={r} />
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1">
                  <PriorityBadge tier={r.priority_tier} score={r.weighted_score} />
                  {plantList(r.plant).map((p) => (
                    <span key={p} className={`${BADGE} bg-amber-100 text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-800`}>
                      {p}
                    </span>
                  ))}
                  {r.channel ? <span className={`${BADGE} bg-sky-100 text-sky-900 ring-1 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-200 dark:ring-sky-800`}>{r.channel}</span> : null}
                </div>
                <div className="mt-2 border-t border-slate-100 pt-2 dark:border-white/5">
                  <EconomicsCell request={r} />
                </div>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <RequesterCell name={r.created_by_name} />
                  <span className="shrink-0 text-[10px] text-slate-500 dark:text-slate-400">{formatDate(r.created_at)}</span>
                </div>
                <div className="mt-2">
                  <RowActions request={r} deletingId={deletingId} onDelete={onDelete} />
                </div>
              </div>
            ))}
          </div>

          {/* ── Desktop / tablet table (md and above) ───────────────────── */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full min-w-[820px] border-collapse border border-slate-200 text-xs dark:border-slate-600/50">
              <thead className="sticky top-0 z-10 border-b-2 border-slate-300 backdrop-blur-sm dark:border-slate-600">
                <tr>
                  <th className={thClass("id", "w-[9%]")}>Request #</th>
                  <th className={thClass("product", "w-[18%]")}>Product / Customer</th>
                  <th className={thClass("plant", "hidden xl:table-cell w-[9%]")}>Plant</th>
                  <th className={thClass("channel", "hidden xl:table-cell w-[7%]")}>Channel</th>
                  <th className={thClass("economics", "w-[14%]")}>Volume / Revenue / GP$</th>
                  <th className={thClass("status", "w-[11%]")}>Status</th>
                  <th className={thClass("requester", "hidden lg:table-cell w-[10%]")}>Created by</th>
                  <th className={thClass("start", "hidden lg:table-cell w-[8%]")}>Created</th>
                  <th className={thClass("actions", "text-center w-[12%]", true)}>Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80 dark:divide-white/10">
                {filtered.map((r, rowIdx) => (
                  <tr key={r.id} className="group border-b border-slate-200/80 transition-colors dark:border-slate-700/50">
                    <td className={tdClass("id", rowIdx)}>
                      <Link to={`/npd/requests/${r.id}`} className="text-[11px] font-semibold leading-snug text-[#0B3EAF] hover:underline dark:text-[#A7D344]">
                        {r.request_number}
                      </Link>
                    </td>
                    <td className={tdClass("product", rowIdx, "align-top")}>
                      <div className="min-w-0 overflow-hidden">
                        <div className="line-clamp-2 text-[11px] font-semibold leading-snug text-slate-900 dark:text-white" title={r.product_name}>
                          {r.product_name}
                        </div>
                        <div className="truncate text-[10px] text-slate-500 dark:text-slate-400">{r.customer_name}</div>
                        <div className="mt-1">
                          <PriorityBadge tier={r.priority_tier} score={r.weighted_score} />
                        </div>
                      </div>
                    </td>
                    <td className={`${tdClass("plant", rowIdx)} hidden xl:table-cell`}>
                      <div className="flex flex-wrap gap-1">
                        {plantList(r.plant).length > 0 ? (
                          plantList(r.plant).map((p) => (
                            <span
                              key={p}
                              className="inline-block max-w-full truncate rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-semibold text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-800"
                              title={p}
                            >
                              {p}
                            </span>
                          ))
                        ) : (
                          <span className="text-[10px] text-slate-400 dark:text-slate-500">—</span>
                        )}
                      </div>
                    </td>
                    <td className={`${tdClass("channel", rowIdx)} hidden xl:table-cell`}>
                      <span className="text-[10px] font-medium text-slate-800 dark:text-slate-200">{r.channel || "—"}</span>
                    </td>
                    <td className={tdClass("economics", rowIdx)}>
                      <EconomicsCell request={r} />
                    </td>
                    <td className={tdClass("status", rowIdx)}>
                      <div className="flex flex-col items-start gap-1">
                        <StageBadge request={r} />
                        <StatusBadge request={r} />
                      </div>
                    </td>
                    <td className={`${tdClass("requester", rowIdx, "overflow-hidden")} hidden lg:table-cell`}>
                      <RequesterCell name={r.created_by_name} />
                    </td>
                    <td className={`${tdClass("start", rowIdx)} hidden lg:table-cell`}>
                      <span className="text-[10px] font-medium text-slate-800 dark:text-slate-200">{formatDate(r.created_at)}</span>
                    </td>
                    <td className={tdClass("actions", rowIdx, "", true)}>
                      <div className="flex justify-end">
                        <RowActions request={r} deletingId={deletingId} onDelete={onDelete} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
