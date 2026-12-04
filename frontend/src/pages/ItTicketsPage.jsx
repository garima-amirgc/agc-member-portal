import { useCallback, useEffect, useRef, useState } from "react";
import api, { postItTicketAttachment } from "../services/api";
import { useAuth } from "../context/AuthContext";
import { PAGE_SHELL } from "../constants/pageLayout";
import { userHasDepartment } from "../utils/userDepts";
import { isAdministrator, hasAdminGrant } from "../utils/adminAccess";
import { ADMIN_GRANT_KEYS } from "../constants/adminGrants";
import { friendlyErrorMessage } from "../services/friendlyError";
import ItTicketsMonitorTable from "../components/ItTicketsMonitorTable";
import TicketEditModal from "../components/TicketEditModal";
import { ticketRequesterPhotoUrl } from "../utils/ticketUserAvatar";
import {
  FORM_LABEL,
  TICKET_PRIORITY_OPTIONS,
  issueTypeBadgeClass,
  priorityBadgeClass,
  priorityBadgeLabel,
} from "../utils/itTicketStyles";
import {
  TICKET_ISSUE_TYPES,
  buildTicketPayload,
  issueTypeLabelFromTitle,
  parseTicketAttachmentsRaw,
} from "../utils/ticketForm";

const STATUS_OPTIONS = [
  { value: "open", label: "Open" },
  { value: "in_progress", label: "In progress" },
  { value: "closed", label: "Completed" },
];

function statusBadgeLabel(status) {
  if (status === "closed") return "Completed";
  if (status === "in_progress") return "In progress";
  return "Open";
}

const ISSUE_TYPES = TICKET_ISSUE_TYPES;

function formatSubmittedAt(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return "—";
  }
}

function initialsFromName(name) {
  const source = String(name || "").trim();
  if (!source) return "U";
  const parts = source.split(/\s+/).filter(Boolean);
  const a = parts[0]?.[0] || "";
  const b = parts.length > 1 ? parts[parts.length - 1]?.[0] || "" : "";
  return String(a + b).toUpperCase() || "U";
}

const issueTypeFromTitle = issueTypeLabelFromTitle;

const MAX_TICKET_ATTACHMENTS = 5;
const TICKET_ACCEPT =
  ".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.jpg,.jpeg,.png,.gif,.webp";

