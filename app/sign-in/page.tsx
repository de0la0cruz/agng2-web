"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { api } from "../../lib/client-api";

export default function SignInPage() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<"mock" | "production" | "loading">("loading");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  useEffect(() => {
    void fetch("/api/runtime", { cache: "no-store" })
      .then(async (response) => (await response.json()) as { mockExternalServices: boolean })
      .then((result) => setMode(result.mockExternalServices ? "mock" : "production"))
      .catch(() => setError("Unable to determine the server authentication mode."));
  }, []);

  async function signIn(): Promise<void> {
    setBusy(true);
    setError("");
    try {
      if (mode === "mock") {
        await api<{ enabled: boolean }>("/api/session/mock");
        await api<{ authenticated: boolean }>("/api/session/mock", { method: "POST" });
      } else if (mode === "production") {
        const response = await fetch("/api/auth/sign-in/email", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, password, rememberMe: false }),
        });
        if (!response.ok) throw new Error("The email or password was not accepted.");
      } else {
        throw new Error("Authentication is still initializing.");
      }
      router.push("/corpus");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="signin-shell">
      <section className="signin-art" aria-labelledby="product-title">
        <div className="wordmark" style={{ margin: 0 }}>
          <div className="mark" aria-hidden="true">
            AG:NG
          </div>
          <div>
            <strong>Corpus Architect</strong>
            <small>Private evidence workspace</small>
          </div>
        </div>
        <div>
          <p className="eyebrow" style={{ color: "#d9ad62" }}>
            Controlled corpus architecture
          </p>
          <h1 id="product-title">Every synthesis begins with an exact source boundary.</h1>
          <p>
            Select Dropbox revisions, inspect lexical and semantic contributors, and approve
            traceable artifacts without giving the model write authority.
          </p>
        </div>
        <p style={{ fontSize: 12, marginBottom: 0 }}>• AntiGod_:_NotGod • · AG:NG</p>
      </section>
      <section className="signin-form" aria-label="Sign in">
        <div className="signin-card">
          <p className="eyebrow">
            {mode === "production" ? "Private access" : "Local verification"}
          </p>
          <h2>Enter the private workspace</h2>
          <p className="lede" style={{ marginBottom: 24 }}>
            {mode === "production"
              ? "Use the account provisioned by the workspace operator. Public sign-up is disabled."
              : "Demo mode uses a server-issued HTTP-only session and never contacts Dropbox or OpenAI."}
          </p>
          {mode !== "production" ? (
            <div className="check-list" style={{ marginBottom: 24 }}>
              <div className="check">
                <span aria-hidden="true">✓</span>
                <span>
                  Three immutable ontology artifacts are available as mock Dropbox sources.
                </span>
              </div>
              <div className="check">
                <span aria-hidden="true">✓</span>
                <span>Answers and artifacts use deterministic, revision-backed citations.</span>
              </div>
              <div className="check">
                <span aria-hidden="true">✓</span>
                <span>No external credentials or network requests are required.</span>
              </div>
            </div>
          ) : (
            <div className="field-grid" style={{ marginBottom: 24 }}>
              <label className="field">
                <span>Email</span>
                <input
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </label>
              <label className="field">
                <span>Password</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  minLength={12}
                  required
                />
              </label>
            </div>
          )}
          {error ? (
            <div className="notice warning" role="alert" style={{ marginBottom: 14 }}>
              {error}
            </div>
          ) : null}
          <button
            className="button"
            type="button"
            onClick={signIn}
            disabled={busy || mode === "loading"}
          >
            {busy
              ? "Opening workspace…"
              : mode === "production"
                ? "Sign in"
                : mode === "loading"
                  ? "Preparing sign-in…"
                  : "Sign in to demo workspace"}
          </button>
        </div>
      </section>
    </main>
  );
}
