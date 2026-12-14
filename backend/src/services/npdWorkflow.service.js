const { db } = require("../config/db");
const { ADMIN_GRANT_KEYS, hasAdminGrant } = require("../config/adminGrants");
const npdScoring = require("./npdScoring");
const email = require("./email.service");

// ─── New Product Development — Gate 1 (Launch Scorecard) ──────────────────
// This module used to be a 13-step approval-to-shipment workflow with Gate 1
// embedded as just its first step. By explicit request, the 13-step pipeline
// (Management Approval, PLU Creation, Spec Sheet, ... First Shipment) has
// been removed so this module is ONLY Gate 1 for now: enter a launch's
// details, the Weighted Score/Priority compute automatically, done — no
// Excel file involved. Gates 2 and 3 are not yet scoped; when they are,
// a request clearing Gate 1 is expected to be what feeds into Gate 2.
//
// Nothing from the old workflow's history was deleted — the database tables
// it used (npd_steps, npd_approvals, npd_activity_log for step events,
// npd_notifications, npd_step_assignees, npd_approver_config) are untouched
// and still hold whatever was in them. This service just no longer reads or
// writes most of them; it keeps using npd_requests (the Gate 1 data itself),
// npd_access_users, npd_delete_access_users, npd_comments, npd_attachments
// and npd_activity_log (for Gate 1's own create/update/delete events).

function httpError(status, message) {
  const e = new Error(message);
  e.statusCode = status;
  return e;
}

// Full admins and anyone granted the NPD admin permission can act on
// anything in this module — same full-admin-bypass convention used
// elsewhere in the app.
function canOverride(user) {
  return hasAdminGrant(user, ADMIN_GRANT_KEYS.NPD);
}

async function hasNpdAccess(user) {
  if (!user) return false;
  if (canOverride(user)) return true;
  const row = await db.prepare("SELECT 1 FROM npd_access_users WHERE user_id = ?").get(user.id);
  return !!row;
}

// ─── Access allowlist (who can open this module at all) ────────────────────

async function listAccessUsers() {
  return db
    .prepare(
      "SELECT au.user_id, u.name, u.email FROM npd_access_users au JOIN users u ON u.id = au.user_id ORDER BY u.name ASC"
    )
    .all();
}

async function grantAccess(userId) {
  const n = Number(userId);
  if (!Number.isInteger(n) || n < 1) throw httpError(400, "Invalid user.");
  await db.prepare("INSERT OR IGNORE INTO npd_access_users (user_id) VALUES (?)").run(n);
  return listAccessUsers();
}

async function revokeAccess(userId) {
  await db.prepare("DELETE FROM npd_access_users WHERE user_id = ?").run(Number(userId));
  return listAccessUsers();
}

// ─── Delete access allowlist ────────────────────────────────────────────────
// Deleting a request is a separate, narrower permission from general module
// access — full admins can always do it; anyone else needs to be explicitly
// listed here by an admin.

async function canDeleteRequest(user) {
  if (!user) return false;
  if (canOverride(user)) return true;
  const row = await db.prepare("SELECT 1 FROM npd_delete_access_users WHERE user_id = ?").get(user.id);
  return !!row;
}

async function listDeleteAccessUsers() {
  return db
    .prepare(
      "SELECT da.user_id, u.name, u.email FROM npd_delete_access_users da JOIN users u ON u.id = da.user_id ORDER BY u.name ASC"
    )
    .all();
}

async function grantDeleteAccess(userId) {
  const n = Number(userId);
  if (!Number.isInteger(n) || n < 1) throw httpError(400, "Invalid user.");
  await db.prepare("INSERT OR IGNORE INTO npd_delete_access_users (user_id) VALUES (?)").run(n);
  return listDeleteAccessUsers();
}

async function revokeDeleteAccess(userId) {
  await db.prepare("DELETE FROM npd_delete_access_users WHERE user_id = ?").run(Number(userId));
  return listDeleteAccessUsers();
}

// ─── SLT approver roster (who CAN be picked, not who module access goes to) ─
// Admin-managed list of people selectable as an SLT approver when a request
// is submitted for review. Being on this list does not by itself grant NPD
// module access — it only makes someone choosable in the submit-for-review
// picker. Same shape/pattern as the access/delete-access allowlists above.

async function listSltUsers() {
  return db
    .prepare(
      "SELECT s.user_id, u.name, u.email FROM npd_slt_users s JOIN users u ON u.id = s.user_id ORDER BY u.name ASC"
    )
    .all();
}

async function addSltUser(userId) {
  const n = Number(userId);
  if (!Number.isInteger(n) || n < 1) throw httpError(400, "Invalid user.");
  await db.prepare("INSERT OR IGNORE INTO npd_slt_users (user_id) VALUES (?)").run(n);
  return listSltUsers();
}

async function removeSltUser(userId) {
  await db.prepare("DELETE FROM npd_slt_users WHERE user_id = ?").run(Number(userId));
  return listSltUsers();
}

// ─── Project Manager roster (who CAN be picked for PM review) ──────────────
// Same shape/pattern as the SLT roster above — admin-managed, being on this
// list just makes someone selectable as a Project Manager when a request is
// sent for PM review (see "Project Manager review" section further below).

async function listPmUsers() {
  return db
    .prepare(
      "SELECT p.user_id, u.name, u.email FROM npd_pm_users p JOIN users u ON u.id = p.user_id ORDER BY u.name ASC"
    )
    .all();
}

async function addPmUser(userId) {
  const n = Number(userId);
  if (!Number.isInteger(n) || n < 1) throw httpError(400, "Invalid user.");
  await db.prepare("INSERT OR IGNORE INTO npd_pm_users (user_id) VALUES (?)").run(n);
  return listPmUsers();
}

async function removePmUser(userId) {
  await db.prepare("DELETE FROM npd_pm_users WHERE user_id = ?").run(Number(userId));
  return listPmUsers();
}

