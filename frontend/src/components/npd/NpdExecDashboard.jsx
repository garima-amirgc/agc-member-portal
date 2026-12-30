import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import api from "../../services/api";
import { friendlyErrorMessage } from "../../services/friendlyError";
import { npdProjectStage } from "./NpdStageTracker";

// ─── Executive Dashboard (2026-12-30) ───────────────────────────────────────
// Leadership view of the whole NPD pipeline, shown as its own tab on the main
// New Product Development page. Data comes from GET /npd/exec-dashboard/summary
// (one compact row per live request); every number below is computed here so
// the filters along the top update everything instantly.
//
// Charts are plain SVG (the app has no chart library) following one set of
// rules: thin bars with a rounded data end, one baseline, hairline solid
// gridlines, labels in text colours (never the series colour), a hover
// tooltip on every mark, and a "Table" toggle on every chart so no value is
// only readable by colour or hover. Colours were checked for colour-blind
// separation in both light and dark mode:
//   - two-series lines: blue / orange;
//   - ordered things (stages, priority tiers): a four-step single-blue scale,
//     light = earliest/lowest, dark = furthest/highest;
//   - decision states (approved / on hold / rejected): status colours, always
//     with the label beside them.

const VIZ_STYLE = `
.npd-exec {
  --viz-surface: #ffffff;
  --viz-grid: #e5e7eb;
  --viz-text-1: #0f172a;
  --viz-text-2: #64748b;
  --viz-s1: #257de0;
  --viz-s2: #f47230;
  --viz-o1: #84b9f3;
  --viz-o2: #519ced;
  --viz-o3: #2370cd;
  --viz-o4: #0f4a96;
  --viz-good: #0aac23;
  --viz-warn: #fbb315;
  --viz-crit: #dc3c3d;
  --viz-neutral: #94a3b8;
  --viz-neutral-2: #cbd5e1;
  --viz-ref: #64748b;
}
.dark .npd-exec {
  --viz-surface: #141414;
  --viz-grid: #2a2a2a;
  --viz-text-1: #e5e7eb;
  --viz-text-2: #9ca3af;
  --viz-s1: #338ced;
  --viz-s2: #e76624;
  --viz-o1: #1757ac;
  --viz-o2: #2370cd;
  --viz-o3: #519ced;
  --viz-o4: #9dc8f7;
  --viz-neutral: #6b7280;
  --viz-neutral-2: #475569;
  --viz-ref: #9ca3af;
}
`;

const STAGE_META = [
  { key: "gate1", label: "Gate 1 — Scorecard & approval", short: "Gate 1", color: "var(--viz-o1)" },
  { key: "gate2", label: "Gate 2 — Action tracker", short: "Gate 2", color: "var(--viz-o2)" },
  { key: "gate3", label: "Gate 3 — Launch execution", short: "Gate 3", color: "var(--viz-o3)" },
  { key: "launched", label: "Launched", short: "Launched", color: "var(--viz-o4)" },
];

const TIER_META = [
  { key: "Priority 1", color: "var(--viz-o4)" },
  { key: "Priority 2", color: "var(--viz-o3)" },
  { key: "Review", color: "var(--viz-o2)" },
  { key: "Hold", color: "var(--viz-o1)" },
];

const PERIODS = [
  { key: "all", label: "All time" },
  { key: "ytd", label: "This year" },
  { key: "12m", label: "Last 12 months" },
  { key: "90d", label: "Last 90 days" },
];

const DAY = 86400000;
const STALE_DAYS = 7;

