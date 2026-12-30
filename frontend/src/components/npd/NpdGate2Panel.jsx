import { useEffect, useMemo, useState } from "react";
import api, { postNpdAttachment } from "../../services/api";
import { friendlyErrorMessage } from "../../services/friendlyError";
import { useAuth } from "../../context/AuthContext";
import {
  NPD_GATE2_TASK_STATUS_OPTIONS,
  NPD_GATE2_TASK_PRIORITY_OPTIONS,
  NPD_GATE2_DECISION_OPTIONS,
  npdGate2TaskStatusBadgeClass,
  npdGate2TaskPriorityBadgeClass,
  npdGate2TaskAccentClass,
  npdGate2TaskBarColor,
  npdGate2DecisionBadge,
} from "../../constants/npd";
import { NpdStatTile, NpdAvatarChip, NpdPanelHeader, NpdEmptyState, NpdChevron } from "./npdUi";

const FIELD = "rounded border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900";
const COMMON_DEPARTMENTS = ["Planning", "Production", "Finance", "Sales", "FSQA", "Packaging / Supply Chain", "Logistics", "Regulatory", "Quality"];
// Mirrors NON_ADMIN_EDITABLE_FIELDS in npdGate2.service.js exactly — fields a
// non-admin assignee can still change on a task they're the Owner of.
// Everything else (title, department, priority, is_milestone, Owner itself,
// dependencies) is admin-only, same as adding/removing a task entirely.
// "owner_name" dropped 2026-11-29 — Owner is now the same admin-only
// real-user field as assigned_user_id (see NpdGate2Panel's Owner select
// below and the merge comment in npdGate2.service.js).
const NON_ADMIN_EDITABLE_FIELDS = new Set(["status", "start_date", "end_date", "progress_percent", "notes"]);

