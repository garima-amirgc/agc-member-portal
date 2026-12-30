const express = require("express");
const { db } = require("../config/db");
const { authRequired } = require("../middleware/auth");
const { requireAdminGrant } = require("../middleware/adminGrants");
const { ADMIN_GRANT_KEYS } = require("../config/adminGrants");
const npd = require("../services/npdWorkflow.service");
const gate2 = require("../services/npdGate2.service");
const gate3 = require("../services/npdGate3.service");
const deadlineReminders = require("../services/npdDeadlineReminders.service");
const execDashboard = require("../services/npdExecDashboard.service");

const router = express.Router();

function handleError(res, e, fallbackMessage) {
  if (e && e.statusCode) return res.status(e.statusCode).json({ message: e.message });
  console.error("[npd]", e);
  return res.status(500).json({ message: fallbackMessage || "Something went wrong." });
}

async function requireNpdAccess(req, res, next) {
  try {
    const ok = await npd.hasNpdAccess(req.user);
    if (!ok) return res.status(403).json({ message: "You do not have access to New Product Development." });
    next();
  } catch (e) {
    console.error("[npd] access check:", e);
    res.status(500).json({ message: "Could not verify access." });
  }
}

router.use(authRequired, requireNpdAccess);

// ─── Requests — Gate 1 launch scorecard ────────────────────────────────────

router.get("/requests", async (req, res) => {
  try {
    res.json(await npd.listRequests());
  } catch (e) {
    handleError(res, e, "Could not load requests.");
  }
});

router.post("/requests", async (req, res) => {
  try {
    const request = await npd.createRequest({ user: req.user, body: req.body });
    res.status(201).json(request);
  } catch (e) {
    handleError(res, e, "Could not create request.");
  }
});

router.get("/requests/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    const request = await npd.getRequestDetail(id, req.user);
    if (!request) return res.status(404).json({ message: "Request not found." });
    res.json(request);
  } catch (e) {
    handleError(res, e, "Could not load request.");
  }
});

router.put("/requests/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    const request = await npd.updateRequest({ requestId: id, user: req.user, body: req.body });
    res.json(request);
  } catch (e) {
    handleError(res, e, "Could not update request.");
  }
});

router.delete("/requests/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const result = await npd.deleteRequest({ requestId: id, user: req.user });
    res.json(result);
  } catch (e) {
    handleError(res, e, "Could not delete request.");
  }
});

// ─── SLT review ─────────────────────────────────────────────────────────────

// Anyone with module access can see who's on the SLT roster, to pick from
// when submitting a request for review (listing it is not the same as
// managing it — that's the admin-gated /admin/slt-users below).
router.get("/slt-users", async (_req, res) => {
  try {
    res.json(await npd.listSltUsers());
  } catch (e) {
    handleError(res, e, "Could not load SLT list.");
  }
});

router.get("/my-pending-decisions", async (req, res) => {
  try {
    res.json(await npd.listMyPendingDecisions(req.user));
  } catch (e) {
    handleError(res, e, "Could not load pending decisions.");
  }
});

// Deadline reminders (2026-12-15) — "it's getting close"/"it's getting
// delayed" dashboard panel data for the signed-in user's own Gate 2 + Gate 3
// tasks. Recomputed live on every call (see
// npdDeadlineReminders.service.js's listMyDeadlineTasks) — not just a read
// of whatever emails have already gone out.
router.get("/my-task-deadlines", async (req, res) => {
  try {
    res.json(await deadlineReminders.listMyDeadlineTasks(req.user.id));
  } catch (e) {
    handleError(res, e, "Could not load your task deadlines.");
  }
});

router.post("/requests/:id/submit-for-review", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    const request = await npd.submitForReview({
      requestId: id,
      user: req.user,
      approverUserIds: req.body?.approver_user_ids,
    });
    res.json(request);
  } catch (e) {
    handleError(res, e, "Could not submit for review.");
  }
});

router.post("/requests/:id/decision", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    const request = await npd.recordDecision({ requestId: id, user: req.user, decision: req.body?.decision });
    res.json(request);
  } catch (e) {
    handleError(res, e, "Could not record decision.");
  }
});

