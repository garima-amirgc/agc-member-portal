import { useEffect, useState } from "react";
import { useParams, Link, useLocation, useNavigate } from "react-router-dom";
import PageHeader from "../components/PageHeader";
import { PAGE_SHELL } from "../constants/pageLayout";
import api, { postNpdAttachment } from "../services/api";
import { friendlyErrorMessage } from "../services/friendlyError";
import NpdScorecardForm, { npdRequestToForm } from "../components/npd/NpdScorecardForm";
import NpdGate2Panel from "../components/npd/NpdGate2Panel";
import NpdGate3Panel, { GATE3_VIEWS } from "../components/npd/NpdGate3Panel";
import NpdStageTracker from "../components/npd/NpdStageTracker";
import { npdPriorityBadgeClass } from "../utils/npdScoring";
import { useAuth } from "../context/AuthContext";

const FIELD = "rounded border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900";

// Documents/Comments/Activity are metadata about the request, not a stage in
// the launch itself — those three stay a small secondary tab row. Moving
// between Gate 1/2/3 happens via the NpdStageTracker above instead (added
// 2026-11-24), which also shows at a glance where a launch actually stands.
const TABS = [
  { key: "documents", label: "Documents" },
  { key: "comments", label: "Comments" },
  { key: "activity", label: "Activity History" },
];

