import { Fragment, useEffect, useMemo, useState } from "react";
import api from "../../services/api";
import { friendlyErrorMessage } from "../../services/friendlyError";
import {
  NPD_GATE3_STATUS_OVERRIDE_OPTIONS,
  npdGate3TaskStatusBadgeClass,
  npdGate3TaskAccentClass,
  npdGate3TaskBarColor,
  npdGate3OverallStatusBadgeClass,
} from "../../constants/npd";
import { NpdStatTile, NpdAvatarChip, NpdPanelHeader, NpdEmptyState, NpdChevron } from "./npdUi";

const FIELD = "rounded border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900";
const COMMON_DEPARTMENTS = ["FSQ", "Maintenance", "Production", "Warehouse", "Finance", "IT", "Sales", "Procurement"];
// Sub-tabs mirroring the source workbook's own sheet names (2026-11-27, per
// explicit request — "add these sheets as tabs... create views so the user
// can easily understand"), each a different view onto the same data already
// fetched by GET /npd/requests/:id/gate3 and /npd/gate3/task-library — no
// new endpoints, just a clearer way of looking at what's already there.
export const GATE3_VIEWS = [
  { key: "dashboard", label: "Project Dashboard" },
  { key: "gantt", label: "Gantt View" },
  { key: "plan", label: "Launch Plan" },
  { key: "library", label: "Task Library" },
];
// Mirrors NON_ADMIN_EDITABLE_FIELDS in npdGate3.service.js exactly — fields a
// non-admin assignee can still change on a task assigned to them. Everything
// else (task name, department, predecessor, assigned_user_id) is admin-only,
// same as adding/removing a task entirely.
const NON_ADMIN_EDITABLE_FIELDS = new Set(["status_override", "planned_start", "planned_end", "actual_start", "actual_end", "notes", "owner_name"]);

// Gantt View tab (2026-11-29 rebuild) — mirrors the source workbook's own
// Gantt View sheet: a gray "Planned" baseline per task, a colored bar on top
// showing what's actually happened, a thin red "days late" tail wherever
// delay_days > 0, a dashed "Today" line down the whole chart, and light
// weekend shading — the same signals the workbook's per-day conditional
// formatting computes, read here off one bar per task instead of one Excel
// cell per day. All of it is driven by fields the backend already computes
// (status/delay_days/forecast_end in npdGate3.service.js's
// computeDerivedFields) — no new endpoint, no new backend logic.
const GATE3_GANTT_DAY_MS = 86400000;
const gate3UtcTime = (iso) => new Date(`${iso}T00:00:00Z`).getTime();
const GATE3_MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "10-Sep-26", matching the source workbook's own date display — spelled out
// manually (not toLocaleDateString) so it reads the same regardless of the
// viewer's browser locale.
function gate3FmtDate(iso) {
  if (!iso) return "—";
  const d = new Date(gate3UtcTime(iso));
  return `${String(d.getUTCDate()).padStart(2, "0")}-${GATE3_MONTH_ABBR[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(-2)}`;
}

// What span of time a task's colored "actual" bar covers, per status —
// mirrors the workbook's own per-status conditional formatting rules
// (complete → actual start/end; in progress / overdue-with-a-start → actual
// start through today; on hold / late start / not-yet-due → the planned
// window itself, since nothing's actually happened yet).
function gate3OverlaySpan(t, todayStr) {
  switch (t.status) {
    case "Complete":
    case "Complete - Late":
      return [t.actual_start || t.planned_start, t.actual_end];
    case "In Progress":
      return [t.actual_start, todayStr];
    case "Overdue":
      return [t.actual_start || t.planned_start, todayStr];
    case "On Hold":
    case "Late Start":
    default:
      return [t.planned_start, t.planned_end];
  }
}

