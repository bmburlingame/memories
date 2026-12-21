import type { AssetView } from "@photovault/shared";

export type TimelineGrouping = "day" | "month";
export type TimelineStamp = "capturedAt" | "uploadedAt";

const GROUPING_KEY = "photovault.timelineGrouping";

export function loadGrouping(): TimelineGrouping {
  return localStorage.getItem(GROUPING_KEY) === "month" ? "month" : "day";
}

export function persistGrouping(grouping: TimelineGrouping) {
  localStorage.setItem(GROUPING_KEY, grouping);
}

export function dayLabel(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
}

function monthLabel(key: string) {
  const [year, month] = key.split("-").map(Number);
  if (!year || !month) return key;
  return new Date(year, month - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

export function groupTitle(iso: string, grouping: TimelineGrouping, key: string) {
  return grouping === "month" ? monthLabel(key) : dayLabel(iso);
}

export function groupAssets(items: AssetView[], grouping: TimelineGrouping, stamp: TimelineStamp = "capturedAt") {
  const map = new Map<string, AssetView[]>();
  for (const item of items) {
    const key = item[stamp].slice(0, grouping === "month" ? 7 : 10);
    const group = map.get(key);
    if (group) group.push(item);
    else map.set(key, [item]);
  }
  return [...map.entries()];
}

export function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function countLabel(items: AssetView[]) {
  if (items.every((item) => item.type === "photo")) return plural(items.length, "photo");
  if (items.every((item) => item.type === "video")) return plural(items.length, "video");
  return plural(items.length, "item");
}

export function matchesQuery(item: AssetView, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const scanBits = [
    item.searchText ?? "",
    ...(item.scan?.labels.map((label) => label.name) ?? []),
    ...(item.scan?.objects.map((label) => label.name) ?? []),
    ...(item.scan?.text.map((line) => line.text) ?? []),
  ].join(" ").toLowerCase();
  return item.fileName.toLowerCase().includes(needle)
    || dayLabel(item.capturedAt).toLowerCase().includes(needle)
    || item.capturedAt.toLowerCase().includes(needle)
    || scanBits.includes(needle);
}

export function durationLabel(seconds: number | null) {
  if (!seconds) return null;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60).toString().padStart(2, "0");
  return `${minutes}:${rest}`;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function mediaUrl(asset: AssetView, kind: "thumb" | "preview" | "proxy" | "poster"): string | null {
  if (kind === "thumb") return asset.thumbUrl ?? asset.signedThumbUrl ?? null;
  if (kind === "preview") return asset.previewUrl ?? asset.signedPreviewUrl ?? null;
  if (kind === "proxy") return asset.proxyUrl ?? asset.signedProxyUrl ?? null;
  return asset.posterUrl ?? asset.signedPosterUrl ?? null;
}

/** Images to try for a tile, best first. */
export function tileSources(asset: AssetView): string[] {
  if (asset.status !== "ready") return [];
  const sources = [mediaUrl(asset, "thumb"), asset.type === "video" ? mediaUrl(asset, "poster") : null];
  return [...new Set(sources.filter((url): url is string => Boolean(url)))];
}

export function placeholderLabel(asset: AssetView) {
  if (asset.status === "needs_attention") return "Needs attention";
  if (asset.status !== "ready") return "Processing";
  return "Preview unavailable";
}

export function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}
