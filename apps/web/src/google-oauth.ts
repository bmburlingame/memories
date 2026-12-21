import { GOOGLE_PHOTOS_SCOPE, parseOAuthRedirect, storeToken, type GooglePhotosToken } from "./google-photos";

const GIS_SRC = "https://accounts.google.com/gsi/client";

interface TokenClient {
  requestAccessToken: (override?: { prompt?: string }) => void;
}

interface GisOauth {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
    callback: (response: { access_token?: string; expires_in?: number; error?: string; error_description?: string }) => void;
    error_callback?: (error: { type?: string; message?: string }) => void;
  }) => TokenClient;
}

declare global {
  interface Window {
    google?: { accounts?: { oauth2?: GisOauth } };
  }
}

function loadGis(): Promise<GisOauth> {
  if (window.google?.accounts?.oauth2) return Promise.resolve(window.google.accounts.oauth2);
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${GIS_SRC}"]`);
    const script = existing ?? document.createElement("script");
    script.src = GIS_SRC;
    script.async = true;
    script.onload = () => {
      if (window.google?.accounts?.oauth2) resolve(window.google.accounts.oauth2);
      else reject(new Error("Google sign-in failed to load"));
    };
    script.onerror = () => reject(new Error("Google sign-in failed to load"));
    if (!existing) document.head.appendChild(script);
  });
}

export function googleRedirectUri(): string {
  return `${window.location.origin}/upload`;
}

export function startGoogleRedirect(clientId: string): void {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: googleRedirectUri(),
    response_type: "token",
    scope: GOOGLE_PHOTOS_SCOPE,
    include_granted_scopes: "true",
    prompt: "select_account",
    state: "photovault-google-photos",
  });
  window.location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
}

export function consumeGoogleRedirect(): GooglePhotosToken | { error: string } | null {
  const parsed = parseOAuthRedirect(window.location.href);
  if (!parsed.accessToken && !parsed.error) return null;
  window.history.replaceState({}, "", `${window.location.pathname}${window.location.search}`);
  if (parsed.error) return { error: parsed.error };
  if (!parsed.accessToken) return null;
  return storeToken(sessionStorage, parsed.accessToken, parsed.expiresIn ?? 3600);
}

export async function requestGooglePhotosToken(clientId: string): Promise<GooglePhotosToken> {
  try {
    const oauth2 = await loadGis();
    return await new Promise<GooglePhotosToken>((resolve, reject) => {
      const client = oauth2.initTokenClient({
        client_id: clientId,
        scope: GOOGLE_PHOTOS_SCOPE,
        callback: (response) => {
          if (response.error || !response.access_token) {
            reject(new Error(response.error_description || response.error || "Google authorization failed"));
            return;
          }
          resolve(storeToken(sessionStorage, response.access_token, response.expires_in ?? 3600));
        },
        error_callback: (error) => {
          if (error.type === "popup_failed_to_open") {
            startGoogleRedirect(clientId);
            return;
          }
          reject(new Error(error.message || "Google authorization was cancelled"));
        },
      });
      client.requestAccessToken();
    });
  } catch {
    startGoogleRedirect(clientId);
    return new Promise(() => undefined);
  }
}