// ─── formatting ────────────────────────────────────────────────────────────
function fmtMoney(n) {
  if (n == null || !Number.isFinite(n)) return "—";
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `$${Math.round(n / 1e3)}K`;
  return `$${Math.round(n).toLocaleString()}`;
}
function fmtMoneyFull(n) {
  if (n == null || !Number.isFinite(n)) return "—";
  return `$${Math.round(n).toLocaleString()}`;
}
function fmtPct(n) {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n.toFixed(1)}%`;
}
function fmtDate(s) {
  if (!s) return "—";
  const d = new Date(s.length === 10 ? `${s}T00:00:00` : s);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
function daysSince(isoStr, now) {
  if (!isoStr) return null;
  const t = new Date(isoStr).getTime();
  return Number.isNaN(t) ? null : Math.max(0, Math.floor((now - t) / DAY));
}
function daysBetween(a, b) {
  if (!a || !b) return null;
  const x = new Date(a).getTime();
  const y = new Date(b).getTime();
  if (Number.isNaN(x) || Number.isNaN(y) || y < x) return null;
  return (y - x) / DAY;
}
function splitPlants(plant) {
  return String(plant || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
// Clean axis ticks: 0 → a "nice" max in ~4 steps.
function niceTicks(max, steps = 4) {
  if (!(max > 0)) return [0, 1];
  const raw = max / steps;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const ticks = [];
  for (let v = 0; v <= max + step * 0.0001; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}
function median(values) {
  const v = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// Where a request stands, for these charts.
function classify(r) {
  const stage = npdProjectStage(r).key;
  const stopped =
    stage !== "launched" &&
    (r.review_status === "rejected" ||
      r.pm_review_status === "rejected" ||
      r.gate2_status === "rejected" ||
      r.review_status === "hold" ||
      r.pm_review_status === "hold" ||
      r.gate2_status === "hold");
  return { stage, stopped, active: stage !== "launched" && !stopped };
}

// ─── layout helpers ────────────────────────────────────────────────────────
function useWidth() {
  const ref = useRef(null);
  // Starts at 0 and renders nothing until measured, so a chart never draws
  // wider than its card (which used to stretch the layout on a phone).
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!ref.current) return undefined;
    const el = ref.current;
    const update = () => setWidth(Math.max(240, Math.floor(el.getBoundingClientRect().width)));
    update();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

// Bar path: square at the baseline, 4px rounded data end.
function hBarPath(x, y, w, h, r = 4) {
  if (w <= 0) return "";
  const rr = Math.min(r, w, h / 2);
  return `M${x},${y} h${w - rr} a${rr},${rr} 0 0 1 ${rr},${rr} v${h - 2 * rr} a${rr},${rr} 0 0 1 -${rr},${rr} h-${w - rr} z`;
}

function Tooltip({ tip }) {
  if (!tip) return null;
  return (
    <div
      className="pointer-events-none absolute z-20 max-w-[260px] rounded-md bg-slate-900 px-3 py-2 text-xs text-white shadow-lg dark:bg-slate-700"
      style={{ left: tip.x, top: tip.y, transform: "translate(-50%, calc(-100% - 10px))" }}
    >
      {tip.content}
    </div>
  );
}

function useTip(containerRef) {
  const [tip, setTip] = useState(null);
  const show = (e, content) => {
    const box = containerRef.current?.getBoundingClientRect();
    if (!box) return;
    setTip({ x: e.clientX - box.left, y: e.clientY - box.top, content });
  };
  return [tip, show, () => setTip(null)];
}

// ─── building blocks ───────────────────────────────────────────────────────
function ChartCard({ title, subtitle, table, children, className = "" }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <section className={`card no-title-underline flex min-w-0 flex-col p-4 sm:p-5 ${className}`}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{title}</h3>
          {subtitle ? <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p> : null}
        </div>
        {table ? (
          <button
            type="button"
            onClick={() => setAsTable((v) => !v)}
            className="shrink-0 rounded border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-white/5"
          >
            {asTable ? "Chart" : "Table"}
          </button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1">{asTable && table ? <DataTable {...table} /> : children}</div>
    </section>
  );
}

function DataTable({ columns, rows }) {
  if (!rows || rows.length === 0) return <EmptyNote>No data for these filters.</EmptyNote>;
  return (
    <div className="max-h-80 overflow-auto">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-400">
            {columns.map((c) => (
              <th key={c.key} className={`py-1.5 pr-3 font-semibold ${c.align === "right" ? "text-right" : ""}`}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-slate-100 text-slate-800 dark:border-white/5 dark:text-slate-200">
              {columns.map((c) => (
                <td key={c.key} className={`py-1.5 pr-3 ${c.align === "right" ? "text-right tabular-nums" : ""}`}>
                  {row[c.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EmptyNote({ children }) {
  return <p className="py-8 text-center text-xs italic text-slate-400">{children}</p>;
}

function KpiTile({ label, value, note, tone }) {
  const toneClass =
    tone === "alert"
      ? "text-[#E02B20] dark:text-red-300"
      : "text-slate-900 dark:text-white";
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-white/10 dark:bg-[#141414] sm:p-4">
      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">{label}</div>
      <div className={`mt-1 text-2xl font-semibold leading-tight ${toneClass}`}>{value}</div>
      {note ? <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{note}</div> : null}
    </div>
  );
}

// Horizontal bars: one baseline, value at the tip, tooltip on hover.
// items: [{ key, label, value, color, valueLabel, tip, onClick }]
function HBarChart({ items, labelWidth = 120, barHeight = 18, gap = 12 }) {
  const [ref, width] = useWidth();
  const [tip, showTip, hideTip] = useTip(ref);
  if (!items.length) return <EmptyNote>No data for these filters.</EmptyNote>;
  const valueSpace = 64;
  const plotW = Math.max(40, width - labelWidth - valueSpace);
  const max = Math.max(...items.map((i) => i.value), 0) || 1;
  const rowH = barHeight + gap;
  const height = items.length * rowH;
  return (
    <div ref={ref} className="relative w-full min-w-0">
      {width > 0 ? (
      <svg width={width} height={height} role="img" aria-label="Bar chart">
        <line x1={labelWidth} x2={labelWidth} y1={0} y2={height - gap} stroke="var(--viz-grid)" strokeWidth="1" />
        {items.map((it, i) => {
          const y = i * rowH;
          const w = (it.value / max) * plotW;
          return (
            <g
              key={it.key}
              onMouseMove={(e) => showTip(e, it.tip || `${it.label}: ${it.valueLabel ?? it.value}`)}
              onMouseLeave={hideTip}
              onClick={it.onClick}
              style={{ cursor: it.onClick ? "pointer" : "default" }}
            >
              <rect x={0} y={y - gap / 2} width={width} height={rowH} fill="transparent" />
              <text x={labelWidth - 8} y={y + barHeight / 2} dy="0.35em" textAnchor="end" fontSize="12" fill="var(--viz-text-1)">
                {it.label.length > 18 ? `${it.label.slice(0, 17)}…` : it.label}
              </text>
              <path d={hBarPath(labelWidth, y, Math.max(w, it.value > 0 ? 2 : 0), barHeight)} fill={it.color} />
              <text x={labelWidth + w + 6} y={y + barHeight / 2} dy="0.35em" fontSize="12" fontWeight="600" fill="var(--viz-text-1)">
                {it.valueLabel ?? it.value}
              </text>
            </g>
          );
        })}
      </svg>
      ) : null}
      <Tooltip tip={tip} />
    </div>
  );
}

// Two-series monthly line chart on one axis, end-labelled, crosshair tooltip.
function MonthlyTrend({ months, series }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const height = 220;
  const pad = { l: 36, r: 92, t: 12, b: 28 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const ticks = niceTicks(max, 4);
  const top = ticks[ticks.length - 1];
  const x = (i) => pad.l + (months.length <= 1 ? plotW / 2 : (i / (months.length - 1)) * plotW);
  const y = (v) => pad.t + plotH - (v / top) * plotH;

  const onMove = (e) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const px = e.clientX - box.left;
    const i = Math.round(((px - pad.l) / plotW) * (months.length - 1));
    setHover(Math.max(0, Math.min(months.length - 1, i)));
  };

  // End labels — nudge apart only if they'd overlap.
  const ends = series.map((s) => ({ s, y: y(s.values[s.values.length - 1] || 0) }));
  if (ends.length === 2 && Math.abs(ends[0].y - ends[1].y) < 14) {
    const mid = (ends[0].y + ends[1].y) / 2;
    const up = ends[0].y <= ends[1].y ? 0 : 1;
    ends[up].y = mid - 7;
    ends[1 - up].y = mid + 7;
  }

  return (
    <div ref={ref} className="relative w-full min-w-0">
      {width > 0 ? (
      <svg width={width} height={height} onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img" aria-label="Monthly trend">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={pad.l + plotW} y1={y(t)} y2={y(t)} stroke="var(--viz-grid)" strokeWidth="1" />
            <text x={pad.l - 6} y={y(t)} dy="0.35em" textAnchor="end" fontSize="11" fill="var(--viz-text-2)">
              {t}
            </text>
          </g>
        ))}
        {months.map((m, i) =>
          (months.length - 1 - i) % (months.length > 8 ? 2 : 1) === 0 ? (
            <text key={m.key} x={x(i)} y={height - 8} textAnchor="middle" fontSize="11" fill="var(--viz-text-2)">
              {m.short}
            </text>
          ) : null
        )}
        {hover != null ? <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + plotH} stroke="var(--viz-ref)" strokeWidth="1" /> : null}
        {series.map((s) => (
          <g key={s.key}>
            <polyline
              points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")}
              fill="none"
              stroke={s.color}
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            <circle cx={x(s.values.length - 1)} cy={y(s.values[s.values.length - 1] || 0)} r="4" fill={s.color} stroke="var(--viz-surface)" strokeWidth="2" />
            {hover != null ? <circle cx={x(hover)} cy={y(s.values[hover] || 0)} r="4" fill={s.color} stroke="var(--viz-surface)" strokeWidth="2" /> : null}
          </g>
        ))}
        {ends.map(({ s, y: ly }) => (
          <g key={`end-${s.key}`}>
            <line x1={pad.l + plotW + 6} x2={pad.l + plotW + 14} y1={ly} y2={ly} stroke={s.color} strokeWidth="2" />
            <text x={pad.l + plotW + 18} y={ly} dy="0.35em" fontSize="11" fill="var(--viz-text-1)">
              {s.label} {s.values[s.values.length - 1] || 0}
            </text>
          </g>
        ))}
      </svg>
      ) : null}
      {hover != null && width > 0 ? (
        <Tooltip
          tip={{
            x: x(hover),
            y: pad.t + 4,
            content: (
              <div>
                <div className="mb-1 font-semibold">{months[hover].long}</div>
                {series.map((s) => (
                  <div key={s.key} className="flex items-center gap-2">
                    <span className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />
                    {s.label}: {s.values[hover] || 0}
                  </div>
                ))}
              </div>
            ),
          }}
        />
      ) : null}
      <div className="mt-1 flex flex-wrap gap-4 text-xs text-slate-600 dark:text-slate-300">
        {series.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 rounded" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}

// Value vs. score: x = weighted score, y = annual revenue, size = GP %,
// colour = priority tier. Split at the median of each axis into four
// quadrants so the question "where should we put resources?" reads at a glance.
function ValueScoreScatter({ points, onOpen }) {
  const [ref, width] = useWidth();
  const [tip, showTip, hideTip] = useTip(ref);
  if (points.length === 0) return <EmptyNote>No scored projects with revenue for these filters.</EmptyNote>;
  const height = 300;
  const pad = { l: 52, r: 16, t: 18, b: 34 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const maxRev = Math.max(...points.map((p) => p.revenue), 1);
  const yTicks = niceTicks(maxRev, 4);
  const yTop = yTicks[yTicks.length - 1];
  const x = (s) => pad.l + (Math.max(0, Math.min(100, s)) / 100) * plotW;
  const y = (v) => pad.t + plotH - (v / yTop) * plotH;
  const gpVals = points.map((p) => p.gp).filter((n) => Number.isFinite(n));
  const gpMax = Math.max(1, ...gpVals);
  const r = (gp) => (Number.isFinite(gp) && gp > 0 ? 4 + Math.sqrt(gp / gpMax) * 8 : 4);
  const medScore = median(points.map((p) => p.score));
  const medRev = median(points.map((p) => p.revenue));

  const quad = [
    { label: "Top priorities", x: pad.l + plotW - 6, y: pad.t + 12, anchor: "end" },
    { label: "Big bets — check the risk", x: pad.l + 6, y: pad.t + 12, anchor: "start" },
    { label: "Quick wins", x: pad.l + plotW - 6, y: pad.t + plotH - 6, anchor: "end" },
    { label: "Reconsider", x: pad.l + 6, y: pad.t + plotH - 6, anchor: "start" },
  ];
  // Draw the biggest bubbles first so small ones stay on top and hoverable.
  const ordered = [...points].sort((a, b) => r(b.gp) - r(a.gp));

  return (
    <div ref={ref} className="relative w-full min-w-0">
      {width > 0 ? (
      <svg width={width} height={height} role="img" aria-label="Value versus score">
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={pad.l + plotW} y1={y(t)} y2={y(t)} stroke="var(--viz-grid)" strokeWidth="1" />
            <text x={pad.l - 6} y={y(t)} dy="0.35em" textAnchor="end" fontSize="11" fill="var(--viz-text-2)">
              {fmtMoney(t)}
            </text>
          </g>
        ))}
        {[0, 25, 50, 75, 100].map((t) => (
          <text key={t} x={x(t)} y={height - 14} textAnchor="middle" fontSize="11" fill="var(--viz-text-2)">
            {t}
          </text>
        ))}
        <text x={pad.l + plotW / 2} y={height - 1} textAnchor="middle" fontSize="11" fill="var(--viz-text-2)">
          Weighted score (Gate 1 scorecard)
        </text>
        {quad.map((q) => (
          <text key={q.label} x={q.x} y={q.y} textAnchor={q.anchor} fontSize="11" fontWeight="600" fill="var(--viz-text-2)">
            {q.label}
          </text>
        ))}
        {medScore != null ? (
          <g>
            <line x1={x(medScore)} x2={x(medScore)} y1={pad.t} y2={pad.t + plotH} stroke="var(--viz-ref)" strokeWidth="1.5" strokeDasharray="6 4" />
          </g>
        ) : null}
        {medRev != null ? (
          <line x1={pad.l} x2={pad.l + plotW} y1={y(medRev)} y2={y(medRev)} stroke="var(--viz-ref)" strokeWidth="1.5" strokeDasharray="6 4" />
        ) : null}
        {ordered.map((p) => (
          <g
            key={p.id}
            onMouseMove={(e) =>
              showTip(
                e,
                <div>
                  <div className="font-semibold">{p.name}</div>
                  <div className="opacity-80">{p.number} · {p.tier || "Not scored"}</div>
                  <div className="mt-1">Score {p.score.toFixed(1)} · Revenue {fmtMoney(p.revenue)} · GP {fmtPct(p.gp)}</div>
                  <div className="mt-1 opacity-70">Click to open</div>
                </div>
              )
            }
            onMouseLeave={hideTip}
            onClick={() => onOpen(p.id)}
            style={{ cursor: "pointer" }}
          >
            <circle cx={x(p.score)} cy={y(p.revenue)} r={r(p.gp) + 6} fill="transparent" />
            <circle cx={x(p.score)} cy={y(p.revenue)} r={r(p.gp)} fill={p.color} fillOpacity="0.85" stroke="var(--viz-surface)" strokeWidth="2" />
          </g>
        ))}
      </svg>
      ) : null}
      <Tooltip tip={tip} />
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
        {TIER_META.map((t) => (
          <span key={t.key} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: t.color }} />
            {t.key}
          </span>
        ))}
        <span className="text-slate-400">Bubble size = GP % · dashed lines = middle of the pipeline</span>
      </div>
    </div>
  );
}

function RiskList({ title, count, items, empty }) {
  return (
    <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">{title}</span>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
            count > 0 ? "bg-[#E02B20] text-white" : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
          }`}
        >
          {count}
        </span>
      </div>
      {items.length === 0 ? (
        <p className="text-xs italic text-slate-400">{empty}</p>
      ) : (
        <ul className="space-y-1">
          {items.slice(0, 6).map((it) => (
            <li key={it.key}>
              <Link to={`/npd/requests/${it.id}`} className="flex items-baseline justify-between gap-2 text-xs hover:underline">
                <span className="min-w-0 truncate text-slate-800 dark:text-slate-100" title={it.name}>
                  <span className="font-mono text-[11px] text-slate-500">{it.number}</span> {it.name}
                </span>
                <span className="shrink-0 text-slate-500 dark:text-slate-400">{it.detail}</span>
              </Link>
            </li>
          ))}
          {items.length > 6 ? <li className="text-[11px] text-slate-400">+ {items.length - 6} more</li> : null}
        </ul>
      )}
    </div>
  );
}

