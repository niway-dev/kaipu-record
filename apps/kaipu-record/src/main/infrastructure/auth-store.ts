import { BrowserWindow, ipcMain, safeStorage } from "electron";
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  FREE_ENTITLEMENTS,
  type Entitlements,
  type EntitlementsAnswer,
} from "@shared/entitlements";
import { adminAnswerFor, type AdminSession } from "@shared/admin-mode";
import type {
  AuthError,
  AuthStatus,
  BrowserSignInIntent,
  EmailCredentials,
  SignInOptions,
} from "@shared/types/auth";
import type { AuthAttemptResult } from "@shared/types/electron-api";
import { IPC_CHANNELS } from "@shared/types/ipc";
import {
  getEntitlements,
  getSession,
  getSignInOptions,
  resendVerificationEmail,
  signOutRemote,
  type AuthClientConfig,
  type SignInResult,
} from "../services/auth-client";
import type { BrowserSignInClient } from "../services/browser-sign-in";
import { signInWithEmail } from "../services/email-sign-in";

/** The session lives in its server's folder (features/server-profiles): a token never leaves it. */
export interface AuthStoreConfig extends AuthClientConfig {
  directory: string;
}

function tokenFilePath(directory: string): string {
  return join(directory, "auth.enc");
}

/** What survives a restart. The identity is stored alongside the token, not just the token,
 *  so the very first status check of a new process can already name the account it is trying
 *  to verify — `unknown`'s `lastKnownEmail` exists precisely for the "restarted while offline"
 *  case, which is exactly when a process-local cache is still empty. */
interface StoredSession {
  token: string;
  userId: string;
  email: string;
  name: string;
  /** Last plan the server reported. Optional on read only: files written before entitlements
   *  existed have none and load as free — a one-time re-check on the next status call, not a
   *  re-login. */
  entitlements?: Entitlements;
  /**
   * Whether the server said this account may use Admin mode (features/admin-mode), bound to
   * `userId`. Optional on read: files written before it existed load as not admin.
   */
  admin?: boolean;
  /** When this machine last sent a verification email for this account. Optional on read:
   *  files written before this existed simply have none, which reads as "never sent". */
  verificationEmailSentAt?: number;
}

/** The signed-in (or restored-from-disk) account, handed to main modules only — the renderer
 *  never sees the token. Produced by `registerAuth`, consumed by later main-process wiring
 *  (e.g. the library vault) that needs to know which account owns what it stores. */
export interface AuthHandle {
  /** The signed-in (or restored-from-disk) account, or null. Never the renderer's business. */
  getCurrentAccount(): { userId: string; token: string } | null;
  /** Fires with the new userId on sign-in and null on sign-out / confirmed-invalid token. */
  onAccountChanged(listener: (userId: string | null) => void): () => void;
  /** The stored admin permission of the current session, or null when signed out. Offline, the
   *  last answer for this account holds; main reads it once at launch (features/admin-mode). */
  getAdminSession(): AdminSession | null;
  /** Fires after sign-in, sign-out and whenever a check changes the permission's value. Read
   *  `getAdminSession` for the new state. */
  onAdminChanged(listener: () => void): () => void;
}

export interface AuthStoreDeps {
  /** The browser hand-off. Absent when the web address is not configured: starting a sign-in
   *  then reports `not-configured` instead of the app refusing to start. */
  browser?: BrowserSignInClient;
  /** The server's web origin, for the reset-password link. */
  webUrl?: string;
  /** Deliver a main to renderer message, queued until the renderer is listening. Defaults to a
   *  plain broadcast to every window. */
  sendToRenderer?: (channel: string, payload?: unknown) => void;
}

