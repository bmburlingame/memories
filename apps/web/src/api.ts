import type { AssetView, Folder, Person, TimelinePage } from "@photovault/shared";
import { config } from "./config";
import { getToken, renewToken, signOut } from "./auth";

const MEDIA_COOKIES = "/session/media-cookies";

async function request<T>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  const token = getToken();
  if (token && token !== "local") headers.set("authorization", `Bearer ${token}`);
  const response = await fetch(`${config.apiBase}${path}`, { ...init, headers, credentials: "include" });
  const body = await response.json().catch(() => ({}));
  if (response.status === 401 && token && !retried) {
    // Another request may have renewed the token while this one was in flight.
    const renewed = getToken() !== token ? getToken() : await renewToken();
    if (renewed) {
      // The cookies that load photos expire on the same schedule.
      if (path !== MEDIA_COOKIES) await request(MEDIA_COOKIES, { method: "POST", body: "{}" }, true).catch(() => undefined);
      return request<T>(path, init, true);
    }
    if (config.authMode === "cognito") {
      signOut();
      window.location.replace("/signin?expired=1");
    }
  }
  if (!response.ok) {
    const error = new Error(body.error ?? `Request failed (${response.status})`) as Error & { status: number; body: unknown };
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return body as T;
}

export interface DuplicateGroup {
  canonical: AssetView;
  duplicates: AssetView[];
  hasDuplicates: boolean;
  duplicateCount: number;
}

const ALBUMS_UNAVAILABLE = "Albums are unavailable until the vault API is updated.";

export const api = {
  checkHash: (sha256: string) => request<{ exists: boolean; assetId?: string }>("/uploads/check-hash", { method: "POST", body: JSON.stringify({ sha256 }) }),
  startUpload: (payload: { sha256: string; fileName: string; contentType: string; byteSize: number }) =>
    request<{ uploadId: string; assetId: string; partSize: number; parts: { partNumber: number; url: string }[] }>("/uploads", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  completeUpload: (id: string, parts: { partNumber: number; etag: string }[]) =>
    request<{ asset: AssetView; duplicate?: boolean }>(`/uploads/${id}/complete`, { method: "POST", body: JSON.stringify({ parts }) }),
  resumeParts: (id: string) =>
    request<{ uploaded: { partNumber: number; etag: string }[]; missing: { partNumber: number; url: string }[] }>(`/uploads/${id}/parts`, {
      method: "POST",
      body: "{}",
    }),
  listAssets: (params: URLSearchParams) => request<TimelinePage>(`/assets?${params.toString()}`),
  getAsset: (id: string) => request<{ asset: AssetView }>(`/assets/${id}`),
  deleteAsset: (id: string) => request<{ asset: AssetView }>(`/assets/${id}/delete`, { method: "POST", body: "{}" }),
  restoreAsset: (id: string) => request<{ asset: AssetView }>(`/assets/${id}/restore`, { method: "POST", body: "{}" }),
  purgeAsset: (id: string) => request<{ ok: boolean }>(`/assets/${id}/purge`, { method: "POST", body: "{}" }),
  duplicates: (id: string) => request<DuplicateGroup>(`/assets/${id}/duplicates`),
  setFavorite: async (id: string, favorite: boolean) => {
    const body = await request<{ asset?: AssetView }>(`/assets/${id}/favorite`, { method: "POST", body: JSON.stringify({ favorite }) });
    if (!body.asset) throw new Error("Favorites are unavailable until the vault API is updated.");
    return { asset: body.asset };
  },
  listPeople: () => request<{ people: Person[] }>("/people"),
  renamePerson: (id: string, name: string) => request<{ person: Person }>(`/people/${id}`, { method: "POST", body: JSON.stringify({ name }) }),
  reassignFace: (id: string, name: string) => request<{ person: Person }>(`/faces/${id}/person`, { method: "POST", body: JSON.stringify({ name }) }),
  listFolders: async () => {
    const body = await request<{ folders?: Folder[] }>("/folders");
    if (!Array.isArray(body.folders)) throw new Error(ALBUMS_UNAVAILABLE);
    return { folders: body.folders };
  },
  createFolder: async (name: string) => {
    const body = await request<{ folder?: Folder }>("/folders", { method: "POST", body: JSON.stringify({ name }) });
    if (!body.folder?.id) throw new Error(ALBUMS_UNAVAILABLE);
    return { folder: body.folder };
  },
  setFolder: async (id: string, folderId: string) => {
    const body = await request<{ asset?: AssetView }>(`/assets/${id}/folder`, { method: "POST", body: JSON.stringify({ folderId }) });
    if (!body.asset) throw new Error(ALBUMS_UNAVAILABLE);
    return { asset: body.asset };
  },
  trash: (cursor?: string) => request<TimelinePage>(`/trash${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`),
  mediaCookies: () => request<{ ok: boolean }>(MEDIA_COOKIES, { method: "POST", body: "{}" }),
  logout: () => request<{ ok: boolean }>("/session/logout", { method: "POST", body: "{}" }),
};
