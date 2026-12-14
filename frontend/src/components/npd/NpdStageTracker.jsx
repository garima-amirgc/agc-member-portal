// Visual Gate 1 → 2 → 3 progress header, added 2026-11-24. Pure presentation
// over fields NpdRequestDetailPage already has on `request` — no new API
// calls. This is the primary way to move between the three gates (locked
// nodes aren't clickable); Documents/Comments/Activity stay as a separate,
// smaller tab row below it, since they're metadata about the request rather
// than a stage in the launch itself.
function gate1State(request) {
  // Project Manager review (2026-12-14) is the stage BEFORE SLT review, so
  // its pending/attention states take priority here — a request can't be
  // in SLT's pending_review while a PM round is still live (see
  // npdWorkflow.service.js's submitForReview guard), but a PM Reject/Hold
  // can coexist with an earlier, already-settled review_status, so those
  // checks still need to come first.
  if (request.pm_review_status === "pending_review") return "active";
  if (request.pm_review_status === "rejected" || request.pm_review_status === "hold") return "attention";
  if (request.review_status === "approved") return "complete";
  if (request.review_status === "pending_review") return "active";
  if (request.review_status === "rejected" || request.review_status === "hold") return "attention";
  return "active";
}
function gate2State(request) {
  if (request.review_status !== "approved") return "locked";
  if (request.gate2_status === "approved") return "complete";
  if (request.gate2_status === "pending_review") return "active";
  if (["rework", "hold", "rejected"].includes(request.gate2_status || "")) return "attention";
  return "active";
}
function gate3State(request) {
  if (request.gate2_status !== "approved") return "locked";
  if (request.gate3_status === "completed") return "complete";
  return "active";
}

function gate1Sub(request) {
  if (request.pm_review_status === "pending_review") return "Pending Project Manager review";
  if (request.pm_review_status === "rejected") return "Rejected by Project Manager";
  if (request.pm_review_status === "hold") return "On hold (Project Manager)";
  if (request.weighted_score == null) return "Not yet scored";
  const label = { approved: "Approved", pending_review: "Pending SLT review", rejected: "Rejected", hold: "On hold" }[request.review_status];
  return label ? `${request.priority_tier} · ${label}` : request.priority_tier;
}
function gate2Sub(request) {
  if (request.review_status !== "approved") return "Waiting on Gate 1";
  const labels = {
    approved: "Approved",
    pending_review: "Pending review",
    conditional_approval: "Conditional approval",
    rework: "Needs rework",
    hold: "On hold",
    rejected: "Rejected",
  };
  return labels[request.gate2_status] || "Not started";
}
function gate3Sub(request) {
  if (request.gate2_status !== "approved") return "Waiting on Gate 2";
  if (request.gate3_status === "completed") return "Launch complete";
  if (request.gate3_status === "in_progress") return "In progress";
  return "Not started";
}

// Single current-stage summary for a request — which gate it's actually
// sitting in right now, derived from the same review_status/gate2_status/
// gate3_status fields the node states above use. Added 2026-11-24 so the
// "All Requests" board (NpdRequestBoardTable) can lead with where a project
// stands across Gate 1→3, instead of its Gate 1 priority tier — priority is
// a one-time Gate 1 scoring output, not a reflection of pipeline progress,
// so it stays as a per-row badge there rather than the board's headline.
export function npdProjectStage(request) {
  if (request.gate3_status === "completed") {
    return { key: "launched", label: "Launched", sub: "Launch complete", accent: "emerald" };
  }
  if (request.gate2_status === "approved") {
    return { key: "gate3", label: "Gate 3", sub: gate3Sub(request), accent: "violet" };
  }
  if (request.review_status === "approved") {
    const attention = ["rework", "hold", "rejected"].includes(request.gate2_status || "");
    return { key: "gate2", label: "Gate 2", sub: gate2Sub(request), accent: attention ? "amber" : "sky" };
  }
  const attention =
    request.review_status === "rejected" ||
    request.review_status === "hold" ||
    request.pm_review_status === "rejected" ||
    request.pm_review_status === "hold";
  return { key: "gate1", label: "Gate 1", sub: gate1Sub(request), accent: attention ? "amber" : "slate" };
}

export const NPD_PROJECT_STAGES = [
  { key: "gate1", label: "Gate 1" },
  { key: "gate2", label: "Gate 2" },
  { key: "gate3", label: "Gate 3" },
  { key: "launched", label: "Launched" },
];

