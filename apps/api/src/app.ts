import { randomUUID } from "node:crypto";
import {
  PAGE_SIZE,
  decodeCursor,
  derivedKeys,
  encodeCursor,
  extensionOf,
  mediaTypeFromContent,
  originalKey,
  type Asset,
  type AssetType,
  type AssetView,
  type TimelineSort,
  type SortOrder,
} from "@photovault/shared";
import type { Catalog } from "./catalog.js";
import { newAsset } from "./catalog.js";
import { cookieHeaders, clearCookieHeaders, signMediaCookies, type SignedCookieSet } from "./cookies.js";
import { partCount, type CompletedPart, type ObjectStore } from "./s3.js";

export interface AppConfig {
  mediaBaseUrl: string;
  cookieDomain: string;
  keyPairId: string;
  privateKeyPem: string;
}

export interface HttpRequest {
  method: string;
  path: string;
  query: Record<string, string | undefined>;
  body: unknown;
  cookies?: Record<string, string>;
}

export interface HttpResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  cookies?: string[];
}

export class VaultApp {
  constructor(
    private readonly catalog: Catalog,
    private readonly store: ObjectStore,
    private readonly config: AppConfig,
  ) {}

  async handle(req: HttpRequest): Promise<HttpResponse> {
    await this.catalog.ensureUnfiledFolder();
    const path = req.path.replace(/\/+$/, "") || "/";

    if (req.method === "GET" && (path === "/health" || path === "/api/health")) {
      return { status: 200, body: { ok: true } };
    }

    if (req.method === "POST" && path.endsWith("/uploads/check-hash")) {
      return this.checkHash(req.body);
    }
    if (req.method === "POST" && /\/uploads$/.test(path)) {
      return this.startUpload(req.body);
    }
    const complete = path.match(/\/uploads\/([^/]+)\/complete$/);
    if (req.method === "POST" && complete) return this.completeUpload(complete[1], req.body);
    const parts = path.match(/\/uploads\/([^/]+)\/parts$/);
    if (req.method === "POST" && parts) return this.resumeParts(parts[1]);
    const abort = path.match(/\/uploads\/([^/]+)\/abort$/);
    if (req.method === "POST" && abort) return this.abortUpload(abort[1]);

    if (req.method === "GET" && /\/assets$/.test(path)) return this.listAssets(req.query);
    const assetGet = path.match(/\/assets\/([^/]+)$/);
    if (req.method === "GET" && assetGet) return this.getAsset(assetGet[1]);
    const del = path.match(/\/assets\/([^/]+)\/delete$/);
    if (req.method === "POST" && del) return this.deleteAsset(del[1]);
    const restore = path.match(/\/assets\/([^/]+)\/restore$/);
    if (req.method === "POST" && restore) return this.restoreAsset(restore[1]);
    if (req.method === "GET" && path.endsWith("/trash")) return this.listTrash(req.query);

    if (req.method === "POST" && path.endsWith("/session/media-cookies")) return this.mediaCookies();
    if (req.method === "POST" && path.endsWith("/session/logout")) return this.logout();

    return { status: 404, body: { error: "Not found" } };
  }

