import type { Asset } from "@photovault/shared";
import {
  type Catalog,
  type HashRecord,
  type ListQuery,
  type ListResult,
  pageItems,
} from "./catalog.js";

export class MemoryCatalog implements Catalog {
  assets = new Map<string, Asset>();
  hashes = new Map<string, HashRecord>();
  uploads = new Map<string, Record<string, unknown>>();
  folders = new Set<string>();

  async getAsset(id: string): Promise<Asset | null> {
    return this.assets.get(id) ?? null;
  }

  async putAsset(asset: Asset): Promise<void> {
    this.assets.set(asset.id, { ...asset });
  }

  async getHash(sha256: string): Promise<HashRecord | null> {
    return this.hashes.get(sha256) ?? null;
  }

  async putHashLock(sha256: string, assetId: string): Promise<"created" | "exists"> {
    if (this.hashes.has(sha256)) return "exists";
    this.hashes.set(sha256, { sha256, assetId });
    return "created";
  }

  async list(query: ListQuery): Promise<ListResult> {
    const items = [...this.assets.values()].filter((asset) => {
      const inScope = query.scope === "TRASH" ? Boolean(asset.deletedAt) : !asset.deletedAt;
      const typeOk = !query.type || asset.type === query.type;
      return inScope && typeOk;
    });
    return pageItems(items, query);
  }

  async listTrash(cursor?: Record<string, unknown>, limit?: number): Promise<ListResult> {
    const items = [...this.assets.values()]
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
    if (!asset || asset.deletedAt) return asset ?? null;
    const updated = { ...asset, deletedAt };
    this.assets.set(id, updated);
    return updated;
  }

  async restore(id: string): Promise<Asset | null> {
    const asset = this.assets.get(id);
    if (!asset) return null;
    const updated = { ...asset, deletedAt: null };
    this.assets.set(id, updated);
    return updated;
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
    this.folders.add("UNFILED");
  }
}
