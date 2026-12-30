export const CATEGORIES = [
  { key: "finance", label: "Finance" },
  { key: "sales", label: "Sales" },
  { key: "hr", label: "HR" },
  { key: "safety", label: "Food Safety" },
  { key: "production", label: "Production" },
  { key: "it", label: "IT" },
  { key: "fsqa", label: "FSQA" },
];

export function storageKey(userId, categoryKey, facilityCode) {
  const f = facilityCode || "AGC";
  return `resources_progress_v2:${userId || "anon"}:${f}:${categoryKey}`;
}

export function seedItems(_categoryKey) {
  return { videos: [], docs: [] };
}

export function mergeLmsResourceItems(seedBlock, lmsVideos, lmsDocs) {
  const extraV = Array.isArray(lmsVideos) ? lmsVideos : [];
  const extraD = Array.isArray(lmsDocs) ? lmsDocs : [];
  return {
    videos: [...(seedBlock?.videos || []), ...extraV],
    docs: [...(seedBlock?.docs || []), ...extraD],
  };
}

export function computeProgress({ items, completedSet }) {
  const all = [...(items?.videos || []), ...(items?.docs || [])];
  const totalCount = all.length;
  const completedCount = all.filter((x) => completedSet?.has(x.id)).length;
  const progress = totalCount === 0 ? 0 : Math.round((completedCount / totalCount) * 100);
  return { totalCount, completedCount, progress };
}
