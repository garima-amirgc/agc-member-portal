import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import PageHeader from "../components/PageHeader";
import { PAGE_SHELL } from "../constants/pageLayout";
import api from "../services/api";
import { friendlyErrorMessage } from "../services/friendlyError";
import { useAuth } from "../context/AuthContext";
import { hasAdminGrant } from "../utils/adminAccess";
import { ADMIN_GRANT_KEYS } from "../constants/adminGrants";
import NpdRequestBoardTable from "../components/npd/NpdRequestBoardTable";
import { NpdStatTile } from "../components/npd/npdUi";
import NpdExecDashboard from "../components/npd/NpdExecDashboard";

// Every Gate 1 field is optional now, Product/Customer included — this
// builds the "Product — Customer" label used below so a request with one or
// both left blank never shows a bare "—" with nothing around it.
function npdIdentityLabel(productName, customerName) {
  const p = (productName || "").trim();
  const c = (customerName || "").trim();
  if (!p && !c) return "Untitled request";
  if (!p) return c;
  if (!c) return p;
  return `${p} — ${c}`;
}

// Mirrors the KPI tiles on the source workbook's "Management Dashboard"
// sheet (Active Projects, Priority 1 count, Total Annual GP$) — computed
// client-side from the same /npd/requests list the board table already
// loads, so this needs no new backend endpoint. Tiles use the colored-ring
// style shared with Gate 2/3 (see components/npd/npdUi.jsx), part of the
// 2026-11-24 visual pass.
function ScorecardKpis({ requests }) {
  const stats = useMemo(() => {
    const priority1 = requests.filter((r) => r.priority_tier === "Priority 1").length;
    const launched = requests.filter((r) => r.gate3_status === "completed").length;
    const totalGp = requests.reduce((sum, r) => sum + (Number(r.annual_gp_dollars) || 0), 0);
    return { activeCount: requests.length, priority1, launched, totalGp };
  }, [requests]);

  if (requests.length === 0) return null;

  const fmtMoney = (n) =>
    n >= 1000000 ? `$${(n / 1000000).toFixed(1)}M` : n >= 1000 ? `$${(n / 1000).toFixed(0)}K` : `$${Math.round(n)}`;

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <NpdStatTile label="Active Projects" value={stats.activeCount} accent="slate" />
      <NpdStatTile label="Priority 1" value={stats.priority1} accent="rose" />
      <NpdStatTile label="Launches Complete" value={stats.launched} accent="emerald" />
      <NpdStatTile label="Total Annual GP$ (scored)" value={fmtMoney(stats.totalGp)} accent="blue" />
    </div>
  );
}

