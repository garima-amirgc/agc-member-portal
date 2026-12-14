import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import PageHeader from "../components/PageHeader";
import { PAGE_SHELL } from "../constants/pageLayout";
import api from "../services/api";
import { friendlyErrorMessage } from "../services/friendlyError";
import { useAuth } from "../context/AuthContext";
import { hasAdminGrant } from "../utils/adminAccess";
import { ADMIN_GRANT_KEYS } from "../constants/adminGrants";
import NpdRequestBoardTable from "../components/npd/NpdRequestBoardTable";
import { NpdStatTile } from "../components/npd/npdUi";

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

export default function NpdDashboardPage() {
  const { user } = useAuth();
  const isAdmin = hasAdminGrant(user, ADMIN_GRANT_KEYS.NPD);

  const [requests, setRequests] = useState([]);
  const [pendingPm, setPendingPm] = useState([]);
  const [pending, setPending] = useState([]);
  const [pendingGate2, setPendingGate2] = useState([]);
  const [readyTasks, setReadyTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [deletingId, setDeletingId] = useState(null);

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

  useEffect(() => {
    void load();
    void loadPendingPm();
    void loadPending();
    void loadPendingGate2();
    void loadReadyTasks();
  }, []);

  useEffect(() => {
    const onRefresh = () => {
      void load();
      void loadPendingPm();
      void loadPending();
      void loadPendingGate2();
      void loadReadyTasks();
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

      {error ? (
        <div className="rounded-xl border-2 border-[#E02B20]/40 bg-red-50 px-4 py-3 text-sm font-medium text-[#E02B20] dark:bg-red-950/40 dark:text-red-300">
          {error}
        </div>
      ) : null}

      <PendingDecisionsPanel pending={pendingPm} title="Needs my Project Manager decision" />

      <PendingDecisionsPanel pending={pending} title="Needs my decision" />

      <PendingDecisionsPanel pending={pendingGate2} title="Needs my Gate 2 decision" />

      <ReadyTasksPanel tasks={readyTasks} />

      <ScorecardKpis requests={requests} />

      <NpdRequestBoardTable
        requests={requests}
        loading={loading}
        onDelete={deleteRequest}
        deletingId={deletingId}
      />
    </div>
  );
}
