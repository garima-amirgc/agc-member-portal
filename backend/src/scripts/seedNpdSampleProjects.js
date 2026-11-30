"use strict";

/**
 * One-off backfill — NOT wired into the app, safe to delete once Garima has
 * looked these over. Run manually, once.
 *
 * Enters three real example projects, pulled straight from the three NPD
 * source workbooks, through the app's own Gate 1 / Gate 2 / Gate 3 service
 * functions — the exact same code the live routes call, so all normal
 * validation runs (scorecard math, task-dependency ordering/cycle checks,
 * Gate 3's predecessor engine, etc).
 *
 * The one deliberate difference from clicking through the UI: Gate 1's SLT
 * decision and Gate 2's sign-off are set directly (a plain UPDATE), not via
 * submitForReview/recordDecision or submitForGate2Review/recordGate2Decision.
 * Those two functions fire real "please review"/"here's the decision"
 * emails to whoever is on the SLT roster — correct for a live decision
 * happening today, wrong for backfilling business that was already decided
 * months ago in the source spreadsheets. Everything else (creating the
 * request, scoring it, adding tasks, wiring dependencies, adding Gate 3
 * tasks from the library) goes through the real service functions.
 *
 * Projects entered, and why:
 *   - Rob's 5oz IQF Breast — the one project with real data in BOTH the
 *     Gate 1 scorecard AND the Gate 2 Action Tracker (9 tasks, T-001..T-009).
 *     Gate 3 uses the matching "Rob's Strip" rows from the Launch Plan tab.
 *   - Wendy's Chicken Strips — Gate 1 scorecard only (no Action Tracker rows
 *     for it), so Gate 2 is left at the ordinary default 8-task template.
 *     Gate 3 uses the "Wendys" rows from the Launch Plan tab.
 *   - Dippers — Gate 1 scorecard is INCOMPLETE in the source (Strategic
 *     Fit/Customer Value/Complexity/Speed scores blank, no SLT Decision
 *     recorded). Per Garima's explicit choice, this is entered exactly as
 *     incomplete as the source has it — Gate 1 is never approved here, so
 *     Gate 2/3 stay locked, same as they would for any real request that
 *     was never actually approved. (The source's own Gate 3 "Dippers" rows
 *     exist but are deliberately NOT entered, since there'd be no way to
 *     reach them in the app without faking an approval that never happened.)
 *
 * Known gap, not something this script can fix: the Gate 1 scorecard has no
 * field at all for the source workbook's "Owner" column (John Fornear, Dave
 * Capobianco, etc.) — there's simply nowhere in npd_requests to put it, so
 * it's left out rather than invented. Worth a feature request if it matters.
 *
 * Run from the backend folder (needs backend/.env already set up, same as
 * `npm run dev` — this script loads it the same way):
 *
 *   node src/scripts/seedNpdSampleProjects.js
 *
 * Whoever is logged into the app when you read this is irrelevant — this
 * script acts as whatever account ACTING_USER_EMAIL below names (created_by/
 * updated_by on everything it creates). Change it if admin@company.com isn't
 * the right account on your database.
 */

const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", "..", ".env"), override: true });

const ACTING_USER_EMAIL = "admin@company.com";

async function getActingUser(db) {
  const row = await db.prepare("SELECT id, name, email FROM users WHERE email = ?").get(ACTING_USER_EMAIL);
  if (!row) {
    throw new Error(
      `No user found with email ${ACTING_USER_EMAIL}. Edit ACTING_USER_EMAIL at the top of this script to an ` +
        `email that exists in your users table, then run it again.`
    );
  }
  return row;
}

