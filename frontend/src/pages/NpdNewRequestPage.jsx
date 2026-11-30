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
  const [sltOptions, setSltOptions] = useState([]);
  // The actual active Gate 1 weights/thresholds/priority-cutoffs — a brand
  // new request always scores against whatever's current, so the live
  // preview should too. Left undefined until loaded, previewScorecard just
  // falls back to the original defaults for that first render.
  const [scoringConfig, setScoringConfig] = useState(undefined);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    api
      .get("/npd/slt-users")
      .then(({ data }) => setSltOptions(Array.isArray(data) ? data : []))
      .catch(() => setSltOptions([]));
    api
      .get("/npd/scoring-config")
      .then(({ data }) => setScoringConfig(data?.config))
      .catch(() => setScoringConfig(undefined));
  }, []);

  const update = (key, value) => setForm((f) => ({ ...f, [key]: value }));

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    if (!form.customer_name.trim() || !form.product_name.trim()) {
      setError("Customer and Product / SKU are required.");
      return;
    }
    setSubmitting(true);
    try {
      const { data } = await api.post("/npd/requests", form);
      // Selecting SLT approver(s) sends it for review right away, as part
      // of the same "Create request" click — no separate submit step. If
      // this part fails (e.g. the scorecard turned out incomplete), the
      // request itself was still created fine — just land on its detail
      // page, where the SLT Review panel will show it hasn't been sent yet
      // and editing it lets them pick approvers again once it's complete.
      let sltError = "";
      if (form.slt_approver_ids.length > 0) {
        try {
          await api.post(`/npd/requests/${data.id}/submit-for-review`, {
            approver_user_ids: form.slt_approver_ids.map(Number),
          });
        } catch (reviewErr) {
          // Request itself was still created fine — land on its detail page
          // either way, but carry the specific reason it wasn't sent to SLT
          // (e.g. an incomplete scorecard) so it's visible there instead of
          // silently disappearing.
          sltError = friendlyErrorMessage(reviewErr, "Request created, but could not send it for SLT review.");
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

        <NpdScorecardForm form={form} onChange={update} submitting={submitting} sltOptions={sltOptions} scoringConfig={scoringConfig} />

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