// ─── Project Manager review ─────────────────────────────────────────────────
// A new stage in front of the SLT review above (2026-12-14) — see the design
// comment above submitForPmReview/recordPmDecision in npdWorkflow.service.js.

// Anyone with module access can see who's on the Project Manager roster, to
// pick from when submitting a request (managing the roster itself is the
// admin-gated /admin/pm-users below).
router.get("/pm-users", async (_req, res) => {
  try {
    res.json(await npd.listPmUsers());
  } catch (e) {
    handleError(res, e, "Could not load Project Manager list.");
  }
});

router.get("/my-pending-pm-decisions", async (req, res) => {
  try {
    res.json(await npd.listMyPendingPmDecisions(req.user));
  } catch (e) {
    handleError(res, e, "Could not load pending Project Manager decisions.");
  }
});

router.post("/requests/:id/submit-for-pm-review", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    const request = await npd.submitForPmReview({
      requestId: id,
      user: req.user,
      pmUserIds: req.body?.pm_user_ids,
    });
    res.json(request);
  } catch (e) {
    handleError(res, e, "Could not submit for Project Manager review.");
  }
});

router.post("/requests/:id/pm-decision", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    const request = await npd.recordPmDecision({
      requestId: id,
      user: req.user,
      decision: req.body?.decision,
      approverUserIds: req.body?.approver_user_ids,
    });
    res.json(request);
  } catch (e) {
    handleError(res, e, "Could not record that decision.");
  }
});

// ─── Comments / attachments ─────────────────────────────────────────────────

router.post("/requests/:id/comments", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const comment = await npd.addComment({ requestId: id, user: req.user, comment: req.body?.comment });
    res.status(201).json(comment);
  } catch (e) {
    handleError(res, e, "Could not add comment.");
  }
});

router.post("/requests/:id/attachments", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { file_name, original_name, file_url, file_type } = req.body || {};
    if (!file_name || !file_url) return res.status(400).json({ message: "file_name and file_url are required." });
    const attachment = await npd.addAttachment({
      requestId: id,
      user: req.user,
      fileName: file_name,
      originalFileName: original_name || file_name,
      fileUrl: file_url,
      fileType: file_type || null,
    });
    res.status(201).json(attachment);
  } catch (e) {
    handleError(res, e, "Could not save attachment.");
  }
});

// ─── Gate 2 — Action Tracker ────────────────────────────────────────────────
// Also NOT under /admin/* — general NPD access only, same as Gate 1 itself.
// getGate2Status returns {locked:true} (not a 403/404) for a request whose
// Gate 1 review isn't Approved yet, so the frontend can show a plain
// "not unlocked" message instead of an error. This REPLACES the first Gate 2
// build (a fixed 8-item checklist) with a flexible task/action tracker, per
// Garima's own dedicated Gate 2 workbook — see the big design comment at the
// top of npdGate2.service.js for the full rationale (dependency enforcement,
// default starter template, reused SLT sign-off, etc.). The old
// PUT /requests/:id/gate2/:itemKey route from the old checklist is gone —
// items are tasks now. GET /gate2/assignable-users is back as of
// 2026-11-24, originally to populate a separate, optional "Assigned to"
// notification field alongside a free-text owner_name; as of 2026-11-29 it
// populates the single Owner field instead — owner_name and assigned_user_id
// are now always set together from the same pick (see the merge comment on
// applyCommonTaskFields in npdGate2.service.js), so this is the one list
// behind both Owner and the "ready for you" / "you're the Owner" emails.

router.get("/requests/:id/gate2", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    res.json(await gate2.getGate2Status(id, req.user));
  } catch (e) {
    handleError(res, e, "Could not load Gate 2.");
  }
});

router.post("/requests/:id/gate2/tasks", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    const result = await gate2.createGate2Task({ requestId: id, user: req.user, body: req.body || {} });
    res.status(201).json(result);
  } catch (e) {
    handleError(res, e, "Could not add that task.");
  }
});

