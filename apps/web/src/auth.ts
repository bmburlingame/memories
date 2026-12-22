import { config } from "./config";

const TOKEN_KEY = "photovault.token";
const EMAIL_KEY = "photovault.email";

export function getToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function isSignedIn(): boolean {
  return Boolean(getToken()) || config.authMode === "local" && sessionStorage.getItem("photovault.local") === "1";
}

export async function signIn(email: string, password: string): Promise<void> {
  if (config.authMode === "local") {
    if (!email || !password) throw new Error("Email and password are required");
    sessionStorage.setItem("photovault.local", "1");
    sessionStorage.setItem(EMAIL_KEY, email);
    sessionStorage.setItem(TOKEN_KEY, "local");
    return;
  }

  const { AuthenticationDetails, CognitoUser, CognitoUserPool } = await import("amazon-cognito-identity-js");
  const pool = new CognitoUserPool({ UserPoolId: config.userPoolId, ClientId: config.clientId });
  const user = new CognitoUser({ Username: email, Pool: pool });
  const details = new AuthenticationDetails({ Username: email, Password: password });

  await new Promise<void>((resolve, reject) => {
    user.authenticateUser(details, {
      onSuccess: (session) => {
        sessionStorage.setItem(TOKEN_KEY, session.getIdToken().getJwtToken());
        sessionStorage.setItem(EMAIL_KEY, email);
        resolve();
      },
      onFailure: reject,
      newPasswordRequired: () => reject(new Error("A new password is required. Ask the administrator to finish setup.")),
    });
  });
}

let renewal: Promise<string | null> | null = null;

/**
 * Swaps an expired token for a new one, without asking for the password again.
 * Returns null when signing in again is the only way forward; throws if Cognito could not be reached.
 */
export function renewToken(): Promise<string | null> {
  // Several requests usually fail together; they all wait for one renewal.
  renewal ??= requestNewToken().finally(() => { renewal = null; });
  return renewal;
}

async function requestNewToken(): Promise<string | null> {
  if (config.authMode === "local") return null;
  const { CognitoUserPool } = await import("amazon-cognito-identity-js");
  const user = new CognitoUserPool({ UserPoolId: config.userPoolId, ClientId: config.clientId }).getCurrentUser();
  if (!user) return null;
  const token = await new Promise<string | null>((resolve, reject) => {
    // Renews with the saved refresh token when the current one has expired.
    user.getSession((error: (Error & { code?: string }) | null, session: { getIdToken(): { getJwtToken(): string } } | null) => {
      if (session) resolve(session.getIdToken().getJwtToken());
      else if (error?.code && error.code !== "NotAuthorizedException") reject(error);
      else resolve(null);
    });
  });
  // Signing out while this was running must stay signed out.
  if (!token || !getToken()) return null;
  sessionStorage.setItem(TOKEN_KEY, token);
  return token;
}

export function signOut(): void {
  // The refresh token can sign back in for 30 days, so it goes too.
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(`CognitoIdentityServiceProvider.${config.clientId}.`)) localStorage.removeItem(key);
  }
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(EMAIL_KEY);
  sessionStorage.removeItem("photovault.local");
}