function readStoredSession(directory: string): StoredSession | null {
  if (!safeStorage.isEncryptionAvailable()) return null;
  const path = tokenFilePath(directory);
  if (!existsSync(path)) return null;
  try {
    const decrypted = safeStorage.decryptString(readFileSync(path));
    const parsed = JSON.parse(decrypted) as StoredSession;
    // A stored file without a string `userId` predates cloud identity — treated as absent,
    // forcing one re-login rather than trusting a session with no known account.
    if (
      typeof parsed.token !== "string" ||
      typeof parsed.userId !== "string" ||
      typeof parsed.email !== "string"
    )
      return null;
    return parsed;
  } catch {
    // Corrupted blob, copied to another machine, a different code-signing identity, or a
    // pre-envelope plain-token file (JSON.parse throws on a raw token string) — none of these
    // should crash app startup. Treat as "no token": a one-time re-login, not a crash.
    return null;
  }
}

/** The account on disk, for the launch steps that run before `registerAuth`. Main only. */
export function readStoredAccount(directory: string): { userId: string; token: string } | null {
  const stored = readStoredSession(directory);
  return stored && { userId: stored.userId, token: stored.token };
}

function writeStoredSession(directory: string, session: StoredSession): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Cannot store the session: OS-level encryption is unavailable");
  }
  const path = tokenFilePath(directory);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, safeStorage.encryptString(JSON.stringify(session)));
  renameSync(tmp, path); // atomic — a crash mid-write can't corrupt the real file
}

function clearStoredSession(directory: string): void {
  // In-memory state and the sign-out broadcast already flipped before this runs, so a throwing
  // unlink would otherwise leave a usable token on disk that silently restores the session on
  // the next launch — after the user explicitly signed out. Log and continue instead.
  try {
    const path = tokenFilePath(directory);
    if (existsSync(path)) unlinkSync(path);
  } catch (err) {
    console.error("failed to remove the stored auth session", err);
  }
}

/** The plan without the answer's `userId` and `admin`: those never reach a renderer or the plan cache. */
function planOf(answer: EntitlementsAnswer): Entitlements {
  const plan: EntitlementsAnswer = { ...answer };
  delete plan.userId;
  delete plan.admin;
  return plan;
}

/** Narrow whatever auth-client threw into the structured shape the renderer switches on.
 *  auth-client only ever throws `AuthError`-shaped literals, so the cast is a narrowing,
 *  not a lie; anything else (a genuine runtime Error) becomes `unknown` with its message. */
function toAuthError(err: unknown): AuthError {
  if (err && typeof err === "object" && "kind" in err) return err as AuthError;
  return { kind: "unknown", message: err instanceof Error ? err.message : String(err) };
}

/** The IPC payload, checked: the renderer is not trusted to send the right shape. */
function readCredentials(input: unknown): EmailCredentials | null {
  const { intent, email, password, name } = (input ?? {}) as Record<string, unknown>;
  if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password)
    return null;
  if (intent === "sign-in") return { intent, email: email.trim(), password };
  if (intent !== "sign-up" || typeof name !== "string" || !name.trim()) return null;
  return { intent, email: email.trim(), password, name: name.trim() };
}

