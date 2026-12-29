---
title: "Step 11: bun run server:init"
description: "Convex backend plan (ephemeral): the in-repo CLI that creates, checks and upgrades a Kaipu server."
sidebar:
  order: 11
---

**Branch:** `feat/server-cli`, on top of `feat/cloud-web-account` · **Depends on:** step 07.

## Goal

From a clean clone, one command creates a working Kaipu server and prints its address:

```bash
bun install
bun run server:init
```

Two more commands keep it running: `server:status` checks it, and `server:upgrade` deploys the current checkout.

## Files

- `scripts/server/{init,status,upgrade}.ts` and `scripts/server/lib/*` (`convex.ts`, `r2.ts`, `prompts.ts`,
  `state.ts`, `redact.ts`), with tests beside them
- Root `package.json`: `server:init`, `server:status`, `server:upgrade`
- `apps/documentation/src/content/docs/features/self-hosting.md`: the guide
- `CONTRIBUTING.md` or `README.md`: one link

## Exemplars

- Rumik `packages/application/src/byoc/secret.ts:33` (`generateAuthSecret`), `envVars.ts:59` and `:135` (variables and
  redaction), `scripts/env-sync-convex.ts`.
- Kaipu `scripts/setup-dev.sh`: it checks tools and prints the install command, and never installs. Do the same.

## What `server:init` does

| Step         | Action                                                                                          | On a second run                                     |
| ------------ | ----------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 1. Tools     | Check Bun, Node and that the repository is installed                                            | same                                                |
| 2. Convex    | `convex login` if needed; choose or create the project; production deployment                   | Reuse the linked project after showing its name     |
| 3. Questions | Server name; allowed emails; Google (optional); Resend (optional)                               | Show current answers; keep them by default          |
| 4. Secret    | Generate 32 random bytes for `BETTER_AUTH_SECRET`                                               | **Never replaced.** A new secret signs everyone out |
| 5. R2        | `wrangler login`; create the bucket; set CORS; open the token page; paste both keys, hidden     | Skip what exists; check the keys                    |
| 6. Probe     | Signed `PUT`, `HEAD`, `DELETE` of a small object                                                | same                                                |
| 7. Deploy    | Set the variables, then deploy the backend and the web app                                      | same                                                |
| 8. Verify    | Read `/.well-known/kaipu.json` and `/api/v1/health`                                             | same                                                |
| 9. Print     | The address; "create your account now"; how to add it to the desktop app; Google's redirect URI | same                                                |

It can stop at any step and continue later. The state is what Convex and R2 report, not a local file.

## Details that decide whether it works

- **R2 keys.** Wrangler cannot create S3 keys for R2. The CLI opens the dashboard page and explains: "Object Read & Write",
  limited to this bucket. R2 must be enabled on the Cloudflare account first, which asks for a payment method
  ([R2 tokens](https://developers.cloudflare.com/r2/api/tokens/)). Say this before asking for the keys.
- **CORS.** Allow `GET`, `HEAD` and `PUT` from the server's own address only. The desktop app and `<video>` need no CORS; the
  rule is for browser requests.
- **Jurisdiction.** Ask only when `--jurisdiction` is given. It changes the endpoint host.
- **Secrets.** Pass each value to `convex env set` through standard input, never as an argument, where other programs could
  see it. Use what the spike proved. Never print a value, even with `--verbose`. Never write one to a file, unless the spike
  chose the temporary-file fallback.
- **Order.** Set the variables before the deploy that needs them. A deployment without them must refuse requests rather than
  accept them (step 02).
- **Defaults.** Do not set `PLANS_ENFORCED` or `STORAGE_QUOTA_ENFORCED`. `SIGNUP_MODE=allowlist` with at least one email.
- **No email provider.** Explain the two effects: no password reset, and addresses are not verified. Because of the second one,
  tell the operator to create their account immediately.
- **Google.** Print the exact redirect URI, `{site}/api/auth/callback/google`, before asking for the client id.
- **Free plan.** Say what will probably run out first: 1 GB of outgoing traffic a month, or 1 million function calls
  ([limits](https://docs.convex.dev/production/state/limits)). Videos do not count: they leave from R2.

`server:status` checks: deployment reachable, discovery valid, required variables present (names only), R2 probe, web app
served, deployed version against this checkout. Exit code 0 only when all pass.

`server:upgrade` shows the target, refuses a checkout with local changes unless `--force` is given, deploys the backend and
then the web app, and runs the status checks.

Flags: `--dev` uses the development deployment, `--yes` accepts defaults, `--dry-run` prints the plan without changing
anything. Without a terminal, a missing answer is an error, not a wait.

## Boundaries

- Not a published package. No telemetry. No change to Infisical: self-hosters do not use it, and maintainers' `env:pull`
  stays as it is.
- Never delete a bucket, a project or a variable. No Cloudflare API token is requested.
- Do not modify files tracked by git. `.env.local`, which Convex writes, is ignored.

## Verification

```bash
bun test scripts/server
bun run server:init --dry-run
bun run verify
```

Tests use fake `convex` and `wrangler` commands: a clean run, a run stopped at each step and continued, an existing bucket, wrong
keys, no terminal, and an assertion that no secret appears in arguments or output.

Real run on an empty Convex project and a new bucket, then a second run that changes nothing, then the desktop app: add the
server, sign in, upload, play, delete.

## Evidence

The transcript of both real runs with secrets redacted, `server:status` with everything right and with a wrong R2 key, and the
time from clone to address.
