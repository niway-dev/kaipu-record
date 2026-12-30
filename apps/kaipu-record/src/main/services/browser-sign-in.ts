import { setTimeout as delay } from "node:timers/promises";
import { createAuthClient } from "better-auth/client";
import { electronClient } from "@better-auth/electron/client";
import {
  DESKTOP_AUTH_CLIENT_ID,
  DESKTOP_AUTH_COOKIE_PREFIX,
  DESKTOP_AUTH_SCHEME,
} from "@kaipu/domain/constants";
import type { AuthError, BrowserSignInIntent } from "@shared/types/auth";
import { sessionTokenFromSetCookie, type SignInResult } from "./auth-client";
import {
  startLoopbackListener,
  type LoopbackListener,
  type LoopbackListenerOptions,
} from "./loopback-listener";

/** As long as an email sign-in is given. */
const EXCHANGE_TIMEOUT_MS = 15_000;
/** Longer than the plugin takes to write its verifier, far shorter than anyone's second click. */
const OPENING_SETTLE_MS = 500;

export interface BrowserSignInConfig {
  /** The active server's origin (features/server-profiles); better-auth lives under `/api/auth`. */
  serverUrl: string;
  /** The active server's web app origin, which hosts `/auth/desktop`. */
  webUrl: string;
}

/** How the listener on this computer behaves and what it shows; the client supplies the rest. */
export interface BrowserReturnOptions {
  /** The answer pages, read when a callback arrives so they follow the app's language. */
  pages: LoopbackListenerOptions["pages"];
  /** The browser came back: bring the app forward. */
  onReturn?(): void;
  /** Tests only. */
  listen?: typeof startLoopbackListener;
  /** Tests only. */
  exchangeTimeoutMs?: number;
}

/**
 * What the auth store needs from the browser hand-off. An interface so the store's tests do not
 * pull in the plugin (which imports `electron` at load time).
 */
export interface BrowserSignInClient {
  /**
   * Listen on this computer, then open the system browser on the web sign-in page. `onCode` gets
   * the code the page sends back and answers whether the sign-in worked. A new attempt closes the
   * previous listener.
   */
  begin(intent: BrowserSignInIntent, onCode: (code: string) => Promise<boolean>): Promise<void>;
  /** Exchange the single-use code (sent to the listener, or pasted) for a session. Throws an
   *  {@link AuthError}-shaped object on failure. */
  exchange(token: string): Promise<SignInResult>;
  /** End the attempt (cancelled, finished another way, or the app is quitting): stop listening
   *  and forget its verifier, so its code, pasted later, signs nobody in. */
  close(): void;
}

/**
 * The plugin keeps the session cookie it receives in a "jar" it reads and writes through this
 * object. Keeping it in memory means there is exactly one persistent copy of the session — the
 * bearer token in `auth.enc` (auth-store.ts) — instead of a second, differently-shaped one that
 * would have to be kept in step with it. The jar is emptied after every exchange, so the
 * cookie only lives for the duration of the one request that produces it.
 *
 * The interface is synchronous: the plugin treats a returned Promise as "nothing stored".
 */
function createMemoryStorage(): {
  getItem(name: string): unknown | null;
  setItem(name: string, value: unknown): void;
  clear(): void;
} {
  const map = new Map<string, unknown>();
  return {
    getItem: (name) => map.get(name) ?? null,
    setItem: (name, value) => void map.set(name, value),
    clear: () => map.clear(),
  };
}

/** The state inside a code (base64url JSON of `{ identifier, state }`), or null when the value
 *  is not a code. */
function codeState(token: string): string | null {
  try {
    const json = Buffer.from(decodeURIComponent(token.trim()), "base64url").toString("utf8");
    const parsed = JSON.parse(json) as { identifier?: unknown; state?: unknown };
    return typeof parsed.identifier === "string" && typeof parsed.state === "string"
      ? parsed.state
      : null;
  } catch {
    return null;
  }
}

/**
 * The plugin's own store of PKCE verifiers, keyed by state. It makes the state inside
 * `requestAuth` and does not return it, and it never drops an abandoned one, so this reaches in.
 * A test runs the real plugin and fails if an upgrade moves it.
 */
function pluginStore(): Map<string, unknown> | null {
  const store = (globalThis as Record<symbol, unknown>)[Symbol.for("better-auth:electron")];
  return store instanceof Map ? (store as Map<string, unknown>) : null;
}

function toAuthError(err: unknown): AuthError {
  const message = err instanceof Error ? err.message : String(err);
  // better-auth's `authenticate` throws this when the state in the code has no verifier: the
  // sign-in was started by another run of the app, already used, or never started.
  if (/verifier not found/i.test(message)) return { kind: "state-mismatch" };
  // A rejected fetch (offline, DNS, refused connection) is a TypeError in Chromium's net stack,
  // and a server that never answered ends in the abort of EXCHANGE_TIMEOUT_MS.
  const name = (err as { name?: unknown } | null)?.name;
  if (err instanceof TypeError || name === "TimeoutError" || name === "AbortError")
    return { kind: "network" };
  return { kind: "unknown", message };
}

