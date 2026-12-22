import type { Asset } from "@photovault/shared";
import {
  assetMatchesList,
  normalizeAsset,
  type Catalog,
  type Folder,
  type HashRecord,
  type ListQuery,
  type ListResult,
  pageItems,
} from "./catalog.js";

export class MemoryCatalog implements Catalog {
  assets = new Map<string, Asset>();
  hashes = new Map<string, HashRecord>();
  perceptualHashes = new Map<string, HashRecord>();
  uploads = new Map<string, Record<string, unknown>>();
  folders = new Map<string, Folder>();

  async getAsset(id: string): Promise<Asset | null> {
    const asset = this.assets.get(id);
    return asset ? normalizeAsset(asset) : null;
  }

  async putAsset(asset: Asset): Promise<void> {
    this.assets.set(asset.id, normalizeAsset(asset));
  }

  async getHash(sha256: string): Promise<HashRecord | null> {
    return this.hashes.get(sha256) ?? null;
  }

  async putHashLock(sha256: string, assetId: string): Promise<"created" | "exists"> {
    if (this.hashes.has(sha256)) return "exists";
    this.hashes.set(sha256, { sha256, assetId });
    return "created";
  }

  async setHash(sha256: string, assetId: string): Promise<void> {
    this.hashes.set(sha256, { sha256, assetId });
  }

  async getPerceptualHash(perceptualHash: string): Promise<HashRecord | null> {
    return this.perceptualHashes.get(perceptualHash) ?? null;
  }

  async putPerceptualHashLock(perceptualHash: string, assetId: string): Promise<"created" | "exists"> {
    if (this.perceptualHashes.has(perceptualHash)) return "exists";
    this.perceptualHashes.set(perceptualHash, { sha256: perceptualHash, assetId });
    return "created";
  }

  async setPerceptualHash(perceptualHash: string, assetId: string): Promise<void> {
    this.perceptualHashes.set(perceptualHash, { sha256: perceptualHash, assetId });
  }

  async listDuplicates(canonicalId: string): Promise<Asset[]> {
    return [...this.assets.values()]
      .map((asset) => normalizeAsset(asset))
      .filter((asset) => asset.duplicateOf === canonicalId || (asset.canonicalId === canonicalId && asset.id !== canonicalId))
      .sort((a, b) => a.uploadedAt.localeCompare(b.uploadedAt) || a.id.localeCompare(b.id));
  }

  async list(query: ListQuery): Promise<ListResult> {
    const items = [...this.assets.values()].map((asset) => normalizeAsset(asset)).filter((asset) => assetMatchesList(asset, query));
    return pageItems(items, query);
  }

  async listTrash(cursor?: Record<string, unknown>, limit?: number): Promise<ListResult> {
    const items = [...this.assets.values()]
      .map((asset) => normalizeAsset(asset))
      .filter((asset) => Boolean(asset.deletedAt))
      .sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)) || b.id.localeCompare(a.id));
    return pageItems(items, {
      sort: "uploaded",
      order: "desc",
      scope: "TRASH",
      cursor,
      limit,
    });
  }

  async softDelete(id: string, deletedAt: string): Promise<Asset | null> {
    const asset = this.assets.get(id);
    if (!asset || asset.deletedAt) return asset ? normalizeAsset(asset) : null;
    const updated = normalizeAsset({ ...asset, deletedAt });
    this.assets.set(id, updated);
    return updated;
  }

  async restore(id: string): Promise<Asset | null> {
    const asset = this.assets.get(id);
    if (!asset) return null;
    const updated = normalizeAsset({ ...asset, deletedAt: null });
    this.assets.set(id, updated);
    return updated;
  }

  async purge(asset: Asset): Promise<void> {
    if (this.hashes.get(asset.sha256)?.assetId === asset.id) this.hashes.delete(asset.sha256);
    const perceptual = asset.perceptualHash;
    if (perceptual && this.perceptualHashes.get(perceptual)?.assetId === asset.id) this.perceptualHashes.delete(perceptual);
    this.assets.delete(asset.id);
  }

  async setFavorite(id: string, favorite: boolean): Promise<Asset | null> {
    const asset = this.assets.get(id);
    if (!asset) return null;
    const updated = normalizeAsset({ ...asset, favorite });
    this.assets.set(id, updated);
    return updated;
  }

  async setFolder(id: string, folderId: string): Promise<Asset | null> {
    const asset = this.assets.get(id);
    if (!asset) return null;
    const updated = normalizeAsset({ ...asset, folderId });
    this.assets.set(id, updated);
    return updated;
  }

  async listFolders(): Promise<Folder[]> {
    return [...this.folders.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  async putFolder(folder: Folder): Promise<void> {
    this.folders.set(folder.id, { ...folder });
  }

  async getFolder(id: string): Promise<Folder | null> {
    return this.folders.get(id) ?? null;
  }

  async putUpload(session: Record<string, unknown>): Promise<void> {
    this.uploads.set(String(session.id), session);
  }

  async getUpload(id: string): Promise<Record<string, unknown> | null> {
    return this.uploads.get(id) ?? null;
  }

  async deleteUpload(id: string): Promise<void> {
    this.uploads.delete(id);
  }

  async ensureUnfiledFolder(): Promise<void> {
    if (!this.folders.has("UNFILED")) {
      this.folders.set("UNFILED", { id: "UNFILED", name: "Unfiled" });
    }
  }
}