router.put("/requests/:id/gate2/tasks/:taskId", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const taskId = Number(req.params.taskId);
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(taskId) || taskId < 1) return res.status(400).json({ message: "Invalid id." });
    const result = await gate2.updateGate2Task({ requestId: id, taskId, user: req.user, body: req.body || {} });
    res.json(result);
  } catch (e) {
    handleError(res, e, "Could not update that task.");
  }
});

router.put("/requests/:id/gate2/tasks/:taskId/dependencies", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const taskId = Number(req.params.taskId);
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(taskId) || taskId < 1) return res.status(400).json({ message: "Invalid id." });
    const result = await gate2.setTaskDependencies({ requestId: id, taskId, user: req.user, dependsOnTaskIds: req.body?.depends_on_task_ids });
    res.json(result);
  } catch (e) {
    handleError(res, e, "Could not update that task's dependencies.");
  }
});

router.delete("/requests/:id/gate2/tasks/:taskId", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const taskId = Number(req.params.taskId);
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(taskId) || taskId < 1) return res.status(400).json({ message: "Invalid id." });
    const result = await gate2.deleteGate2Task({ requestId: id, taskId, user: req.user });
    res.json(result);
  } catch (e) {
    handleError(res, e, "Could not delete that task.");
  }
});

// Per-task document uploads (2026-12-14) — works the same for a seeded
// template task or a manually-added custom task, since both are just plain
// rows in npd_gate2_tasks. Not admin-gated to add (any NPD-access user can
// attach a file); removing one is restricted to its uploader or a Gate 2
// Admin — see addTaskAttachment/deleteTaskAttachment in npdGate2.service.js.
router.post("/requests/:id/gate2/tasks/:taskId/attachments", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const taskId = Number(req.params.taskId);
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(taskId) || taskId < 1) return res.status(400).json({ message: "Invalid id." });
    const { file_name, original_name, file_url, file_type } = req.body || {};
    if (!file_name || !file_url) return res.status(400).json({ message: "file_name and file_url are required." });
    const result = await gate2.addTaskAttachment({
      requestId: id,
      taskId,
      user: req.user,
      fileName: file_name,
      originalFileName: original_name || file_name,
      fileUrl: file_url,
      fileType: file_type || null,
    });
    res.status(201).json(result);
  } catch (e) {
    handleError(res, e, "Could not save attachment.");
  }
});

router.delete("/requests/:id/gate2/tasks/:taskId/attachments/:attachmentId", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const taskId = Number(req.params.taskId);
    const attachmentId = Number(req.params.attachmentId);
    if (
      !Number.isInteger(id) || id < 1 ||
      !Number.isInteger(taskId) || taskId < 1 ||
      !Number.isInteger(attachmentId) || attachmentId < 1
    ) {
      return res.status(400).json({ message: "Invalid id." });
    }
    const result = await gate2.deleteTaskAttachment({ requestId: id, taskId, attachmentId, user: req.user });
    res.json(result);
  } catch (e) {
    handleError(res, e, "Could not delete that attachment.");
  }
});

// Cost analysis (T-003) approval (2026-12-30) — approve or reject a cost
// analysis that's waiting for a decision. See decideCostAnalysis in
// npdGate2.service.js for who can decide and what each outcome does.
router.post("/requests/:id/gate2/tasks/:taskId/cost-approval", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const taskId = Number(req.params.taskId);
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(taskId) || taskId < 1) return res.status(400).json({ message: "Invalid id." });
    const result = await gate2.decideCostAnalysis({
      requestId: id,
      taskId,
      user: req.user,
      decision: req.body?.decision,
      comment: req.body?.comment,
    });
    res.json(result);
  } catch (e) {
    handleError(res, e, "Could not record that cost analysis decision.");
  }
});

router.post("/requests/:id/gate2/submit-for-review", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    const result = await gate2.submitForGate2Review({ requestId: id, user: req.user, approverUserIds: req.body?.approver_user_ids });
    res.json(result);
  } catch (e) {
    handleError(res, e, "Could not submit for Gate 2 review.");
  }
});

router.post("/requests/:id/gate2/decision", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    const result = await gate2.recordGate2Decision({ requestId: id, user: req.user, decision: req.body?.decision });
    res.json(result);
  } catch (e) {
    handleError(res, e, "Could not record that decision.");
  }
});

