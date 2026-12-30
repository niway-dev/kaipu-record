---
title: "Step 01 spike results"
description: "Convex backend plan (ephemeral): answers to the twelve step 01 spike questions with commands, outputs and verdicts."
---

Spike date: 2026-12-29. Pins used: `convex` 1.52.0, `@convex-dev/better-auth` 0.13.1,
`@convex-dev/static-hosting` 0.2.2, `aws4fetch` 1.0.20, `convex-test` 0.0.76, `better-auth`
1.7.32, `@better-auth/electron` 1.7.32. Cloud deployment: `dev:good-snail-741`
(`https://good-snail-741.convex.site`). Local deployment: `anonymous-convex-local`
(`http://127.0.0.1:3211`). All tokens, cookies, keys, signed URLs and email addresses are redacted.

| #   | Verdict                              |
| --- | ------------------------------------ |
| 1   | Go                                   |
| 2   | Go (with a bearer signature finding) |
| 3   | Go                                   |
| 4   | Go                                   |
| 5   | Go                                   |
| 6   | Go                                   |
| 7   | Go (platform header identified)      |
| 8   | Pending credentials                  |
| 9   | Go                                   |
| 10  | Go                                   |
| 11  | Pending credentials                  |
| 12  | Pending credentials                  |

## 1. Better Auth behind registerRoutes without cors or crossDomain

**Question:** _local._ Does Better Auth work behind `registerRoutes(http, createAuth)` without
`cors` and without `crossDomain`, with cookies on the same origin?

**Command:** local deployment with `authComponent.registerRoutes(http, createAuth)` (no `cors`,
no `crossDomain`); then with `curl` against `http://127.0.0.1:3211`:

```bash
SITE=http://127.0.0.1:3211
curl -sS -D headers.txt -c q1.jar -X POST "$SITE/api/auth/sign-up/email" \
  -H 'content-type: application/json' -H "origin: $SITE" \
  -d '{"email":"<redacted-email>","password":"<redacted>","name":"Q1 Spike"}'
curl -sS -b q1.jar "$SITE/api/auth/get-session"
# save the session cookie, then sign out and replay it
curl -sS -b q1.jar -c q1.jar -X POST "$SITE/api/auth/sign-out" \
  -H 'content-type: application/json' -H "origin: $SITE" -d '{}'
curl -sS "$SITE/api/auth/get-session" -H "cookie: $OLD_COOKIE" -H "origin: $SITE"
curl -sS -c q1-signin.jar -X POST "$SITE/api/auth/sign-in/email" \
  -H 'content-type: application/json' -H "origin: $SITE" \
  -d '{"email":"<redacted-email>","password":"<redacted>"}'
```

**Output:**

```text
sign-up: http=200
set-cookie: better-auth.session_token=<redacted>; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax
set-cookie: better-auth.transfer_token=<redacted>; Max-Age=0; Path=/; HttpOnly; SameSite=Lax
set-cookie: better-auth.convex_jwt=<redacted>; Max-Age=0; Path=/; HttpOnly; SameSite=Lax
signup.user.emailVerified=False
get-session: session_present=True user_email_matches=True
sign-out: {"success":true} http=200
get-session (jar after sign-out): null
get-session (pre-sign-out cookie replayed): null
sign-in: http=200
get-session after sign-in: after_signin_session_present=True
```

**Verdict:** **Go.** Sign-up, sign-in, get-session and sign-out work with a cookie jar on the
same origin; the session cookie is `HttpOnly; SameSite=Lax; Path=/`, and the revoked session stops
working immediately.

## 2. bearer({ requireSignature: true }) and the electron plugin on the Convex adapter

**Question:** _local._ Do `bearer({ requireSignature: true })` and the `@better-auth/electron`
server plugin run on the Convex adapter?

**Command:** local deployment with plugins `[bearer({ requireSignature: true }),
electron({ clientID: "kaipu-desktop" }), convex({ authConfig })]` and trusted origins
`kaipu:/`, `kaipu-record://app`, site URL. Node script ran sign-up, email sign-in with the
electron query (`client_id`, `code_challenge`, `state`), `/electron/token`, then `get-session`:

```bash
node /tmp/opencode/q2.mjs
```

**Output:**

```text
sign-up: 200
sign-in with electron query: 200 has_code= true
redirect_cookie_present= true
electron/token: 200 has_user= true has_token= true set-auth-token_present= true signed_prefix_matches= true
reuse same code: 404
get-session with signed bearer: 200 authenticated= true
get-session with unsigned session id: 200 authenticated= true
```

