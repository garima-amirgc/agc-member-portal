import { useEffect, useMemo, useRef, useState } from "react";
import { NPD_SCORECARD_METRIC_DEFS, NPD_CHANNEL_OPTIONS, NPD_PLANT_OPTIONS } from "../../constants/npd";
import { previewScorecard, npdPriorityBadgeClass } from "../../utils/npdScoring";
import { NpdInfoTip } from "./npdUi";

export const NPD_SUBMIT_DATE_HELP = "The date on which the request was submitted by the salesperson.";
export const NPD_ECONOMICS_HELP = "Customer-provided estimates, subject to change.";
export const NPD_PLANT_HELP = "Pick any number of plants, add a custom one, or leave empty.";
export const NPD_REQUESTED_LAUNCH_DATE_HELP = "The date by which the customer would like the product to be launched.";

const FIELD = "rounded border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900";
const LABEL = "mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400";

// The Gate 1 — Launch Scorecard form. Field set and order mirror the source
// "New Product Launch Scorecard" workbook's own columns (Product/SKU,
// Customer, Channel, Plant, Submit Date (stored as start_date), Requested Launch Date, then economics,
// auto/manual scores, and commercial detail). Shared by NpdNewRequestPage
// (create) and NpdRequestDetailPage (edit) so the one real implementation —
// and the live weighted-score preview — only exists in one place.
// `scoringConfig` is the actual Gate 1 weights/thresholds/priority-cutoffs
// this preview should use — whichever caller renders this form fetches it
// (NpdNewRequestPage: the current active rules; NpdRequestDetailPage, when
// editing: the specific version that request is already locked to) and
// passes it straight through. Left undefined, the preview falls back to the
// original hardcoded defaults — this was the gap fixed 2026-11-24: before
// this, the live preview badge below always used the defaults even after
// someone customized the scoring rules on /npd/scoring-rules, even though
// the real save already correctly used the right rules.
export default function NpdScorecardForm({ form, onChange, submitting = false, pmOptions = [], scoringConfig }) {
  const preview = useMemo(() => previewScorecard(form, scoringConfig), [form, scoringConfig]);
  const update = (key) => (e) => onChange(key, e.target.value);
  const togglePmApprover = (userId) => {
    const id = String(userId);
    const current = form.pm_approver_ids || [];
    onChange("pm_approver_ids", current.includes(id) ? current.filter((x) => x !== id) : [...current, id]);
  };

  return (
    <section className="card p-4 sm:p-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-[#000000] dark:text-white">Gate 1 — Launch Scorecard</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Fill in all 8 metrics for an automatic Weighted Score and Priority. You can save with this partially filled in and finish it later.
          </p>
        </div>
        <ScorecardPreviewBadge preview={preview} />
      </div>

      <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Project details</h3>
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <input
          className={FIELD}
          placeholder="Customer"
          value={form.customer_name}
          onChange={update("customer_name")}
          disabled={submitting}
        />
        <input
          className={FIELD}
          placeholder="Product / SKU"
          value={form.product_name}
          onChange={update("product_name")}
          disabled={submitting}
        />
        <div>
          <label className={LABEL}>Channel</label>
          <select className={`${FIELD} w-full`} value={form.channel} onChange={update("channel")} disabled={submitting}>
            <option value="">Select…</option>
            {NPD_CHANNEL_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={LABEL}>
            Plant
            <NpdInfoTip text={NPD_PLANT_HELP} />
          </label>
          <NpdPlantField value={form.plant} onChange={(v) => onChange("plant", v)} disabled={submitting} />
        </div>
        <div>
          <label className={LABEL}>
            Submit Date
            <NpdInfoTip text={NPD_SUBMIT_DATE_HELP} />
          </label>
          <input type="date" className={`${FIELD} w-full`} value={form.start_date} onChange={update("start_date")} disabled={submitting} />
        </div>
        <div>
          <label className={LABEL}>
            Requested Launch Date
            <NpdInfoTip text={NPD_REQUESTED_LAUNCH_DATE_HELP} />
          </label>
          <input
            type="date"
            className={`${FIELD} w-full`}
            value={form.requested_launch_date}
            onChange={update("requested_launch_date")}
            disabled={submitting}
          />
        </div>
      </div>

      <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
        Economics (auto-scored)
        <NpdInfoTip text={NPD_ECONOMICS_HELP} />
      </h3>
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label className={LABEL}>Annual Volume (kg)</label>
          <input
            type="number"
            step="any"
            className={`${FIELD} w-full`}
            value={form.annual_volume_kg}
            onChange={update("annual_volume_kg")}
            disabled={submitting}
          />
        </div>
        <div>
          <label className={LABEL}>Annual Revenue ($)</label>
          <input
            type="number"
            step="any"
            className={`${FIELD} w-full`}
            value={form.annual_revenue}
            onChange={update("annual_revenue")}
            disabled={submitting}
          />
        </div>
        <div>
          <label className={LABEL}>Annual GP$ ($)</label>
          <input
            type="number"
            step="any"
            className={`${FIELD} w-full`}
            value={form.annual_gp_dollars}
            onChange={update("annual_gp_dollars")}
            disabled={submitting}
          />
        </div>
        <div>
          <label className={LABEL}>GP% (e.g. 11 for 11%)</label>
          <input
            type="number"
            step="any"
            className={`${FIELD} w-full`}
            value={form.gp_percent}
            onChange={update("gp_percent")}
            disabled={submitting}
          />
        </div>
      </div>

      <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Qualitative scoring (manual, 1–5)</h3>
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {NPD_SCORECARD_METRIC_DEFS.map((m) => (
          <div key={m.key}>
            <label className={LABEL}>{m.label}</label>
            <select className={`${FIELD} w-full`} value={form[m.key]} onChange={update(m.key)} disabled={submitting}>
              <option value="">Select…</option>
              {m.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>

      <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Commercial details</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={LABEL}>CapEx Required ($)</label>
          <input
            type="number"
            step="any"
            className={`${FIELD} w-full`}
            value={form.capex_required}
            onChange={update("capex_required")}
            disabled={submitting}
          />
        </div>
        <div>
          <label className={LABEL}>Customer Commitment</label>
          <input
            className={`${FIELD} w-full`}
            placeholder="e.g. Confirmed, RFP, Not Confirmed"
            value={form.customer_commitment}
            onChange={update("customer_commitment")}
            disabled={submitting}
          />
        </div>
        <div className="sm:col-span-2">
          <label className={LABEL}>Key Strategic Rationale</label>
          <textarea
            className={`${FIELD} w-full`}
            rows={2}
            value={form.key_strategic_rationale}
            onChange={update("key_strategic_rationale")}
            disabled={submitting}
          />
        </div>
        <div className="sm:col-span-2">
          <label className={LABEL}>Key Risks / Comments</label>
          <textarea
            className={`${FIELD} w-full`}
            rows={2}
            value={form.key_risks_comments}
            onChange={update("key_risks_comments")}
            disabled={submitting}
          />
        </div>
      </div>

      <h3 className="mb-2 mt-4 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Send for Project Manager review</h3>
      <div>
        <label className={LABEL}>Project Manager(s) — pick one or more</label>
        <div className="flex flex-wrap gap-2">
          {pmOptions.map((u) => {
            const checked = (form.pm_approver_ids || []).includes(String(u.user_id));
            return (
              <label
                key={u.user_id}
                className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                  checked
                    ? "border-[#0B3EAF] bg-[#0B3EAF]/10 text-[#0B3EAF] dark:border-[#A7D344] dark:bg-[#A7D344]/10 dark:text-[#A7D344]"
                    : "border-slate-300 text-slate-600 hover:border-slate-400 dark:border-slate-700 dark:text-slate-300"
                }`}
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={checked}
                  disabled={submitting}
                  onChange={() => togglePmApprover(u.user_id)}
                />
                {u.name}
              </label>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
          {pmOptions.length === 0
            ? "No one is on the Project Manager list yet — an admin needs to add Project Managers first (New Product Development → Administration)."
            : "Whoever you select here gets this request to review as soon as you save — they can fill in anything missing, and any one of them approving sends it on to SLT (they'll pick who at SLT sees it)."}
        </p>
      </div>
    </section>
  );
}

function ScorecardPreviewBadge({ preview }) {
  if (preview.weightedScore === null) {
    return (
      <span className="rounded-full bg-slate-200 px-3 py-1 text-xs font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
        Not yet scored
      </span>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <span className="text-lg font-bold tabular-nums text-slate-900 dark:text-white">{preview.weightedScore}</span>
      <span className={`rounded-full px-3 py-1 text-xs font-semibold ${npdPriorityBadgeClass(preview.priorityTier)}`}>{preview.priorityTier}</span>
    </div>
  );
}

// Plant picks from the usual facility list, but — since not every launch
// maps cleanly onto an existing facility code. Plant (like every other
// field on this form) is optional, and — by explicit request — a launch can
// now span more than one plant: pick any number of the fixed options and/or
// add custom plant names, or leave it empty entirely. Storage stays a
// single TEXT column (no schema change) — multiple picks are joined into
// one comma-separated string (e.g. "AQM, SCF"), same shape a single pick
// always was, since nothing downstream filters or keys off plant matching a
// fixed list (see the "Plant 'Other' option" note elsewhere in this file's
// history) — it's just displayed as-is.
function NpdPlantField({ value, onChange, disabled }) {
  const selected = useMemo(
    () => String(value || "").split(",").map((s) => s.trim()).filter(Boolean),
    [value]
  );
  const [open, setOpen] = useState(false);
  const [customInput, setCustomInput] = useState("");
  const knownValues = useMemo(() => new Set(NPD_PLANT_OPTIONS.map((o) => o.value)), []);
  const customSelected = selected.filter((v) => !knownValues.has(v));
  const containerRef = useRef(null);

  const commit = (list) => onChange(list.join(", "));

  const toggleKnown = (optValue) => {
    commit(selected.includes(optValue) ? selected.filter((v) => v !== optValue) : [...selected, optValue]);
  };

  const removeCustom = (v) => commit(selected.filter((x) => x !== v));

  const addCustom = () => {
    const v = customInput.trim();
    if (!v) return;
    if (!selected.includes(v)) commit([...selected, v]);
    setCustomInput("");
  };

  // Closes on an outside click or Escape — same pattern as ExportMenu.jsx's
  // dropdown, just without that one's portal (this one never sits inside an
  // overflow-hidden ancestor, so a plain absolutely-positioned panel is
  // enough).
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) setOpen(false);
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const checkRowClass =
    "flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-white/5";

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={`${FIELD} flex w-full items-center justify-between gap-2 text-left disabled:opacity-60`}
      >
        <span className={`truncate ${selected.length ? "text-slate-900 dark:text-slate-100" : "text-slate-400 dark:text-slate-500"}`}>
          {selected.length ? selected.join(", ") : "Select plant(s)… (optional)"}
        </span>
        <svg
          viewBox="0 0 12 8"
          fill="none"
          className={`h-2.5 w-3 shrink-0 text-slate-400 transition-transform dark:text-slate-500 ${open ? "rotate-180" : ""}`}
          aria-hidden
        >
          <path d="M1 1l5 5 5-5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open ? (
        <div className="absolute z-20 mt-1 w-full rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-900">
          {NPD_PLANT_OPTIONS.map((o) => {
            const checked = selected.includes(o.value);
            return (
              <label key={o.value} className={checkRowClass}>
                <input type="checkbox" checked={checked} disabled={disabled} onChange={() => toggleKnown(o.value)} />
                {o.label}
              </label>
            );
          })}
          {customSelected.length > 0 ? (
            <>
              <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
              {customSelected.map((v) => (
                <label key={v} className={checkRowClass}>
                  <input type="checkbox" checked disabled={disabled} onChange={() => removeCustom(v)} />
                  {v}
                </label>
              ))}
            </>
          ) : null}
          <div className="mt-1 flex gap-1 border-t border-slate-100 pt-1.5 dark:border-slate-800">
            <input
              className={`${FIELD} flex-1 text-xs`}
              placeholder="Add another plant…"
              value={customInput}
              onChange={(e) => setCustomInput(e.target.value)}
              disabled={disabled}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addCustom();
                }
              }}
            />
            <button
              type="button"
              onClick={addCustom}
              disabled={disabled || !customInput.trim()}
              className="shrink-0 rounded border border-slate-300 px-2.5 text-xs font-semibold text-slate-600 transition hover:border-slate-400 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300"
            >
              Add
            </button>
          </div>
        </div>
      ) : null}

    </div>
  );
}

export const NPD_EMPTY_SCORECARD_FORM = {
  customer_name: "",
  product_name: "",
  channel: "",
  plant: "",
  start_date: "",
  requested_launch_date: "",
  annual_volume_kg: "",
  annual_revenue: "",
  annual_gp_dollars: "",
  gp_percent: "",
  strategic_fit_score: "",
  customer_market_value_score: "",
  complexity_score: "",
  speed_to_market_score: "",
  capex_required: "",
  customer_commitment: "",
  key_strategic_rationale: "",
  key_risks_comments: "",
  decision: "",
  pm_approver_ids: [],
};

// Pulls just the scorecard-form fields back out of a saved request (as
// returned by GET /npd/requests/:id) so the edit form can be pre-filled.
// Numbers come back as native numbers from the API; inputs want strings.
export function npdRequestToForm(request) {
  const s = (v) => (v === null || v === undefined ? "" : String(v));
  return {
    customer_name: s(request.customer_name),
    product_name: s(request.product_name),
    channel: s(request.channel),
    plant: s(request.plant),
    start_date: request.start_date ? String(request.start_date).slice(0, 10) : "",
    requested_launch_date: request.requested_launch_date ? String(request.requested_launch_date).slice(0, 10) : "",
    annual_volume_kg: s(request.annual_volume_kg),
    annual_revenue: s(request.annual_revenue),
    annual_gp_dollars: s(request.annual_gp_dollars),
    // gp_percent is stored as a decimal fraction (0.11); the form/preview
    // works in whichever shape the person types, so showing it back as a
    // plain percentage (11) is the more natural round-trip for editing.
    gp_percent: request.gp_percent === null || request.gp_percent === undefined ? "" : String(Number(request.gp_percent) * 100),
    strategic_fit_score: s(request.strategic_fit_score),
    customer_market_value_score: s(request.customer_market_value_score),
    complexity_score: s(request.complexity_score),
    speed_to_market_score: s(request.speed_to_market_score),
    capex_required: s(request.capex_required),
    customer_commitment: s(request.customer_commitment),
    key_strategic_rationale: s(request.key_strategic_rationale),
    key_risks_comments: s(request.key_risks_comments),
    decision: s(request.decision),
    // Pre-check whoever it's currently pending on (not people who already
    // responded), so re-saving without touching this list just leaves the
    // existing pending Project Manager review as-is.
    pm_approver_ids: Array.isArray(request.pm_approvers)
      ? request.pm_approvers.filter((a) => !a.decided_at).map((a) => String(a.user_id))
      : [],
  };
}
