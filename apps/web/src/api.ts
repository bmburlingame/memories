import type { AssetView, TimelinePage } from "@photovault/shared";
import { config } from "./config";
import { getToken } from "./auth";

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  const token = getToken();
  if (token && token !== "local") headers.set("authorization", `Bearer ${token}`);
  const response = await fetch(`${config.apiBase}${path}`, { ...init, headers, credentials: "include" });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error ?? `Request failed (${response.status})`) as Error & { status: number; body: unknown };
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return body as T;
}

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
  trash: (cursor?: string) => request<TimelinePage>(`/trash${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`),
  mediaCookies: () => request<{ ok: boolean }>("/session/media-cookies", { method: "POST", body: "{}" }),
  logout: () => request<{ ok: boolean }>("/session/logout", { method: "POST", body: "{}" }),
};
