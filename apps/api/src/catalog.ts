import {
  PAGE_SIZE,
  UNFILED_FOLDER_ID,
  emptyScan,
  isHiddenDuplicate,
  scanSearchText,
  type Asset,
  type AssetType,
  type Folder,
  type ListingScope,
  type SortOrder,
  type TimelineSort,
  listingPartition,
} from "@photovault/shared";

export type { Folder };

export interface ListQuery {
  sort: TimelineSort;
  order: SortOrder;
  type?: AssetType | "";
  cursor?: Record<string, unknown>;
  scope: ListingScope;
  limit?: number;
  favorite?: boolean;
  folderId?: string;
  query?: string;
  includeDuplicates?: boolean;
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
  setHash(sha256: string, assetId: string): Promise<void>;
  getPerceptualHash(perceptualHash: string): Promise<HashRecord | null>;
  putPerceptualHashLock(perceptualHash: string, assetId: string): Promise<"created" | "exists">;
  setPerceptualHash(perceptualHash: string, assetId: string): Promise<void>;
  listDuplicates(canonicalId: string): Promise<Asset[]>;
  list(query: ListQuery): Promise<ListResult>;
  listTrash(cursor?: Record<string, unknown>, limit?: number): Promise<ListResult>;
  softDelete(id: string, deletedAt: string): Promise<Asset | null>;
  restore(id: string): Promise<Asset | null>;
  /** Forgets an asset entirely, and frees its hashes so the same file can be uploaded again. */
  purge(asset: Asset): Promise<void>;
  setFavorite(id: string, favorite: boolean): Promise<Asset | null>;
  setFolder(id: string, folderId: string): Promise<Asset | null>;
  listFolders(): Promise<Folder[]>;
  putFolder(folder: Folder): Promise<void>;
  getFolder(id: string): Promise<Folder | null>;
  putUpload(session: Record<string, unknown>): Promise<void>;
  getUpload(id: string): Promise<Record<string, unknown> | null>;
  deleteUpload(id: string): Promise<void>;
  ensureUnfiledFolder(): Promise<void>;
}

export function listingRows(asset: Asset): Record<string, unknown>[] {
  if (isHiddenDuplicate(asset)) return [];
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

export function duplicateMemberItem(asset: Asset): Record<string, unknown> | null {
  if (!asset.duplicateOf) return null;
  return {
    pk: `DUP#${asset.duplicateOf}`,
    sk: `ASSET#${asset.id}`,
    assetId: asset.id,
    canonicalId: asset.duplicateOf,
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
    backupStatus: "pending",
    deletedAt: null,
    status: "processing",
    width: null,
    height: null,
    durationSec: null,
    gps: null,
    capturedAtSource: "upload",
    favorite: false,
    scan: emptyScan("pending"),
    faces: null,
    searchText: scanSearchText(null, partial.fileName),
    perceptualHash: null,
    canonicalId: partial.id,
    duplicateOf: null,
    hasDuplicates: false,
    duplicateCount: 0,
    hiddenFromLibrary: false,
    enrichStatus: "pending",
    ...partial,
  };
}

export function assetMatchesList(asset: Asset, query: ListQuery): boolean {
  const inScope = query.scope === "TRASH" ? Boolean(asset.deletedAt) : !asset.deletedAt;
  const typeOk = !query.type || asset.type === query.type;
  const favoriteOk = !query.favorite || Boolean(asset.favorite);
  const folderOk = !query.folderId || asset.folderId === query.folderId;
  const duplicateOk = query.includeDuplicates || query.scope === "TRASH" || !isHiddenDuplicate(asset);
  const needle = query.query?.trim().toLowerCase();
  const searchOk = !needle || asset.searchText.includes(needle) || asset.fileName.toLowerCase().includes(needle);
  return inScope && typeOk && favoriteOk && folderOk && duplicateOk && searchOk;
}

export function normalizeAsset(asset: Asset): Asset {
  const scan = asset.scan ?? (asset.enrichStatus === "ready" ? emptyScan("ready") : emptyScan(asset.enrichStatus ?? "pending"));
  return {
    ...asset,
    scan,
    faces: asset.faces ?? null,
    searchText: asset.searchText || scanSearchText(scan, asset.fileName),
    perceptualHash: asset.perceptualHash ?? null,
    canonicalId: asset.canonicalId || asset.id,
    duplicateOf: asset.duplicateOf ?? null,
    hasDuplicates: Boolean(asset.hasDuplicates),
    duplicateCount: Number(asset.duplicateCount ?? 0),
    hiddenFromLibrary: Boolean(asset.hiddenFromLibrary || asset.duplicateOf),
    enrichStatus: asset.enrichStatus ?? "pending",
    favorite: Boolean(asset.favorite),
  };
}
