const { db } = require("../config/db");
const npdWorkflow = require("./npdWorkflow.service");
const email = require("./email.service");

const { httpError, canOverride, logActivity } = npdWorkflow;

// ─── Gate 3 — Launch Execution Tracker (built 2026-11-24) ──────────────────
// Source: Launch_Project_Tracker.xlsx, Garima's third and final gate
// workbook (Gate 1 = Launch Scorecard, Gate 2 = Action Tracker, Gate 3 =
// this). Structure of the source file: a "Task Library" tab (a master list
// of every possible launch-gate task, with suggested department/duration/
// predecessor — "pick from here for each project"), a "Launch Plan" tab
// (the actual per-project task list, one row per task, with planned/actual
// dates and a Status Override), a "Project Dashboard" tab (one row per
// project, rolling up task counts, delay, and an Overall Status), and a
// "Gantt View" tab (a visual calendar of one project's tasks — not
// reproduced here; the request-detail task table plus the project summary
// below cover the same information more usably than a cell-by-cell weekly
// grid would in a web UI).
//
// Design, carried over 1:1 from the workbook's own formulas (see the big
// block comment above computeDerivedFields for the exact mapping), with
// these deliberate choices:
// - Gate 3 unlocks once gate2_status is 'approved' — same pattern as Gate 2
//   unlocking off Gate 1's review_status.
// - The Task Library is a copy-from template, not a live-linked reference:
//   adding a library row to a project's Launch Plan snapshots its
//   department/task name/predecessor at that moment (see
//   createGate3TasksFromLibrary). Editing or deleting a library row later
//   never changes a task already added to any request — exactly what the
//   workbook's own instructions say ("Durations/predecessors are suggested
//   defaults — confirm with each department... adjust per project on the
//   Launch Plan").
// - predecessor_step is this request's own LOCAL step numbering (unique per
//   request, not global) — mirrors the workbook's Project|Step# lookup key.
//   Pointing at a step number that isn't actually on this request (e.g. the
//   library's suggested predecessor wasn't added, or the predecessor task
//   was later deleted) is not an error — dependencyCheck surfaces it as
//   "Pred. step not in this project", exactly like the sheet's own
//   #N/A-handling formula.
// - status / delay_days / forecast_end / earliest_start / dependency_check
//   are NEVER stored — they're computed fresh on every read from
//   planned/actual dates + status_override + today's date, exactly like the
//   workbook's formula columns. This is the same "derived, not persisted"
//   choice as sltCalendar.service.js's displayId and Gate 2's duration_days/
//   blocked_by_dependency.
// - No separate "submit for review / decision" round like Gates 1 and 2 —
//   the source workbook has no sign-off step for this tab at all, it's pure
//   operational tracking. The one closing action this module adds beyond
//   the workbook is an explicit "Mark Launch Complete" (markGate3Complete),
//   gated on every active task being Complete, logged to the activity feed
//   and emailed to the requester — a small, additive close-out signal the
//   workbook itself has no equivalent of, since nothing else in this app
//   currently marks an NPD request as fully launched.

const STATUS_OVERRIDES = ["on_hold", "complete"];

