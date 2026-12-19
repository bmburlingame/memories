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

export function signOut(): void {
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(EMAIL_KEY);
  sessionStorage.removeItem("photovault.local");
}