// "Needs my decision" — mirrors the IT Ticket "assigned to me" pattern.
// Only renders for people who actually have something pending; nobody else
// ever sees this section. Reused for both Gate 1 SLT review and Gate 2
// sign-off — same shape of list, different title and endpoint behind it.
function PendingDecisionsPanel({ pending, title }) {
  if (pending.length === 0) return null;
  return (
    <section className="card border-2 border-[#0B3EAF]/30 p-4 sm:p-6 dark:border-[#A7D344]/30">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-base font-semibold text-[#000000] dark:text-white">{title}</h2>
        <span className="rounded-full bg-[#E02B20] px-2.5 py-0.5 text-xs font-bold text-white">{pending.length}</span>
      </div>
      <ul className="space-y-2">
        {pending.map((r) => (
          <li key={r.id}>
            <Link
              to={`/npd/requests/${r.id}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-3 text-sm hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-900"
            >
              <span>
                <span className="font-semibold text-[#0B3EAF] dark:text-[#A7D344]">{r.request_number}</span>{" "}
                {npdIdentityLabel(r.product_name, r.customer_name)}
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Sent by {r.created_by_name || "—"} · Score {r.weighted_score ?? "—"}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

// "Tasks ready for you" (2026-11-24) — a Gate 2 task you're the "Assigned
// to" notification recipient for, where every task it depends on has just
// been marked Completed. Same shape of section as PendingDecisionsPanel
// above, but task-level rather than request-level, so it gets its own small
// component rather than reusing that one's item layout.
function ReadyTasksPanel({ tasks }) {
  if (tasks.length === 0) return null;
  return (
    <section className="card border-2 border-[#0B3EAF]/30 p-4 sm:p-6 dark:border-[#A7D344]/30">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-base font-semibold text-[#000000] dark:text-white">Tasks ready for you</h2>
        <span className="rounded-full bg-[#E02B20] px-2.5 py-0.5 text-xs font-bold text-white">{tasks.length}</span>
      </div>
      <ul className="space-y-2">
        {tasks.map((t) => (
          <li key={t.id}>
            <Link
              to={`/npd/requests/${t.request_id}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-3 text-sm hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-900"
            >
              <span>
                <span className="font-mono text-xs font-semibold text-[#0B3EAF] dark:text-[#A7D344]">{t.task_code}</span>{" "}
                {t.title}
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {t.request_number} · {npdIdentityLabel(t.product_name, t.customer_name)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Cost analysis (T-003) approval panels (2026-12-30) — the portal side of the
// approval emails. "Waiting for my approval" lists cost analyses sent to this
// user as a Cost analysis approver; "Sent back to me" lists the ones this
// user owns that an approver rejected, with the reason, until a revised
// document is uploaded.
function CostAnalysisPanel({ items, title, showReason }) {
  if (items.length === 0) return null;
  return (
    <section className="card border-2 border-[#0B3EAF]/30 p-4 sm:p-6 dark:border-[#A7D344]/30">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-base font-semibold text-[#000000] dark:text-white">{title}</h2>
        <span className="rounded-full bg-[#E02B20] px-2.5 py-0.5 text-xs font-bold text-white">{items.length}</span>
      </div>
      <ul className="space-y-2">
        {items.map((t) => (
          <li key={t.id}>
            <Link
              to={`/npd/requests/${t.request_id}`}
              className="block rounded border border-slate-200 p-3 text-sm hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-900"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-mono text-xs font-semibold text-[#0B3EAF] dark:text-[#A7D344]">{t.task_code}</span> Cost analysis
                  {!showReason && t.requested_by_name ? <span className="text-slate-500 dark:text-slate-400"> · sent by {t.requested_by_name}</span> : null}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {t.request_number} · {npdIdentityLabel(t.product_name, t.customer_name)}
                </span>
              </div>
              {showReason && t.approval_comment ? (
                <p className="mt-1 text-xs text-red-700 dark:text-red-300">
                  {t.decided_by_name ? `${t.decided_by_name}: ` : ""}
                  {t.approval_comment}
                </p>
              ) : null}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Deadline reminders (2026-12-15) — "if the planned end date...get closer
// can we send a notification...or if it gets delayed then can remind
// them...email and in dashboard as well". Same shape of section as
// ReadyTasksPanel above, but split into two badges (overdue in red, due
// soon in amber) since both can be true for different tasks at once. Pulls
// from /npd/my-task-deadlines, which covers both Gate 2 and Gate 3 tasks
// assigned to the signed-in user.
function DeadlineTasksPanel({ overdue, dueSoon }) {
  if (overdue.length === 0 && dueSoon.length === 0) return null;

  const Row = ({ t, badge, badgeClass }) => (
    <li>
      <Link
        to={`/npd/requests/${t.requestId}`}
        className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-3 text-sm hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-900"
      >
        <span>
          <span className={`mr-2 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${badgeClass}`}>{badge}</span>
          {t.taskLabel}
        </span>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          {t.requestNumber} · {npdIdentityLabel(t.productName, t.customerName)} · {t.gateLabel}
        </span>
      </Link>
    </li>
  );

  return (
    <section className="card border-2 border-[#0B3EAF]/30 p-4 sm:p-6 dark:border-[#A7D344]/30">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-base font-semibold text-[#000000] dark:text-white">Your task deadlines</h2>
        <span className="rounded-full bg-[#E02B20] px-2.5 py-0.5 text-xs font-bold text-white">
          {overdue.length + dueSoon.length}
        </span>
      </div>
      <ul className="space-y-2">
        {overdue.map((t) => (
          <Row
            key={`overdue-${t.gate}-${t.requestId}-${t.taskLabel}`}
            t={t}
            badge={`Overdue ${t.daysOverdue}d`}
            badgeClass="bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300"
          />
        ))}
        {dueSoon.map((t) => (
          <Row
            key={`duesoon-${t.gate}-${t.requestId}-${t.taskLabel}`}
            t={t}
            badge={t.daysUntilDue <= 0 ? "Due today" : `Due in ${t.daysUntilDue}d`}
            badgeClass="bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300"
          />
        ))}
      </ul>
    </section>
  );
}

export default function NpdDashboardPage() {
  const { user } = useAuth();
  const isAdmin = hasAdminGrant(user, ADMIN_GRANT_KEYS.NPD);

  const [requests, setRequests] = useState([]);
  const [pendingPm, setPendingPm] = useState([]);
  const [pending, setPending] = useState([]);
  const [pendingGate2, setPendingGate2] = useState([]);
  const [readyTasks, setReadyTasks] = useState([]);
  const [pendingCostApprovals, setPendingCostApprovals] = useState([]);
  const [returnedCostAnalyses, setReturnedCostAnalyses] = useState([]);
  const [deadlineTasks, setDeadlineTasks] = useState({ overdue: [], dueSoon: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [deletingId, setDeletingId] = useState(null);
  // Executive Dashboard tab (2026-12-30) — shown only to people allowed to
  // see it (NPD admins, the SLT approver list, and anyone added on the NPD
  // Administration page). ?view=executive keeps the tab on refresh and makes
  // it linkable.
  const [searchParams, setSearchParams] = useSearchParams();
  const [canViewExec, setCanViewExec] = useState(false);
  const view = canViewExec && searchParams.get("view") === "executive" ? "executive" : "board";
  const setView = (v) => {
    const next = new URLSearchParams(searchParams);
    if (v === "executive") next.set("view", "executive");
    else next.delete("view");
    setSearchParams(next, { replace: true });
  };

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await api.get("/npd/requests");
      setRequests(Array.isArray(data) ? data : []);
    } catch {
      setRequests([]);
    } finally {
      setLoading(false);
    }
  };

  const loadPendingPm = async () => {
    try {
      const { data } = await api.get("/npd/my-pending-pm-decisions");
      setPendingPm(Array.isArray(data) ? data : []);
    } catch {
      setPendingPm([]);
    }
  };

  const loadPending = async () => {
    try {
      const { data } = await api.get("/npd/my-pending-decisions");
      setPending(Array.isArray(data) ? data : []);
    } catch {
      setPending([]);
    }
  };

  const loadPendingGate2 = async () => {
    try {
      const { data } = await api.get("/npd/gate2/my-pending-decisions");
      setPendingGate2(Array.isArray(data) ? data : []);
    } catch {
      setPendingGate2([]);
    }
  };

  const loadReadyTasks = async () => {
    try {
      const { data } = await api.get("/npd/gate2/my-ready-tasks");
      setReadyTasks(Array.isArray(data) ? data : []);
    } catch {
      setReadyTasks([]);
    }
  };

  const loadCostAnalyses = async () => {
    try {
      const [pendingRes, returnedRes] = await Promise.all([
        api.get("/npd/gate2/my-pending-cost-approvals"),
        api.get("/npd/gate2/my-returned-cost-analyses"),
      ]);
      setPendingCostApprovals(Array.isArray(pendingRes.data) ? pendingRes.data : []);
      setReturnedCostAnalyses(Array.isArray(returnedRes.data) ? returnedRes.data : []);
    } catch {
      setPendingCostApprovals([]);
      setReturnedCostAnalyses([]);
    }
  };

  const loadDeadlineTasks = async () => {
    try {
      const { data } = await api.get("/npd/my-task-deadlines");
      setDeadlineTasks({
        overdue: Array.isArray(data?.overdue) ? data.overdue : [],
        dueSoon: Array.isArray(data?.dueSoon) ? data.dueSoon : [],
      });
    } catch {
      setDeadlineTasks({ overdue: [], dueSoon: [] });
    }
  };

  useEffect(() => {
    api
      .get("/npd/exec-dashboard/can-view")
      .then(({ data }) => setCanViewExec(!!data?.allowed))
      .catch(() => setCanViewExec(false));
  }, []);

  useEffect(() => {
    void load();
    void loadPendingPm();
    void loadPending();
    void loadPendingGate2();
    void loadReadyTasks();
    void loadCostAnalyses();
    void loadDeadlineTasks();
  }, []);

  useEffect(() => {
    const onRefresh = () => {
      void load();
      void loadPendingPm();
      void loadPending();
      void loadPendingGate2();
      void loadReadyTasks();
      void loadDeadlineTasks();
    };
    window.addEventListener("agc-npd-changed", onRefresh);
    return () => window.removeEventListener("agc-npd-changed", onRefresh);
  }, []);

  const deleteRequest = async (r) => {
    if (!window.confirm(`Are you sure you want to delete ${r.request_number}? It will be removed from this list.`)) return;
    setError("");
    setDeletingId(r.id);
    try {
      await api.delete(`/npd/requests/${r.id}`);
      setRequests((prev) => prev.filter((x) => x.id !== r.id));
      window.dispatchEvent(new Event("agc-npd-changed"));
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not delete that request."));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className={PAGE_SHELL}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader
          title="New Product Development"
          subtitle="Score, approve, and launch new products — Gate 1 through Gate 3."
        />
        <div className="flex flex-wrap gap-2">
          {isAdmin ? (
            <Link to="/npd/admin" className="btn-outline">
              Manage access
            </Link>
          ) : null}
          {/* No isAdmin gate here on purpose — anyone with general NPD
              access can view and edit the Gate 1 scoring rules, per explicit
              request ("who so ever are given edit access they should be
              able to edit those details too"). */}
          <Link to="/npd/scoring-rules" className="btn-outline">
            Scoring Rules
          </Link>
          <Link to="/npd/new" className="btn-primary">
            + New Request
          </Link>
        </div>
      </div>

      {canViewExec ? (
        <div className="flex gap-1 border-b border-slate-200 dark:border-white/10" role="tablist" aria-label="New Product Development views">
          {[
            { key: "board", label: "Request Board" },
            { key: "executive", label: "Executive Dashboard" },
          ].map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={view === t.key}
              onClick={() => setView(t.key)}
              className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold transition ${
                view === t.key
                  ? "border-[#0B3EAF] text-[#0B3EAF] dark:border-[#A7D344] dark:text-[#A7D344]"
                  : "border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      ) : null}

      {view === "executive" ? (
        <NpdExecDashboard />
      ) : (
      <>
      {error ? (
        <div className="rounded-xl border-2 border-[#E02B20]/40 bg-red-50 px-4 py-3 text-sm font-medium text-[#E02B20] dark:bg-red-950/40 dark:text-red-300">
          {error}
        </div>
      ) : null}

      <PendingDecisionsPanel pending={pendingPm} title="Needs my Project Manager decision" />

      <PendingDecisionsPanel pending={pending} title="Needs my decision" />

      <PendingDecisionsPanel pending={pendingGate2} title="Needs my Gate 2 decision" />

      <CostAnalysisPanel items={pendingCostApprovals} title="Cost analysis waiting for my approval" />

      <CostAnalysisPanel items={returnedCostAnalyses} title="Cost analysis sent back to me" showReason />

      <ReadyTasksPanel tasks={readyTasks} />

      <DeadlineTasksPanel overdue={deadlineTasks.overdue} dueSoon={deadlineTasks.dueSoon} />

      <ScorecardKpis requests={requests} />

      <NpdRequestBoardTable
        requests={requests}
        loading={loading}
        onDelete={deleteRequest}
        deletingId={deletingId}
      />
      </>
      )}
    </div>
  );
}