Follow-up check on the unsigned token (`node /tmp/opencode/q2b.mjs`):

```text
exchanged.token dots= 0 len= 32
signed dots= 1 len= 77 startsWith token+dot? true
signed equals token? false
raw status 200 body keys [ 'session', 'user' ]
signed status 200 has user true
tampered status 200 body null
```

**Verdict:** **Go** for the pass criteria: `/electron/token` exchanges a PKCE-bound code for a
new session, `set-auth-token` carries the signed token, and that signed token authenticates
`get-session`. **Finding for step 02:** the Convex plugin unconditionally installs its own
`bearer()` plugin (`src/plugins/convex/index.ts:297`), so even with
`bearer({ requireSignature: true })` a **bare, unsigned session id** is accepted by
`get-session` (the Convex plugin's bearer hook re-signs it first; tampered dotted tokens are
still rejected). This bypasses the `requireSignature` hardening the current Hono API relies on;
step 02 must either keep accepting that on Convex or add an explicit guard/rejection for
unsigned bearer tokens.

## 3. databaseHooks, account linking and deleteMany contains

**Question:** _local._ Do `databaseHooks` and account linking behave as in
`apps/server-hono/src/lib/account-linking.ts:196`? In particular, does `deleteMany` on
`verification` with `value contains userId` work, when that table has indexes only on `expiresAt`
and `identifier`?

**Command:** local deployment with the repo's `accountLinkingHooks` / `accountOptions` ported to
`convex/accountLinking.ts`, plus a `"use node"` action driving a real Better Auth instance over
the Convex adapter with a stubbed Google token endpoint (only the Google token URL was stubbed;
other fetches passed through so Convex syscalls worked):

```bash
npx convex run q3:runQ3
```

**Output:** (JSON result; Better Auth log lines and user ids omitted/redacted)

```json
{
  "scenario1": {
    "signUpStatus": 200,
    "beforeSessions": 1,
    "callbackStatus": 302,
    "callbackLocation": "/dashboard",
    "accountProviders": ["google"],
    "emailVerifiedAfter": true,
    "afterSessions": 1,
    "sessionReplaced": true,
    "newSessionWorks": true,
    "oldSessionNull": true,
    "passwordSignInStatus": 401,
    "noticeCount": 1
  },
  "scenario2": {
    "linkBeginStatus": 200,
    "pendingVerificationRowsContainingUserId": 1,
    "claimCallbackStatus": 302,
    "verificationRowsContainingUserIdAfterClaim": 0,
    "accountIdsAfterClaim": ["g-real"],
    "lateCallbackStatus": 302,
    "accountIdsAfterLate": ["g-real"]
  }
}
```

**Verdict:** **Go.** Both pre-hijack scenarios from
`apps/server-hono/src/lib/account-linking.flow.test.ts` (line 230 unverified password account,
line 317 link started before the claim) behave as required on the Convex adapter.
`deleteMany` on `verification` with `value contains userId` works: the pending verification row
counts 1 before the claim and 0 after, without an index on `value`, and the late link callback
cannot attach a Google account to the claimed user.

## 4. session.cookieCache under the Convex plugin

**Question:** _local._ Is `session.cookieCache` off under the Convex plugin?

**Command:** configured `session: { cookieCache: { enabled: true, maxAge: 10 * 60 } }` in the
spike auth options, signed up, inspected Set-Cookie, signed out, replayed the pre-sign-out
cookie:

```bash
curl -sS -D q4-headers.txt -c q4.jar -X POST "$SITE/api/auth/sign-up/email" ...
grep -i '^set-cookie:' q4-headers.txt
curl -sS -b q4.jar "$SITE/api/auth/get-session" ...
curl -sS -b q4.jar -c q4.jar -X POST "$SITE/api/auth/sign-out" ...
curl -sS "$SITE/api/auth/get-session" -H "cookie: $OLD_COOKIE"
```

**Output:**

```text
signup http=200
better-auth.session_token=<redacted>; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax
better-auth.transfer_token=<redacted>; Max-Age=0; Path=/; HttpOnly; SameSite=Lax
better-auth.convex_jwt=<redacted>; Max-Age=0; Path=/; HttpOnly; SameSite=Lax
session_data_absent
before_signout_present= True
{"success":true} signout_http=200
null <- replay old cookie after revoke
[WARN] [convex-better-auth] session.cookieCache isn't supported with Convex and has been turned off. Remove it from your Better Auth options.
```