// Gate 2 — Action Tracker. Lives as its own tab on the request detail page,
// fetched/managed independently of the `request` object the other tabs
// share (tasks live in their own table, not on npd_requests itself — see
// GET/POST/PUT/DELETE /npd/requests/:id/gate2*). Any number of tasks, each
// with a free-text owner/department, status, priority, dates, progress %, a
// dependency on other tasks (enforced server-side: a task can't move to In
// Progress/Completed while a task it depends on isn't Completed), and a
// milestone flag — plus a simple Gantt-style timeline, mirroring the source
// workbook's "Gantt View" tab. The final leadership sign-off section uses
// the same Approve/Conditional Approval/Rework/Hold/Reject vocabulary and
// reused SLT roster as Gate 1, gated on "every active task Completed".
//
// 2026-11-24: task rows redesigned as collapsible cards (status-colored left
// accent, owner avatar, badges summarized on one line; click to expand the
// full edit grid) and stat tiles switched to the colored-ring style used
// elsewhere in the app, as part of a module-wide visual/UX pass — no change
// to any handler or endpoint below, purely presentational.
export default function NpdGate2Panel({ requestId, onRequestChanged }) {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [savingTaskId, setSavingTaskId] = useState(null);
  const [edits, setEdits] = useState({}); // taskId -> local field overrides
  const [newTitle, setNewTitle] = useState("");
  const [addingTask, setAddingTask] = useState(false);
  const [sltOptions, setSltOptions] = useState([]);
  const [assignableUsers, setAssignableUsers] = useState([]);
  const [pickedApprovers, setPickedApprovers] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [decidingBusy, setDecidingBusy] = useState(false);
  const [expandedId, setExpandedId] = useState(null);
  const [uploadingTaskId, setUploadingTaskId] = useState(null);
  const [costDecisionBusyId, setCostDecisionBusyId] = useState(null);
  const [rejectReasons, setRejectReasons] = useState({}); // taskId -> reason text

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const { data: gate2 } = await api.get(`/npd/requests/${requestId}/gate2`);
      setData(gate2);
      setEdits({});
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not load Gate 2."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    api.get("/npd/slt-users").then(({ data }) => setSltOptions(Array.isArray(data) ? data : [])).catch(() => setSltOptions([]));
    // Owner picker (2026-11-24; became the sole Owner field 2026-11-29) — the
    // real-user list a Gate 2 Admin picks each task's Owner from.
    api.get("/npd/gate2/assignable-users").then(({ data }) => setAssignableUsers(Array.isArray(data) ? data : [])).catch(() => setAssignableUsers([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId]);

  const refreshRequestToo = async () => {
    try {
      const { data: req } = await api.get(`/npd/requests/${requestId}`);
      onRequestChanged?.(req);
    } catch {
      // non-fatal — the Gate 2 panel's own state already has what it needs
    }
  };

  const setEdit = (taskId, field, value) => setEdits((prev) => ({ ...prev, [taskId]: { ...prev[taskId], [field]: value } }));
  const editValue = (task, field) => (edits[task.id] && Object.prototype.hasOwnProperty.call(edits[task.id], field) ? edits[task.id][field] : task[field] ?? "");

  const saveTask = async (taskId, body) => {
    setSavingTaskId(taskId);
    setError("");
    try {
      const { data: gate2 } = await api.put(`/npd/requests/${requestId}/gate2/tasks/${taskId}`, body);
      setData(gate2);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not save that task."));
      await load(); // the field may have snapped back (e.g. a blocked status change) — reload to show the real state
    } finally {
      setSavingTaskId(null);
    }
  };

  const saveDependencies = async (taskId, dependsOnTaskIds) => {
    setSavingTaskId(taskId);
    setError("");
    try {
      const { data: gate2 } = await api.put(`/npd/requests/${requestId}/gate2/tasks/${taskId}/dependencies`, { depends_on_task_ids: dependsOnTaskIds });
      setData(gate2);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not update that task's dependencies."));
    } finally {
      setSavingTaskId(null);
    }
  };

  const addTask = async () => {
    const title = newTitle.trim();
    if (!title) return;
    setAddingTask(true);
    setError("");
    try {
      const { data: gate2 } = await api.post(`/npd/requests/${requestId}/gate2/tasks`, { title });
      setData(gate2);
      setNewTitle("");
      setExpandedId(gate2.tasks?.[gate2.tasks.length - 1]?.id ?? null);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not add that task."));
    } finally {
      setAddingTask(false);
    }
  };

  const deleteTask = async (task) => {
    if (!window.confirm(`Remove task ${task.task_code} (${task.title})? Any other task depending on it will be unblocked.`)) return;
    setSavingTaskId(task.id);
    setError("");
    try {
      const { data: gate2 } = await api.delete(`/npd/requests/${requestId}/gate2/tasks/${task.id}`);
      setData(gate2);
      setExpandedId((cur) => (cur === task.id ? null : cur));
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not delete that task."));
    } finally {
      setSavingTaskId(null);
    }
  };

  // Per-task document uploads (2026-12-14) — mirrors DocumentsTab's upload
  // flow on the request detail page (same postNpdAttachment helper, same
  // two-step upload-then-record-metadata call), just scoped to one Gate 2
  // task instead of the whole request. Works the same whether the task is
  // a seeded template task or one added by hand.
  const uploadTaskAttachment = async (taskId, file) => {
    if (!file) return;
    setUploadingTaskId(taskId);
    setError("");
    try {
      const formData = new FormData();
      formData.append("file", file);
      const uploadData = await postNpdAttachment(formData);
      const { data: gate2 } = await api.post(`/npd/requests/${requestId}/gate2/tasks/${taskId}/attachments`, {
        file_name: uploadData.filename,
        original_name: uploadData.original_name || file.name,
        file_url: uploadData.file_url,
        file_type: file.type || null,
      });
      setData(gate2);
      window.dispatchEvent(new Event("agc-npd-changed"));
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not upload that file."));
    } finally {
      setUploadingTaskId(null);
    }
  };

  const removeTaskAttachment = async (taskId, attachmentId) => {
    if (!window.confirm("Remove this file?")) return;
    setUploadingTaskId(taskId);
    setError("");
    try {
      const { data: gate2 } = await api.delete(`/npd/requests/${requestId}/gate2/tasks/${taskId}/attachments/${attachmentId}`);
      setData(gate2);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not remove that file."));
    } finally {
      setUploadingTaskId(null);
    }
  };

  // Cost analysis (T-003) approval (2026-12-30) — Approve / Reject by a Cost
  // analysis approver. A rejection needs a reason; it reopens the task for
  // its Owner to upload a revised document.
  const decideCostAnalysis = async (task, decision) => {
    const comment = String(rejectReasons[task.id] || "").trim();
    if (decision === "reject" && !comment) {
      setError("Please give a reason for rejecting, so the owner knows what to change.");
      return;
    }
    if (decision === "approve" && !window.confirm(`Approve the cost analysis for ${task.task_code}? It will be marked Completed.`)) return;
    setCostDecisionBusyId(task.id);
    setError("");
    try {
      const { data: gate2 } = await api.post(`/npd/requests/${requestId}/gate2/tasks/${task.id}/cost-approval`, { decision, comment });
      setData(gate2);
      setRejectReasons((prev) => ({ ...prev, [task.id]: "" }));
      window.dispatchEvent(new Event("agc-npd-changed"));
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not record that decision."));
      await load();
    } finally {
      setCostDecisionBusyId(null);
    }
  };

  const toggleApprover = (id) =>
    setPickedApprovers((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const submitForReview = async () => {
    if (pickedApprovers.length === 0) return;
    setSubmitting(true);
    setError("");
    try {
      const { data: gate2 } = await api.post(`/npd/requests/${requestId}/gate2/submit-for-review`, {
        approver_user_ids: pickedApprovers,
      });
      setData(gate2);
      setPickedApprovers([]);
      window.dispatchEvent(new Event("agc-npd-changed"));
      await refreshRequestToo();
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not submit for Gate 2 review."));
    } finally {
      setSubmitting(false);
    }
  };

  const decide = async (decision) => {
    setDecidingBusy(true);
    setError("");
    try {
      const { data: gate2 } = await api.post(`/npd/requests/${requestId}/gate2/decision`, { decision });
      setData(gate2);
      window.dispatchEvent(new Event("agc-npd-changed"));
      await refreshRequestToo();
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not record that decision."));
    } finally {
      setDecidingBusy(false);
    }
  };

  const departmentSuggestions = useMemo(() => {
    const used = (data?.tasks || []).map((t) => t.department).filter(Boolean);
    return [...new Set([...COMMON_DEPARTMENTS, ...used])];
  }, [data]);

  const gantt = useMemo(() => {
    const tasks = (data?.tasks || []).filter((t) => t.start_date && t.end_date);
    if (tasks.length === 0) return null;
    const starts = tasks.map((t) => new Date(`${t.start_date}T00:00:00Z`).getTime());
    const ends = tasks.map((t) => new Date(`${t.end_date}T00:00:00Z`).getTime());
    const min = Math.min(...starts);
    const max = Math.max(...ends);
    // +1 day because each task's own width below treats its end date as
    // inclusive (end - start + 1 day) — the overall span has to include
    // that same extra day, or a task ending on the latest date in the
    // project computes a width that, added to its position, runs past
    // 100% and spills the bar outside its track (fixed 2026-11-24).
    const totalMs = Math.max(max - min + 86400000, 86400000); // at least 1 day wide
    return {
      tasks: tasks.map((t) => {
        const s = new Date(`${t.start_date}T00:00:00Z`).getTime();
        const e = new Date(`${t.end_date}T00:00:00Z`).getTime();
        const leftPct = ((s - min) / totalMs) * 100;
        const rawWidthPct = ((e - s + 86400000) / totalMs) * 100;
        // Belt-and-suspenders: even with the fix above, also hard-clamp so
        // left + width can never exceed 100%, however a future edge case
        // might compute it.
        const widthPct = Math.min(Math.max(rawWidthPct, 1.5), 100 - leftPct);
        return { ...t, leftPct, widthPct };
      }),
      undatedCount: (data?.tasks || []).length - tasks.length,
    };
  }, [data]);

  if (loading) {
    return (
      <section className="card flex items-center gap-3 p-6">
        <span className="h-2 w-2 animate-pulse rounded-full bg-[#0B3EAF] dark:bg-[#A7D344]" />
        <span className="h-2 w-2 animate-pulse rounded-full bg-[#A7D344] [animation-delay:150ms]" />
        <span className="h-2 w-2 animate-pulse rounded-full bg-[#0B3EAF] [animation-delay:300ms] dark:bg-[#A7D344]" />
        <p className="text-sm font-medium text-slate-600 dark:text-slate-300">Loading Gate 2…</p>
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
        <NpdPanelHeader title="Gate 2 — Action Tracker" subtitle="Locked" />
        <div className="p-4 sm:p-6">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Gate 2 unlocks once this request's Gate 1 scorecard has been <strong>Approved</strong> by SLT review. Submit it for SLT
            review on the Overview tab first.
          </p>
        </div>
      </section>
    );
  }

  const [decisionLabel, decisionBadgeClass] = npdGate2DecisionBadge(data.gate2_status);
  const myPendingApproval = (data.approvers || []).find((a) => !a.decided_at && Number(a.user_id) === Number(user?.id));
  const { totalTasks, completedCount, averageProgress } = data.summary || { totalTasks: 0, completedCount: 0, averageProgress: 0 };
  // is_gate2_admin (2026-11-27): full edit/manage control. A non-admin can
  // still view every task, and edit the handful of fields in
  // NON_ADMIN_EDITABLE_FIELDS on a task whose own can_edit flag is true
  // (meaning it's assigned to them) — see canEditField below.
  const isAdmin = !!data.is_gate2_admin;
  const canEditField = (task, field) => isAdmin || (task.can_edit && NON_ADMIN_EDITABLE_FIELDS.has(field));

  return (
    <div className="space-y-4">
      {error ? (
        <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">{error}</div>
      ) : null}

      <section className="card no-title-underline overflow-hidden p-0">
        <NpdPanelHeader
          title="Gate 2 — Action Tracker"
          subtitle="Any number of tasks, each with an owner, dates, and dependencies that are actually enforced."
          badge={<span className={`rounded-full px-3 py-1 text-xs font-semibold ${decisionBadgeClass}`}>{decisionLabel}</span>}
        />

        <div className="p-4 sm:p-6">
          <div className="mb-4 grid grid-cols-3 gap-3">
            <NpdStatTile label="Total Tasks" value={totalTasks} accent="slate" />
            <NpdStatTile label="Completed" value={completedCount} accent="emerald" />
            <NpdStatTile label="Avg. Progress" value={`${averageProgress}%`} accent="blue" />
          </div>

          <p className="mb-4 text-sm text-slate-500 dark:text-slate-400">
            {isAdmin
              ? "As a Gate 2 Admin, you can add, edit, reassign, or remove any task. A task depending on another can't move to In Progress or Completed until that other task is Completed — set dependencies inside a task's details."
              : "You can view every task here. A task you're the Owner of can be updated (status, dates, progress, notes) — everything else, including who the Owner is, is managed by a Gate 2 Admin."}
          </p>

          {(data.tasks || []).length === 0 ? (
            <NpdEmptyState title="No tasks on this project yet" subtitle="Add one below to get started." />
          ) : (
            <div className="space-y-2">
              {(data.tasks || []).map((task, taskIndex) => {
                const blockingCodes = (task.depends_on || []).filter((d) => d.status !== "completed").map((d) => d.task_code);
                // "Depends on" only ever offers tasks earlier in this list
                // (2026-11-24, per explicit request — no more hardcoded
                // dependencies; the user decides each task's dependencies by
                // hand, picking only from what's already come before it:
                // task 3 can see task 1–2, task 5 can see task 1–4, and so
                // on). data.tasks is already ordered by creation order, so
                // "earlier in the list" here means "created earlier."
                const priorTasks = (data.tasks || []).slice(0, taskIndex);
                const isOpen = expandedId === task.id;
                const statusLabel = NPD_GATE2_TASK_STATUS_OPTIONS.find((o) => o.value === task.status)?.label || task.status;
                const priorityLabel = NPD_GATE2_TASK_PRIORITY_OPTIONS.find((o) => o.value === task.priority)?.label || task.priority;
                const costPending = !!task.needs_cost_approval && task.approval_status === "pending";
                const costApprovalBadge = !task.needs_cost_approval
                  ? null
                  : task.approval_status === "pending"
                    ? ["Awaiting approval", "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"]
                    : task.approval_status === "approved"
                      ? ["Approved", "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"]
                      : task.approval_status === "rejected"
                        ? ["Sent back", "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200"]
                        : null;

                return (
                  <div
                    key={task.id}
                    className={`overflow-hidden rounded-xl border-l-4 border border-slate-200 bg-white shadow-sm transition dark:border-slate-700 dark:bg-[#141414] ${npdGate2TaskAccentClass(
                      task.status
                    )}`}
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedId(isOpen ? null : task.id)}
                      className="flex w-full flex-wrap items-center gap-2 px-3 py-2.5 text-left transition hover:bg-slate-50 dark:hover:bg-white/5 sm:flex-nowrap"
                    >
                      <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {task.task_code}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900 dark:text-white" title={task.title}>
                        {task.title}
                        {task.is_milestone ? <span className="ml-1.5 text-purple-600 dark:text-purple-300" title="Milestone">★</span> : null}
                      </span>
                      <NpdAvatarChip name={task.owner_name} />
                      <span className={`hidden shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold sm:inline ${npdGate2TaskPriorityBadgeClass(task.priority)}`}>
                        {priorityLabel}
                      </span>
                      {costApprovalBadge ? (
                        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${costApprovalBadge[1]}`}>
                          {costApprovalBadge[0]}
                        </span>
                      ) : null}
                      <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${npdGate2TaskStatusBadgeClass(task.status)}`}>
                        {statusLabel}
                      </span>
                      <span className="hidden shrink-0 text-xs tabular-nums text-slate-500 dark:text-slate-400 sm:inline">{task.progress_percent ?? 0}%</span>
                      <NpdChevron open={isOpen} />
                    </button>
                    {blockingCodes.length > 0 ? (
                      <p className="-mt-1 px-3 pb-2 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                        Blocked by {blockingCodes.join(", ")}
                      </p>
                    ) : null}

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
                          <span className="mb-1 block text-slate-500 dark:text-slate-400">Task description</span>
                          <input
                            type="text"
                            className={FIELD + " w-full disabled:opacity-60"}
                            value={editValue(task, "title")}
                            disabled={!canEditField(task, "title")}
                            onChange={(e) => setEdit(task.id, "title", e.target.value)}
                            onBlur={(e) => e.target.value.trim() && saveTask(task.id, { title: e.target.value.trim() })}
                          />
                        </label>

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                          <label className="text-xs">
                            <span
                              className="mb-1 block text-slate-500 dark:text-slate-400"
                              title="Who's responsible for this task. Only a Gate 2 Admin can set or change it — the person picked gets an email the moment they're made the Owner."
                            >
                              Owner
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
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">Department</span>
                            <input
                              list={`departments-${requestId}`}
                              type="text"
                              className={FIELD + " w-full disabled:opacity-60"}
                              value={editValue(task, "department")}
                              disabled={!canEditField(task, "department")}
                              onChange={(e) => setEdit(task.id, "department", e.target.value)}
                              onBlur={(e) => saveTask(task.id, { department: e.target.value })}
                            />
                          </label>
                          <label className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">Priority</span>
                            <select
                              className={FIELD + " w-full disabled:opacity-60"}
                              value={task.priority}
                              disabled={!canEditField(task, "priority")}
                              onChange={(e) => saveTask(task.id, { priority: e.target.value })}
                            >
                              {NPD_GATE2_TASK_PRIORITY_OPTIONS.map((o) => (
                                <option key={o.value} value={o.value}>{o.label}</option>
                              ))}
                            </select>
                          </label>
                          <label className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">
                              Status{blockingCodes.length > 0 ? ` (blocked by ${blockingCodes.join(", ")})` : ""}
                            </span>
                            <select
                              className={FIELD + " w-full disabled:opacity-60"}
                              value={task.status}
                              disabled={!canEditField(task, "status") || costPending}
                              onChange={(e) => saveTask(task.id, { status: e.target.value })}
                            >
                              {NPD_GATE2_TASK_STATUS_OPTIONS.map((o) => (
                                <option key={o.value} value={o.value}>{o.label}</option>
                              ))}
                            </select>
                          </label>
                        </div>

                        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-4">
                          <label className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">Start date</span>
                            <input
                              type="date"
                              className={FIELD + " w-full disabled:opacity-60"}
                              value={editValue(task, "start_date")}
                              disabled={!canEditField(task, "start_date")}
                              onChange={(e) => setEdit(task.id, "start_date", e.target.value)}
                              onBlur={(e) => saveTask(task.id, { start_date: e.target.value || null })}
                            />
                          </label>
                          <label className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">End date</span>
                            <input
                              type="date"
                              className={FIELD + " w-full disabled:opacity-60"}
                              value={editValue(task, "end_date")}
                              disabled={!canEditField(task, "end_date")}
                              onChange={(e) => setEdit(task.id, "end_date", e.target.value)}
                              onBlur={(e) => saveTask(task.id, { end_date: e.target.value || null })}
                            />
                          </label>
                          <label className="text-xs">
                            <span className="mb-1 block text-slate-500 dark:text-slate-400">
                              Progress {task.duration_days ? `(${task.duration_days}d)` : ""}
                            </span>
                            <div className="flex items-center gap-2">
                              <input
                                type="number"
                                min="0"
                                max="100"
                                className={FIELD + " w-full disabled:opacity-60"}
                                value={editValue(task, "progress_percent")}
                                disabled={!canEditField(task, "progress_percent") || costPending}
                                onChange={(e) => setEdit(task.id, "progress_percent", e.target.value)}
                                onBlur={(e) => saveTask(task.id, { progress_percent: Number(e.target.value) || 0 })}
                              />
                              <span className="text-slate-400">%</span>
                            </div>
                          </label>
                          <label className="flex items-end gap-1.5 text-xs">
                            <input
                              type="checkbox"
                              checked={!!task.is_milestone}
                              disabled={!canEditField(task, "is_milestone")}
                              onChange={(e) => saveTask(task.id, { is_milestone: e.target.checked })}
                            />
                            <span className="text-slate-500 dark:text-slate-400">Milestone</span>
                          </label>
                        </div>

                        <label className="mt-2 block text-xs">
                          <span className="mb-1 block text-slate-500 dark:text-slate-400">
                            Depends on{" "}
                            <span className="font-normal normal-case text-slate-400">
                              {isAdmin ? "(optional — pick any earlier task, or none)" : "(managed by a Gate 2 Admin)"}
                            </span>
                          </span>
                          {priorTasks.length === 0 ? (
                            <p className="rounded border border-dashed border-slate-300 px-3 py-2 text-slate-400 dark:border-slate-700">
                              No earlier tasks yet — this is the first task on the list, so there's nothing for it to depend on.
                            </p>
                          ) : (
                            // A plain checkbox list, not a native <select multiple> (2026-11-26 —
                            // a native multi-select needs Ctrl/Cmd-click or Shift-click to pick
                            // more than one option, which isn't obvious and read as "I can only
                            // select one task." A checkbox toggles with a single click, so
                            // multi-select is self-evident.
                            <div className={FIELD + " max-h-40 w-full space-y-1.5 overflow-y-auto"}>
                              {priorTasks.map((t) => {
                                const checked = (task.depends_on || []).some((d) => d.id === t.id);
                                return (
                                  <label key={t.id} className="flex items-start gap-2 text-xs">
                                    <input
                                      type="checkbox"
                                      className="mt-0.5 shrink-0"
                                      checked={checked}
                                      disabled={!isAdmin}
                                      onChange={(e) => {
                                        const current = (task.depends_on || []).map((d) => d.id);
                                        const next = e.target.checked
                                          ? [...current, t.id]
                                          : current.filter((id) => id !== t.id);
                                        saveDependencies(task.id, next);
                                      }}
                                    />
                                    <span>{t.task_code} — {t.title}</span>
                                  </label>
                                );
                              })}
                            </div>
                          )}
                        </label>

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

                        {task.needs_cost_approval ? (
                          <CostApprovalBox
                            task={task}
                            approvers={data.cost_approvers || []}
                            busy={costDecisionBusyId === task.id}
                            reason={rejectReasons[task.id] || ""}
                            onReasonChange={(v) => setRejectReasons((prev) => ({ ...prev, [task.id]: v }))}
                            onDecide={(decision) => decideCostAnalysis(task, decision)}
                          />
                        ) : null}

                        <div className="mt-3 border-t border-slate-100 pt-2.5 dark:border-white/10">
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Documents</span>
                            {costPending ? (
                              <span className="shrink-0 text-xs italic text-slate-400">Locked while waiting for approval</span>
                            ) : (
                            <label className="shrink-0 cursor-pointer text-xs font-semibold text-[#0B3EAF] hover:underline dark:text-[#A7D344]">
                              {uploadingTaskId === task.id
                                ? "Uploading…"
                                : task.needs_cost_approval && task.approval_status === "rejected"
                                  ? "+ Upload revised document"
                                  : "+ Upload document"}
                              <input
                                type="file"
                                className="hidden"
                                accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.csv,.txt,.jpg,.jpeg,.png,.gif,.webp"
                                disabled={uploadingTaskId === task.id}
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  e.target.value = "";
                                  if (file) uploadTaskAttachment(task.id, file);
                                }}
                              />
                            </label>
                            )}
                          </div>
                          {(task.attachments || []).length === 0 ? (
                            <p className="text-xs italic text-slate-400">No documents uploaded yet.</p>
                          ) : (
                            <ul className="space-y-1">
                              {task.attachments.map((a) => (
                                <li
                                  key={a.id}
                                  className="flex items-center justify-between gap-2 rounded border border-slate-200 px-2 py-1 text-xs dark:border-slate-800"
                                >
                                  <a
                                    href={a.file_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="min-w-0 flex-1 truncate font-medium text-[#0B3EAF] hover:underline dark:text-[#A7D344]"
                                    title={a.original_file_name}
                                  >
                                    {a.original_file_name}
                                  </a>
                                  <span className="shrink-0 text-slate-400">{a.uploaded_by_name}</span>
                                  {!costPending && (isAdmin || Number(a.uploaded_by) === Number(user?.id)) ? (
                                    <button
                                      type="button"
                                      onClick={() => removeTaskAttachment(task.id, a.id)}
                                      disabled={uploadingTaskId === task.id}
                                      className="shrink-0 font-semibold text-red-600 hover:underline disabled:opacity-50 dark:text-red-400"
                                    >
                                      Remove
                                    </button>
                                  ) : null}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>

                        {savingTaskId === task.id ? <p className="mt-1 text-xs text-slate-400">Saving…</p> : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}

          <datalist id={`departments-${requestId}`}>
            {departmentSuggestions.map((d) => <option key={d} value={d} />)}
          </datalist>

          {isAdmin ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
              <input
                type="text"
                className={FIELD + " flex-1"}
                placeholder="Add a task…"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addTask()}
              />
              <button
                type="button"
                disabled={addingTask || !newTitle.trim()}
                onClick={addTask}
                className="btn-primary"
              >
                {addingTask ? "Adding…" : "+ Add Task"}
              </button>
            </div>
          ) : null}
        </div>
      </section>

      {gantt ? (
        <section className="card p-4 sm:p-6">
          <h2 className="mb-3 text-lg font-semibold text-[#000000] dark:text-white">Timeline</h2>
          <div className="space-y-2">
            {gantt.tasks.map((t) => (
              <div key={t.id} className="flex items-center gap-2">
                <span className="w-16 shrink-0 font-mono text-xs text-slate-500 dark:text-slate-400">{t.task_code}</span>
                <div className="relative h-5 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <div
                    className="absolute top-0 h-5 rounded-full"
                    style={{ left: `${t.leftPct}%`, width: `${t.widthPct}%`, backgroundColor: npdGate2TaskBarColor(t.status) }}
                    title={`${t.title} (${t.start_date} → ${t.end_date})`}
                  />
                </div>
                <span className="w-28 shrink-0 truncate text-xs text-slate-500 dark:text-slate-400" title={t.title}>{t.title}</span>
              </div>
            ))}
          </div>
          {gantt.undatedCount > 0 ? (
            <p className="mt-2 text-xs italic text-slate-400">{gantt.undatedCount} task{gantt.undatedCount === 1 ? "" : "s"} without both a start and end date aren't shown here.</p>
          ) : null}
        </section>
      ) : null}

      <section className="card p-4 sm:p-6">
        <h2 className="mb-1 text-lg font-semibold text-[#000000] dark:text-white">Gate 2 Sign-Off</h2>
        <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
          Once every task above is Completed, send this to leadership for a formal Gate 2 decision — any one of them deciding
          settles it for everyone, same as the Gate 1 SLT review.
        </p>

        {(data.approvers || []).length > 0 ? (
          <ul className="mb-3 space-y-1.5 text-sm">
            {data.approvers.map((a) => (
              <li key={a.user_id} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 dark:border-slate-800">
                <NpdAvatarChip name={a.name} />
                <span className="flex-1">{a.name} <span className="text-slate-500 dark:text-slate-400">({a.email})</span></span>
                <span className="text-xs text-slate-500 dark:text-slate-400">{a.decided_at ? "Responded" : "Awaiting response"}</span>
              </li>
            ))}
          </ul>
        ) : null}

        {myPendingApproval ? (
          <div className="mb-3 flex flex-wrap gap-2">
            {NPD_GATE2_DECISION_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                disabled={decidingBusy}
                onClick={() => decide(opt.value)}
                className={`rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-60 ${opt.className}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        ) : null}

        {totalTasks === 0 ? (
          <p className="text-sm italic text-slate-500 dark:text-slate-400">Add at least one task above before this can be submitted.</p>
        ) : !data.allCompleted ? (
          <p className="text-sm italic text-slate-500 dark:text-slate-400">All tasks above must be Completed before this can be submitted.</p>
        ) : data.gate2_status === "pending_review" ? (
          <p className="text-sm italic text-slate-500 dark:text-slate-400">Already submitted — awaiting a decision.</p>
        ) : !isAdmin ? (
          <p className="text-sm italic text-slate-500 dark:text-slate-400">Only a Gate 2 Admin can submit this for sign-off.</p>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2">
              {sltOptions.map((u) => (
                <label key={u.user_id} className="flex items-center gap-1.5 rounded-full border border-slate-200 px-2.5 py-1 text-xs dark:border-slate-800">
                  <input type="checkbox" checked={pickedApprovers.includes(u.user_id)} onChange={() => toggleApprover(u.user_id)} />
                  {u.name}
                </label>
              ))}
              {sltOptions.length === 0 ? <p className="text-sm text-slate-500 dark:text-slate-400">No one is on the SLT roster yet.</p> : null}
            </div>
            <button
              type="button"
              disabled={submitting || pickedApprovers.length === 0}
              onClick={submitForReview}
              className="btn-primary"
            >
              {submitting ? "Submitting…" : "Submit for Gate 2 sign-off"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

// Cost analysis (T-003) approval box (2026-12-30) — shows where the approval
// stands and, for a Cost analysis approver while it's waiting, the Approve /
// Reject controls. A rejection needs a reason, shown here to the owner.
function CostApprovalBox({ task, approvers, busy, reason, onReasonChange, onDecide }) {
  const names = approvers.map((a) => a.name).join(" or ") || "the approvers";
  const when = (iso) => (iso ? new Date(iso).toLocaleString() : "");
  const status = task.approval_status;

  let tone = "border-slate-200 bg-slate-50 text-slate-700 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-200";
  let message = `Upload the cost analysis document below and it will be sent to ${names} for approval.`;
  if (status === "pending") {
    tone = "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-100";
    message = `Waiting for approval from ${names}${task.approval_requested_at ? ` (sent ${when(task.approval_requested_at)})` : ""}. This task is locked until one of them decides.`;
  } else if (status === "approved") {
    tone = "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-100";
    message = `Approved by ${task.approval_decided_by_name || "an approver"}${task.approval_decided_at ? ` on ${when(task.approval_decided_at)}` : ""}.`;
  } else if (status === "rejected") {
    tone = "border-red-200 bg-red-50 text-red-900 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-100";
    message = `Sent back by ${task.approval_decided_by_name || "an approver"}${task.approval_decided_at ? ` on ${when(task.approval_decided_at)}` : ""}. Make the changes and upload a revised document to send it for approval again.`;
  }

  return (
    <div className={`mt-3 rounded-lg border px-3 py-2.5 text-xs ${tone}`}>
      <div className="mb-1 font-semibold">Cost analysis approval</div>
      <p>{message}</p>
      {status === "rejected" && task.approval_comment ? (
        <p className="mt-1.5">
          <span className="font-semibold">Reason:</span> {task.approval_comment}
        </p>
      ) : null}

      <NotificationLog items={task.notifications || []} />

      {task.can_decide_cost_approval ? (
        <div className="mt-2.5 space-y-2 border-t border-amber-200/70 pt-2.5 dark:border-amber-900/50">
          <textarea
            className="w-full rounded border border-slate-300 bg-white p-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            rows={2}
            placeholder="Reason (required if you reject)"
            value={reason}
            disabled={busy}
            onChange={(e) => onReasonChange(e.target.value)}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecide("reject")}
              className="rounded border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900/60 dark:bg-transparent dark:text-red-300"
            >
              Reject
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecide("approve")}
              className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {busy ? "Saving…" : "Approve"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// Notification record (2026-12-30) — every email sent for this task, newest
// first, with whether it actually went out. Answers "how do we know the
// notification was sent?" right on the task.
const NOTIFICATION_KIND_LABELS = {
  cost_approval_requested: "Asked to approve",
  cost_approval_resubmitted: "Asked to approve (revised)",
  cost_approval_approved: "Told it was approved",
  cost_approval_rejected: "Told it was sent back",
};

function NotificationLog({ items }) {
  if (items.length === 0) return null;
  const statusStyle = {
    sent: "text-emerald-700 dark:text-emerald-300",
    skipped: "text-amber-700 dark:text-amber-300",
    failed: "text-red-700 dark:text-red-300",
  };
  const statusLabel = { sent: "Email sent", skipped: "Email not sent", failed: "Email failed" };
  return (
    <div className="mt-2.5 border-t border-black/10 pt-2 dark:border-white/10">
      <div className="mb-1 font-semibold">Notifications</div>
      <ul className="space-y-1">
        {items.map((n) => (
          <li key={n.id} className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium">{n.recipient_name || n.recipient_email || "Unknown"}</span>
            <span className="opacity-75">{NOTIFICATION_KIND_LABELS[n.kind] || n.kind}</span>
            <span className={`font-semibold ${statusStyle[n.status] || ""}`} title={n.detail || n.recipient_email || ""}>
              {statusLabel[n.status] || n.status}
            </span>
            <span className="opacity-60">{n.created_at ? new Date(n.created_at).toLocaleString() : ""}</span>
            {n.status !== "sent" && n.detail ? <span className="w-full opacity-75">{n.detail}</span> : null}
          </li>
        ))}
      </ul>
      <p className="mt-1 opacity-60">It also shows on each person's NPD dashboard until it's dealt with.</p>
    </div>
  );
}
