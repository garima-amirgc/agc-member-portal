const { db } = require("../config/db");
const npdWorkflow = require("./npdWorkflow.service");
const email = require("./email.service");

const { httpError, canOverride, logActivity, listSltUsers } = npdWorkflow;

// ─── Gate 2 — Action Tracker (rebuilt 2026-11-15, same day as the first
// Gate 2 build) ──────────────────────────────────────────────────────────
// Garima's first Gate 2 build (an 8-item fixed readiness checklist, sourced
// from the "Launch Gate" section of the Scoring Guide tab) was replaced the
// same day once she supplied a dedicated, real Gate 2 workbook:
// Second_Gate_Action_Tracker.xlsx. That file is a genuine flexible task/
// action tracker — an arbitrary number of tasks per launch, each with an
// owner, a department, a status, a priority, start/end dates, a progress
// percentage, a dependency on other tasks, a milestone flag, and notes —
// plus a "Gantt View" tab visualizing one project's tasks on a calendar.
// This is a structurally different model from a fixed checklist, so this
// file is a full rewrite, not an edit.
//
// Design decisions, confirmed with Garima before building:
// - Fully REPLACES the 8-item checklist as Gate 2 (her choice, over
//   keeping both). The old npd_gate2_items table and its data are left in
//   the database, untouched and unused — not dropped — consistent with
//   this engagement's standing rule of never destroying data without an
//   explicit, separate "yes, delete it" from her. If she wants it cleaned
//   up later, that's a quick follow-up. npd_gate2_approvers IS reused
//   as-is for this version's sign-off — its shape (who a request's Gate 2
//   round was sent to, and whether/when they decided) didn't need to
//   change at all.
// - Dependency: she said the manager running Gate 2 decides each task's
//   dependency once Gate 1 completes, "and flow should work accordingly"
//   — read as "yes, actually enforce it," not just show it for reference
//   like the spreadsheet does. So: a task cannot be moved to In Progress
//   or Completed while any task it depends on isn't itself Completed (see
//   assertDependenciesSatisfied). Dependencies are a real edge table
//   (npd_gate2_task_dependencies), not a parsed comma-separated string
//   like the sheet's "T-002,T-003, T-004" — this lets the enforcement
//   query be exact and lets setTaskDependencies guard against a cycle.
// - Starting tasks (she didn't answer — assumption stated back to her):
//   a new Gate 2 project seeds with a standard ~8-task default template
//   drawn from the sample project in the workbook (define process, confirm
//   plant capacity, cost analysis, customer spec collection, spec sheet,
//   produce/approve sample, sales order, customer approval), with the same
//   shape of dependencies the sample shows. The template is just a
//   starting point — any task can be edited, reassigned, or deleted, and
//   new tasks can be added freely; this is NOT a fixed checklist like the
//   old Gate 2. See DEFAULT_GATE2_TASK_TEMPLATE below.
// - Final sign-off (she didn't answer — assumption stated back to her):
//   kept, for consistency with Gate 1 and the first Gate 2 build. Once
//   every active task on a request is Completed, it can be submitted to
//   chosen leadership for the same Approve/Conditional Approval/Rework/
//   Hold/Reject decision as before — reusing npd_gate2_approvers and the
//   gate2_* columns on npd_requests exactly as they already existed.
// - Owner/Department are free text (matching the workbook — neither
//   column had a dropdown in the source sheet), not tied to a system user.
//   Because of that, this version does NOT carry over the old Gate 2's
//   per-item "only the assigned owner can change its status" rule — there
//   is no reliable way to match free text against a logged-in user.
//   Anyone with general NPD module access can create, edit, or change the
//   status of any task, the same way Gate 1 itself already works. If
//   Garima wants real per-task ownership permissions later, that needs an
//   actual "assign to a system user" field in addition to (or instead of)
//   the free-text Owner field — a separate, additive change.
// - Gate 2 still only unlocks once a request's Gate 1 review_status is
//   'approved' — unchanged from the first build.

const GATE2_TASK_STATUSES = ["not_started", "in_progress", "on_hold", "blocked", "completed"];
const GATE2_TASK_STATUS_LABELS = Object.freeze({
  not_started: "Not Started",
  in_progress: "In Progress",
  on_hold: "On Hold",
  blocked: "Blocked",
  completed: "Completed",
});
const GATE2_TASK_PRIORITIES = ["low", "medium", "high", "critical"];
const GATE2_FORWARD_STATUSES = new Set(["in_progress", "completed"]); // statuses that require dependencies to be clear

const GATE2_DECISIONS = ["approved", "conditional_approval", "rework", "hold", "rejected"];
const GATE2_DECISION_LABELS = Object.freeze({
  approved: "Approved",
  conditional_approval: "Conditional Approval",
  rework: "Needs Rework",
  hold: "Hold",
  rejected: "Rejected",
});

// The sample project in Second_Gate_Action_Tracker.xlsx ("Rob's 5oz IQF
// Breast", 9 rows, 2 of which were the same plant-capacity step duplicated
// across 2 plants). Trimmed to one generic plant-capacity step here since a
// template has to be plant-agnostic; teams can duplicate a task per plant
// if a launch actually needs that.
//
// 2026-11-24 — dependsOn removed from every template task (per explicit
// request: no more hardcoded/auto-seeded dependencies). The 8 starter tasks
// still seed in, but with zero dependency edges — whoever runs Gate 2
// decides each task's dependencies by hand from the "Depends on" picker,
// which only offers tasks earlier in the list (see priorTasks in
// NpdGate2Panel.jsx, and the matching id-ordering check setTaskDependencies
// now enforces below).
const DEFAULT_GATE2_TASK_TEMPLATE = Object.freeze([
  { title: "Define and document the end-to-end project process", department: "Planning", priority: "medium", isMilestone: false, dependsOn: [] },
  { title: "Confirm the assigned plant has the equipment, labour, and systems to meet the required volume and quality", department: "Production", priority: "medium", isMilestone: false, dependsOn: [] },
  { title: "Complete the full cost analysis (raw materials, packaging, labour, overhead, yield loss) and calculate cost per unit and expected margin", department: "Finance", priority: "critical", isMilestone: false, dependsOn: [] },
  { title: "Collect spec requirements from the customer (formulation, packaging, allergen) and send to FSQA for review and confirmation", department: "Sales", priority: "critical", isMilestone: false, dependsOn: [] },
  { title: "Create the product spec sheet (ingredients, formulation, nutritional/allergen info, physical/micro limits, packaging, labelling, shelf life)", department: "FSQA", priority: "high", isMilestone: true, dependsOn: [] },
  { title: "Produce the product sample per the approved process and spec sheet, record formulation/process parameters, and send for review", department: "Production", priority: "critical", isMilestone: false, dependsOn: [] },
  { title: "Create the sales order for the sample (customer details, quantity, ship-to address, carrier, requested ship date)", department: "Sales", priority: "high", isMilestone: false, dependsOn: [] },
  { title: "Obtain formal sample approval from the customer or internal team against the spec sheet, and document feedback or required changes", department: "Sales", priority: "critical", isMilestone: true, dependsOn: [] },
]);

// Admin-curated starting point for the Owner field's autocomplete (2026-11-27),
// taken from the source workbook's "Lists" tab Owners column. Purely a seed —
// once any row exists in npd_gate2_owner_options, admins manage the list from
// there and this constant is never consulted again. See ensureOwnerOptionsSeeded.
const DEFAULT_OWNER_OPTIONS = Object.freeze([
  "AQM / Sierra", "Adam", "Andrew", "Carol", "Casey", "Enid", "Gary", "Harsha",
  "John", "Manreet", "Matt", "Melissa", "Shameem", "Sone", "Tatiana", "Tom",
]);

function isGate1Approved(request) {
  return !!request && request.review_status === "approved";
}

// ─── Gate 2 Admins (2026-11-27) ─────────────────────────────────────────────
// Full edit/manage control over Gate 2: add/edit/delete any task, manage
// dependencies, submit for sign-off. A non-admin with ordinary NPD access
// can still view every task on every request read-only, and can still edit
// the handful of fields (status, dates, progress, notes) on a task they're
// the Owner of — see updateGate2Task below for the exact allowed-fields
// list. Full admins (ADMIN_GRANT_KEYS.NPD) always count as a Gate 2 Admin
// too, same bypass convention as everywhere else.
//
// "owner_name" dropped from this list 2026-11-29: Owner and "Assigned to"
// used to be two separate fields (a free-text name, plus an optional real
// user for notifications only) — merged into one real-user Owner field per
// Garima's request ("just keep Owner and remove assigned... Gate 2 owner
// who will manage everything under administration should be able to decide
// who will be the owner"). So deciding the Owner is admin-only now, same as
// assigned_user_id always was — see applyCommonTaskFields below, which
// derives owner_name from the picked user automatically.
const NON_ADMIN_EDITABLE_FIELDS = new Set(["status", "start_date", "end_date", "progress_percent", "notes"]);

