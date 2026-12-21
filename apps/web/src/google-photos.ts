export const GOOGLE_PHOTOS_SCOPE = "https://www.googleapis.com/auth/photospicker.mediaitems.readonly";
export const GOOGLE_PHOTOS_TOKEN_KEY = "photovault.google.photos.token";
export const GOOGLE_PHOTOS_SESSION_KEY = "photovault.google.photos.session";
export const PICKER_API_BASE = "https://photospicker.googleapis.com/v1";

export interface GooglePhotosToken {
  accessToken: string;
  expiresAt: number;
}

export interface PickerSessionState {
  sessionId: string;
  pickerUri: string;
  startedAt: number;
}

export interface PickedMediaItem {
  id: string;
  type?: "PHOTO" | "VIDEO" | "TYPE_UNSPECIFIED" | string;
  mediaFile?: {
    baseUrl?: string;
    mimeType?: string;
    filename?: string;
    mediaFileMetadata?: {
      videoMetadata?: { processingStatus?: string };
    };
  };
}

export interface QueueDraft {
  name: string;
  type: string;
  size: number;
}

export function googlePhotosConfigured(clientId: string | undefined): boolean {
  return Boolean(clientId && clientId.trim());
}

export function parseGoogleDurationSeconds(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const match = value.trim().match(/^(\d+(?:\.\d+)?)s$/);
  if (!match) return fallback;
  return Number(match[1]);
}

export function pickerLaunchUri(pickerUri: string, autoclose = true): string {
  if (!pickerUri) return pickerUri;
  if (!autoclose) return pickerUri;
  return pickerUri.endsWith("/autoclose") ? pickerUri : `${pickerUri.replace(/\/+$/, "")}/autoclose`;
}

export function downloadUrlForPickedMedia(item: PickedMediaItem): string | null {
  const baseUrl = item.mediaFile?.baseUrl;
  if (!baseUrl) return null;
  const mime = item.mediaFile?.mimeType ?? "";
  const video = item.type === "VIDEO" || mime.startsWith("video/");
  return `${baseUrl}${video ? "=dv" : "=d"}`;
}

export function queueDraftFromPickedMedia(item: PickedMediaItem, blobSize = 0): QueueDraft {
  const mime = item.mediaFile?.mimeType || (item.type === "VIDEO" ? "video/mp4" : "image/jpeg");
  const fallback = item.type === "VIDEO" || mime.startsWith("video/") ? "google-photos-video.mp4" : "google-photos-photo.jpg";
  return {
    name: item.mediaFile?.filename || fallback,
    type: mime,
    size: blobSize,
  };
}

export function fileFromPickerDownload(item: PickedMediaItem, blob: Blob): File {
  const draft = queueDraftFromPickedMedia(item, blob.size);
  return new File([blob], draft.name, { type: blob.type || draft.type });
}

export function videoNeedsProcessingWait(item: PickedMediaItem): boolean {
  const mime = item.mediaFile?.mimeType ?? "";
  const video = item.type === "VIDEO" || mime.startsWith("video/");
  if (!video) return false;
  const status = item.mediaFile?.mediaFileMetadata?.videoMetadata?.processingStatus;
  return Boolean(status && status !== "READY");
}

export function parseOAuthRedirect(url: string): { accessToken?: string; error?: string; state?: string; expiresIn?: number } {
  const parsed = new URL(url, "http://localhost");
  const hash = new URLSearchParams(parsed.hash.replace(/^#/, ""));
  const query = parsed.searchParams;
  const accessToken = hash.get("access_token") ?? query.get("access_token") ?? undefined;
  const error = hash.get("error") ?? query.get("error") ?? undefined;
  const state = hash.get("state") ?? query.get("state") ?? undefined;
  const expiresRaw = hash.get("expires_in") ?? query.get("expires_in");
  return {
    accessToken: accessToken || undefined,
    error: error || undefined,
    state: state || undefined,
    expiresIn: expiresRaw ? Number(expiresRaw) : undefined,
  };
}

export function isAllowedGoogleMediaUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return false;
    return url.hostname === "googleusercontent.com" || url.hostname.endsWith(".googleusercontent.com");
  } catch {
    return false;
  }
}

export function readStoredToken(storage: Pick<Storage, "getItem">, now = Date.now()): GooglePhotosToken | null {
  const raw = storage.getItem(GOOGLE_PHOTOS_TOKEN_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as GooglePhotosToken;
    if (!parsed.accessToken || parsed.expiresAt <= now + 15_000) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function storeToken(storage: Pick<Storage, "setItem">, accessToken: string, expiresIn = 3600, now = Date.now()): GooglePhotosToken {
  const token = { accessToken, expiresAt: now + expiresIn * 1000 };
  storage.setItem(GOOGLE_PHOTOS_TOKEN_KEY, JSON.stringify(token));
  return token;
}

async function pickerFetch<T>(path: string, accessToken: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${PICKER_API_BASE}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = (body as { error?: { message?: string } }).error?.message ?? `Google Photos request failed (${response.status})`;
    throw new Error(message);
  }
  return body as T;
}

export async function createPickerSession(accessToken: string): Promise<{
  id: string;
  pickerUri: string;
  pollingConfig?: { pollInterval?: string; timeoutIn?: string };
}> {
  return pickerFetch("/sessions", accessToken, {
    method: "POST",
    body: JSON.stringify({ pickingConfig: { maxItemCount: "2000" } }),
  });
}

export async function getPickerSession(accessToken: string, sessionId: string): Promise<{
  id: string;
  mediaItemsSet?: boolean;
  pickerUri?: string;
  pollingConfig?: { pollInterval?: string; timeoutIn?: string };
}> {
  return pickerFetch(`/sessions/${encodeURIComponent(sessionId)}`, accessToken);
}

export async function deletePickerSession(accessToken: string, sessionId: string): Promise<void> {
  await pickerFetch(`/sessions/${encodeURIComponent(sessionId)}`, accessToken, { method: "DELETE" }).catch(() => undefined);
}

export async function listPickedMedia(accessToken: string, sessionId: string): Promise<PickedMediaItem[]> {
  const items: PickedMediaItem[] = [];
  let pageToken = "";
  do {
    const params = new URLSearchParams({ sessionId, pageSize: "100" });
    if (pageToken) params.set("pageToken", pageToken);
    const page = await pickerFetch<{ mediaItems?: PickedMediaItem[]; nextPageToken?: string }>(`/mediaItems?${params}`, accessToken);
    items.push(...(page.mediaItems ?? []));
    pageToken = page.nextPageToken ?? "";
  } while (pageToken);
  return items;
}

export async function downloadPickedMedia(
  item: PickedMediaItem,
  accessToken: string,
  proxyDownload: (url: string, accessToken: string) => Promise<Blob>,
): Promise<File> {
  const url = downloadUrlForPickedMedia(item);
  if (!url) throw new Error("Google Photos did not return a download URL");
  if (!isAllowedGoogleMediaUrl(url)) throw new Error("Unexpected Google Photos media URL");

  try {
    const direct = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
    if (direct.ok) return fileFromPickerDownload(item, await direct.blob());
  } catch {
    // Browser CORS blocks googleusercontent; fall through to the app proxy.
  }

  const blob = await proxyDownload(url, accessToken);
  return fileFromPickerDownload(item, blob);
}