  private async checkHash(body: unknown): Promise<HttpResponse> {
    const sha256 = String((body as { sha256?: string })?.sha256 ?? "").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sha256)) return { status: 400, body: { error: "sha256 required" } };
    const existing = await this.catalog.getHash(sha256);
    if (!existing) return { status: 200, body: { exists: false } };
    const asset = await this.catalog.getAsset(existing.assetId);
    return { status: 200, body: { exists: true, assetId: existing.assetId, deleted: Boolean(asset?.deletedAt) } };
  }

  private async startUpload(body: unknown): Promise<HttpResponse> {
    const input = body as {
      sha256?: string;
      fileName?: string;
      contentType?: string;
      byteSize?: number;
    };
    const sha256 = String(input.sha256 ?? "").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sha256)) return { status: 400, body: { error: "sha256 required" } };
    const existing = await this.catalog.getHash(sha256);
    if (existing) return { status: 409, body: { error: "duplicate", assetId: existing.assetId } };

    const fileName = String(input.fileName ?? "upload.bin");
    const contentType = String(input.contentType ?? "application/octet-stream");
    const byteSize = Number(input.byteSize ?? 0);
    if (!byteSize || byteSize < 1) return { status: 400, body: { error: "byteSize required" } };

    const uploadedAt = new Date();
    const assetId = randomUUID();
    const ext = extensionOf(fileName, contentType);
    const key = originalKey(assetId, ext, uploadedAt);
    const type = mediaTypeFromContent(contentType, fileName);
    const { uploadId } = await this.store.createMultipart(key, contentType);
    const sessionId = randomUUID();
    const parts = [];
    const count = partCount(byteSize);
    for (let partNumber = 1; partNumber <= count; partNumber += 1) {
      parts.push({
        partNumber,
        url: await this.store.signPart(key, uploadId, partNumber),
      });
    }

    await this.catalog.putUpload({
      id: sessionId,
      assetId,
      sha256,
      originalKey: key,
      fileName,
      contentType,
      byteSize,
      ext,
      type,
      uploadId,
      uploadedAt: uploadedAt.toISOString(),
      ttl: Math.floor(Date.now() / 1000) + 7 * 24 * 3600,
    });

    return {
      status: 200,
      body: { uploadId: sessionId, assetId, originalKey: key, partSize: 8 * 1024 * 1024, parts },
    };
  }

  private async completeUpload(sessionId: string, body: unknown): Promise<HttpResponse> {
    const session = await this.catalog.getUpload(sessionId);
    if (!session) return { status: 404, body: { error: "upload not found" } };
    const sha256 = String(session.sha256);
    const existing = await this.catalog.getHash(sha256);
    if (existing) {
      await this.store.abortMultipart(String(session.originalKey), String(session.uploadId));
      await this.catalog.deleteUpload(sessionId);
      return { status: 409, body: { error: "duplicate", assetId: existing.assetId } };
    }

    const parts = ((body as { parts?: CompletedPart[] })?.parts ?? []) as CompletedPart[];
    try {
      await this.store.completeMultipart(String(session.originalKey), String(session.uploadId), parts);
    } catch (error) {
      if ((error as { name?: string }).name === "PreconditionFailed") {
        return { status: 409, body: { error: "original already exists" } };
      }
      throw error;
    }

    const lock = await this.catalog.putHashLock(sha256, String(session.assetId));
    if (lock === "exists") {
      return { status: 409, body: { error: "duplicate" } };
    }

    const uploadedAt = String(session.uploadedAt);
    const asset = newAsset({
      id: String(session.assetId),
      type: session.type as AssetType,
      originalKey: String(session.originalKey),
      sha256,
      capturedAt: uploadedAt,
      uploadedAt,
      byteSize: Number(session.byteSize),
      fileName: String(session.fileName),
      contentType: String(session.contentType),
      ext: String(session.ext),
    });
    await this.catalog.putAsset(asset);
    await this.catalog.deleteUpload(sessionId);
    return { status: 200, body: { asset: this.toView(asset) } };
  }

  private async resumeParts(sessionId: string): Promise<HttpResponse> {
    const session = await this.catalog.getUpload(sessionId);
    if (!session) return { status: 404, body: { error: "upload not found" } };
    const uploaded = await this.store.listParts(String(session.originalKey), String(session.uploadId));
    const done = new Set(uploaded.map((part) => part.partNumber));
    const count = partCount(Number(session.byteSize));
    const missing = [];
    for (let partNumber = 1; partNumber <= count; partNumber += 1) {
      if (!done.has(partNumber)) {
        missing.push({
          partNumber,
          url: await this.store.signPart(String(session.originalKey), String(session.uploadId), partNumber),
        });
      }
    }
    return { status: 200, body: { uploaded, missing } };
  }

  private async abortUpload(sessionId: string): Promise<HttpResponse> {
    const session = await this.catalog.getUpload(sessionId);
    if (!session) return { status: 404, body: { error: "upload not found" } };
    await this.store.abortMultipart(String(session.originalKey), String(session.uploadId));
    await this.catalog.deleteUpload(sessionId);
    return { status: 200, body: { ok: true } };
  }

  private async listAssets(query: Record<string, string | undefined>): Promise<HttpResponse> {
    const sort = (query.sort === "uploaded" ? "uploaded" : "captured") as TimelineSort;
    const order = query.order === "asc" ? "asc" : "desc";
    const type = query.type === "photo" || query.type === "video" ? query.type : "";
    const result = await this.catalog.list({
      sort,
      order: order as SortOrder,
      type,
      scope: "LIVE",
      cursor: decodeCursor(query.cursor),
      limit: PAGE_SIZE,
    });
    return {
      status: 200,
      body: {
        items: result.items.map((asset) => this.toView(asset)),
        cursor: encodeCursor(result.lastKey),
      },
    };
  }

  private async getAsset(id: string): Promise<HttpResponse> {
    const asset = await this.catalog.getAsset(id);
    if (!asset) return { status: 404, body: { error: "not found" } };
    const view = this.toView(asset);
    view.originalUrl = await this.store.presignGet(asset.originalKey, 60);
    return { status: 200, body: { asset: view } };
  }

  private async deleteAsset(id: string): Promise<HttpResponse> {
    const asset = await this.catalog.softDelete(id, new Date().toISOString());
    if (!asset) return { status: 404, body: { error: "not found" } };
    return { status: 200, body: { asset: this.toView(asset) } };
  }

  private async restoreAsset(id: string): Promise<HttpResponse> {
    const asset = await this.catalog.restore(id);
    if (!asset) return { status: 404, body: { error: "not found" } };
    return { status: 200, body: { asset: this.toView(asset) } };
  }

  private async listTrash(query: Record<string, string | undefined>): Promise<HttpResponse> {
    const result = await this.catalog.listTrash(decodeCursor(query.cursor), PAGE_SIZE);
    return {
      status: 200,
      body: {
        items: result.items.map((asset) => this.toView(asset)),
        cursor: encodeCursor(result.lastKey),
      },
    };
  }

  private mediaCookies(): HttpResponse {
    if (!this.config.privateKeyPem || !this.config.cookieDomain) {
      return { status: 200, body: { ok: true, local: true } };
    }
    const signed: SignedCookieSet = signMediaCookies({
      domain: this.config.cookieDomain,
      keyPairId: this.config.keyPairId,
      privateKeyPem: this.config.privateKeyPem,
    });
    return {
      status: 200,
      body: { ok: true, expiresAt: signed.expiresAt },
      cookies: cookieHeaders(signed, this.config.cookieDomain),
    };
  }

  private logout(): HttpResponse {
    return {
      status: 200,
      body: { ok: true },
      cookies: this.config.cookieDomain ? clearCookieHeaders(this.config.cookieDomain) : [],
    };
  }

  toView(asset: Asset): AssetView {
    const keys = derivedKeys(asset.id);
    const ready = asset.status === "ready";
    const base = this.config.mediaBaseUrl.replace(/\/+$/, "");
    return {
      ...asset,
      thumbUrl: ready ? `${base}/${keys.thumb}` : null,
      previewUrl: ready && asset.type === "photo" ? `${base}/${keys.preview}` : null,
      proxyUrl: ready && asset.type === "video" ? `${base}/${keys.proxy}` : null,
      posterUrl: ready && asset.type === "video" ? `${base}/${keys.poster}` : null,
    };
  }
}
