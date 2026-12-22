import { beforeEach, describe, expect, it, vi } from "vitest";

const cognito = vi.hoisted(() => ({ user: null as null | { getSession: (callback: (error: unknown, session: unknown) => void) => void } }));
vi.mock("../apps/web/src/config", () => ({ config: { apiBase: "/api", authMode: "cognito", userPoolId: "pool", clientId: "client" } }));
vi.mock("amazon-cognito-identity-js", () => ({ CognitoUserPool: class { getCurrentUser() { return cognito.user; } } }));

function storage(values: Record<string, string>) {
  return Object.defineProperties(values, {
    getItem: { value: (key: string) => values[key] ?? null },
    setItem: { value: (key: string, value: string) => { values[key] = value; } },
    removeItem: { value: (key: string) => { delete values[key]; } },
  });
}

const session = { getIdToken: () => ({ getJwtToken: () => "new" }) };
let calls: string[];
let redirect: ReturnType<typeof vi.fn>;

beforeEach(() => {
  calls = [];
  redirect = vi.fn();
  vi.stubGlobal("sessionStorage", storage({ "photovault.token": "old" }));
  vi.stubGlobal("localStorage", storage({ "CognitoIdentityServiceProvider.client.me.refreshToken": "r", other: "kept" }));
  vi.stubGlobal("window", { location: { replace: redirect } });
  vi.stubGlobal("fetch", async (url: string, init: { headers: Headers }) => {
    const token = init.headers.get("authorization");
    calls.push(`${url} ${token}`);
    return token === "Bearer new"
      ? new Response(JSON.stringify({ items: [], cursor: null }), { status: 200 })
      : new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 });
  });
});

describe("web session", () => {
  it("renews an expired token once for requests that fail together", async () => {
    const getSession = vi.fn((callback) => { setTimeout(() => callback(null, session), 5); });
    cognito.user = { getSession };
    const { api } = await import("../apps/web/src/api");
    await Promise.all([api.trash(), api.listAssets(new URLSearchParams())]);
    expect(getSession).toHaveBeenCalledTimes(1);
    expect(calls).toContain("/api/trash Bearer new");
    expect(calls).toContain("/api/session/media-cookies Bearer new");
    expect(redirect).not.toHaveBeenCalled();
  });

  it("asks for sign-in when the session can no longer be renewed", async () => {
    cognito.user = { getSession: (callback) => callback(Object.assign(new Error("Refresh Token has expired"), { code: "NotAuthorizedException" }), null) };
    const { api } = await import("../apps/web/src/api");
    await expect(api.trash()).rejects.toThrow();
    expect(redirect).toHaveBeenCalledWith("/signin?expired=1");
    expect(sessionStorage.getItem("photovault.token")).toBeNull();
    expect(Object.keys(localStorage)).toEqual(["other"]);
  });

  it("stays signed in when Cognito cannot be reached", async () => {
    cognito.user = { getSession: (callback) => callback(Object.assign(new Error("Network error"), { code: "NetworkError" }), null) };
    const { api } = await import("../apps/web/src/api");
    await expect(api.trash()).rejects.toThrow("Network error");
    expect(redirect).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("photovault.token")).toBe("old");
  });
});
