import { FormEvent, useState } from "react";
import { useNavigate } from "react-router-dom";
import { signIn } from "../auth";
import { api } from "../api";
import { config } from "../config";
import { shareInboxCount } from "../queue";

export function SignInPage() {
  const navigate = useNavigate();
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
      const pendingShare = await shareInboxCount().catch(() => 0);
      navigate(pendingShare > 0 ? "/upload?from=share" : "/", { replace: true });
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
        {config.authMode === "local" && <p className="muted">Local review mode: any email and password will open the vault.</p>}
        <label className="field">
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
        </label>
        <label className="field">
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </label>
        {error && <p style={{ color: "var(--danger)" }}>{error}</p>}
        <button className="primary" disabled={busy} type="submit">{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </div>
  );
}