function FilterSelect({ label, value, onChange, options }) {
  return (
    <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
      <span className="font-semibold">{label}</span>
      <select
        className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

// ─── the dashboard ─────────────────────────────────────────────────────────
export default function NpdExecDashboard() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState("all");
  const [plant, setPlant] = useState("");
  const [channel, setChannel] = useState("");
  const [customer, setCustomer] = useState("");

  const load = async () => {
    setError("");
    try {
      const { data: d } = await api.get("/npd/exec-dashboard/summary");
      setData(d);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not load the Executive Dashboard."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const onRefresh = () => void load();
    window.addEventListener("agc-npd-changed", onRefresh);
    return () => window.removeEventListener("agc-npd-changed", onRefresh);
  }, []);

  const all = useMemo(() => (data?.requests || []).map((r) => ({ ...r, ...classify(r) })), [data]);

  const options = useMemo(() => {
    const plants = new Set();
    const channels = new Set();
    const customers = new Set();
    for (const r of all) {
      splitPlants(r.plant).forEach((p) => plants.add(p));
      if (r.channel) channels.add(r.channel);
      if (r.customer_name) customers.add(r.customer_name);
    }
    const toOpts = (set, allLabel) => [{ value: "", label: allLabel }, ...[...set].sort().map((v) => ({ value: v, label: v }))];
    return {
      plants: toOpts(plants, "All plants"),
      channels: toOpts(channels, "All channels"),
      customers: toOpts(customers, "All customers"),
    };
  }, [all]);

  // Plant / channel / customer apply everywhere; the period applies to when
  // a request was submitted (the monthly trend always shows 12 months).
  const scoped = useMemo(
    () =>
      all.filter(
        (r) =>
          (!plant || splitPlants(r.plant).includes(plant)) &&
          (!channel || r.channel === channel) &&
          (!customer || r.customer_name === customer)
      ),
    [all, plant, channel, customer]
  );

  const nowMs = useMemo(() => Date.now(), [data]);
  const inPeriod = (isoStr) => {
    if (period === "all") return true;
    if (!isoStr) return false;
    const t = new Date(isoStr).getTime();
    if (period === "ytd") return t >= new Date(new Date().getFullYear(), 0, 1).getTime();
    if (period === "12m") return t >= nowMs - 365 * DAY;
    if (period === "90d") return t >= nowMs - 90 * DAY;
    return true;
  };
  const rows = useMemo(() => scoped.filter((r) => inPeriod(r.created_at)), [scoped, period, nowMs]);

  const stats = useMemo(() => {
    const active = rows.filter((r) => r.active);
    const sum = (list, key) => list.reduce((s, r) => s + (Number.isFinite(r[key]) ? r[key] : 0), 0);
    const revenue = sum(active, "annual_revenue");
    const gp = sum(active, "annual_gp_dollars");
    const capex = sum(active, "capex_required");
    const launched = rows.filter((r) => r.stage === "launched");

    // Waiting on a decision (any gate) and how long.
    const waiting = [];
    for (const r of rows) {
      const add = (since, what) => {
        const d = daysSince(since, nowMs);
        waiting.push({ key: `${r.id}-${what}`, id: r.id, number: r.request_number, name: r.product_name, what, days: d ?? 0 });
      };
      if (r.pm_review_status === "pending_review") add(r.pm_submitted_for_review_at, "Project Manager review");
      else if (r.review_status === "pending_review") add(r.submitted_for_review_at, "Gate 1 SLT decision");
      if (r.gate2_status === "pending_review") add(r.gate2_submitted_for_review_at, "Gate 2 sign-off");
      if (r.cost_approval_pending_since) add(r.cost_approval_pending_since, "Cost analysis approval");
    }
    waiting.sort((a, b) => b.days - a.days);
    const staleWaiting = waiting.filter((w) => w.days > STALE_DAYS);

    // Funnel — active projects by stage, plus launched.
    const funnel = STAGE_META.map((s) => {
      const list = (s.key === "launched" ? launched : active).filter((r) => r.stage === s.key);
      return { ...s, count: list.length, revenue: sum(list, "annual_revenue") };
    });

    // Priority mix and Gate 1 decisions.
    const tiers = TIER_META.map((t) => ({ ...t, count: rows.filter((r) => r.priority_tier === t.key).length }));
    const unscored = rows.filter((r) => !r.priority_tier).length;
    const decisions = [
      { key: "approved", label: "Approved", color: "var(--viz-good)", count: rows.filter((r) => r.review_status === "approved").length },
      {
        key: "pending",
        label: "Awaiting decision",
        color: "var(--viz-neutral)",
        count: rows.filter((r) => r.review_status === "pending_review" || r.pm_review_status === "pending_review").length,
      },
      { key: "hold", label: "On hold", color: "var(--viz-warn)", count: rows.filter((r) => r.review_status === "hold" || r.pm_review_status === "hold").length },
      {
        key: "rejected",
        label: "Rejected",
        color: "var(--viz-crit)",
        count: rows.filter((r) => r.review_status === "rejected" || r.pm_review_status === "rejected").length,
      },
      {
        key: "draft",
        label: "Not yet submitted",
        color: "var(--viz-neutral-2)",
        count: rows.filter((r) => !r.review_status && !r.pm_review_status).length,
      },
    ];

    // By plant (revenue split evenly across a request's plants so totals add
    // up) and by channel — active pipeline only.
    const byPlant = new Map();
    for (const r of active) {
      const ps = splitPlants(r.plant);
      const list = ps.length ? ps : ["No plant set"];
      for (const p of list) {
        const cur = byPlant.get(p) || { revenue: 0, count: 0 };
        cur.revenue += (Number.isFinite(r.annual_revenue) ? r.annual_revenue : 0) / list.length;
        cur.count += 1;
        byPlant.set(p, cur);
      }
    }
    const byChannel = new Map();
    for (const r of active) {
      const c = r.channel || "No channel set";
      const cur = byChannel.get(c) || { revenue: 0, count: 0 };
      cur.revenue += Number.isFinite(r.annual_revenue) ? r.annual_revenue : 0;
      cur.count += 1;
      byChannel.set(c, cur);
    }
    const toSorted = (m) => [...m.entries()].map(([k, v]) => ({ key: k, ...v })).sort((a, b) => b.revenue - a.revenue || b.count - a.count);

    // Cycle time per gate — finished gates only.
    const avg = (vals) => (vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null);
    const g1 = rows.filter((r) => r.review_status === "approved").map((r) => daysBetween(r.created_at, r.decision_at)).filter((v) => v != null);
    const g2 = rows.filter((r) => r.gate2_status === "approved").map((r) => daysBetween(r.decision_at, r.gate2_decision_at)).filter((v) => v != null);
    const g3 = rows.filter((r) => r.gate3_status === "completed").map((r) => daysBetween(r.gate2_decision_at, r.gate3_completed_at)).filter((v) => v != null);
    const cycle = [
      { key: "g1", label: "Gate 1", avg: avg(g1), n: g1.length, color: "var(--viz-o1)" },
      { key: "g2", label: "Gate 2", avg: avg(g2), n: g2.length, color: "var(--viz-o2)" },
      { key: "g3", label: "Gate 3", avg: avg(g3), n: g3.length, color: "var(--viz-o3)" },
    ];
    const e2e = rows.filter((r) => r.gate3_status === "completed").map((r) => daysBetween(r.created_at, r.gate3_completed_at)).filter((v) => v != null);

    // Risks.
    const overdueTasks = active
      .filter((r) => r.gate2_tasks_overdue + r.gate3_tasks_overdue > 0)
      .map((r) => ({
        key: `od-${r.id}`,
        id: r.id,
        number: r.request_number,
        name: r.product_name,
        n: r.gate2_tasks_overdue + r.gate3_tasks_overdue,
        detail: `${r.gate2_tasks_overdue + r.gate3_tasks_overdue} overdue`,
      }))
      .sort((a, b) => b.n - a.n);
    const horizon = nowMs + 90 * DAY;
    const launchRisk = active
      .filter((r) => {
        if (!r.requested_launch_date || (r.stage !== "gate1" && r.stage !== "gate2")) return false;
        const t = new Date(`${r.requested_launch_date}T00:00:00`).getTime();
        return Number.isFinite(t) && t <= horizon;
      })
      .map((r) => ({
        key: `lr-${r.id}`,
        id: r.id,
        number: r.request_number,
        name: r.product_name,
        t: new Date(`${r.requested_launch_date}T00:00:00`).getTime(),
        detail: `${npdProjectStage(r).label} · launch ${fmtDate(r.requested_launch_date)}`,
      }))
      .sort((a, b) => a.t - b.t);

    // Top 10 by revenue (active + launched).
    const top = [...rows]
      .filter((r) => !r.stopped && Number.isFinite(r.annual_revenue))
      .sort((a, b) => b.annual_revenue - a.annual_revenue)
      .slice(0, 10);

    // Scatter points (active, scored, with revenue).
    const tierColor = Object.fromEntries(TIER_META.map((t) => [t.key, t.color]));
    const points = active
      .filter((r) => Number.isFinite(r.weighted_score) && Number.isFinite(r.annual_revenue))
      .map((r) => ({
        id: r.id,
        number: r.request_number,
        name: r.product_name,
        tier: r.priority_tier,
        score: r.weighted_score,
        revenue: r.annual_revenue,
        gp: r.gp_percent,
        color: tierColor[r.priority_tier] || "var(--viz-neutral)",
      }));
    const activeUnplotted = active.length - points.length;

    return {
      active,
      revenue,
      gp,
      gpPct: revenue > 0 ? (gp / revenue) * 100 : null,
      capex,
      launched,
      waiting,
      staleWaiting,
      funnel,
      tiers,
      unscored,
      decisions,
      byPlant: toSorted(byPlant),
      byChannel: toSorted(byChannel),
      cycle,
      e2e: avg(e2e),
      e2eN: e2e.length,
      overdueTasks,
      launchRisk,
      top,
      points,
      activeUnplotted,
      stoppedCount: rows.filter((r) => r.stopped).length,
    };
  }, [rows, nowMs]);

  // Monthly trend — always the last 12 months, honouring plant/channel/customer.
  const trend = useMemo(() => {
    const months = [];
    const base = new Date();
    for (let i = 11; i >= 0; i--) {
      const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
      months.push({
        key: `${d.getFullYear()}-${d.getMonth()}`,
        short: d.toLocaleDateString(undefined, { month: "short" }),
        long: d.toLocaleDateString(undefined, { month: "long", year: "numeric" }),
        y: d.getFullYear(),
        m: d.getMonth(),
      });
    }
    const bucket = (isoStr) => {
      if (!isoStr) return -1;
      const d = new Date(isoStr);
      return months.findIndex((mo) => mo.y === d.getFullYear() && mo.m === d.getMonth());
    };
    const submitted = Array(12).fill(0);
    const approved = Array(12).fill(0);
    const launched = Array(12).fill(0);
    for (const r of scoped) {
      const a = bucket(r.created_at);
      if (a >= 0) submitted[a] += 1;
      if (r.review_status === "approved") {
        const b = bucket(r.decision_at);
        if (b >= 0) approved[b] += 1;
      }
      if (r.gate3_status === "completed") {
        const c = bucket(r.gate3_completed_at);
        if (c >= 0) launched[c] += 1;
      }
    }
    return { months, submitted, approved, launched };
  }, [scoped]);

  if (loading) return <p className="text-sm text-slate-500 dark:text-slate-400">Loading the Executive Dashboard…</p>;
  if (error)
    return (
      <div className="rounded-xl border-2 border-[#E02B20]/40 bg-red-50 px-4 py-3 text-sm font-medium text-[#E02B20] dark:bg-red-950/40 dark:text-red-300">
        {error}
      </div>
    );

  const filtersActive = period !== "all" || plant || channel || customer;
  const openRequest = (id) => navigate(`/npd/requests/${id}`);

  return (
    <div className="npd-exec space-y-4">
      <style>{VIZ_STYLE}</style>

      {/* Filters — one row, apply to every card below. */}
      <div className="card no-title-underline flex flex-wrap items-center gap-3 p-3">
        <div className="inline-flex overflow-hidden rounded border border-slate-300 dark:border-slate-700" role="group" aria-label="Submitted in">
          {PERIODS.map((p) => (
            <button
              key={p.key}
              type="button"
              aria-pressed={period === p.key}
              onClick={() => setPeriod(p.key)}
              className={`px-3 py-1.5 text-xs font-semibold ${
                period === p.key ? "bg-[#0B3EAF] text-white" : "bg-white text-slate-700 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <FilterSelect label="Plant" value={plant} onChange={setPlant} options={options.plants} />
        <FilterSelect label="Channel" value={channel} onChange={setChannel} options={options.channels} />
        <FilterSelect label="Customer" value={customer} onChange={setCustomer} options={options.customers} />
        {filtersActive ? (
          <button
            type="button"
            onClick={() => {
              setPeriod("all");
              setPlant("");
              setChannel("");
              setCustomer("");
            }}
            className="text-xs font-semibold text-[#0B3EAF] hover:underline dark:text-[#A7D344]"
          >
            Clear filters
          </button>
        ) : null}
        <span className="ml-auto text-[11px] text-slate-400">
          {rows.length} request{rows.length === 1 ? "" : "s"} · updated {new Date(data.generated_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
        </span>
      </div>

      {/* Headline numbers. */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <KpiTile label="Active projects" value={stats.active.length.toLocaleString()} note={`${stats.stoppedCount} on hold or rejected`} />
        <KpiTile label="Pipeline revenue (annual)" value={fmtMoney(stats.revenue)} note="Active projects, customer estimates" />
        <KpiTile label="Pipeline gross profit" value={fmtMoney(stats.gp)} note={`Blended GP ${fmtPct(stats.gpPct)}`} />
        <KpiTile label="Capex required" value={fmtMoney(stats.capex)} note="Active projects" />
        <KpiTile label="Launched" value={stats.launched.length.toLocaleString()} note={stats.e2e != null ? `Avg ${Math.round(stats.e2e)} days start to launch` : "None yet in this view"} />
        <KpiTile
          label="Waiting on a decision"
          value={stats.waiting.length.toLocaleString()}
          note={stats.staleWaiting.length ? `${stats.staleWaiting.length} waiting over ${STALE_DAYS} days` : "None over a week"}
          tone={stats.staleWaiting.length ? "alert" : undefined}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          title="Where projects are"
          subtitle={`Active projects by gate, plus launched. ${stats.stoppedCount ? `${stats.stoppedCount} on hold or rejected not shown.` : ""}`}
          table={{
            columns: [
              { key: "stage", label: "Stage" },
              { key: "count", label: "Projects", align: "right" },
              { key: "revenue", label: "Annual revenue", align: "right" },
            ],
            rows: stats.funnel.map((s) => ({ stage: s.label, count: s.count, revenue: fmtMoneyFull(s.revenue) })),
          }}
        >
          <HBarChart
            labelWidth={92}
            items={stats.funnel.map((s) => ({
              key: s.key,
              label: s.short,
              value: s.count,
              color: s.color,
              valueLabel: String(s.count),
              tip: (
                <div>
                  <div className="font-semibold">{s.label}</div>
                  <div>
                    {s.count} project{s.count === 1 ? "" : "s"} · {fmtMoney(s.revenue)} annual revenue
                  </div>
                </div>
              ),
            }))}
          />
          <p className="mt-2 text-[11px] text-slate-400">Revenue at each stage is in the tooltip and the table.</p>
        </ChartCard>

        <ChartCard
          title="Monthly flow — last 12 months"
          subtitle="New requests submitted, Gate 1 approvals, and launches each month."
          table={{
            columns: [
              { key: "month", label: "Month" },
              { key: "submitted", label: "Submitted", align: "right" },
              { key: "approved", label: "Gate 1 approved", align: "right" },
              { key: "launched", label: "Launched", align: "right" },
            ],
            rows: trend.months.map((m, i) => ({ month: m.long, submitted: trend.submitted[i], approved: trend.approved[i], launched: trend.launched[i] })),
          }}
        >
          <MonthlyTrend
            months={trend.months}
            series={[
              { key: "submitted", label: "Submitted", color: "var(--viz-s1)", values: trend.submitted },
              { key: "approved", label: "Approved", color: "var(--viz-s2)", values: trend.approved },
            ]}
          />
          <p className="mt-1 text-[11px] text-slate-400">
            Launches per month: {trend.launched.reduce((a, b) => a + b, 0)} in the last 12 months — see the table for the monthly split.
          </p>
        </ChartCard>
      </div>

      <ChartCard
        title="Value vs. score — where to put resources"
        subtitle={`Each dot is an active, scored project. Right = stronger Gate 1 score, higher = more annual revenue.${
          stats.activeUnplotted ? ` ${stats.activeUnplotted} active project${stats.activeUnplotted === 1 ? " isn't" : "s aren't"} shown (not scored yet or no revenue entered).` : ""
        }`}
        table={{
          columns: [
            { key: "number", label: "Request" },
            { key: "name", label: "Product" },
            { key: "tier", label: "Priority" },
            { key: "score", label: "Score", align: "right" },
            { key: "revenue", label: "Revenue", align: "right" },
            { key: "gp", label: "GP %", align: "right" },
          ],
          rows: [...stats.points]
            .sort((a, b) => b.score - a.score)
            .map((p) => ({ number: p.number, name: p.name, tier: p.tier || "—", score: p.score.toFixed(1), revenue: fmtMoneyFull(p.revenue), gp: fmtPct(p.gp) })),
        }}
      >
        <ValueScoreScatter points={stats.points} onOpen={openRequest} />
      </ChartCard>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          title="Priority mix"
          subtitle={`Requests by Gate 1 priority tier.${stats.unscored ? ` ${stats.unscored} not scored yet.` : ""}`}
          table={{
            columns: [
              { key: "tier", label: "Priority tier" },
              { key: "count", label: "Requests", align: "right" },
            ],
            rows: [...stats.tiers.map((t) => ({ tier: t.key, count: t.count })), { tier: "Not scored yet", count: stats.unscored }],
          }}
        >
          <HBarChart
            labelWidth={92}
            items={stats.tiers.map((t) => ({ key: t.key, label: t.key, value: t.count, color: t.color, valueLabel: String(t.count) }))}
          />
        </ChartCard>

        <ChartCard
          title="Gate 1 decisions"
          subtitle="How Gate 1 has gone for these requests."
          table={{
            columns: [
              { key: "label", label: "Outcome" },
              { key: "count", label: "Requests", align: "right" },
            ],
            rows: stats.decisions.map((d) => ({ label: d.label, count: d.count })),
          }}
        >
          <HBarChart
            labelWidth={130}
            items={stats.decisions.map((d) => ({ key: d.key, label: d.label, value: d.count, color: d.color, valueLabel: String(d.count) }))}
          />
        </ChartCard>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          title="Pipeline revenue by plant"
          subtitle="Active projects. A project at several plants is split evenly between them."
          table={{
            columns: [
              { key: "key", label: "Plant" },
              { key: "count", label: "Projects", align: "right" },
              { key: "revenue", label: "Annual revenue", align: "right" },
            ],
            rows: stats.byPlant.map((p) => ({ key: p.key, count: p.count, revenue: fmtMoneyFull(p.revenue) })),
          }}
        >
          <HBarChart
            labelWidth={110}
            items={stats.byPlant.map((p) => ({
              key: p.key,
              label: p.key,
              value: p.revenue,
              color: "var(--viz-s1)",
              valueLabel: fmtMoney(p.revenue),
              tip: `${p.key}: ${fmtMoney(p.revenue)} across ${p.count} project${p.count === 1 ? "" : "s"}`,
            }))}
          />
        </ChartCard>

        <ChartCard
          title="Pipeline revenue by channel"
          subtitle="Active projects."
          table={{
            columns: [
              { key: "key", label: "Channel" },
              { key: "count", label: "Projects", align: "right" },
              { key: "revenue", label: "Annual revenue", align: "right" },
            ],
            rows: stats.byChannel.map((p) => ({ key: p.key, count: p.count, revenue: fmtMoneyFull(p.revenue) })),
          }}
        >
          <HBarChart
            labelWidth={110}
            items={stats.byChannel.map((p) => ({
              key: p.key,
              label: p.key,
              value: p.revenue,
              color: "var(--viz-s1)",
              valueLabel: fmtMoney(p.revenue),
              tip: `${p.key}: ${fmtMoney(p.revenue)} across ${p.count} project${p.count === 1 ? "" : "s"}`,
            }))}
          />
        </ChartCard>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <ChartCard
          title="How long each gate takes"
          subtitle="Average days, for gates that are finished."
          table={{
            columns: [
              { key: "label", label: "Gate" },
              { key: "avg", label: "Average days", align: "right" },
              { key: "n", label: "Projects measured", align: "right" },
            ],
            rows: stats.cycle.map((c) => ({ label: c.label, avg: c.avg != null ? Math.round(c.avg) : "—", n: c.n })),
          }}
        >
          {stats.cycle.every((c) => c.n === 0) ? (
            <EmptyNote>No gate has been finished yet in this view.</EmptyNote>
          ) : (
            <HBarChart
              labelWidth={64}
              items={stats.cycle.map((c) => ({
                key: c.key,
                label: c.label,
                value: c.avg || 0,
                color: c.color,
                valueLabel: c.avg != null ? `${Math.round(c.avg)}d` : "—",
                tip: c.n ? `${c.label}: ${Math.round(c.avg)} days on average across ${c.n} project${c.n === 1 ? "" : "s"}` : `${c.label}: none finished yet`,
              }))}
            />
          )}
          <p className="mt-2 text-[11px] text-slate-400">Gate 1: submitted → approved. Gate 2: Gate 1 approved → signed off. Gate 3: signed off → launched.</p>
        </ChartCard>

        <section className="card no-title-underline min-w-0 p-4 sm:p-5 lg:col-span-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Risks and blockers</h3>
          <p className="mb-3 mt-0.5 text-xs text-slate-500 dark:text-slate-400">What needs leadership attention now. Click any item to open it.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <RiskList
              title={`Waiting on a decision over ${STALE_DAYS} days`}
              count={stats.staleWaiting.length}
              items={stats.staleWaiting.map((w) => ({ ...w, detail: `${w.what} · ${w.days}d` }))}
              empty="Nothing has been waiting more than a week."
            />
            <RiskList
              title="Projects with overdue tasks"
              count={stats.overdueTasks.length}
              items={stats.overdueTasks}
              empty="No Gate 2 or Gate 3 task is past its end date."
            />
            <RiskList
              title="Launch due within 90 days, still in Gate 1–2"
              count={stats.launchRisk.length}
              items={stats.launchRisk}
              empty="No near-term launch is still early in the process."
            />
            <RiskList
              title="All waiting decisions"
              count={stats.waiting.length}
              items={stats.waiting.map((w) => ({ ...w, detail: `${w.what} · ${w.days}d` }))}
              empty="Nothing is waiting on a decision."
            />
          </div>
        </section>
      </div>

      <section className="card no-title-underline p-4 sm:p-5">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Top 10 opportunities by annual revenue</h3>
        <p className="mb-3 mt-0.5 text-xs text-slate-500 dark:text-slate-400">Active and launched projects. Revenue and GP are customer-provided estimates, subject to change.</p>
        {stats.top.length === 0 ? (
          <EmptyNote>No projects with revenue entered for these filters.</EmptyNote>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-400">
                  <th className="py-2 pr-3 font-semibold">Request</th>
                  <th className="py-2 pr-3 font-semibold">Product · customer</th>
                  <th className="py-2 pr-3 font-semibold">Stage</th>
                  <th className="py-2 pr-3 font-semibold">Priority</th>
                  <th className="py-2 pr-3 text-right font-semibold">Revenue</th>
                  <th className="py-2 pr-3 text-right font-semibold">GP %</th>
                  <th className="py-2 pr-3 text-right font-semibold">Capex</th>
                  <th className="py-2 pr-3 font-semibold">Requested launch</th>
                </tr>
              </thead>
              <tbody>
                {stats.top.map((r) => {
                  const st = npdProjectStage(r);
                  return (
                    <tr
                      key={r.id}
                      onClick={() => openRequest(r.id)}
                      className="cursor-pointer border-b border-slate-100 text-slate-800 hover:bg-slate-50 dark:border-white/5 dark:text-slate-200 dark:hover:bg-white/5"
                    >
                      <td className="py-2 pr-3 font-mono text-[11px] text-[#0B3EAF] dark:text-[#A7D344]">{r.request_number}</td>
                      <td className="py-2 pr-3">
                        <div className="font-medium">{r.product_name}</div>
                        <div className="text-slate-500 dark:text-slate-400">{r.customer_name}</div>
                      </td>
                      <td className="py-2 pr-3">
                        {st.label}
                        <div className="text-slate-500 dark:text-slate-400">{st.sub}</div>
                      </td>
                      <td className="py-2 pr-3">{r.priority_tier || "Not scored"}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{fmtMoney(r.annual_revenue)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{fmtPct(r.gp_percent)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{fmtMoney(r.capex_required)}</td>
                      <td className="py-2 pr-3">{fmtDate(r.requested_launch_date)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
