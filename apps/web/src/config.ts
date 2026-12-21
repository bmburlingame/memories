export const config = {
  apiBase: import.meta.env.VITE_API_BASE ?? "/api",
  authMode: (import.meta.env.VITE_AUTH_MODE ?? "local") as "local" | "cognito",
  region: import.meta.env.VITE_COGNITO_REGION ?? "us-east-1",
  userPoolId: import.meta.env.VITE_COGNITO_USER_POOL_ID ?? "",
  clientId: import.meta.env.VITE_COGNITO_CLIENT_ID ?? "",
  googlePhotosClientId: import.meta.env.VITE_GOOGLE_PHOTOS_CLIENT_ID ?? "",
};