// The workbook's own 26-row "Task Library" tab, seeded once (lazily, on
// first read) exactly as the source file has it — including the one note
// that was actually present ("Durations/predecessors are suggested
// defaults — confirm with each department"). Purely a starting point: any
// of these rows can be edited or removed afterward from the admin page, and
// new ones added, without affecting anything already copied onto a
// project's Launch Plan (see the design note above).
const DEFAULT_TASK_LIBRARY = Object.freeze([
  { step: 1, department: "FSQ", task: "RM Supplier Approval", duration: 5, predecessor: null, notes: "Durations/predecessors are suggested defaults — confirm with each department" },
  { step: 2, department: "FSQ", task: "RM Product Specification Approval", duration: 3, predecessor: 1, notes: null },
  { step: 3, department: "FSQ", task: "HACCP Product Flow", duration: 3, predecessor: 2, notes: null },
  { step: 4, department: "FSQ", task: "HACCP Plant Diagram", duration: 2, predecessor: 3, notes: null },
  { step: 5, department: "FSQ", task: "Label Verification", duration: 3, predecessor: 2, notes: null },
  { step: 6, department: "FSQ", task: "Packaging Validation", duration: 3, predecessor: 5, notes: null },
  { step: 7, department: "FSQ", task: "Adding Equipment to food safety program incl. SOPs and Sanitation SOP", duration: 5, predecessor: 9, notes: null },
  { step: 8, department: "FSQ", task: "Process Control Parameters - Product", duration: 3, predecessor: 3, notes: null },
  { step: 9, department: "Maintenance", task: "Equipment Commissioning", duration: 5, predecessor: null, notes: null },
  { step: 10, department: "Production", task: "PLU Setup (FG, WIP and RM)", duration: 2, predecessor: 2, notes: null },
  { step: 11, department: "Production", task: "Routing Setup", duration: 2, predecessor: 10, notes: null },
  { step: 12, department: "Production", task: "SOP for Production Process", duration: 3, predecessor: 8, notes: null },
  { step: 13, department: "Production", task: "Production SOP and Process Control Training Signoff", duration: 2, predecessor: 12, notes: null },
  { step: 14, department: "Warehouse", task: "Packaging Setup", duration: 2, predecessor: 6, notes: null },
  { step: 15, department: "Warehouse", task: "PLU Setup", duration: 1, predecessor: 10, notes: null },
  { step: 16, department: "Warehouse", task: "FSQ Vendor and Product Approval", duration: 3, predecessor: 1, notes: null },
  { step: 17, department: "Finance", task: "Customer Setup in BC", duration: 2, predecessor: null, notes: null },
  { step: 18, department: "Finance", task: "Credit Application", duration: 5, predecessor: 17, notes: null },
  { step: 19, department: "Finance", task: "Vendor Setup in BC", duration: 2, predecessor: 16, notes: null },
  { step: 20, department: "Finance", task: "Vendor Bank Validation", duration: 2, predecessor: 19, notes: null },
  { step: 21, department: "Finance", task: "Costing Validation", duration: 3, predecessor: 11, notes: null },
  { step: 22, department: "IT", task: "EDI Setup", duration: 5, predecessor: 17, notes: null },
  { step: 23, department: "IT", task: "Label Setup", duration: 2, predecessor: 5, notes: null },
  { step: 24, department: "IT", task: "Scheduling Tool Update", duration: 1, predecessor: 11, notes: null },
  { step: 25, department: "IT", task: "MRP Tool Update", duration: 1, predecessor: 10, notes: null },
  { step: 26, department: "IT", task: "DOR Tool Update", duration: 1, predecessor: 11, notes: null },
]);

function isGate2Approved(request) {
  return !!request && request.gate2_status === "approved";
}

// ─── Gate 3 Admins (2026-11-27) ─────────────────────────────────────────────
// Same pattern as Gate 2's admin roster (see npdGate2.service.js): full
// add/edit/delete control over every request's launch plan, plus Mark
// Complete/Reopen. A non-admin with ordinary NPD access can still view every
// task read-only, and can still edit a handful of fields (status_override,
// planned/actual dates, notes, owner_name) on a task whose real "Assigned
// to" is them — see updateGate3Task below for the exact allowed-fields list.
// Full admins (ADMIN_GRANT_KEYS.NPD) always count as a Gate 3 Admin too.
const NON_ADMIN_EDITABLE_FIELDS = new Set(["status_override", "planned_start", "planned_end", "actual_start", "actual_end", "notes", "owner_name"]);

async function isGate3Admin(user) {
  if (!user) return false;
  if (canOverride(user)) return true;
  const row = await db.prepare("SELECT 1 FROM npd_gate3_admins WHERE user_id = ?").get(user.id);
  return !!row;
}

async function listGate3Admins() {
  return db
    .prepare("SELECT a.user_id, u.name, u.email FROM npd_gate3_admins a JOIN users u ON u.id = a.user_id ORDER BY u.name ASC")
    .all();
}

async function addGate3Admin(userId) {
  const n = Number(userId);
  if (!Number.isInteger(n) || n < 1) throw httpError(400, "Invalid user.");
  await db.prepare("INSERT OR IGNORE INTO npd_gate3_admins (user_id) VALUES (?)").run(n);
  return listGate3Admins();
}

async function removeGate3Admin(userId) {
  await db.prepare("DELETE FROM npd_gate3_admins WHERE user_id = ?").run(Number(userId));
  return listGate3Admins();
}

function isValidDateString(s) {
  if (!s) return true; // null/blank is allowed
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s));
}

function todayDateString() {
  return new Date().toISOString().slice(0, 10);
}

// Whole-day difference between two YYYY-MM-DD strings (b - a), ignoring
// time-of-day — matches the workbook's own date-cell subtraction.
function diffDays(a, b) {
  const da = new Date(`${a}T00:00:00Z`).getTime();
  const db_ = new Date(`${b}T00:00:00Z`).getTime();
  return Math.round((db_ - da) / 86400000);
}

