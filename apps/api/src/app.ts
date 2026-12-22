import { randomUUID } from "node:crypto";
import {
  MemoryRows,
  PAGE_SIZE,
  PeopleStore,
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
import { DeviceUploads, isDeviceId, parseDeviceFile, type DeviceFile } from "./device-uploads.js";
import { attachExactDuplicate, promoteDuplicateIfNeeded, rejoinDuplicateGroup } from "./duplicates.js";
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

/** A photo this new may still be going through the scanner, which would write it back after it was erased. */
const SCAN_WINDOW_MS = 60 * 60 * 1000;

function isBeingScanned(asset: Asset): boolean {
  return (asset.status === "processing" || asset.enrichStatus === "pending")
    && Date.now() - Date.parse(asset.uploadedAt) < SCAN_WINDOW_MS;
}

function nameFrom(body: unknown): string {
  return String((body as { name?: string })?.name ?? "").trim().slice(0, 100);
}

export class VaultApp {
  constructor(
    private readonly catalog: Catalog,
    private readonly store: ObjectStore,
    private readonly config: AppConfig,
    private readonly people = new PeopleStore(new MemoryRows()),
    /** Erases face signatures held by the recognition service. */
    private readonly eraseFaces: (faceIds: string[]) => Promise<void> = async () => undefined,
    private readonly deviceUploads = new DeviceUploads(new MemoryRows()),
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
    const duplicates = path.match(/\/assets\/([^/]+)\/duplicates$/);
    if (req.method === "GET" && duplicates) return this.getDuplicates(duplicates[1]);
    const assetGet = path.match(/\/assets\/([^/]+)$/);
    if (req.method === "GET" && assetGet) return this.getAsset(assetGet[1]);
    const del = path.match(/\/assets\/([^/]+)\/delete$/);
    if (req.method === "POST" && del) return this.deleteAsset(del[1]);
    const restore = path.match(/\/assets\/([^/]+)\/restore$/);
    if (req.method === "POST" && restore) return this.restoreAsset(restore[1]);
    const purge = path.match(/\/assets\/([^/]+)\/purge$/);
    if (req.method === "POST" && purge) return this.purgeAsset(purge[1]);
    const favorite = path.match(/\/assets\/([^/]+)\/favorite$/);
    if (req.method === "POST" && favorite) return this.setFavorite(favorite[1], req.body);
    const folderMove = path.match(/\/assets\/([^/]+)\/folder$/);
    if (req.method === "POST" && folderMove) return this.setFolder(folderMove[1], req.body);
    const device = path.match(/\/devices\/([^/]+)\/uploads$/);
    if (req.method === "GET" && device) return this.listDeviceUploads(device[1]);
    if (req.method === "GET" && path.endsWith("/people")) return { status: 200, body: { people: await this.people.listPeople() } };
    const person = path.match(/\/people\/([^/]+)$/);
    if (req.method === "POST" && person) return this.namePerson(person[1], req.body);
    const face = path.match(/\/faces\/([^/]+)\/person$/);
    if (req.method === "POST" && face) return this.reassignFace(face[1], req.body);
    if (req.method === "GET" && path.endsWith("/folders")) return this.listFolders();
    if (req.method === "POST" && path.endsWith("/folders")) return this.createFolder(req.body);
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
      device?: unknown;
    };
    const sha256 = String(input.sha256 ?? "").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sha256)) return { status: 400, body: { error: "sha256 required" } };
    const fileName = String(input.fileName ?? "upload.bin");
    const contentType = String(input.contentType ?? "application/octet-stream");
    const byteSize = Number(input.byteSize ?? 0);
    if (!byteSize || byteSize < 1) return { status: 400, body: { error: "byteSize required" } };
    const device = parseDeviceFile(input.device);
    const repeat = await this.refuseRepeat(sha256, device);
    if (repeat) return repeat;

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
      device,
      uploadedAt: uploadedAt.toISOString(),
      ttl: Math.floor(Date.now() / 1000) + 7 * 24 * 3600,
    });

    return {
      status: 200,
      body: { uploadId: sessionId, assetId, originalKey: key, partSize: 8 * 1024 * 1024, parts },
    };
  }

  /** Turns away a file the vault already holds, before any of it is sent. */
  private async refuseRepeat(sha256: string, device: DeviceFile | null): Promise<HttpResponse | null> {
    const known = await this.catalog.getHash(sha256);
    const existing = known ? await this.catalog.getAsset(known.assetId) : null;
    if (!existing) return null;
    if (device) await this.deviceUploads.record(device, existing.id);
    const inTrash = Boolean(existing.deletedAt);
    const error = inTrash ? "Already in Trash. Restore it from Trash on the web app." : "Already in your vault.";
    return { status: 409, body: { error, duplicate: true, inTrash, assetId: existing.id } };
  }

  private async listDeviceUploads(id: string): Promise<HttpResponse> {
    if (!isDeviceId(id)) return { status: 400, body: { error: "invalid device" } };
    return { status: 200, body: { uploads: await this.deviceUploads.list(id) } };
  }

  private async completeUpload(sessionId: string, body: unknown): Promise<HttpResponse> {
    const session = await this.catalog.getUpload(sessionId);
    if (!session) return { status: 404, body: { error: "upload not found" } };
    const sha256 = String(session.sha256);
    const parts = ((body as { parts?: CompletedPart[] })?.parts ?? []) as CompletedPart[];
    try {
      await this.store.completeMultipart(String(session.originalKey), String(session.uploadId), parts);
    } catch (error) {
      if ((error as { name?: string }).name === "PreconditionFailed") {
        return { status: 409, body: { error: "original already exists" } };
      }
      throw error;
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
    const stored = await attachExactDuplicate(this.catalog, asset);
    if (session.device) await this.deviceUploads.record(session.device as DeviceFile, stored.id);
    await this.catalog.deleteUpload(sessionId);
    return { status: 200, body: { asset: this.toView(stored), duplicate: Boolean(stored.duplicateOf) } };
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
    const favorite = query.favorite === "true" || query.favorite === "1";
    const folderId = query.folderId?.trim() || undefined;
    const includeDuplicates = query.includeDuplicates === "true" || query.includeDuplicates === "1";
    const result = await this.catalog.list({
      sort,
      order: order as SortOrder,
      type,
      scope: "LIVE",
      cursor: decodeCursor(query.cursor),
      limit: PAGE_SIZE,
      favorite,
      folderId,
      query: query.q,
      includeDuplicates,
    });
    return {
      status: 200,
      body: {
        items: await Promise.all(result.items.map((asset) => this.toSignedView(asset))),
        cursor: encodeCursor(result.lastKey),
      },
    };
  }

  private async getAsset(id: string): Promise<HttpResponse> {
    const asset = await this.catalog.getAsset(id);
    if (!asset) return { status: 404, body: { error: "not found" } };
    const view = await this.toSignedView(asset);
    view.originalUrl = await this.store.presignGet(asset.originalKey, 60);
    return { status: 200, body: { asset: view } };
  }

  private async getDuplicates(id: string): Promise<HttpResponse> {
    const asset = await this.catalog.getAsset(id);
    if (!asset) return { status: 404, body: { error: "not found" } };
    const canonicalId = asset.canonicalId || asset.id;
    const canonical = (await this.catalog.getAsset(canonicalId)) ?? asset;
    const duplicates = await this.catalog.listDuplicates(canonicalId);
    return {
      status: 200,
      body: {
        canonical: await this.toSignedView(canonical),
        duplicates: await Promise.all(duplicates.map((item) => this.toSignedView(item))),
        hasDuplicates: Boolean(canonical.hasDuplicates || duplicates.length),
        duplicateCount: duplicates.filter((item) => !item.deletedAt).length,
      },
    };
  }

  private async deleteAsset(id: string): Promise<HttpResponse> {
    const asset = await this.catalog.softDelete(id, new Date().toISOString());
    if (!asset) return { status: 404, body: { error: "not found" } };
    await promoteDuplicateIfNeeded(this.catalog, asset);
    return { status: 200, body: { asset: this.toView(asset) } };
  }

  private async restoreAsset(id: string): Promise<HttpResponse> {
    const asset = await this.catalog.restore(id);
    if (!asset) return { status: 404, body: { error: "not found" } };
    return { status: 200, body: { asset: this.toView(await rejoinDuplicateGroup(this.catalog, asset)) } };
  }

  /** Permanent, so it only works on items already in Trash. Safe to repeat if it fails part way. */
  private async purgeAsset(id: string): Promise<HttpResponse> {
    const asset = await this.catalog.getAsset(id);
    if (!asset) return { status: 404, body: { error: "not found" } };
    if (!asset.deletedAt) return { status: 409, body: { error: "Move this item to Trash first." } };
    if (isBeingScanned(asset)) return { status: 409, body: { error: "This item is still being scanned. Try again in a few minutes." } };

    // Copies still in the library must not be left pointing at a photo that no longer exists.
    const copies = await this.catalog.listDuplicates(id);
    if (copies.some((copy) => !copy.deletedAt)) await promoteDuplicateIfNeeded(this.catalog, { ...asset, hasDuplicates: true });

    await this.store.purge(asset.id, asset.originalKey);
    const faceIds = (asset.faces ?? []).map((face) => face.id);
    if (faceIds.length) {
      await this.eraseFaces(faceIds);
      await this.people.forgetFaces(faceIds);
    }
    // Deleted for good means the phone may upload it again.
    await this.deviceUploads.forgetAsset(asset.id);
    await this.catalog.purge(asset);
    return { status: 200, body: { ok: true } };
  }

  private async setFavorite(id: string, body: unknown): Promise<HttpResponse> {
    const favorite = Boolean((body as { favorite?: boolean })?.favorite);
    const asset = await this.catalog.setFavorite(id, favorite);
    if (!asset) return { status: 404, body: { error: "not found" } };
    return { status: 200, body: { asset: await this.toSignedView(asset) } };
  }

  private async setFolder(id: string, body: unknown): Promise<HttpResponse> {
    const folderId = String((body as { folderId?: string })?.folderId ?? "").trim();
    if (!folderId) return { status: 400, body: { error: "folderId required" } };
    const folder = await this.catalog.getFolder(folderId);
    if (!folder) return { status: 404, body: { error: "folder not found" } };
    const asset = await this.catalog.setFolder(id, folderId);
    if (!asset) return { status: 404, body: { error: "not found" } };
    return { status: 200, body: { asset: await this.toSignedView(asset) } };
  }

  private async namePerson(id: string, body: unknown): Promise<HttpResponse> {
    const person = await this.people.rename(this.catalog, id, nameFrom(body));
    return person ? { status: 200, body: { person } } : { status: 404, body: { error: "person not found" } };
  }

  private async reassignFace(id: string, body: unknown): Promise<HttpResponse> {
    const person = await this.people.reassignFace(this.catalog, id, nameFrom(body));
    return person ? { status: 200, body: { person } } : { status: 404, body: { error: "face not found" } };
  }

  private async listFolders(): Promise<HttpResponse> {
    const folders = await this.catalog.listFolders();
    return { status: 200, body: { folders } };
  }

  private async createFolder(body: unknown): Promise<HttpResponse> {
    const name = String((body as { name?: string })?.name ?? "").trim();
    if (!name) return { status: 400, body: { error: "name required" } };
    const folder = { id: randomUUID(), name };
    await this.catalog.putFolder(folder);
    return { status: 200, body: { folder } };
  }

  private async listTrash(query: Record<string, string | undefined>): Promise<HttpResponse> {
    const result = await this.catalog.listTrash(decodeCursor(query.cursor), PAGE_SIZE);
    return {
      status: 200,
      body: {
        items: await Promise.all(result.items.map((asset) => this.toSignedView(asset))),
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

  async toSignedView(asset: Asset): Promise<AssetView> {
    const view = this.toView(asset);
    if (asset.status !== "ready") {
      return { ...view, signedThumbUrl: null, signedPreviewUrl: null, signedProxyUrl: null, signedPosterUrl: null };
    }
    const keys = derivedKeys(asset.id);
    const [signedThumbUrl, signedPreviewUrl, signedProxyUrl, signedPosterUrl] = await Promise.all([
      this.store.presignDerivedGet(keys.thumb, 300),
      asset.type === "photo" ? this.store.presignDerivedGet(keys.preview, 300) : Promise.resolve(null),
      asset.type === "video" ? this.store.presignDerivedGet(keys.proxy, 300) : Promise.resolve(null),
      asset.type === "video" ? this.store.presignDerivedGet(keys.poster, 300) : Promise.resolve(null),
    ]);
    return { ...view, signedThumbUrl, signedPreviewUrl, signedProxyUrl, signedPosterUrl };
  }
}
