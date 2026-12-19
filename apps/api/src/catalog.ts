import {
  PAGE_SIZE,
  UNFILED_FOLDER_ID,
  type Asset,
  type AssetType,
  type ListingScope,
  type SortOrder,
  type TimelineSort,
  listingPartition,
} from "@photovault/shared";

export interface ListQuery {
  sort: TimelineSort;
  order: SortOrder;
  type?: AssetType | "";
  cursor?: Record<string, unknown>;
  scope: ListingScope;
  limit?: number;
}

export interface ListResult {
  items: Asset[];
  lastKey?: Record<string, unknown>;
}

export interface HashRecord {
  sha256: string;
  assetId: string;
}

export interface Catalog {
  getAsset(id: string): Promise<Asset | null>;
  putAsset(asset: Asset): Promise<void>;
  getHash(sha256: string): Promise<HashRecord | null>;
  putHashLock(sha256: string, assetId: string): Promise<"created" | "exists">;
  list(query: ListQuery): Promise<ListResult>;
  listTrash(cursor?: Record<string, unknown>, limit?: number): Promise<ListResult>;
  softDelete(id: string, deletedAt: string): Promise<Asset | null>;
  restore(id: string): Promise<Asset | null>;
  putUpload(session: Record<string, unknown>): Promise<void>;
  getUpload(id: string): Promise<Record<string, unknown> | null>;
  deleteUpload(id: string): Promise<void>;
  ensureUnfiledFolder(): Promise<void>;
}

export function listingRows(asset: Asset): Record<string, unknown>[] {
  const scope: ListingScope = asset.deletedAt ? "TRASH" : "LIVE";
  const capturedSk = `${asset.capturedAt}#${asset.id}`;
  const uploadedSk = `${asset.uploadedAt}#${asset.id}`;
  const folderPk = `FOLDER#${asset.folderId}#${scope}`;
  const partitions = [listingPartition(scope, ""), listingPartition(scope, asset.type)];

  return partitions.map((partition) => ({
    pk: `ASSET#${asset.id}`,
    sk: `LIST#${partition}`,
    assetId: asset.id,
    gsi1pk: partition,
    gsi1sk: capturedSk,
    gsi2pk: partition,
    gsi2sk: uploadedSk,
    gsi4pk: folderPk,
    gsi4sk: capturedSk,
    ...(asset.deletedAt
      ? { gsi5pk: "TRASH", gsi5sk: `${asset.deletedAt}#${asset.id}` }
      : {}),
  }));
}

export function assetMetaItem(asset: Asset): Record<string, unknown> {
  return {
    pk: `ASSET#${asset.id}`,
    sk: "META",
    gsi3pk: `HASH#${asset.sha256}`,
    gsi3sk: `ASSET#${asset.id}`,
    ...asset,
  };
}

export function compareAssets(a: Asset, b: Asset, sort: TimelineSort, order: SortOrder): number {
  const left = sort === "uploaded" ? a.uploadedAt : a.capturedAt;
  const right = sort === "uploaded" ? b.uploadedAt : b.capturedAt;
  const primary = left.localeCompare(right) || a.id.localeCompare(b.id);
  return order === "asc" ? primary : -primary;
}

export function pageItems(items: Asset[], query: ListQuery): ListResult {
  const limit = query.limit ?? PAGE_SIZE;
  const sorted = [...items].sort((a, b) => compareAssets(a, b, query.sort, query.order));
  let start = 0;
  if (query.cursor?.id && typeof query.cursor.id === "string") {
    const idx = sorted.findIndex((item) => item.id === query.cursor?.id);
    start = idx >= 0 ? idx + 1 : 0;
  }
  const slice = sorted.slice(start, start + limit);
  const last = slice[slice.length - 1];
  const hasMore = start + slice.length < sorted.length;
  return {
    items: slice,
    lastKey: hasMore && last ? { id: last.id } : undefined,
  };
}

export function newAsset(
  partial: Pick<Asset, "id" | "type" | "originalKey" | "sha256" | "capturedAt" | "uploadedAt" | "byteSize" | "fileName" | "contentType" | "ext"> &
    Partial<Asset>,
): Asset {
  return {
    folderId: UNFILED_FOLDER_ID,
    enrichStatus: "disabled",
    backupStatus: "pending",
    deletedAt: null,
    status: "processing",
    width: null,
    height: null,
    durationSec: null,
    gps: null,
    ...partial,
  };
}