// Excel WORKDAY(date, days): the date `days` working days after `date`,
// skipping Saturdays/Sundays (no holiday calendar — the source workbook
// didn't define one either). Used only for Earliest Start, an informational
// hint column — it doesn't gate or block anything.
function addWorkdays(dateStr, days) {
  let d = new Date(`${dateStr}T00:00:00Z`);
  let remaining = days;
  while (remaining > 0) {
    d = new Date(d.getTime() + 86400000);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) remaining--;
  }
  return d.toISOString().slice(0, 10);
}

// ─── Status / delay / forecast-end / dependency-check engine ──────────────
// Mirrors the Launch Plan tab's Status / Delay (days) / Forecast End /
// Earliest Start / Dependency Check formula columns exactly (see the design
// comment at the top of this file). Two passes: pass 1 computes each task's
// own status/delay/forecast end (needs nothing from other tasks); pass 2
// computes earliest_start/dependency_check, which look up each task's
// PREDECESSOR's pass-1 results by step_number.
function computeDerivedFields(tasks, todayStr) {
  const pass1 = tasks.map((t) => {
    const planDays = t.planned_start && t.planned_end ? diffDays(t.planned_start, t.planned_end) + 1 : null;

    let status;
    if (t.status_override === "on_hold") {
      status = "On Hold";
    } else if (t.actual_end || t.status_override === "complete") {
      status = t.actual_end && t.planned_end && t.actual_end > t.planned_end ? "Complete - Late" : "Complete";
    } else if (t.actual_start) {
      status = t.planned_end && todayStr > t.planned_end ? "Overdue" : "In Progress";
    } else if (!t.planned_start || !t.planned_end) {
      status = "Not Scheduled";
    } else if (todayStr > t.planned_end) {
      status = "Overdue";
    } else if (todayStr > t.planned_start) {
      status = "Late Start";
    } else {
      status = "Not Started";
    }

    let delayDays = null;
    if (status !== "On Hold" && t.planned_end) {
      if (t.actual_end) delayDays = Math.max(0, diffDays(t.planned_end, t.actual_end));
      else if (status.startsWith("Complete")) delayDays = 0;
      else delayDays = Math.max(0, diffDays(t.planned_end, todayStr));
    }

    let forecastEnd = null;
    if (t.actual_end) forecastEnd = t.actual_end;
    else if (t.planned_end) forecastEnd = status.startsWith("Complete") ? t.planned_end : t.planned_end > todayStr ? t.planned_end : todayStr;

    return { ...t, plan_days: planDays, status, delay_days: delayDays, forecast_end: forecastEnd };
  });

  const byStep = new Map(pass1.map((t) => [t.step_number, t]));

  return pass1.map((t) => {
    if (t.predecessor_step === null || t.predecessor_step === undefined) {
      return { ...t, earliest_start: null, dependency_check: null };
    }
    const pred = byStep.get(t.predecessor_step);
    if (!pred) {
      return { ...t, earliest_start: null, dependency_check: "Pred. step not in this project" };
    }
    const earliestStart = pred.forecast_end ? addWorkdays(pred.forecast_end, 1) : null;

    let dependencyCheck;
    if (t.status.startsWith("Complete") || t.actual_start) {
      dependencyCheck = "OK";
    } else if (!t.planned_start) {
      dependencyCheck = null;
    } else if (pred.planned_end && t.planned_start <= pred.planned_end) {
      dependencyCheck = "⚠ Starts before predecessor ends";
    } else if (earliestStart && earliestStart > t.planned_start) {
      dependencyCheck = "⚠ Predecessor late – start at risk";
    } else {
      dependencyCheck = "OK";
    }

    return { ...t, earliest_start: earliestStart, dependency_check: dependencyCheck };
  });
}

