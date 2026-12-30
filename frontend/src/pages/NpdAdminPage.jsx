import { useEffect, useState } from "react";
import PageHeader from "../components/PageHeader";
import { PAGE_SHELL } from "../constants/pageLayout";
import api from "../services/api";
import { friendlyErrorMessage } from "../services/friendlyError";

const FIELD = "rounded border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900";

export default function NpdAdminPage() {
  const [users, setUsers] = useState([]);
  const [accessUsers, setAccessUsers] = useState([]);
  const [deleteAccessUsers, setDeleteAccessUsers] = useState([]);
  const [sltUsers, setSltUsers] = useState([]);
  const [pmUsers, setPmUsers] = useState([]);
  const [gate1Admins, setGate1Admins] = useState([]);
  const [gate2Admins, setGate2Admins] = useState([]);
  const [costApprovers, setCostApprovers] = useState([]);
  const [execViewers, setExecViewers] = useState([]);
  const [addExecViewerId, setAddExecViewerId] = useState("");
  const [addCostApproverId, setAddCostApproverId] = useState("");
  const [gate3Admins, setGate3Admins] = useState([]);
  const [taskLibrary, setTaskLibrary] = useState([]);
  const [ownerOptions, setOwnerOptions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [addAccessUserId, setAddAccessUserId] = useState("");
  const [addDeleteUserId, setAddDeleteUserId] = useState("");
  const [addSltUserId, setAddSltUserId] = useState("");
  const [addPmUserId, setAddPmUserId] = useState("");
  const [addGate1AdminId, setAddGate1AdminId] = useState("");
  const [addGate2AdminId, setAddGate2AdminId] = useState("");
  const [addGate3AdminId, setAddGate3AdminId] = useState("");

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const [usersRes, accessRes, deleteAccessRes, sltRes, pmRes, gate1AdminsRes, gate2AdminsRes, gate3AdminsRes, taskLibraryRes, ownerOptionsRes] = await Promise.all([
        api.get("/npd/admin/assignable-users"),
        api.get("/npd/admin/access-users"),
        api.get("/npd/admin/delete-access-users"),
        api.get("/npd/admin/slt-users"),
        api.get("/npd/admin/pm-users"),
        api.get("/npd/admin/gate1-admins"),
        api.get("/npd/admin/gate2-admins"),
        api.get("/npd/admin/gate3-admins"),
        api.get("/npd/gate3/task-library"),
        api.get("/npd/gate2/owner-options"),
      ]);
      setUsers(Array.isArray(usersRes.data) ? usersRes.data : []);
      setAccessUsers(Array.isArray(accessRes.data) ? accessRes.data : []);
      setDeleteAccessUsers(Array.isArray(deleteAccessRes.data) ? deleteAccessRes.data : []);
      setSltUsers(Array.isArray(sltRes.data) ? sltRes.data : []);
      setPmUsers(Array.isArray(pmRes.data) ? pmRes.data : []);
      setGate1Admins(Array.isArray(gate1AdminsRes.data) ? gate1AdminsRes.data : []);
      setGate2Admins(Array.isArray(gate2AdminsRes.data) ? gate2AdminsRes.data : []);
      setGate3Admins(Array.isArray(gate3AdminsRes.data) ? gate3AdminsRes.data : []);
      setTaskLibrary(Array.isArray(taskLibraryRes.data) ? taskLibraryRes.data : []);
      setOwnerOptions(Array.isArray(ownerOptionsRes.data) ? ownerOptionsRes.data : []);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not load NPD administration data."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  // Cost analysis approvers (2026-12-30) — loaded on their own so a failure
  // here never blocks the rest of the admin page.
  useEffect(() => {
    api
      .get("/npd/admin/gate2-cost-approvers")
      .then(({ data }) => setCostApprovers(Array.isArray(data) ? data : []))
      .catch(() => setCostApprovers([]));
  }, []);

  // Executive Dashboard extra viewers (2026-12-30).
  useEffect(() => {
    api
      .get("/npd/admin/exec-dashboard-users")
      .then(({ data }) => setExecViewers(Array.isArray(data) ? data : []))
      .catch(() => setExecViewers([]));
  }, []);

  const addExecViewer = async () => {
    if (!addExecViewerId) return;
    setError("");
    try {
      const { data } = await api.post("/npd/admin/exec-dashboard-users", { user_id: Number(addExecViewerId) });
      setExecViewers(data);
      setAddExecViewerId("");
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not add that viewer."));
    }
  };

  const removeExecViewer = async (userId) => {
    setError("");
    try {
      const { data } = await api.delete(`/npd/admin/exec-dashboard-users/${userId}`);
      setExecViewers(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not remove that viewer."));
    }
  };

  const addCostApprover = async () => {
    if (!addCostApproverId) return;
    setError("");
    try {
      const { data } = await api.post("/npd/admin/gate2-cost-approvers", { user_id: Number(addCostApproverId) });
      setCostApprovers(data);
      setAddCostApproverId("");
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not add that cost analysis approver."));
    }
  };

  const removeCostApprover = async (userId) => {
    setError("");
    try {
      const { data } = await api.delete(`/npd/admin/gate2-cost-approvers/${userId}`);
      setCostApprovers(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not remove that cost analysis approver."));
    }
  };

  const grantAccess = async () => {
    if (!addAccessUserId) return;
    setError("");
    try {
      const { data } = await api.post("/npd/admin/access-users", { user_id: Number(addAccessUserId) });
      setAccessUsers(data);
      setAddAccessUserId("");
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not grant access."));
    }
  };

  const revokeAccess = async (userId) => {
    setError("");
    try {
      const { data } = await api.delete(`/npd/admin/access-users/${userId}`);
      setAccessUsers(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not revoke access."));
    }
  };

  const grantDeleteAccess = async () => {
    if (!addDeleteUserId) return;
    setError("");
    try {
      const { data } = await api.post("/npd/admin/delete-access-users", { user_id: Number(addDeleteUserId) });
      setDeleteAccessUsers(data);
      setAddDeleteUserId("");
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not grant delete access."));
    }
  };

  const revokeDeleteAccess = async (userId) => {
    setError("");
    try {
      const { data } = await api.delete(`/npd/admin/delete-access-users/${userId}`);
      setDeleteAccessUsers(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not revoke delete access."));
    }
  };

  const addSltMember = async () => {
    if (!addSltUserId) return;
    setError("");
    try {
      const { data } = await api.post("/npd/admin/slt-users", { user_id: Number(addSltUserId) });
      setSltUsers(data);
      setAddSltUserId("");
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not add SLT member."));
    }
  };

  const removeSltMember = async (userId) => {
    setError("");
    try {
      const { data } = await api.delete(`/npd/admin/slt-users/${userId}`);
      setSltUsers(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not remove SLT member."));
    }
  };

  const addPmMember = async () => {
    if (!addPmUserId) return;
    setError("");
    try {
      const { data } = await api.post("/npd/admin/pm-users", { user_id: Number(addPmUserId) });
      setPmUsers(data);
      setAddPmUserId("");
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not add Project Manager."));
    }
  };

  const removePmMember = async (userId) => {
    setError("");
    try {
      const { data } = await api.delete(`/npd/admin/pm-users/${userId}`);
      setPmUsers(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not remove Project Manager."));
    }
  };

  // Per-gate Admins (2026-11-27) — one roster each for Gate 1/2/3. Full
  // module admins always count as an admin on every gate too; these lists
  // are for extending that same edit/manage authority to specific people per
  // gate, without making them a full NPD module admin.
  const addGate1Admin = async () => {
    if (!addGate1AdminId) return;
    setError("");
    try {
      const { data } = await api.post("/npd/admin/gate1-admins", { user_id: Number(addGate1AdminId) });
      setGate1Admins(data);
      setAddGate1AdminId("");
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not add that Gate 1 Admin."));
    }
  };

  const removeGate1Admin = async (userId) => {
    setError("");
    try {
      const { data } = await api.delete(`/npd/admin/gate1-admins/${userId}`);
      setGate1Admins(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not remove that Gate 1 Admin."));
    }
  };

  const addGate2Admin = async () => {
    if (!addGate2AdminId) return;
    setError("");
    try {
      const { data } = await api.post("/npd/admin/gate2-admins", { user_id: Number(addGate2AdminId) });
      setGate2Admins(data);
      setAddGate2AdminId("");
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not add that Gate 2 Admin."));
    }
  };

  const removeGate2Admin = async (userId) => {
    setError("");
    try {
      const { data } = await api.delete(`/npd/admin/gate2-admins/${userId}`);
      setGate2Admins(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not remove that Gate 2 Admin."));
    }
  };

  const addGate3Admin = async () => {
    if (!addGate3AdminId) return;
    setError("");
    try {
      const { data } = await api.post("/npd/admin/gate3-admins", { user_id: Number(addGate3AdminId) });
      setGate3Admins(data);
      setAddGate3AdminId("");
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not add that Gate 3 Admin."));
    }
  };

  const removeGate3Admin = async (userId) => {
    setError("");
    try {
      const { data } = await api.delete(`/npd/admin/gate3-admins/${userId}`);
      setGate3Admins(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not remove that Gate 3 Admin."));
    }
  };

  const [newLibraryItem, setNewLibraryItem] = useState({ department: "", task_name: "", default_duration_days: "", default_predecessor_step: "", notes: "" });
  const [addingLibraryItem, setAddingLibraryItem] = useState(false);
  const [libraryEdits, setLibraryEdits] = useState({});
  const libraryEditValue = (item, field) =>
    libraryEdits[item.id] && Object.prototype.hasOwnProperty.call(libraryEdits[item.id], field) ? libraryEdits[item.id][field] : item[field] ?? "";
  const setLibraryEdit = (id, field, value) => setLibraryEdits((prev) => ({ ...prev, [id]: { ...prev[id], [field]: value } }));

  const addLibraryItem = async () => {
    if (!newLibraryItem.department.trim() || !newLibraryItem.task_name.trim()) return;
    setAddingLibraryItem(true);
    setError("");
    try {
      const { data } = await api.post("/npd/admin/gate3/task-library", {
        department: newLibraryItem.department.trim(),
        task_name: newLibraryItem.task_name.trim(),
        default_duration_days: newLibraryItem.default_duration_days === "" ? null : Number(newLibraryItem.default_duration_days),
        default_predecessor_step: newLibraryItem.default_predecessor_step === "" ? null : Number(newLibraryItem.default_predecessor_step),
        notes: newLibraryItem.notes.trim() || null,
      });
      setTaskLibrary(data);
      setNewLibraryItem({ department: "", task_name: "", default_duration_days: "", default_predecessor_step: "", notes: "" });
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not add that task library item."));
    } finally {
      setAddingLibraryItem(false);
    }
  };

  const saveLibraryItem = async (id, body) => {
    setError("");
    try {
      const { data } = await api.put(`/npd/admin/gate3/task-library/${id}`, body);
      setTaskLibrary(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not save that task library item."));
    }
  };

  const deleteLibraryItem = async (item) => {
    if (!window.confirm(`Remove "${item.task_name}" (step ${item.step_number}) from the Task Library? This won't affect any launch plan it's already been added to.`)) return;
    setError("");
    try {
      const { data } = await api.delete(`/npd/admin/gate3/task-library/${item.id}`);
      setTaskLibrary(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not remove that task library item."));
    }
  };

  // Gate 2 Owner options (2026-11-27) — admin-curated suggestions for the
  // Owner field's autocomplete. Purely a suggestion source: owner_name stays
  // free text everywhere, so this list never needs to "know about" any task.
  const [newOwnerName, setNewOwnerName] = useState("");
  const [addingOwner, setAddingOwner] = useState(false);
  const [ownerEdits, setOwnerEdits] = useState({});
  const ownerEditValue = (item) => (Object.prototype.hasOwnProperty.call(ownerEdits, item.id) ? ownerEdits[item.id] : item.name ?? "");
  const setOwnerEdit = (id, value) => setOwnerEdits((prev) => ({ ...prev, [id]: value }));

  const addOwnerOption = async () => {
    if (!newOwnerName.trim()) return;
    setAddingOwner(true);
    setError("");
    try {
      const { data } = await api.post("/npd/admin/gate2/owner-options", { name: newOwnerName.trim() });
      setOwnerOptions(data);
      setNewOwnerName("");
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not add that owner."));
    } finally {
      setAddingOwner(false);
    }
  };

  const saveOwnerOption = async (id, name) => {
    if (!name.trim()) return;
    setError("");
    try {
      const { data } = await api.put(`/npd/admin/gate2/owner-options/${id}`, { name: name.trim() });
      setOwnerOptions(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not save that owner."));
    }
  };

  const deleteOwnerOption = async (item) => {
    if (!window.confirm(`Remove "${item.name}" from the Gate 2 Owner list? This won't change any task that already has this name as its Owner.`)) return;
    setError("");
    try {
      const { data } = await api.delete(`/npd/admin/gate2/owner-options/${item.id}`);
      setOwnerOptions(data);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not remove that owner."));
    }
  };

  return (
    <div className={PAGE_SHELL}>
      <PageHeader
        title="New Product Development — Administration"
        subtitle="Control who can access this module, who can delete requests, and who can be sent requests for Project Manager and SLT review."
      />

      {error ? (
        <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
          {error}
        </div>
      ) : null}

      {loading ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p>
      ) : (
        <>
          <section className="card p-4 sm:p-6">
            <h2 className="mb-1 text-lg font-semibold text-[#000000] dark:text-white">Who can access New Product Development</h2>
            <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
              Full admins always have access. Anyone else needs to be listed here to open this module.
            </p>
            <div className="mb-3 flex flex-wrap gap-2">
              <select className={FIELD} value={addAccessUserId} onChange={(e) => setAddAccessUserId(e.target.value)}>
                <option value="">Select a user to grant access…</option>
                {users
                  .filter((u) => !accessUsers.some((a) => a.user_id === u.id))
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </option>
                  ))}
              </select>
              <button
                type="button"
                onClick={grantAccess}
                disabled={!addAccessUserId}
                className="rounded bg-[#0B3EAF] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                Grant access
              </button>
            </div>
            {accessUsers.length === 0 ? (
              <p className="text-sm italic text-slate-500 dark:text-slate-400">
                No one has been explicitly granted access yet — only full administrators can open this module.
              </p>
            ) : (
              <ul className="space-y-1">
                {accessUsers.map((u) => (
                  <li key={u.user_id} className="flex items-center justify-between rounded border border-slate-200 px-3 py-2 text-sm dark:border-slate-800">
                    <span>
                      {u.name} <span className="text-slate-500 dark:text-slate-400">({u.email})</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => revokeAccess(u.user_id)}
                      className="rounded border border-red-300 px-2 py-1 text-xs font-semibold text-red-700 dark:border-red-900/60 dark:text-red-300"
                    >
                      Revoke
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card p-4 sm:p-6">
            <h2 className="mb-1 text-lg font-semibold text-[#000000] dark:text-white">Who can delete requests</h2>
            <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
              Admins and anyone listed below can delete requests. No one else can.
            </p>
            <div className="mb-3 flex flex-wrap gap-2">
              <select className={FIELD} value={addDeleteUserId} onChange={(e) => setAddDeleteUserId(e.target.value)}>
                <option value="">Select a user to grant delete access…</option>
                {users
                  .filter((u) => !deleteAccessUsers.some((d) => d.user_id === u.id))
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </option>
                  ))}
              </select>
              <button
                type="button"
                onClick={grantDeleteAccess}
                disabled={!addDeleteUserId}
                className="rounded bg-[#0B3EAF] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                Grant delete access
              </button>
            </div>
            {deleteAccessUsers.length === 0 ? (
              <p className="text-sm italic text-slate-500 dark:text-slate-400">
                No one has been explicitly granted delete access yet — only full administrators can delete requests.
              </p>
            ) : (
              <ul className="space-y-1">
                {deleteAccessUsers.map((u) => (
                  <li key={u.user_id} className="flex items-center justify-between rounded border border-slate-200 px-3 py-2 text-sm dark:border-slate-800">
                    <span>
                      {u.name} <span className="text-slate-500 dark:text-slate-400">({u.email})</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => revokeDeleteAccess(u.user_id)}
                      className="rounded border border-red-300 px-2 py-1 text-xs font-semibold text-red-700 dark:border-red-900/60 dark:text-red-300"
                    >
                      Revoke
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card p-4 sm:p-6">
            <h2 className="mb-1 text-lg font-semibold text-[#000000] dark:text-white">Who can see the Executive Dashboard</h2>
            <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
              The Executive Dashboard is a tab on the New Product Development page with pipeline charts and stats for
              leadership. NPD admins and everyone on the SLT approver list below can always see it. Add anyone else
              here. They also need access to New Product Development (the first list on this page).
            </p>
            <div className="mb-3 flex flex-wrap gap-2">
              <select className={FIELD} value={addExecViewerId} onChange={(e) => setAddExecViewerId(e.target.value)}>
                <option value="">Select a user to give dashboard access…</option>
                {users
                  .filter((u) => !execViewers.some((a) => a.user_id === u.id))
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </option>
                  ))}
              </select>
              <button
                type="button"
                onClick={addExecViewer}
                disabled={!addExecViewerId}
                className="rounded bg-[#0B3EAF] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                Add viewer
              </button>
            </div>
            {execViewers.length === 0 ? (
              <p className="text-sm italic text-slate-500 dark:text-slate-400">
                Nobody extra yet — only NPD admins and the SLT approver list can see the dashboard.
              </p>
            ) : (
              <ul className="space-y-1">
                {execViewers.map((u) => (
                  <li key={u.user_id} className="flex items-center justify-between rounded border border-slate-200 px-3 py-2 text-sm dark:border-slate-800">
                    <span>
                      {u.name} <span className="text-slate-500 dark:text-slate-400">({u.email})</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => removeExecViewer(u.user_id)}
                      className="rounded border border-red-300 px-2 py-1 text-xs font-semibold text-red-700 dark:border-red-900/60 dark:text-red-300"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card p-4 sm:p-6">
            <h2 className="mb-1 text-lg font-semibold text-[#000000] dark:text-white">Who is notified to approve the cost analysis (Gate 2, T-003)</h2>
            <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
              When the cost analysis document is uploaded to T-003 on any request, everyone listed here gets an email
              and sees it on their NPD dashboard. Any one of them can approve (T-003 is marked Completed and the
              project moves on) or reject with a reason (T-003 reopens so its owner can upload a revised document).
              Each email sent is recorded on the T-003 task. With nobody listed, T-003 has no approval step.
            </p>
            <div className="mb-3 flex flex-wrap gap-2">
              <select className={FIELD} value={addCostApproverId} onChange={(e) => setAddCostApproverId(e.target.value)}>
                <option value="">Select a user to notify for cost analysis approval…</option>
                {users
                  .filter((u) => !costApprovers.some((a) => a.user_id === u.id))
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </option>
                  ))}
              </select>
              <button
                type="button"
                onClick={addCostApprover}
                disabled={!addCostApproverId}
                className="rounded bg-[#0B3EAF] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                Add approver
              </button>
            </div>
            {costApprovers.length === 0 ? (
              <p className="text-sm italic text-slate-500 dark:text-slate-400">
                No cost analysis approvers yet — T-003 works like any other task until someone is added here.
              </p>
            ) : (
              <ul className="space-y-1">
                {costApprovers.map((u) => (
                  <li key={u.user_id} className="flex items-center justify-between rounded border border-slate-200 px-3 py-2 text-sm dark:border-slate-800">
                    <span>
                      {u.name} <span className="text-slate-500 dark:text-slate-400">({u.email})</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => removeCostApprover(u.user_id)}
                      className="rounded border border-red-300 px-2 py-1 text-xs font-semibold text-red-700 dark:border-red-900/60 dark:text-red-300"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card p-4 sm:p-6">
            <h2 className="mb-1 text-lg font-semibold text-[#000000] dark:text-white">Who can be chosen as an SLT approver</h2>
            <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
              One shared roster for both sign-off rounds: a Project Manager picks who this goes to from this list
              when they approve a Gate 1 request (see the Project Manager roster below), and whoever sends a Gate
              2 action tracker for sign-off once every task is Completed also picks from this same list. Being
              listed here doesn't grant access to this module on its own — it just makes someone selectable for
              either round.
            </p>
            <div className="mb-3 flex flex-wrap gap-2">
              <select className={FIELD} value={addSltUserId} onChange={(e) => setAddSltUserId(e.target.value)}>
                <option value="">Select a user to add as SLT…</option>
                {users
                  .filter((u) => !sltUsers.some((s) => s.user_id === u.id))
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </option>
                  ))}
              </select>
              <button
                type="button"
                onClick={addSltMember}
                disabled={!addSltUserId}
                className="rounded bg-[#0B3EAF] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                Add SLT member
              </button>
            </div>
            {sltUsers.length === 0 ? (
              <p className="text-sm italic text-slate-500 dark:text-slate-400">
                No one is on the SLT list yet — requests can't be submitted for review until at least one person is
                added here.
              </p>
            ) : (
              <ul className="space-y-1">
                {sltUsers.map((u) => (
                  <li key={u.user_id} className="flex items-center justify-between rounded border border-slate-200 px-3 py-2 text-sm dark:border-slate-800">
                    <span>
                      {u.name} <span className="text-slate-500 dark:text-slate-400">({u.email})</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => removeSltMember(u.user_id)}
                      className="rounded border border-red-300 px-2 py-1 text-xs font-semibold text-red-700 dark:border-red-900/60 dark:text-red-300"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card p-4 sm:p-6">
            <h2 className="mb-1 text-lg font-semibold text-[#000000] dark:text-white">Who can be chosen as a Project Manager</h2>
            <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
              The new Gate 1 review stage that sits in front of SLT: a requester sends a request to one or more
              people from this list, who can fill in anything missing before approving it on to SLT (or
              rejecting/holding it back to the requester). Being listed here doesn't grant access to this module
              on its own — it just makes someone selectable as a Project Manager.
            </p>
            <div className="mb-3 flex flex-wrap gap-2">
              <select className={FIELD} value={addPmUserId} onChange={(e) => setAddPmUserId(e.target.value)}>
                <option value="">Select a user to add as Project Manager…</option>
                {users
                  .filter((u) => !pmUsers.some((p) => p.user_id === u.id))
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </option>
                  ))}
              </select>
              <button
                type="button"
                onClick={addPmMember}
                disabled={!addPmUserId}
                className="rounded bg-[#0B3EAF] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                Add Project Manager
              </button>
            </div>
            {pmUsers.length === 0 ? (
              <p className="text-sm italic text-slate-500 dark:text-slate-400">
                No one is on the Project Manager list yet — requests can't be submitted for Project Manager review
                until at least one person is added here.
              </p>
            ) : (
              <ul className="space-y-1">
                {pmUsers.map((u) => (
                  <li key={u.user_id} className="flex items-center justify-between rounded border border-slate-200 px-3 py-2 text-sm dark:border-slate-800">
                    <span>
                      {u.name} <span className="text-slate-500 dark:text-slate-400">({u.email})</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => removePmMember(u.user_id)}
                      className="rounded border border-red-300 px-2 py-1 text-xs font-semibold text-red-700 dark:border-red-900/60 dark:text-red-300"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card p-4 sm:p-6">
            <h2 className="mb-1 text-lg font-semibold text-[#000000] dark:text-white">Gate 1 Admins</h2>
            <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
              A Gate 1 Admin can edit or submit-for-review any request's scorecard, not just the ones they created
              themselves. Anyone without this doesn't need it to work with their own requests — they can already
              edit and submit what they created. Full module admins always count as a Gate 1 Admin too.
            </p>
            <div className="mb-3 flex flex-wrap gap-2">
              <select className={FIELD} value={addGate1AdminId} onChange={(e) => setAddGate1AdminId(e.target.value)}>
                <option value="">Select a user to add as a Gate 1 Admin…</option>
                {users
                  .filter((u) => !gate1Admins.some((a) => a.user_id === u.id))
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </option>
                  ))}
              </select>
              <button
                type="button"
                onClick={addGate1Admin}
                disabled={!addGate1AdminId}
                className="rounded bg-[#0B3EAF] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                Add Gate 1 Admin
              </button>
            </div>
            {gate1Admins.length === 0 ? (
              <p className="text-sm italic text-slate-500 dark:text-slate-400">
                No Gate 1 Admins yet — everyone can still edit and submit the requests they created themselves.
              </p>
            ) : (
              <ul className="space-y-1">
                {gate1Admins.map((u) => (
                  <li key={u.user_id} className="flex items-center justify-between rounded border border-slate-200 px-3 py-2 text-sm dark:border-slate-800">
                    <span>
                      {u.name} <span className="text-slate-500 dark:text-slate-400">({u.email})</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => removeGate1Admin(u.user_id)}
                      className="rounded border border-red-300 px-2 py-1 text-xs font-semibold text-red-700 dark:border-red-900/60 dark:text-red-300"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card p-4 sm:p-6">
            <h2 className="mb-1 text-lg font-semibold text-[#000000] dark:text-white">Gate 2 Admins</h2>
            <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
              A Gate 2 Admin has full control over every request's action tracker — add/edit/delete tasks, manage
              dependencies, and submit for sign-off. Anyone else can view every task read-only, and can edit a
              task's status, dates, progress, notes, and owner only when that task's "Assigned to" is them. Full
              module admins always count as a Gate 2 Admin too.
            </p>
            <div className="mb-3 flex flex-wrap gap-2">
              <select className={FIELD} value={addGate2AdminId} onChange={(e) => setAddGate2AdminId(e.target.value)}>
                <option value="">Select a user to add as a Gate 2 Admin…</option>
                {users
                  .filter((u) => !gate2Admins.some((a) => a.user_id === u.id))
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </option>
                  ))}
              </select>
              <button
                type="button"
                onClick={addGate2Admin}
                disabled={!addGate2AdminId}
                className="rounded bg-[#0B3EAF] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                Add Gate 2 Admin
              </button>
            </div>
            {gate2Admins.length === 0 ? (
              <p className="text-sm italic text-slate-500 dark:text-slate-400">
                No Gate 2 Admins yet — no one (besides full module admins) can add tasks, manage dependencies, or
                submit a tracker for sign-off until someone is added here.
              </p>
            ) : (
              <ul className="space-y-1">
                {gate2Admins.map((u) => (
                  <li key={u.user_id} className="flex items-center justify-between rounded border border-slate-200 px-3 py-2 text-sm dark:border-slate-800">
                    <span>
                      {u.name} <span className="text-slate-500 dark:text-slate-400">({u.email})</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => removeGate2Admin(u.user_id)}
                      className="rounded border border-red-300 px-2 py-1 text-xs font-semibold text-red-700 dark:border-red-900/60 dark:text-red-300"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card p-4 sm:p-6">
            <h2 className="mb-1 text-lg font-semibold text-[#000000] dark:text-white">Gate 3 Admins</h2>
            <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
              A Gate 3 Admin has full control over every request's launch plan — add/edit/delete tasks (including
              from the Task Library), mark the launch complete, and reopen it. Anyone else can view every task
              read-only, and can edit a task's status, planned/actual dates, notes, and owner only when that task's
              "Assigned to" is them. Full module admins always count as a Gate 3 Admin too.
            </p>
            <div className="mb-3 flex flex-wrap gap-2">
              <select className={FIELD} value={addGate3AdminId} onChange={(e) => setAddGate3AdminId(e.target.value)}>
                <option value="">Select a user to add as a Gate 3 Admin…</option>
                {users
                  .filter((u) => !gate3Admins.some((a) => a.user_id === u.id))
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </option>
                  ))}
              </select>
              <button
                type="button"
                onClick={addGate3Admin}
                disabled={!addGate3AdminId}
                className="rounded bg-[#0B3EAF] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                Add Gate 3 Admin
              </button>
            </div>
            {gate3Admins.length === 0 ? (
              <p className="text-sm italic text-slate-500 dark:text-slate-400">
                No Gate 3 Admins yet — no one (besides full module admins) can add tasks, mark the launch complete,
                or reopen it until someone is added here.
              </p>
            ) : (
              <ul className="space-y-1">
                {gate3Admins.map((u) => (
                  <li key={u.user_id} className="flex items-center justify-between rounded border border-slate-200 px-3 py-2 text-sm dark:border-slate-800">
                    <span>
                      {u.name} <span className="text-slate-500 dark:text-slate-400">({u.email})</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => removeGate3Admin(u.user_id)}
                      className="rounded border border-red-300 px-2 py-1 text-xs font-semibold text-red-700 dark:border-red-900/60 dark:text-red-300"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card p-4 sm:p-6">
            <h2 className="mb-1 text-lg font-semibold text-[#000000] dark:text-white">Gate 3 Task Library</h2>
            <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
              The master picklist Gate 3's "Add from Task Library" button draws from on every request. Editing or removing an
              item here never changes a task already added to any launch plan — it only affects what shows up in the picker
              going forward.
            </p>

            <div className="mb-3 grid grid-cols-1 gap-2 rounded border border-slate-200 p-3 sm:grid-cols-5 dark:border-slate-800">
              <input
                type="text"
                className={FIELD}
                placeholder="Department"
                value={newLibraryItem.department}
                onChange={(e) => setNewLibraryItem((f) => ({ ...f, department: e.target.value }))}
              />
              <input
                type="text"
                className={FIELD + " sm:col-span-2"}
                placeholder="Task name"
                value={newLibraryItem.task_name}
                onChange={(e) => setNewLibraryItem((f) => ({ ...f, task_name: e.target.value }))}
              />
              <input
                type="number"
                min="0"
                className={FIELD}
                placeholder="Default duration (days)"
                value={newLibraryItem.default_duration_days}
                onChange={(e) => setNewLibraryItem((f) => ({ ...f, default_duration_days: e.target.value }))}
              />
              <input
                type="number"
                min="1"
                className={FIELD}
                placeholder="Default predecessor step #"
                value={newLibraryItem.default_predecessor_step}
                onChange={(e) => setNewLibraryItem((f) => ({ ...f, default_predecessor_step: e.target.value }))}
              />
              <input
                type="text"
                className={FIELD + " sm:col-span-4"}
                placeholder="Notes (optional)"
                value={newLibraryItem.notes}
                onChange={(e) => setNewLibraryItem((f) => ({ ...f, notes: e.target.value }))}
              />
              <button
                type="button"
                onClick={addLibraryItem}
                disabled={addingLibraryItem || !newLibraryItem.department.trim() || !newLibraryItem.task_name.trim()}
                className="rounded bg-[#0B3EAF] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                {addingLibraryItem ? "Adding…" : "+ Add"}
              </button>
            </div>

            {taskLibrary.length === 0 ? (
              <p className="text-sm italic text-slate-500 dark:text-slate-400">No task library items yet.</p>
            ) : (
              <ul className="space-y-1">
                {taskLibrary.map((item) => (
                  <li key={item.id} className="rounded border border-slate-200 px-3 py-2 text-sm dark:border-slate-800">
                    <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-6">
                      <span className="font-mono text-xs text-slate-500 dark:text-slate-400">#{item.step_number}</span>
                      <input
                        type="text"
                        className={FIELD}
                        value={libraryEditValue(item, "department")}
                        onChange={(e) => setLibraryEdit(item.id, "department", e.target.value)}
                        onBlur={(e) => e.target.value.trim() && saveLibraryItem(item.id, { department: e.target.value.trim() })}
                      />
                      <input
                        type="text"
                        className={FIELD + " sm:col-span-2"}
                        value={libraryEditValue(item, "task_name")}
                        onChange={(e) => setLibraryEdit(item.id, "task_name", e.target.value)}
                        onBlur={(e) => e.target.value.trim() && saveLibraryItem(item.id, { task_name: e.target.value.trim() })}
                      />
                      <input
                        type="number"
                        min="0"
                        className={FIELD}
                        value={libraryEditValue(item, "default_duration_days")}
                        onChange={(e) => setLibraryEdit(item.id, "default_duration_days", e.target.value)}
                        onBlur={(e) => saveLibraryItem(item.id, { default_duration_days: e.target.value === "" ? null : Number(e.target.value) })}
                      />
                      <div className="flex items-center justify-between gap-2">
                        <input
                          type="number"
                          min="1"
                          className={FIELD + " w-full"}
                          placeholder="Pred. step #"
                          value={libraryEditValue(item, "default_predecessor_step")}
                          onChange={(e) => setLibraryEdit(item.id, "default_predecessor_step", e.target.value)}
                          onBlur={(e) => saveLibraryItem(item.id, { default_predecessor_step: e.target.value === "" ? null : Number(e.target.value) })}
                        />
                        <button
                          type="button"
                          onClick={() => deleteLibraryItem(item)}
                          className="shrink-0 rounded border border-red-300 px-2 py-1 text-xs font-semibold text-red-700 dark:border-red-900/60 dark:text-red-300"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                    <input
                      type="text"
                      className={FIELD + " mt-2 w-full"}
                      placeholder="Notes"
                      value={libraryEditValue(item, "notes")}
                      onChange={(e) => setLibraryEdit(item.id, "notes", e.target.value)}
                      onBlur={(e) => saveLibraryItem(item.id, { notes: e.target.value })}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card p-4 sm:p-6">
            <h2 className="mb-1 text-lg font-semibold text-[#000000] dark:text-white">Gate 2 Owners</h2>
            <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
              A standing list of names that suggest themselves in Gate 2's Owner field, on top of whatever's already
              been typed on that project. Owner stays free text either way — this just gives everyone a starting
              point, and isn't the same as the "Assigned to" picker (that's a real system user who gets notified).
            </p>

            <div className="mb-3 flex flex-wrap gap-2">
              <input
                type="text"
                className={FIELD}
                placeholder="Owner name"
                value={newOwnerName}
                onChange={(e) => setNewOwnerName(e.target.value)}
              />
              <button
                type="button"
                onClick={addOwnerOption}
                disabled={addingOwner || !newOwnerName.trim()}
                className="rounded bg-[#0B3EAF] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
              >
                {addingOwner ? "Adding…" : "+ Add"}
              </button>
            </div>

            {ownerOptions.length === 0 ? (
              <p className="text-sm italic text-slate-500 dark:text-slate-400">No owner suggestions yet.</p>
            ) : (
              <ul className="space-y-1">
                {ownerOptions.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-2 rounded border border-slate-200 px-3 py-2 text-sm dark:border-slate-800">
                    <input
                      type="text"
                      className={FIELD + " w-full"}
                      value={ownerEditValue(item)}
                      onChange={(e) => setOwnerEdit(item.id, e.target.value)}
                      onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== item.name && saveOwnerOption(item.id, e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={() => deleteOwnerOption(item)}
                      className="shrink-0 rounded border border-red-300 px-2 py-1 text-xs font-semibold text-red-700 dark:border-red-900/60 dark:text-red-300"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
