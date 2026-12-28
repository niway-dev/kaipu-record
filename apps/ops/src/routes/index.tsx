import { createFileRoute, useRouter } from "@tanstack/react-router";
import { AdminPanel, createAdminKitClient } from "niway-admin-kit/admin";
import adminCss from "niway-admin-kit/admin.css?url";
import { useState } from "react";
import { authClient } from "../lib/auth-client";
import { getOperatorSession } from "../server-functions/session";

// The kit's selection toolbar is one unwrapped row; on a phone its last buttons run off screen.
const PHONE_SELECTION_BAR =
  '@media (max-width: 640px) { [role="toolbar"] { flex-wrap: wrap; justify-content: center; width: max-content; max-width: calc(100vw - 32px); } }';

const client = createAdminKitClient();

export const Route = createFileRoute("/")({
  loader: () => getOperatorSession(),
  staleTime: 0,
  head: () => ({
    links: [{ rel: "stylesheet", href: adminCss }],
    styles: [{ children: PHONE_SELECTION_BAR }],
  }),
  component: Ops,
});

// Only chooses between the form and the panel; the API enforces access on every call.
function Ops() {
  const user = Route.useLoaderData();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function signOut() {
    setBusy(true);
    setError("");
    try {
      const response = await authClient.signOut();
      if (response.error) throw new Error();
      await router.invalidate();
    } catch {
      setError("Could not sign out. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  if (!user)
    return (
      <main className="login">
        <div className="wordmark">
          K<span> / OPS</span>
        </div>
        <p className="eyebrow">NIWAY · OPERATIONS</p>
        <h1>
          Your workspace.
          <br />
          Behind the scenes.
        </h1>
        <p className="muted">Sign in with your authorized Kaipu account.</p>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            setBusy(true);
            setError("");
            try {
              const response = await authClient.signIn.email({
                email: String(form.get("email")),
                password: String(form.get("password")),
              });
              if (response.error) {
                setError("Sign-in failed. Check your credentials and try again.");
                return;
              }
              await router.invalidate();
            } catch {
              setError("Could not reach the server. Try again.");
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Email
            <input name="email" type="email" autoComplete="username" required />
          </label>
          <label>
            Password
            <input name="password" type="password" autoComplete="current-password" required />
          </label>
          <button disabled={busy}>{busy ? "Please wait…" : "Sign in →"}</button>
        </form>
        <button className="quiet" disabled={busy} onClick={signOut}>
          Sign out of this account
        </button>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </main>
    );
  return (
    <div className="ops-shell">
      <header className="ops-bar">
        <div className="wordmark">
          K<span> / OPS</span>
        </div>
        <button className="quiet" disabled={busy} onClick={signOut}>
          Sign out
        </button>
      </header>
      <p className="ops-note">These switches do not reach the desktop app yet.</p>
      {error && (
        <p role="alert" className="error ops-error">
          {error}
        </p>
      )}
      <AdminPanel client={client} branding={{ appName: "Kaipu" }} />
    </div>
  );
}