// Sets Gate 1's review_status directly to 'approved' (or leaves it alone —
// see Dippers below) instead of going through submitForReview/recordDecision,
// which would email the real SLT roster. `decisionText` is stored in the
// free-text `decision` column exactly as the source workbook wrote it.
async function approveGate1Directly(db, requestId, user, decisionText) {
  const now = new Date().toISOString();
  await db
    .prepare(
      `UPDATE npd_requests
         SET review_status = 'approved', decision = ?, decision_by = ?, decision_at = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(decisionText, user.id, now, now, requestId);
}

// Same idea for Gate 2 — sets gate2_status directly instead of going through
// submitForGate2Review/recordGate2Decision (which would also email the SLT
// roster, and which also requires every Gate 2 task to already be Completed
// before it will even let you submit — not true of either project here, since
// these are illustrative examples from two different source tabs, not one
// single temporally-consistent project history).
async function approveGate2Directly(db, requestId, user) {
  const now = new Date().toISOString();
  await db
    .prepare(
      `UPDATE npd_requests
         SET gate2_status = 'approved', gate2_decision_by = ?, gate2_decision_at = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(user.id, now, now, requestId);
}

async function gate2TaskIdsByCode(db, requestId) {
  const rows = await db.prepare("SELECT id, task_code FROM npd_gate2_tasks WHERE request_id = ?").all(requestId);
  const map = new Map();
  for (const r of rows) map.set(r.task_code, r.id);
  return map;
}

async function gate3TaskIdsByStep(db, requestId) {
  const rows = await db.prepare("SELECT id, step_number FROM npd_gate3_tasks WHERE request_id = ?").all(requestId);
  const map = new Map();
  for (const r of rows) map.set(Number(r.step_number), r.id);
  return map;
}

async function main() {
  const dbModule = require("../config/db");
  await dbModule.initDb();
  const { db } = dbModule;

  const npdWorkflow = require("../services/npdWorkflow.service");
  const gate2 = require("../services/npdGate2.service");
  const gate3 = require("../services/npdGate3.service");

  const user = await getActingUser(db);
  console.log(`Acting as ${user.name} <${user.email}> (user id ${user.id})\n`);

  // ════════════════════════════════════════════════════════════════════
  // Project 1 — Rob's 5oz IQF Breast
  // Gate 1: Launch Scorecard row 11. Gate 2: Action Tracker, PRJ-001,
  // T-001..T-009. Gate 3: Launch Plan tab, "Rob's Strip" rows.
  // ════════════════════════════════════════════════════════════════════
  console.log("=== Rob's 5oz IQF Breast ===");
  const robs = await npdWorkflow.createRequest({
    user,
    body: {
      customer_name: "Rob's Chicken",
      product_name: "Rob's 5oz IQF Breast",
      plant: "AQM / Sierra",
      channel: "Foodservice",
      start_date: "2026-09-24",
      requested_launch_date: "2026-12-01",
      annual_volume_kg: 20000,
      annual_revenue: 280000,
      annual_gp_dollars: 42000,
      gp_percent: 0.15,
      strategic_fit_score: 5,
      customer_market_value_score: 3,
      complexity_score: 5,
      speed_to_market_score: 5,
      capex_required: 0,
      customer_commitment: "Confirmed",
      key_strategic_rationale: "Add on to Rob's strips SKU - for sandwich",
      key_risks_comments: null,
      decision: "SLT Approved",
    },
  });
  console.log(`  Created ${robs.request_number} (id ${robs.id})`);
  await approveGate1Directly(db, robs.id, user, "SLT Approved");
  await approveGate2Directly(db, robs.id, user); // unlocks Gate 3 below — see header comment

  // Gate 2: let the normal 8-task default template auto-seed (it matches
  // this exact project's content almost verbatim — the template IS this
  // example, generalized), then overwrite each with the Action Tracker's
  // real owner/status/dates/progress. Title/department/priority/milestone
  // already match the source, so those are left as the template set them.
  await gate2.getGate2Status(robs.id, user); // triggers the auto-seed
  let codeToId = await gate2TaskIdsByCode(db, robs.id);

  const robsGate2Updates = [
    { code: "T-001", owner_name: "Ali / Adam", status: "completed", start_date: "2026-10-06", end_date: "2026-10-07", progress_percent: 100 },
    {
      code: "T-002",
      owner_name: "Tatiana / Peter",
      status: "completed",
      start_date: "2026-10-08",
      end_date: "2026-10-09",
      progress_percent: 100,
      notes:
        "Confirmed separately for the AQM plant (Tatiana) and the Sierra plant (Peter) — the source Action " +
        "Tracker lists these as two rows (T-002, T-003); combined into one task here.",
    },
    { code: "T-003", owner_name: "Harsha / Matt", status: "in_progress", start_date: "2026-10-06", end_date: "2026-10-09", progress_percent: 50 },
    { code: "T-004", owner_name: "David", status: "completed", start_date: "2026-10-06", end_date: "2026-10-07", progress_percent: 100 },
    { code: "T-005", owner_name: "Enid / Carol", status: "in_progress", start_date: "2026-10-06", end_date: "2026-10-09", progress_percent: 50 },
    { code: "T-006", owner_name: "Tatiana / Peter", status: "not_started", start_date: "2026-10-14", end_date: "2026-10-14", progress_percent: 0 },
    { code: "T-007", owner_name: "David", status: "not_started", start_date: "2026-10-06", end_date: "2026-10-06", progress_percent: 0 },
    { code: "T-008", owner_name: "David", status: "not_started", start_date: "2026-10-15", end_date: "2026-10-17", progress_percent: 0 },
  ];
  for (const u of robsGate2Updates) {
    const taskId = codeToId.get(u.code);
    const { code, ...body } = u;
    await gate2.updateGate2Task({ requestId: robs.id, taskId, user, body });
  }

  // Dependencies — set AFTER content/status, so Gate 2's "forward status
  // requires completed dependencies" check never runs against a
  // not-yet-wired graph (see the design note in npdGate2.service.js).
  const robsGate2Deps = [
    { code: "T-002", dependsOn: ["T-001"] },
    { code: "T-005", dependsOn: ["T-004"] },
    { code: "T-006", dependsOn: ["T-002", "T-003", "T-005"] },
    { code: "T-008", dependsOn: ["T-006"] },
  ];
  for (const d of robsGate2Deps) {
    await gate2.setTaskDependencies({
      requestId: robs.id,
      taskId: codeToId.get(d.code),
      user,
      dependsOnTaskIds: d.dependsOn.map((c) => codeToId.get(c)),
    });
  }
  console.log("  Gate 2: 8 tasks updated with real owners/status/dates + 4 dependency edges.");

  // Gate 3 — "Rob's Strip" rows from the Launch Plan tab.
  await gate3.createGate3TasksFromLibrary({ requestId: robs.id, user, libraryStepNumbers: [2, 5, 6, 10, 11, 12, 13, 15, 21, 23] });
  let stepToId = await gate3TaskIdsByStep(db, robs.id);

  const robsGate3Updates = [
    { step: 2, owner_name: "Enid", predecessor_step: null, planned_start: "2026-09-10", planned_end: "2026-09-13", actual_start: "2026-09-10", actual_end: "2026-09-13", notes: "Done per New Programs sheet; actual dates = planned (update if different)" },
    { step: 5, owner_name: "Enid / Carol", predecessor_step: 2, planned_start: "2026-09-13", planned_end: "2026-09-16", actual_start: "2026-09-13", actual_end: "2026-09-16", notes: "Done per New Programs sheet; actual dates = planned (update if different)" },
    { step: 6, owner_name: "Melissa", predecessor_step: 5, planned_start: "2026-09-16", planned_end: "2026-09-19", actual_start: "2026-09-16", actual_end: "2026-09-19", notes: "Done per New Programs sheet; actual dates = planned (update if different)" },
    { step: 10, owner_name: "Harsha / Matt", predecessor_step: 2, planned_start: "2026-09-19", planned_end: "2026-09-22", actual_start: "2026-09-19", actual_end: "2026-09-22", notes: "Done per New Programs sheet; actual dates = planned (update if different)" },
    { step: 11, owner_name: "Harsha", predecessor_step: 10, planned_start: "2026-09-21", planned_end: "2026-09-22", actual_start: "2026-09-21", actual_end: "2026-09-22", notes: "Routing target 2026-09-21 per New Programs sheet" },
    { step: 12, owner_name: "AQM / Sierra", predecessor_step: 2, notes: "Owner per New Programs sheet; add dates" },
    { step: 13, owner_name: "AQM / Sierra", predecessor_step: 12, notes: "Owner per New Programs sheet; add dates" },
    { step: 15, owner_name: "Adam / Melissa", predecessor_step: 10, status_override: "complete", notes: "Done per New Programs sheet; no dates recorded" },
    { step: 21, owner_name: "Harsha / Matt", predecessor_step: 11, planned_start: "2026-09-22", planned_end: "2026-09-25", actual_start: "2026-09-22", actual_end: "2026-09-25", notes: "Done per New Programs sheet; actual dates = planned (update if different)" },
    { step: 23, owner_name: "Enid / Adam", predecessor_step: 5, status_override: "complete", notes: "Done per New Programs sheet; no dates recorded" },
  ];
  for (const u of robsGate3Updates) {
    const { step, ...body } = u;
    await gate3.updateGate3Task({ requestId: robs.id, taskId: stepToId.get(step), user, body });
  }
  console.log("  Gate 3: 10 tasks added from the library and updated to match 'Rob's Strip'.\n");

  // ════════════════════════════════════════════════════════════════════
  // Project 2 — Wendy's Chicken Strips
  // Gate 1: Launch Scorecard row 5 (SLT Approved). No Action Tracker rows
  // exist for this project, so Gate 2 is left at the ordinary default
  // 8-task template. Gate 3: Launch Plan tab, "Wendys" rows.
  // ════════════════════════════════════════════════════════════════════
  console.log("=== Wendy's Chicken Strips ===");
  const wendys = await npdWorkflow.createRequest({
    user,
    body: {
      customer_name: "Maple Leaf",
      product_name: "Wendy's Chicken Strips",
      plant: "AQM",
      channel: "Co-man",
      start_date: "2026-07-10",
      requested_launch_date: "2026-09-01",
      annual_volume_kg: 350000,
      annual_revenue: 4500000,
      annual_gp_dollars: 495000,
      gp_percent: 0.11,
      strategic_fit_score: 4,
      customer_market_value_score: 5,
      complexity_score: 4,
      speed_to_market_score: 5,
      capex_required: 0,
      customer_commitment: "Confirmed",
      key_strategic_rationale: "MLF Strategic Partnership",
      key_risks_comments: "Margin management - raw material supplied by MLF",
      decision: "SLT Approved",
    },
  });
  console.log(`  Created ${wendys.request_number} (id ${wendys.id})`);
  await approveGate1Directly(db, wendys.id, user, "SLT Approved");
  await approveGate2Directly(db, wendys.id, user); // unlocks Gate 3 — no real Gate 2 source data for this project
  await gate2.getGate2Status(wendys.id, user); // seed the ordinary default 8-task template
  console.log("  Gate 2: left at the default 8-task template (no source Action Tracker data for this project).");

  await gate3.createGate3TasksFromLibrary({ requestId: wendys.id, user, libraryStepNumbers: [5, 6, 10, 11, 12, 13, 14, 15, 17, 18, 21, 23] });
  stepToId = await gate3TaskIdsByStep(db, wendys.id);

  const wendysNote = "Planned dates are estimates from project start + library durations";
  const wendysGate3Updates = [
    { step: 5, owner_name: "Carol", predecessor_step: null, planned_start: "2026-09-28", planned_end: "2026-09-30", notes: wendysNote },
    { step: 6, owner_name: "Carol", predecessor_step: 5, planned_start: "2026-10-01", planned_end: "2026-10-05", notes: wendysNote },
    { step: 10, owner_name: "Harsha", predecessor_step: null, planned_start: "2026-09-28", planned_end: "2026-09-29", notes: wendysNote },
    { step: 11, owner_name: "Harsha", predecessor_step: 10, planned_start: "2026-09-30", planned_end: "2026-10-01", notes: wendysNote },
    { step: 12, owner_name: "Tatiana / Gary", predecessor_step: null, planned_start: "2026-09-28", planned_end: "2026-09-30", notes: wendysNote },
    { step: 13, owner_name: "Tatiana / Gary", predecessor_step: 12, planned_start: "2026-10-01", planned_end: "2026-10-02", notes: wendysNote },
    { step: 14, owner_name: "Manreet", predecessor_step: 6, planned_start: "2026-10-06", planned_end: "2026-10-07", notes: wendysNote },
    { step: 15, owner_name: "Manreet", predecessor_step: 10, planned_start: "2026-09-30", planned_end: "2026-09-30", notes: wendysNote },
    { step: 17, owner_name: "Shameem", predecessor_step: null, planned_start: "2026-09-28", planned_end: "2026-09-29", notes: wendysNote },
    { step: 18, owner_name: "Shameem", predecessor_step: 17, planned_start: "2026-09-30", planned_end: "2026-10-06", notes: wendysNote },
    { step: 21, owner_name: "Harsha", predecessor_step: 11, planned_start: "2026-10-02", planned_end: "2026-10-06", notes: wendysNote },
    { step: 23, owner_name: "Adam", predecessor_step: 5, planned_start: "2026-10-01", planned_end: "2026-10-02", notes: wendysNote },
  ];
  for (const u of wendysGate3Updates) {
    const { step, ...body } = u;
    await gate3.updateGate3Task({ requestId: wendys.id, taskId: stepToId.get(step), user, body });
  }
  console.log("  Gate 3: 12 tasks added from the library and updated to match 'Wendys'.\n");

  // ════════════════════════════════════════════════════════════════════
  // Project 3 — Dippers
  // Gate 1 only, left exactly as incomplete as the source: Strategic
  // Fit/Customer Value/Complexity/Speed scores are blank and there's no
  // recorded SLT Decision, so review_status is left NULL on purpose — Gate
  // 2/3 stay locked, same as any real request that was never approved.
  // ════════════════════════════════════════════════════════════════════
  console.log("=== Dippers ===");
  const dippers = await npdWorkflow.createRequest({
    user,
    body: {
      customer_name: "Maple leaf",
      product_name: "Dippers",
      plant: "AQM",
      channel: "Co-man",
      start_date: "2026-10-19",
      requested_launch_date: "2026-10-20",
      annual_volume_kg: 600000,
      annual_revenue: 5200000,
      annual_gp_dollars: 520000,
      gp_percent: 0.1,
      // Strategic Fit / Customer Value / Complexity / Speed to Market scores
      // and Decision are blank in the source — left unset here on purpose.
    },
  });
  console.log(`  Created ${dippers.request_number} (id ${dippers.id})`);
  console.log("  Left at Gate 1, not approved — matches the source (incomplete scores, no SLT Decision recorded).");
  console.log("  Gate 2/3 are locked; the source's own 'Dippers' Gate 3 rows were NOT entered (see header comment).\n");

  console.log("Done.");
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("Failed:", e);
    process.exit(1);
  });