// Mirrors the "Project Dashboard" tab's per-project row exactly (Tasks /
// Complete / % Done / In Progress / Late Start / Overdue / Max Delay / Plan
// Start / Plan End / Forecast End / Dependency Warnings / Overall Status).
function computeSummary(derivedTasks) {
  const totalTasks = derivedTasks.length;
  if (totalTasks === 0) {
    return {
      totalTasks: 0,
      completeCount: 0,
      percentDone: null,
      inProgressCount: 0,
      lateStartCount: 0,
      overdueCount: 0,
      maxDelayDays: 0,
      planStart: null,
      planEnd: null,
      forecastEnd: null,
      dependencyWarnings: 0,
      overallStatus: null,
    };
  }

  const completeCount = derivedTasks.filter((t) => t.status.startsWith("Complete")).length;
  const inProgressCount = derivedTasks.filter((t) => t.status === "In Progress").length;
  const lateStartCount = derivedTasks.filter((t) => t.status === "Late Start").length;
  const overdueCount = derivedTasks.filter((t) => t.status === "Overdue").length;
  const maxDelayDays = derivedTasks.reduce((m, t) => Math.max(m, t.delay_days || 0), 0);
  const dependencyWarnings = derivedTasks.filter((t) => typeof t.dependency_check === "string" && t.dependency_check.startsWith("⚠")).length;

  const starts = derivedTasks.map((t) => t.planned_start).filter(Boolean);
  const ends = derivedTasks.map((t) => t.planned_end).filter(Boolean);
  const forecasts = derivedTasks.map((t) => t.forecast_end).filter(Boolean);
  const planStart = starts.length ? starts.reduce((a, b) => (a < b ? a : b)) : null;
  const planEnd = ends.length ? ends.reduce((a, b) => (a > b ? a : b)) : null;
  const forecastEnd = forecasts.length ? forecasts.reduce((a, b) => (a > b ? a : b)) : null;

  let overallStatus;
  if (completeCount === totalTasks) overallStatus = "Complete";
  else if (overdueCount > 0) overallStatus = "Behind";
  else if (lateStartCount + dependencyWarnings > 0) overallStatus = "At Risk";
  else overallStatus = "On Track";

  return {
    totalTasks,
    completeCount,
    percentDone: completeCount / totalTasks,
    inProgressCount,
    lateStartCount,
    overdueCount,
    maxDelayDays,
    planStart,
    planEnd,
    forecastEnd,
    dependencyWarnings,
    overallStatus,
  };
}

async function fetchRequestOrThrow(requestId) {
  const request = await db.prepare("SELECT * FROM npd_requests WHERE id = ? AND deleted_at IS NULL").get(requestId);
  if (!request) throw httpError(404, "Request not found.");
  return request;
}

async function loadGate3Tasks(requestId) {
  return db.prepare("SELECT * FROM npd_gate3_tasks WHERE request_id = ? AND deleted_at IS NULL ORDER BY step_number ASC").all(requestId);
}

async function nextStepNumber(requestId, preferred) {
  const rows = await db.prepare("SELECT step_number FROM npd_gate3_tasks WHERE request_id = ?").all(requestId);
  const taken = new Set(rows.map((r) => Number(r.step_number)));
  let n;
  if (Number.isInteger(preferred) && preferred > 0) {
    n = preferred;
  } else {
    n = (rows.length ? Math.max(...rows.map((r) => Number(r.step_number))) : 0) + 1;
  }
  while (taken.has(n)) n++;
  return n;
}

async function getGate3Status(requestId, user) {
  const request = await fetchRequestOrThrow(requestId);
  const isAdmin = await isGate3Admin(user);

  if (!isGate2Approved(request)) {
    return {
      locked: true,
      tasks: [],
      summary: computeSummary([]),
      gate3_status: null,
      gate3_started_at: null,
      gate3_completed_at: null,
      gate3_completed_by_name: null,
      is_gate3_admin: isAdmin,
    };
  }

  const rawTasks = await loadGate3Tasks(requestId);
  const tasks = computeDerivedFields(rawTasks, todayDateString());
  const summary = computeSummary(tasks);

  const completedBy = request.gate3_completed_by ? await db.prepare("SELECT name FROM users WHERE id = ?").get(request.gate3_completed_by) : null;

  return {
    locked: false,
    tasks: tasks.map((t) => ({
      ...t,
      can_edit: isAdmin || (t.assigned_user_id != null && Number(t.assigned_user_id) === Number(user?.id)),
    })),
    summary,
    allCompleted: tasks.length > 0 && tasks.every((t) => t.status.startsWith("Complete")),
    gate3_status: request.gate3_status,
    gate3_started_at: request.gate3_started_at,
    gate3_completed_at: request.gate3_completed_at,
    gate3_completed_by_name: completedBy?.name || null,
    is_gate3_admin: isAdmin,
  };
}

// Marks Gate 3 "in progress" the first time a task is ever added to a
// request — purely informational (drives the badge on the detail page); it
// is never required for the task CRUD below to work.
async function markStartedIfNeeded(requestId, request) {
  if (request.gate3_status) return;
  const now = new Date().toISOString();
  await db.prepare("UPDATE npd_requests SET gate3_status = 'in_progress', gate3_started_at = ?, updated_at = ? WHERE id = ?").run(now, now, requestId);
}

