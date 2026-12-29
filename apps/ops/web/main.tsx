import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { describeSessionFailure, openSession, signOut } from "./api";
import type { Operator } from "./api";
import "./styles.css";

const AdminView = lazy(() => import("./admin-view"));

type Boot =
  | { status: "loading" }
  | { status: "ready"; user: Operator }
  | { status: "refused"; message: string; canSignOut: boolean };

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
      (error) => setBoot({ status: "refused", ...describeSessionFailure(error) }),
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

// StrictMode off: see features/ops-panel.md.
createRoot(document.getElementById("root")!).render(<App />);
