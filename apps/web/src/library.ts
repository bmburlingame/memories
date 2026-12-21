import type { AssetView, TimelinePage } from "@photovault/shared";
import { api, type DuplicateGroup } from "./api";

async function collect(loadPage: (cursor: string | null) => Promise<TimelinePage>) {
  const items: AssetView[] = [];
  let cursor: string | null = null;
  do {
    const page: TimelinePage = await loadPage(cursor);
    items.push(...page.items);
    cursor = page.cursor;
  } while (cursor);
  return items;
}

export function loadAllAssets(filters: Record<string, string> = {}) {
  return collect((cursor) => {
    const params = new URLSearchParams({ sort: "captured", order: "desc", ...filters });
    if (cursor) params.set("cursor", cursor);
    return api.listAssets(params);
  });
}

export function loadAllTrash() {
  return collect((cursor) => api.trash(cursor ?? undefined));
}

async function mapLimited<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await run(items[index]);
    }
  }));
  return results;
}

export async function loadDuplicateGroups(): Promise<DuplicateGroup[]> {
  const mains = (await loadAllAssets()).filter((item) => item.hasDuplicates);
  const groups = await mapLimited(mains, 4, (item) => api.duplicates(item.id));
  return groups
    .map((group) => ({ ...group, duplicates: group.duplicates.filter((item) => !item.deletedAt && item.id !== group.canonical.id) }))
    .filter((group) => group.duplicates.length > 0);
}

/**
 * Moves every other item in the group to Trash. The kept item inherits the favorite and album of the main
 * photo so choosing a copy does not drop it from Favorites or an album. Returns the trashed ids, main last.
 */
export async function keepOnly(group: DuplicateGroup, keepId: string): Promise<string[]> {
  const keep = [group.canonical, ...group.duplicates].find((item) => item.id === keepId);
  if (!keep) return [];
  if (keep.id !== group.canonical.id) {
    if (group.canonical.favorite && !keep.favorite) await api.setFavorite(keep.id, true);
    if (group.canonical.folderId !== "UNFILED" && keep.folderId === "UNFILED") await api.setFolder(keep.id, group.canonical.folderId);
  }
  const ids = [...group.duplicates.map((item) => item.id), group.canonical.id].filter((id) => id !== keep.id);
  for (const id of ids) await api.deleteAsset(id);
  return ids;
}