// Same clean "Add calendar event"-style modal look the SLT boards use
// (see CalendarEventFormModal / DecisionFormModal in SltTrackerV2.jsx and
// SltDecisionBoard.jsx) — a plain white card, label-above-field grid,
// instead of the form's old always-expanded, heavily color-branded section.
const MODAL_FIELD =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 shadow-sm focus:border-[#0B3EAF] focus:outline-none focus:ring-1 focus:ring-[#0B3EAF] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100";
const MODAL_LABEL = "mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400";

function parseTicketAttachments(ticket) {
  return parseTicketAttachmentsRaw(ticket?.attachments);
}

export default function ItTicketsPage() {
  const { user } = useAuth();
  const isIT = userHasDepartment(user, "IT");
  const isAdmin = isAdministrator(user);
  const hasTicketVisibility = hasAdminGrant(user, ADMIN_GRANT_KEYS.IT_TICKETS);
  const canSeeAll = isAdmin || hasTicketVisibility || isIT;

  const [tickets, setTickets] = useState([]);
  const [assignees, setAssignees] = useState([]);
  const [allUsers, setAllUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [issueType, setIssueType] = useState("hardware");
  const [priority, setPriority] = useState("medium");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [otherIssue, setOtherIssue] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [behalfOfUserId, setBehalfOfUserId] = useState("");
  const [error, setError] = useState("");
  const [submittedTicketId, setSubmittedTicketId] = useState(null);
  const [submissionModalTicket, setSubmissionModalTicket] = useState(null);
  const [resolvedModalTicket, setResolvedModalTicket] = useState(null);
  const prevStatusByIdRef = useRef(new Map());
  const [attachments, setAttachments] = useState([]);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [editingTicket, setEditingTicket] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  // "Raise a ticket" used to be a permanently-expanded section under the
  // table — now it's the same form, unchanged, just shown in a modal behind
  // the board's "+ Raise a Ticket" button (passed to ItTicketsMonitorTable
  // as onRaiseTicket below), matching how the SLT boards gate their "+ Add
  // X" forms behind a button instead of always showing them.
  const [showRaiseForm, setShowRaiseForm] = useState(false);

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const r = await api.get("/tickets");
      setTickets(Array.isArray(r.data) ? r.data : []);
    } catch {
      setTickets([]);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onRefresh = () => {
      void load({ silent: true });
    };
    window.addEventListener("agc-it-tickets-changed", onRefresh);
    return () => window.removeEventListener("agc-it-tickets-changed", onRefresh);
  }, [load]);

  useEffect(() => {
    const intervalMs = canSeeAll ? 60000 : 30000;
    const tick = () => {
      if (document.hidden) return;
      void load({ silent: true });
    };
    const id = window.setInterval(tick, intervalMs);
    return () => window.clearInterval(id);
  }, [load, isIT, isAdmin]);

  useEffect(() => {
    api
      .get("/tickets/it-assignees")
      .then((r) => setAssignees(Array.isArray(r.data) ? r.data : []))
      .catch(() => setAssignees([]));
  }, []);

  useEffect(() => {
    if (!canSeeAll) return;
    api
      .get("/tickets/requester-users")
      .then((r) => setAllUsers(Array.isArray(r.data) ? r.data : []))
      .catch(() => setAllUsers([]));
  }, [canSeeAll]);

  const onSubmit = async (e) => {
    e.preventDefault();
    setError("");

    if (!assigneeId) {
      setError("Please select an IT staff member.");
      return;
    }

    const built = buildTicketPayload({
      issueType,
      title,
      description,
      otherIssue,
      priority,
      assigneeId,
      attachments,
    });
    if (built.error) {
      setError(built.error);
      return;
    }

    setSubmitting(true);
    setSubmittedTicketId(null);
    try {
      const payload = { ...built.payload };
      if (behalfOfUserId) payload.behalf_of_user_id = Number(behalfOfUserId);
      const res = await api.post("/tickets", payload);
      const newTicket = res.data;
      const newId = newTicket?.id;
      if (newId != null) setSubmittedTicketId(Number(newId));
      if (newTicket) setSubmissionModalTicket(newTicket);
      setTitle("");
      setDescription("");
      setOtherIssue("");
      setAssigneeId("");
      setBehalfOfUserId("");
      setIssueType("hardware");
      setPriority("medium");
      setAttachments([]);
      window.dispatchEvent(new Event("agc-it-tickets-changed"));
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not submit ticket."));
    } finally {
      setSubmitting(false);
    }
  };

  const onAttachmentFiles = async (fileList) => {
    const files = fileList ? Array.from(fileList) : [];
    if (files.length === 0) return;
    setUploadError("");
    const room = MAX_TICKET_ATTACHMENTS - attachments.length;
    if (room <= 0) {
      setUploadError(`You can attach up to ${MAX_TICKET_ATTACHMENTS} files.`);
      return;
    }
    const toUpload = files.slice(0, room);
    setUploadBusy(true);
    try {
      const next = [...attachments];
      for (const file of toUpload) {
        const fd = new FormData();
        fd.append("file", file);
        const data = await postItTicketAttachment(fd);
        const url = data?.file_url;
        if (!url) throw new Error("Upload did not return a file URL.");
        const name = String(data?.original_name || file.name || "attachment").slice(0, 200);
        next.push({ url, name });
      }
      setAttachments(next);
    } catch (err) {
      setUploadError(friendlyErrorMessage(err, "Upload failed."));
    } finally {
      setUploadBusy(false);
    }
  };

  const removeAttachment = (index) => {
    setAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  useEffect(() => {
    const prev = prevStatusByIdRef.current;
    let newlyResolved = null;
    for (const t of tickets) {
      const old = prev.get(t.id);
      if (old && old !== "closed" && t.status === "closed") {
        newlyResolved = t;
        break;
      }
    }

    const next = new Map();
    for (const t of tickets) next.set(t.id, t.status);
    prevStatusByIdRef.current = next;

    if (newlyResolved && !resolvedModalTicket) {
      setResolvedModalTicket(newlyResolved);
    }
  }, [tickets, resolvedModalTicket]);

  const submissionPhoto = submissionModalTicket
    ? ticketRequesterPhotoUrl(submissionModalTicket, user)
    : "";

  const setStatus = async (id, status) => {
    const previous = tickets;
    setTickets((prev) => prev.map((t) => (t.id === id ? { ...t, status } : t)));
    try {
      const res = await api.patch(`/tickets/${id}`, { status });
      setTickets((prev) => prev.map((t) => (t.id === id ? res.data : t)));
      window.dispatchEvent(new Event("agc-it-tickets-changed"));
    } catch (err) {
      setTickets(previous);
      window.alert(err.response?.data?.message || err.message || "Update failed");
    }
  };

  const deleteTicket = async (id) => {
    const ticket = tickets.find((t) => t.id === id);
    const label = ticket?.title ? `"${ticket.title}"` : `ticket #${id}`;
    if (!window.confirm(`Delete ${label}? This cannot be undone.`)) return;

    const previous = tickets;
    setDeletingId(id);
    setTickets((prev) => prev.filter((t) => t.id !== id));
    try {
      await api.delete(`/tickets/${id}`);
      window.dispatchEvent(new Event("agc-it-tickets-changed"));
    } catch (err) {
      setTickets(previous);
      window.alert(friendlyErrorMessage(err, "Could not delete ticket."));
    } finally {
      setDeletingId(null);
    }
  };

  const saveEditedTicket = (updated) => {
    if (!updated?.id) return;
    setTickets((prev) => prev.map((t) => (t.id === updated.id ? { ...t, ...updated } : t)));
    window.dispatchEvent(new Event("agc-it-tickets-changed"));
  };

  return (
    <main className={PAGE_SHELL}>
      <ItTicketsMonitorTable
        tickets={tickets}
        loading={loading}
        isIT={canSeeAll}
        isAdmin={isAdmin}
        onStatusChange={setStatus}
        onDelete={deleteTicket}
        onEdit={setEditingTicket}
        deletingId={deletingId}
        currentUser={user}
        onRaiseTicket={() => setShowRaiseForm(true)}
      />

      <TicketEditModal
        ticket={editingTicket}
        assignees={assignees}
        allUsers={allUsers}
        canEditRequesterFields={isIT || isAdmin}
        onClose={() => setEditingTicket(null)}
        onSaved={saveEditedTicket}
      />

      {showRaiseForm ? (
        <div
          className="fixed inset-0 z-[55] flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="raise-ticket-title"
          onClick={() => setShowRaiseForm(false)}
        >
          <div
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg bg-white p-5 shadow-xl dark:bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 id="raise-ticket-title" className="text-base font-semibold text-slate-900 dark:text-white">
                Raise a ticket
              </h3>
              <button
                type="button"
                onClick={() => setShowRaiseForm(false)}
                className="rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
              >
                ✕
              </button>
            </div>

            <form onSubmit={onSubmit}>
              {error ? (
                <div className="mb-3 rounded border border-red-200 bg-red-50 p-2.5 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
                  {error}
                </div>
              ) : null}
              {submittedTicketId ? (
                <div className="mb-3 rounded border border-emerald-200 bg-emerald-50 p-2.5 text-sm font-medium text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200">
                  Ticket #{submittedTicketId} was submitted successfully.
                </div>
              ) : null}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className={MODAL_LABEL}>Issue type *</label>
                  <select className={MODAL_FIELD} value={issueType} onChange={(e) => setIssueType(e.target.value)}>
                    {ISSUE_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className={MODAL_LABEL} htmlFor="ticket-priority">
                    Priority
                  </label>
                  <select
                    id="ticket-priority"
                    className={MODAL_FIELD}
                    value={priority}
                    onChange={(e) => setPriority(e.target.value)}
                  >
                    {TICKET_PRIORITY_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>

                {issueType === "other" ? (
                  <div className="sm:col-span-2">
                    <label className={MODAL_LABEL}>Describe your issue *</label>
                    <textarea
                      rows={4}
                      className={MODAL_FIELD}
                      value={otherIssue}
                      onChange={(e) => setOtherIssue(e.target.value)}
                      placeholder="Type what you need help with…"
                      required
                    />
                  </div>
                ) : (
                  <div>
                    <label className={MODAL_LABEL}>Title *</label>
                    <input
                      className={MODAL_FIELD}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="e.g. VPN disconnects from home office"
                      maxLength={200}
                    />
                  </div>
                )}

                <div>
                  <label className={MODAL_LABEL}>Assign to (IT) *</label>
                  <select
                    className={MODAL_FIELD}
                    value={assigneeId}
                    onChange={(e) => setAssigneeId(e.target.value)}
                    required
                    disabled={assignees.length === 0}
                  >
                    <option value="">{assignees.length === 0 ? "No IT staff available" : "Select IT staff…"}</option>
                    {assignees.map((a) => (
                      <option key={a.id} value={String(a.id)}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                  {assignees.length === 0 ? (
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      No users with IT in their departments yet.
                    </p>
                  ) : null}
                </div>

                {issueType !== "other" ? (
                  <div className="sm:col-span-2">
                    <label className={MODAL_LABEL}>Details (optional)</label>
                    <textarea
                      rows={3}
                      className={MODAL_FIELD}
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Steps to reproduce, error messages, device name…"
                    />
                  </div>
                ) : null}

                {canSeeAll && allUsers.length > 0 ? (
                  <div className="sm:col-span-2">
                    <label className={MODAL_LABEL}>
                      Submit on behalf of <span className="font-normal text-slate-400">(optional — IT staff only)</span>
                    </label>
                    <select className={MODAL_FIELD} value={behalfOfUserId} onChange={(e) => setBehalfOfUserId(e.target.value)}>
                      <option value="">Submit as myself</option>
                      {allUsers.map((u) => (
                        <option key={u.id} value={String(u.id)}>
                          {u.name}{u.email ? ` (${u.email})` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
              </div>

              <div className="mt-4 rounded-md border border-dashed border-slate-300 bg-slate-50 p-3.5 dark:border-slate-700 dark:bg-slate-900/40">
                <label className={MODAL_LABEL}>Attachments (optional)</label>
                {uploadError ? <p className="mb-2 text-sm text-red-700 dark:text-red-300">{uploadError}</p> : null}
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center justify-center rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
                    <input
                      type="file"
                      className="sr-only"
                      accept={TICKET_ACCEPT}
                      multiple
                      disabled={uploadBusy || attachments.length >= MAX_TICKET_ATTACHMENTS}
                      onChange={(e) => {
                        void onAttachmentFiles(e.target.files);
                        e.target.value = "";
                      }}
                    />
                    {uploadBusy ? "Uploading…" : "Choose files"}
                  </label>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {attachments.length}/{MAX_TICKET_ATTACHMENTS} attached
                  </span>
                </div>
                {attachments.length > 0 ? (
                  <ul className="mt-2 space-y-1.5 text-sm">
                    {attachments.map((a, idx) => (
                      <li
                        key={`${a.url}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-900"
                      >
                        <span className="min-w-0 truncate font-medium text-slate-700 dark:text-slate-200" title={a.name}>
                          {a.name}
                        </span>
                        <button
                          type="button"
                          className="shrink-0 text-xs font-semibold text-red-600 underline dark:text-red-400"
                          onClick={() => removeAttachment(idx)}
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 dark:border-white/10">
                <p className="text-xs text-slate-500 dark:text-slate-400">IT will be notified by email when configured.</p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowRaiseForm(false)}
                    disabled={submitting}
                    className="inline-flex items-center gap-1 rounded-full border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || assignees.length === 0}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#0B3EAF] px-4 py-1.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#0a3399] disabled:opacity-50"
                  >
                    {submitting ? "Submitting…" : "Submit ticket"}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      ) : null}

        {submissionModalTicket ? (
          <div
            className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/50 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="it-ticket-submitted-title"
            onClick={() => {
              setSubmissionModalTicket(null);
              setSubmittedTicketId(null);
            }}
          >
            <div
              className="w-full max-w-3xl overflow-hidden rounded-2xl border-2 border-[rgba(11,62,175,0.15)] bg-white shadow-2xl dark:border-[rgba(167,211,68,0.2)] dark:bg-[#101010]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex flex-wrap items-start justify-between gap-4 bg-gradient-to-r from-[#0B3EAF] to-[#1a5fd4] px-6 py-5 sm:px-7">
                <div className="flex items-center gap-4">
                  <div className="h-14 w-14 overflow-hidden rounded-full bg-white p-[3px] shadow-md ring-2 ring-[#A7D344]">
                    {submissionPhoto ? (
                      <img
                        src={submissionPhoto}
                        alt={submissionModalTicket.user_name || "User avatar"}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center rounded-full bg-[rgba(11,62,175,0.1)] text-sm font-bold text-[#0B3EAF]">
                        {initialsFromName(submissionModalTicket.user_name)}
                      </div>
                    )}
                  </div>
                  <div>
                    <h2
                      id="it-ticket-submitted-title"
                      className="text-lg font-bold text-white"
                    >
                      Ticket #{submissionModalTicket.id} submitted
                    </h2>
                    <p className="mt-1 text-sm text-white/85">
                      Requester: {submissionModalTicket.user_name || "—"}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  className="shrink-0 rounded-full border-2 border-white/40 bg-white/15 px-4 py-2 text-sm font-bold text-white transition hover:bg-white/25"
                  onClick={() => {
                    setSubmissionModalTicket(null);
                    setSubmittedTicketId(null);
                  }}
                >
                  Close
                </button>
              </div>

              <div className="space-y-5 p-6 sm:p-7">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={[
                      "rounded-full px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide",
                      submissionModalTicket.status === "open"
                        ? "bg-[rgba(167,211,68,0.35)] text-[#1a3d00] ring-1 ring-[#A7D344]/50 dark:text-[#A7D344]"
                        : submissionModalTicket.status === "in_progress"
                          ? "bg-amber-100 text-amber-950 ring-1 ring-amber-200"
                          : "bg-emerald-100 text-emerald-900 ring-1 ring-emerald-200",
                    ].join(" ")}
                  >
                    {statusBadgeLabel(submissionModalTicket.status)}
                  </span>

                  {issueTypeFromTitle(submissionModalTicket.title) ? (
                    <span
                      className={`rounded-full px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide ${issueTypeBadgeClass(issueTypeFromTitle(submissionModalTicket.title))}`}
                    >
                      {issueTypeFromTitle(submissionModalTicket.title)}
                    </span>
                  ) : null}

                  <span
                    className={`rounded-full px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide ${priorityBadgeClass(submissionModalTicket.priority)}`}
                  >
                    {priorityBadgeLabel(submissionModalTicket.priority)}
                  </span>
                </div>

                <div className="space-y-4">
                  <div className="rounded-xl bg-slate-50 px-4 py-3 dark:bg-white/5">
                    <div className={FORM_LABEL}>Title</div>
                    <div className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-slate-800 dark:text-slate-200">
                      {submissionModalTicket.title}
                    </div>
                  </div>

                  {submissionModalTicket.description ? (
                    <div className="rounded-xl bg-slate-50 px-4 py-3 dark:bg-white/5">
                      <div className={FORM_LABEL}>Description</div>
                      <div className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-slate-800 dark:text-slate-200">
                        {submissionModalTicket.description}
                      </div>
                    </div>
                  ) : null}

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-xl border-2 border-[rgba(11,62,175,0.12)] px-4 py-3 dark:border-white/10">
                      <div className={FORM_LABEL}>Submitted</div>
                      <div className="mt-1 text-sm font-medium text-slate-800 dark:text-slate-200">
                        {formatSubmittedAt(submissionModalTicket.created_at)}
                      </div>
                    </div>
                    <div className="rounded-xl border-2 border-[rgba(167,211,68,0.35)] px-4 py-3 dark:border-[#A7D344]/30">
                      <div className={FORM_LABEL}>Assigned to</div>
                      <div className="mt-1 text-sm font-medium text-slate-800 dark:text-slate-200">
                        {submissionModalTicket.assignee_name?.trim()
                          ? submissionModalTicket.assignee_name
                          : "Unassigned"}
                      </div>
                    </div>
                  </div>

                  {parseTicketAttachments(submissionModalTicket).length > 0 ? (
                    <div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white">Attachments</div>
                      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700 dark:text-slate-200">
                        {parseTicketAttachments(submissionModalTicket).map((a, i) => (
                          <li key={`${submissionModalTicket.id}-att-${i}`}>
                            <a
                              href={a.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-medium text-[#0B3EAF] underline underline-offset-2"
                            >
                              {a.name || `File ${i + 1}`}
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {resolvedModalTicket ? (
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/50 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="it-ticket-resolved-title"
            onClick={() => setResolvedModalTicket(null)}
          >
            <div
              className="w-full max-w-xl overflow-hidden rounded-2xl border-2 border-emerald-300 bg-white shadow-2xl dark:border-emerald-800 dark:bg-[#101010]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="bg-gradient-to-r from-emerald-500 to-emerald-600 px-6 py-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2
                      id="it-ticket-resolved-title"
                      className="text-lg font-bold text-white"
                    >
                      Ticket #{resolvedModalTicket.id} completed
                    </h2>
                    <p className="mt-1 text-sm text-emerald-50">
                      Confirmation sent to your email (if configured).
                    </p>
                  </div>
                  <button
                    type="button"
                    className="shrink-0 rounded-full border-2 border-white/40 bg-white/15 px-4 py-2 text-sm font-bold text-white hover:bg-white/25"
                    onClick={() => setResolvedModalTicket(null)}
                  >
                    Close
                  </button>
                </div>
              </div>
              <div className="space-y-3 p-6">
                <div className="text-base font-bold text-slate-900 dark:text-white">{resolvedModalTicket.title}</div>
                {resolvedModalTicket.description ? (
                  <div className="rounded-xl bg-emerald-50/80 px-4 py-3 whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:bg-emerald-950/30 dark:text-slate-200">
                    {resolvedModalTicket.description}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
    </main>
  );
}
