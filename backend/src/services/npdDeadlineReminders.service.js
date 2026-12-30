const { db } = require("../config/db");
const email = require("./email.service");
const { todayDateString, diffDays, computeDerivedFields } = require("./npdGate3.service");

// ─── Gate 2 / Gate 3 task deadline reminders (built 2026-12-15) ────────────
// Source request: "when project manager will assign the task then he will
// add planned start and end date...and in gate 3 the assigned person...will
// enter actual start and actual end date so if the planned end date...get
// closer can we send a notification to that person that it's getting close
// or if it gets delayed then can remind them...it should be sent in the
// form of notification in email and in dashboard as well". Two confirmed
// parameters: the "getting close" reminder fires 3 days before the planned
// end date (sent at most once per task, ever); the "it's delayed" reminder
// repeats every 3 days for as long as the task stays overdue and unfinished.
//
// Both gates' task lists are scanned the same way, from a single shared
// query per gate (collectCandidateTasks). Gate 2's status/dates
// (start_date/end_date/status) are stored as-is; Gate 3's status is never
// stored — it's derived fresh via npdGate3.service.js's computeDerivedFields,
// reused here (not reimplemented) so "is this task overdue" always matches
// exactly what the Gate 3 panel itself shows.
//
// npd_task_deadline_reminders (see config/database/sqlite.js's migration
// comment) tracks, per (gate, task, reminder_type), the last time that
// reminder was actually sent — an app-level SELECT-then-INSERT-or-UPDATE
// upsert (not a raw SQL upsert), because sqlDialect.js's Postgres rewriter
// has no generic ON CONFLICT...DO UPDATE support, only per-table
// INSERT-OR-IGNORE handling. A "due_soon" row is only ever written once; an
// "overdue" row is refreshed every OVERDUE_REPEAT_DAYS. When a task swings
// back to having plenty of runway (a PM pushes its planned end date out),
// any stale tracking rows for it are deleted so a later slip reminds again
// from scratch instead of being gated by a now-irrelevant old sent_at.

const DUE_SOON_LEAD_DAYS = 3;
const OVERDUE_REPEAT_DAYS = 3;

function classify(plannedEnd, todayStr) {
  if (!plannedEnd) return { daysUntilDue: null, daysOverdue: 0 };
  const daysUntilDue = diffDays(todayStr, plannedEnd);
  return { daysUntilDue, daysOverdue: daysUntilDue < 0 ? -daysUntilDue : 0 };
}

async function collectGate2Candidates() {
  const rows = await db
    .prepare(
      `SELECT t.id AS task_id, t.request_id, t.task_code, t.title, t.end_date, t.status,
              t.assigned_user_id,
              r.request_number, r.product_name, r.customer_name,
              u.name AS assignee_name, u.email AS assignee_email
       FROM npd_gate2_tasks t
       JOIN npd_requests r ON r.id = t.request_id AND r.deleted_at IS NULL
       JOIN users u ON u.id = t.assigned_user_id
       WHERE t.deleted_at IS NULL
         AND t.assigned_user_id IS NOT NULL
         AND t.status NOT IN ('completed', 'on_hold')
         AND t.end_date IS NOT NULL`
    )
    .all();

  return rows.map((r) => ({
    gate: 2,
    taskId: r.task_id,
    requestId: r.request_id,
    requestNumber: r.request_number,
    productName: r.product_name,
    customerName: r.customer_name,
    taskLabel: `${r.task_code} — ${r.title}`,
    gateLabel: "Gate 2 Action Tracker",
    plannedEnd: r.end_date,
    assignedUserId: r.assigned_user_id,
    assigneeName: r.assignee_name,
    assigneeEmail: r.assignee_email,
  }));
}