// Mirrors /my-pending-decisions above, for the separate Gate 2 review round.
router.get("/gate2/my-pending-decisions", async (req, res) => {
  try {
    res.json(await gate2.listMyPendingGate2Decisions(req.user));
  } catch (e) {
    handleError(res, e, "Could not load your pending Gate 2 decisions.");
  }
});

// Users list for the task "Assigned to" picker — general NPD access, NOT
// admin-gated (anyone who can edit a Gate 2 tracker should be able to
// assign a task to any teammate for notifications).
router.get("/gate2/assignable-users", async (_req, res) => {
  try {
    res.json(await gate2.listAssignableUsers());
  } catch (e) {
    handleError(res, e, "Could not load users.");
  }
});

// Cost analysis approval dashboard queries (2026-12-30) — the portal side of
// the approval emails: what's waiting for this user's approval, and (for a
// task Owner) what's been sent back to them for revision.
router.get("/gate2/my-pending-cost-approvals", async (req, res) => {
  try {
    res.json(await gate2.listMyPendingCostApprovals(req.user));
  } catch (e) {
    handleError(res, e, "Could not load cost analyses waiting for your approval.");
  }
});

router.get("/gate2/my-returned-cost-analyses", async (req, res) => {
  try {
    res.json(await gate2.listMyReturnedCostAnalyses(req.user));
  } catch (e) {
    handleError(res, e, "Could not load cost analyses sent back to you.");
  }
});

// Stateless "ready for you" dashboard query — mirrors /gate2/my-pending-decisions.
router.get("/gate2/my-ready-tasks", async (req, res) => {
  try {
    res.json(await gate2.listMyReadyGate2Tasks(req.user));
  } catch (e) {
    handleError(res, e, "Could not load your ready Gate 2 tasks.");
  }
});

// Admin-curated Owner suggestions — general NPD access to read (anyone
// filling in a task's Owner field should see the suggestions), same split as
// /gate3/task-library below. Managing the list itself is admin-gated, with
// the rest of /admin/* further down.
router.get("/gate2/owner-options", async (_req, res) => {
  try {
    res.json(await gate2.listGate2OwnerOptions());
  } catch (e) {
    handleError(res, e, "Could not load the Gate 2 owner list.");
  }
});

// ─── Gate 3 — Launch Execution Tracker ─────────────────────────────────────
// Also NOT under /admin/* — general NPD access only, same as Gate 1/2.
// getGate3Status returns {locked:true} (not a 403/404) for a request whose
// Gate 2 review isn't Approved yet, same pattern Gate 2 itself uses for
// Gate 1. See the big design comment at the top of npdGate3.service.js.

router.get("/requests/:id/gate3", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    res.json(await gate3.getGate3Status(id, req.user));
  } catch (e) {
    handleError(res, e, "Could not load Gate 3.");
  }
});

router.post("/requests/:id/gate3/tasks", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    const result = await gate3.createGate3CustomTask({ requestId: id, user: req.user, body: req.body || {} });
    res.status(201).json(result);
  } catch (e) {
    handleError(res, e, "Could not add that task.");
  }
});

router.post("/requests/:id/gate3/tasks/from-library", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    const result = await gate3.createGate3TasksFromLibrary({ requestId: id, user: req.user, libraryStepNumbers: req.body?.library_step_numbers });
    res.status(201).json(result);
  } catch (e) {
    handleError(res, e, "Could not add those tasks from the library.");
  }
});

router.put("/requests/:id/gate3/tasks/:taskId", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const taskId = Number(req.params.taskId);
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(taskId) || taskId < 1) return res.status(400).json({ message: "Invalid id." });
    const result = await gate3.updateGate3Task({ requestId: id, taskId, user: req.user, body: req.body || {} });
    res.json(result);
  } catch (e) {
    handleError(res, e, "Could not update that task.");
  }
});

router.delete("/requests/:id/gate3/tasks/:taskId", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const taskId = Number(req.params.taskId);
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(taskId) || taskId < 1) return res.status(400).json({ message: "Invalid id." });
    const result = await gate3.deleteGate3Task({ requestId: id, taskId, user: req.user });
    res.json(result);
  } catch (e) {
    handleError(res, e, "Could not delete that task.");
  }
});