// ─── Gate 1 Admins (2026-11-27) ─────────────────────────────────────────────
// "For each gate I should be able to select the admin" — a Gate 1 Admin can
// edit or submit-for-review ANY request, not just their own. A non-admin
// with ordinary NPD access can still view every request, and can still edit
// or submit-for-review a request THEY created — they just can't touch
// someone else's. Full admins (ADMIN_GRANT_KEYS.NPD) always count as a Gate
// 1 Admin too, same bypass convention as everywhere else in this module.

async function isGate1Admin(user) {
  if (!user) return false;
  if (canOverride(user)) return true;
  const row = await db.prepare("SELECT 1 FROM npd_gate1_admins WHERE user_id = ?").get(user.id);
  return !!row;
}

async function canEditRequest(user, request) {
  if (await isGate1Admin(user)) return true;
  if (!request || !user?.id) return false;
  if (Number(request.created_by) === Number(user.id)) return true;
  // A Project Manager this request is currently waiting on (an assigned,
  // not-yet-decided PM review) can also edit the scorecard — that's the
  // whole point of the PM stage: "if any field is missing he or she can
  // fill or update that". This only lasts while their review is pending;
  // once they (or someone else selected) decide, this no longer applies.
  const pmAssignment = await db
    .prepare("SELECT 1 FROM npd_request_pm_approvers WHERE request_id = ? AND user_id = ? AND decided_at IS NULL")
    .get(request.id, user.id);
  return !!pmAssignment;
}

async function listGate1Admins() {
  return db
    .prepare("SELECT a.user_id, u.name, u.email FROM npd_gate1_admins a JOIN users u ON u.id = a.user_id ORDER BY u.name ASC")
    .all();
}

async function addGate1Admin(userId) {
  const n = Number(userId);
  if (!Number.isInteger(n) || n < 1) throw httpError(400, "Invalid user.");
  await db.prepare("INSERT OR IGNORE INTO npd_gate1_admins (user_id) VALUES (?)").run(n);
  return listGate1Admins();
}

async function removeGate1Admin(userId) {
  await db.prepare("DELETE FROM npd_gate1_admins WHERE user_id = ?").run(Number(userId));
  return listGate1Admins();
}

// ─── SLT review (submit / decide) ──────────────────────────────────────────
// Design, from the explicit request this was built to: the requester picks
// one or more people from the SLT roster above and sends the request to
// them; ANY ONE of the people it was sent to approving, rejecting, or
// putting it on hold settles it — first response wins, this is not a
// unanimous vote. Approved is the signal Gate 2 (once built) will key off
// of; for now it just shows as "Gate 1 Approved — awaiting Gate 2".

const DECISION_LABELS = {
  approved: "Approved",
  rejected: "Rejected",
  hold: "Hold — Need More Details",
};

// Shared by submitForReview (direct submit) and recordPmDecision's "approve"
// branch (the Project Manager picking who at SLT this goes to). Does the
// actual SLT-assignment work — validate the picked ids against the roster,
// replace the live pending-approver set, flip review_status to
// pending_review, log it, and fire the review-requested emails. Callers are
// responsible for their own permission check beforehand (submitForReview
// requires canEditRequest; recordPmDecision requires being the assigned,
// deciding Project Manager) since those two callers have different rules
// about who's allowed to trigger this.
async function sendToSlt({ requestId, request, user, approverUserIds }) {
  const ids = Array.from(
    new Set((Array.isArray(approverUserIds) ? approverUserIds : []).map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))
  );
  if (ids.length === 0) throw httpError(400, "Pick at least one SLT member to send this to.");

  const roster = await listSltUsers();
  const rosterIds = new Set(roster.map((r) => Number(r.user_id)));
  const invalid = ids.filter((id) => !rosterIds.has(id));
  if (invalid.length > 0) throw httpError(400, "One or more selected people are not on the SLT approver list.");

  const now = new Date().toISOString();

  // A resubmit (e.g. after a Hold, or just sending it again) replaces the
  // previous pending approver list and clears any prior decision so there's
  // exactly one live "who can decide this" set at a time.
  await db.prepare("DELETE FROM npd_request_approvers WHERE request_id = ? AND decided_at IS NULL").run(requestId);
  for (const approverId of ids) {
    await db
      .prepare("INSERT OR IGNORE INTO npd_request_approvers (request_id, user_id, assigned_at) VALUES (?, ?, ?)")
      .run(requestId, approverId, now);
  }

  await db
    .prepare(
      `UPDATE npd_requests SET review_status = 'pending_review', submitted_for_review_at = ?, submitted_by = ?,
         decision_by = NULL, decision_at = NULL, decision = NULL, updated_at = ?
       WHERE id = ?`
    )
    .run(now, user.id, now, requestId);

  const chosenApprovers = roster.filter((r) => ids.includes(Number(r.user_id)));
  const names = chosenApprovers.map((r) => r.name);
  await logActivity({
    requestId,
    user,
    action: "submitted_for_review",
    description: `${user.name} submitted ${request.request_number} for SLT review (sent to ${names.join(", ") || "selected SLT members"}).`,
  });

  // Fire-and-forget, one per approver — a slow or failed send should never
  // block the submit itself. Same pattern as sltCalendar.service.js's
  // notifyCalendarAccessUsersOfNewEvent.
  for (const approver of chosenApprovers) {
    void email
      .sendSltReviewRequestedEmail({
        to: approver.email,
        recipientName: approver.name,
        requesterName: user?.name,
        requestNumber: request.request_number,
        customerName: request.customer_name,
        productName: request.product_name,
        weightedScore: request.weighted_score,
        priorityTier: request.priority_tier,
        requestId,
      })
      .catch((err) => {
        console.error(`[npd] SLT review-requested email to ${approver.email} failed:`, err?.message || err);
      });
  }

  return chosenApprovers;
}