async function collectGate3Candidates(todayStr) {
  const rows = await db
    .prepare(
      `SELECT t.id AS task_id, t.request_id, t.step_number, t.task_name, t.planned_start,
              t.planned_end, t.actual_start, t.actual_end, t.status_override, t.predecessor_step,
              t.assigned_user_id,
              r.request_number, r.product_name, r.customer_name,
              u.name AS assignee_name, u.email AS assignee_email
       FROM npd_gate3_tasks t
       JOIN npd_requests r ON r.id = t.request_id AND r.deleted_at IS NULL
       JOIN users u ON u.id = t.assigned_user_id
       WHERE t.deleted_at IS NULL
         AND t.assigned_user_id IS NOT NULL
         AND t.planned_end IS NOT NULL
       ORDER BY t.request_id, t.step_number ASC`
    )
    .all();

  // computeDerivedFields looks up a task's predecessor by step_number WITHIN
  // the same array, so tasks must be grouped per request before calling it —
  // mixing step numbers across requests would corrupt dependency lookups.
  const byRequest = new Map();
  for (const r of rows) {
    if (!byRequest.has(r.request_id)) byRequest.set(r.request_id, []);
    byRequest.get(r.request_id).push(r);
  }

  const out = [];
  for (const [, taskRows] of byRequest) {
    const derived = computeDerivedFields(taskRows, todayStr);
    for (const t of derived) {
      if (t.status === "On Hold" || t.status.startsWith("Complete")) continue;
      out.push({
        gate: 3,
        taskId: t.task_id,
        requestId: t.request_id,
        requestNumber: t.request_number,
        productName: t.product_name,
        customerName: t.customer_name,
        taskLabel: `Step ${t.step_number} — ${t.task_name}`,
        gateLabel: "Gate 3 Launch Execution",
        plannedEnd: t.planned_end,
        assignedUserId: t.assigned_user_id,
        assigneeName: t.assignee_name,
        assigneeEmail: t.assignee_email,
      });
    }
  }
  return out;
}

async function collectCandidateTasks(todayStr) {
  const [gate2, gate3] = await Promise.all([collectGate2Candidates(), collectGate3Candidates(todayStr)]);
  return [...gate2, ...gate3].map((t) => ({ ...t, ...classify(t.plannedEnd, todayStr) }));
}

async function getReminderRow(gate, taskId, reminderType) {
  return db
    .prepare("SELECT * FROM npd_task_deadline_reminders WHERE gate = ? AND task_id = ? AND reminder_type = ?")
    .get(gate, taskId, reminderType);
}

async function upsertReminderSent(gate, taskId, reminderType, sentAt, delayDays) {
  const existing = await getReminderRow(gate, taskId, reminderType);
  if (existing) {
    await db
      .prepare("UPDATE npd_task_deadline_reminders SET sent_at = ?, delay_days = ? WHERE id = ?")
      .run(sentAt, delayDays, existing.id);
  } else {
    await db
      .prepare(
        "INSERT INTO npd_task_deadline_reminders (gate, task_id, reminder_type, sent_at, delay_days) VALUES (?, ?, ?, ?, ?)"
      )
      .run(gate, taskId, reminderType, sentAt, delayDays);
  }
}

async function clearReminderTracking(gate, taskId) {
  await db.prepare("DELETE FROM npd_task_deadline_reminders WHERE gate = ? AND task_id = ?").run(gate, taskId);
}

/**
 * The actual scan — queries every assigned, not-yet-done task on both
 * gates, works out whether each one is inside its "due soon" window or
 * already overdue, and sends/re-sends the matching email exactly as often
 * as the tracking table allows. Safe to call as often as you like (e.g. on
 * every scheduler tick) — re-running it the same day is always a no-op for
 * any task it already handled that day.
 */