router.post("/requests/:id/gate3/complete", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    const result = await gate3.markGate3Complete({ requestId: id, user: req.user });
    res.json(result);
  } catch (e) {
    handleError(res, e, "Could not mark the launch complete.");
  }
});

router.post("/requests/:id/gate3/reopen", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    const result = await gate3.reopenGate3({ requestId: id, user: req.user });
    res.json(result);
  } catch (e) {
    handleError(res, e, "Could not reopen the launch.");
  }
});

// Task Library — the picklist of starter tasks the Gate 3 "Add from Library"
// button pulls from. Listing it is general NPD access (anyone building a
// launch plan needs to see it); editing the master list itself is
// admin-gated, further down with the rest of /admin/*.
router.get("/gate3/task-library", async (_req, res) => {
  try {
    res.json(await gate3.listTaskLibrary());
  } catch (e) {
    handleError(res, e, "Could not load the Gate 3 task library.");
  }
});

// Gate 3 Admins editing Default Duration / Default Predecessor / Notes
// inline from the Task Library tab (2026-11-27) — not under /admin/*, so a
// scoped Gate 3 Admin (not necessarily a full NPD admin) can reach it. The
// authorization and the department/task-name field lock are both enforced
// inside updateTaskLibraryItem itself, since the full-admin-only
// /admin/gate3/task-library/:id route below calls the very same function.
router.put("/gate3/task-library/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    res.json(await gate3.updateTaskLibraryItem({ id, user: req.user, body: req.body || {} }));
  } catch (e) {
    handleError(res, e, "Could not update that task library item.");
  }
});

// ─── Scoring rules (Gate 1 weights / thresholds / priority cutoffs) ───────
// Deliberately NOT under /admin/* — by explicit request, anyone with
// general NPD access (the same requireNpdAccess gate the whole router
// already runs under, not the stricter requireAdminGrant used below) can
// view and edit these. See npdWorkflow.service.js's getActiveScoringConfig/
// getScoringConfigById/updateScoringConfig for how editing them only ever
// affects requests scored from that point forward.

router.get("/scoring-config", async (_req, res) => {
  try {
    res.json(await npd.getActiveScoringConfig());
  } catch (e) {
    handleError(res, e, "Could not load the Gate 1 scoring rules.");
  }
});

router.get("/scoring-config/history", async (_req, res) => {
  try {
    res.json(await npd.listScoringConfigHistory());
  } catch (e) {
    handleError(res, e, "Could not load the scoring rules history.");
  }
});

router.put("/scoring-config", async (req, res) => {
  try {
    res.json(await npd.updateScoringConfig({ user: req.user, body: req.body }));
  } catch (e) {
    handleError(res, e, "Could not save the scoring rules.");
  }
});

// ─── Admin configuration ────────────────────────────────────────────────────

router.get("/admin/access-users", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.listAccessUsers());
  } catch (e) {
    handleError(res, e, "Could not load access list.");
  }
});

router.post("/admin/access-users", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.grantAccess(req.body?.user_id));
  } catch (e) {
    handleError(res, e, "Could not grant access.");
  }
});

router.delete("/admin/access-users/:userId", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.revokeAccess(req.params.userId));
  } catch (e) {
    handleError(res, e, "Could not revoke access.");
  }
});

router.get("/admin/delete-access-users", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.listDeleteAccessUsers());
  } catch (e) {
    handleError(res, e, "Could not load delete access list.");
  }
});

router.post("/admin/delete-access-users", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.grantDeleteAccess(req.body?.user_id));
  } catch (e) {
    handleError(res, e, "Could not grant delete access.");
  }
});

router.delete("/admin/delete-access-users/:userId", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.revokeDeleteAccess(req.params.userId));
  } catch (e) {
    handleError(res, e, "Could not revoke delete access.");
  }
});

router.get("/admin/slt-users", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.listSltUsers());
  } catch (e) {
    handleError(res, e, "Could not load SLT list.");
  }
});

