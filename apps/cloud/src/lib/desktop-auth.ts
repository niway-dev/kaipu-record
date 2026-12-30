import { DESKTOP_AUTH_CLIENT_ID } from "@kaipu/domain/constants";

/** What the electron plugin reads: it binds the authorization code to these three values. */
export interface DesktopApiQuery {
  client_id: string;
  state: string;
  code_challenge: string;
}

/**
 * What the desktop app puts on `/auth/desktop`. All of it travels unchanged through every page of
 * the flow; only the pages use `port`, where the app listens on this computer. An app that sends
 * none gets a code to paste.
 */
export interface DesktopAuthQuery extends DesktopApiQuery {
  port?: string;
}

// S256 challenges are always 43 base64url characters; the desktop's state is 16 alphanumerics.
// The bound is loose for state and strict for the challenge: a malformed challenge can never be
// satisfied, so refusing it here gives the visitor a clearer message than the app could.
const STATE_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

// Four or five digits with no leading zero, then the range check: ports below 1024 are not ours.
const PORT_PATTERN = /^[1-9][0-9]{3,4}$/;

export function isLoopbackPort(value: unknown): value is string {
  if (typeof value !== "string" || !PORT_PATTERN.test(value)) return false;
  const port = Number(value);
  return port >= 1024 && port <= 65535;
}

/**
 * The desktop query from a route's search params, or null when any value is missing or malformed.
 * A `port` that is present but not a port spoils the whole query: the visitor gets the error page.
 */
export function parseDesktopAuthQuery(search: Record<string, unknown>): DesktopAuthQuery | null {
  const { client_id, state, code_challenge, port } = search;
  if (client_id !== DESKTOP_AUTH_CLIENT_ID) return null;
  if (typeof state !== "string" || !STATE_PATTERN.test(state)) return null;
  if (typeof code_challenge !== "string" || !CHALLENGE_PATTERN.test(code_challenge)) return null;
  if (port === undefined) return { client_id, state, code_challenge };
  return isLoopbackPort(port) ? { client_id, state, code_challenge, port } : null;
}

/** The raw desktop params of a URL, unchecked, so the page can tell "invalid" from "absent". */
export function pickDesktopSearch(search: Record<string, unknown>): Partial<DesktopAuthQuery> {
  const picked: Partial<DesktopAuthQuery> = {};
  for (const key of ["client_id", "state", "code_challenge", "port"] as const) {
    const value = search[key];
    if (typeof value === "string") picked[key] = value;
  }
  return picked;
}

/** The part of the query that goes to the auth API. */
export function desktopApiQuery(query: DesktopAuthQuery): DesktopApiQuery {
  const { client_id, state, code_challenge } = query;
  return { client_id, state, code_challenge };
}

/** Which form `/auth/desktop` opens with: the app's "Create account" sends `intent=sign-up`. */
export type DesktopAuthIntent = "sign-up";

export function parseDesktopAuthIntent(value: unknown): DesktopAuthIntent | undefined {
  return value === "sign-up" ? value : undefined;
}

/** `?client_id=…&state=…&code_challenge=…[&port=…]`, for links and callback URLs. */
export function desktopAuthSearch(query: DesktopAuthQuery): string {
  const params = new URLSearchParams({
    client_id: query.client_id,
    state: query.state,
    code_challenge: query.code_challenge,
    ...(query.port ? { port: query.port } : {}),
  });
  return `?${params.toString()}`;
}

/**
 * Where every successful desktop sign-in lands: the page that hands the code to the app.
 * `checkEmail` is set after an email sign-up, so that page also says a verification link is on its
 * way — without holding back the return to the app, which the sign-up has already earned.
 */
export function desktopDonePath(
  query: DesktopAuthQuery,
  options: { checkEmail?: boolean } = {},
): string {
  const tail = options.checkEmail ? `&${CHECK_EMAIL_PARAM}=1` : "";
  return `/auth/desktop/done${desktopAuthSearch(query)}${tail}`;
}

/** The done page's "a verification link was sent" flag. */
export const CHECK_EMAIL_PARAM = "check_email";

export function parseCheckEmail(value: unknown): boolean {
  return value === 1 || value === "1" || value === true;
}

/**
 * The two tabs of the sign-in page, as links that keep every query parameter the visitor came
 * with: `redirect` on the web pages, the app's `client_id`, `state` and `code_challenge` on the
 * desktop page (whose sign-up tab is the same route with `intent=sign-up`).
 */
export function authTabHrefs(options: { redirect?: string; desktop?: DesktopAuthQuery | null }): {
  signIn: string;
  signUp: string;
} {
  if (options.desktop) {
    const base = `/auth/desktop${desktopAuthSearch(options.desktop)}`;
    return { signIn: base, signUp: `${base}&intent=sign-up` };
  }
  const tail = options.redirect ? `?${new URLSearchParams({ redirect: options.redirect })}` : "";
  return { signIn: `/auth/login${tail}`, signUp: `/auth/signup${tail}` };
}

/**
 * The app's one-off server on this computer. Scheme, host and path are constants: only the port,
 * checked here again, comes from the page's URL. `code` is the value of the
 * `better-auth.<client id>` cookie, which the app's `authenticate({ token })` decodes.
 */
export function loopbackCallbackUrl(port: string, code: string, state: string): string {
  if (!isLoopbackPort(port)) throw new Error("Not a loopback port");
  return `http://127.0.0.1:${port}/callback?${new URLSearchParams({ code, state })}`;
}
