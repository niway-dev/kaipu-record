/**
 * Refuses unsigned bearer tokens.
 *
 * `@convex-dev/better-auth`'s Convex plugin installs its own `bearer()` without
 * `requireSignature`, so a bare session id would sign in even though our own `bearer()` asks for
 * a signature. A hook cannot remove a header from the request, so every request loses the
 * unsigned token before Better Auth sees it: it arrives as a request with no `Authorization`.
 *
 * Anything that reads a session from caller-supplied headers (`auth.api.getSession`) must pass
 * them through here; the `handler` of `createAuth` already does.
 */
const BEARER = /^\s*bearer\s+(.*)$/i;

export function withoutUnsignedBearer(headers: Headers): Headers {
  const token = BEARER.exec(headers.get("authorization") ?? "")?.[1]?.trim();
  // Better Auth treats a token without a dot as unsigned and signs it itself.
  if (token === undefined || token.includes(".")) return headers;
  const clean = new Headers(headers);
  clean.delete("authorization");
  return clean;
}