const NODE_STYLES = {
  complete: {
    circle: "bg-emerald-500 text-white border-emerald-500",
    line: "bg-emerald-400",
    label: "text-emerald-700 dark:text-emerald-300",
  },
  active: {
    circle: "bg-[#0B3EAF] text-white border-[#0B3EAF] dark:bg-[#A7D344] dark:text-[#0a0a0a] dark:border-[#A7D344]",
    line: "bg-[#0B3EAF]/25 dark:bg-[#A7D344]/25",
    label: "text-[#0B3EAF] dark:text-[#A7D344]",
  },
  attention: {
    circle: "bg-amber-500 text-white border-amber-500",
    line: "bg-amber-300",
    label: "text-amber-700 dark:text-amber-300",
  },
  locked: {
    circle: "bg-slate-200 text-slate-400 border-slate-200 dark:bg-slate-800 dark:text-slate-600 dark:border-slate-800",
    line: "bg-slate-200 dark:bg-slate-800",
    label: "text-slate-400 dark:text-slate-600",
  },
};

function NodeIcon({ state, index }) {
  if (state === "complete") {
    return (
      <svg viewBox="0 0 20 20" fill="currentColor" className="h-5 w-5">
        <path
          fillRule="evenodd"
          d="M16.704 5.296a1 1 0 010 1.414l-7.5 7.5a1 1 0 01-1.414 0l-3.5-3.5a1 1 0 111.414-1.414L8.5 12.086l6.79-6.79a1 1 0 011.414 0z"
          clipRule="evenodd"
        />
      </svg>
    );
  }
  if (state === "locked") {
    return (
      <svg viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4">
        <path
          fillRule="evenodd"
          d="M10 2a4 4 0 00-4 4v2H5a1 1 0 00-1 1v8a1 1 0 001 1h10a1 1 0 001-1V9a1 1 0 00-1-1h-1V6a4 4 0 00-4-4zm-2 6V6a2 2 0 114 0v2H8z"
          clipRule="evenodd"
        />
      </svg>
    );
  }
  return <span className="text-sm font-bold">{index}</span>;
}

const GATES = [
  { key: "overview", label: "Gate 1", name: "Launch Scorecard", state: gate1State, sub: gate1Sub },
  { key: "gate2", label: "Gate 2", name: "Action Tracker", state: gate2State, sub: gate2Sub },
  { key: "gate3", label: "Gate 3", name: "Launch Execution", state: gate3State, sub: gate3Sub },
];

export default function NpdStageTracker({ request, activeTab, onSelectTab }) {
  return (
    <section className="card p-4 sm:p-5">
      <div className="flex items-start">
        {GATES.map((g, i) => {
          const state = g.state(request);
          const styles = NODE_STYLES[state];
          const isActive = activeTab === g.key;
          const clickable = state !== "locked";
          return (
            <div key={g.key} className="flex flex-1 items-start last:flex-none">
              <div className="flex flex-col items-center">
                <button
                  type="button"
                  disabled={!clickable}
                  onClick={() => clickable && onSelectTab(g.key)}
                  className={`flex h-10 w-10 items-center justify-center rounded-full border-2 transition ${styles.circle} ${
                    isActive ? "ring-4 ring-[#0B3EAF]/15 dark:ring-[#A7D344]/20" : ""
                  } ${clickable ? "cursor-pointer hover:scale-105" : "cursor-not-allowed"}`}
                  title={clickable ? `Go to ${g.label}` : `${g.label} unlocks once the gate before it is approved`}
                >
                  <NodeIcon state={state} index={i + 1} />
                </button>
                <button
                  type="button"
                  disabled={!clickable}
                  onClick={() => clickable && onSelectTab(g.key)}
                  className={`mt-2 max-w-[9rem] text-center sm:max-w-none ${clickable ? "cursor-pointer" : "cursor-not-allowed"}`}
                >
                  <div className={`text-xs font-bold uppercase tracking-wide ${isActive ? styles.label : "text-slate-600 dark:text-slate-300"}`}>
                    {g.label}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{g.name}</div>
                  <div className={`mt-0.5 text-[11px] font-semibold ${styles.label}`}>{g.sub(request)}</div>
                </button>
              </div>
              {i < GATES.length - 1 ? <div className={`mt-5 h-0.5 flex-1 rounded ${styles.line}`} /> : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