async function submitForReview({ requestId, user, approverUserIds }) {
  const request = await db.prepare("SELECT * FROM npd_requests WHERE id = ? AND deleted_at IS NULL").get(requestId);
  if (!request) throw httpError(404, "Request not found.");
  if (!(await canEditRequest(user, request))) {
    throw httpError(403, "Only a Gate 1 Admin or this request's creator can submit it for review.");
  }
  if (request.weighted_score === null || request.weighted_score === undefined) {
    throw httpError(400, "Fill in all 8 scorecard metrics before submitting for SLT review.");
  }
  // A request currently waiting on (or sent back by) a Project Manager has
  // to clear that stage first — it can't be sent to SLT out from under
  // them. Once pm_review_status is 'approved' (or the PM stage was never
  // used at all — pm_review_status is still NULL), this is open again, so
  // e.g. resubmitting after an SLT Hold still works exactly as before.
  // Full admins can always override, same bypass convention as elsewhere.
  if (request.pm_review_status && request.pm_review_status !== "approved" && !canOverride(user)) {
    throw httpError(409, "This request is waiting on Project Manager review — it can't be sent to SLT until a Project Manager approves it.");
  }
  await sendToSlt({ requestId, request, user, approverUserIds });
  return getRequestDetail(requestId, user);
}

// ─── Project Manager review (submit / decide) ──────────────────────────────
// Added 2026-12-14, by explicit request, as a new stage in FRONT of the SLT
// review above: the requester picks one or more Project Managers and sends
// the request to them first; ANY ONE of them approving, rejecting, or
// putting it on hold settles it (same first-response-wins rule as SLT).
// Rejecting or holding just sends it back to the requester to fix up and
// resend — same shape as an SLT Hold/Reject. Approving is different from
// SLT's decision in one way: the Project Manager who approves is also the
// one who picks which SLT member(s) it then goes to (see sendToSlt above),
// per explicit design — the requester only ever picks the Project
// Manager(s), not the SLT approver(s).

async function submitForPmReview({ requestId, user, pmUserIds }) {
  const request = await db.prepare("SELECT * FROM npd_requests WHERE id = ? AND deleted_at IS NULL").get(requestId);
  if (!request) throw httpError(404, "Request not found.");
  if (!(await canEditRequest(user, request))) {
    throw httpError(403, "Only a Gate 1 Admin or this request's creator can submit it for Project Manager review.");
  }
  const ids = Array.from(
    new Set((Array.isArray(pmUserIds) ? pmUserIds : []).map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))
  );
  if (ids.length === 0) throw httpError(400, "Pick at least one Project Manager to send this to.");

  const roster = await listPmUsers();
  const rosterIds = new Set(roster.map((r) => Number(r.user_id)));
  const invalid = ids.filter((id) => !rosterIds.has(id));
  if (invalid.length > 0) throw httpError(400, "One or more selected people are not on the Project Manager list.");

  const now = new Date().toISOString();

  // Same resubmit rule as SLT's: replaces the previous pending PM list and
  // clears any prior PM decision so there's exactly one live set at a time.
  await db.prepare("DELETE FROM npd_request_pm_approvers WHERE request_id = ? AND decided_at IS NULL").run(requestId);
  for (const pmId of ids) {
    await db
      .prepare("INSERT OR IGNORE INTO npd_request_pm_approvers (request_id, user_id, assigned_at) VALUES (?, ?, ?)")
      .run(requestId, pmId, now);
  }

  await db
    .prepare(
      `UPDATE npd_requests SET pm_review_status = 'pending_review', pm_submitted_for_review_at = ?, pm_submitted_by = ?,
         pm_decision_by = NULL, pm_decision_at = NULL, pm_decision = NULL, updated_at = ?
       WHERE id = ?`
    )
    .run(now, user.id, now, requestId);

  const chosenPms = roster.filter((r) => ids.includes(Number(r.user_id)));
  const names = chosenPms.map((r) => r.name);
  await logActivity({
    requestId,
    user,
    action: "submitted_for_pm_review",
    description: `${user.name} sent ${request.request_number} to the Project Manager(s) for review (sent to ${names.join(", ") || "selected Project Managers"}).`,
  });

  for (const pm of chosenPms) {
    void email
      .sendPmReviewRequestedEmail({
        to: pm.email,
        recipientName: pm.name,
        requesterName: user?.name,
        requestNumber: request.request_number,
        customerName: request.customer_name,
        productName: request.product_name,
        weightedScore: request.weighted_score,
        priorityTier: request.priority_tier,
        requestId,
      })
      .catch((err) => {
        console.error(`[npd] PM review-requested email to ${pm.email} failed:`, err?.message || err);
      });
  }

  return getRequestDetail(requestId, user);
}