async function isGate2Admin(user) {
  if (!user) return false;
  if (canOverride(user)) return true;
  const row = await db.prepare("SELECT 1 FROM npd_gate2_admins WHERE user_id = ?").get(user.id);
  return !!row;
}

async function listGate2Admins() {
  return db
    .prepare("SELECT a.user_id, u.name, u.email FROM npd_gate2_admins a JOIN users u ON u.id = a.user_id ORDER BY u.name ASC")
    .all();
}

async function addGate2Admin(userId) {
  const n = Number(userId);
  if (!Number.isInteger(n) || n < 1) throw httpError(400, "Invalid user.");
  await db.prepare("INSERT OR IGNORE INTO npd_gate2_admins (user_id) VALUES (?)").run(n);
  return listGate2Admins();
}

async function removeGate2Admin(userId) {
  await db.prepare("DELETE FROM npd_gate2_admins WHERE user_id = ?").run(Number(userId));
  return listGate2Admins();
}

// ─── Cost analysis (T-003) approval (2026-12-30) ────────────────────────────
// Once the cost analysis document is uploaded, a notification goes to the
// approvers (email and on the portal); once any one of them approves, the
// project moves on to the next task, and if they reject, T-003 reopens so the
// assigned person can work on it and upload a revised doc.
//
// - Who approves: a standing roster (npd_gate2_cost_approvers) managed under
//   the access settings on the NPD Admin page — nobody is hardcoded. With
//   nobody on the roster, T-003 behaves exactly as before (no approval step).
// - Every email is recorded in npd_gate2_notification_log (who, when, and
//   whether it actually went out) and shown on the task, so anyone can see
//   that the notification was sent.
// - Which task: the template's cost analysis task, T-003, on every request.
// - Flow: uploading a document to T-003 sends it for approval
//   (approval_status = 'pending') and locks the task (no status/progress
//   change, no further upload or removal) until someone decides. Either
//   approver can decide; the first decision wins.
//     Approve -> task Completed at 100%, the usual "ready for you" sweep
//                runs for whatever depends on it, owner emailed.
//     Reject  -> reason required; task back to In Progress and unlocked,
//                owner emailed with the reason. Uploading a revised document
//                sends it for approval again.
// - "On the portal": approvers see it under "Cost analysis waiting for my
//   approval" on the NPD dashboard (plus the NPD sidebar badge); a rejected
//   task shows under "Cost analysis sent back to me" for its owner. Both are
//   stateless queries, same as the other "Needs my X" panels.
const COST_ANALYSIS_TASK_CODE = "T-003";

function isCostAnalysisTask(task) {
  return !!task && String(task.task_code || "").trim().toUpperCase() === COST_ANALYSIS_TASK_CODE;
}

async function listCostApprovers() {
  return db
    .prepare("SELECT a.user_id, u.name, u.email FROM npd_gate2_cost_approvers a JOIN users u ON u.id = a.user_id ORDER BY u.name ASC")
    .all();
}

async function addCostApprover(userId) {
  const n = Number(userId);
  if (!Number.isInteger(n) || n < 1) throw httpError(400, "Invalid user.");
  const exists = await db.prepare("SELECT id FROM users WHERE id = ?").get(n);
  if (!exists) throw httpError(400, "Invalid user.");
  // Plain check-then-insert rather than INSERT OR IGNORE: the Postgres
  // adapter only rewrites INSERT OR IGNORE for a fixed list of tables.
  const already = await db.prepare("SELECT 1 FROM npd_gate2_cost_approvers WHERE user_id = ?").get(n);
  if (!already) {
    try {
      // Explicit RETURNING user_id: the Postgres adapter otherwise appends
      // "RETURNING id", and this table has no id column, so the insert failed.
      const dbConfig = require("../config/db");
      const sql = dbConfig.isPostgres
        ? "INSERT INTO npd_gate2_cost_approvers (user_id) VALUES (?) RETURNING user_id"
        : "INSERT INTO npd_gate2_cost_approvers (user_id) VALUES (?)";
      await db.prepare(sql).run(n);
    } catch (err) {
      // Only ignore the error if the row is there anyway (added by someone
      // else at the same moment); otherwise report it instead of failing silently.
      const nowThere = await db.prepare("SELECT 1 FROM npd_gate2_cost_approvers WHERE user_id = ?").get(n);
      if (!nowThere) throw err;
    }
  }
  return listCostApprovers();
}

async function removeCostApprover(userId) {
  await db.prepare("DELETE FROM npd_gate2_cost_approvers WHERE user_id = ?").run(Number(userId));
  return listCostApprovers();
}

async function isCostApprover(user) {
  if (!user) return false;
  const row = await db.prepare("SELECT 1 FROM npd_gate2_cost_approvers WHERE user_id = ?").get(user.id);
  return !!row;
}

// True when this task needs approval before it can be Completed — i.e. it's
// T-003 and at least one approver is configured.
async function costApprovalApplies(task) {
  if (!isCostAnalysisTask(task)) return false;
  const row = await db.prepare("SELECT COUNT(*) AS c FROM npd_gate2_cost_approvers").get();
  return Number(row?.c) > 0;
}

// Sends one email and records the attempt, whatever the outcome, so the task
// can show exactly who was notified and whether it went out.
async function sendAndLogTaskEmail({ requestId, taskId, recipient, kind, send }) {
  let status = "sent";
  let detail = null;
  if (!recipient?.email) {
    status = "skipped";
    detail = "No email address on this person's account.";
  } else {
    try {
      const r = await send();
      if (r?.skipped) {
        status = "skipped";
        detail = r.reason || "Email isn't set up on the server, so nothing was sent.";
      }
    } catch (err) {
      status = "failed";
      detail = String(err?.message || err).slice(0, 500);
      console.error(`[npd] ${kind} email to ${recipient.email} failed:`, detail);
    }
  }
  try {
    await db
      .prepare(
        `INSERT INTO npd_gate2_notification_log
           (request_id, gate2_task_id, recipient_user_id, recipient_name, recipient_email, kind, channel, status, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'email', ?, ?, ?)`
      )
      .run(requestId, taskId, recipient?.user_id ?? recipient?.id ?? null, recipient?.name || null, recipient?.email || null, kind, status, detail, new Date().toISOString());
  } catch (err) {
    console.error("[npd] could not record notification:", err?.message || err);
  }
}

function costApprovalLockedMessage() {
  return "This cost analysis is waiting for approval — it can't be changed until an approver approves or rejects it.";
}

function nextTaskCode(existingCodes) {
  let max = 0;
  for (const code of existingCodes) {
    const m = /^T-(\d+)$/.exec(String(code || "").trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `T-${String(max + 1).padStart(3, "0")}`;
}

function clampProgress(n) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

function isValidDateString(s) {
  if (!s) return true; // null/blank is allowed
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s));
}

function durationDays(startDate, endDate) {
  if (!startDate || !endDate) return null;
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  return Math.round((end - start) / 86400000) + 1;
}