async function runDeadlineReminderScan() {
  const todayStr = todayDateString();
  const tasks = await collectCandidateTasks(todayStr);

  for (const t of tasks) {
    if (!t.assigneeEmail) continue;

    if (t.daysOverdue > 0) {
      const row = await getReminderRow(t.gate, t.taskId, "overdue");
      const daysSinceLastSent = row ? diffDays(row.sent_at, todayStr) : null;
      const shouldSend = !row || daysSinceLastSent >= OVERDUE_REPEAT_DAYS;
      if (shouldSend) {
        await email
          .sendTaskOverdueEmail({
            to: t.assigneeEmail,
            recipientName: t.assigneeName,
            gateLabel: t.gateLabel,
            requestNumber: t.requestNumber,
            customerName: t.customerName,
            productName: t.productName,
            taskLabel: t.taskLabel,
            requestId: t.requestId,
            plannedEndDate: t.plannedEnd,
            daysOverdue: t.daysOverdue,
          })
          .catch((err) => {
            console.error(`[npd] Task-overdue email to ${t.assigneeEmail} failed:`, err?.message || err);
          });
        await upsertReminderSent(t.gate, t.taskId, "overdue", todayStr, t.daysOverdue);
      }
    } else if (t.daysUntilDue !== null && t.daysUntilDue <= DUE_SOON_LEAD_DAYS) {
      const row = await getReminderRow(t.gate, t.taskId, "due_soon");
      if (!row) {
        await email
          .sendTaskDueSoonEmail({
            to: t.assigneeEmail,
            recipientName: t.assigneeName,
            gateLabel: t.gateLabel,
            requestNumber: t.requestNumber,
            customerName: t.customerName,
            productName: t.productName,
            taskLabel: t.taskLabel,
            requestId: t.requestId,
            plannedEndDate: t.plannedEnd,
            daysUntilDue: t.daysUntilDue,
          })
          .catch((err) => {
            console.error(`[npd] Task-due-soon email to ${t.assigneeEmail} failed:`, err?.message || err);
          });
        await upsertReminderSent(t.gate, t.taskId, "due_soon", todayStr, 0);
      }
    } else {
      // Plenty of runway left (and not overdue) — clear any stale tracking
      // rows so a future slip reminds again instead of being silenced by an
      // old sent_at from before the planned end date was pushed out.
      await clearReminderTracking(t.gate, t.taskId);
    }
  }
}

/**
 * Dashboard-facing read: the signed-in user's own due-soon/overdue tasks
 * across both gates, recomputed live (never consults the email tracking
 * table — the dashboard should always show the current real state, whether
 * or not an email has already gone out for it).
 */
async function listMyDeadlineTasks(userId) {
  const todayStr = todayDateString();
  const all = await collectCandidateTasks(todayStr);
  const mine = all.filter((t) => Number(t.assignedUserId) === Number(userId));

  const shape = (t) => ({
    gate: t.gate,
    requestId: t.requestId,
    requestNumber: t.requestNumber,
    productName: t.productName,
    customerName: t.customerName,
    taskLabel: t.taskLabel,
    gateLabel: t.gateLabel,
    plannedEnd: t.plannedEnd,
    daysUntilDue: t.daysUntilDue,
    daysOverdue: t.daysOverdue,
  });

  return {
    overdue: mine.filter((t) => t.daysOverdue > 0).map(shape),
    dueSoon: mine.filter((t) => t.daysOverdue === 0 && t.daysUntilDue !== null && t.daysUntilDue <= DUE_SOON_LEAD_DAYS).map(shape),
  };
}

// ─── Background scheduler ───────────────────────────────────────────────
// Same staggered setTimeout-then-setInterval convention as
// sltCalendar.service.js's startCalendarDigestScheduler. The underlying
// logic only changes once a day (by calendar date), so an hourly poll is
// more than enough to catch a task crossing into its due-soon window or
// becoming overdue shortly after midnight in whatever timezone it's
// evaluated in — and re-running within the same day is always a safe no-op
// (see runDeadlineReminderScan's doc comment).
let _reminderTimer = null;
const REMINDER_POLL_INTERVAL_MS = 60 * 60 * 1000; // hourly

function startDeadlineReminderScheduler() {
  if (_reminderTimer) return;
  setTimeout(() => {
    runDeadlineReminderScan().catch((err) => console.error("[npd] Deadline reminder scan failed:", err?.message || err));
    _reminderTimer = setInterval(() => {
      runDeadlineReminderScan().catch((err) => console.error("[npd] Deadline reminder scan failed:", err?.message || err));
    }, REMINDER_POLL_INTERVAL_MS);
  }, 90_000); // stagger after the other background jobs' own startup delays
  console.log(
    `[NPD] Task deadline reminder scheduler started — checking every ${(REMINDER_POLL_INTERVAL_MS / 60000).toFixed(0)}m`
  );
}

module.exports = {
  DUE_SOON_LEAD_DAYS,
  OVERDUE_REPEAT_DAYS,
  runDeadlineReminderScan,
  listMyDeadlineTasks,
  startDeadlineReminderScheduler,
};