router.post("/admin/slt-users", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.addSltUser(req.body?.user_id));
  } catch (e) {
    handleError(res, e, "Could not add SLT member.");
  }
});

router.delete("/admin/slt-users/:userId", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.removeSltUser(req.params.userId));
  } catch (e) {
    handleError(res, e, "Could not remove SLT member.");
  }
});

router.get("/admin/pm-users", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.listPmUsers());
  } catch (e) {
    handleError(res, e, "Could not load Project Manager list.");
  }
});

router.post("/admin/pm-users", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.addPmUser(req.body?.user_id));
  } catch (e) {
    handleError(res, e, "Could not add Project Manager.");
  }
});

router.delete("/admin/pm-users/:userId", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.removePmUser(req.params.userId));
  } catch (e) {
    handleError(res, e, "Could not remove Project Manager.");
  }
});

// ─── Gate 1 Admins ──────────────────────────────────────────────────────────
// Full edit/submit control over EVERY request's Gate 1 scorecard, not just
// the ones a person created themselves. See isGate1Admin/canEditRequest in
// npdWorkflow.service.js for exactly what this unlocks.

router.get("/admin/gate1-admins", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.listGate1Admins());
  } catch (e) {
    handleError(res, e, "Could not load the Gate 1 Admin list.");
  }
});

router.post("/admin/gate1-admins", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.addGate1Admin(req.body?.user_id));
  } catch (e) {
    handleError(res, e, "Could not add that Gate 1 Admin.");
  }
});

router.delete("/admin/gate1-admins/:userId", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await npd.removeGate1Admin(req.params.userId));
  } catch (e) {
    handleError(res, e, "Could not remove that Gate 1 Admin.");
  }
});

// ─── Gate 2 Admins ──────────────────────────────────────────────────────────
// Full add/edit/delete/dependency/submit control over every request's Gate 2
// task board. See isGate2Admin/updateGate2Task in npdGate2.service.js for
// exactly what a non-admin can still do on a task assigned to them.

router.get("/admin/gate2-admins", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await gate2.listGate2Admins());
  } catch (e) {
    handleError(res, e, "Could not load the Gate 2 Admin list.");
  }
});

router.post("/admin/gate2-admins", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await gate2.addGate2Admin(req.body?.user_id));
  } catch (e) {
    handleError(res, e, "Could not add that Gate 2 Admin.");
  }
});

router.delete("/admin/gate2-admins/:userId", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await gate2.removeGate2Admin(req.params.userId));
  } catch (e) {
    handleError(res, e, "Could not remove that Gate 2 Admin.");
  }
});

// ─── Executive Dashboard (2026-12-30) ───────────────────────────────────────
// Leadership view of the whole pipeline. Visible to NPD admins, the SLT
// approver roster, and anyone added on the NPD Administration page.

router.get("/exec-dashboard/can-view", async (req, res) => {
  try {
    res.json({ allowed: await execDashboard.canViewExecDashboard(req.user) });
  } catch (e) {
    handleError(res, e, "Could not check Executive Dashboard access.");
  }
});

router.get("/exec-dashboard/summary", async (req, res) => {
  try {
    res.json(await execDashboard.getExecSummary(req.user));
  } catch (e) {
    handleError(res, e, "Could not load the Executive Dashboard.");
  }
});

router.get("/admin/exec-dashboard-users", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (_req, res) => {
  try {
    res.json(await execDashboard.listExecDashboardUsers());
  } catch (e) {
    handleError(res, e, "Could not load the Executive Dashboard viewer list.");
  }
});

router.post("/admin/exec-dashboard-users", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await execDashboard.addExecDashboardUser(req.body?.user_id));
  } catch (e) {
    handleError(res, e, "Could not add that viewer.");
  }
});

router.delete("/admin/exec-dashboard-users/:userId", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await execDashboard.removeExecDashboardUser(req.params.userId));
  } catch (e) {
    handleError(res, e, "Could not remove that viewer.");
  }
});

// ─── Cost analysis approvers (2026-12-30) ───────────────────────────────────
// Who approves the Gate 2 cost analysis (T-003) on every request.