// Idempotent and safe to call on every Gate 2 touch — each task and each
// dependency edge is only ever inserted if it doesn't already exist for
// this request, so re-running it never overwrites or duplicates anything a
// human has since added, edited, or deleted.
async function ensureGate2TasksInitialized(request, user) {
  const existing = await db.prepare("SELECT id, task_code, deleted_at FROM npd_gate2_tasks WHERE request_id = ?").all(request.id);
  const haveCodes = new Set(existing.map((r) => r.task_code));
  const codeToId = new Map(existing.map((r) => [r.task_code, r.id]));
  // A template task someone has since DELETED must stay deleted, and must
  // never have a dependency edge silently re-created pointing at it — this
  // set is checked before every (re-)insert below, both for the task row
  // itself and for any edge naming it.
  const deletedCodes = new Set(existing.filter((r) => r.deleted_at).map((r) => r.task_code));
  const now = new Date().toISOString();
  const actorId = user && user.id ? user.id : null;

  const indexToCode = DEFAULT_GATE2_TASK_TEMPLATE.map((_, i) => `T-${String(i + 1).padStart(3, "0")}`);

  for (let i = 0; i < DEFAULT_GATE2_TASK_TEMPLATE.length; i++) {
    const code = indexToCode[i];
    if (haveCodes.has(code)) continue;
    const def = DEFAULT_GATE2_TASK_TEMPLATE[i];
    try {
      const result = await db
        .prepare(
          `INSERT INTO npd_gate2_tasks
             (request_id, task_code, title, department, status, priority, progress_percent, is_milestone, created_by, updated_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'not_started', ?, 0, ?, ?, ?, ?, ?)`
        )
        .run(request.id, code, def.title, def.department, def.priority, def.isMilestone ? 1 : 0, actorId, actorId, now, now);
      codeToId.set(code, result.lastInsertRowid);
      haveCodes.add(code);
    } catch {
      // Two people opening the tab for the first time at the same moment —
      // the UNIQUE(request_id, task_code) constraint rejects the loser; the
      // row already exists either way, just re-read it below if needed.
    }
  }

  // Re-read in case a concurrent caller created some of these first.
  if (codeToId.size < DEFAULT_GATE2_TASK_TEMPLATE.length) {
    const rows = await db.prepare("SELECT id, task_code, deleted_at FROM npd_gate2_tasks WHERE request_id = ?").all(request.id);
    for (const r of rows) {
      codeToId.set(r.task_code, r.id);
      if (r.deleted_at) deletedCodes.add(r.task_code);
    }
  }

  const allTaskIds = [...codeToId.values()];
  let existingDeps = [];
  if (allTaskIds.length > 0) {
    const placeholders = allTaskIds.map(() => "?").join(",");
    existingDeps = await db
      .prepare(`SELECT task_id, depends_on_task_id FROM npd_gate2_task_dependencies WHERE task_id IN (${placeholders})`)
      .all(...allTaskIds);
  }
  const haveDepPairs = new Set(existingDeps.map((d) => `${d.task_id}:${d.depends_on_task_id}`));

  for (let i = 0; i < DEFAULT_GATE2_TASK_TEMPLATE.length; i++) {
    const def = DEFAULT_GATE2_TASK_TEMPLATE[i];
    const code = indexToCode[i];
    const taskId = codeToId.get(code);
    if (!taskId || deletedCodes.has(code) || !def.dependsOn || def.dependsOn.length === 0) continue;
    for (const depIndex of def.dependsOn) {
      const depCode = indexToCode[depIndex];
      if (deletedCodes.has(depCode)) continue; // the task it would depend on was deleted — don't resurrect this edge
      const dependsOnId = codeToId.get(depCode);
      if (!dependsOnId) continue;
      const pairKey = `${taskId}:${dependsOnId}`;
      if (haveDepPairs.has(pairKey)) continue;
      try {
        await db
          .prepare("INSERT INTO npd_gate2_task_dependencies (task_id, depends_on_task_id, created_at) VALUES (?, ?, ?)")
          .run(taskId, dependsOnId, now);
        haveDepPairs.add(pairKey);
      } catch {
        // Already there (race or re-run) — fine either way.
      }
    }
  }
}

async function fetchRequestOrThrow(requestId) {
  const request = await db.prepare("SELECT * FROM npd_requests WHERE id = ? AND deleted_at IS NULL").get(requestId);
  if (!request) throw httpError(404, "Request not found.");
  return request;
}

async function loadTasksWithDependencies(requestId) {
  const tasks = await db
    .prepare(
      `SELECT t.*, u.name AS assigned_user_name, u.email AS assigned_user_email,
              ud.name AS approval_decided_by_name
       FROM npd_gate2_tasks t
       LEFT JOIN users u ON u.id = t.assigned_user_id
       LEFT JOIN users ud ON ud.id = t.approval_decided_by
       WHERE t.request_id = ? AND t.deleted_at IS NULL
       ORDER BY t.id ASC`
    )
    .all(requestId);
  if (tasks.length === 0) return [];

  const ids = tasks.map((t) => t.id);
  const placeholders = ids.map(() => "?").join(",");
  const depRows = await db
    .prepare(
      `SELECT d.task_id, t.id AS dep_id, t.task_code AS dep_code, t.title AS dep_title, t.status AS dep_status
       FROM npd_gate2_task_dependencies d
       JOIN npd_gate2_tasks t ON t.id = d.depends_on_task_id
       WHERE d.task_id IN (${placeholders})`
    )
    .all(...ids);

  const depsByTask = new Map();
  for (const row of depRows) {
    if (!depsByTask.has(row.task_id)) depsByTask.set(row.task_id, []);
    depsByTask.get(row.task_id).push({ id: row.dep_id, task_code: row.dep_code, title: row.dep_title, status: row.dep_status });
  }

  // Per-task document uploads (2026-12-14) — fetched here, one query for
  // every task on the request, and embedded directly on each task object so
  // the frontend gets them for free from the same GET that loads the task
  // list (no extra round trip per task). Reuses npd_attachments (the same
  // table Gate 1's request-level attachments use) scoped by gate2_task_id —
  // see the schema migration note in config/database/sqlite.js/postgres.js.
  const attachRows = await db
    .prepare(
      `SELECT a.*, u.name AS uploaded_by_name FROM npd_attachments a
       LEFT JOIN users u ON u.id = a.uploaded_by
       WHERE a.gate2_task_id IN (${placeholders})
       ORDER BY a.uploaded_at DESC`
    )
    .all(...ids);
  const attachByTask = new Map();
  for (const row of attachRows) {
    if (!attachByTask.has(row.gate2_task_id)) attachByTask.set(row.gate2_task_id, []);
    attachByTask.get(row.gate2_task_id).push(row);
  }

  // Notification record (2026-12-30) — newest first, per task.
  const notifRows = await db
    .prepare(
      `SELECT id, gate2_task_id, recipient_name, recipient_email, kind, channel, status, detail, created_at
       FROM npd_gate2_notification_log
       WHERE gate2_task_id IN (${placeholders})
       ORDER BY created_at DESC, id DESC`
    )
    .all(...ids);
  const notifByTask = new Map();
  for (const row of notifRows) {
    if (!notifByTask.has(row.gate2_task_id)) notifByTask.set(row.gate2_task_id, []);
    notifByTask.get(row.gate2_task_id).push(row);
  }

  return tasks.map((t) => {
    const depends_on = depsByTask.get(t.id) || [];
    return {
      ...t,
      is_milestone: !!t.is_milestone,
      duration_days: durationDays(t.start_date, t.end_date),
      depends_on,
      blocked_by_dependency: depends_on.some((d) => d.status !== "completed"),
      attachments: attachByTask.get(t.id) || [],
      notifications: notifByTask.get(t.id) || [],
    };
  });
}

