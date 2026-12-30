/** A signed-in account calling `/api/v1`, as the desktop (bearer) or as the web app (cookie). */
import { browser, SITE, signUp, userByEmail, setEmailVerified, type Deployment } from "./helpers";

export interface ApiCall {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export function api(t: Deployment, path: string, call: ApiCall = {}): Promise<Response> {
  return t.fetch(`/api/v1${path}`, {
    method: call.method ?? "GET",
    headers: {
      ...(call.body === undefined ? {} : { "content-type": "application/json" }),
      ...call.headers,
    },
    ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
  });
}

let callers = 0;

export async function signedIn(t: Deployment, email: string, { verified = true } = {}) {
  // A fresh address each time, so the sign-up limit per address never interferes.
  const client = browser(t, `192.0.2.${++callers}`);
  const response = await signUp(client, email);
  const token = response.headers.get("set-auth-token")!;
  const userId = (await userByEmail(t, email))._id;
  if (verified) await setEmailVerified(t, userId, true);
  const bearer = { authorization: `Bearer ${token}` };
  return {
    userId,
    client,
    token,
    /** As the desktop: the signed token, no cookie, no Origin. */
    call: (path: string, call: ApiCall = {}) =>
      api(t, path, { ...call, headers: { ...bearer, ...call.headers } }),
    /** As the web app: the session cookie and the Origin a browser adds. */
    browserCall: (path: string, call: ApiCall = {}) =>
      api(t, path, {
        ...call,
        headers: { cookie: client.cookie(), origin: SITE, ...call.headers },
      }),
  };
}

export async function data<T = Record<string, any>>(response: Response): Promise<T> {
  return ((await response.json()) as { data: T }).data;
}
