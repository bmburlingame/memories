import { FormEvent, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { signIn } from "../auth";
import { api } from "../api";
import { config } from "../config";

export function SignInPage() {
  const navigate = useNavigate();
  const expired = useSearchParams()[0].has("expired");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await signIn(email, password);
      await api.mediaCookies().catch(() => undefined);
      navigate("/", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="signin">
      <form className="card" onSubmit={onSubmit}>
        <h1>Photo Vault</h1>
        <p className="muted">Private library. Sign in with the account created for you.</p>
        {expired && <p className="muted">Your session ended. Sign in again to continue.</p>}
        {config.authMode === "local" && <p className="muted">Local review mode: any email and password will open the vault.</p>}
        <label className="field">
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
        </label>
        <label className="field">
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </label>
        {error && <p className="error-copy">{error}</p>}
        <button className="primary" disabled={busy} type="submit">{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </div>
  );
}
