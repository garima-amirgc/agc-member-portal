import { useEffect, useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import PageHeader from "../components/PageHeader";
import { PAGE_SHELL } from "../constants/pageLayout";
import api from "../services/api";
import { friendlyErrorMessage } from "../services/friendlyError";
import NpdScorecardForm, { NPD_EMPTY_SCORECARD_FORM } from "../components/npd/NpdScorecardForm";

export default function NpdNewRequestPage() {
  const navigate = useNavigate();
  const [form, setForm] = useState(NPD_EMPTY_SCORECARD_FORM);
  const [pmOptions, setPmOptions] = useState([]);
  // The actual active Gate 1 weights/thresholds/priority-cutoffs — a brand
  // new request always scores against whatever's current, so the live
  // preview should too. Left undefined until loaded, previewScorecard just
  // falls back to the original defaults for that first render.
  const [scoringConfig, setScoringConfig] = useState(undefined);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    api
      .get("/npd/pm-users")
      .then(({ data }) => setPmOptions(Array.isArray(data) ? data : []))
      .catch(() => setPmOptions([]));
    api
      .get("/npd/scoring-config")
      .then(({ data }) => setScoringConfig(data?.config))
      .catch(() => setScoringConfig(undefined));
  }, []);

  const update = (key, value) => setForm((f) => ({ ...f, [key]: value }));

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const { data } = await api.post("/npd/requests", form);
      // Selecting Project Manager(s) sends it for review right away, as
      // part of the same "Create request" click — no separate submit step.
      // If this part fails, the request itself was still created fine —
      // just land on its detail page, where the Project Manager Review
      // panel will show it hasn't been sent yet and editing it lets them
      // pick Project Manager(s) again.
      let sltError = "";
      if (form.pm_approver_ids.length > 0) {
        try {
          await api.post(`/npd/requests/${data.id}/submit-for-pm-review`, {
            pm_user_ids: form.pm_approver_ids.map(Number),
          });
        } catch (reviewErr) {
          // Request itself was still created fine — land on its detail page
          // either way, but carry the specific reason it wasn't sent for PM
          // review so it's visible there instead of silently disappearing.
          sltError = friendlyErrorMessage(reviewErr, "Request created, but could not send it for Project Manager review.");
        }
      }
      window.dispatchEvent(new Event("agc-npd-changed"));
      navigate(`/npd/requests/${data.id}`, sltError ? { state: { sltError } } : undefined);
    } catch (err) {
      setError(friendlyErrorMessage(err, "Could not create request."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={PAGE_SHELL}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader title="New Product Request" subtitle="Gate 1 — score a potential launch and get an automatic priority." />
        <Link to="/npd" className="text-sm font-semibold text-[#0B3EAF] underline dark:text-[#A7D344]">
          ← All requests
        </Link>
      </div>

      <form onSubmit={submit} className="space-y-4">
        {error ? (
          <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
            {error}
          </div>
        ) : null}

        <NpdScorecardForm form={form} onChange={update} submitting={submitting} pmOptions={pmOptions} scoringConfig={scoringConfig} />

        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Link to="/npd" className="btn-secondary sm:w-auto">
            Cancel
          </Link>
          <button type="submit" disabled={submitting} className="btn-primary flex-1">
            {submitting ? "Creating…" : "Create request"}
          </button>
        </div>
      </form>
    </div>
  );
}