async function applyCommonTaskFields(fields, body) {
  if (Object.prototype.hasOwnProperty.call(body, "department")) {
    fields.department = body.department ? String(body.department).trim().slice(0, 150) : null;
  }
  if (Object.prototype.hasOwnProperty.call(body, "task_name")) {
    const name = String(body.task_name || "").trim();
    if (!name) throw httpError(400, "Task name is required.");
    fields.task_name = name.slice(0, 1000);
  }
  if (Object.prototype.hasOwnProperty.call(body, "owner_name")) {
    fields.owner_name = body.owner_name ? String(body.owner_name).trim().slice(0, 200) : null;
  }
  // "Assigned to" (2026-11-27) — a separate, optional real-user field,
  // mirroring Gate 2's assigned_user_id exactly (see the migration comment
  // in postgres.js/sqlite.js). Only drives notifications and the per-task
  // "can edit" check; never required.
  if (Object.prototype.hasOwnProperty.call(body, "assigned_user_id")) {
    const raw = body.assigned_user_id;
    if (raw === null || raw === "" || raw === undefined) {
      fields.assigned_user_id = null;
    } else {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0) throw httpError(400, "Invalid assignee.");
      const row = await db.prepare("SELECT id FROM users WHERE id = ?").get(id);
      if (!row) throw httpError(400, "Invalid assignee.");
      fields.assigned_user_id = id;
    }
  }
  if (Object.prototype.hasOwnProperty.call(body, "predecessor_step")) {
    const p = body.predecessor_step;
    if (p === null || p === "" || p === undefined) {
      fields.predecessor_step = null;
    } else {
      const n = Number(p);
      if (!Number.isInteger(n) || n < 1) throw httpError(400, "Invalid predecessor step.");
      fields.predecessor_step = n;
    }
  }
  for (const key of ["planned_start", "planned_end", "actual_start", "actual_end"]) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      if (!isValidDateString(body[key])) throw httpError(400, `Invalid date for ${key.replace(/_/g, " ")}.`);
      fields[key] = body[key] || null;
    }
  }
  if (Object.prototype.hasOwnProperty.call(body, "status_override")) {
    const v = body.status_override || null;
    if (v !== null && !STATUS_OVERRIDES.includes(v)) throw httpError(400, "Invalid status override.");
    fields.status_override = v;
  }
  if (Object.prototype.hasOwnProperty.call(body, "notes")) {
    fields.notes = body.notes ? String(body.notes).trim().slice(0, 2000) : null;
  }
}

