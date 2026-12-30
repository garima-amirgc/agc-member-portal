const dbConfig = require("../config/db");
const { db } = dbConfig;
const { httpError, canOverride } = require("./npdWorkflow.service");

// ─── Executive Dashboard (2026-12-30) ───────────────────────────────────────
// A leadership view of the whole NPD pipeline, shown as its own tab on the
// main New Product Development page. This service does two things:
//
// 1. Decides who can see it: full NPD admins, everyone on the SLT approver
//    roster (npd_slt_users), and anyone added to npd_exec_dashboard_users
//    from the NPD Administration page. (They still need general NPD access
//    to reach any /npd route at all.)
// 2. Returns one compact row per live request with every field the charts
//    need, plus a few per-request counts that would otherwise take one call
//    per request (overdue Gate 2/3 tasks, a cost analysis waiting for
//    approval). The dashboard filters and aggregates these rows in the
//    browser so the date/plant/channel/customer filters update instantly.

async function canViewExecDashboard(user) {
  if (!user) return false;
  if (canOverride(user)) return true;
  const slt = await db.prepare("SELECT 1 FROM npd_slt_users WHERE user_id = ?").get(user.id);
  if (slt) return true;
  const extra = await db.prepare("SELECT 1 FROM npd_exec_dashboard_users WHERE user_id = ?").get(user.id);
  return !!extra;
}

async function listExecDashboardUsers() {
  return db
    .prepare("SELECT a.user_id, u.name, u.email FROM npd_exec_dashboard_users a JOIN users u ON u.id = a.user_id ORDER BY u.name ASC")
    .all();
}

async function addExecDashboardUser(userId) {
  const n = Number(userId);
  if (!Number.isInteger(n) || n < 1) throw httpError(400, "Invalid user.");
  const exists = await db.prepare("SELECT id FROM users WHERE id = ?").get(n);
  if (!exists) throw httpError(400, "Invalid user.");
  const already = await db.prepare("SELECT 1 FROM npd_exec_dashboard_users WHERE user_id = ?").get(n);
  if (!already) {
    // Explicit RETURNING user_id on Postgres: its adapter otherwise appends
    // "RETURNING id", and this table has no id column.
    const sql = dbConfig.isPostgres
      ? "INSERT INTO npd_exec_dashboard_users (user_id) VALUES (?) RETURNING user_id"
      : "INSERT INTO npd_exec_dashboard_users (user_id) VALUES (?)";
    try {
      await db.prepare(sql).run(n);
    } catch (err) {
      const nowThere = await db.prepare("SELECT 1 FROM npd_exec_dashboard_users WHERE user_id = ?").get(n);
      if (!nowThere) throw err;
    }
  }
  return listExecDashboardUsers();
}

async function removeExecDashboardUser(userId) {
  await db.prepare("DELETE FROM npd_exec_dashboard_users WHERE user_id = ?").run(Number(userId));
  return listExecDashboardUsers();
}