async function recordPmDecision({ requestId, user, decision, approverUserIds }) {
  const key = String(decision || "").trim().toLowerCase();
  if (!DECISION_LABELS[key]) throw httpError(400, "Decision must be approved, rejected, or hold.");

  const request = await db.prepare("SELECT * FROM npd_requests WHERE id = ? AND deleted_at IS NULL").get(requestId);
  if (!request) throw httpError(404, "Request not found.");
  if (request.pm_review_status !== "pending_review") {
    throw httpError(409, "This request isn't currently waiting on a Project Manager decision.");
  }

  const myAssignment = await db
    .prepare("SELECT * FROM npd_request_pm_approvers WHERE request_id = ? AND user_id = ? AND decided_at IS NULL")
    .get(requestId, user.id);
  if (!myAssignment && !canOverride(user)) {
    throw httpError(403, "This request wasn't sent to you for Project Manager review.");
  }

  // Approving is what actually releases this to SLT, so the scorecard has
  // to be complete at that point — same gate submitForReview itself checks.
  // Reject/Hold don't need this (sending an incomplete scorecard TO a
  // Project Manager so they can fill in what's missing is the whole point).
  if (key === "approved" && (request.weighted_score === null || request.weighted_score === undefined)) {
    throw httpError(400, "Fill in all 8 scorecard metrics before sending this to SLT review.");
  }

  const now = new Date().toISOString();
  if (myAssignment) {
    await db.prepare("UPDATE npd_request_pm_approvers SET decided_at = ? WHERE id = ?").run(now, myAssignment.id);
  }

  await db
    .prepare(
      `UPDATE npd_requests SET pm_review_status = ?, pm_decision = ?, pm_decision_by = ?, pm_decision_at = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(key, DECISION_LABELS[key], user.id, now, now, requestId);

  await logActivity({
    requestId,
    user,
    action: "pm_decision",
    description: `${user.name} recorded the Project Manager decision for ${request.request_number}: ${DECISION_LABELS[key]}.`,
  });

  if (key === "approved") {
    // The Project Manager's approval is also where the SLT approver(s) get
    // picked — see the design note above sendToSlt.
    await sendToSlt({ requestId, request, user, approverUserIds });
  } else {
    // Let the requester know the PM sent it back — fire-and-forget, same
    // pattern as the SLT decision email.
    const requester = request.created_by ? await db.prepare("SELECT name, email FROM users WHERE id = ?").get(request.created_by) : null;
    if (requester?.email) {
      void email
        .sendPmDecisionEmail({
          to: requester.email,
          recipientName: requester.name,
          decidedByName: user?.name,
          requestNumber: request.request_number,
          customerName: request.customer_name,
          productName: request.product_name,
          decisionLabel: DECISION_LABELS[key],
          requestId,
        })
        .catch((err) => {
          console.error(`[npd] PM decision email to ${requester.email} failed:`, err?.message || err);
        });
    }
  }

  return getRequestDetail(requestId, user);
}

async function listMyPendingPmDecisions(user) {
  if (!user?.id) return [];
  return db
    .prepare(
      `SELECT r.*, u.name AS created_by_name
       FROM npd_requests r
       JOIN npd_request_pm_approvers a ON a.request_id = r.id
       LEFT JOIN users u ON u.id = r.created_by
       WHERE r.deleted_at IS NULL AND r.pm_review_status = 'pending_review'
         AND a.user_id = ? AND a.decided_at IS NULL
       ORDER BY r.pm_submitted_for_review_at ASC`
    )
    .all(user.id);
}

async function recordDecision({ requestId, user, decision }) {
  const key = String(decision || "").trim().toLowerCase();
  if (!DECISION_LABELS[key]) throw httpError(400, "Decision must be approved, rejected, or hold.");

  const request = await db.prepare("SELECT * FROM npd_requests WHERE id = ? AND deleted_at IS NULL").get(requestId);
  if (!request) throw httpError(404, "Request not found.");
  if (request.review_status !== "pending_review") {
    throw httpError(409, "This request isn't currently waiting on an SLT decision.");
  }

  const myAssignment = await db
    .prepare("SELECT * FROM npd_request_approvers WHERE request_id = ? AND user_id = ? AND decided_at IS NULL")
    .get(requestId, user.id);
  if (!myAssignment && !canOverride(user)) {
    throw httpError(403, "This request wasn't sent to you for review.");
  }

  const now = new Date().toISOString();
  if (myAssignment) {
    await db.prepare("UPDATE npd_request_approvers SET decided_at = ? WHERE id = ?").run(now, myAssignment.id);
  }

  await db
    .prepare(
      `UPDATE npd_requests SET review_status = ?, decision = ?, decision_by = ?, decision_at = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(key, DECISION_LABELS[key], user.id, now, now, requestId);

  await logActivity({
    requestId,
    user,
    action: "slt_decision",
    description: `${user.name} recorded the SLT decision for ${request.request_number}: ${DECISION_LABELS[key]}.`,
  });

  // Let the requester know their request got a decision — fire-and-forget,
  // same pattern as the review-requested email above.
  const requester = request.created_by ? await db.prepare("SELECT name, email FROM users WHERE id = ?").get(request.created_by) : null;
  if (requester?.email) {
    void email
      .sendSltDecisionEmail({
        to: requester.email,
        recipientName: requester.name,
        decidedByName: user?.name,
        requestNumber: request.request_number,
        customerName: request.customer_name,
        productName: request.product_name,
        decisionLabel: DECISION_LABELS[key],
        requestId,
      })
      .catch((err) => {
        console.error(`[npd] SLT decision email to ${requester.email} failed:`, err?.message || err);
      });
  }

  return getRequestDetail(requestId, user);
}

async function listMyPendingDecisions(user) {
  if (!user?.id) return [];
  return db
    .prepare(
      `SELECT r.*, u.name AS created_by_name
       FROM npd_requests r
       JOIN npd_request_approvers a ON a.request_id = r.id
       LEFT JOIN users u ON u.id = r.created_by
       WHERE r.deleted_at IS NULL AND r.review_status = 'pending_review'
         AND a.user_id = ? AND a.decided_at IS NULL
       ORDER BY r.submitted_for_review_at ASC`
    )
    .all(user.id);
}

// ─── Activity log ───────────────────────────────────────────────────────────

async function logActivity({ requestId, user, action, description }) {
  await db
    .prepare(
      `INSERT INTO npd_activity_log (request_id, step_id, user_id, user_name, action, old_status, new_status, description)
       VALUES (?, NULL, ?, ?, ?, NULL, NULL, ?)`
    )
    .run(requestId, user?.id || null, user?.name || "System", action, description);
}

async function generateRequestNumber() {
  const now = new Date();
  const year = now.getFullYear();
  const row = await db
    .prepare("SELECT COUNT(*) AS c FROM npd_requests WHERE request_number LIKE ?")
    .get(`NPD-${year}-%`);
  const next = (Number(row?.c) || 0) + 1;
  return `NPD-${year}-${String(next).padStart(4, "0")}`;
}

// ─── Gate 1 scoring rules (weights / thresholds / priority cutoffs) ────────
// 2026-11-15, by explicit request: the Gate 1 scoring methodology (the 8
// metrics' weights, the 4 auto-scored metrics' dollar/kg thresholds, and the
// Priority 1/2/Review cutoffs — all hardcoded in npdScoring.js) needed to be
// (1) visible from within the NPD module, (2) editable by anyone with
// general NPD access (not just admins — that's the literal request: "who so
// ever are given edit access they should be able to edit those details
// too"), and (3) changed WITHOUT retroactively altering the score on any
// request already saved, even if that old request is edited again later.
//
// How the "never retroactive" guarantee actually works: npd_scoring_config_
// versions is append-only — saving new rules always INSERTs a new row, it
// never updates an existing one, so a past version's numbers can never
// change under a request that's locked to it. Every npd_requests row stores
// which version id it was scored with (scoring_config_version_id). A brand
// new request always uses whatever the CURRENT/latest version is (see
// createRequest). Editing an EXISTING request re-scores it using THAT
// REQUEST'S OWN locked version id — never the current/latest one — so
// editing an old request's inputs after the rules changed still scores it
// by the rules that were in effect (or last in effect for it) when it was
// first scored (see updateRequest). A NULL version id means "scored before
// this feature existed" / "never customized" — that correctly resolves to
// the original hardcoded defaults with no backfill needed, since those
// defaults are exactly what every request was scored with before now.
//
// No boot-time seed row either (same convention as slt_calendar_subscription
// elsewhere in this codebase): until someone actually edits the rules,
// getActiveScoringConfig() just returns npdScoring.DEFAULT_SCORING_CONFIG
// with isDefault:true and id:null.

// Accepts either an already-parsed object or a JSON string (defensive —
// db drivers can hand back either depending on column type/dialect).
function parseConfigJson(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

// Validates a submitted scoring-config payload and returns the clean,
// normalized object that actually gets persisted. Throws a 400 with a
// specific, user-facing message on anything invalid — this is the ONLY
// gate on what can be saved, so it has to be strict: weights must add to
// 100 (so the weighted score still maxes out at 100 exactly like the source
// workbook), each metric's 4 thresholds must strictly increase (otherwise
// "below threshold N" stops meaning anything), and the 3 priority cutoffs
// must strictly decrease (Priority 1 > Priority 2 > Review) so the tiers
// stay a well-ordered ladder.
function validateScoringConfig(input) {
  const weightKeys = Object.keys(npdScoring.DEFAULT_SCORING_CONFIG.weights);
  const submittedWeights = input?.weights || {};
  const weights = {};
  let weightSum = 0;
  for (const key of weightKeys) {
    const n = npdScoring.toFiniteNumber(submittedWeights[key]);
    if (n === null || n < 0) throw httpError(400, `The weight for "${key}" must be a number of 0 or more.`);
    weights[key] = n;
    weightSum += n;
  }
  // Rounded to 2dp before comparing so ordinary floating-point noise
  // (e.g. 14.999999999999998) doesn't falsely reject an exact 100.
  if (Math.round(weightSum * 100) / 100 !== 100) {
    throw httpError(400, `The 8 weights must add up to exactly 100 — they currently add up to ${weightSum}.`);
  }

  function ascendingThresholds(label, arr) {
    const list = Array.isArray(arr) ? arr.map((x) => npdScoring.toFiniteNumber(x)) : [];
    if (list.length !== 4 || list.some((x) => x === null)) {
      throw httpError(400, `${label} needs exactly 4 numeric thresholds.`);
    }
    for (let i = 1; i < list.length; i++) {
      if (!(list[i] > list[i - 1])) throw httpError(400, `${label}'s thresholds must strictly increase (each one bigger than the last).`);
    }
    return list;
  }

  const submittedThresholds = input?.thresholds || {};
  const volumeThresholds = ascendingThresholds("Annual Volume (kg)", submittedThresholds.volumeThresholds);
  const revenueThresholds = ascendingThresholds("Annual Revenue ($)", submittedThresholds.revenueThresholds);
  const gpDollarThresholds = ascendingThresholds("Annual GP$ ($)", submittedThresholds.gpDollarThresholds);
  const gpPercentThresholds = ascendingThresholds("GP% (as a decimal, e.g. 0.12 for 12%)", submittedThresholds.gpPercentThresholds);

  const submittedCutoffs = input?.priorityCutoffs || {};
  const priority1 = npdScoring.toFiniteNumber(submittedCutoffs.priority1);
  const priority2 = npdScoring.toFiniteNumber(submittedCutoffs.priority2);
  const review = npdScoring.toFiniteNumber(submittedCutoffs.review);
  if (priority1 === null || priority2 === null || review === null) {
    throw httpError(400, "The Priority 1 / Priority 2 / Review cutoffs are all required.");
  }
  if (!(priority1 > priority2 && priority2 > review)) {
    throw httpError(400, "The cutoffs must strictly decrease: Priority 1 must be higher than Priority 2, and Priority 2 higher than Review.");
  }

  return {
    weights,
    volumeThresholds,
    revenueThresholds,
    gpDollarThresholds,
    gpPercentThresholds,
    priorityCutoffs: { priority1, priority2, review },
  };
}

// Shapes a npd_scoring_config_versions row (or its absence) into what the
// frontend/callers actually want: the parsed config object plus display
// metadata. A missing row (id undefined/null) means "nobody has customized
// this yet" — resolves to the built-in defaults, matching every request
// scored before this feature existed.
function rowToScoringConfig(row) {
  if (!row || !row.id) {
    return {
      id: null,
      config: npdScoring.DEFAULT_SCORING_CONFIG,
      note: null,
      created_by_name: null,
      created_at: null,
      isDefault: true,
    };
  }
  return {
    id: row.id,
    config: parseConfigJson(row.config_json) || npdScoring.DEFAULT_SCORING_CONFIG,
    note: row.note || null,
    created_by_name: row.created_by_name || null,
    created_at: row.created_at,
    isDefault: false,
  };
}

// The version currently in effect for any BRAND NEW request (the most
// recently saved row, or the built-in defaults if the rules have never
// been customized).
async function getActiveScoringConfig() {
  const row = await db
    .prepare(
      `SELECT scc.*, u.name AS created_by_name FROM npd_scoring_config_versions scc
       LEFT JOIN users u ON u.id = scc.created_by
       ORDER BY scc.id DESC LIMIT 1`
    )
    .get();
  return rowToScoringConfig(row);
}

// A specific locked-in version by id — this is what an EXISTING request's
// edit path must use (never getActiveScoringConfig) so its score doesn't
// silently shift just because someone else changed the rules in the
// meantime. id of null/undefined correctly resolves to the defaults.
async function getScoringConfigById(id) {
  if (!id) return rowToScoringConfig(null);
  const row = await db
    .prepare(
      `SELECT scc.*, u.name AS created_by_name FROM npd_scoring_config_versions scc
       LEFT JOIN users u ON u.id = scc.created_by WHERE scc.id = ?`
    )
    .get(id);
  return rowToScoringConfig(row);
}

async function listScoringConfigHistory() {
  const rows = await db
    .prepare(
      `SELECT scc.*, u.name AS created_by_name FROM npd_scoring_config_versions scc
       LEFT JOIN users u ON u.id = scc.created_by ORDER BY scc.id DESC`
    )
    .all();
  return rows.map(rowToScoringConfig);
}

// Always INSERTs a new immutable version — never updates an existing row.
// That's what makes the "already-scored requests never silently change"
// guarantee hold: anything that locked onto an older version id keeps
// reading that exact row, untouched, forever.
async function updateScoringConfig({ user, body }) {
  const validated = validateScoringConfig(body);
  const note = body?.note ? String(body.note).trim().slice(0, 1000) : null;
  const now = new Date().toISOString();
  const result = await db
    .prepare("INSERT INTO npd_scoring_config_versions (config_json, note, created_by, created_at) VALUES (?, ?, ?, ?)")
    .run(JSON.stringify(validated), note, user?.id || null, now);
  return getScoringConfigById(result.lastInsertRowid);
}

// ─── Gate 1 scorecard ───────────────────────────────────────────────────────
// Mirrors the source "New Product Launch Scorecard" workbook's Launch
// Scorecard tab exactly: 4 metrics auto-scored from dollar/kg thresholds, 4
// scored manually 1-5, blended into one weighted 0-100 score, classified
// into a priority tier. See npdScoring.js for the actual math.

// `config` is the Gate 1 scoring-rules version to use for this calculation —
// see createRequest/updateRequest below for which one each path passes in.
// Omitting it falls back to the original hardcoded defaults, same as before
// scoring became configurable.
function buildScorecardFields(source, config = npdScoring.DEFAULT_SCORING_CONFIG) {
  const annual_volume_kg = npdScoring.toFiniteNumber(source?.annual_volume_kg);
  const annual_revenue = npdScoring.toFiniteNumber(source?.annual_revenue);
  const annual_gp_dollars = npdScoring.toFiniteNumber(source?.annual_gp_dollars);
  // Accept GP% either as a decimal fraction (0.11) or as a plain percentage
  // (11) — people naturally type percentages as whole numbers, and only a
  // fraction would ever legitimately exceed 1 in the "already a fraction"
  // sense, so anything >1 is treated as a percentage and divided down.
  let gp_percent = npdScoring.toFiniteNumber(source?.gp_percent);
  if (gp_percent !== null && gp_percent > 1) gp_percent = gp_percent / 100;
  const strategic_fit_score = npdScoring.toManualScore(source?.strategic_fit_score);
  const customer_market_value_score = npdScoring.toManualScore(source?.customer_market_value_score);
  const complexity_score = npdScoring.toManualScore(source?.complexity_score);
  const speed_to_market_score = npdScoring.toManualScore(source?.speed_to_market_score);
  const capex_required = npdScoring.toFiniteNumber(source?.capex_required);
  const customer_commitment = source?.customer_commitment ? String(source.customer_commitment).trim() : null;
  const key_strategic_rationale = source?.key_strategic_rationale ? String(source.key_strategic_rationale).trim() : null;
  const key_risks_comments = source?.key_risks_comments ? String(source.key_risks_comments).trim() : null;
  const decision = source?.decision ? String(source.decision).trim() : null;

  const computed = npdScoring.computeScorecard(
    {
      annualVolumeKg: annual_volume_kg,
      annualRevenue: annual_revenue,
      annualGpDollars: annual_gp_dollars,
      gpPercent: gp_percent,
      strategicFitScore: strategic_fit_score,
      customerMarketValueScore: customer_market_value_score,
      complexityScore: complexity_score,
      speedToMarketScore: speed_to_market_score,
    },
    config
  );

  return {
    annual_volume_kg,
    annual_revenue,
    annual_gp_dollars,
    gp_percent,
    strategic_fit_score,
    customer_market_value_score,
    complexity_score,
    speed_to_market_score,
    volume_score: computed.volumeScore,
    revenue_score: computed.revenueScore,
    gp_dollar_score: computed.gpDollarScore,
    gp_percent_score: computed.gpPercentScore,
    weighted_score: computed.weightedScore,
    priority_tier: computed.priorityTier,
    capex_required,
    customer_commitment,
    key_strategic_rationale,
    key_risks_comments,
    decision,
  };
}

// Project-identity fields that sit alongside the scorecard on the same row
// (match the source workbook's own columns — Product/SKU, Customer, Channel,
// Plant, Start Date, Target Launch Date are ordinary columns on the same
// single scorecard row as everything else, not a separate section).
function buildIdentityFields(source) {
  return {
    customer_name: String(source?.customer_name || "").trim(),
    product_name: String(source?.product_name || "").trim(),
    plant: source?.plant ? String(source.plant).trim() : null,
    channel: source?.channel ? String(source.channel).trim() : null,
    start_date: source?.start_date || null,
    requested_launch_date: source?.requested_launch_date || null,
  };
}

// Same "Untitled request" fallback as the frontend's npdIdentityLabel
// (NpdDashboardPage.jsx) — Customer/Product are optional now, so the
// activity-log line below should never read "... for  — ." when both are
// left blank.
function npdIdentityLabel(customerName, productName) {
  const c = (customerName || "").trim();
  const p = (productName || "").trim();
  if (!c && !p) return "Untitled request";
  if (!c) return p;
  if (!p) return c;
  return `${c} — ${p}`;
}

async function createRequest({ user, body }) {
  // Every Gate 1 field, identity fields (Customer/Product) included, is
  // optional — buildIdentityFields already defaults a missing one to "" (the
  // columns are NOT NULL, but an empty string satisfies that), so there's no
  // required-field check here on purpose.
  const identity = buildIdentityFields(body);

  // A brand new request always scores against whatever the CURRENT scoring
  // rules are, and locks its scoring_config_version_id to that version so a
  // later rule change never silently moves its score (see the big comment
  // above getActiveScoringConfig for the full rationale).
  const activeConfig = await getActiveScoringConfig();
  const scorecard = buildScorecardFields(body, activeConfig.config);
  const requestNumber = await generateRequestNumber();
  const now = new Date().toISOString();

  const result = await db
    .prepare(
      `INSERT INTO npd_requests
        (request_number, customer_name, product_name, sales_rep_id, plant,
         channel, start_date, requested_launch_date,
         annual_volume_kg, annual_revenue, annual_gp_dollars, gp_percent,
         strategic_fit_score, customer_market_value_score, complexity_score, speed_to_market_score,
         volume_score, revenue_score, gp_dollar_score, gp_percent_score, weighted_score, priority_tier,
         capex_required, customer_commitment, key_strategic_rationale, key_risks_comments, decision,
         scoring_config_version_id,
         status, current_step, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_progress', 1, ?, ?, ?)`
    )
    .run(
      requestNumber,
      identity.customer_name,
      identity.product_name,
      user.id,
      identity.plant,
      identity.channel,
      identity.start_date,
      identity.requested_launch_date,
      scorecard.annual_volume_kg,
      scorecard.annual_revenue,
      scorecard.annual_gp_dollars,
      scorecard.gp_percent,
      scorecard.strategic_fit_score,
      scorecard.customer_market_value_score,
      scorecard.complexity_score,
      scorecard.speed_to_market_score,
      scorecard.volume_score,
      scorecard.revenue_score,
      scorecard.gp_dollar_score,
      scorecard.gp_percent_score,
      scorecard.weighted_score,
      scorecard.priority_tier,
      scorecard.capex_required,
      scorecard.customer_commitment,
      scorecard.key_strategic_rationale,
      scorecard.key_risks_comments,
      scorecard.decision,
      activeConfig.id,
      user.id,
      now,
      now
    );
  const requestId = result.lastInsertRowid;

  await logActivity({
    requestId,
    user,
    action: "request_created",
    description: `${user.name} created ${requestNumber} for ${npdIdentityLabel(identity.customer_name, identity.product_name)}.`,
  });

  return getRequestDetail(requestId, user);
}

async function updateRequest({ requestId, user, body }) {
  const request = await db.prepare("SELECT * FROM npd_requests WHERE id = ? AND deleted_at IS NULL").get(requestId);
  if (!request) throw httpError(404, "Request not found.");
  if (!(await canEditRequest(user, request))) {
    throw httpError(403, "Only a Gate 1 Admin or this request's creator can edit it.");
  }

  // Same "every field is optional" rule as createRequest above — no
  // required-field check on identity.customer_name/product_name here.
  const identity = buildIdentityFields(body);

  // Re-score using THIS REQUEST'S OWN locked scoring rules — never the
  // current/latest ones. That's what guarantees editing an old request's
  // numbers never pulls in a rules change made after it was first scored,
  // even if the request itself gets edited again and again later.
  // request.scoring_config_version_id is null for requests scored before
  // this feature existed or while the rules had never been customized —
  // getScoringConfigById(null) correctly resolves that to the original
  // hardcoded defaults, which is exactly what scored it the first time.
  const lockedConfig = await getScoringConfigById(request.scoring_config_version_id);
  const scorecard = buildScorecardFields(body, lockedConfig.config);
  const now = new Date().toISOString();

  await db
    .prepare(
      `UPDATE npd_requests SET
         customer_name = ?, product_name = ?, plant = ?, channel = ?, start_date = ?, requested_launch_date = ?,
         annual_volume_kg = ?, annual_revenue = ?, annual_gp_dollars = ?, gp_percent = ?,
         strategic_fit_score = ?, customer_market_value_score = ?, complexity_score = ?, speed_to_market_score = ?,
         volume_score = ?, revenue_score = ?, gp_dollar_score = ?, gp_percent_score = ?, weighted_score = ?, priority_tier = ?,
         capex_required = ?, customer_commitment = ?, key_strategic_rationale = ?, key_risks_comments = ?, decision = ?,
         updated_at = ?
       WHERE id = ?`
    )
    .run(
      identity.customer_name,
      identity.product_name,
      identity.plant,
      identity.channel,
      identity.start_date,
      identity.requested_launch_date,
      scorecard.annual_volume_kg,
      scorecard.annual_revenue,
      scorecard.annual_gp_dollars,
      scorecard.gp_percent,
      scorecard.strategic_fit_score,
      scorecard.customer_market_value_score,
      scorecard.complexity_score,
      scorecard.speed_to_market_score,
      scorecard.volume_score,
      scorecard.revenue_score,
      scorecard.gp_dollar_score,
      scorecard.gp_percent_score,
      scorecard.weighted_score,
      scorecard.priority_tier,
      scorecard.capex_required,
      scorecard.customer_commitment,
      scorecard.key_strategic_rationale,
      scorecard.key_risks_comments,
      scorecard.decision,
      now,
      requestId
    );

  await logActivity({
    requestId,
    user,
    action: "request_updated",
    description: `${user.name} updated the Gate 1 scorecard for ${request.request_number}.`,
  });

  return getRequestDetail(requestId, user);
}

// ─── Request detail / listing ──────────────────────────────────────────────

async function getRequestDetail(requestId, user) {
  const request = await db
    .prepare(`SELECT r.*, u.name AS created_by_name FROM npd_requests r LEFT JOIN users u ON u.id = r.created_by WHERE r.id = ?`)
    .get(requestId);
  if (!request) return null;

  const attachments = await db
    .prepare(`SELECT a.*, u.name AS uploaded_by_name FROM npd_attachments a LEFT JOIN users u ON u.id = a.uploaded_by WHERE a.request_id = ? ORDER BY a.uploaded_at DESC`)
    .all(requestId);
  const comments = await db
    .prepare(`SELECT c.*, u.name AS created_by_name FROM npd_comments c LEFT JOIN users u ON u.id = c.created_by WHERE c.request_id = ? ORDER BY c.created_at ASC`)
    .all(requestId);
  const activity = await db.prepare(`SELECT * FROM npd_activity_log WHERE request_id = ? ORDER BY created_at ASC, id ASC`).all(requestId);
  const approvers = await db
    .prepare(
      `SELECT a.user_id, u.name, u.email, a.assigned_at, a.decided_at
       FROM npd_request_approvers a JOIN users u ON u.id = a.user_id
       WHERE a.request_id = ? ORDER BY a.assigned_at ASC`
    )
    .all(requestId);
  const pmApprovers = await db
    .prepare(
      `SELECT a.user_id, u.name, u.email, a.assigned_at, a.decided_at
       FROM npd_request_pm_approvers a JOIN users u ON u.id = a.user_id
       WHERE a.request_id = ? ORDER BY a.assigned_at ASC`
    )
    .all(requestId);

  const canEdit = user ? await canEditRequest(user, request) : undefined;

  return { ...request, attachments, comments, activity, approvers, pm_approvers: pmApprovers, can_edit: canEdit };
}

async function listRequests() {
  return db
    .prepare(
      `SELECT r.*, u.name AS created_by_name FROM npd_requests r LEFT JOIN users u ON u.id = r.created_by
       WHERE r.deleted_at IS NULL ORDER BY r.created_at DESC`
    )
    .all();
}

// Soft delete — the request drops off the list immediately but the row (and
// its full activity log, attachments, comments) stays in the database rather
// than being destroyed, so nothing here is unrecoverable from the database
// side even though there's no "undo" button in the UI yet.
async function deleteRequest({ requestId, user }) {
  if (!(await canDeleteRequest(user))) throw httpError(403, "You do not have permission to delete NPD requests.");
  const request = await db.prepare("SELECT * FROM npd_requests WHERE id = ?").get(requestId);
  if (!request) throw httpError(404, "Request not found.");
  if (request.deleted_at) throw httpError(400, "This request has already been deleted.");
  const now = new Date().toISOString();
  await db.prepare("UPDATE npd_requests SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ?").run(now, user.id, now, requestId);
  await logActivity({
    requestId,
    user,
    action: "request_deleted",
    description: `${user.name} deleted request ${request.request_number}.`,
  });
  return { ok: true };
}

// ─── Comments / attachments ─────────────────────────────────────────────────

async function addComment({ requestId, user, comment }) {
  const text = String(comment || "").trim();
  if (!text) throw httpError(400, "Comment cannot be empty.");
  const now = new Date().toISOString();
  const result = await db
    .prepare(`INSERT INTO npd_comments (request_id, step_id, created_by, comment, created_at) VALUES (?, NULL, ?, ?, ?)`)
    .run(requestId, user.id, text, now);
  return db.prepare("SELECT c.*, u.name AS created_by_name FROM npd_comments c LEFT JOIN users u ON u.id = c.created_by WHERE c.id = ?").get(result.lastInsertRowid);
}

async function addAttachment({ requestId, user, fileName, originalFileName, fileUrl, fileType }) {
  const now = new Date().toISOString();
  const result = await db
    .prepare(
      `INSERT INTO npd_attachments (request_id, step_id, uploaded_by, file_name, original_file_name, file_url, file_type, uploaded_at)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`
    )
    .run(requestId, user.id, fileName, originalFileName, fileUrl, fileType, now);
  return db
    .prepare("SELECT a.*, u.name AS uploaded_by_name FROM npd_attachments a LEFT JOIN users u ON u.id = a.uploaded_by WHERE a.id = ?")
    .get(result.lastInsertRowid);
}

module.exports = {
  // Exported for npdGate2.service.js to reuse rather than duplicate — same
  // admin-override convention, same error-shaping helper, same activity-log
  // writer used everywhere else in this module.
  httpError,
  canOverride,
  logActivity,
  hasNpdAccess,
  listAccessUsers,
  grantAccess,
  revokeAccess,
  canDeleteRequest,
  listDeleteAccessUsers,
  isGate1Admin,
  canEditRequest,
  listGate1Admins,
  addGate1Admin,
  removeGate1Admin,
  grantDeleteAccess,
  revokeDeleteAccess,
  listSltUsers,
  addSltUser,
  removeSltUser,
  listPmUsers,
  addPmUser,
  removePmUser,
  submitForReview,
  recordDecision,
  listMyPendingDecisions,
  submitForPmReview,
  recordPmDecision,
  listMyPendingPmDecisions,
  getActiveScoringConfig,
  getScoringConfigById,
  listScoringConfigHistory,
  updateScoringConfig,
  buildScorecardFields,
  createRequest,
  updateRequest,
  getRequestDetail,
  listRequests,
  deleteRequest,
  addComment,
  addAttachment,
};
