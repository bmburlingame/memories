import type { AssetView, DeviceUpload, Folder, Person, TimelinePage } from "./types";
import { config } from "./config";
import { getToken, refreshSession } from "./auth";

let onUnauthorized: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null) {
  onUnauthorized = handler;
}

async function request<T>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  const token = await getToken();
  if (token) headers.set("authorization", `Bearer ${token}`);
  const response = await fetch(`${config.apiBase}${path}`, { ...init, headers });
  const body = await response.json().catch(() => ({}));
  if (response.status === 401 && !retried) {
    const next = await refreshSession();
    if (next) return request<T>(path, init, true);
    onUnauthorized?.();
  }
  if (!response.ok) {
    const error = new Error((body as { error?: string }).error ?? `Request failed (${response.status})`) as Error & { status: number };
    error.status = response.status;
    throw error;
  }
  return body as T;
}

export const api = {
  checkHash: (sha256: string) =>
    request<{ exists: boolean; assetId?: string }>("/uploads/check-hash", {
      method: "POST",
      body: JSON.stringify({ sha256 }),
    }),
  startUpload: (payload: { sha256: string; fileName: string; contentType: string; byteSize: number; device?: { id: string; fileName: string; takenAt: number } }) =>
    request<{ uploadId: string; assetId: string; partSize: number; parts: { partNumber: number; url: string }[] }>("/uploads", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  completeUpload: (id: string, parts: { partNumber: number; etag: string }[]) =>
    request<{ asset: AssetView; duplicate?: boolean }>(`/uploads/${id}/complete`, {
      method: "POST",
      body: JSON.stringify({ parts }),
    }),
  deviceUploads: (id: string) => request<{ uploads: DeviceUpload[] }>(`/devices/${id}/uploads`),
  listAssets: (params: URLSearchParams) => request<TimelinePage>(`/assets?${params.toString()}`),
  getAsset: (id: string) => request<{ asset: AssetView }>(`/assets/${id}`),
  deleteAsset: (id: string) => request<{ asset: AssetView }>(`/assets/${id}/delete`, { method: "POST", body: "{}" }),
  restoreAsset: (id: string) => request<{ asset: AssetView }>(`/assets/${id}/restore`, { method: "POST", body: "{}" }),
  setFavorite: async (id: string, favorite: boolean) => {
    const body = await request<{ asset?: AssetView }>(`/assets/${id}/favorite`, {
      method: "POST",
      body: JSON.stringify({ favorite }),
    });
    if (!body.asset) throw new Error("Favorites are unavailable until the vault API is updated.");
    return { asset: body.asset };
  },
  listFolders: async () => {
    const body = await request<{ folders?: Folder[] }>("/folders");
    if (!Array.isArray(body.folders)) {
      throw new Error("Albums are unavailable until the vault API is updated.");
    }
    return { folders: body.folders };
  },
  createFolder: async (name: string) => {
    const body = await request<{ folder?: Folder }>("/folders", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
    if (!body.folder?.id) {
      throw new Error("Albums are unavailable until the vault API is updated.");
    }
    return { folder: body.folder };
  },
  setFolder: async (id: string, folderId: string) => {
    const body = await request<{ asset?: AssetView }>(`/assets/${id}/folder`, {
      method: "POST",
      body: JSON.stringify({ folderId }),
    });
    if (!body.asset) throw new Error("Albums are unavailable until the vault API is updated.");
    return { asset: body.asset };
  },
  listPeople: () => request<{ people: Person[] }>("/people"),
  // Using a name that already exists combines the two, so the returned person can differ.
  renamePerson: (id: string, name: string) =>
    request<{ person: Person }>(`/people/${id}`, { method: "POST", body: JSON.stringify({ name }) }),
  reassignFace: (id: string, name: string) =>
    request<{ person: Person }>(`/faces/${id}/person`, { method: "POST", body: JSON.stringify({ name }) }),
};