// Add a document to one Gate 2 task — not admin-gated, same as Gate 1's own
// request-level attachments (any NPD-access user can attach a file; only
// removing one is restricted, see deleteTaskAttachment below). Works
// identically whether the task is one of the seeded template tasks or one a
// user added by hand ("custom task") — both are just ordinary rows in
// npd_gate2_tasks, so nothing here distinguishes them.
async function addTaskAttachment({ requestId, taskId, user, fileName, originalFileName, fileUrl, fileType }) {
  const request = await fetchRequestOrThrow(requestId);
  if (!isGate1Approved(request)) throw httpError(400, "Gate 2 unlocks once this request's Gate 1 review is Approved.");
  const task = await db.prepare("SELECT * FROM npd_gate2_tasks WHERE id = ? AND request_id = ? AND deleted_at IS NULL").get(taskId, requestId);
  if (!task) throw httpError(404, "Task not found.");

  // Cost analysis approval: a T-003 waiting on a decision is locked, and a
  // new upload is what sends it (back) for approval — unless it's already
  // been approved, in which case an extra file is just an extra file.
  const needsApproval = await costApprovalApplies(task);
  if (needsApproval && task.approval_status === "pending") throw httpError(400, costApprovalLockedMessage());

  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO npd_attachments (request_id, step_id, gate2_task_id, uploaded_by, file_name, original_file_name, file_url, file_type, uploaded_at)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(requestId, taskId, user.id, fileName, originalFileName, fileUrl, fileType, now);

  await logActivity({
    requestId,
    user,
    action: "gate2_task_attachment_added",
    description: `${user.name} uploaded "${originalFileName}" to a Gate 2 task.`,
  });

  if (needsApproval && task.approval_status !== "approved") {
    const isRevision = task.approval_status === "rejected";
    await db
      .prepare(
        `UPDATE npd_gate2_tasks
         SET approval_status = 'pending', approval_requested_at = ?, approval_requested_by = ?,
             approval_decided_by = NULL, approval_decided_at = NULL, approval_comment = NULL,
             status = CASE WHEN status = 'completed' THEN 'in_progress' ELSE status END,
             updated_by = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(now, user.id, user.id, now, taskId);
    // Make sure it reads as being worked on, not "Not Started", while it waits.
    await db.prepare("UPDATE npd_gate2_tasks SET status = 'in_progress' WHERE id = ? AND status = 'not_started'").run(taskId);

    await logActivity({
      requestId,
      user,
      action: "gate2_cost_analysis_submitted",
      description: `${user.name} sent ${task.task_code} (cost analysis) for approval${isRevision ? " with a revised document" : ""}.`,
    });

    void notifyCostApproversRequested({ request, task, user, fileName: originalFileName, isRevision }).catch((err) => {
      console.error(`[npd] cost analysis approval-request notification for task ${taskId} failed:`, err?.message || err);
    });
  }

  return getGate2Status(requestId, user);
}

async function notifyCostApproversRequested({ request, task, user, fileName, isRevision }) {
  const approvers = await listCostApprovers();
  for (const approver of approvers) {
    await sendAndLogTaskEmail({
      requestId: request.id,
      taskId: task.id,
      recipient: approver,
      kind: isRevision ? "cost_approval_resubmitted" : "cost_approval_requested",
      send: () =>
        email.sendCostAnalysisApprovalRequestEmail({
          to: approver.email,
          recipientName: approver.name,
          submittedByName: user?.name,
          requestNumber: request.request_number,
          customerName: request.customer_name,
          productName: request.product_name,
          taskCode: task.task_code,
          taskTitle: task.title,
          fileName,
          isRevision,
          requestId: request.id,
        }),
    });
  }
}

// Approve or reject a T-003 cost analysis that's waiting for a decision.
// Only someone on the Cost analysis approvers roster can decide — no admin
// override. A rejection
// needs a reason, which is shown to the owner on the task and in the email.
async function decideCostAnalysis({ requestId, taskId, user, decision, comment }) {
  const request = await fetchRequestOrThrow(requestId);
  if (!isGate1Approved(request)) throw httpError(400, "Gate 2 unlocks once this request's Gate 1 review is Approved.");
  const task = await db.prepare("SELECT * FROM npd_gate2_tasks WHERE id = ? AND request_id = ? AND deleted_at IS NULL").get(taskId, requestId);
  if (!task) throw httpError(404, "Task not found.");
  if (!isCostAnalysisTask(task)) throw httpError(400, "Only the cost analysis task needs this approval.");
  // Only people on the approver roster — no admin override (2026-12-30, per
  // request): an admin who needs to step in adds themselves to the roster.
  if (!(await isCostApprover(user))) {
    throw httpError(403, "Only someone on the cost analysis approver list can approve or reject this.");
  }
  if (task.approval_status !== "pending") {
    throw httpError(400, "This cost analysis isn't waiting for approval right now — someone may have already decided.");
  }

  const d = String(decision || "").toLowerCase();
  if (d !== "approve" && d !== "reject") throw httpError(400, "Decision must be approve or reject.");
  const reason = String(comment || "").trim().slice(0, 2000);
  if (d === "reject" && !reason) throw httpError(400, "Please give a reason so the owner knows what to change.");

  const now = new Date().toISOString();
  const approved = d === "approve";
  // The WHERE approval_status = 'pending' guard makes "first decision wins"
  // safe if both approvers click at the same moment.
  await db
    .prepare(
      `UPDATE npd_gate2_tasks
       SET approval_status = ?, approval_decided_by = ?, approval_decided_at = ?, approval_comment = ?,
           status = ?, progress_percent = CASE WHEN ? = 1 THEN 100 ELSE progress_percent END,
           updated_by = ?, updated_at = ?
       WHERE id = ? AND approval_status = 'pending'`
    )
    .run(
      approved ? "approved" : "rejected",
      user.id,
      now,
      approved ? reason || null : reason,
      approved ? "completed" : "in_progress",
      approved ? 1 : 0,
      user.id,
      now,
      taskId
    );
  // Re-read rather than relying on an affected-row count (the Postgres
  // adapter doesn't return one): if our UPDATE didn't land, someone else's
  // decision did.
  const after = await db.prepare("SELECT approval_decided_by, approval_decided_at FROM npd_gate2_tasks WHERE id = ?").get(taskId);
  if (!after || Number(after.approval_decided_by) !== Number(user.id) || new Date(after.approval_decided_at).getTime() !== new Date(now).getTime()) {
    throw httpError(409, "Someone else just decided on this cost analysis. Refresh to see the latest.");
  }

  await logActivity({
    requestId,
    user,
    action: approved ? "gate2_cost_analysis_approved" : "gate2_cost_analysis_rejected",
    description: approved
      ? `${user.name} approved ${task.task_code} (cost analysis).`
      : `${user.name} rejected ${task.task_code} (cost analysis): ${reason}`,
  });

  if (approved) {
    void notifyDependentsIfUnblocked({ requestId, completedTaskId: taskId, request, actingUser: user }).catch((err) => {
      console.error(`[npd] Gate 2 task-ready notification sweep for task ${taskId} failed:`, err?.message || err);
    });
  }

  void notifyCostAnalysisDecided({ request, task, user, approved, comment: reason }).catch((err) => {
    console.error(`[npd] cost analysis decision notification for task ${taskId} failed:`, err?.message || err);
  });

  return getGate2Status(requestId, user);
}

// Emails the task's Owner, and whoever uploaded the document if that's
// someone else, never the approver who made the decision themselves.
async function notifyCostAnalysisDecided({ request, task, user, approved, comment }) {
  const ids = [...new Set([task.assigned_user_id, task.approval_requested_by].filter((n) => n != null).map(Number))].filter(
    (id) => id !== Number(user?.id)
  );
  for (const id of ids) {
    const recipient = await db.prepare("SELECT id, name, email FROM users WHERE id = ?").get(id);
    if (!recipient) continue;
    await sendAndLogTaskEmail({
      requestId: request.id,
      taskId: task.id,
      recipient,
      kind: approved ? "cost_approval_approved" : "cost_approval_rejected",
      send: () =>
        email.sendCostAnalysisDecisionEmail({
          to: recipient.email,
          recipientName: recipient.name,
          decidedByName: user?.name,
          approved,
          comment,
          requestNumber: request.request_number,
          customerName: request.customer_name,
          productName: request.product_name,
          taskCode: task.task_code,
          taskTitle: task.title,
          requestId: request.id,
        }),
    });
  }
}

// Only the person who uploaded a file, or a Gate 2 Admin, can remove it —
// same convention as deleting a task itself being admin-only, but relaxed
// for the uploader's own file so a quick mistake doesn't need an admin.
async function deleteTaskAttachment({ requestId, taskId, attachmentId, user }) {
  await fetchRequestOrThrow(requestId);
  const attachment = await db
    .prepare("SELECT * FROM npd_attachments WHERE id = ? AND request_id = ? AND gate2_task_id = ?")
    .get(attachmentId, requestId, taskId);
  if (!attachment) throw httpError(404, "Attachment not found.");

  const parentTask = await db.prepare("SELECT * FROM npd_gate2_tasks WHERE id = ?").get(taskId);
  if (parentTask && parentTask.approval_status === "pending" && (await costApprovalApplies(parentTask))) {
    throw httpError(400, costApprovalLockedMessage());
  }

  const isAdmin = await isGate2Admin(user);
  const isUploader = attachment.uploaded_by != null && Number(attachment.uploaded_by) === Number(user?.id);
  if (!isAdmin && !isUploader) {
    throw httpError(403, "Only the person who uploaded this file, or a Gate 2 Admin, can remove it.");
  }

  await db.prepare("DELETE FROM npd_attachments WHERE id = ?").run(attachmentId);
  return getGate2Status(requestId, user);
}

// Real users available to pick as a task's "Assigned to" notification
// recipient — deliberately NOT admin-gated (same pattern as
// itTickets.service.js's listAllUsersForBehalfDropdown), since any Gate 2
// editor should be able to assign a task to any teammate.
async function listAssignableUsers() {
  return db.prepare("SELECT id, name, email FROM users ORDER BY name ASC").all();
}

async function getGate2Status(requestId, user) {
  const request = await fetchRequestOrThrow(requestId);
  const isAdmin = await isGate2Admin(user);
  const costApprovers = await listCostApprovers();
  const canDecideCost = costApprovers.some((a) => Number(a.user_id) === Number(user?.id));

  if (!isGate1Approved(request)) {
    return {
      locked: true,
      tasks: [],
      summary: { totalTasks: 0, completedCount: 0, averageProgress: 0 },
      allCompleted: false,
      gate2_status: null,
      approvers: [],
      is_gate2_admin: isAdmin,
    };
  }

  await ensureGate2TasksInitialized(request, user);
  const tasks = await loadTasksWithDependencies(requestId);

  const totalTasks = tasks.length;
  const completedCount = tasks.filter((t) => t.status === "completed").length;
  const averageProgress = totalTasks === 0 ? 0 : Math.round(tasks.reduce((sum, t) => sum + (Number(t.progress_percent) || 0), 0) / totalTasks);
  const allCompleted = totalTasks > 0 && completedCount === totalTasks;

  const approvers = await db
    .prepare(
      `SELECT a.user_id, u.name, u.email, a.assigned_at, a.decided_at
       FROM npd_gate2_approvers a JOIN users u ON u.id = a.user_id
       WHERE a.request_id = ? ORDER BY a.assigned_at ASC`
    )
    .all(requestId);

  return {
    locked: false,
    tasks: tasks.map((t) => {
      const needsCostApproval = isCostAnalysisTask(t) && costApprovers.length > 0;
      return {
        ...t,
        can_edit: isAdmin || (t.assigned_user_id != null && Number(t.assigned_user_id) === Number(user?.id)),
        needs_cost_approval: needsCostApproval,
        can_decide_cost_approval: needsCostApproval && t.approval_status === "pending" && canDecideCost,
      };
    }),
    cost_approvers: costApprovers,
    summary: { totalTasks, completedCount, averageProgress },
    allCompleted,
    gate2_status: request.gate2_status,
    gate2_submitted_for_review_at: request.gate2_submitted_for_review_at,
    gate2_submitted_by: request.gate2_submitted_by,
    gate2_decision_by: request.gate2_decision_by,
    gate2_decision_at: request.gate2_decision_at,
    approvers,
    is_gate2_admin: isAdmin,
  };
}

// Throws if any of the given dependency task ids isn't itself Completed —
// used whenever a task is being moved to In Progress or Completed.
async function assertDependenciesSatisfied(requestId, taskId) {
  const rows = await db
    .prepare(
      `SELECT t.task_code, t.status FROM npd_gate2_task_dependencies d
       JOIN npd_gate2_tasks t ON t.id = d.depends_on_task_id
       WHERE d.task_id = ?`
    )
    .all(taskId);
  const blocking = rows.filter((r) => r.status !== "completed");
  if (blocking.length > 0) {
    const codes = blocking.map((r) => r.task_code).join(", ");
    throw httpError(400, `This task depends on ${codes}, which ${blocking.length > 1 ? "aren't" : "isn't"} Completed yet.`);
  }
}

async function applyCommonTaskFields(fields, body) {
  if (Object.prototype.hasOwnProperty.call(body, "title")) {
    const title = String(body.title || "").trim();
    if (!title) throw httpError(400, "Task description is required.");
    fields.title = title.slice(0, 1000);
  }
  // Owner (rebuilt 2026-11-29) — used to be two fields: owner_name (free
  // text) and a separate "Assigned to" real-user picker that only drove
  // notifications. Merged into one real-user Owner field per Garima's
  // request, so picking the Owner now sets BOTH columns together:
  // assigned_user_id (the real account — still what drives permissions,
  // "ready for you" emails, and the new "you're the owner now" email below)
  // and owner_name (kept in sync automatically, read-only derived from the
  // picked user's name) so every other screen that already displays
  // owner_name as plain text — avatar chips, the Gantt tab, etc. — keeps
  // working unchanged. owner_name is no longer settable on its own; a body
  // that still sends it alone (nothing should, after this change, but kept
  // defensive) is silently ignored rather than erroring.
  if (Object.prototype.hasOwnProperty.call(body, "assigned_user_id")) {
    const raw = body.assigned_user_id;
    if (raw === null || raw === "" || raw === undefined) {
      fields.assigned_user_id = null;
      fields.owner_name = null;
    } else {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0) throw httpError(400, "Invalid owner.");
      const row = await db.prepare("SELECT id, name FROM users WHERE id = ?").get(id);
      if (!row) throw httpError(400, "Invalid owner.");
      fields.assigned_user_id = id;
      fields.owner_name = row.name || null;
    }
  }
  if (Object.prototype.hasOwnProperty.call(body, "department")) {
    fields.department = body.department ? String(body.department).trim().slice(0, 150) : null;
  }
  if (Object.prototype.hasOwnProperty.call(body, "priority")) {
    const p = String(body.priority || "");
    if (!GATE2_TASK_PRIORITIES.includes(p)) throw httpError(400, "Invalid priority.");
    fields.priority = p;
  }
  if (Object.prototype.hasOwnProperty.call(body, "start_date")) {
    if (!isValidDateString(body.start_date)) throw httpError(400, "Invalid start date.");
    fields.start_date = body.start_date || null;
  }
  if (Object.prototype.hasOwnProperty.call(body, "end_date")) {
    if (!isValidDateString(body.end_date)) throw httpError(400, "Invalid end date.");
    fields.end_date = body.end_date || null;
  }
  if (Object.prototype.hasOwnProperty.call(body, "progress_percent")) {
    fields.progress_percent = clampProgress(body.progress_percent);
  }
  if (Object.prototype.hasOwnProperty.call(body, "is_milestone")) {
    fields.is_milestone = body.is_milestone ? 1 : 0;
  }
  if (Object.prototype.hasOwnProperty.call(body, "notes")) {
    fields.notes = body.notes ? String(body.notes).trim().slice(0, 2000) : null;
  }
}

async function createGate2Task({ requestId, user, body }) {
  const request = await fetchRequestOrThrow(requestId);
  if (!isGate1Approved(request)) throw httpError(400, "Gate 2 unlocks once this request's Gate 1 review is Approved.");
  if (!(await isGate2Admin(user))) throw httpError(403, "Only a Gate 2 Admin can add new tasks.");
  await ensureGate2TasksInitialized(request, user);

  const body_ = body || {};
  const fields = { title: "", owner_name: null, department: null, priority: "medium", start_date: null, end_date: null, progress_percent: 0, is_milestone: 0, notes: null, assigned_user_id: null };
  await applyCommonTaskFields(fields, body_);
  if (!fields.title) throw httpError(400, "Task description is required.");

  let status = "not_started";
  if (Object.prototype.hasOwnProperty.call(body_, "status")) {
    status = String(body_.status || "not_started");
    if (!GATE2_TASK_STATUSES.includes(status)) throw httpError(400, "Invalid status.");
  }

  const existingCodes = (await db.prepare("SELECT task_code FROM npd_gate2_tasks WHERE request_id = ?").all(requestId)).map((r) => r.task_code);
  const taskCode = nextTaskCode(existingCodes);
  const now = new Date().toISOString();

  const result = await db
    .prepare(
      `INSERT INTO npd_gate2_tasks
         (request_id, task_code, title, owner_name, department, status, priority, start_date, end_date, progress_percent, is_milestone, notes, assigned_user_id, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      requestId,
      taskCode,
      fields.title,
      fields.owner_name,
      fields.department,
      status,
      fields.priority,
      fields.start_date,
      fields.end_date,
      fields.progress_percent,
      fields.is_milestone,
      fields.notes,
      fields.assigned_user_id,
      user.id,
      user.id,
      now,
      now
    );

  if (GATE2_FORWARD_STATUSES.has(status)) {
    // A brand-new task has no dependency rows yet unless depends_on_task_ids
    // was also passed — check those explicitly rather than the (empty) DB
    // state, since we haven't inserted them yet.
    const ids = Array.isArray(body_.depends_on_task_ids) ? body_.depends_on_task_ids.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0) : [];
    if (ids.length > 0) {
      const rows = await db.prepare(`SELECT id, task_code, status FROM npd_gate2_tasks WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids);
      const blocking = rows.filter((r) => r.status !== "completed");
      if (blocking.length > 0) {
        throw httpError(400, `This task depends on ${blocking.map((r) => r.task_code).join(", ")}, which ${blocking.length > 1 ? "aren't" : "isn't"} Completed yet.`);
      }
    }
  }

  const newTaskId = result.lastInsertRowid;
  if (Array.isArray(body_.depends_on_task_ids) && body_.depends_on_task_ids.length > 0) {
    await setTaskDependencies({ requestId, taskId: newTaskId, user, dependsOnTaskIds: body_.depends_on_task_ids, skipStatusRecheck: true });
  }

  // New-owner notification (2026-11-29) — a brand-new task created with an
  // Owner already picked is just as much "you've been assigned this" as
  // picking one later on an existing task (see updateGate2Task).
  if (fields.assigned_user_id) {
    void notifyGate2OwnerAssigned({
      requestId,
      request,
      taskCode,
      taskTitle: fields.title,
      assignedUserId: fields.assigned_user_id,
      actingUser: user,
    }).catch((err) => {
      console.error(`[npd] Gate 2 new-task owner-assigned notification for task ${newTaskId} failed:`, err?.message || err);
    });
  }

  return getGate2Status(requestId, user);
}

async function updateGate2Task({ requestId, taskId, user, body }) {
  const request = await fetchRequestOrThrow(requestId);
  if (!isGate1Approved(request)) throw httpError(400, "Gate 2 unlocks once this request's Gate 1 review is Approved.");

  const task = await db.prepare("SELECT * FROM npd_gate2_tasks WHERE id = ? AND request_id = ? AND deleted_at IS NULL").get(taskId, requestId);
  if (!task) throw httpError(404, "Task not found.");

  const isAdmin = await isGate2Admin(user);
  const isAssignee = task.assigned_user_id != null && Number(task.assigned_user_id) === Number(user?.id);
  if (!isAdmin && !isAssignee) {
    throw httpError(403, "You can only edit a task that's assigned to you.");
  }

  const body_ = body || {};
  if (!isAdmin) {
    const offLimits = Object.keys(body_).filter((k) => !NON_ADMIN_EDITABLE_FIELDS.has(k));
    if (offLimits.length > 0) {
      throw httpError(403, "Only a Gate 2 Admin can change that field — you can edit status, dates, progress, and notes on a task you're the Owner of.");
    }
  }
  const fields = {};
  await applyCommonTaskFields(fields, body_);

  // Cost analysis approval: while waiting for a decision, status and
  // progress are frozen; and it can only reach Completed by being approved.
  if (await costApprovalApplies(task)) {
    const touchesProgress =
      Object.prototype.hasOwnProperty.call(body_, "status") || Object.prototype.hasOwnProperty.call(body_, "progress_percent");
    if (task.approval_status === "pending" && touchesProgress) throw httpError(400, costApprovalLockedMessage());
    if (
      Object.prototype.hasOwnProperty.call(body_, "status") &&
      String(body_.status) === "completed" &&
      task.status !== "completed" &&
      task.approval_status !== "approved"
    ) {
      throw httpError(400, "The cost analysis is completed by approval — upload the cost analysis document and it will be sent to the approvers.");
    }
  }

  let newlyCompleted = false;
  if (Object.prototype.hasOwnProperty.call(body_, "status")) {
    const status = String(body_.status || "");
    if (!GATE2_TASK_STATUSES.includes(status)) throw httpError(400, "Invalid status.");
    if (GATE2_FORWARD_STATUSES.has(status)) {
      await assertDependenciesSatisfied(requestId, taskId);
    }
    newlyCompleted = status === "completed" && task.status !== "completed";
    fields.status = status;
  }

  if (Object.keys(fields).length === 0) return getGate2Status(requestId, user);

  // Capture this before the UPDATE overwrites it, so the owner-assigned
  // notification below can tell "just picked a new Owner" apart from
  // "Owner unchanged, something else on the task was edited."
  const previousAssignedUserId = task.assigned_user_id;

  const setCols = Object.keys(fields);
  const setSql = setCols.map((c) => `${c} = ?`).join(", ");
  const now = new Date().toISOString();
  await db
    .prepare(`UPDATE npd_gate2_tasks SET ${setSql}, updated_by = ?, updated_at = ? WHERE id = ? AND request_id = ?`)
    .run(...setCols.map((c) => fields[c]), user.id, now, taskId, requestId);

  // Gate 2 "ready for you" notification (2026-11-24) — the task this one
  // just completed may be the LAST unfinished dependency standing between
  // some other, downstream task and being fully unblocked. Fire-and-forget,
  // same pattern as every other NPD email; never blocks the save.
  if (newlyCompleted) {
    void notifyDependentsIfUnblocked({ requestId, completedTaskId: taskId, request, actingUser: user }).catch((err) => {
      console.error(`[npd] Gate 2 task-ready notification sweep for task ${taskId} failed:`, err?.message || err);
    });
  }

  // New-owner notification (2026-11-29) — only when the Owner was actually
  // just set or changed to someone real, never on every unrelated edit to a
  // task that already has an Owner.
  if (
    Object.prototype.hasOwnProperty.call(fields, "assigned_user_id") &&
    fields.assigned_user_id != null &&
    Number(fields.assigned_user_id) !== Number(previousAssignedUserId)
  ) {
    void notifyGate2OwnerAssigned({
      requestId,
      request,
      taskCode: task.task_code,
      taskTitle: fields.title || task.title,
      assignedUserId: fields.assigned_user_id,
      actingUser: user,
    }).catch((err) => {
      console.error(`[npd] Gate 2 owner-assigned notification for task ${taskId} failed:`, err?.message || err);
    });
  }

  return getGate2Status(requestId, user);
}

// New-owner notification (2026-11-29) — fires the moment a task's Owner is
// set or changed to a real person, whether that happens at creation or on a
// later edit (see the two call sites above). Fire-and-forget, same pattern
// as every other NPD email; never blocks the save. Distinct from
// notifyDependentsIfUnblocked below, which is about a task becoming
// unblocked, not about being handed it in the first place.
async function notifyGate2OwnerAssigned({ requestId, request, taskCode, taskTitle, assignedUserId, actingUser }) {
  const owner = await db.prepare("SELECT name, email FROM users WHERE id = ?").get(assignedUserId);
  if (!owner?.email) return;

  await logActivity({
    requestId,
    user: actingUser,
    action: "gate2_task_owner_assigned",
    description: `${taskCode} — "${taskTitle}" was assigned to ${owner.name} as Owner.`,
  });

  void email
    .sendGate2TaskAssignedEmail({
      to: owner.email,
      recipientName: owner.name,
      requestNumber: request.request_number,
      customerName: request.customer_name,
      productName: request.product_name,
      taskCode,
      taskTitle,
      requestId,
    })
    .catch((err) => {
      console.error(`[npd] Gate 2 owner-assigned email to ${owner.email} failed:`, err?.message || err);
    });
}

// Called right after a task is marked Completed. Finds every OTHER task on
// this request that lists the just-completed task as a dependency, and for
// each one checks whether ALL of ITS dependencies are now Completed too —
// i.e., whether this was the specific completion that finally unblocked it
// (not just one of several still pending). A dependent only ever crosses
// that line once, on the completion of whichever of its dependencies
// finishes last, so this fires exactly one notification per task, however
// many dependencies it has or in what order they're completed. Only tasks
// still "not_started" and with a real assigned_user_id get emailed — a
// task already in progress, on hold, blocked for an unrelated reason, or
// with no one assigned has nothing useful to notify.
async function notifyDependentsIfUnblocked({ requestId, completedTaskId, request, actingUser }) {
  const dependents = await db
    .prepare(
      `SELECT DISTINCT t.id, t.task_code, t.title, t.status, t.assigned_user_id
       FROM npd_gate2_task_dependencies d
       JOIN npd_gate2_tasks t ON t.id = d.task_id AND t.deleted_at IS NULL
       WHERE d.depends_on_task_id = ?`
    )
    .all(completedTaskId);

  for (const dependent of dependents) {
    if (dependent.status !== "not_started" || !dependent.assigned_user_id) continue;

    const blockers = await db
      .prepare(
        `SELECT t.status FROM npd_gate2_task_dependencies d
         JOIN npd_gate2_tasks t ON t.id = d.depends_on_task_id
         WHERE d.task_id = ? AND t.status <> 'completed'`
      )
      .all(dependent.id);
    if (blockers.length > 0) continue; // still waiting on something else

    const assignee = await db.prepare("SELECT name, email FROM users WHERE id = ?").get(dependent.assigned_user_id);
    if (!assignee?.email) continue;

    await logActivity({
      requestId,
      user: actingUser,
      action: "gate2_task_ready",
      description: `${dependent.task_code} — "${dependent.title}" is now ready to start; all of its dependencies are Completed.`,
    });

    void email
      .sendGate2TaskReadyEmail({
        to: assignee.email,
        recipientName: assignee.name,
        requestNumber: request.request_number,
        customerName: request.customer_name,
        productName: request.product_name,
        taskCode: dependent.task_code,
        taskTitle: dependent.title,
        requestId,
      })
      .catch((err) => {
        console.error(`[npd] Gate 2 task-ready email to ${assignee.email} failed:`, err?.message || err);
      });
  }
}

async function deleteGate2Task({ requestId, taskId, user }) {
  await fetchRequestOrThrow(requestId);
  const task = await db.prepare("SELECT * FROM npd_gate2_tasks WHERE id = ? AND request_id = ? AND deleted_at IS NULL").get(taskId, requestId);
  if (!task) throw httpError(404, "Task not found.");
  if (!(await isGate2Admin(user))) throw httpError(403, "Only a Gate 2 Admin can delete a task.");

  const now = new Date().toISOString();
  await db.prepare("UPDATE npd_gate2_tasks SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ?").run(now, user.id, now, taskId);
  // Clean up any dependency edges touching this task in either direction so
  // no other task is ever permanently stuck waiting on one that's gone.
  await db.prepare("DELETE FROM npd_gate2_task_dependencies WHERE task_id = ? OR depends_on_task_id = ?").run(taskId, taskId);

  return getGate2Status(requestId, user);
}

// Replaces the full dependency set for one task. Validates every id is a
// real, non-deleted task on the SAME request, rejects self-dependency,
// rejects depending on a task created AFTER this one (2026-11-24 — tasks
// are shown and picked in creation order, so "depends on" only ever offers
// earlier tasks in the UI; enforced here too so a direct API call can't
// create a backwards dependency the picker would never have allowed), and
// rejects anything that would create a cycle (A depends on B which,
// directly or transitively, already depends on A) by walking the existing
// graph for this request before writing the new edges — redundant with the
// id-ordering check above in practice (a strictly-earlier-only dependency
// can never cycle back), but kept as a defensive backstop.
async function setTaskDependencies({ requestId, taskId, user, dependsOnTaskIds, skipStatusRecheck }) {
  await fetchRequestOrThrow(requestId);
  const task = await db.prepare("SELECT * FROM npd_gate2_tasks WHERE id = ? AND request_id = ? AND deleted_at IS NULL").get(taskId, requestId);
  if (!task) throw httpError(404, "Task not found.");
  if (!(await isGate2Admin(user))) throw httpError(403, "Only a Gate 2 Admin can change task dependencies.");

  const ids = Array.isArray(dependsOnTaskIds) ? [...new Set(dependsOnTaskIds.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))] : [];
  if (ids.includes(Number(taskId))) throw httpError(400, "A task can't depend on itself.");

  if (ids.length > 0) {
    const placeholders = ids.map(() => "?").join(",");
    const rows = await db.prepare(`SELECT id FROM npd_gate2_tasks WHERE request_id = ? AND deleted_at IS NULL AND id IN (${placeholders})`).all(requestId, ...ids);
    if (rows.length !== ids.length) throw httpError(400, "One of the selected dependencies isn't a task on this request.");

    const laterIds = ids.filter((id) => id >= Number(taskId));
    if (laterIds.length > 0) throw httpError(400, "A task can only depend on an earlier task in the list, not one added after it.");

    // Build the existing dependency graph for this request (excluding this
    // task's own current edges, since we're about to replace them), then
    // make sure none of the proposed new edges creates a cycle back to
    // this task.
    const allTasks = await db.prepare("SELECT id FROM npd_gate2_tasks WHERE request_id = ? AND deleted_at IS NULL").all(requestId);
    const allIds = allTasks.map((t) => t.id);
    const edgeRows = await db
      .prepare(`SELECT task_id, depends_on_task_id FROM npd_gate2_task_dependencies WHERE task_id IN (${allIds.map(() => "?").join(",") || "NULL"}) AND task_id <> ?`)
      .all(...allIds, taskId);
    const adjacency = new Map();
    for (const row of edgeRows) {
      if (!adjacency.has(row.task_id)) adjacency.set(row.task_id, []);
      adjacency.get(row.task_id).push(row.depends_on_task_id);
    }

    for (const candidateId of ids) {
      // If candidateId can already reach taskId by following "depends on"
      // edges, adding taskId -> candidateId would close a cycle.
      const seen = new Set([candidateId]);
      const stack = [candidateId];
      let cycles = false;
      while (stack.length > 0) {
        const current = stack.pop();
        if (current === Number(taskId)) {
          cycles = true;
          break;
        }
        for (const next of adjacency.get(current) || []) {
          if (!seen.has(next)) {
            seen.add(next);
            stack.push(next);
          }
        }
      }
      if (cycles) {
        const codeRow = await db.prepare("SELECT task_code FROM npd_gate2_tasks WHERE id = ?").get(candidateId);
        throw httpError(400, `That would create a dependency cycle through ${codeRow ? codeRow.task_code : "another task"}.`);
      }
    }
  }

  await db.prepare("DELETE FROM npd_gate2_task_dependencies WHERE task_id = ?").run(taskId);
  const now = new Date().toISOString();
  for (const dependsOnId of ids) {
    try {
      await db.prepare("INSERT INTO npd_gate2_task_dependencies (task_id, depends_on_task_id, created_at) VALUES (?, ?, ?)").run(taskId, dependsOnId, now);
    } catch {
      // Duplicate in the input list — ids was already de-duplicated above,
      // so this is just extra safety.
    }
  }

  // If this task is currently sitting In Progress/Completed and the new
  // dependency set is no longer satisfied, that's left alone deliberately
  // (no silent auto-revert — see the design note at the top of this file).
  // skipStatusRecheck is only used right after creation, where the status/
  // dependency check already happened together in createGate2Task.
  void skipStatusRecheck;

  return getGate2Status(requestId, user);
}

async function submitForGate2Review({ requestId, user, approverUserIds }) {
  const request = await fetchRequestOrThrow(requestId);
  if (!isGate1Approved(request)) throw httpError(400, "Gate 2 unlocks once this request's Gate 1 review is Approved.");
  if (!(await isGate2Admin(user))) throw httpError(403, "Only a Gate 2 Admin can submit this for Gate 2 review.");

  await ensureGate2TasksInitialized(request, user);
  const tasks = await db.prepare("SELECT * FROM npd_gate2_tasks WHERE request_id = ? AND deleted_at IS NULL").all(requestId);
  if (tasks.length === 0) throw httpError(400, "Add at least one task before submitting for Gate 2 review.");

  const notCompleted = tasks.filter((t) => t.status !== "completed");
  if (notCompleted.length > 0) {
    throw httpError(400, `All tasks must be Completed before submitting (${notCompleted.length} not there yet).`);
  }

  const ids = Array.isArray(approverUserIds)
    ? [...new Set(approverUserIds.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  if (ids.length === 0) throw httpError(400, "Pick at least one person to send this to.");

  const rosterRows = await db.prepare("SELECT user_id FROM npd_slt_users").all();
  const rosterIds = new Set(rosterRows.map((r) => r.user_id));
  for (const id of ids) {
    if (!rosterIds.has(id)) throw httpError(400, "One of the selected approvers is not on the SLT roster.");
  }

  const now = new Date().toISOString();
  await db.prepare("DELETE FROM npd_gate2_approvers WHERE request_id = ?").run(requestId);
  for (const uid of ids) {
    await db.prepare("INSERT INTO npd_gate2_approvers (request_id, user_id, assigned_at) VALUES (?, ?, ?)").run(requestId, uid, now);
  }

  await db
    .prepare(
      `UPDATE npd_requests SET gate2_status = 'pending_review', gate2_submitted_for_review_at = ?, gate2_submitted_by = ?,
         gate2_decision_by = NULL, gate2_decision_at = NULL, updated_at = ? WHERE id = ?`
    )
    .run(now, user.id, now, requestId);

  await logActivity({
    requestId,
    user,
    action: "gate2_submitted_for_review",
    description: `${user.name} submitted ${request.request_number} for Gate 2 sign-off.`,
  });

  // Fire-and-forget, one per approver — same pattern as Gate 1's
  // submitForReview in npdWorkflow.service.js (sendSltReviewRequestedEmail).
  const roster = await listSltUsers();
  const chosenApprovers = roster.filter((r) => ids.includes(Number(r.user_id)));
  for (const approver of chosenApprovers) {
    void email
      .sendGate2ReviewRequestedEmail({
        to: approver.email,
        recipientName: approver.name,
        requesterName: user?.name,
        requestNumber: request.request_number,
        customerName: request.customer_name,
        productName: request.product_name,
        requestId,
      })
      .catch((err) => {
        console.error(`[npd] Gate 2 review-requested email to ${approver.email} failed:`, err?.message || err);
      });
  }

  return getGate2Status(requestId, user);
}

async function recordGate2Decision({ requestId, user, decision }) {
  if (!GATE2_DECISIONS.includes(decision)) throw httpError(400, "Invalid decision.");
  const request = await fetchRequestOrThrow(requestId);
  if (request.gate2_status !== "pending_review") throw httpError(400, "This request isn't currently pending Gate 2 review.");

  if (!canOverride(user)) {
    const assignment = await db
      .prepare("SELECT * FROM npd_gate2_approvers WHERE request_id = ? AND user_id = ? AND decided_at IS NULL")
      .get(requestId, user.id);
    if (!assignment) throw httpError(403, "This request wasn't sent to you for Gate 2 review.");
  }

  const now = new Date().toISOString();
  await db
    .prepare("UPDATE npd_requests SET gate2_status = ?, gate2_decision_by = ?, gate2_decision_at = ?, updated_at = ? WHERE id = ?")
    .run(decision, user.id, now, now, requestId);
  await db.prepare("UPDATE npd_gate2_approvers SET decided_at = ? WHERE request_id = ? AND user_id = ?").run(now, requestId, user.id);

  await logActivity({
    requestId,
    user,
    action: "gate2_decision_recorded",
    description: `${user.name} recorded "${GATE2_DECISION_LABELS[decision]}" for ${request.request_number}'s Gate 2 review.`,
  });

  // Let the requester know their Gate 2 submission got a decision —
  // fire-and-forget, same pattern as Gate 1's recordDecision in
  // npdWorkflow.service.js (sendSltDecisionEmail).
  const requester = request.created_by ? await db.prepare("SELECT name, email FROM users WHERE id = ?").get(request.created_by) : null;
  if (requester?.email) {
    void email
      .sendGate2DecisionEmail({
        to: requester.email,
        recipientName: requester.name,
        decidedByName: user?.name,
        requestNumber: request.request_number,
        customerName: request.customer_name,
        productName: request.product_name,
        decisionLabel: GATE2_DECISION_LABELS[decision],
        requestId,
      })
      .catch((err) => {
        console.error(`[npd] Gate 2 decision email to ${requester.email} failed:`, err?.message || err);
      });
  }

  return getGate2Status(requestId, user);
}

async function listMyPendingGate2Decisions(user) {
  if (!user) return [];
  return db
    .prepare(
      `SELECT r.id, r.request_number, r.product_name, r.customer_name, r.created_by, u.name AS created_by_name
       FROM npd_gate2_approvers a
       JOIN npd_requests r ON r.id = a.request_id AND r.deleted_at IS NULL
       LEFT JOIN users u ON u.id = r.created_by
       WHERE a.user_id = ? AND a.decided_at IS NULL AND r.gate2_status = 'pending_review'
       ORDER BY a.assigned_at ASC`
    )
    .all(user.id);
}

// Stateless "tasks ready for you" dashboard query (2026-11-24) — mirrors
// listMyPendingGate2Decisions above. Not a notification log; recomputed
// fresh from current state each time, same as the rest of this app's
// "Needs my X" panels. A task counts as ready when: it's assigned to this
// user, hasn't been started yet, has at least one dependency, and every one
// of those dependencies is now Completed.
async function listMyReadyGate2Tasks(user) {
  if (!user) return [];
  return db
    .prepare(
      `SELECT t.id, t.task_code, t.title, t.request_id, r.request_number, r.product_name, r.customer_name
       FROM npd_gate2_tasks t
       JOIN npd_requests r ON r.id = t.request_id AND r.deleted_at IS NULL
       WHERE t.assigned_user_id = ? AND t.deleted_at IS NULL AND t.status = 'not_started'
         AND EXISTS (SELECT 1 FROM npd_gate2_task_dependencies d WHERE d.task_id = t.id)
         AND NOT EXISTS (
           SELECT 1 FROM npd_gate2_task_dependencies d2
           JOIN npd_gate2_tasks dep ON dep.id = d2.depends_on_task_id
           WHERE d2.task_id = t.id AND dep.status <> 'completed'
         )
       ORDER BY t.updated_at DESC`
    )
    .all(user.id);
}

// Cost analysis waiting for this user's approval (2026-12-30) — portal side
// of the approval request; same stateless shape as listMyReadyGate2Tasks.
async function listMyPendingCostApprovals(user) {
  if (!user) return [];
  if (!(await isCostApprover(user))) return [];
  return db
    .prepare(
      `SELECT t.id, t.task_code, t.title, t.request_id, t.approval_requested_at, r.request_number, r.product_name, r.customer_name,
              u.name AS requested_by_name
       FROM npd_gate2_tasks t
       JOIN npd_requests r ON r.id = t.request_id AND r.deleted_at IS NULL
       LEFT JOIN users u ON u.id = t.approval_requested_by
       WHERE t.deleted_at IS NULL AND t.approval_status = 'pending' AND UPPER(t.task_code) = ?
       ORDER BY t.approval_requested_at ASC`
    )
    .all(COST_ANALYSIS_TASK_CODE);
}

// Cost analysis sent back to this user (they're the task's Owner) and not
// yet re-uploaded — portal side of the rejection notice.
async function listMyReturnedCostAnalyses(user) {
  if (!user) return [];
  return db
    .prepare(
      `SELECT t.id, t.task_code, t.title, t.request_id, t.approval_comment, t.approval_decided_at, r.request_number, r.product_name, r.customer_name,
              u.name AS decided_by_name
       FROM npd_gate2_tasks t
       JOIN npd_requests r ON r.id = t.request_id AND r.deleted_at IS NULL
       LEFT JOIN users u ON u.id = t.approval_decided_by
       WHERE t.deleted_at IS NULL AND t.approval_status = 'rejected' AND t.assigned_user_id = ? AND UPPER(t.task_code) = ?
       ORDER BY t.approval_decided_at DESC`
    )
    .all(user.id, COST_ANALYSIS_TASK_CODE);
}

// ─── Gate 2 Owner options (admin-managed) ──────────────────────────────────
// A standing, admin-curated reference list for the Owner field's autocomplete
// — supplements (never replaces) the per-project "names already typed on this
// request" suggestions already built into NpdGate2Panel.jsx. owner_name stays
// free text everywhere; this is purely a suggestion source, same relationship
// npd_gate3_task_library has to the Gate 3 Launch Plan (a template, not a
// live link), just without the copy-on-add step since there's nothing to
// snapshot — a name here just appears in the datalist for anyone to pick.

async function ensureOwnerOptionsSeeded() {
  const row = await db.prepare("SELECT COUNT(*) AS c FROM npd_gate2_owner_options").get();
  if (Number(row?.c) > 0) return;
  const now = new Date().toISOString();
  for (let i = 0; i < DEFAULT_OWNER_OPTIONS.length; i++) {
    try {
      await db
        .prepare(
          `INSERT INTO npd_gate2_owner_options (name, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?)`
        )
        .run(DEFAULT_OWNER_OPTIONS[i], i, now, now);
    } catch {
      // Two people opening the admin page for the first time at once — the
      // UNIQUE(name) constraint rejects the loser; the row already exists.
    }
  }
}

async function listGate2OwnerOptions() {
  await ensureOwnerOptionsSeeded();
  return db.prepare("SELECT * FROM npd_gate2_owner_options ORDER BY sort_order ASC, name ASC").all();
}

async function createGate2OwnerOption({ user, body }) {
  await ensureOwnerOptionsSeeded();
  const name = String(body?.name || "").trim();
  if (!name) throw httpError(400, "Name is required.");
  const rows = await db.prepare("SELECT COALESCE(MAX(sort_order), -1) AS m FROM npd_gate2_owner_options").get();
  const now = new Date().toISOString();
  try {
    await db
      .prepare(
        `INSERT INTO npd_gate2_owner_options (name, sort_order, created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(name.slice(0, 150), Number(rows?.m ?? -1) + 1, user.id, user.id, now, now);
  } catch {
    throw httpError(400, "That name is already on the list.");
  }
  return listGate2OwnerOptions();
}

async function updateGate2OwnerOption({ id, user, body }) {
  const existing = await db.prepare("SELECT * FROM npd_gate2_owner_options WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Owner option not found.");
  const name = String(body?.name || "").trim();
  if (!name) throw httpError(400, "Name is required.");
  const now = new Date().toISOString();
  try {
    await db
      .prepare("UPDATE npd_gate2_owner_options SET name = ?, updated_by = ?, updated_at = ? WHERE id = ?")
      .run(name.slice(0, 150), user.id, now, id);
  } catch {
    throw httpError(400, "That name is already on the list.");
  }
  return listGate2OwnerOptions();
}

async function deleteGate2OwnerOption({ id }) {
  const existing = await db.prepare("SELECT * FROM npd_gate2_owner_options WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Owner option not found.");
  // Hard delete is safe — this list is only ever read as a suggestion source
  // for the free-text Owner field, never referenced by id anywhere else.
  await db.prepare("DELETE FROM npd_gate2_owner_options WHERE id = ?").run(id);
  return listGate2OwnerOptions();
}

module.exports = {
  GATE2_TASK_STATUSES,
  GATE2_TASK_STATUS_LABELS,
  GATE2_TASK_PRIORITIES,
  GATE2_DECISIONS,
  GATE2_DECISION_LABELS,
  getGate2Status,
  createGate2Task,
  updateGate2Task,
  deleteGate2Task,
  setTaskDependencies,
  addTaskAttachment,
  deleteTaskAttachment,
  submitForGate2Review,
  recordGate2Decision,
  listMyPendingGate2Decisions,
  listAssignableUsers,
  listMyReadyGate2Tasks,
  listGate2OwnerOptions,
  createGate2OwnerOption,
  updateGate2OwnerOption,
  deleteGate2OwnerOption,
  isGate2Admin,
  listGate2Admins,
  addGate2Admin,
  removeGate2Admin,
  decideCostAnalysis,
  listCostApprovers,
  addCostApprover,
  removeCostApprover,
  listMyPendingCostApprovals,
  listMyReturnedCostAnalyses,
};