export function registerAuth(
  config: AuthStoreConfig,
  getMainWindow: () => BrowserWindow | null,
  deps: AuthStoreDeps = {},
): AuthHandle {
  const stored = readStoredSession(config.directory);
  let token: string | null = stored?.token ?? null;
  // Seeded from disk, not left null until the first successful getSession: the whole point of
  // `unknown`'s lastKnownEmail is the "app restarted, token on disk, server unreachable" case,
  // where nothing in this process has ever talked to the server yet.
  let cachedIdentity: { userId: string; email: string; name: string } | null = stored
    ? { userId: stored.userId, email: stored.email, name: stored.name }
    : null;
  // Same rationale as cachedIdentity: seeded from disk so an offline restart keeps the plan.
  // Only ever replaced by a successful fetch or cleared by sign-out — a failed fetch is not a
  // downgrade. Null iff there is no token.
  let cachedEntitlements: Entitlements | null = stored
    ? (stored.entitlements ?? FREE_ENTITLEMENTS)
    : null;
  // The admin permission of the current session. Seeded from disk like the plan; replaced only
  // by an answer for THIS user, cleared with the session. False whenever there is no token.
  let cachedAdmin = stored?.admin === true;
  // Seeded from disk for the same reason: the cloud screen is remounted on every visit, so
  // this is the only thing that can tell it the verification mail has already gone out.
  let verificationEmailSentAt: number | undefined = stored?.verificationEmailSentAt;

  // Notified on sign-in (new userId) and on sign-out / confirmed-invalid token (null) — how
  // main-process modules that need to know which account owns what they store (e.g. the
  // library vault) learn of an account change without the renderer relaying the token.
  const accountListeners = new Set<(userId: string | null) => void>();
  function notifyAccountChanged(userId: string | null): void {
    for (const listener of accountListeners) listener(userId);
  }

  const adminListeners = new Set<() => void>();
  function notifyAdminChanged(): void {
    for (const listener of adminListeners) listener();
  }

  // Numbers each plan check; an answer older than the last one applied is dropped. A newer
  // check that failed applied nothing, so an older answer that lands after it still counts.
  let refreshRequest = 0;
  let appliedRequest = 0;

  /** Re-check the plan and persist it. Failure keeps the cached copy — "couldn't ask" ≠ free. */
  async function refreshEntitlements(
    current: string,
    identity: { userId: string; email: string; name: string },
  ): Promise<Entitlements> {
    const request = ++refreshRequest;
    let answer: EntitlementsAnswer;
    try {
      answer = await getEntitlements(config, current);
    } catch {
      return cachedEntitlements ?? FREE_ENTITLEMENTS;
    }
    // The session can change while the answer is in flight (sign-out, another account). An
    // answer for a session that is no longer current is dropped whole: it must not grant
    // admin to the next account, and it must not write the old account's file back to disk.
    // A later answer for the same session also wins over an older one that lands after it.
    if (token !== current || cachedIdentity?.userId !== identity.userId || request < appliedRequest)
      return cachedEntitlements ?? FREE_ENTITLEMENTS;
    appliedRequest = request;
    const fresh = planOf(answer);
    const admin = adminAnswerFor(answer, identity.userId);
    cachedEntitlements = fresh;
    const changed = admin !== cachedAdmin;
    cachedAdmin = admin;
    if (changed) notifyAdminChanged();
    try {
      writeStoredSession(config.directory, {
        token: current,
        ...identity,
        entitlements: fresh,
        admin,
        verificationEmailSentAt,
      });
    } catch (error) {
      // The running session keeps the fresh answer; the next launch starts from the last file.
      console.warn("[auth] could not persist the refreshed session:", error);
    }
    return fresh;
  }

  function broadcast(status: AuthStatus): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(IPC_CHANNELS.authStatusChanged, status);
    }
  }

  function requireMainWindow(event: Electron.IpcMainInvokeEvent): void {
    if (event.sender !== getMainWindow()?.webContents) {
      throw new Error("auth IPC calls are only accepted from the main window");
    }
  }

  /**
   * What a session check that outlived its token reports: the session that is current now. The
   * renderer applies this answer as is, so a session signed in since then is reported as signed
   * in, never as the offline-style `unknown`.
   */
  function currentStateAfterSwitch(): AuthStatus {
    if (token && cachedIdentity) {
      return {
        kind: "signed-in",
        ...cachedIdentity,
        entitlements: cachedEntitlements ?? FREE_ENTITLEMENTS,
        verificationEmailSentAt,
      };
    }
    return token
      ? {
          kind: "unknown",
          lastKnownUserId: cachedIdentity?.userId,
          lastKnownEmail: cachedIdentity?.email,
          entitlements: cachedEntitlements ?? FREE_ENTITLEMENTS,
          verificationEmailSentAt,
        }
      : { kind: "signed-out" };
  }

  ipcMain.handle(IPC_CHANNELS.authGetStatus, async (): Promise<AuthStatus> => {
    if (!token) return { kind: "signed-out" };
    const sent = token;
    try {
      const identity = await getSession(config, sent);
      // The session can change while the check is in flight (sign-out, then another account).
      // Its answer belongs to the token it was asked about: neither clear nor cache it for the
      // account that is current now. Report the session that is current instead.
      if (token !== sent) return currentStateAfterSwitch();
      if (!identity) {
        // Confirmed gone (a 401, or better-auth's far commoner 200 + null body). Safe to clear.
        token = null;
        cachedIdentity = null;
        cachedEntitlements = null;
        cachedAdmin = false;
        verificationEmailSentAt = undefined;
        clearStoredSession(config.directory);
        notifyAccountChanged(null);
        notifyAdminChanged();
        return { kind: "signed-out" };
      }
      cachedIdentity = identity;
      // Every successful session check re-checks the plan too: this is how a purchase made on
      // the web reaches the app — the user reopens it. No push, no sync engine.
      const entitlements = await refreshEntitlements(sent, identity);
      // The same switch can happen while the plan is fetched: never report A as signed in
      // once B's session is the current one.
      if (token !== sent) return currentStateAfterSwitch();
      return { kind: "signed-in", ...identity, entitlements, verificationEmailSentAt };
    } catch {
      // A failed check of a session that is no longer current says nothing about the current one.
      if (token !== sent) return currentStateAfterSwitch();
      // Network/other failure — NEVER clear a token we couldn't actually verify was invalid,
      // and keep reporting the plan we last saw.
      return {
        kind: "unknown",
        lastKnownUserId: cachedIdentity?.userId,
        lastKnownEmail: cachedIdentity?.email,
        entitlements: cachedEntitlements ?? FREE_ENTITLEMENTS,
        verificationEmailSentAt,
      };
    }
  });

  // Used by every sign-in: persist FIRST, only update in-memory state if that succeeds.
  // Setting `token`/`cachedIdentity` before a possible `writeStoredSession` failure would leave this
  // running process's in-memory state "signed in" even though nothing was saved and the call
  // rejected to the renderer — an inconsistent state a later authGetStatus in the same session
  // could act on.
  // `stillWanted` is asked after the last await: a sign-in given up on meanwhile writes nothing.
  async function commitSignIn(
    result: SignInResult,
    stillWanted: () => boolean,
  ): Promise<AuthStatus | null> {
    // A fresh credential means a fresh account: never carry a previous user's plan across.
    // Best-effort fetch — a sign-in must not fail because billing was unreachable.
    let entitlements = FREE_ENTITLEMENTS;
    let admin = false;
    try {
      const answer = await getEntitlements(config, result.token);
      entitlements = planOf(answer);
      admin = adminAnswerFor(answer, result.userId);
    } catch {
      // stays free (and not admin) until the next successful status check
    }
    if (!stillWanted()) return null;
    const replaced = token;
    writeStoredSession(config.directory, { ...result, entitlements, admin });
    token = result.token;
    cachedIdentity = { userId: result.userId, email: result.email, name: result.name };
    cachedEntitlements = entitlements;
    cachedAdmin = admin;
    // A fresh credential means a fresh account: never inherit the previous user's send
    // history. The written session omits the field, so disk and memory agree.
    verificationEmailSentAt = undefined;
    const status: AuthStatus = {
      kind: "signed-in",
      userId: result.userId,
      email: result.email,
      name: result.name,
      entitlements,
    };
    broadcast(status);
    notifyAccountChanged(result.userId);
    notifyAdminChanged();
    // One session per device: the account this one replaces is released on the server too.
    if (replaced && replaced !== result.token) release(replaced);
    return status;
  }

  function release(session: string): void {
    void signOutRemote(config, session).catch(() => {});
  }

  // Every browser try, Cancel, sign-out and email sign-in starts a new attempt. Work begun for an
  // older one is dropped however late it answers.
  let attempt = 0;
  // True while the current attempt takes a code, so pressing Cancel really cancels. The PKCE
  // verifier itself lives in the plugin (main process memory only) and is consumed by the first
  // exchange attempt.
  let awaiting = false;
  /** The attempt whose browser code is being exchanged. */
  let exchangingAttempt: number | null = null;
  /** The attempt that is an email sign-in waiting for the server. */
  let emailAttempt: number | null = null;

  function abandonAttempt(): number {
    awaiting = false;
    return ++attempt;
  }

  // Handlers RETURN their failure instead of throwing it: Electron serializes anything thrown
  // out of `ipcMain.handle` down to its `.message`, which would strip the structured `kind` the
  // renderer needs to pick the right error copy. `requireMainWindow` deliberately still throws:
  // that is a programming/security error, not a user-facing auth outcome.

  /** Get a session and store it, unless the attempt `mine` was given up on meanwhile. */
  async function finishSignIn(
    mine: number,
    obtain: () => Promise<SignInResult>,
  ): Promise<AuthAttemptResult> {
    try {
      const result = await obtain();
      const status = await commitSignIn(result, () => mine === attempt);
      if (!status) {
        // The server made a session nobody will hold.
        release(result.token);
        return { ok: false, error: { kind: "state-mismatch" } };
      }
      awaiting = false;
      // However the sign-in ended, nothing is left to come back from the browser.
      deps.browser?.close();
      return { ok: true, status };
    } catch (err) {
      return { ok: false, error: toAuthError(err) };
    }
  }

  async function finishBrowserSignIn(code: string): Promise<AuthAttemptResult> {
    const browser = deps.browser;
    if (!browser) return { ok: false, error: { kind: "not-configured" } };
    const mine = attempt;
    if (!awaiting || exchangingAttempt === mine)
      return { ok: false, error: { kind: "state-mismatch" } };
    exchangingAttempt = mine;
    try {
      return await finishSignIn(mine, () => browser.exchange(code.trim()));
    } finally {
      if (exchangingAttempt === mine) exchangingAttempt = null;
    }
  }

  /** The browser came back to the listener of attempt `mine`. Nobody awaits this on screen, so a
   *  failure is pushed to the renderer. */
  async function completeFromBrowser(mine: number, code: string): Promise<boolean> {
    // A second return while the first is still exchanging must not paint an error over it.
    if (mine !== attempt || exchangingAttempt === mine) return false;
    const result = await finishBrowserSignIn(code);
    // The failure of an attempt given up on since then is not news.
    if (!result.ok && mine === attempt)
      sendToRenderer(IPC_CHANNELS.authBrowserSignInFailed, result.error);
    return result.ok;
  }

  function sendToRenderer(channel: string, payload?: unknown): void {
    if (deps.sendToRenderer) deps.sendToRenderer(channel, payload);
    else
      for (const win of BrowserWindow.getAllWindows())
        if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }

  ipcMain.handle(
    IPC_CHANNELS.authBeginBrowserSignIn,
    async (
      event,
      intent: BrowserSignInIntent,
    ): Promise<{ ok: true } | { ok: false; error: AuthError }> => {
      requireMainWindow(event);
      if (!deps.browser) return { ok: false, error: { kind: "not-configured" } };
      const mine = abandonAttempt();
      // Armed before `begin` resolves: the browser can be back before the call returns.
      awaiting = true;
      try {
        await deps.browser.begin(intent === "sign-up" ? "sign-up" : "sign-in", (code) =>
          completeFromBrowser(mine, code),
        );
        return { ok: true };
      } catch (err) {
        if (mine === attempt) awaiting = false;
        return { ok: false, error: toAuthError(err) };
      }
    },
  );

  ipcMain.handle(IPC_CHANNELS.authCancelBrowserSignIn, async (event): Promise<void> => {
    requireMainWindow(event);
    abandonAttempt();
    deps.browser?.close();
  });

  ipcMain.handle(
    IPC_CHANNELS.authSubmitCode,
    async (event, code: unknown): Promise<AuthAttemptResult> => {
      requireMainWindow(event);
      if (typeof code !== "string" || !code.trim())
        return { ok: false, error: { kind: "invalid-code" } };
      return finishBrowserSignIn(code);
    },
  );

  ipcMain.handle(IPC_CHANNELS.authSignInOptions, async (event): Promise<SignInOptions> => {
    requireMainWindow(event);
    return getSignInOptions(config, deps.webUrl);
  });

  ipcMain.handle(
    IPC_CHANNELS.authEmailSignIn,
    async (event, input: unknown): Promise<AuthAttemptResult> => {
      requireMainWindow(event);
      const credentials = readCredentials(input);
      if (!credentials) return { ok: false, error: { kind: "invalid-credentials" } };
      // A second submit while the first is still wanted would open a second session.
      if (emailAttempt === attempt) return { ok: false, error: { kind: "state-mismatch" } };
      // Typing a password gives up on whatever the browser was asked for.
      const mine = abandonAttempt();
      deps.browser?.close();
      emailAttempt = mine;
      try {
        return await finishSignIn(mine, () => signInWithEmail(config, credentials));
      } finally {
        if (emailAttempt === mine) emailAttempt = null;
      }
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.authResendVerification,
    async (event): Promise<{ ok: true; sentAt: number } | { ok: false }> => {
      requireMainWindow(event);
      if (!cachedIdentity || !token) return { ok: false };
      const sent = token;
      if (!(await resendVerificationEmail(config, cachedIdentity.email))) return { ok: false };

      const sentAt = Date.now();
      // The account can change while the mail is sent (sign-out, then another account). The
      // mail went out, but its timestamp belongs to the old session: recording it now would mark
      // the new account's session as having been sent a verification email.
      if (token !== sent || !cachedIdentity) return { ok: true, sentAt };
      verificationEmailSentAt = sentAt;
      // Best-effort persistence: the mail is already out, so a failed write must not be
      // reported as a failed send. Worst case the fact is forgotten on the next restart —
      // the same behaviour as before this existed, and strictly better than claiming the
      // send failed and prompting the user to trigger a second email.
      try {
        writeStoredSession(config.directory, {
          token,
          userId: cachedIdentity.userId,
          email: cachedIdentity.email,
          name: cachedIdentity.name,
          entitlements: cachedEntitlements ?? FREE_ENTITLEMENTS,
          admin: cachedAdmin,
          verificationEmailSentAt: sentAt,
        });
      } catch (err) {
        console.error("failed to persist the verification-email timestamp", err);
      }
      return { ok: true, sentAt };
    },
  );

  ipcMain.handle(IPC_CHANNELS.authSignOut, async (event): Promise<void> => {
    requireMainWindow(event);
    const outgoingToken = token;
    token = null;
    cachedIdentity = null;
    cachedEntitlements = null;
    cachedAdmin = false;
    verificationEmailSentAt = undefined;
    clearStoredSession(config.directory);
    abandonAttempt();
    deps.browser?.close();
    broadcast({ kind: "signed-out" });
    notifyAccountChanged(null);
    notifyAdminChanged();
    if (outgoingToken)
      void signOutRemote(config, outgoingToken).catch((error) => {
        console.error("remote auth sign-out failed", error);
      });
  });

  return {
    getCurrentAccount: () =>
      token && cachedIdentity ? { userId: cachedIdentity.userId, token } : null,
    getAdminSession: () => (token ? { admin: cachedAdmin } : null),
    onAdminChanged: (listener) => {
      adminListeners.add(listener);
      return () => adminListeners.delete(listener);
    },
    onAccountChanged: (listener) => {
      accountListeners.add(listener);
      return () => accountListeners.delete(listener);
    },
  };
}
