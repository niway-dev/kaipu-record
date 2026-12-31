---
title: Server profiles
description: Which server the desktop app talks to - Kaipu Cloud or one a person added - how a server is added, switched and removed, and what stays separate per server.
lastVerified: 2026-12-30
paths:
  - apps/kaipu-record/src/main/servers
  - apps/kaipu-record/src/shared/server-context.ts
  - apps/kaipu-record/src/shared/types/servers.ts
  - apps/kaipu-record/src/renderer/src/features/servers
  - apps/kaipu-record/src/renderer/src/pages/settings/server-settings.tsx
  - scripts/check-release-server-url.sh
---

## What it does

The app talks to one server at a time: Kaipu Cloud, built into the build, or a server a person added
in Settings → Server by its address. Adding reads the server's discovery document, shows its name
and address, and warns that its owner can see everything uploaded to it. Switching restarts the app.
Removing forgets a server and signs out of it; the library on this computer is never touched. The
server in use, or about to be, cannot be removed, and one whose folder cannot be deleted stays
listed. The sign-in page names the server and links to change it.

## How it works

1. `userData/servers.json` (owner-only, written atomically) holds the added servers and which one is
   active. The origin is a server's identity. Kaipu Cloud comes from `MAIN_VITE_SERVER_URL`, is
   always listed, never written and never removable. In a release build it is `https://kaipu.app`,
   the website that passes requests to Kaipu Cloud; its web address is the same one.
2. Main reads the active server once, before any window exists, and builds every client and every
   file path from that one profile. Windows get it as a launch argument.
3. Each server has its own folder, `userData/servers/<first 16 hex of sha256(origin)>/`: the session
   (`auth.enc`), the upload queues (`cloud-transfers/`), the cloud catalog cache (`cloud/`),
   `ops-flags.json` and what the server last said about itself (`discovery.json`). Settings, the
   library, models and the device id are shared.
4. An address gets `https://` when it has no scheme. The app then reads
   `GET /.well-known/kaipu.json` and accepts it when it matches the schema, the product and a protocol
   version the app knows. The sign-in screen reads its methods the same way.
5. A switch saves the choice and restarts through the quit guards, so a recording or an export asks
   first; keeping the app open takes the choice back.
6. At launch the app asks the active server again; the answer takes effect at the next launch. When a
   custom server does not answer, Settings says so.
7. What an item records about its cloud copy is the publishing account's id. Trash shows "Uploaded to
   another account or server" for a copy this session does not own, and deletes it only when the
   owner is signed in.

## Modes & flags

- **Uploads:** on a custom server its discovery document decides alone. On Kaipu Cloud the
  `cloud-uploads` flag decides, and is overruled when the server says it cannot take uploads.
  `resolveServerUploads` is the one rule for main and the renderer.
- **Custom servers** show no plan name, billing or kaipu.app terms.
- **Admin mode and ops flags** come from the active server.

## Contracts

- **A bearer is never sent to an origin other than the one that issued it.**
- **The discovery read sends no cookie and no bearer,** takes at most 5 s and 64 KB, and refuses a
  redirect to another origin, naming it. A redirect to anything but a web address is not Kaipu.
- **Plain `http` is accepted only for `localhost` and `127.0.0.1`.** No user name, path, query or
  fragment; no certificate exceptions.
- **An https server's web address is https too,** because the browser sign-in opens it with the
  challenge. A document or a saved `discovery.json` that says otherwise is refused.
- **A missing `servers.json` means Kaipu Cloud. A damaged one does too,** and is kept beside it as
  `servers.json.damaged-<time>`. A list that cannot be read or moved aside is left in place, and
  nothing is written over it until the next launch.
- **Analytics never carry another server's address, host or name, nor an account id of it,** its
  web address and an address still being checked included. Events say `server_kind`: `kaipu-cloud`
  or `custom`.
- **An upload queued for one server waits while another is active** and resumes on return.

## Decisions

- **Profiles are keyed by origin:** the origin is what a token is safe to be sent to, and a name is
  the owner's text. _Rejected:_ keying by name or a generated id. _Reopen when:_ a server has to move
  to a new address and keep its session and queue.
- **Kaipu Cloud's origin is `https://kaipu.app`,** the website in front of its Convex deployment,
  and every release build job refuses any other value. It had to be settled before the first release
  with server profiles: the origin names the data folder, so changing it later signs everyone out and
  leaves queued uploads behind. _Rejected:_ the deployment's `*.convex.site` address (tied to one
  deployment) and `cloud.kaipu.app` (needs Convex Pro). _Reopen when:_ Kaipu Cloud must move to
  another address, which needs a profile migration first.
- **Switching restarts the app:** nothing built for one server can outlive the switch. _Rejected:_
  rebuilding every client and cache live. _Reopen when:_ people switch often enough that a restart
  is the complaint.
- **One server per run:** no mixed catalog, queue or account. _Rejected:_ two servers at once, and
  moving items between servers. _Reopen when:_ a person needs both libraries in one view.
- **Kaipu Cloud's session moved into its own folder with no migration:** the desktop release was on
  hold, so nobody had a session to keep. _Rejected:_ a one-off move of `auth.enc`.
  _Reopen when:_ not applicable after the first release with this layout.
- **The list of servers stays on this computer:** a synced list would need an account on some server.
  _Reopen when:_ people ask for it on a second computer.

## Gotchas

- **Copy that names Kaipu Cloud is not all server-aware:** the Sweep sheets and some verification
  text still say it on a custom server.
- **"Uploaded to another account or server" shows only in Trash,** the one place that records which
  account published a copy.
- **A test harness that seeds a session or ops flags writes into the server's folder,** not the root
  of `userData`.
