// ─── Gate 1 launch scorecard — client-side mirror of
// backend/src/services/npdScoring.js ───────────────────────────────────────
// Used ONLY for an instant preview as someone fills in the form — the
// server always recomputes authoritatively on save and that's what actually
// gets stored, so a mismatch here is a cosmetic preview glitch, never a data
// integrity issue. Keep this in sync with the backend module if the Scoring
// Guide's thresholds or weights ever change.
//
// 2026-11-24 — fixed to actually use the real, configurable scoring rules
// (see "Gate 1 scoring rules made configurable", 2026-11-15) instead of
// always previewing with the original hardcoded defaults below. Every
// function here now takes an optional `config` shaped exactly like the
// backend's DEFAULT_SCORING_CONFIG (same field names); omitting it falls
// back to these defaults, so nothing changes for a caller that hasn't been
// updated to pass one in.

export const DEFAULT_SCORING_CONFIG = {
  weights: {
    volumeScore: 15,
    revenueScore: 15,
    gpDollarScore: 25,
    gpPercentScore: 10,
    strategicFitScore: 10,
    customerMarketValueScore: 5,
    complexityScore: 10,
    speedToMarketScore: 10,
  },
  volumeThresholds: [100000, 250000, 500000, 1000000],
  revenueThresholds: [500000, 1000000, 2000000, 3000000],
  gpDollarThresholds: [100000, 250000, 500000, 750000],
  gpPercentThresholds: [0.06, 0.07, 0.12, 0.15],
  priorityCutoffs: { priority1: 80, priority2: 65, review: 50 },
};

function toFiniteNumber(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toManualScore(v) {
  const n = toFiniteNumber(v);
  if (n === null) return null;
  const rounded = Math.round(n);
  if (rounded < 1 || rounded > 5) return null;
  return rounded;
}

// Mirrors the backend's scoreFromAscendingThresholds exactly, including the
// GP% metric's inclusive 3rd boundary (<=12%, not <12%) matching the source
// workbook's own formula.
function scoreFromAscendingThresholds(v, thresholds, inclusiveThirdBoundary) {
  const n = toFiniteNumber(v);
  if (n === null) return null;
  const [t0, t1, t2, t3] = thresholds;
  if (n < t0) return 1;
  if (n < t1) return 2;
  if (inclusiveThirdBoundary ? n <= t2 : n < t2) return 3;
  if (n < t3) return 4;
  return 5;
}

function scoreVolume(v, config) {
  return scoreFromAscendingThresholds(v, config.volumeThresholds, false);
}

function scoreRevenue(v, config) {
  return scoreFromAscendingThresholds(v, config.revenueThresholds, false);
}

function scoreGpDollars(v, config) {
  return scoreFromAscendingThresholds(v, config.gpDollarThresholds, false);
}

// Accepts either a decimal fraction (0.11) or a plain percentage (11) —
// matches the normalization the backend applies when it saves this field.
function scoreGpPercent(v, config) {
  let n = toFiniteNumber(v);
  if (n === null) return null;
  if (n > 1) n = n / 100;
  return scoreFromAscendingThresholds(n, config.gpPercentThresholds, true);
}

function computeWeightedScore(scores, config) {
  let total = 0;
  for (const key of Object.keys(DEFAULT_SCORING_CONFIG.weights)) {
    const s = scores[key];
    if (typeof s !== "number" || !Number.isFinite(s) || s < 1 || s > 5) return null;
    const w = typeof config.weights?.[key] === "number" ? config.weights[key] : DEFAULT_SCORING_CONFIG.weights[key];
    total += (s / 5) * w;
  }
  return Math.round(total * 10) / 10;
}

function classifyPriority(weightedScore, config) {
  if (typeof weightedScore !== "number" || !Number.isFinite(weightedScore)) return null;
  const cutoffs = config.priorityCutoffs || DEFAULT_SCORING_CONFIG.priorityCutoffs;
  if (weightedScore >= cutoffs.priority1) return "Priority 1";
  if (weightedScore >= cutoffs.priority2) return "Priority 2";
  if (weightedScore >= cutoffs.review) return "Review";
  return "Hold";
}

// Takes the same raw field names used throughout the app (annual_volume_kg,
// annual_revenue, ...) and returns a live preview: the 4 auto-scores, the
// weighted score (or null until all 8 metrics are in), and the priority tier.
// `config` should be whichever scoring-rules version actually applies —
// the current active one for a brand-new request, or the specific version
// a request is already locked to when editing an existing one (see
// NpdScorecardForm's scoringConfig prop and its two callers). Omitting it
// previews against the original hardcoded defaults, same as before this
// was wired up.
export function previewScorecard(fields = {}, config = DEFAULT_SCORING_CONFIG) {
  const cfg = config || DEFAULT_SCORING_CONFIG;
  const volumeScore = scoreVolume(fields.annual_volume_kg, cfg);
  const revenueScore = scoreRevenue(fields.annual_revenue, cfg);
  const gpDollarScore = scoreGpDollars(fields.annual_gp_dollars, cfg);
  const gpPercentScore = scoreGpPercent(fields.gp_percent, cfg);
  const strategicFitScore = toManualScore(fields.strategic_fit_score);
  const customerMarketValueScore = toManualScore(fields.customer_market_value_score);
  const complexityScore = toManualScore(fields.complexity_score);
  const speedToMarketScore = toManualScore(fields.speed_to_market_score);

  const weightedScore = computeWeightedScore(
    {
      volumeScore,
      revenueScore,
      gpDollarScore,
      gpPercentScore,
      strategicFitScore,
      customerMarketValueScore,
      complexityScore,
      speedToMarketScore,
    },
    cfg
  );

  return {
    volumeScore,
    revenueScore,
    gpDollarScore,
    gpPercentScore,
    weightedScore,
    priorityTier: classifyPriority(weightedScore, cfg),
  };
}

export const NPD_PRIORITY_TIERS = ["Priority 1", "Priority 2", "Review", "Hold"];

export function npdPriorityBadgeClass(tier) {
  switch (tier) {
    case "Priority 1":
      return "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200";
    case "Priority 2":
      return "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200";
    case "Review":
      return "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200";
    case "Hold":
      return "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200";
    default:
      return "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300";
  }
}
