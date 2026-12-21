import * as SecureStore from "expo-secure-store";
import { config } from "./config";

const TOKEN_KEY = "photovault.token";
const REFRESH_KEY = "photovault.refresh";

function decodeJwtExp(token: string): number | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const json = JSON.parse(globalThis.atob(padded)) as { exp?: number };
    return typeof json.exp === "number" ? json.exp : null;
  } catch {
    return null;
  }
}

function tokenFresh(token: string): boolean {
  const exp = decodeJwtExp(token);
  if (!exp) return true;
  return exp * 1000 > Date.now() + 60_000;
}

async function cognito(target: string, body: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`https://cognito-idp.${config.region}.amazonaws.com/`, {
    method: "POST",
    headers: {
      "content-type": "application/x-amz-json-1.1",
      "x-amz-target": `AWSCognitoIdentityProviderService.${target}`,
    },
    body: JSON.stringify(body),
  });
  const parsed = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(typeof parsed.message === "string" ? parsed.message : "Sign-in failed");
  }
  return parsed;
}

async function storeSession(idToken: string, refreshToken?: string): Promise<void> {
  await SecureStore.setItemAsync(TOKEN_KEY, idToken);
  if (refreshToken) await SecureStore.setItemAsync(REFRESH_KEY, refreshToken);
}

export async function refreshSession(): Promise<string | null> {
  const refreshToken = await SecureStore.getItemAsync(REFRESH_KEY);
  if (!refreshToken) return null;
  try {
    const body = await cognito("InitiateAuth", {
      AuthFlow: "REFRESH_TOKEN_AUTH",
      ClientId: config.clientId,
      AuthParameters: { REFRESH_TOKEN: refreshToken },
    });
    const result = body.AuthenticationResult as { IdToken?: string; RefreshToken?: string } | undefined;
    if (!result?.IdToken) return null;
    await storeSession(result.IdToken, result.RefreshToken);
    return result.IdToken;
  } catch {
    await signOut();
    return null;
  }
}

export async function getToken(): Promise<string | null> {
  const token = await SecureStore.getItemAsync(TOKEN_KEY);
  if (token && tokenFresh(token)) return token;
  return refreshSession();
}

export async function signIn(email: string, password: string): Promise<void> {
  const username = email.trim();
  if (!username || !password) {
    throw new Error("Enter the email and password for your vault account.");
  }
  const body = await cognito("InitiateAuth", {
    AuthFlow: "USER_PASSWORD_AUTH",
    ClientId: config.clientId,
    AuthParameters: {
      USERNAME: username,
      PASSWORD: password,
    },
  });
  if (body.ChallengeName === "NEW_PASSWORD_REQUIRED") {
    throw new Error("A new password is required. Ask the administrator to finish setup.");
  }
  const result = body.AuthenticationResult as { IdToken?: string; RefreshToken?: string } | undefined;
  if (!result?.IdToken) throw new Error("Sign-in did not return a session");
  await storeSession(result.IdToken, result.RefreshToken);
}

export async function signOut(): Promise<void> {
  await SecureStore.deleteItemAsync(TOKEN_KEY);
  await SecureStore.deleteItemAsync(REFRESH_KEY);
}