router.get("/admin/gate2-cost-approvers", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (_req, res) => {
  try {
    res.json(await gate2.listCostApprovers());
  } catch (e) {
    handleError(res, e, "Could not load the cost analysis approvers.");
  }
});

router.post("/admin/gate2-cost-approvers", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await gate2.addCostApprover(req.body?.user_id));
  } catch (e) {
    handleError(res, e, "Could not add that cost analysis approver.");
  }
});

router.delete("/admin/gate2-cost-approvers/:userId", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await gate2.removeCostApprover(req.params.userId));
  } catch (e) {
    handleError(res, e, "Could not remove that cost analysis approver.");
  }
});

// ─── Gate 3 Admins ──────────────────────────────────────────────────────────
// Full add/edit/delete/mark-complete/reopen control over every request's
// Gate 3 launch plan. See isGate3Admin/updateGate3Task in
// npdGate3.service.js for exactly what a non-admin can still do on a task
// assigned to them. The "Assigned to" picker reuses /gate2/assignable-users
// above — it's just the plain users list, not Gate-2-specific data.

router.get("/admin/gate3-admins", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await gate3.listGate3Admins());
  } catch (e) {
    handleError(res, e, "Could not load the Gate 3 Admin list.");
  }
});

router.post("/admin/gate3-admins", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await gate3.addGate3Admin(req.body?.user_id));
  } catch (e) {
    handleError(res, e, "Could not add that Gate 3 Admin.");
  }
});

router.delete("/admin/gate3-admins/:userId", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.json(await gate3.removeGate3Admin(req.params.userId));
  } catch (e) {
    handleError(res, e, "Could not remove that Gate 3 Admin.");
  }
});

router.get("/admin/assignable-users", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (_req, res) => {
  try {
    const rows = await db.prepare("SELECT id, name, email FROM users ORDER BY name ASC").all();
    res.json(rows);
  } catch (e) {
    handleError(res, e, "Could not load users.");
  }
});

// ─── Gate 3 Task Library administration ────────────────────────────────────
// Editing the master picklist itself — unlike Gate 1's scoring rules, this
// IS admin-gated: it's a shared template everyone's "Add from Library"
// button draws from, not a per-person editable setting. See
// npdGate3.service.js for why editing/deleting a library row never affects
// a task already copied onto any request's Launch Plan.

router.post("/admin/gate3/task-library", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.status(201).json(await gate3.createTaskLibraryItem({ user: req.user, body: req.body || {} }));
  } catch (e) {
    handleError(res, e, "Could not add that task library item.");
  }
});

router.put("/admin/gate3/task-library/:id", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    res.json(await gate3.updateTaskLibraryItem({ id, user: req.user, body: req.body || {} }));
  } catch (e) {
    handleError(res, e, "Could not update that task library item.");
  }
});

router.delete("/admin/gate3/task-library/:id", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    res.json(await gate3.deleteTaskLibraryItem({ id }));
  } catch (e) {
    handleError(res, e, "Could not delete that task library item.");
  }
});

// ─── Gate 2 Owner options administration ───────────────────────────────────
// Was the admin-curated starting list for the old free-text Owner field's
// autocomplete. As of 2026-11-29, Owner is a real-user select (the same
// list as /gate2/assignable-users) instead of free text, so this roster is
// no longer read by anything — left in place (routes, table, and Manage
// Access UI all untouched) rather than deleted, per the standing rule of
// never dropping something without being asked to.

router.post("/admin/gate2/owner-options", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    res.status(201).json(await gate2.createGate2OwnerOption({ user: req.user, body: req.body || {} }));
  } catch (e) {
    handleError(res, e, "Could not add that owner.");
  }
});

router.put("/admin/gate2/owner-options/:id", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    res.json(await gate2.updateGate2OwnerOption({ id, user: req.user, body: req.body || {} }));
  } catch (e) {
    handleError(res, e, "Could not update that owner.");
  }
});

router.delete("/admin/gate2/owner-options/:id", requireAdminGrant(ADMIN_GRANT_KEYS.NPD), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    res.json(await gate2.deleteGate2OwnerOption({ id }));
  } catch (e) {
    handleError(res, e, "Could not delete that owner.");
  }
});

module.exports = router;