**Verdict:** **Go.** The Convex plugin forces `cookieCache` off (and warns) even when options
enable it, no `session_data` cookie is set, and a revoked session fails on the next request.
No `live-session.ts` port is needed for cookie-cache revocation.

## 5. oRPC OpenAPIHandler inside an httpAction

**Question:** _local._ Does oRPC's `OpenAPIHandler` from `@orpc/openapi/fetch` run inside an
`httpAction` in the default runtime?

**Command:** default-runtime `convex/orpcSpike.ts` with an oRPC contract route
`POST /items/{itemId}/claim`, Zod JSON body, and a `CONFLICT` error; registered on the HTTP
router with `pathPrefix: "/api/v1/"` inside `httpAction`:

```bash
SITE=http://127.0.0.1:3211
curl -sS -i -X POST "$SITE/api/v1/items/item-42/claim" -H 'content-type: application/json' -d '{"name":"ok"}'
curl -sS -i -X POST "$SITE/api/v1/items/item-42/claim" -H 'content-type: application/json' -d '{"name":"conflict"}'
curl -sS -i -X POST "$SITE/api/v1/items/item-42/claim" -H 'content-type: application/json' -d '{}'
curl -sS -i -X POST "$SITE/api/v1/nope" -H 'content-type: application/json' -d '{}'
```

**Output:**

```text
HTTP/1.1 200 OK
content-type: application/json
{"itemId":"item-42","name":"ok"}

HTTP/1.1 409 Conflict
content-type: application/json
{"defined":false,"code":"CONFLICT","status":409,"message":"already claimed"}

HTTP/1.1 400 Bad Request
{"defined":false,"code":"BAD_REQUEST","status":400,"message":"Input validation failed","data":{"issues":[{"expected":"string","code":"invalid_type","path":["name"],"message":"Invalid input: expected string, received undefined"}]}}

HTTP/1.1 404 Not Found
{"error":"not_found"}
```

**Verdict:** **Go.** Path parameter routing, JSON body parsing/validation and a 409 `ORPCError`
all work in a default-runtime `httpAction`; no route-table workaround is needed.

## 6. Static hosting in app-owned root mode

**Question:** _cloud._ Does static hosting in app-owned root mode leave `/api/auth/*` and
`/.well-known/*` alone, and serve deep links such as `/auth/desktop/done`?

**Command:** cloud dev deployment with `app.use(betterAuth); app.use(staticHosting)` (no
`httpPrefix`), `authComponent.registerRoutes(http, createAuth)`, a `/api/` prefix route returning
JSON 404 for unknown paths, and `registerStaticRoutes(http, components.staticHosting)`. Uploaded
`dist/` (index.html with `SPIKE_SPA_INDEX`, `assets/app-abc123.js`) using:

```bash
npx @convex-dev/static-hosting upload --dist ./dist --spa
curl -sS -i https://good-snail-741.convex.site/
curl -sS -i https://good-snail-741.convex.site/auth/desktop/done
curl -sS -i https://good-snail-741.convex.site/assets/app-abc123.js
curl -sS -i https://good-snail-741.convex.site/api/auth/get-session
curl -sS -i https://good-snail-741.convex.site/.well-known/openid-configuration
curl -sS -L -o q6-openid.json -w '%{http_code} %{url_effective}' https://good-snail-741.convex.site/.well-known/openid-configuration
curl -sS -i https://good-snail-741.convex.site/api/x
```

**Output:**

```text
/                         -> 200 text/html; SPIKE_SPA_INDEX present (195 bytes)
/auth/desktop/done        -> 200 text/html; SPIKE_SPA_INDEX present (195 bytes)
/assets/app-abc123.js     -> 200 application/javascript; cache-control: public, max-age=31536000
/api/auth/get-session     -> 200 application/json, content-length: 4, body: null (Better Auth, not HTML)
/.well-known/openid-configuration -> 302 Location: https://good-snail-741.convex.site/api/auth/convex/.well-known/openid-configuration
  followed -> 200 JSON keys: claims_supported, id_token_signing_alg_values_supported, issuer, jwks_uri, response_types_supported, subject_types_supported
/api/x                    -> 404 application/json, {"error":"not_found","path":"/api/x"}
```

**Verdict:** **Go for decision 3.** App-owned root routing leaves `/api/auth/*` on Better Auth
and `/.well-known/*` on its redirect/JSON handler; deep links return the SPA `index.html`;
unknown `/api/x` answers JSON 404 instead of the SPA, and hashed assets get long-lived cache
headers.