export default function NpdRequestDetailPage() {
  const { id } = useParams();
  const location = useLocation();
  const navigate = useNavigate();

  const [request, setRequest] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // Picks up the one-time "could not send it for Project Manager review"
  // reason carried over from NpdNewRequestPage when creating + submitting
  // for review in one step only partly succeeds (request created, but the
  // review submission itself failed). Kept separate from the load/delete
  // `error` above (which load() resets on every fetch) so it isn't wiped
  // out the moment this page's data finishes loading.
  const [pmError, setPmError] = useState(() => location.state?.sltError || "");
  const [tab, setTab] = useState("overview");
  // Which gate (overview/gate2/gate3) the Stage Tracker last pointed at —
  // kept separate from `tab` so that switching to Documents/Comments/
  // Activity History doesn't lose track of which gate's content "Main"
  // should jump back to. Updated together with `tab` whenever a Stage
  // Tracker node is clicked; left alone when a Main/Documents/Comments/
  // Activity sub-tab below it is clicked instead. (2026-11-24 — the gate's
  // own content became a real first tab here, alongside Documents/Comments/
  // Activity History, all in one consistently-styled tab bar, instead of
  // always showing above a separate little pill row.)
  const [activeGateTab, setActiveGateTab] = useState("overview");
  // Which Gate 3 sub-view (Project Dashboard/Gantt View/Launch Plan/Task
  // Library) is showing. Used to be NpdGate3Panel's own internal state,
  // rendered as a second tab row stacked directly under this page's Main/
  // Documents/Comments/Activity History row — reported as confusing
  // (2026-11-29: "i don't want 2 tabs section"). Lifted up here so those
  // four can be folded into this single outer tab row instead, right where
  // the generic "Main" button sits for every other gate.
  const [gate3View, setGate3View] = useState("dashboard");

  useEffect(() => {
    if (location.state?.sltError) {
      navigate(location.pathname, { replace: true, state: {} });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const { data } = await api.get(`/npd/requests/${id}`);
      setRequest(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not load this request."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const deleteRequest = async () => {
    if (!window.confirm(`Delete ${request.request_number}? This cannot be undone from here.`)) return;
    setError("");
    try {
      await api.delete(`/npd/requests/${id}`);
      window.dispatchEvent(new Event("agc-npd-changed"));
      window.location.href = "/npd";
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not delete this request."));
    }
  };

  if (loading) return <div className={PAGE_SHELL}><p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p></div>;
  if (error && !request) {
    return (
      <div className={PAGE_SHELL}>
        <div className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
          {error}
        </div>
      </div>
    );
  }
  if (!request) return null;

  const selectGate = (key) => {
    setTab(key);
    setActiveGateTab(key);
  };

  return (
    <div className={PAGE_SHELL}>
      <div className="card flex flex-wrap items-start justify-between gap-3 p-4 sm:p-5">
        <PageHeader
          title={`${request.request_number} — ${request.product_name || "Untitled request"}`}
          subtitle={request.customer_name}
        />
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={deleteRequest}
            className="btn-danger"
          >
            Delete
          </button>
          <Link to="/npd" className="text-sm font-semibold text-[#0B3EAF] underline dark:text-[#A7D344]">
            ← All requests
          </Link>
        </div>
      </div>

      <NpdStageTracker request={request} activeTab={activeGateTab} onSelectTab={selectGate} />

      {error ? (
        <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
          {error}
        </div>
      ) : null}

      {pmError ? (
        <div className="flex items-start justify-between gap-3 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
          <span>
            Request created, but it wasn't sent for Project Manager review: {pmError} Click Edit below, re-pick the Project Manager(s), and
            save to try again.
          </span>
          <button
            type="button"
            onClick={() => setPmError("")}
            className="shrink-0 font-semibold text-amber-900 underline dark:text-amber-200"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-800">
        {activeGateTab === "gate3" ? (
          GATE3_VIEWS.map((v) => (
            <button
              key={v.key}
              type="button"
              onClick={() => {
                setTab("gate3");
                setGate3View(v.key);
              }}
              className={`rounded-t px-4 py-2 text-sm font-semibold ${
                tab === "gate3" && gate3View === v.key
                  ? "border-b-2 border-[#0B3EAF] text-[#0B3EAF] dark:border-[#A7D344] dark:text-[#A7D344]"
                  : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              {v.label}
            </button>
          ))
        ) : (
          <button
            type="button"
            onClick={() => setTab(activeGateTab)}
            className={`rounded-t px-4 py-2 text-sm font-semibold ${
              tab === activeGateTab
                ? "border-b-2 border-[#0B3EAF] text-[#0B3EAF] dark:border-[#A7D344] dark:text-[#A7D344]"
                : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
            }`}
          >
            Main
          </button>
        )}
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`rounded-t px-4 py-2 text-sm font-semibold ${
              tab === t.key
                ? "border-b-2 border-[#0B3EAF] text-[#0B3EAF] dark:border-[#A7D344] dark:text-[#A7D344]"
                : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "overview" ? <OverviewTab request={request} onUpdated={setRequest} /> : null}
      {tab === "gate2" ? <NpdGate2Panel requestId={request.id} onRequestChanged={setRequest} /> : null}
      {tab === "gate3" ? (
        <NpdGate3Panel requestId={request.id} onRequestChanged={setRequest} view={gate3View} onViewChange={setGate3View} />
      ) : null}
      {tab === "documents" ? <DocumentsTab request={request} onUpdated={setRequest} /> : null}
      {tab === "comments" ? <CommentsTab request={request} onUpdated={setRequest} /> : null}
      {tab === "activity" ? <ActivityTab request={request} /> : null}
    </div>
  );
}

// Overview tab shows the Gate 1 scorecard. "Edit" swaps in the same form
// NpdNewRequestPage uses (live weighted-score preview included) and saves
// with PUT /npd/requests/:id, which recomputes the Weighted Score/Priority
// server-side exactly as creation does.
function OverviewTab({ request, onUpdated }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(() => npdRequestToForm(request));
  const [pmOptions, setPmOptions] = useState([]);
  // The scoring-rules version THIS request is actually locked to — never
  // whatever's currently active — so the live preview while editing matches
  // what Save will actually recompute with (updateRequest re-scores against
  // request.scoring_config_version_id, not the current active config; see
  // "Gate 1 scoring rules made configurable"). A null version id (request
  // scored before this feature existed, or never customized) correctly
  // stays undefined here, which previewScorecard treats as the defaults —
  // the same thing getScoringConfigById(null) resolves to server-side.
  const [scoringConfig, setScoringConfig] = useState(undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const startEdit = () => {
    setForm(npdRequestToForm(request));
    setError("");
    setEditing(true);
    api
      .get("/npd/pm-users")
      .then(({ data }) => setPmOptions(Array.isArray(data) ? data : []))
      .catch(() => setPmOptions([]));
    if (request.scoring_config_version_id) {
      api
        .get("/npd/scoring-config/history")
        .then(({ data }) => {
          const match = Array.isArray(data) ? data.find((v) => v.id === request.scoring_config_version_id) : null;
          setScoringConfig(match?.config);
        })
        .catch(() => setScoringConfig(undefined));
    } else {
      setScoringConfig(undefined);
    }
  };

  const update = (key, value) => setForm((f) => ({ ...f, [key]: value }));

  // Previously-pending Project Manager(s) this request was already sent to,
  // before whatever the form's Project Manager dropdown currently has
  // selected.
  const previouslyPendingIds = (request.pm_approvers || [])
    .filter((a) => !a.decided_at)
    .map((a) => String(a.user_id));

  const save = async (e) => {
    e.preventDefault();
    setError("");
    setSaving(true);
    try {
      const { data } = await api.put(`/npd/requests/${request.id}`, form);
      let finalData = data;
      // Only re-submit when the Project Manager selection actually changed
      // from what was already pending — otherwise saving unrelated fields
      // would spam a fresh "sent for review" every time.
      const selectionChanged =
        form.pm_approver_ids.length !== previouslyPendingIds.length ||
        form.pm_approver_ids.some((id) => !previouslyPendingIds.includes(id));
      if (form.pm_approver_ids.length > 0 && selectionChanged) {
        try {
          const resubmitRes = await api.post(`/npd/requests/${request.id}/submit-for-pm-review`, {
            pm_user_ids: form.pm_approver_ids.map(Number),
          });
          finalData = resubmitRes.data;
        } catch (reviewErr) {
          setError(friendlyErrorMessage(reviewErr, "Saved, but could not send this for Project Manager review."));
        }
      }
      onUpdated(finalData);
      window.dispatchEvent(new Event("agc-npd-changed"));
      setEditing(false);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not save changes."));
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <form onSubmit={save} className="space-y-4">
        {error ? (
          <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
            {error}
          </div>
        ) : null}
        <NpdScorecardForm form={form} onChange={update} submitting={saving} pmOptions={pmOptions} scoringConfig={scoringConfig} />
        <div className="flex gap-2">
          <button type="submit" disabled={saving} className="btn-primary">
            {saving ? "Saving…" : "Save changes"}
          </button>
          <button type="button" onClick={() => setEditing(false)} disabled={saving} className="btn-secondary">
            Cancel
          </button>
        </div>
      </form>
    );
  }

  const rows = [
    ["Channel", request.channel || "—"],
    ["Plant", request.plant || "—"],
    ["Submit Date", request.start_date || "—"],
    ["Requested Launch Date", request.requested_launch_date || "—"],
    ["Created by", `${request.created_by_name || "—"} on ${new Date(request.created_at).toLocaleDateString()}`],
  ];

  return (
    <div className="space-y-4">
      {error ? (
        <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
          {error}
        </div>
      ) : null}
      <section className="card p-4 sm:p-6">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</dt>
              <dd className="text-sm text-slate-800 dark:text-slate-100">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <ScorecardSummary request={request} onEdit={startEdit} />
      <PmReviewPanel request={request} onUpdated={onUpdated} onEdit={startEdit} />
      <SltReviewPanel request={request} onUpdated={onUpdated} onEdit={startEdit} />
    </div>
  );
}

// Project Manager review (2026-12-14) — the new stage in FRONT of SLT
// review below. The submit/resubmit control for WHO it goes to lives in the
// scorecard form itself (pick Project Manager(s) from the dropdown there
// and save); this panel shows where things stand and, for whoever it's
// pending on right now, the Approve/Hold/Reject controls. Unlike the SLT
// panel below, Approve here isn't a single click — the Project Manager also
// picks which SLT member(s) this goes to as part of approving (per explicit
// design: the requester only ever picks the Project Manager(s), not SLT).
// Any one of the people it was sent to deciding settles it (first response
// wins), same rule as SLT.
function PmReviewPanel({ request, onUpdated, onEdit }) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sltOptions, setSltOptions] = useState([]);
  const [selectedSltIds, setSelectedSltIds] = useState([]);

  const pmApprovers = request.pm_approvers || [];
  const myPendingAssignment = pmApprovers.find((a) => !a.decided_at && Number(a.user_id) === Number(user?.id));

  useEffect(() => {
    if (!myPendingAssignment) return;
    api
      .get("/npd/slt-users")
      .then(({ data }) => setSltOptions(Array.isArray(data) ? data : []))
      .catch(() => setSltOptions([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myPendingAssignment?.user_id, request.id]);

  const toggleSlt = (userId) => {
    const id = String(userId);
    setSelectedSltIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  const decide = async (decision) => {
    setBusy(true);
    setError("");
    try {
      const payload = { decision };
      if (decision === "approved") payload.approver_user_ids = selectedSltIds.map(Number);
      const { data } = await api.post(`/npd/requests/${request.id}/pm-decision`, payload);
      onUpdated(data);
      window.dispatchEvent(new Event("agc-npd-changed"));
      setSelectedSltIds([]);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not record that decision."));
    } finally {
      setBusy(false);
    }
  };

  const statusBadge = {
    approved: (
      <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
        Approved — sent to SLT
      </span>
    ),
    rejected: (
      <span className="rounded-full bg-red-100 px-3 py-1 text-xs font-semibold text-red-800 dark:bg-red-900/40 dark:text-red-300">
        Rejected
      </span>
    ),
    hold: (
      <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
        Hold — Need More Details
      </span>
    ),
    pending_review: (
      <span className="rounded-full bg-blue-100 px-3 py-1 text-xs font-semibold text-blue-800 dark:bg-blue-900/40 dark:text-blue-300">
        Pending Project Manager review
      </span>
    ),
  }[request.pm_review_status] || (
    <span className="rounded-full bg-slate-200 px-3 py-1 text-xs font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
      Not submitted for Project Manager review
    </span>
  );

  return (
    <section className="card p-4 sm:p-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-[#000000] dark:text-white">Project Manager Review</h2>
        {statusBadge}
      </div>

      {error ? (
        <div className="mb-3 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
          {error}
        </div>
      ) : null}

      {pmApprovers.length > 0 ? (
        <ul className="mb-3 space-y-1 text-sm">
          {pmApprovers.map((a) => (
            <li
              key={a.user_id}
              className="flex items-center justify-between rounded border border-slate-200 px-3 py-1.5 dark:border-slate-800"
            >
              <span>
                {a.name} <span className="text-slate-500 dark:text-slate-400">({a.email})</span>
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {a.decided_at ? "Responded" : "Awaiting response"}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {myPendingAssignment ? (
        <div className="mb-3 space-y-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
              SLT approver(s) to send this to once approved
            </label>
            <div className="flex flex-wrap gap-2">
              {sltOptions.map((u) => {
                const checked = selectedSltIds.includes(String(u.user_id));
                return (
                  <label
                    key={u.user_id}
                    className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                      checked
                        ? "border-[#0B3EAF] bg-[#0B3EAF]/10 text-[#0B3EAF] dark:border-[#A7D344] dark:bg-[#A7D344]/10 dark:text-[#A7D344]"
                        : "border-slate-300 text-slate-600 hover:border-slate-400 dark:border-slate-700 dark:text-slate-300"
                    }`}
                  >
                    <input type="checkbox" className="sr-only" checked={checked} disabled={busy} onChange={() => toggleSlt(u.user_id)} />
                    {u.name}
                  </label>
                );
              })}
              {sltOptions.length === 0 ? (
                <p className="text-xs italic text-slate-500 dark:text-slate-400">No one is on the SLT list yet.</p>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || selectedSltIds.length === 0}
              onClick={() => decide("approved")}
              className="btn-success"
              title={selectedSltIds.length === 0 ? "Pick at least one SLT approver first" : undefined}
            >
              Approve &amp; send to SLT
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => decide("hold")}
              className="rounded-full bg-amber-500 px-3.5 py-1.5 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-60"
            >
              Hold — Need More Info
            </button>
            <button type="button" disabled={busy} onClick={() => decide("rejected")} className="btn-danger">
              Reject
            </button>
          </div>
        </div>
      ) : null}

      {request.can_edit !== false ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">
          To {request.pm_review_status ? "resend this for Project Manager review" : "send this for Project Manager review"}, click{" "}
          <button type="button" onClick={onEdit} className="font-semibold text-[#0B3EAF] underline dark:text-[#A7D344]">
            Edit
          </button>{" "}
          above, pick Project Manager(s) at the bottom of the form, and save.
        </p>
      ) : (
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Only a Gate 1 Admin or this request's creator can submit it for Project Manager review.
        </p>
      )}
    </section>
  );
}

// SLT review — reached once a Project Manager approves the request above
// and picks who at SLT it goes to (there's no separate SLT picker on the
// scorecard form itself). This panel just shows where things stand and,
// for whoever it's pending on right now, the Approve/Hold/Reject buttons.
// Any one of the people it was sent to deciding settles it (first response
// wins). Once Approved this just sits as "awaiting Gate 2" until that gate
// is built.
function SltReviewPanel({ request, onUpdated, onEdit }) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const approvers = request.approvers || [];
  const myPendingAssignment = approvers.find((a) => !a.decided_at && Number(a.user_id) === Number(user?.id));

  const decide = async (decision) => {
    setBusy(true);
    setError("");
    try {
      const { data } = await api.post(`/npd/requests/${request.id}/decision`, { decision });
      onUpdated(data);
      window.dispatchEvent(new Event("agc-npd-changed"));
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not record that decision."));
    } finally {
      setBusy(false);
    }
  };

  const statusBadge = {
    approved: (
      <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
        Gate 1 Approved — awaiting Gate 2
      </span>
    ),
    rejected: (
      <span className="rounded-full bg-red-100 px-3 py-1 text-xs font-semibold text-red-800 dark:bg-red-900/40 dark:text-red-300">
        Rejected
      </span>
    ),
    hold: (
      <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
        Hold — Need More Details
      </span>
    ),
    pending_review: (
      <span className="rounded-full bg-blue-100 px-3 py-1 text-xs font-semibold text-blue-800 dark:bg-blue-900/40 dark:text-blue-300">
        Pending SLT review
      </span>
    ),
  }[request.review_status] || (
    <span className="rounded-full bg-slate-200 px-3 py-1 text-xs font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
      Not submitted for SLT review
    </span>
  );

  return (
    <section className="card p-4 sm:p-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-[#000000] dark:text-white">SLT Review</h2>
        {statusBadge}
      </div>

      {error ? (
        <div className="mb-3 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
          {error}
        </div>
      ) : null}

      {approvers.length > 0 ? (
        <ul className="mb-3 space-y-1 text-sm">
          {approvers.map((a) => (
            <li
              key={a.user_id}
              className="flex items-center justify-between rounded border border-slate-200 px-3 py-1.5 dark:border-slate-800"
            >
              <span>
                {a.name} <span className="text-slate-500 dark:text-slate-400">({a.email})</span>
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {a.decided_at ? "Responded" : "Awaiting response"}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {myPendingAssignment ? (
        <div className="mb-3 flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => decide("approved")} className="btn-success">
            Approve
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => decide("hold")}
            className="rounded-full bg-amber-500 px-3.5 py-1.5 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-60"
          >
            Hold — Need More Info
          </button>
          <button type="button" disabled={busy} onClick={() => decide("rejected")} className="btn-danger">
            Reject
          </button>
        </div>
      ) : null}

      {request.pm_review_status && request.pm_review_status !== "approved" ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">
          This request reaches SLT once a Project Manager approves it above and picks who at SLT it goes to.
        </p>
      ) : request.can_edit !== false ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">
          This is reached once a Project Manager approves the request above and picks who at SLT to send it to. If this request has never
          been sent to a Project Manager, click{" "}
          <button type="button" onClick={onEdit} className="font-semibold text-[#0B3EAF] underline dark:text-[#A7D344]">
            Edit
          </button>{" "}
          above, pick Project Manager(s) at the bottom of the form, and save.
        </p>
      ) : (
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Only a Gate 1 Admin or this request's creator can submit it for Project Manager review.
        </p>
      )}
    </section>
  );
}

// Gate 1 launch scorecard — read-only summary, with an Edit button that
// switches the tab to the same form used to create a request.
function ScorecardSummary({ request, onEdit }) {
  const economics = [
    ["Annual Volume (kg)", request.annual_volume_kg],
    ["Annual Revenue ($)", request.annual_revenue],
    ["Annual GP$ ($)", request.annual_gp_dollars],
    ["GP%", request.gp_percent != null ? `${Math.round(request.gp_percent * 1000) / 10}%` : null],
  ];
  const qualitative = [
    ["Strategic Fit", request.strategic_fit_score],
    ["Customer / Market Value", request.customer_market_value_score],
    ["Complexity", request.complexity_score],
    ["Speed to Market", request.speed_to_market_score],
  ];
  const commercial = [
    ["CapEx Required ($)", request.capex_required],
    ["Customer Commitment", request.customer_commitment],
  ];

  return (
    <section className="card p-4 sm:p-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-[#000000] dark:text-white">Gate 1 — Launch Scorecard</h2>
        <div className="flex items-center gap-3">
          {request.weighted_score != null ? (
            <div className="flex items-center gap-2">
              <span className="text-lg font-bold tabular-nums text-slate-900 dark:text-white">{request.weighted_score}</span>
              <span className={`rounded-full px-3 py-1 text-xs font-semibold ${npdPriorityBadgeClass(request.priority_tier)}`}>{request.priority_tier}</span>
            </div>
          ) : (
            <span className="rounded-full bg-slate-200 px-3 py-1 text-xs font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              Not yet scored
            </span>
          )}
          {/* can_edit (2026-11-27): a Gate 1 Admin, or whoever created this
              request — see canEditRequest in npdWorkflow.service.js. Hidden
              rather than disabled so it's not a dead click that just trips
              the server's 403. */}
          {request.can_edit !== false ? (
            <button type="button" onClick={onEdit} className="btn-outline">
              Edit
            </button>
          ) : null}
        </div>
      </div>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        {[...economics, ...qualitative, ...commercial].map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</dt>
            <dd className="text-sm text-slate-800 dark:text-slate-100">{value ?? "—"}</dd>
          </div>
        ))}
      </dl>
      {request.key_strategic_rationale ? (
        <div className="mt-4">
          <dt className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">Key Strategic Rationale</dt>
          <dd className="whitespace-pre-wrap text-sm text-slate-800 dark:text-slate-100">{request.key_strategic_rationale}</dd>
        </div>
      ) : null}
      {request.key_risks_comments ? (
        <div className="mt-4">
          <dt className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">Key Risks / Comments</dt>
          <dd className="whitespace-pre-wrap text-sm text-slate-800 dark:text-slate-100">{request.key_risks_comments}</dd>
        </div>
      ) : null}
    </section>
  );
}

function DocumentsTab({ request, onUpdated }) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  const onFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploading(true);
    setError("");
    try {
      const formData = new FormData();
      formData.append("file", file);
      const uploadData = await postNpdAttachment(formData);
      await api.post(`/npd/requests/${request.id}/attachments`, {
        file_name: uploadData.filename,
        original_name: uploadData.original_name,
        file_url: uploadData.file_url,
        file_type: file.type,
      });
      const { data: refreshed } = await api.get(`/npd/requests/${request.id}`);
      onUpdated(refreshed);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not upload that file."));
    } finally {
      setUploading(false);
    }
  };

  return (
    <section className="card p-4 sm:p-6">
      {error ? (
        <div className="mb-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
          {error}
        </div>
      ) : null}
      <label className="btn-primary mb-4 inline-flex cursor-pointer">
        {uploading ? "Uploading…" : "Upload document"}
        <input type="file" className="hidden" onChange={onFileChange} disabled={uploading} />
      </label>
      {request.attachments.length === 0 ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">No documents uploaded yet.</p>
      ) : (
        <ul className="space-y-2">
          {request.attachments.map((a) => (
            <li key={a.id} className="flex items-center justify-between rounded border border-slate-200 p-3 text-sm dark:border-slate-800">
              <a href={a.file_url} target="_blank" rel="noreferrer" className="font-medium text-[#0B3EAF] hover:underline dark:text-[#A7D344]">
                {a.original_file_name}
              </a>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {a.uploaded_by_name} · {new Date(a.uploaded_at).toLocaleDateString()}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CommentsTab({ request, onUpdated }) {
  const [comment, setComment] = useState("");
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState("");

  const post = async () => {
    if (!comment.trim()) return;
    setPosting(true);
    setError("");
    try {
      await api.post(`/npd/requests/${request.id}/comments`, { comment });
      setComment("");
      const { data } = await api.get(`/npd/requests/${request.id}`);
      onUpdated(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not post that comment."));
    } finally {
      setPosting(false);
    }
  };

  return (
    <section className="card p-4 sm:p-6">
      {error ? (
        <div className="mb-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
          {error}
        </div>
      ) : null}
      <div className="mb-4 flex gap-2">
        <textarea
          className={`${FIELD} flex-1`}
          rows={2}
          placeholder="Add a comment for everyone with access to see…"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
        />
        <button type="button" onClick={post} disabled={posting || !comment.trim()} className="btn-primary">
          Post
        </button>
      </div>
      {request.comments.length === 0 ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">No comments yet.</p>
      ) : (
        <ul className="space-y-3">
          {request.comments.map((c) => (
            <li key={c.id} className="rounded border border-slate-200 p-3 text-sm dark:border-slate-800">
              <div className="mb-1 flex justify-between text-xs text-slate-500 dark:text-slate-400">
                <span className="font-medium text-slate-700 dark:text-slate-200">{c.created_by_name}</span>
                <span>{new Date(c.created_at).toLocaleString()}</span>
              </div>
              <p className="whitespace-pre-wrap text-slate-800 dark:text-slate-100">{c.comment}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ActivityTab({ request }) {
  return (
    <section className="card p-4 sm:p-6">
      <h2 className="mb-3 text-lg font-semibold text-[#000000] dark:text-white">Full audit trail</h2>
      {request.activity.length === 0 ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">No activity yet.</p>
      ) : (
        <ol className="space-y-2 border-l border-slate-200 pl-4 dark:border-slate-800">
          {request.activity.map((a) => (
            <li key={a.id} className="relative">
              <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-[#0B3EAF] dark:bg-[#A7D344]" />
              <p className="text-sm text-slate-800 dark:text-slate-100">{a.description}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {a.user_name || "System"} · {new Date(a.created_at).toLocaleString()}
              </p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
