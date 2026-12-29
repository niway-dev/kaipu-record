import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { openSession, SessionError, signOut } from "./api";
import type { Operator } from "./api";
import "./styles.css";

const AdminView = lazy(() => import("./admin-view"));

type Boot =
  | { status: "loading" }
  | { status: "ready"; user: Operator }
  | { status: "refused"; message: string; canSignOut: boolean };

function refusedMessage(error: unknown): { message: string; canSignOut: boolean } {
  if (error instanceof SessionError) {
    if (error.status === 403) {
      return {
        message: error.email
          ? `${error.email} is signed in through Access, but is not an operator of Kaipu ops.`
          : "This account is not an operator of Kaipu ops.",
        canSignOut: true,
      };
    }
    if (error.status === 401) {
      return {
        message: "Access did not identify you. Reload the page to try again.",
        canSignOut: false,
      };
    }
    if (error.status === 503) {
      return {
        message: `Kaipu ops is not configured: ${error.detail || "the Worker settings are incomplete"}.`,
        canSignOut: false,
      };
    }
  }
  return { message: "Could not open a session. Reload the page to try again.", canSignOut: false };
}

function Wordmark() {
  return (
    <div className="wordmark">
      K<span> / OPS</span>
    </div>
  );
}

function App() {
  const [boot, setBoot] = useState<Boot>({ status: "loading" });
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    openSession().then(
      (user) => setBoot({ status: "ready", user }),
      (error) => setBoot({ status: "refused", ...refusedMessage(error) }),
    );
  }, []);

  if (boot.status === "loading") {
    return (
      <main className="state">
        <Wordmark />
        <p className="muted">Loading…</p>
      </main>
    );
  }

  if (boot.status === "refused") {
    return (
      <main className="state">
        <Wordmark />
        <p className="refused" role="alert">
          {boot.message}
        </p>
        <div className="state-actions">
          <button type="button" onClick={() => location.reload()}>
            Reload
          </button>
          {boot.canSignOut ? <a href="/cdn-cgi/access/logout">Sign out of Access</a> : null}
        </div>
      </main>
    );
  }

  return (
    <div className="ops-shell">
      <header className="ops-bar">
        <Wordmark />
        <div className="ops-account">
          <span className="ops-user" title={boot.user.email}>
            {boot.user.email}
          </span>
          <button
            type="button"
            className="quiet"
            disabled={leaving}
            onClick={() => {
              setLeaving(true);
              void signOut();
            }}
          >
            {leaving ? "Signing out…" : "Sign out"}
          </button>
        </div>
      </header>
      <p className="ops-note">These switches do not reach the desktop app yet.</p>
      <Suspense
        fallback={
          <p className="muted ops-loading" role="status">
            Loading…
          </p>
        }
      >
        <AdminView user={boot.user} />
      </Suspense>
    </div>
  );
}

// No StrictMode: its double effect would open two sessions on load.
createRoot(document.getElementById("root")!).render(<App />);