## 7. Caller address header and spoofing

**Question:** _cloud._ Which header carries the caller's address, and can a caller forge it?
Send your own `X-Forwarded-For`.

**Command:** cloud deployment exact route `GET /api/echo-headers` returning selected request
headers; requests with no spoof, one `X-Forwarded-For`, a comma chain, duplicate `X-Forwarded-For`
headers, and all common client-IP headers:

```bash
curl -sS https://api64.ipify.org                       # egress IPv6
curl -sS https://good-snail-741.convex.site/api/echo-headers
curl -sS https://good-snail-741.convex.site/api/echo-headers -H 'X-Forwarded-For: 203.0.113.77'
curl -sS https://good-snail-741.convex.site/api/echo-headers -H 'X-Forwarded-For: 198.51.100.1, 203.0.113.77'
curl -sS https://good-snail-741.convex.site/api/echo-headers \
  -H 'X-Forwarded-For: 203.0.113.77' -H 'X-Real-IP: 203.0.113.88' \
  -H 'CF-Connecting-IP: 203.0.113.99' -H 'True-Client-IP: 203.0.113.66'
```

**Output:**

```text
egress IPv6: <redacted>
no spoof:        x-forwarded-for=<egress-ip>  cf-connecting-ip=<egress-ip>  x-real-ip=null  true-client-ip=null  forwarded=null
XFF spoof:       x-forwarded-for=<egress-ip>  cf-connecting-ip=<egress-ip>  (spoof 203.0.113.77 is absent)
XFF chain:       x-forwarded-for=<egress-ip>  cf-connecting-ip=<egress-ip>  (both spoof values absent)
duplicate XFF:   x-forwarded-for=<egress-ip>  cf-connecting-ip=<egress-ip>
CF-Connecting-IP spoof: HTTP/2 403, body: error code: 1000 (Cloudflare rejects the forged header)
All header names seen by the action: accept, accept-encoding, cdn-loop, cf-connecting-ip, cf-ray, cf-visitor, convex-request-id, host, user-agent, via, x-forwarded-for, x-forwarded-host, x-forwarded-proto
```

**Verdict:** **Go with account+email rate limits (as planned).** Cloudflare/Convex sets both
`x-forwarded-for` and `cf-connecting-ip` to the actual connecting IP (matching our egress IPv6
exactly) and strips/replaces client-supplied `X-Forwarded-For` values; forging
`CF-Connecting-IP` is rejected with 403 by the edge. A caller cannot choose the value the
Convex HTTP action sees in `x-forwarded-for` or `cf-connecting-ip`; use one of those platform-set
headers, and still rate-limit by account and email as planned because an attacker can rotate IPs.

## 8. R2 adapter signing inside a Convex action

**Question:** _local + R2._ Does the adapter in `packages/infra-storage/src/r2-storage.ts` sign
inside a Convex action?

**Command:** local deployment copied `packages/infra-storage/src/r2-storage.ts` unchanged and
called `createR2Storage({ ...dummy credentials... }).createUploadTicket(...)` in a
default-runtime action:

```bash
npx convex run r2Spike:signOnly
```

**Output:**

```json
{
  "signed": true,
  "host": "0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
  "path": "/dummy-bucket/spike/r2-sign-only.bin",
  "queryParamNames": ["X-Amz-Algorithm","X-Amz-Credential","X-Amz-Date","X-Amz-Expires","X-Amz-Signature","X-Amz-SignedHeaders"],
  "headerNames": ["content-length","content-type","if-none-match","x-amz-checksum-sha256"],
  "expiresAtValid": true
}
```

**Verdict:** **Pending credentials.** Signing with `aws4fetch` bundles and runs in the default
Convex runtime action (the signed URL and signature are redacted above). The live bucket checks
(`PUT`, `HEAD`, `GET`, `DELETE`, and the second `PUT` refusal) were not run because the test R2
bucket and token are not available yet; the production bucket in `apps/server-hono/.env` was not
touched.

## 9. React Email and Resend bundle and render

**Question:** _local._ Do React Email and the Resend client bundle and render?

**Command:** local deployment with the repo's verify-email template (en and es), using the
versions actually resolved by the repo lockfile (`@react-email/components` 0.0.36,
`@react-email/render` 1.4.0, `resend` 4.8.0, `react`/`react-dom` 19.2.3) in a default-runtime
action and in a `"use node"` action:

```bash
npx convex run emailSpike:renderVerify       # default runtime
npx convex run emailSpikeNode:renderVerify   # "use node"
```