// Gate 3 — Launch Execution Tracker. Source: Launch_Project_Tracker.xlsx.
// Lives as its own tab on the request detail page, unlocked once this
// request's Gate 2 review is Approved (same pattern Gate 2 itself uses for
// Gate 1). Status/Delay/Forecast End/Dependency Check are all computed
// server-side on every load — this component just renders whatever
// GET /npd/requests/:id/gate3 returns, the same way NpdGate2Panel treats
// duration_days/blocked_by_dependency as read-only derived fields.
//
// 2026-11-24: task rows redesigned as collapsible cards (status-colored left
// accent, owner avatar, delay/dependency surfaced on the summary line; click
// to expand the full edit grid) and stat tiles switched to the colored-ring
// style used elsewhere in the app, as part of a module-wide visual/UX pass —
// no change to any handler or endpoint below, purely presentational.
// 2026-11-29: the Project Dashboard/Gantt View/Launch Plan/Task Library
// sub-tabs used to render their own tab row inside this panel, directly
// under the page's own Main/Documents/Comments/Activity History tab row —
// two stacked tab bars, reported as confusing ("i don't want 2 tabs
// section"). view/onViewChange are now optional controlled props so
// NpdRequestDetailPage can fold these four into its single outer tab row
// instead; internal state is kept as a fallback so this panel still works
// standalone if ever rendered without them.
export default function NpdGate3Panel({ requestId, onRequestChanged, view: viewProp, onViewChange }) {
  const [data, setData] = useState(null);
  const [library, setLibrary] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [savingTaskId, setSavingTaskId] = useState(null);
  const [edits, setEdits] = useState({});
  const [newTaskName, setNewTaskName] = useState("");
  const [addingCustom, setAddingCustom] = useState(false);
  const [pickedLibrarySteps, setPickedLibrarySteps] = useState([]);
  const [addingFromLibrary, setAddingFromLibrary] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [expandedId, setExpandedId] = useState(null);
  const [assignableUsers, setAssignableUsers] = useState([]);
  const [internalView, setInternalView] = useState("dashboard");
  const view = viewProp ?? internalView;
  const setView = onViewChange ?? setInternalView;
  const [libraryEdits, setLibraryEdits] = useState({});
  const [savingLibraryId, setSavingLibraryId] = useState(null);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const { data: gate3 } = await api.get(`/npd/requests/${requestId}/gate3`);
      setData(gate3);
      setEdits({});
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not load Gate 3."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    void loadLibrary();
    // "Assigned to" notification picker (2026-11-27) — reuses the same plain
    // users list Gate 2's picker uses; it isn't Gate-2-specific data.
    api.get("/npd/gate2/assignable-users").then(({ data }) => setAssignableUsers(Array.isArray(data) ? data : [])).catch(() => setAssignableUsers([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId]);

  // Loaded eagerly, not just when the Task Library tab is opened — it's a
  // standing tab now (2026-11-27), not a toggle, and the Launch Plan tab's
  // "already on this launch plan" check needs it too.
  const loadLibrary = async () => {
    try {
      const { data: rows } = await api.get("/npd/gate3/task-library");
      setLibrary(Array.isArray(rows) ? rows : []);
    } catch {
      setLibrary([]);
    }
  };

  const refreshRequestToo = async () => {
    try {
      const { data: req } = await api.get(`/npd/requests/${requestId}`);
      onRequestChanged?.(req);
    } catch {
      // non-fatal
    }
  };

  const setEdit = (taskId, field, value) => setEdits((prev) => ({ ...prev, [taskId]: { ...prev[taskId], [field]: value } }));
  const editValue = (task, field) => (edits[task.id] && Object.prototype.hasOwnProperty.call(edits[task.id], field) ? edits[task.id][field] : task[field] ?? "");

  const saveTask = async (taskId, body) => {
    setSavingTaskId(taskId);
    setError("");
    try {
      const { data: gate3 } = await api.put(`/npd/requests/${requestId}/gate3/tasks/${taskId}`, body);
      setData(gate3);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not save that task."));
      await load();
    } finally {
      setSavingTaskId(null);
    }
  };

  const deleteTask = async (task) => {
    if (!window.confirm(`Remove step ${task.step_number} (${task.task_name})? Any task that depends on it will show a dependency warning instead of breaking.`)) return;
    setSavingTaskId(task.id);
    setError("");
    try {
      const { data: gate3 } = await api.delete(`/npd/requests/${requestId}/gate3/tasks/${task.id}`);
      setData(gate3);
      setExpandedId((cur) => (cur === task.id ? null : cur));
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not delete that task."));
    } finally {
      setSavingTaskId(null);
    }
  };

  const addCustomTask = async () => {
    const task_name = newTaskName.trim();
    if (!task_name) return;
    setAddingCustom(true);
    setError("");
    try {
      const { data: gate3 } = await api.post(`/npd/requests/${requestId}/gate3/tasks`, { task_name });
      setData(gate3);
      setNewTaskName("");
      setExpandedId(gate3.tasks?.[gate3.tasks.length - 1]?.id ?? null);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not add that task."));
    } finally {
      setAddingCustom(false);
    }
  };

  const toggleLibraryStep = (step) =>
    setPickedLibrarySteps((prev) => (prev.includes(step) ? prev.filter((s) => s !== step) : [...prev, step]));

  // Inline Default Duration / Default Predecessor / Notes editing in the
  // Task Library tab (2026-11-27) — open to a Gate 3 Admin here, not just a
  // full NPD admin on the separate Manage Access page. Uses the new
  // non-admin-prefixed PUT /gate3/task-library/:id route, which enforces the
  // same 3-fields-only restriction server-side in updateTaskLibraryItem.
  const libraryEditValue = (item, field) =>
    libraryEdits[item.id] && Object.prototype.hasOwnProperty.call(libraryEdits[item.id], field) ? libraryEdits[item.id][field] : item[field] ?? "";
  const setLibraryEdit = (id, field, value) => setLibraryEdits((prev) => ({ ...prev, [id]: { ...prev[id], [field]: value } }));

  const saveLibraryItem = async (id, body) => {
    setSavingLibraryId(id);
    setError("");
    try {
      const { data: rows } = await api.put(`/npd/gate3/task-library/${id}`, body);
      setLibrary(Array.isArray(rows) ? rows : []);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not save that task library item."));
      await loadLibrary();
    } finally {
      setSavingLibraryId(null);
    }
  };

  const addFromLibrary = async () => {
    if (pickedLibrarySteps.length === 0) return;
    setAddingFromLibrary(true);
    setError("");
    try {
      const { data: gate3 } = await api.post(`/npd/requests/${requestId}/gate3/tasks/from-library`, { library_step_numbers: pickedLibrarySteps });
      setData(gate3);
      setPickedLibrarySteps([]);
      setView("plan"); // jump to Launch Plan so they can see what just landed
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not add those tasks from the library."));
    } finally {
      setAddingFromLibrary(false);
    }
  };

  const markComplete = async () => {
    if (!window.confirm("Mark this launch complete? The requester will get an email letting them know.")) return;
    setCompleting(true);
    setError("");
    try {
      const { data: gate3 } = await api.post(`/npd/requests/${requestId}/gate3/complete`);
      setData(gate3);
      window.dispatchEvent(new Event("agc-npd-changed"));
      await refreshRequestToo();
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not mark the launch complete."));
    } finally {
      setCompleting(false);
    }
  };

  const reopen = async () => {
    setCompleting(true);
    setError("");
    try {
      const { data: gate3 } = await api.post(`/npd/requests/${requestId}/gate3/reopen`);
      setData(gate3);
      window.dispatchEvent(new Event("agc-npd-changed"));
      await refreshRequestToo();
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not reopen the launch."));
    } finally {
      setCompleting(false);
    }
  };

  const departmentSuggestions = useMemo(() => {
    const used = (data?.tasks || []).map((t) => t.department).filter(Boolean);
    return [...new Set([...COMMON_DEPARTMENTS, ...used])];
  }, [data]);
  const ownerSuggestions = useMemo(() => [...new Set((data?.tasks || []).map((t) => t.owner_name).filter(Boolean))], [data]);

  const libraryAlreadyAddedSteps = useMemo(() => new Set((data?.tasks || []).map((t) => t.library_step_number).filter(Boolean)), [data]);

  const gantt = useMemo(() => {
    const all = data?.tasks || [];
    const dated = all.filter((t) => t.planned_start && t.planned_end);
    if (dated.length === 0) return null;

    const todayStr = new Date().toISOString().slice(0, 10);
    const times = [];
    dated.forEach((t) => {
      times.push(gate3UtcTime(t.planned_start), gate3UtcTime(t.planned_end));
      if (t.actual_start) times.push(gate3UtcTime(t.actual_start));
      if (t.actual_end) times.push(gate3UtcTime(t.actual_end));
      if (t.forecast_end) times.push(gate3UtcTime(t.forecast_end));
    });
    times.push(gate3UtcTime(todayStr));
    const min = Math.min(...times);
    const max = Math.max(...times) + GATE3_GANTT_DAY_MS; // end-of-day inclusive
    const totalMs = Math.max(max - min, GATE3_GANTT_DAY_MS);
    const pctAt = (ms) => ((ms - min) / totalMs) * 100;
    const spanPct = (startIso, endIso) => {
      const left = pctAt(gate3UtcTime(startIso));
      const width = Math.max(pctAt(gate3UtcTime(endIso) + GATE3_GANTT_DAY_MS) - left, 0.6);
      return { left, width };
    };

    const rows = dated.map((t) => {
      const plannedBar = spanPct(t.planned_start, t.planned_end);
      const [ovStart, ovEnd] = gate3OverlaySpan(t, todayStr);
      const overlayBar = ovStart && ovEnd ? spanPct(ovStart, ovEnd) : null;
      const tailBar = t.status !== "On Hold" && t.forecast_end && t.forecast_end > t.planned_end ? spanPct(t.planned_end, t.forecast_end) : null;
      return { ...t, plannedBar, overlayBar, tailBar };
    });

    // Light weekend shading, same subtle cue the workbook's own grid uses —
    // skipped past ~13 months of chart width so a multi-year launch doesn't
    // render hundreds of bands for no real benefit.
    const weekendBands = [];
    const totalDays = Math.round(totalMs / GATE3_GANTT_DAY_MS);
    if (totalDays <= 400) {
      for (let d = min; d < max; d += GATE3_GANTT_DAY_MS) {
        const dow = new Date(d).getUTCDay();
        if (dow === 0 || dow === 6) weekendBands.push({ left: pctAt(d), width: pctAt(d + GATE3_GANTT_DAY_MS) - pctAt(d) });
      }
    }

    // One tick per calendar month covered by the chart, so the bars always
    // sit against a labeled date axis instead of floating with no scale.
    const monthTicks = [];
    const startD = new Date(min);
    let ty = startD.getUTCFullYear();
    let tm = startD.getUTCMonth();
    for (let i = 0; i < 60; i++) {
      const tickMs = Date.UTC(ty, tm, 1);
      if (tickMs > max) break;
      monthTicks.push({
        pct: pctAt(Math.max(tickMs, min)),
        label: `${GATE3_MONTH_ABBR[tm]} ${ty}`,
      });
      tm += 1;
      if (tm > 11) {
        tm = 0;
        ty += 1;
      }
    }

    const dateLabel = (ms) => gate3FmtDate(new Date(ms).toISOString().slice(0, 10));

    // Minimum pixel width for the Timeline column, sized to the number of
    // month labels it has to show (2026-12-14 fix — with a fixed 220px
    // floor, a chart covering several months squeezed every tick into that
    // same narrow strip and neighboring month labels ("SEP 2026"/"OCT 2026")
    // overlapped into unreadable text). ~110px per month tick is comfortably
    // more than the widest label ("SEP 2026" etc.) ever needs.
    const timelineMinPx = Math.max(220, monthTicks.length * 110);

    return {
      rows,
      weekendBands,
      monthTicks,
      timelineMinPx,
      todayPct: pctAt(gate3UtcTime(todayStr)),
      rangeStartLabel: dateLabel(min),
      rangeEndLabel: dateLabel(max - GATE3_GANTT_DAY_MS),
      undatedCount: all.length - dated.length,
    };
  }, [data]);

  if (loading) {
    return (
      <section className="card flex items-center gap-3 p-6">
        <span className="h-2 w-2 animate-pulse rounded-full bg-[#0B3EAF] dark:bg-[#A7D344]" />
        <span className="h-2 w-2 animate-pulse rounded-full bg-[#A7D344] [animation-delay:150ms]" />
        <span className="h-2 w-2 animate-pulse rounded-full bg-[#0B3EAF] [animation-delay:300ms] dark:bg-[#A7D344]" />
        <p className="text-sm font-medium text-slate-600 dark:text-slate-300">Loading Gate 3…</p>
      </section>
    );
  }

  if (error && !data) {
    return (
      <section className="card p-4 sm:p-6">
        <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">{error}</div>
      </section>
    );
  }
  if (!data) return null;

  if (data.locked) {
    return (
      <section className="card no-title-underline overflow-hidden p-0">
        <NpdPanelHeader title="Gate 3 — Launch Execution Tracker" subtitle="Locked" />
        <div className="p-4 sm:p-6">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Gate 3 unlocks once this request's Gate 2 Action Tracker has been <strong>Approved</strong> by leadership. Submit it for
            Gate 2 sign-off on the Gate 2 tab first.
          </p>
        </div>
      </section>
    );
  }

  const s = data.summary || {};
  const isComplete = data.gate3_status === "completed";
  // is_gate3_admin (2026-11-27): full add/edit/delete/complete/reopen
  // control. A non-admin can still view every task, and edit the handful of
  // fields in NON_ADMIN_EDITABLE_FIELDS on a task whose own can_edit flag is
  // true (meaning it's assigned to them) — see canEditField below.
  const isAdmin = !!data.is_gate3_admin;
  const canEditField = (task, field) => isAdmin || (task.can_edit && NON_ADMIN_EDITABLE_FIELDS.has(field));
  const tiles = [
    ["Tasks", s.totalTasks ?? 0, "slate"],
    ["Complete", s.completeCount ?? 0, "emerald"],
    ["% Done", s.percentDone != null ? `${Math.round(s.percentDone * 100)}%` : "—", "blue"],
    ["In Progress", s.inProgressCount ?? 0, "sky"],
    ["Late Start", s.lateStartCount ?? 0, "amber"],
    ["Overdue", s.overdueCount ?? 0, "rose"],
    ["Max Delay (days)", s.maxDelayDays ?? 0, "rose"],
    ["Dependency Warnings", s.dependencyWarnings ?? 0, "amber"],
  ];

  return (
    <div className="space-y-4">
      {error ? (
        <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">{error}</div>
      ) : null}

      <section className="card no-title-underline overflow-hidden p-0">
        <NpdPanelHeader
          title="Gate 3 — Launch Execution Tracker"
          subtitle="Planned vs. actual dates per task, with status, delay, and dependency checks computed automatically."
          badge={
            isComplete ? (
              <span className="rounded-full bg-emerald-400 px-3 py-1 text-xs font-semibold text-emerald-950">✓ Launch Complete</span>
            ) : s.overallStatus ? (
              <span className={`rounded-full px-3 py-1 text-xs font-semibold ${npdGate3OverallStatusBadgeClass(s.overallStatus)}`}>{s.overallStatus}</span>
            ) : null
          }
        />

        <div className="p-4 pt-5 sm:p-6 sm:pt-6">
          {view === "dashboard" ? (
            <>
              <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {tiles.map(([label, value, accent]) => (
                  <NpdStatTile key={label} label={label} value={value} accent={accent} />
                ))}
              </div>

              <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
                <div><span className="text-slate-500 dark:text-slate-400">Plan Start: </span>{s.planStart || "—"}</div>
                <div><span className="text-slate-500 dark:text-slate-400">Plan End: </span>{s.planEnd || "—"}</div>
                <div><span className="text-slate-500 dark:text-slate-400">Forecast End: </span>{s.forecastEnd || "—"}</div>
              </div>
            </>
          ) : null}

          {view === "gantt" ? (
            gantt ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-white/[0.02] dark:text-slate-400">
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-4 rounded-full bg-slate-300 dark:bg-slate-600" />
                    Planned
                  </span>
                  {[
                    ["Not started", "#94A3B8"],
                    ["Late start", "#EA580C"],
                    ["In progress", "#2563EB"],
                    ["Overdue", "#DC2626"],
                    ["On hold", "#D97706"],
                    ["Complete", "#16A34A"],
                    ["Complete - late", "#0D9488"],
                  ].map(([label, color]) => (
                    <span key={label} className="flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />
                      {label}
                    </span>
                  ))}
                  <span className="flex items-center gap-1.5">
                    <span className="h-1 w-4 rounded-full bg-red-500" />
                    Days late
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="h-3 border-l-2 border-dashed border-[#0B3EAF] dark:border-[#A7D344]" />
                    Today
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <div
                    className="grid items-center gap-x-2"
                    style={{
                      gridTemplateColumns: `52px 108px minmax(170px,230px) 118px 52px 92px 92px 92px 92px 118px 72px 190px minmax(${gantt.timelineMinPx}px,1fr)`,
                      minWidth: `${1200 + gantt.timelineMinPx}px`,
                    }}
                  >
                    {/* ── Header row — the same Step#/Department/Task/Owner/Pred./Planned
                        Start/Planned End/Actual Start/Actual End/Status/Delay/Dependency
                        Check columns the workbook's own Gantt View sheet shows, plus a
                        Timeline column at the end standing in for its per-day cell grid. */}
                    {[
                      "#",
                      "Department",
                      "Task",
                      "Owner",
                      "Pred.",
                      "Planned Start",
                      "Planned End",
                      "Actual Start",
                      "Actual End",
                      "Status",
                      "Delay (d)",
                      "Dependency Check",
                    ].map((label, ci) => (
                      <div
                        key={label}
                        className="border-b border-slate-200 pb-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:border-slate-800 dark:text-slate-500"
                        style={{ gridColumn: ci + 1, gridRow: 1 }}
                      >
                        {label}
                      </div>
                    ))}
                    {/* 2026-12-14 rebuild — the earlier version positioned
                        each month label with `position: absolute`, which has
                        no built-in guard against two labels drawing on top of
                        each other; capping each one's width only reduced how
                        badly they overlapped. This renders the month ticks as
                        ordinary side-by-side flex boxes instead (each one's
                        width is its real share of the date range), which the
                        browser's own layout simply can't overlap — every
                        label sits in its own box with a dividing line before
                        it, calendar-header style. A month whose box is too
                        narrow for its full "MON YYYY" text truncates with an
                        ellipsis rather than spilling into its neighbor;
                        hover (title) always shows the full label. */}
                    <div className="flex h-5 border-b border-slate-200 pb-1.5 dark:border-slate-800" style={{ gridColumn: 13, gridRow: 1 }}>
                      {gantt.monthTicks.map((tick, i) => {
                        const nextPct = gantt.monthTicks[i + 1]?.pct ?? 100;
                        const widthPct = Math.max(nextPct - tick.pct, 0);
                        return (
                          <div
                            key={i}
                            className="shrink-0 truncate border-l border-slate-200 pl-1 text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:border-slate-800 dark:text-slate-500"
                            style={{ width: `${widthPct}%` }}
                            title={tick.label}
                          >
                            {tick.label}
                          </div>
                        );
                      })}
                    </div>

                    {/* Background layer (weekend shading + today line), placed in the same
                        grid column as every Timeline bar below it so it lines up exactly.
                        Explicit row/column on every cell from here down — this item spans
                        multiple rows, which would otherwise confuse CSS grid's
                        auto-placement of the plain cells that follow it. */}
                    <div className="relative" style={{ gridColumn: 13, gridRow: `2 / span ${gantt.rows.length}` }}>
                      {gantt.weekendBands.map((b, i) => (
                        <div
                          key={i}
                          className="absolute inset-y-0 bg-slate-100 dark:bg-white/[0.03]"
                          style={{ left: `${b.left}%`, width: `${b.width}%` }}
                        />
                      ))}
                      <div
                        className="absolute inset-y-0 border-l-2 border-dashed border-[#0B3EAF] dark:border-[#A7D344]"
                        style={{ left: `${gantt.todayPct}%` }}
                        title={`Today — ${gantt.rangeStartLabel} to ${gantt.rangeEndLabel} shown`}
                      />
                    </div>

                    {gantt.rows.map((t, i) => {
                      const r = i + 2;
                      const isWarning = typeof t.dependency_check === "string" && (t.dependency_check.startsWith("⚠") || t.dependency_check === "Pred. step not in this project");
                      const cell = "truncate border-b border-slate-100 py-1 text-xs text-slate-600 dark:border-white/5 dark:text-slate-300";
                      return (
                        <Fragment key={t.id}>
                          <div className={`${cell} font-mono text-slate-400 dark:text-slate-500`} style={{ gridColumn: 1, gridRow: r }}>
                            {t.step_number}
                          </div>
                          <div className={cell} title={t.department || ""} style={{ gridColumn: 2, gridRow: r }}>
                            {t.department || "—"}
                          </div>
                          <div className={`${cell} font-medium text-slate-800 dark:text-slate-100`} title={t.task_name} style={{ gridColumn: 3, gridRow: r }}>
                            {t.task_name}
                          </div>
                          <div className={cell} title={t.owner_name || ""} style={{ gridColumn: 4, gridRow: r }}>
                            {t.owner_name || "—"}
                          </div>
                          <div className={cell} style={{ gridColumn: 5, gridRow: r }}>
                            {t.predecessor_step != null ? t.predecessor_step : "—"}
                          </div>
                          <div className={cell} style={{ gridColumn: 6, gridRow: r }}>
                            {gate3FmtDate(t.planned_start)}
                          </div>
                          <div className={cell} style={{ gridColumn: 7, gridRow: r }}>
                            {gate3FmtDate(t.planned_end)}
                          </div>
                          <div className={cell} style={{ gridColumn: 8, gridRow: r }}>
                            {gate3FmtDate(t.actual_start)}
                          </div>
                          <div className={cell} style={{ gridColumn: 9, gridRow: r }}>
                            {gate3FmtDate(t.actual_end)}
                          </div>
                          <div className="border-b border-slate-100 py-1 dark:border-white/5" style={{ gridColumn: 10, gridRow: r }}>
                            <span className={`inline-block truncate rounded-full px-2 py-0.5 text-[10px] font-semibold ${npdGate3TaskStatusBadgeClass(t.status)}`}>
                              {t.status}
                            </span>
                          </div>
                          <div
                            className={`border-b border-slate-100 py-1 text-xs font-semibold dark:border-white/5 ${
                              t.delay_days > 0 ? "text-red-600 dark:text-red-400" : "text-slate-400 dark:text-slate-500"
                            }`}
                            style={{ gridColumn: 11, gridRow: r }}
                          >
                            {t.delay_days > 0 ? `+${t.delay_days}` : t.delay_days === 0 ? "0" : "—"}
                          </div>
                          <div
                            className={`truncate border-b border-slate-100 py-1 text-xs dark:border-white/5 ${
                              isWarning ? "font-semibold text-amber-600 dark:text-amber-400" : "text-slate-500 dark:text-slate-400"
                            }`}
                            title={t.dependency_check || ""}
                            style={{ gridColumn: 12, gridRow: r }}
                          >
                            {t.dependency_check || "—"}
                          </div>

                          <div className="relative h-6 border-b border-slate-100 dark:border-white/5" style={{ gridColumn: 13, gridRow: r }}>
                            <div
                              className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-slate-200 dark:bg-slate-700"
                              style={{ left: `${t.plannedBar.left}%`, width: `${t.plannedBar.width}%` }}
                            />
                            {t.overlayBar ? (
                              <div
                                className="absolute top-1/2 h-3.5 -translate-y-1/2 rounded-full shadow-sm"
                                style={{ left: `${t.overlayBar.left}%`, width: `${t.overlayBar.width}%`, backgroundColor: npdGate3TaskBarColor(t.status) }}
                                title={`${t.task_name} — ${t.status} (planned ${t.planned_start} → ${t.planned_end})`}
                              />
                            ) : null}
                            {t.tailBar ? (
                              <div
                                className="absolute top-[calc(50%+9px)] h-1 rounded-full bg-red-500"
                                style={{ left: `${t.tailBar.left}%`, width: `${t.tailBar.width}%` }}
                                title={`${t.delay_days} day${t.delay_days === 1 ? "" : "s"} late`}
                              />
                            ) : null}
                          </div>
                        </Fragment>
                      );
                    })}
                  </div>

                  <div
                    className="mt-1 flex justify-end gap-3 text-[10px] text-slate-400 dark:text-slate-500"
                    style={{ minWidth: `${1200 + gantt.timelineMinPx}px` }}
                  >
                    <span>Chart: {gantt.rangeStartLabel} → {gantt.rangeEndLabel}</span>
                  </div>
                </div>

                {gantt.undatedCount > 0 ? (
                  <p className="text-xs italic text-slate-400">
                    {gantt.undatedCount} task{gantt.undatedCount === 1 ? "" : "s"} without both a planned start and end date aren't shown here.
                  </p>
                ) : null}
              </div>
            ) : (
              <NpdEmptyState
                title="Nothing to chart yet"
                subtitle="Add planned start and end dates to tasks in the Launch Plan tab to see them here."
              />
            )
          ) : null}

          {view === "plan" ? (
          <>
          <p className="mb-4 text-sm text-slate-500 dark:text-slate-400">
            {isAdmin
              ? "As a Gate 3 Admin, you can add tasks from the library, add a custom task, or edit any field. Status, delay, and dependency checks update automatically from the planned/actual dates you enter."
              : "You can view every task here. A task assigned to you can be updated (status override, planned/actual dates, notes, owner) — everything else is managed by a Gate 3 Admin."}
          </p>

          {(data.tasks || []).length === 0 ? (
            <NpdEmptyState title="No tasks on this launch plan yet" subtitle="Add some from the Task Library tab or add a custom one below." />
          ) : (
            <div className="space-y-2">
              {(data.tasks || []).map((task) => {
                const otherTasks = (data.tasks || []).filter((t) => t.id !== task.id);
                const isOpen = expandedId === task.id;
                const isWarning = task.dependency_check && (String(task.dependency_check).startsWith("⚠") || task.dependency_check === "Pred. step not in this project");

                return (
                  <div
                    key={task.id}
                    className={`overflow-hidden rounded-xl border-l-4 border border-slate-200 bg-white shadow-sm transition dark:border-slate-700 dark:bg-[#141414] ${npdGate3TaskAccentClass(
                      task.status
                    )}`}
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedId(isOpen ? null : task.id)}
                      className="flex w-full flex-wrap items-center gap-2 px-3 py-2.5 text-left transition hover:bg-slate-50 dark:hover:bg-white/5 sm:flex-nowrap"
                    >
                      <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        Step {task.step_number}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900 dark:text-white" title={task.task_name}>
                        {task.task_name}
                      </span>
                      {task.department ? (
                        <span className="hidden shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300 sm:inline">
                          {task.department}
                        </span>
                      ) : null}
                      <NpdAvatarChip name={task.owner_name} />
                      {task.delay_days > 0 ? (
                        <span className="hidden shrink-0 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-red-800 dark:bg-red-900/40 dark:text-red-200 sm:inline">
                          +{task.delay_days}d
                        </span>
                      ) : null}
                      {isWarning ? <span className="shrink-0 text-amber-600 dark:text-amber-300" title={task.dependency_check}>⚠</span> : null}
                      <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${npdGate3TaskStatusBadgeClass(task.status)}`}>{task.status}</span>
                      <NpdChevron open={isOpen} />
                    </button>

                    {isOpen ? (
                      <div className="border-t border-slate-100 px-3 py-3 dark:border-white/10">
                        {isAdmin ? (
                          <div className="mb-2 flex justify-end">
                            <button
                              type="button"
                              onClick={() => deleteTask(task)}
                              disabled={savingTaskId === task.id}
                              className="text-xs font-semibold text-red-600 hover:underline disabled:opacity-50 dark:text-red-400"
                            >
                              Remove task
                            </button>
                          </div>
                        ) : null}

                        <label className="mb-2 block text-xs">
                          <span className="mb-1 block text-slate-500 dark:text-slate-400">Task</span>
                          <input
                            type="text"
                            className={FIELD + " w-full disabled:opacity-60"}
                            value={editValue(task, "task_name")}
                            disabled={!canEditField(task, "task_name")}
                            onChange={(e) => setEdit(task.id, "task_name", e.target.value)}
                            onBlur={(e) => e.target.value.trim() && saveTask(task.id, { task_name: e.target.value.trim() })}
                          />
                        </label>

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                          <label className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">Department</span>
                            <input
                              list={`gate3-departments-${requestId}`}
                              type="text"
                              className={FIELD + " w-full disabled:opacity-60"}
                              value={editValue(task, "department")}
                              disabled={!canEditField(task, "department")}
                              onChange={(e) => setEdit(task.id, "department", e.target.value)}
                              onBlur={(e) => saveTask(task.id, { department: e.target.value })}
                            />
                          </label>
                          <label className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">Owner</span>
                            <input
                              list={`gate3-owners-${requestId}`}
                              type="text"
                              className={FIELD + " w-full disabled:opacity-60"}
                              placeholder="Who's doing this?"
                              value={editValue(task, "owner_name")}
                              disabled={!canEditField(task, "owner_name")}
                              onChange={(e) => setEdit(task.id, "owner_name", e.target.value)}
                              onBlur={(e) => saveTask(task.id, { owner_name: e.target.value })}
                            />
                          </label>
                          <label className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400" title="Optional — separate from Owner above. This person gets an email (and a dashboard badge) notification for this task.">
                              Assigned to (notify)
                            </span>
                            <select
                              className={FIELD + " w-full disabled:opacity-60"}
                              value={task.assigned_user_id ?? ""}
                              disabled={!canEditField(task, "assigned_user_id")}
                              onChange={(e) => saveTask(task.id, { assigned_user_id: e.target.value ? Number(e.target.value) : null })}
                            >
                              <option value="">Unassigned</option>
                              {assignableUsers.map((u) => (
                                <option key={u.id} value={u.id}>{u.name}</option>
                              ))}
                            </select>
                          </label>
                          <label className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">Predecessor</span>
                            <select
                              className={FIELD + " w-full disabled:opacity-60"}
                              value={task.predecessor_step ?? ""}
                              disabled={!canEditField(task, "predecessor_step")}
                              onChange={(e) => saveTask(task.id, { predecessor_step: e.target.value ? Number(e.target.value) : null })}
                            >
                              <option value="">— none —</option>
                              {otherTasks.map((t) => (
                                <option key={t.id} value={t.step_number}>Step {t.step_number} — {t.task_name.slice(0, 50)}</option>
                              ))}
                            </select>
                          </label>
                        </div>

                        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-4">
                          <label className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">Planned start</span>
                            <input
                              type="date"
                              className={FIELD + " w-full disabled:opacity-60"}
                              value={editValue(task, "planned_start")}
                              disabled={!canEditField(task, "planned_start")}
                              onChange={(e) => setEdit(task.id, "planned_start", e.target.value)}
                              onBlur={(e) => saveTask(task.id, { planned_start: e.target.value || null })}
                            />
                          </label>
                          <label className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">
                              Planned end {task.plan_days ? `(${task.plan_days}d)` : ""}
                            </span>
                            <input
                              type="date"
                              className={FIELD + " w-full disabled:opacity-60"}
                              value={editValue(task, "planned_end")}
                              disabled={!canEditField(task, "planned_end")}
                              onChange={(e) => setEdit(task.id, "planned_end", e.target.value)}
                              onBlur={(e) => saveTask(task.id, { planned_end: e.target.value || null })}
                            />
                          </label>
                          <label className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">Actual start</span>
                            <input
                              type="date"
                              className={FIELD + " w-full disabled:opacity-60"}
                              value={editValue(task, "actual_start")}
                              disabled={!canEditField(task, "actual_start")}
                              onChange={(e) => setEdit(task.id, "actual_start", e.target.value)}
                              onBlur={(e) => saveTask(task.id, { actual_start: e.target.value || null })}
                            />
                          </label>
                          <label className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">Actual end</span>
                            <input
                              type="date"
                              className={FIELD + " w-full disabled:opacity-60"}
                              value={editValue(task, "actual_end")}
                              disabled={!canEditField(task, "actual_end")}
                              onChange={(e) => setEdit(task.id, "actual_end", e.target.value)}
                              onBlur={(e) => saveTask(task.id, { actual_end: e.target.value || null })}
                            />
                          </label>
                        </div>

                        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <label className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">Status override</span>
                            <select
                              className={FIELD + " w-full disabled:opacity-60"}
                              value={task.status_override || ""}
                              disabled={!canEditField(task, "status_override")}
                              onChange={(e) => saveTask(task.id, { status_override: e.target.value || null })}
                            >
                              {NPD_GATE3_STATUS_OVERRIDE_OPTIONS.map((o) => (
                                <option key={o.value} value={o.value}>{o.label}</option>
                              ))}
                            </select>
                          </label>
                          <div className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">Delay (days)</span>
                            <div className="px-2 py-1.5">{task.delay_days ?? "—"}</div>
                          </div>
                          <div className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">Forecast end</span>
                            <div className="px-2 py-1.5">{task.forecast_end || "—"}</div>
                          </div>
                        </div>

                        {task.dependency_check ? (
                          <p className={`mt-2 text-xs ${isWarning ? "font-semibold text-amber-700 dark:text-amber-300" : "text-slate-500 dark:text-slate-400"}`}>
                            {task.dependency_check}
                          </p>
                        ) : null}

                        <label className="mt-2 block text-xs">
                          <span className="mb-1 block text-slate-500 dark:text-slate-400">Notes</span>
                          <input
                            type="text"
                            className={FIELD + " w-full disabled:opacity-60"}
                            value={editValue(task, "notes")}
                            disabled={!canEditField(task, "notes")}
                            onChange={(e) => setEdit(task.id, "notes", e.target.value)}
                            onBlur={(e) => saveTask(task.id, { notes: e.target.value })}
                          />
                        </label>

                        {savingTaskId === task.id ? <p className="mt-1 text-xs text-slate-400">Saving…</p> : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}

          <datalist id={`gate3-departments-${requestId}`}>
            {departmentSuggestions.map((d) => <option key={d} value={d} />)}
          </datalist>
          <datalist id={`gate3-owners-${requestId}`}>
            {ownerSuggestions.map((o) => <option key={o} value={o} />)}
          </datalist>

          {isAdmin ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
              <input
                type="text"
                className={FIELD + " flex-1"}
                placeholder="Add a custom task…"
                value={newTaskName}
                onChange={(e) => setNewTaskName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addCustomTask()}
              />
              <button
                type="button"
                disabled={addingCustom || !newTaskName.trim()}
                onClick={addCustomTask}
                className="btn-primary"
              >
                {addingCustom ? "Adding…" : "+ Add Task"}
              </button>
              <button
                type="button"
                onClick={() => setView("library")}
                className="btn-outline"
              >
                Browse Task Library →
              </button>
            </div>
          ) : null}
          </>
          ) : null}

          {view === "library" ? (
            <div>
              <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
                The master picklist of standard launch tasks — the same list every project picks from. Editing or removing an
                item here never changes a task already added to any launch plan.
                {isAdmin
                  ? " Select any below to add them to this launch plan, or edit Default Duration, Default Predecessor, and Notes directly."
                  : " Adding from this list, and editing it, is managed by a Gate 3 Admin."}
              </p>
              {library.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-slate-400">Loading the task library…</p>
              ) : (
                <>
                  <div className="mb-3 max-h-[28rem] space-y-1 overflow-y-auto">
                    {library.map((item) => {
                      const alreadyAdded = libraryAlreadyAddedSteps.has(item.step_number);
                      return (
                        <div
                          key={item.id}
                          className={`flex items-start gap-2 rounded-lg border px-2 py-1.5 text-xs dark:border-slate-800 ${alreadyAdded ? "opacity-50" : ""}`}
                        >
                          {isAdmin ? (
                            <input
                              type="checkbox"
                              className="mt-1 shrink-0"
                              checked={pickedLibrarySteps.includes(item.step_number)}
                              disabled={alreadyAdded}
                              onChange={() => toggleLibraryStep(item.step_number)}
                            />
                          ) : null}
                          <div className="min-w-0 flex-1">
                            <div>
                              <span className="font-mono font-semibold text-slate-500 dark:text-slate-400">#{item.step_number}</span>{" "}
                              <span className="font-semibold">{item.department}</span> — {item.task_name}
                              {alreadyAdded ? " · already on this launch plan" : ""}
                            </div>
                            {isAdmin ? (
                              <div className="mt-1.5 grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                                <label className="flex items-center gap-1.5">
                                  <span className="shrink-0 text-slate-400">Duration (d)</span>
                                  <input
                                    type="number"
                                    min="0"
                                    className={FIELD + " w-full"}
                                    value={libraryEditValue(item, "default_duration_days")}
                                    onChange={(e) => setLibraryEdit(item.id, "default_duration_days", e.target.value)}
                                    onBlur={(e) => saveLibraryItem(item.id, { default_duration_days: e.target.value === "" ? null : Number(e.target.value) })}
                                  />
                                </label>
                                <label className="flex items-center gap-1.5">
                                  <span className="shrink-0 text-slate-400">Pred. step #</span>
                                  <input
                                    type="number"
                                    min="1"
                                    className={FIELD + " w-full"}
                                    value={libraryEditValue(item, "default_predecessor_step")}
                                    onChange={(e) => setLibraryEdit(item.id, "default_predecessor_step", e.target.value)}
                                    onBlur={(e) => saveLibraryItem(item.id, { default_predecessor_step: e.target.value === "" ? null : Number(e.target.value) })}
                                  />
                                </label>
                                <label className="flex items-center gap-1.5">
                                  <span className="shrink-0 text-slate-400">Notes</span>
                                  <input
                                    type="text"
                                    className={FIELD + " w-full"}
                                    value={libraryEditValue(item, "notes")}
                                    onChange={(e) => setLibraryEdit(item.id, "notes", e.target.value)}
                                    onBlur={(e) => saveLibraryItem(item.id, { notes: e.target.value })}
                                  />
                                </label>
                              </div>
                            ) : (
                              <div className="mt-0.5 text-slate-500 dark:text-slate-400">
                                {item.default_duration_days ? `${item.default_duration_days}d` : "—"}
                                {item.default_predecessor_step ? ` · depends on step ${item.default_predecessor_step}` : ""}
                                {item.notes ? <span className="block text-slate-400">{item.notes}</span> : null}
                              </div>
                            )}
                            {savingLibraryId === item.id ? <p className="mt-1 text-[10px] text-slate-400">Saving…</p> : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {isAdmin ? (
                    <button
                      type="button"
                      disabled={addingFromLibrary || pickedLibrarySteps.length === 0}
                      onClick={addFromLibrary}
                      className="btn-primary"
                    >
                      {addingFromLibrary ? "Adding…" : `Add ${pickedLibrarySteps.length || ""} selected to Launch Plan`}
                    </button>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </div>
      </section>

      <section className="card p-4 sm:p-6">
        <h2 className="mb-1 text-lg font-semibold text-[#000000] dark:text-white">Launch Sign-Off</h2>
        {isComplete ? (
          <>
            <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
              This launch was marked complete{data.gate3_completed_at ? ` on ${new Date(data.gate3_completed_at).toLocaleDateString()}` : ""}
              {data.gate3_completed_by_name ? ` by ${data.gate3_completed_by_name}` : ""}.
            </p>
            {isAdmin ? (
              <button
                type="button"
                disabled={completing}
                onClick={reopen}
                className="rounded-full border-2 border-amber-400 px-4 py-2 text-sm font-semibold text-amber-700 hover:bg-amber-50 disabled:opacity-60 dark:border-amber-700 dark:text-amber-300"
              >
                {completing ? "Reopening…" : "Reopen launch"}
              </button>
            ) : (
              <p className="text-sm italic text-slate-500 dark:text-slate-400">Only a Gate 3 Admin can reopen it.</p>
            )}
          </>
        ) : (data.tasks || []).length === 0 ? (
          <p className="text-sm italic text-slate-500 dark:text-slate-400">Add at least one task above before this can be marked complete.</p>
        ) : !data.allCompleted ? (
          <p className="text-sm italic text-slate-500 dark:text-slate-400">All tasks above must be Complete before the launch can be marked complete.</p>
        ) : !isAdmin ? (
          <p className="text-sm italic text-slate-500 dark:text-slate-400">Every task on this launch plan is Complete — only a Gate 3 Admin can mark it closed out.</p>
        ) : (
          <div>
            <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">Every task on this launch plan is Complete — this request is ready to close out.</p>
            <button
              type="button"
              disabled={completing}
              onClick={markComplete}
              className="btn-success"
            >
              {completing ? "Marking complete…" : "✓ Mark Launch Complete"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
