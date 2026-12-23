# Code review

Review of the whole repository (server, OSC bridge, both React apps, build and Docker files) carried out on the `chore/cleanup-docs-backlog` branch.

Rule followed: only changes that are **safe and don't change the intended behaviour** were applied. Everything else is listed under [Open issues](#open-issues) with a priority and, where relevant, a link to the [backlog](BACKLOG.md).

**Priorities:** **P0** crash / data loss / security hole reachable from the network · **P1** wrong behaviour likely during a show · **P2** wrong behaviour in edge cases, performance, maintainability · **P3** cosmetic / hygiene.

A dedicated **[security review](#security-review)** followed the first pass: its findings (`SEC-xx`) are in the second half of this document. It closed CR-25, CR-37 and CR-43 and the runtime part of CR-26.

A **[remediation](#remediation)** pass came later (branch `fix/playback-stability-and-ops`, plan in [REMEDIATION_PLAN.md](REMEDIATION_PLAN.md)): it closed CR-11, CR-12, CR-13, CR-14, CR-32, CR-39 and CR-41 and part of CR-27, CR-28, CR-29, CR-34, CR-35 and CR-44, together with the new bugs it found.

Then came **[robustness](#robustness)**, with the reconnection race (CR-10) and the state lost on restart (CR-31), and the **[move to Vite](#vite)**, which closed CR-26, CR-33, CR-34 and part of CR-35 and CR-40. The branch then got its **[unit tests](#unit-tests)**, two **[external reviews](#external-reviews)**, a **[code quality review](#code-quality)**, an **[optimization review](#optimization)**, which closed CR-29, a **[readability review](#readability)** and a **[second security review](#security-2)** (SEC-15 to SEC-18). The result was then tried [in real browsers](#browser-run).

## Baseline (before the changes)

| Check | Result |
|-------|--------|
| `npm install` | OK on Node 24.17 / npm 11.13. Many deprecation warnings (workbox 6, eslint 8, babel proposal plugins, svgo 1, rimraf 3, glob 7, inflight...): all from `react-scripts` and workbox. |
| `npm audit` | **101 vulnerabilities: 4 critical, 36 high, 56 moderate, 5 low.** Critical: `cross-spawn`, `shell-quote`, `websocket-driver` (build toolchain via `react-scripts`), `proxy-addr` (runtime via `express`). |
| `npm outdated` | React 18 -> 19, Express 4 -> 5, node-osc 9 -> 11, concurrently 8 -> 10, workbox 6 -> 7, testing-library majors; patch updates for express, socket.io, selfsigned, nodemon, cors. Nothing was updated. |
| `npm run build:all` | OK, no ESLint warnings. Warnings: `DEP0176 fs.F_OK` (react-scripts on Node 24), "browserslist data is 12 months old". |
| `npm start` | Server and bridge start. The bridge's first connection attempt fails (it starts before the server) and succeeds on retry. |
| `GET /api/videos` on a fresh clone | **500**: `server/static/videos` didn't exist. |
| `registerClient` emitted without payload | **Server process crashed** (`TypeError: Cannot destructure property 'suggestedId' of 'undefined'`). |
| `GET /videos/../src/app.js` | 404: path traversal blocked by `express.static`. |
| `npm run dev` | CRA dev server stops: "Something is already running on port 3000". |

## Fixed

| ID | Prio | Problem | Fix |
|----|------|---------|-----|
| CR-01 | P0 | **Any device on the network could crash the server** with one malformed Socket.IO message (`registerClient` or `adminCommand` without a payload): a throw inside a Socket.IO listener is an uncaught exception. | Every payload is validated (`protocol.js`); every handler is wrapped in `safe()`, which logs instead of crashing. Verified with malformed payloads. |
| CR-02 | P0 | `clientStatusUpdate` trusted the `clientId` argument and merged **any** object into the record: any socket could overwrite any screen's state, including `socketId`, `clientId` and `status` (breaking command delivery). | Updates are accepted only from the socket bound to that client; only known fields with the right type are kept (`sanitizeStatusUpdate`). |
| CR-03 | P1 | `adminCommand` was not validated: unknown commands were forwarded to every screen, and `opacity` of any type (e.g. `NaN` from a malformed OSC message, or a string) was stored and shown in the admin. | Command must be in the known list; `targetClientId` a non-empty string; `videoId` string or null; `opacity` a number in 0..1 for `setOpacity`. Invalid commands are ignored with a `WARN`. |
| CR-04 | P1 | `GET /api/videos` returned 500 and screens got no video on a fresh clone, because `server/static/videos` was git-ignored and never created. | `server/static/videos/.gitkeep` tracked (contents still ignored); the Docker image creates the folder. |
| CR-05 | P1 | **Docker image didn't serve the frontends**: the build stages wrote to `server/static/*` but the final stage copied `client-webapp/build` and `admin-frontend/build`, paths the server doesn't read. It only worked if local builds happened to be in the build context. | Final stage copies `server/static/client-webapp` and `server/static/admin-frontend` from the builders. Also: `npm ci` from `package-lock.json` (reproducible), `EXPOSE 9000/udp`, videos/certs/builds/.env excluded from the context, folders for volumes created. *Not verified with a real `docker build` at the time (Docker daemon not running on the review machine); built and run for real during the [remediation](#remediation-verification).* |
| CR-06 | P1 | `start.sh` checked out with CRLF on Windows (`core.autocrlf`) breaks inside the Linux container. | `.gitattributes`: `*.sh` and `Dockerfile` always LF. `start.sh` also forwards `SIGTERM`/`SIGINT` so `docker stop` doesn't wait 10 s. |
| CR-07 | P2 | Admin: `fetchVideos` depended on `selectedVideoId`, so **every change of the global video selector disconnected and reconnected the admin socket** (the socket effect depended on `fetchVideos`). | Functional state update, `fetchVideos` created once. |
| CR-08 | P2 | Hardcoded configuration: port of the bridge target (`https://localhost:3000`), certificate paths, OSC host/port, static paths, and a **hardcoded LAN IP** (`192.168.68.118`) printed in the startup log. | `server/src/config.js` + `.env.example`; same defaults. The startup log lists the real LAN addresses (or `PUBLIC_HOST`). |
| CR-09 | P2 | Scattered `console.*` with inconsistent prefixes, no levels. | `utils/logger.js`: timestamp, level, scope; `LOG_LEVEL`. Per-event noise moved to `debug`. |
| CR-15 | P2 | `client:build` used `set PUBLIC_URL=/client&&`, a Windows `cmd` construct (on Linux/Docker `set` does something else). | Removed: `"homepage": "/client"` already sets the same base path. Build output verified identical (`/client/static/...`). |
| CR-16 | P2 | Video listing duplicated in `videos.routes.js` and `clients.service.js`. | `services/videos.service.js`, used by both. Same output and same error behaviour (500 on the REST route, empty list + log elsewhere). |
| CR-17 | P2 | Server: `EADDRINUSE` and other listen errors were unhandled; odd `module.exports` reassignment after an async start. | Listen errors reject `startServer()`, which logs and exits with code 1. Exports removed (nobody imported them). |
| CR-18 | P3 | Admin in development pointed to `http://localhost:3000`, but the server is HTTPS only: the dev admin could never connect. | Defaults to `https://localhost:3000`, overridable with `REACT_APP_SERVER_URL`. Production unchanged. |
| CR-19 | P3 | Client: video URLs were built with the raw file name: files containing `#` or `?` couldn't be loaded. | `encodeURIComponent`. |
| CR-20 | P3 | Client: every tap called `requestFullscreen` again, and the returned Promise was never handled (unhandled rejection when the browser refuses). | Skipped when already fullscreen; rejection caught and logged. |
| CR-21 | P3 | Client: deprecated `onKeyPress` on the nickname input. | `onKeyDown` (same behaviour for Enter). |
| CR-22 | P3 | Bridge: after 5 failed reconnections it stayed silently disconnected; no `SIGTERM` handling; numeric `/command/setTarget` arguments; log said "Client Connessi" while counting disconnected ones too; the Resolume trigger was a hardcoded `case`. | Clear error when reconnection gives up; `SIGTERM` handled; target converted to string; "Client registrati" with status; triggers in a `CLIP_TRIGGERS` table. |
| CR-23 | P3 | Dead files: `server/index.js.old`, CRA `logo.svg` (x2), `App.test.js` (x2, testing the CRA template text "learn react"), `setupTests.js` (x2), `reportWebVitals.js` (x2, called without a callback, so a no-op), `admin-frontend/README.md` (CRA template). | Removed after checking nothing references them. `Readme.md` renamed to `README.md`. The `App.css` files are real styles, not boilerplate: kept. |
| CR-24 | P3 | `.gitignore` / `.dockerignore` incomplete (nested `node_modules`, `.env.*`, keys, logs; Docker context included videos and certificates). | Rewritten. |

## Open issues

Sorted by priority. "Backlog" points to the item that would solve it. The issues closed by the [remediation](#remediation) were moved to its table.

| ID | Prio | Area | Problem | Suggested fix | Backlog |
|----|------|------|---------|---------------|---------|
| CR-27 | P2 | server | **Target state and reported state share the same fields** (`currentVideo*`, `opacity`, `clientVideoStatus`): the admin sees whichever arrived last, so a command is shown as applied before the screen confirms it. Since the [remediation](#remediation) a screen reports only the fields that changed, so a report no longer puts stale values back over a pending command. | Split `desired` and `reported` state; show both in the admin. | [G1](BACKLOG.md#g1), [F2](BACKLOG.md#f2) |
| CR-28 | P2 | client | Commands that arrive while a video is loading rely on one flag (`shouldAutoplayAfterLoad`) and on `<video key>` remounting. The [remediation](#remediation) made every command set the flag consistently (same-video commands and `updateState` included), but there is still no command queue or explicit state machine. | Small state machine for loading/playing. | [B2](BACKLOG.md#b2) |
| CR-29 | P2 | perf | **Full-list broadcast**: every `clientStatusUpdate` and every `adminCommand` sends the full client list to the admin room (with `ADMIN_TOKEN` set, screens do not receive it; without a token every socket is in the admin room). *Done in the [remediation](#remediation):* the opacity slider is throttled (25 commands per second per screen) and the extra `/api/clients` fetch after each command is gone. **Fixed** in the [optimization review](#optimization): at most one list every 50 ms, none to the screens. | Send diffs. | [X3](BACKLOG.md#x3) |
| CR-30 | P2 | perf | The videos folder is read synchronously (`readdirSync`) on every registration, video command and list request. Fine for tens of files, blocks the event loop on slow disks. *[Measured](#optimization):* under 1 ms with 200 files on a local disk, left as it is. | Cache the list, refresh with `fs.watch`. | [X3](BACKLOG.md#x3) |
| CR-35 | P2 | client | There is no offline cache of the videos (the unused service worker code was removed with the [move to Vite](#vite)). The status shown as "Catalogo video" (it was "Download"; field `videoDownloadStatus`) only means "video list fetched". | New service worker with explicit video pre-caching and real progress. | [G3](BACKLOG.md#g3) |
| CR-36 | P2 | server | No real synchronisation: commands are executed on arrival. | Shared clock, scheduled start, drift correction. | [B1](BACKLOG.md#b1)-[B4](BACKLOG.md#b4) |
| CR-38 | P3 | server | SPA fallback: a missing asset under `/admin/static/...` returns `index.html` with 200 instead of 404. | Fallback only for paths without an extension. | |
| CR-40 | P3 | frontends | The icons are still the CRA ones (names and descriptions were fixed with the [move to Vite](#vite)). | Real icons. | |
| CR-42 | P3 | all | Mixed languages: UI, logs and connection statuses (`Connesso`/`Disconnesso`, which are part of the protocol) in Italian; code and docs in English. | Decide on i18n; use English enum values in the protocol and translate in the UI. | [A3](BACKLOG.md#a3) |
| CR-44 | P3 | tests | No test opens a real browser. The server has integration tests and, with the two React apps, [unit tests](#unit-tests); real playback, autoplay rules, fullscreen and layout are checked by hand. | Browser harness with simulated screens. | [A4](BACKLOG.md#a4) |

## Verification of this branch

- `npm run build:all`: OK, no ESLint warnings.
- `npm start`: server and bridge start; admin and client pages and bundles are served (`200`).
- Protocol test with simulated Socket.IO clients and a real OSC message (10 checks, all passing): server survives malformed payloads; registration returns `updateState` with a generated id; a foreign socket can't update another client; own updates applied with unknown fields and invalid opacity dropped; unknown command and invalid opacity not delivered; path-like `videoId` doesn't change the video; `setOpacity` by nickname delivered; OSC `/command/pause` reaches the client.
- Not verified: `docker build` (Docker daemon not running), and the React UIs in a real browser (the self-signed certificate must be accepted by a person).

---

## Security review

Second pass, focused on security only: server, OSC bridge, both React apps, build and Docker files, dependencies.

**Threat model.** The server runs on a local network. Usually the network is dedicated to the show; sometimes it is **shared** (a venue Wi-Fi), and then every other device on it is untrusted, and so is every web page opened in a browser on that network (a page can make that browser talk to the server). Screens are phones and browsers that connect without credentials. The operator's machine, Resolume/TouchDesigner and the videos folder are trusted.

**Rule followed.** Nothing may break a plain local installation: with no configuration the server works as before (verified by a test). Protections that need a decision from the operator are **opt-in** (`ADMIN_TOKEN`, `OSC_ALLOWED_SOURCES`, `ALLOWED_ORIGINS`); the others have defaults far above normal use and can be changed or turned off. Reference: [CONFIGURATION.md](CONFIGURATION.md#security); checklist for a shared network: [DEPLOYMENT.md](DEPLOYMENT.md#on-a-shared-network).

Priorities as above (P0-P3).

### Baseline (before the fixes)

Each line was reproduced against the unmodified code with a script acting as a device on the network.

| Check | Result |
|-------|--------|
| `registerClient` with `suggestedId: "__proto__"`, then `clientStatusUpdate("__proto__", {...})` | `Object.prototype` polluted (`status`, `socketId`, `nickname`, `opacity`, `error`...). An `adminCommand` `setOpacity` **without** `opacity` then passed validation, and at the next log line the **server process crashed** (`TypeError: invalid_argument` writing to stdout). Two messages from any device. |
| `adminCommand` from an anonymous socket | Delivered to every screen. |
| WebSocket connection with `Origin: https://evil.example` | Accepted; `GET /api/clients` answered with `Access-Control-Allow-Origin: *`. |
| One socket sending `registerClient` 6 times, one with a 200,000-character nickname, then disconnecting | 6 records created; 4 stayed *Connesso* forever; the 200 kB nickname was stored and broadcast to every socket at every change. |
| `GET /videos/%E0%A4%A` | `400` with the full stack trace and absolute paths (`C:\...\node_modules\express\...`). |
| `npm audit` | 101 findings; 10 packages loaded by the running server affected (`ws`, `engine.io`, `socket.io-parser`, `body-parser`, `path-to-regexp`: high; `proxy-addr`: critical; `qs`, `express`...). |

### Fixed

| ID | Prio | Problem | Fix | On by default |
|----|------|---------|-----|---------------|
| <a id="sec-01"></a>SEC-01 | P0 | **Prototype pollution, then remote crash.** The client registry was a plain object indexed by an id chosen by the peer, and `__proto__` / `constructor` matched the id pattern: `clients['__proto__']` is `Object.prototype`, which then received every field of the "client". Any device could corrupt the whole process and crash it. | The registry is a `Map`. Client ids must have the shape the server generates (`client-...`). `validateAdminCommand` reads own properties only. Same fix for the OSC `CLIP_TRIGGERS` lookup. | yes |
| <a id="sec-02"></a>SEC-02 | P1 | **No authentication** (was CR-25): anyone who reaches the server can open `/admin` and control every screen. | Optional `ADMIN_TOKEN`. When set, a socket becomes an *admin* only by presenting it in the Socket.IO handshake; `adminCommand` and `requestAdminStateSync` from other sockets are dropped and logged; `GET /api/clients` needs `Authorization: Bearer`. Constant-time comparison; 10 wrong tokens per minute per IP, then that IP is refused for the rest of the minute; the token is never logged. The dashboard shows a token form when the server asks for it and remembers the token in that browser ("Esci" forgets it); the bridge reads the same variable. Without the token set, a warning at startup says the server is open. | **no** (`ADMIN_TOKEN`) |
| <a id="sec-03"></a>SEC-03 | P1 | **OSC is an unauthenticated side door**: the bridge listens on UDP 9000 on every interface and turns any packet into an admin command, token or not. | `OSC_ALLOWED_SOURCES`: only the listed sender IPs are accepted, the others are ignored and logged. The bridge warns at startup when it accepts OSC from any address on a non-loopback interface. Documented: `OSC_LISTEN_HOST=127.0.0.1` when the VJ software is on the same machine. See [SEC-R4](#sec-r4). | **no** (`OSC_ALLOWED_SOURCES`) |
| <a id="sec-04"></a>SEC-04 | P1 | **Any web page could drive the screens through a visitor's browser.** CORS was `*` on REST and Socket.IO, and WebSocket connections are not subject to CORS at all: a page on the internet, opened on a device of the show network, could connect to the server and send commands (also with the token off, i.e. in the default setup). | Origin policy: a browser page may connect only if it is served by this server, runs on `localhost`, or is listed in `ALLOWED_ORIGINS`. Enforced on **every** Socket.IO request (handshake, long-polling, WebSocket upgrade: an engine middleware, because Socket.IO's `allowRequest` only sees the handshake) and in the CORS headers. JSONP long-polling, which would hand a session id to any page through a `<script>` tag, is refused, as are requests marked `Sec-Fetch-Site: cross-site` without an `Origin`. Programs without an `Origin` header (bridge, scripts) are unaffected. | yes |
| <a id="sec-05"></a>SEC-05 | P1 | **Known vulnerabilities in packages the server loads** (runtime part of CR-26): denial of service and memory disclosure in `ws` / `engine.io` / `socket.io-parser`, reachable by any device, plus `express` dependencies. | Patch updates inside the existing version ranges (lockfile only): express 4.22.1 → 4.22.3, socket.io and socket.io-client 4.8.3 → 4.8.4, engine.io 6.6.5 → 6.6.13, ws 8.18.3 → 8.23.4, socket.io-parser 4.2.5 → 4.2.8, body-parser, qs, path-to-regexp, proxy-addr. `npm audit` now reports nothing in the packages reachable from the server and the bridge. | yes |
| <a id="sec-06"></a>SEC-06 | P1 | **Unbounded resources for unauthenticated devices.** A socket could register any number of clients (and leave them *Connesso* forever), with strings of any size (messages up to 1 MB), at any rate; every event made the server re-send the whole list to every socket. A phone with a script could fill the memory and freeze the admin. | One registration per socket. Nickname: control characters removed, max 64 characters. Incoming messages capped at 100 kB. `MAX_CLIENTS` records (default 500; the screen disconnected for longest is dropped first, and a registration refused because every record is connected closes that connection). `MAX_CONNECTIONS_PER_IP` (default 50). Per-socket rate limits: `CLIENT_EVENT_RATE` for screens (default 50/s, bursts of 100) and a much higher `ADMIN_EVENT_RATE` for admin commands (default 500/s, bursts of 1000, so the opacity slider and OSC faders are never limited in practice). | yes (limits configurable, `0` = off) |
| <a id="sec-07"></a>SEC-07 | P2 | **Screen ids exposed and guessable.** The full client list (ids included) was pushed to every socket and readable at `GET /api/clients`; ids came from `Math.random()`. The id is all a device needs to take the place of a disconnected screen. | With `ADMIN_TOKEN` set the list goes to admins only (Socket.IO room + REST token). Ids are generated with `crypto.randomBytes`. Remaining part: [SEC-R1](#sec-r1). | ids: yes; list: with the token |
| <a id="sec-08"></a>SEC-08 | P2 | **A screen could write server-owned and arbitrary state** through `clientStatusUpdate` (CR-02 had limited it to its own record): its connection `status` (so the id/nickname uniqueness checks, which rely on it, could be bypassed), any string for the enumerated fields, any nested object inside `downloadProgress`, strings of any length, and the nickname of another connected screen (was CR-37), hijacking commands addressed by nickname. | `status` is no longer accepted from clients; enumerations are checked against their values; `downloadProgress` is copied field by field; lengths are limited; a nickname in use by another connected screen is refused. | yes |
| <a id="sec-09"></a>SEC-09 | P2 | **Error pages disclosed stack traces and absolute paths** (Express default handler when `NODE_ENV` is not `production`). | Error handler that answers with the status only (`400 Bad Request` / `500 Internal Server Error`) and logs the details on the server. | yes |
| <a id="sec-10"></a>SEC-10 | P2 | **The bridge accepted any TLS certificate** (was CR-43, more serious now that it sends the admin token). | When the server is on the same machine (the default, Docker included) the bridge **pins** the server's certificate, read from `TLS_CERT_PATH`: the TLS handshake must present exactly that certificate (SHA-256 fingerprint) before any request, and so the token, is written. Only the fingerprint counts, not the issuer, the host name or the dates, so the auto-generated certificate keeps working after its 365 days, with no configuration. For a bridge on another machine, `BRIDGE_CA_PATH` points to a copy of the server certificate (pinned) or to a CA (normal verification); without it the old unverified behaviour remains, with a warning, unless `ADMIN_TOKEN` is set, in which case the bridge refuses to start rather than send the token to a server it can't verify. | yes on the same machine |
| <a id="sec-11"></a>SEC-11 | P2 | **No security headers**: the admin could be framed by another site (clickjacking: a disguised click on "Pausa Tutti"), no Content Security Policy, `X-Powered-By` disclosed the framework. | `Content-Security-Policy` (same-origin scripts and media, no framing by other sites), `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`; `X-Powered-By` removed. | yes |
| <a id="sec-12"></a>SEC-12 | P3 | **Log injection**: nicknames, targets, video ids and OSC addresses were written to the log as received; a new line forged log entries, escape sequences reached the operator's terminal. | The logger escapes control characters in string arguments and cuts them at 500 characters (stack traces of `Error` objects are untouched), and no longer interprets `%s`-style placeholders, so peer text can't act as a format string. The refusal messages (origin, connection cap, dropped events) are limited to one per second per peer. | yes |
| <a id="sec-13"></a>SEC-13 | P3 | The generated **private key** was written with default permissions (world readable on Linux/macOS). | Written with mode `0600` (and `chmod` when a key is regenerated over an old file). Existing key files are not touched: `chmod 600 cert/server.key` once, or delete `cert/` to regenerate. | yes (new keys) |
| <a id="sec-14"></a>SEC-14 | P3 | Unneeded attack surface: a JSON body parser on an API that never reads a body; the Socket.IO client bundle served at `/socket.io/socket.io.js` although both frontends bundle their own. | Both removed. | yes |

### Not fixed: residual risks

Things this review did **not** solve, with the reason. None of them lets a stranger control the screens once `ADMIN_TOKEN` is set and OSC is restricted.

| ID | Prio | Risk | Why it is still there / what to do |
|----|------|------|-------------------------------------|
| <a id="sec-r1"></a>SEC-R1 | P2 | **Screens are not authenticated.** Anyone on the network can register as a screen: fake screens appear in the admin (up to `MAX_CLIENTS`). *Done with [CR-10](#cr-10):* knowing the id of a disconnected screen is no longer enough to take its place, the screen's secret is needed too (screens that send no secret are not protected). A fake screen can still take the **nickname** of a screen that is offline at that moment: when the real one comes back it gets a `-NNN` suffix, and commands addressed by nickname (OSC `/command/setTarget`) reach the impostor. Nickname uniqueness is checked against connected screens only, on purpose: a device that lost its id must be able to reuse its old name. | What is left needs a "join code" for the screens: [backlog X1](BACKLOG.md#x1). A fake screen receives commands but can't send any. |
| <a id="sec-r2"></a>SEC-R2 | P2 | **Videos and the video list are public** on the network (`/videos/*`, `/api/videos`): screens need them without credentials. | By design. Don't put confidential material in the videos folder on a shared network. A "join code" for screens is in [backlog X1](BACKLOG.md#x1). |
| <a id="sec-r3"></a>SEC-R3 | P2 | **Self-signed certificate.** Every device has to click through a browser warning, so on a shared Wi-Fi a device can't tell the real server from an impostor (ARP/DNS spoofing): an impostor could show its own content on the screens that connect to it, or capture the admin token typed into a fake dashboard. | Can't be fixed in code. Use a certificate the devices trust (mkcert: [DEPLOYMENT.md](DEPLOYMENT.md#https-and-certificates)); accept the warnings before the venue fills up; a warning that comes back during the show is a red flag. |
| <a id="sec-r4"></a>SEC-R4 | P2 | **OSC has no authentication**, and a UDP sender address can be forged by a device on the same network: `OSC_ALLOWED_SOURCES` stops mistakes and casual attempts, not a determined attacker. | Protocol limit. Use `OSC_LISTEN_HOST=127.0.0.1` (VJ software on the server machine), a firewall rule, or a dedicated/wired link for the VJ machine. |
| <a id="sec-r5"></a>SEC-R5 | P2 | **Denial of service is still possible** for a device on the network: many connections from several addresses, many parallel video downloads, floods of handshakes (connections that never complete the Socket.IO handshake are not counted by `MAX_CONNECTIONS_PER_IP`; they expire after 45 s). The limits above only bound what one socket / one address can do; where every device reaches the server from the same address (Docker Desktop, a NAT) they bound everybody together, and ten wrong admin tokens lock all admins out for a minute. In the default no-token mode any device is an admin, so the admin rate limit is the only one that applies to it. | A LAN server can't defend against a hostile LAN; a dedicated network is the answer. |
| <a id="sec-r6"></a>SEC-R6 | P2 | **Docker image**: the processes run as root. *Done:* the build toolchain is no longer in the runtime image ([move to Vite](#vite)). The base image was Node 18 (end of life) until the [remediation](#remediation) moved it to `node:24-alpine`. | Running as a non-root user was not changed: it needs writable `cert/` and videos mounts. `docker run --user node` is the way to try it (the mounted folders must then be writable by uid 1000); untested. The first-start certificate generation, in doubt on Node 18 (`@peculiar/x509`, used by `selfsigned`, declares Node >= 22), was verified on the Node 24 image. [Backlog X2](BACKLOG.md#x2). |
| <a id="sec-r8"></a>SEC-R8 | P3 | **The admin token is a single shared secret**, stored in the dashboard's `localStorage`, with no expiry and no per-person accounts. | Adequate for one operator on their own laptop. Press "Esci" on a machine that isn't yours; change `ADMIN_TOKEN` to revoke it everywhere. |
| <a id="sec-r9"></a>SEC-R9 | P3 | **Origin policy details**: pages on `localhost` of the visiting device are trusted (needed for local development); "same origin" is decided by comparing the `Origin` and `Host` headers, which a DNS-rebinding page could satisfy if the user also clicked through a certificate warning for the attacker's host name. | Accepted: both need unusual conditions on the victim's device, and with `ADMIN_TOKEN` set the page still has no token. |
| <a id="sec-r10"></a>SEC-R10 | P3 | The default configuration is still **open** (no token): a warning is logged at startup, nothing more. | Required by the rule above (local use must not need configuration). |

Looked at and found sound: path traversal on `/videos` and through `videoId` (the id is only ever compared with the real directory listing; `express.static` rejects `..` and dotfiles); XSS in the two React apps (no `dangerouslySetInnerHTML`, no `eval`, URLs built with `encodeURIComponent`; nicknames are rendered as text); secrets in the repository and its history of tracked files (`.env`, `cert/`, keys are git- and docker-ignored; none tracked); the service worker (not registered).

### Changes for existing setups

Only these behaviours differ when nothing is configured:

- A screen's nickname is cut to 64 characters; client ids look like `client-Zk3J9x0a1b_Q` (ids stored by existing screens stay valid).
- A web page served from **another machine** (e.g. the admin dev server opened from a second computer) is refused until its origin is in `ALLOWED_ORIGINS`. Pages on `localhost` and the built `/admin` and `/client` are not affected.
- More than 50 simultaneous connections from one IP, 500 screen records, 50 events per second from one screen or 500 admin commands per second from one socket are refused / dropped (`MAX_CONNECTIONS_PER_IP`, `MAX_CLIENTS`, `CLIENT_EVENT_RATE`, `ADMIN_EVENT_RATE`). Behind Docker Desktop or a NAT, where every device shares one address, raise `MAX_CONNECTIONS_PER_IP`.
- A bridge on the server machine refuses a server whose certificate differs from the local `cert/server.crt` (it used to accept any). A bridge on another machine behaves as before, until `ADMIN_TOKEN` is set: then it needs `BRIDGE_CA_PATH`.
- JSONP long-polling (very old browsers without CORS support) is no longer available.
- Custom controllers that connect over Socket.IO keep working without a token; once `ADMIN_TOKEN` is set they must send `auth: { role: 'admin', token }` ([PROTOCOL.md](PROTOCOL.md#connection-and-authentication)).
- `/socket.io/socket.io.js` is no longer served.

### Verification

- `npm test` (new, [`server/test/security.test.js`](../server/test/security.test.js)): 22 tests against real server and bridge processes, **21 passed, 1 skipped** on the review machine (Windows, Node 26). One test per finding above, one for the unchanged zero-configuration behaviour (anonymous admin command delivered, client list readable), and the bridge end to end (token, certificate pinning, refusal of a different certificate, an expired certificate, refusal to send the token to an unverifiable remote server, OSC allow-list). The skipped one checks the key file mode, which only exists on POSIX systems.
- The baseline script is refused at its second step (foreign origin); its `__proto__` sequence, replayed by a test from an allowed peer, leaves the server running with `Object.prototype` intact.
- **Independent review of the fixes.** A second reviewer, given only the diff, found three real problems in the first version of these fixes, each reproduced by that reviewer with a script against a running server (the browser side of the first one was not run), then corrected and covered by a test: the origin check ran on the Socket.IO handshake only, so a session id obtained without an `Origin` (e.g. through JSONP) could be used from any page; the per-IP connection counter leaked on connections closed during the handshake, eventually locking an address out; and certificate pinning that relied on normal chain validation would have stopped the bridge when the auto-generated certificate expired. It also led to the admin rate limit, the eviction by disconnection time, the closed connection on a refused registration and the bridge's refusal to send the token to an unverifiable remote server.
- `npm run build:all`: OK, no ESLint warnings.
- In a real browser (Chromium on the review machine, certificate errors ignored through DevTools), server started with `ADMIN_TOKEN`: `/admin` asked for the token, refused a wrong one, opened with the right one, listed a screen, and "Esci" forgot the token; `/client` registered, loaded and played a generated test video, and applied play / pause / opacity commands; the Socket.IO WebSocket opened and **no Content Security Policy violation** was reported. Without `ADMIN_TOKEN`, `/admin` opened directly as before.
- `npm run server` + `npm run start:bridge` + `npm run osc:test` without configuration: the three test messages arrive as before; on a first start the bridge retries once and then pins the freshly generated certificate.
- **Not verified:** `docker build` and the Docker image (no Docker daemon); Node 18 (the code uses only APIs available since 18.0, but it was run on Node 26 only); phones and Safari (the CSP and the token form were checked in desktop Chromium only); the key file mode on Linux/macOS; the bridge with a CA-issued (mkcert) certificate, with `BRIDGE_CA_PATH` pointing to a CA, and on a different machine from the server (only the self-signed same-machine cases, valid and expired, were run). The Docker build, the first start in the container and the key file mode on Linux were checked later, on the Node 24 image: see the [remediation](#remediation-verification).

---

## Remediation

Third pass, on the branch `fix/playback-stability-and-ops` (PR #4): the open issues above were re-read together with an independent second reviewer, which confirmed most of them and found new bugs. The findings, their reproduction notes and the phased plan are in [REMEDIATION_PLAN.md](REMEDIATION_PLAN.md); this section records what was fixed and how it was verified. **Phase 1** (playback stability, no protocol change) and the Docker part of **Phase 2** are done. The state model, the reconnection identity and the modernisation (Phases 3 and 4) are open.

Priorities as above (P0-P3). "new" marks a bug found in this pass.

### Fixed

| ID | Prio | Area | Problem | Fix |
|----|------|------|---------|-----|
| <a id="cr-11"></a>CR-11 | P1 | client | The socket effect depended on `clientId` and `nickname`: when the server assigned an id (first start) or changed the nickname (collision), the client **disconnected and reconnected**, registering twice. | The socket is created once per registration; id and nickname are read from refs. |
| <a id="cr-14"></a>CR-14 | P1 | client | **A reconnecting screen could stay paused.** `updateState` with `clientVideoStatus: 'playing'` called `play()` on a `<video>` that didn't exist yet or still had the old source. | `updateState` sets `shouldAutoplayAfterLoad` from the expected status: playback starts at once if that video is already loaded, on `loadeddata` otherwise. |
| new | P1 | client | **Stale values reported right after a command.** The refs read by the socket listeners were updated after the render, and every report carried the full state: a screen could answer `setOpacity 0.25` by reporting opacity `1`, or a video change by reporting the previous video, putting the old value back on the server. | Refs are updated synchronously in the handler, and a report carries **only the fields that changed** (on the server `clientStatusUpdate` was already a partial update). |
| new | P1 | client | `changeVideoAndPlay` on the video already loaded and paused never called `play()`; `changeVideo` on the video already playing did not pause it. | Both commands handle the same-video case. |
| new | P1 | client, admin | `response.ok` was not checked on `GET /api/videos`: on a `500` the admin crashed (`videos.map is not a function`) and the screen reported its catalog as `complete`. | Status and array shape are checked: the admin shows the error and keeps working, the screen reports `error`. |
| new | P1 | server | A command addressed by **nickname** hit the first record with that name, which could be an older, disconnected one: `play` / `pause` / `setOpacity` were dropped and video changes stored on the wrong record. | `getClientByNickname` prefers the connected screen and falls back to a disconnected record only when none is connected. |
| new | P1 | bridge | OSC cues received while the bridge was disconnected were buffered by Socket.IO and **replayed after the reconnection**, possibly in the middle of the show. | Cues (and `/command/getVideos`) are dropped with a `WARN` while disconnected. |
| <a id="cr-12"></a>CR-12 | P2 | client | `videoDownloadStatus` could stay `pending` on the server (admin buttons disabled) when the video list was fetched before the socket had registered. | The catalog status is sent again after every `updateState`. |
| <a id="cr-13"></a>CR-13 | P2 | client | `playing` was reported before `play()` resolved, so the admin showed *playing* on a screen whose autoplay had been refused; load errors were not reported at all. | `playing` is reported from the `<video>` `playing` event only. A refused `play()` and a `<video>` `error` are reported (`paused` / `unknown`, with `error`) and shown in the screen overlay; `AbortError` (a new source interrupting a pending `play()`) is ignored. |
| CR-32 | P2 | ops | The bridge gave up after 5 reconnection attempts; in Docker, if one process died the container kept running with the other. | Bridge and screens retry forever with a growing delay (up to 15 s and 10 s). `start.sh` runs the two `node` processes directly (no `npm` wrapper), stops the other one when either exits and ends the container with a non-zero code; `docker stop` ends both cleanly. |
| new | P2 | server | A video change with an unknown `videoId` still returned its targets, so the screens received the command with their previous video (and `changeVideoAndPlay` started it). | The command is ignored: no state change, no `videoCommand`. |
| new | P2 | admin | Nothing showed that the dashboard had lost the server: commands were silently discarded. The opacity slider sent one command per input event, and every command was followed by a redundant `GET /api/clients` (part of CR-29). | *Server: Connesso / Disconnesso* badge, controls disabled while disconnected; the slider sends at most one command every 40 ms per screen, and always the last value on release; the extra fetch is gone. Each screen's nickname is shown. |
| new | P2 | ops | Docker base image on Node 18: end of life, and a dependency of the certificate generator declares Node >= 22. | `node:24-alpine` in every stage (part of CR-34 and [SEC-R6](#sec-r6)). |
| CR-39 | P3 | admin | The playback status `<span>` used class `playing`/`paused` instead of `status-playing`/`status-paused`, so its colours were never applied. | Prefix added. |
| CR-41 | P3 | client | Very verbose console logging (full state object on every report). | Gone with the full-state reports. |

Also: the overlay line "Download Video" and the admin line "Download" are now "Catalogo video" (CR-35 itself is open: nothing is pre-downloaded), and the notes on CR-29 and CR-44 were corrected (the admin room already existed, the security tests already existed).

### Changes for existing setups

- Custom controllers: an `adminCommand` that changes the video to one that doesn't exist is now ignored entirely; before, the targets still received a `videoCommand` with their current video. A nickname as `targetClientId` now reaches the connected screen with that name instead of the oldest record with it.
- Custom screens are not affected: `clientStatusUpdate` was already a partial update. The bundled client simply stopped sending its full state, and no longer sends `videoDownloadStatus: 'not_supported'` at startup.
- OSC senders: a cue sent while the bridge is disconnected from the server is lost (it used to be delivered late, at the reconnection).
- Docker: the image is based on Node 24, and the container now **exits** when the server or the bridge stops. Run it with a restart policy (`--restart unless-stopped`).

<a id="remediation-verification"></a>
### Verification

On the machine that reviewed the PR (Windows 11, Node 26.12, Docker Desktop 29.9):

- `npm test`: 26 tests (22 security, 4 playback and bridge), **25 passed, 1 skipped** (the key file mode, POSIX only).
- `npm run build:all` with `CI=true`: OK, no ESLint warnings. `sh -n start.sh`: OK.
- **Docker, for the first time**: `docker build` completes and the image runs (Node 24.24.0 on Alpine 3.25). On first start the certificate is generated inside the container (key file mode `0600`), the bridge retries once, pins the certificate and connects; `/client`, `/admin` and `/api/videos` answer `200` from the host. Supervision: `SIGTERM` to the bridge, or `SIGKILL` to the bridge or to the server, stops the container within about a second (exit code 1 when the process had exited cleanly, 137 after `SIGKILL`); with `--restart on-failure` it comes back with both processes; `docker stop` takes about a second and exits with 0. Image size: 1.04 GB (CR-34).
- **Real browser**: headless Chrome driven through the DevTools protocol against a real server process, with two generated H.264 test videos and autoplay allowed by a browser flag. 25 checks, all passing:
  - first start through the nickname form, with the nickname already taken by another screen: one registration, no reconnection, suffixed nickname and id stored by the page, catalog `complete`, first video loaded and paused;
  - `setOpacity` kept by the server and applied; `changeVideoAndPlay` on the same paused video plays it; `changeVideo` on the same playing video pauses it; change to another video with and without play; `pause` and `play`; unknown video ignored; a burst of `changeVideoAndPlay` + `setOpacity` + `pause` ends with the commanded state both on the screen and on the server;
  - a command addressed by nickname reaches the connected screen while an older record with the same nickname is disconnected;
  - page reload while the server state says *playing*: same id, same video, playing again, opacity kept;
  - admin: *Server: Connesso*, nickname and *Catalogo video* shown, `status-*` class on the playback status; 101 slider inputs in about 1.1 s became 27-28 commands and the last value reached the screen;
  - server stopped for 9 s and started again: the admin shows *Disconnesso* with the global buttons disabled, then *Connesso*; the screen reconnects by itself, keeps its id and reports its catalog again;
  - videos folder missing (`/api/videos` answers `500`): the screen reports `error`, the admin shows the message and keeps working.
- **Bridge started before the server**: 5 OSC cues and `/command/getVideos` sent while it was disconnected were all logged as dropped; after the bridge had really reconnected none of them was delivered, and a cue sent afterwards was. (The test in `playback.test.js` checks the drop, but it does not wait for the reconnection before asserting that nothing was replayed; this was checked with a separate script.)
- **Not verified:** phones, tablets and Safari; a browser that really refuses autoplay and a video file that fails to decode (the error paths were read, not triggered); the slider with a real pointer drag (synthetic input events were used); the container as a non-root user. The reconnection race CR-10 is unchanged.

### Left open

Besides the [open issues](#open-issues) above (CR-10, the last P1, was fixed later: [robustness](#robustness)) and Phases 2-4 of the plan, the review of this pass noted:

- `playback.test.js` does not wait for the bridge to reconnect before asserting that no cue was replayed (see above), and no automated test covers the two React apps (CR-44).
- A screen in a hidden tab does not report playback changes (`document.hidden`), so the admin can show an old playback status for it.
- The `error` reported by a screen was not shown in the admin, and never cleared: fixed in the [code quality review](#code-quality) and in the [redesign](#redesign-review).
- A screen fetches the video list once per page load: after a failed fetch (*Catalogo video non letto*) it has to be reloaded.
- A bridge refused by the server (`ADMIN_AUTH_*`) stays alive without reconnecting, so the container supervision does not notice it.
- Outside Docker (`npm start`) nothing stops or restarts the other process when one of the two dies.

---

<a id="robustness"></a>
## Robustness

Fourth pass, on the branch `feat/reconnect-identity-and-persistence`: the issues that can lose the screen assignments during a show ([G1](BACKLOG.md#g1), [G2](BACKLOG.md#g2)).

| ID | Prio | Area | Problem | Fix |
|----|------|------|---------|-----|
| <a id="cr-10"></a>CR-10 | P1 | server, client | **Reconnection race.** A screen that reconnected before the server noticed its old socket had dropped (up to ~45 s: ping interval + timeout) got a **new id** and lost its assignment; the old record stayed *Connesso* until the timeout. | Each screen keeps a random secret and sends it with `registerClient`; the server stores only its SHA-256. With the right secret, a record still bound to another socket is taken over if that socket does not answer `presenceCheck` within 2 s. A socket that answers is a second window of the same browser: it keeps the record and the new one gets its own id, as before. A protected id is refused without its secret, even while disconnected (part of [SEC-R1](#sec-r1)). |
| <a id="cr-31"></a>CR-31 | P2 | server, ops | **No persistence.** A server restart forgot every assignment: the screens came back on the first video, paused. | The registry is saved to `STATE_FILE` (`data/state.json`) with debounced atomic writes and restored, validated, before listening; pending changes are saved on SIGINT / SIGTERM. The secret hashes are saved too, so protected ids stay protected. An unusable file is set aside and never stops the server. |
| new | P2 | server | A screen whose video had been removed from the folder kept being sent the missing file. | On registration it gets the first video, paused, with a `WARN`. |

### Changes for existing setups (robustness)

- Screens already registered keep their id: the secret is stored the first time they reattach. No action needed, except reloading the pages after the update.
- Custom screens that send no `clientSecret` work as before, race included. To benefit from the fix they must send a stable secret **and** answer `presenceCheck` by calling its acknowledgement ([PROTOCOL.md](PROTOCOL.md#presencecheck)).
- The server now writes `data/state.json` in the folder it is started from. `STATE_FILE=` (empty) restores the old behaviour. With Docker, mount `/usr/src/app/data` to keep it when the container is recreated.
- A restart no longer resets the screens: to start from scratch, stop the server and delete the file.

### Verification (robustness)

- `npm test`: 56 tests. Linux (Ubuntu on WSL 2, Node 24): **56 passed**. Windows 11 (Node 24): **53 passed, 3 skipped** (POSIX only: key file mode, save on SIGTERM and on SIGINT). 30 are new, in [`reconnect.test.js`](../server/test/reconnect.test.js) and [`persistence.test.js`](../server/test/persistence.test.js), mostly against a real server process.
- `start.sh` on Linux, stopped with SIGTERM like `docker stop` does: both processes end in 0.2 s and the state is saved, with file mode `0600`.
- `npm run client:build`: OK.
- **Not verified:** the Docker image with the `data` volume; Ctrl+C on a Windows console; the takeover with the real client page in a browser, and with a real network drop on a phone or tablet. The tests simulate the dead socket with a client that does not answer.

---

<a id="vite"></a>
## Move to Vite

Same branch: the two React apps are built with Vite instead of Create React App ([A1](BACKLOG.md#a1)). Addresses, commands (`npm start`, `npm run build:all`), server and OSC are unchanged. `App.jsx` is the old `App.js`, except for the server address of the dev admin.

| ID | Prio | Problem | Fix |
|----|------|---------|-----|
| CR-26, <a id="sec-r7"></a>SEC-R7 | P2 | Dozens of `npm audit` findings, all in the CRA toolchain. | `react-scripts` removed: 0 findings, with and without `devDependencies`. |
| CR-33 | P2 | `npm run dev` did not work. | Dev servers on fixed ports (5173, 5174) that forward API, videos and Socket.IO to the HTTPS server. Hot reload works for the client too. |
| CR-34 | P2 | The runtime image installed the whole frontend toolchain. | `dependencies` holds the six runtime packages only, everything else is in `devDependencies`. `web-vitals`, `@testing-library/*`, `workbox-*` and `rimraf` removed. |
| CR-35 (part) | P2 | Unused service worker code. | Removed. The client still unregisters a worker left by an old version. |
| CR-40 (part) | P3 | "React App" names in the manifests and pages. | Real names and descriptions, `lang="it"`. The icons are still the CRA ones. |

| Measure (Windows 11, Node 24) | CRA | Vite |
|-------------------------------|-----|------|
| `npm run build:all` | 33.8 s | 3.5 s |
| `node_modules` | 376 MB | 105 MB |
| `npm audit` | 64 | 0 |
| Client JS / admin JS, not compressed | 192 kB / 194 kB | 189 kB / 190 kB |

**Changes for existing setups:** Node 20.19+ or 22.12+ is needed to build; run `npm install` after the update; `REACT_APP_SERVER_URL` is replaced by `DEV_SERVER_URL` (development only).

**Verification:** `npm test` on Windows: 62 tests, 59 passed, 3 skipped (POSIX only). The new [`frontend.test.js`](../server/test/frontend.test.js) builds both apps, serves them with the real server and checks every file the pages reference; it also starts both dev servers and connects a screen and an admin through them. **Not verified:** the pages in a real browser, the old browsers in the target list, the Docker image and its size.

---

<a id="unit-tests"></a>
## Unit tests

Same branch: 216 unit tests, 138 for `server/src` and 78 for the two React apps (how to run and extend them: [Testing](DEVELOPMENT.md#testing)). Writing them brought out five bugs, all fixed:

| Where | Problem | Fix |
|-------|---------|-----|
| `admin-frontend` | After the chosen global video was deleted from the folder and the list reloaded, the selector showed the first video but "Carica e Avvia su Tutti" sent the deleted one, which the server ignores. | The choice falls back to the first video, the one shown. |
| `videos.service.js` | A folder named like a video (`x.mp4`) was listed as a video. | Folders are left out; symbolic links still work. |
| `videos.service.js` | Accented letters split the words of a display name: "CaffèLatte". | "Caffèlatte". Only the name shown changes, not the id used by OSC. |
| `protocol.js` | A nickname or an error message cut at its maximum length could end with half an emoji. | The whole emoji is dropped. |
| `protocol.js` | An `adminCommand` whose `command` is an object such as `{ toString: 1 }` threw while the refusal was being written (caught, but logged as an error with its stack). | Refused with a normal warning. |

**Verification:** `npm test` on Windows 11 (Node 24): 278 tests, 274 passed, 4 skipped (3 POSIX only, 1 needs the right to create symbolic links). Linux (WSL 2, Node 24), server unit tests only: 138 passed. To check that the tests notice mistakes, 34 single-line errors were put in the code one at a time (Windows): 32 were caught. The other two are the handling of symbolic links, whose test is the one skipped there, and a timer cleanup without visible effects.

---

<a id="external-reviews"></a>
## External reviews

Same branch, read by two other models (GPT Astra: 14 findings, Claude Mythos: 5, partly the same). All were confirmed in the code. Fixed:

| Where | Problem | Fix |
|-------|---------|-----|
| `client.socket.js` | If the old socket closed during `presenceCheck`, the server still waited up to 2 s. In the meantime the screen counted as disconnected and lost a `play` or `pause`. | The wait ends as soon as the old socket closes. |
| `client-webapp` | A second `/client` window saved its id and nickname over those of the screen, which at the next start came back as the other one. | An extra window keeps its own in `sessionStorage` (`extraWindow` in `updateState`). |
| `client-webapp` | A video that failed while the server was down was never loaded again. | Loaded again at the reconnection, or by a command for the same video. |
| `client-webapp` | With the browser storage full or blocked the screen did not register. | It works, and keeps its identity until the page is closed. |
| `clients.service.js` | With no connected screen of that name, a command by nickname went to the oldest record. Since records survive a restart, that could be a screen replaced long before. | It goes to the one seen last. |
| `clients.service.js` | Id and file name of the video could differ if a custom client reported only one of them. | Both are taken from the same video when the screen registers. |
| `state.store.js` | A change made during the last write before the shutdown was lost. | Written too, unless the disk fails. |
| `state.store.js` | A `savedAt` edited by hand into an object prevented the server from starting. | Counts as unknown. |
| `client.socket.js` | The suffix of a nickname already in use could cut an emoji in half. | The whole emoji is dropped. |
| Tests | Failed and interrupted writes, and the order of the videos by display name, were not really tested. | New `state.store.test.js`; the other tests corrected. |
| Docs | Where playback restarts from, which clients are listed, Node version for the tests, end of `REACT_APP_SERVER_URL`. | Corrected. |

**Left as they are:** the dev servers don't verify the certificate of `DEV_SERVER_URL` (development only, [documented](DEVELOPMENT.md#frontend-development)). Records of screens that never come back stay in the list, also after a restart, until `MAX_CLIENTS` is reached or `data/state.json` is deleted: removing them needs an expiry time or a button in the admin.

**Verification:** `npm test` on Windows 11 (Node 24): 291 tests, 287 passed, 4 skipped (as above). Linux (WSL 2, Node 24), server unit and integration tests except `frontend.test.js`: 204 passed, none skipped. The tests of the code fixes were also run against the previous code, where they fail. **Not verified:** a real browser.

---

<a id="code-quality"></a>
## Code quality review

Same branch, all the server and frontend code read again for duplication, dead code and error handling. Fixed:

| Where | Problem | Fix |
|-------|---------|-----|
| `admin-frontend` | A card could show one video and send another when the one chosen there was no longer in the folder. The choice was made in two places, one of them reading the DOM. | One function, `videoForClient`, for what is shown and what is sent. It skips the videos that are gone. |
| `admin-frontend` | On connection the client list was read over REST: a slow answer could replace a newer list received over the socket. | Asked for over the socket (`requestAdminStateSync`). `GET /api/clients` stays, for other uses. |
| `admin-frontend` | If the token changed while an opacity value was waiting to be sent, the slider of that screen sent only the value at the end of a drag from then on. | The waiting values are dropped with the old connection. |
| `clients.service.js` | The random suffix of a nickname already in use was not checked: it could be in use too. | `uniqueNickname` tries until it finds a free one. |
| `clients.service.js` | The `error` of a screen stayed in its record for ever. | Cleared when its video plays. |
| Both apps | Repeated code (nickname, opacity, sending the waiting value) and a reference never read. | One function each; removed. |

**Verification:** `npm test` on Windows 11 (Node 24): 295 tests, 291 passed, 4 skipped (as above). Linux, same tests as above: 206 passed, none skipped. **Not verified:** a real browser.

---

<a id="optimization"></a>
## Optimization review

Measured with the real server and 20 simulated screens, each answering every command with its status, while an admin moves the opacity of all of them 25 times per second for 4 seconds (Windows 11, Node 24, one run each):

| Client lists sent | Before | After |
|-------------------|--------|-------|
| To the admin | 2100 | 72 |
| To the 20 screens, without `ADMIN_TOKEN` | 42000 | 0 |
| Total size as JSON, without `ADMIN_TOKEN` | 272 MB | 0.4 MB |
| Total size as JSON, with `ADMIN_TOKEN` | 13 MB | 0.4 MB |

All the 2000 commands still reach the screens, and the last list has the final values. The CPU time of the server varied too much between runs to give a figure.

- **CR-29, fixed:** the list is sent at most once every 50 ms, the first change at once and the last one always. Registered screens no longer receive it, with or without a token; they can still send commands and ask for the list as before. Diffs are not needed at this rate.
- **CR-30, measured and left as it is:** one read of the videos folder takes about 0.2 ms with 20 files and 0.7 ms with 200, on a local disk. A cache kept fresh with `fs.watch` would add a way to show an old list for a gain nobody would see. To be looked at again for a folder on a slow or network disk, which was not measured.

**Verification:** `npm test` on Windows 11 (Node 24): 296 tests, 292 passed, 4 skipped (as above). Linux, same tests as above: 207 passed, none skipped. The new test fails on the previous code. **Not verified:** a real browser.

---

<a id="readability"></a>
## Readability review

No change in behaviour:

- **Admin:** the card of a screen and the login form are now components of their own (`ClientCard.jsx`, `LoginForm.jsx`), out of an `App.jsx` that mixed them with the connection.
- **Client:** the handler of `videoCommand`, over 120 lines inside the effect that opens the socket, is now four functions: `adoptIdentity`, `showVideo`, `applyServerState` and `handleVideoCommand`. What is saved in the browser moved to `identity.js`.
- **Server:** the choice of the video for a screen that comes back is a function, `refreshClientVideo`, with two cases instead of three overlapping conditions.

The rest of the server was read again and left as it is.

One test failed now and then (2 runs out of 7): `frontend.test.js` deleted its temporary folder while the Vite dev server was still writing there. It now waits for the dependencies of the page, and checks that they are served: 40 runs out of 40 passed.

**Verification:** same tests and same results as in the optimization review, on Windows and Linux. **Not verified:** a real browser.

---

<a id="security-2"></a>
## Second security review

The whole branch was read again as a device on the network would see it, and the suspicions were tried against the real server. Every fix is on by default and needs no configuration.

| ID | Prio | Problem | Fix |
|----|------|---------|-----|
| <a id="sec-15"></a>SEC-15 | P2 | **Any device could block the server with `requestVideoList`**: each request read the videos folder synchronously. With 200 videos and 45 sockets sending 50 requests per second each, one `GET /api/clients` took 15 seconds. | These requests read the folder at most once per second: same flood, median 37 ms, max 146 ms. Commands still read it every time, so a video just copied can be used at once. |
| <a id="sec-16"></a>SEC-16 | P2 | **Fake screens could erase the assignments of the real ones that were switched off**: a full registry forgot the screen gone for longest. 520 fake registrations, under 5 seconds from one address, were enough. | Screens that never received a command are forgotten first. The saved state has a new field, `assigned`; older files are still read. |
| <a id="sec-17"></a>SEC-17 | P2 | **Every file in the videos folder was served**, not only the videos: notes, project files, and web pages, which have the same origin as the admin. | `/videos/` answers 404 for anything without a video extension. |
| <a id="sec-18"></a>SEC-18 | P3 | **The Vite dev servers served the whole repository**, saved state included. They listen on this machine only, and `.env`, keys and certificates were already refused. | Only the folder of the app and `node_modules`. |

**What is left:**

- SEC-16 is a mitigation. Without `ADMIN_TOKEN` any device can send commands, so it can also mark its own fake screens as assigned; and fake screens that are connected when a command for `all` arrives count as assigned.
- After an update, screens in an older `state.json` count as never assigned until their next command.
- The [residual risks](#security-review) of the first review are unchanged. The main ones: without `ADMIN_TOKEN` anyone on the network can control the screens (SEC-R10), and the Docker image runs as root (SEC-R6).

`npm audit` reports nothing.

**Verification:** `npm test` on Windows 11 (Node 24): 300 tests, 296 passed, 4 skipped (as above). Linux, same tests as above: 211 passed, none skipped. The new tests of SEC-15, SEC-16 and SEC-17 fail on the previous code; for SEC-18 the same requests answered 200 before and 403 now. The times are from one run each, on Windows. **Not verified:** a real browser, the Docker image.

---

<a id="browser-run"></a>
## Run in real browsers

The production build, served by the real server, was driven through the DevTools protocol in headless Chrome 159 and Edge 159 on Windows 11, with real mouse events, the three videos of the repository and certificate errors ignored. **41 checks, all passing in both**:

- registration, and the commands to one screen and to all, checked on the `<video>` element and in the admin;
- the opacity slider dragged with the mouse: the screen follows, and both end on the same value;
- a second tab of the same browser: own id and nickname, also after a reload, and the first screen is not disturbed;
- **CR-10**: the connection cut by a proxy that keeps the old one open towards the server. The screen comes back with the same id, nickname and video, with no duplicate in the admin, also if the page is reloaded;
- **CR-31**: the server process killed and started again. The screens come back by themselves with the same id, video and opacity, still playing;
- a video that cannot be loaded: error on the screen, `unknown` in the admin, and *Play* recovers it;
- the token form: wrong token, right token, reload, "Esci";
- the pages next to the old Create React App build: same elements, positions and styles;
- no JavaScript exception and no Content Security Policy violation.

It found one problem, already in the old build and now fixed: **CR-45** (P3), lowering the opacity faded the screen to white, because the page had no background behind it. It is now black: at opacity 0 the screen is `rgb(0,0,0)`, it was `rgb(255,255,255)`. The "Not verified: a real browser" notes of the reviews above are superseded by this run. The script is not in the repository: a permanent harness is still [A4](BACKLOG.md#a4).

**Not verified:** Safari, the oldest browsers in the target list, the Docker image. Phones, Firefox, fullscreen and a real network drop came later: see [below](#phone-run).

---

<a id="phone-run"></a>
## Run on a real phone

A Redmi Note 11 Pro 5G with Firefox 160 for Android, over Wi-Fi, against a server with its own state and certificate. Checked with screenshots and with the client list read from the PC:

- registration, play, pause, change of video, and opacity down to full black;
- the browser closed and reopened, the Wi-Fi off for 15 seconds, 70 seconds in the background, the server stopped for 20: the screen always comes back by itself with the same id and video, with no duplicate. A change of video sent while it was away is applied when it returns;
- fullscreen with a tap, and rotation.

It found that the page of the screen was taller than the visible area (`100vh` includes the browser bar): the content was cut at the top, with a black strip at the bottom. Fixed in the redesign.

It also found **CR-46** (P1), older than the redesign: browsers move a slider as soon as a finger lands on it, so scrolling the admin from over an opacity slider changed the opacity of that screen (to 0.26, in the test) in the middle of a show. A touch now counts only when it moves sideways or ends without moving (`useFader` in `ClientCard.jsx`). On the phone: 8 scrolls out of 8 without any `setOpacity`, tap and drag still working.

**Not verified:** Chrome on Android, iPhone, tablets.

---

<a id="redesign"></a>
## Redesign of the two pages

Same commands, same protocol; what changed is the page.

| Page | Before | Now |
|------|--------|-----|
| Admin | Nested cards: on a phone one screen took most of the height, and the first command came almost halfway down the page. | One row per screen, in the same columns as the global commands. These stay in sight: at the top, or at the bottom under the thumb in narrow windows (not in windows under 480 px of height, such as a phone held sideways). |
| Admin | All the buttons looked the same, with emoji that change from device to device. | One white button, *Carica e avvia su tutti*; the icons are drawn. |
| Admin | Title of the card: the id. State spread over four lines, partly in English. | Title: the nickname. One state, the one that matters: what stops the screen, else what it is playing. |
| Admin | With the server unreachable, the old states looked current. | The rows are dimmed. The count of connected screens is new. |
| Screen | Name, id, state and "Clicca/Tocca per Fullscreen" always over the video, also in front of the audience. | Shown for 5 seconds at the start, then after a tap or if the video does not work. A new video or a lost connection does not show them. |
| Screen | The phone keyboard covered *Connetti*; an empty name opened an `alert`. | Form at the top, message in the page. |

**Verification:** `npm test`; the script of the [run in real browsers](#browser-run), with the new texts, on Chrome 159 and Edge 159: 40 checks, all passing (the comparison with the old build no longer applies). No horizontal scrolling and no control under 44 px from 320 to 1920 px wide. On the phone above: the commands of the admin used by touch on a real screen (load, play, pause, opacity), and the screen in fullscreen.

<a id="redesign-review"></a>
### Review of the redesign

Read by another model (Claude Mythos), every finding then checked in the code. Fixed:

| Where | Problem | Fix |
|-------|---------|-----|
| Admin, docs | [DEPLOYMENT.md](DEPLOYMENT.md#during-the-show) said that every command sent to a disconnected screen is applied when it comes back. The server keeps the changes of video only: play, pause and opacity were dropped, with their controls enabled. | Docs corrected. Those controls are disabled, *Carica e avvia* is always enabled (after a restart of the server it was not), and the row says how the screen will resume. |
| Admin | A video that did not load was *Stato sconosciuto*; one the browser refused to play was *In pausa*, like a normal pause. | *Non funziona*, in red, with the message. The server also clears the `error` when the screen registers again or gets a video, so an old one is not shown. |
| Admin | A screen with its catalog unread or not yet read did not say whether it was playing. | Shown next to the state. |
| Admin, slider | With a finger resting elsewhere on the page the fade became a jump, and two sliders used together disturbed each other. | Only the finger on that slider counts. |
| Admin, slider | A scroll that began slightly sideways could still change the opacity. | A drag must be clearly horizontal (at least twice as much as vertical). A movement that stays slanting does nothing. |
| Admin, slider | If the screen or the server went away during a drag, the slider could stay on the local value; from the keyboard it did until the focus moved. | It follows the server again. |
| Admin | Dimmed rows, and the empty part of the slider, had too little contrast (about 3.1:1 and 1.6:1). | Dimmed by colour only, 7.4:1; the slider is about 3.9:1. |
| Admin | Screen readers: every step of a fade read out, buttons without the name of their screen, login refusals not announced. | Fixed. |
| Admin | Opened on `localhost`, the empty list suggested `https://localhost:3000/client` for the other devices. | It asks for the IP of the computer. |
| Screen | A mouse that vibrated by one pixel showed the information to the audience. | It takes 5 pixels. |

**Left as they are:** on phones 320 px wide the video selector of a row shows about five characters; records of old screens stay in the list ([external reviews](#external-reviews)).

**Verification:** `npm test`; the script in real browsers again, 40 checks out of 40 on Chrome 159 and Edge 159; the touch gestures on the slider (scrolls, slanting scroll, tap, drags) in Chrome with emulated touch, and with Firefox on the phone above. Chrome ends a scroll with `touchend` and Firefox can end it with `touchcancel`: both are covered by the tests.

**Open:** two integration tests failed once each, in different runs, and never again: *client: page, API, videos...* (`frontend.test.js`, while other programs were loading the computer) and *a session id obtained without an Origin...* (`security.test.js`). The error messages were not kept, and the cause is not known. Afterwards the integration tests passed 8 times out of 8.