**Output:** (identical in both runtimes)

```json
{
  "resendClientConstructed": true,
  "en": {
    "subject": "Verify your Kaipu email",
    "htmlLength": 2859,
    "textLength": 1013,
    "htmlHasUrl": true,
    "textHasUrl": true,
    "htmlHasLocalizedHeading": true
  },
  "es": {
    "subject": "Verifica tu correo de Kaipu",
    "htmlLength": 2847,
    "textLength": 1006,
    "htmlHasUrl": true,
    "textHasUrl": true,
    "htmlHasLocalizedHeading": true
  }
}
```

Note: an earlier trial with `@react-email/render` 1.0.5 (not the lockfile resolution; chosen
because `packages/infra-email/package.json` declares `^1.0.5`) failed at deploy analysis in the
default runtime (`Failed to analyze ... ReferenceError: MessageChannel is not defined` from
`react-dom/server.browser`) and at runtime in `"use node"` (`renderToPipeableStream is not a
function`) because 1.0.5 accesses named exports from a dynamic `react-dom/server` import. The
repo's locked 1.4.0 uses `import("react-dom/server").then((m) => m.default)`, which works in
Convex.

**Verdict:** **Go.** A verification email renders to HTML and plain text in both languages and
the Resend client constructs in both the default runtime and a `"use node"` internal action.
Use `"use node"` for sending as planned if a future dependency update reintroduces Node-only
behaviour.

## 10. Setting a Convex env variable from standard input

**Question:** Can the pinned CLI set a variable from standard input:
`printf %s "$V" | npx convex env set NAME`?

**Command:** cloud dev deployment, pinned `convex` 1.52.0; value generated with `openssl rand
-hex 16` in a shell variable (never printed, never passed as an argument), piped on stdin:

```bash
V=$(openssl rand -hex 16)
printf %s "$V" | npx convex env set SPIKE_ENV_STDIN_TEST
npx convex env get SPIKE_ENV_STDIN_TEST   # compared silently with $V
npx convex env list
npx convex env remove SPIKE_ENV_STDIN_TEST
```

**Output:**

```text
set_exit=0
✔ Successfully set SPIKE_ENV_STDIN_TEST (on dev deployment good-snail-741)
leak_in_output=no
value_len=32
stored_matches=yes
SPIKE_ENV_STDIN_TEST
removed=yes
```

**Verdict:** **Go.** The value is stored, matches on read, appears in neither the CLI arguments
(it is only the name argument) nor the command output, and `env remove` cleans it up. No
`--from-file` workaround is needed.

## 11. Owner-scoped R2 token limited to one bucket

**Question:** _cloud._ Does an owner-scoped R2 token limited to one bucket allow list, put, head
and delete?

**Command:** not run.

**Output:** Not run — the test R2 bucket and its "Object Read & Write" token are not available
yet. The planned check uses `aws4fetch`/the existing `createR2Storage` adapter against the test
bucket: list keys, PUT an object, HEAD it, GET it, DELETE it, and confirm an out-of-scope bucket
is refused; credentials will be read only from the environment for that run.

**Verdict:** **Pending credentials.** Nothing was verified; the production bucket in
`apps/server-hono/.env` was not used.

## 12. Full desktop Google sign-in flow

**Question:** _cloud, desktop._ Does the full Google flow work: system browser, deployment page,
`127.0.0.1` listener, exchange? A Node script may stand in for the app.

**Command (prepared pieces only):** the test Google OAuth client and redirect URI are not
available. Prepared and ran locally: a Node script that binds an HTTP listener on
`127.0.0.1:<ephemeral>`, receives a one-time electron code and state, and exchanges it at
`/electron/token` with the PKCE verifier (the deployment page `/auth/desktop/done` was verified
as a served deep link in question 6):

```bash
node /tmp/opencode/q12-loopback.mjs
```

**Output (local stand-in; no Google redirect):**

```text
signup_status= 200 minted_code= true
loopback_bind= 127.0.0.1:33729 listener_status= 200 received_code_matches= true received_state_matches= true
exchange_status= 200 session_token_returned= true signed_bearer_returned= true
```

**Verdict:** **Pending credentials.** The loopback listener, PKCE/state relay and
`/electron/token` exchange work locally (question 2 and the script above), and the deployment
deep-link page is served by static hosting (question 6). The real Google consent step (system
browser -> Google -> deployment callback -> loopback -> exchange on the cloud deployment) could
not be run without the test Google client id/secret and registered redirect URI.