export function createBrowserSignInClient(
  config: BrowserSignInConfig,
  browserReturn: BrowserReturnOptions,
): BrowserSignInClient {
  const storage = createMemoryStorage();
  const webUrl = config.webUrl.replace(/\/$/, "");
  const listen = browserReturn.listen ?? startLoopbackListener;

  // One plugin client per attempt: the plugin appends client_id/state/code_challenge to a fixed
  // `signInURL`, which carries this attempt's port and the sign-up marker.
  function makeClient(intent: BrowserSignInIntent, port?: number) {
    const signInURL = new URL(`${webUrl}/auth/desktop`);
    if (intent === "sign-up") signInURL.searchParams.set("intent", "sign-up");
    if (port !== undefined) signInURL.searchParams.set("port", String(port));
    return createAuthClient({
      baseURL: config.serverUrl,
      basePath: "/api/auth",
      plugins: [
        electronClient({
          signInURL,
          protocol: { scheme: DESKTOP_AUTH_SCHEME },
          clientID: DESKTOP_AUTH_CLIENT_ID,
          // The web done page hands back the readable `<cookiePrefix>.<clientID>` cookie, which
          // is what `authenticate({ token })` parses; both halves must match the server plugin.
          cookiePrefix: DESKTOP_AUTH_COOKIE_PREFIX,
          storage,
        }),
      ],
    });
  }

  let client: ReturnType<typeof makeClient> | undefined;
  let listener: LoopbackListener | null = null;
  /** Counts attempts and closes, so a listener that opens late is not left behind. */
  let generation = 0;
  /** The last `requestAuth`, over or not. */
  let opening: Promise<unknown> = Promise.resolve();

  function close(): void {
    generation++;
    listener?.close();
    listener = null;
    // Only this client signs in through the plugin, so everything in there is now abandoned.
    pluginStore()?.clear();
  }

  return {
    async begin(intent, onCode) {
      close();
      const attempt = generation;
      // A superseded `requestAuth` writes its verifier a few ticks in. Give it that moment, then
      // drop it too: what the plugin holds from here on belongs to this attempt.
      await Promise.race([opening, delay(OPENING_SETTLE_MS, undefined, { ref: false })]);
      if (attempt !== generation) return;
      pluginStore()?.clear();
      const opened = await listen({
        accepts: (code, state) =>
          attempt === generation && !!pluginStore()?.has(state) && codeState(code) === state,
        onCode: async (code) => {
          const signedIn = await onCode(code);
          try {
            browserReturn.onReturn?.();
          } catch {
            // Bringing the window forward must not turn a finished sign-in into the failed page.
          }
          return signedIn;
        },
        pages: browserReturn.pages,
      });
      if (attempt !== generation) {
        opened?.close();
        return;
      }
      listener = opened;
      // Without a port the page only shows the code, and the app takes it pasted.
      client = makeClient(intent, opened?.port);
      const request = Promise.resolve(client.requestAuth());
      opening = request.catch(() => {});
      try {
        await request;
      } catch (err) {
        if (attempt === generation) close();
        throw err;
      }
    },

    close,

    async exchange(token) {
      if (codeState(token) === null) throw { kind: "invalid-code" } satisfies AuthError;

      let sessionToken: string | null = null;
      let result: Awaited<ReturnType<ReturnType<typeof makeClient>["authenticate"]>>;
      // The client that began the attempt. The verifier is keyed by the code's state, so a code
      // pasted before any attempt just finds none.
      client ??= makeClient("sign-in");
      try {
        result = await client.authenticate({
          token,
          fetchOptions: {
            signal: AbortSignal.timeout(browserReturn.exchangeTimeoutMs ?? EXCHANGE_TIMEOUT_MS),
            onSuccess: (ctx) => {
              sessionToken =
                ctx.response.headers.get("set-auth-token") ??
                sessionTokenFromSetCookie(ctx.response.headers.get("set-cookie"));
            },
          },
        });
      } catch (err) {
        throw toAuthError(err);
      } finally {
        // Whatever the jar received has served its purpose (see createMemoryStorage).
        storage.clear();
      }

      if (result.error) {
        // 429 is the API's per-address limit, not a verdict on the code. Other 4xx: the server
        // refused the code (expired, used, wrong verifier). Anything else is the server, or the
        // path to it, not the code.
        const status = result.error.status;
        if (status === 429) throw { kind: "throttled" } satisfies AuthError;
        if (status >= 400 && status < 500) throw { kind: "invalid-code" } satisfies AuthError;
        throw { kind: "network" } satisfies AuthError;
      }
      if (!sessionToken || !result.data?.user) {
        throw {
          kind: "unknown",
          message: "sign-in succeeded but no session token was issued",
        } satisfies AuthError;
      }
      const user = result.data.user;
      return { token: sessionToken, userId: user.id, email: user.email, name: user.name };
    },
  };
}