async function createGate3CustomTask({ requestId, user, body }) {
  const request = await fetchRequestOrThrow(requestId);
  if (!isGate2Approved(request)) throw httpError(400, "Gate 3 unlocks once this request's Gate 2 review is Approved.");
  if (!(await isGate3Admin(user))) throw httpError(403, "Only a Gate 3 Admin can add new tasks.");

  const body_ = body || {};
  const fields = { department: null, task_name: "", owner_name: null, assigned_user_id: null, predecessor_step: null, planned_start: null, planned_end: null, actual_start: null, actual_end: null, status_override: null, notes: null };
  await applyCommonTaskFields(fields, body_);
  if (!fields.task_name) throw httpError(400, "Task name is required.");

  const preferredStep = Number.isInteger(Number(body_.step_number)) && Number(body_.step_number) > 0 ? Number(body_.step_number) : null;
  const stepNumber = await nextStepNumber(requestId, preferredStep);
  if (fields.predecessor_step !== null && fields.predecessor_step === stepNumber) {
    throw httpError(400, "A task can't depend on itself.");
  }
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO npd_gate3_tasks
         (request_id, step_number, department, task_name, owner_name, assigned_user_id, predecessor_step, planned_start, planned_end, actual_start, actual_end, status_override, notes, library_step_number, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`
    )
    .run(
      requestId,
      stepNumber,
      fields.department,
      fields.task_name,
      fields.owner_name,
      fields.assigned_user_id,
      fields.predecessor_step,
      fields.planned_start,
      fields.planned_end,
      fields.actual_start,
      fields.actual_end,
      fields.status_override,
      fields.notes,
      user.id,
      user.id,
      now,
      now
    );

  await markStartedIfNeeded(requestId, request);
  await logActivity({ requestId, user, action: "gate3_task_added", description: `${user.name} added Gate 3 task "${fields.task_name}" to ${request.request_number}.` });

  return getGate3Status(requestId, user);
}

// Bulk "Add from Task Library" — copies department/task name/default
// predecessor from each chosen library row at this moment (a snapshot, not
// a live link — see the design note at the top of this file). Planned
// dates are left blank; the person adds those themselves, same as every
// other field on this table.
async function createGate3TasksFromLibrary({ requestId, user, libraryStepNumbers }) {
  const request = await fetchRequestOrThrow(requestId);
  if (!isGate2Approved(request)) throw httpError(400, "Gate 3 unlocks once this request's Gate 2 review is Approved.");
  if (!(await isGate3Admin(user))) throw httpError(403, "Only a Gate 3 Admin can add tasks from the library.");

  const steps = Array.isArray(libraryStepNumbers) ? [...new Set(libraryStepNumbers.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))] : [];
  if (steps.length === 0) throw httpError(400, "Pick at least one task from the library.");

  await ensureTaskLibrarySeeded();
  const placeholders = steps.map(() => "?").join(",");
  const libraryRows = await db.prepare(`SELECT * FROM npd_gate3_task_library WHERE step_number IN (${placeholders})`).all(...steps);
  if (libraryRows.length === 0) throw httpError(400, "None of the selected library tasks could be found.");

  const now = new Date().toISOString();
  let added = 0;
  for (const row of libraryRows) {
    const stepNumber = await nextStepNumber(requestId, Number(row.step_number));
    await db
      .prepare(
        `INSERT INTO npd_gate3_tasks
           (request_id, step_number, department, task_name, owner_name, predecessor_step, planned_start, planned_end, actual_start, actual_end, status_override, notes, library_step_number, created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?)`
      )
      .run(requestId, stepNumber, row.department, row.task_name, row.default_predecessor_step, row.step_number, user.id, user.id, now, now);
    added++;
  }

  await markStartedIfNeeded(requestId, request);
  await logActivity({ requestId, user, action: "gate3_tasks_added_from_library", description: `${user.name} added ${added} task${added === 1 ? "" : "s"} from the Task Library to ${request.request_number}'s Gate 3 launch plan.` });

  return getGate3Status(requestId, user);
}

async function updateGate3Task({ requestId, taskId, user, body }) {
  const request = await fetchRequestOrThrow(requestId);
  if (!isGate2Approved(request)) throw httpError(400, "Gate 3 unlocks once this request's Gate 2 review is Approved.");

  const task = await db.prepare("SELECT * FROM npd_gate3_tasks WHERE id = ? AND request_id = ? AND deleted_at IS NULL").get(taskId, requestId);
  if (!task) throw httpError(404, "Task not found.");

  const isAdmin = await isGate3Admin(user);
  const isAssignee = task.assigned_user_id != null && Number(task.assigned_user_id) === Number(user?.id);
  if (!isAdmin && !isAssignee) {
    throw httpError(403, "You can only edit a task that's assigned to you.");
  }

  const body_ = body || {};
  if (!isAdmin) {
    const offLimits = Object.keys(body_).filter((k) => !NON_ADMIN_EDITABLE_FIELDS.has(k));
    if (offLimits.length > 0) {
      throw httpError(403, "Only a Gate 3 Admin can change that field — you can edit status, dates, notes, and owner on a task assigned to you.");
    }
  }
  const fields = {};
  await applyCommonTaskFields(fields, body_);
  if (Object.prototype.hasOwnProperty.call(fields, "predecessor_step") && fields.predecessor_step === Number(task.step_number)) {
    throw httpError(400, "A task can't depend on itself.");
  }

  if (Object.keys(fields).length === 0) return getGate3Status(requestId, user);

  const setCols = Object.keys(fields);
  const setSql = setCols.map((c) => `${c} = ?`).join(", ");
  const now = new Date().toISOString();
  await db
    .prepare(`UPDATE npd_gate3_tasks SET ${setSql}, updated_by = ?, updated_at = ? WHERE id = ? AND request_id = ?`)
    .run(...setCols.map((c) => fields[c]), user.id, now, taskId, requestId);

  return getGate3Status(requestId, user);
}

async function deleteGate3Task({ requestId, taskId, user }) {
  await fetchRequestOrThrow(requestId);
  const task = await db.prepare("SELECT * FROM npd_gate3_tasks WHERE id = ? AND request_id = ? AND deleted_at IS NULL").get(taskId, requestId);
  if (!task) throw httpError(404, "Task not found.");
  if (!(await isGate3Admin(user))) throw httpError(403, "Only a Gate 3 Admin can delete a task.");

  const now = new Date().toISOString();
  await db.prepare("UPDATE npd_gate3_tasks SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ?").run(now, user.id, now, taskId);

  return getGate3Status(requestId, user);
}

async function markGate3Complete({ requestId, user }) {
  const request = await fetchRequestOrThrow(requestId);
  if (!isGate2Approved(request)) throw httpError(400, "Gate 3 unlocks once this request's Gate 2 review is Approved.");
  if (!(await isGate3Admin(user))) throw httpError(403, "Only a Gate 3 Admin can mark the launch complete.");

  const rawTasks = await loadGate3Tasks(requestId);
  if (rawTasks.length === 0) throw httpError(400, "Add at least one task to the launch plan before marking it complete.");
  const tasks = computeDerivedFields(rawTasks, todayDateString());
  const notComplete = tasks.filter((t) => !t.status.startsWith("Complete"));
  if (notComplete.length > 0) {
    throw httpError(400, `All tasks must be Complete before marking the launch complete (${notComplete.length} not there yet).`);
  }

  const now = new Date().toISOString();
  await db
    .prepare("UPDATE npd_requests SET gate3_status = 'completed', gate3_completed_at = ?, gate3_completed_by = ?, updated_at = ? WHERE id = ?")
    .run(now, user.id, now, requestId);

  await logActivity({ requestId, user, action: "gate3_marked_complete", description: `${user.name} marked ${request.request_number}'s launch (Gate 3) complete.` });

  const requester = request.created_by ? await db.prepare("SELECT name, email FROM users WHERE id = ?").get(request.created_by) : null;
  if (requester?.email) {
    void email
      .sendGate3LaunchCompletedEmail({
        to: requester.email,
        recipientName: requester.name,
        completedByName: user?.name,
        requestNumber: request.request_number,
        customerName: request.customer_name,
        productName: request.product_name,
        requestId,
      })
      .catch((err) => {
        console.error(`[npd] Gate 3 launch-completed email to ${requester.email} failed:`, err?.message || err);
      });
  }

  return getGate3Status(requestId, user);
}

// Undo for markGate3Complete, in case it was clicked by mistake — admin-only,
// same bar as markGate3Complete itself. gate3_started_at is left alone; only
// the completion is cleared.
async function reopenGate3({ requestId, user }) {
  const request = await fetchRequestOrThrow(requestId);
  if (request.gate3_status !== "completed") throw httpError(400, "This launch isn't marked complete.");
  if (!(await isGate3Admin(user))) throw httpError(403, "Only a Gate 3 Admin can reopen a completed launch.");

  const now = new Date().toISOString();
  await db
    .prepare("UPDATE npd_requests SET gate3_status = 'in_progress', gate3_completed_at = NULL, gate3_completed_by = NULL, updated_at = ? WHERE id = ?")
    .run(now, requestId);

  await logActivity({ requestId, user, action: "gate3_reopened", description: `${user.name} reopened ${request.request_number}'s launch (Gate 3) after marking it complete.` });

  return getGate3Status(requestId, user);
}

// ─── Master Task Library (admin-managed) ───────────────────────────────────

async function ensureTaskLibrarySeeded() {
  const row = await db.prepare("SELECT COUNT(*) AS c FROM npd_gate3_task_library").get();
  if (Number(row?.c) > 0) return;
  const now = new Date().toISOString();
  for (const item of DEFAULT_TASK_LIBRARY) {
    try {
      await db
        .prepare(
          `INSERT INTO npd_gate3_task_library (step_number, department, task_name, default_duration_days, default_predecessor_step, notes, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(item.step, item.department, item.task, item.duration, item.predecessor, item.notes, item.step, now, now);
    } catch {
      // Two people opening the picker for the first time at the same
      // moment — the UNIQUE(step_number) constraint rejects the loser; the
      // row already exists either way.
    }
  }
}

async function listTaskLibrary() {
  await ensureTaskLibrarySeeded();
  return db.prepare("SELECT * FROM npd_gate3_task_library ORDER BY sort_order ASC, step_number ASC").all();
}

function applyLibraryFields(fields, body) {
  if (Object.prototype.hasOwnProperty.call(body, "department")) {
    const v = String(body.department || "").trim();
    if (!v) throw httpError(400, "Department is required.");
    fields.department = v.slice(0, 150);
  }
  if (Object.prototype.hasOwnProperty.call(body, "task_name")) {
    const v = String(body.task_name || "").trim();
    if (!v) throw httpError(400, "Task name is required.");
    fields.task_name = v.slice(0, 1000);
  }
  if (Object.prototype.hasOwnProperty.call(body, "default_duration_days")) {
    const n = body.default_duration_days === null || body.default_duration_days === "" ? null : Number(body.default_duration_days);
    if (n !== null && (!Number.isInteger(n) || n < 0)) throw httpError(400, "Default duration must be a whole number of days.");
    fields.default_duration_days = n;
  }
  if (Object.prototype.hasOwnProperty.call(body, "default_predecessor_step")) {
    const n = body.default_predecessor_step === null || body.default_predecessor_step === "" ? null : Number(body.default_predecessor_step);
    if (n !== null && (!Number.isInteger(n) || n < 1)) throw httpError(400, "Invalid default predecessor step.");
    fields.default_predecessor_step = n;
  }
  if (Object.prototype.hasOwnProperty.call(body, "notes")) {
    fields.notes = body.notes ? String(body.notes).trim().slice(0, 1000) : null;
  }
}

async function createTaskLibraryItem({ user, body }) {
  await ensureTaskLibrarySeeded();
  const body_ = body || {};
  const fields = { department: "", task_name: "", default_duration_days: null, default_predecessor_step: null, notes: null };
  applyLibraryFields(fields, body_);
  if (!fields.department) throw httpError(400, "Department is required.");
  if (!fields.task_name) throw httpError(400, "Task name is required.");

  const rows = await db.prepare("SELECT step_number FROM npd_gate3_task_library").all();
  const taken = new Set(rows.map((r) => Number(r.step_number)));
  let stepNumber = Number.isInteger(Number(body_.step_number)) && Number(body_.step_number) > 0 ? Number(body_.step_number) : (rows.length ? Math.max(...rows.map((r) => Number(r.step_number))) : 0) + 1;
  while (taken.has(stepNumber)) stepNumber++;

  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO npd_gate3_task_library (step_number, department, task_name, default_duration_days, default_predecessor_step, notes, sort_order, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(stepNumber, fields.department, fields.task_name, fields.default_duration_days, fields.default_predecessor_step, fields.notes, stepNumber, user.id, user.id, now, now);

  return listTaskLibrary();
}

// Full NPD admins (the site-wide grant) can edit every column here, same as
// always. A Gate 3 Admin — a narrower, per-gate roster — can now also edit
// this master list (2026-11-27, per explicit request: "owner [a Gate 3
// Admin] should be able to edit" Default Duration / Default Predecessor /
// Notes "right in that tab"), but only those 3 columns — department and
// task name stay full-admin-only, since renaming/re-categorizing a shared
// template is a bigger change than tuning its suggested defaults. Called
// from both the full-admin-only /admin/gate3/task-library/:id route AND the
// new /gate3/task-library/:id route any Gate 3 Admin can reach, so this one
// function is the single place this authorization is enforced.
const GATE3_LIBRARY_NON_ADMIN_EDITABLE_FIELDS = new Set(["default_duration_days", "default_predecessor_step", "notes"]);

async function updateTaskLibraryItem({ id, user, body }) {
  const existing = await db.prepare("SELECT * FROM npd_gate3_task_library WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Task library item not found.");

  const isFullAdmin = canOverride(user);
  if (!isFullAdmin && !(await isGate3Admin(user))) {
    throw httpError(403, "Only a full NPD admin or a Gate 3 Admin can edit the Task Library.");
  }

  const body_ = body || {};
  if (!isFullAdmin) {
    const offLimits = Object.keys(body_).filter((k) => !GATE3_LIBRARY_NON_ADMIN_EDITABLE_FIELDS.has(k));
    if (offLimits.length > 0) {
      throw httpError(403, "A Gate 3 Admin can edit Default Duration, Default Predecessor, and Notes here — department and task name are managed from Manage Access.");
    }
  }

  const fields = {};
  applyLibraryFields(fields, body_);
  if (Object.keys(fields).length === 0) return listTaskLibrary();

  const setCols = Object.keys(fields);
  const setSql = setCols.map((c) => `${c} = ?`).join(", ");
  const now = new Date().toISOString();
  await db.prepare(`UPDATE npd_gate3_task_library SET ${setSql}, updated_by = ?, updated_at = ? WHERE id = ?`).run(...setCols.map((c) => fields[c]), user.id, now, id);

  return listTaskLibrary();
}

async function deleteTaskLibraryItem({ id }) {
  const existing = await db.prepare("SELECT * FROM npd_gate3_task_library WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Task library item not found.");
  // Hard delete is safe here — library rows are only ever copied (snapshot)
  // onto a request's Launch Plan at add-time, never read back afterward, so
  // removing one here can't affect any task already added to any request.
  await db.prepare("DELETE FROM npd_gate3_task_library WHERE id = ?").run(id);
  return listTaskLibrary();
}

module.exports = {
  STATUS_OVERRIDES,
  todayDateString,
  diffDays,
  computeDerivedFields,
  getGate3Status,
  createGate3CustomTask,
  createGate3TasksFromLibrary,
  updateGate3Task,
  deleteGate3Task,
  markGate3Complete,
  reopenGate3,
  listTaskLibrary,
  createTaskLibraryItem,
  updateTaskLibraryItem,
  deleteTaskLibraryItem,
  isGate3Admin,
  listGate3Admins,
  addGate3Admin,
  removeGate3Admin,
};