function todayString() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function iso(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

async function getExecSummary(user) {
  if (!(await canViewExecDashboard(user))) {
    throw httpError(403, "The Executive Dashboard is only available to leadership. Ask an NPD admin for access.");
  }
  const today = todayString();

  const requests = await db
    .prepare(
      `SELECT id, request_number, product_name, customer_name, plant, channel,
              created_at, requested_launch_date,
              annual_volume_kg, annual_revenue, annual_gp_dollars, gp_percent, capex_required, customer_commitment,
              weighted_score, priority_tier,
              pm_review_status, pm_submitted_for_review_at, pm_decision_at,
              review_status, submitted_for_review_at, decision_at,
              gate2_status, gate2_submitted_for_review_at, gate2_decision_at,
              gate3_status, gate3_started_at, gate3_completed_at
       FROM npd_requests
       WHERE deleted_at IS NULL
       ORDER BY created_at DESC`
    )
    .all();

  // Gate 2 task counts per request — total, completed, and overdue (past its
  // end date and not Completed or On Hold, the same rule the deadline
  // reminders use).
  const g2Rows = await db
    .prepare(
      `SELECT request_id,
              COUNT(*) AS total,
              SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
              SUM(CASE WHEN status NOT IN ('completed','on_hold') AND end_date IS NOT NULL AND end_date < ? THEN 1 ELSE 0 END) AS overdue
       FROM npd_gate2_tasks
       WHERE deleted_at IS NULL
       GROUP BY request_id`
    )
    .all(today);
  const g2 = new Map(g2Rows.map((r) => [Number(r.request_id), r]));

  // Gate 3 overdue: not marked complete or on hold, not finished, past its
  // planned end. (A simpler read of the Gate 3 status engine, which is enough
  // for a count.)
  const g3Rows = await db
    .prepare(
      `SELECT request_id,
              COUNT(*) AS total,
              SUM(CASE WHEN status_override = 'complete' OR actual_end IS NOT NULL THEN 1 ELSE 0 END) AS completed,
              SUM(CASE WHEN (status_override IS NULL) AND actual_end IS NULL AND planned_end IS NOT NULL AND planned_end < ? THEN 1 ELSE 0 END) AS overdue
       FROM npd_gate3_tasks
       WHERE deleted_at IS NULL
       GROUP BY request_id`
    )
    .all(today);
  const g3 = new Map(g3Rows.map((r) => [Number(r.request_id), r]));

  // Cost analysis (T-003) waiting for approval, and since when.
  let costRows = [];
  try {
    costRows = await db
      .prepare(
        `SELECT request_id, approval_requested_at FROM npd_gate2_tasks
         WHERE deleted_at IS NULL AND approval_status = 'pending' AND UPPER(task_code) = 'T-003'`
      )
      .all();
  } catch {
    costRows = []; // approval columns not migrated yet — just treat as none
  }
  const cost = new Map(costRows.map((r) => [Number(r.request_id), iso(r.approval_requested_at)]));

  return {
    generated_at: new Date().toISOString(),
    today,
    requests: requests.map((r) => {
      const t2 = g2.get(Number(r.id)) || {};
      const t3 = g3.get(Number(r.id)) || {};
      return {
        id: Number(r.id),
        request_number: r.request_number,
        product_name: r.product_name,
        customer_name: r.customer_name,
        plant: r.plant || "",
        channel: r.channel || "",
        created_at: iso(r.created_at),
        requested_launch_date: r.requested_launch_date || null,
        annual_volume_kg: num(r.annual_volume_kg),
        annual_revenue: num(r.annual_revenue),
        annual_gp_dollars: num(r.annual_gp_dollars),
        gp_percent: num(r.gp_percent),
        capex_required: num(r.capex_required),
        customer_commitment: r.customer_commitment || null,
        weighted_score: num(r.weighted_score),
        priority_tier: r.priority_tier || null,
        pm_review_status: r.pm_review_status || null,
        pm_submitted_for_review_at: iso(r.pm_submitted_for_review_at),
        pm_decision_at: iso(r.pm_decision_at),
        review_status: r.review_status || null,
        submitted_for_review_at: iso(r.submitted_for_review_at),
        decision_at: iso(r.decision_at),
        gate2_status: r.gate2_status || null,
        gate2_submitted_for_review_at: iso(r.gate2_submitted_for_review_at),
        gate2_decision_at: iso(r.gate2_decision_at),
        gate3_status: r.gate3_status || null,
        gate3_started_at: iso(r.gate3_started_at),
        gate3_completed_at: iso(r.gate3_completed_at),
        gate2_tasks_total: Number(t2.total || 0),
        gate2_tasks_completed: Number(t2.completed || 0),
        gate2_tasks_overdue: Number(t2.overdue || 0),
        gate3_tasks_total: Number(t3.total || 0),
        gate3_tasks_completed: Number(t3.completed || 0),
        gate3_tasks_overdue: Number(t3.overdue || 0),
        cost_approval_pending_since: cost.get(Number(r.id)) || null,
      };
    }),
  };
}

module.exports = {
  canViewExecDashboard,
  listExecDashboardUsers,
  addExecDashboardUser,
  removeExecDashboardUser,
  getExecSummary,
};
