# Code review

Review of the whole repository (server, OSC bridge, both React apps, build and Docker files) carried out on the `chore/cleanup-docs-backlog` branch.

Rule followed: only changes that are **safe and don't change the intended behaviour** were applied. Everything else is listed under [Open issues](#open-issues) with a priority and, where relevant, a link to the [backlog](BACKLOG.md).

**Priorities:** **P0** crash / data loss / security hole reachable from the network · **P1** wrong behaviour likely during a show · **P2** wrong behaviour in edge cases, performance, maintainability · **P3** cosmetic / hygiene.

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
| CR-05 | P1 | **Docker image didn't serve the frontends**: the build stages wrote to `server/static/*` but the final stage copied `client-webapp/build` and `admin-frontend/build`, paths the server doesn't read. It only worked if local builds happened to be in the build context. | Final stage copies `server/static/client-webapp` and `server/static/admin-frontend` from the builders. Also: `npm ci` from `package-lock.json` (reproducible), `EXPOSE 9000/udp`, videos/certs/builds/.env excluded from the context, folders for volumes created. *Not verified with a real `docker build` (Docker daemon not running on the review machine).* |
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

Sorted by priority. "Backlog" points to the item that would solve it.

| ID | Prio | Area | Problem | Suggested fix | Backlog |
|----|------|------|---------|---------------|---------|
| <a id="cr-10"></a>CR-10 | P1 | server | **Reconnection race.** If a screen reconnects before the server notices its old socket dropped (up to ~45 s: ping interval + timeout), its `suggestedId` is "already connected", so it gets a **new id**; the old record stays *Connesso* until the timeout and the screen loses its assignment. Common with flaky Wi-Fi. | Let a new socket with the same id take over (disconnect the old one), ideally proving ownership with a per-client secret stored with the id. | [G1](BACKLOG.md#g1) |
| <a id="cr-11"></a>CR-11 | P1 | client | The socket effect depends on `clientId` and `nickname`: when the server assigns an id (first start) or changes the nickname (collision), the client **disconnects and reconnects**, registering twice. | Create the socket once per `isRegistered`; read id/nickname from refs. | [G1](BACKLOG.md#g1) |
| <a id="cr-14"></a>CR-14 | P1 | client | **A reconnecting screen may stay paused.** `updateState` with `clientVideoStatus: 'playing'` calls `play()` on the current `<video>`, which at that moment doesn't exist yet (first render) or still has the old source; `shouldAutoplayAfterLoad` is not set, so nothing starts playback once the video loads. | In `updateState`, set `shouldAutoplayAfterLoad` from `clientVideoStatus` and let `loadeddata` start playback. | [G1](BACKLOG.md#g1) |
| CR-25 | P1 | security | **No authentication**: anyone who can reach the server can open `/admin`, emit `adminCommand` or send OSC (UDP 9000 on all interfaces). CORS is `*`. Acceptable on an isolated show network, not on a shared one. | Admin token (Socket.IO auth + REST), separate admin namespace, OSC source allow-list, restrict CORS. | [X1](BACKLOG.md#x1) |
| CR-26 | P1 | deps | `npm audit`: 4 critical / 36 high. Most are in the CRA build toolchain (not shipped), but `express`/`proxy-addr` are runtime. | `npm audit fix` (without `--force`) for the runtime patch updates; the CRA ones go away with the Vite migration. Review each, don't update blindly. | [A1](BACKLOG.md#a1), [X2](BACKLOG.md#x2) |
| <a id="cr-12"></a>CR-12 | P2 | client | `videoDownloadStatus` may stay `pending` on the server (admin buttons disabled): `preloadVideos` reports `complete` only if the socket is already connected, which is usually not the case; it is sent later only if some other state change happens. | Send the full state right after `updateState`. | [G1](BACKLOG.md#g1) |
| <a id="cr-13"></a>CR-13 | P2 | client | Status reported optimistically: after `play` and in `loadeddata` the client reports `playing` before `play()` resolves; if autoplay is refused the admin shows *playing* on a paused screen. `play()` rejections (`AbortError` when the source changes) are only logged. | Report from the `playing`/`pause` events or the `play()` promise; report errors. | [G1](BACKLOG.md#g1) |
| CR-27 | P2 | server | **Target state and reported state share the same fields** (`currentVideo*`, `opacity`, `clientVideoStatus`): the admin sees whichever arrived last, and a client report can overwrite a pending command. | Split `desired` and `reported` state; show both in the admin. | [G1](BACKLOG.md#g1), [F2](BACKLOG.md#f2) |
| CR-28 | P2 | client | Commands that arrive while a video is loading rely on one flag (`shouldAutoplayAfterLoad`) and on `<video key>` remounting; rapid sequences (change -> play -> change) work only by timing. No command queue. | Small state machine for loading/playing. | [B2](BACKLOG.md#b2) |
| CR-29 | P2 | perf | **Broadcast storm**: every `clientStatusUpdate` and every `adminCommand` sends the full client list to **every** socket, screens included (they ignore it). The opacity slider emits on every input event: dragging it with 20 screens produces hundreds of messages per second. The admin also re-fetches `/api/clients` 200 ms after each command, which the push already covers. | Admin room; throttle the slider (e.g. 30/s); send diffs; drop the extra fetch. | [X3](BACKLOG.md#x3) |
| CR-30 | P2 | perf | The videos folder is read synchronously (`readdirSync`) on every registration, video command and list request. Fine for tens of files, blocks the event loop on slow disks. | Cache the list, refresh with `fs.watch`. | [X3](BACKLOG.md#x3) |
| CR-31 | P2 | ops | No persistence: a server restart forgets all assignments. | Persist state. | [G2](BACKLOG.md#g2) |
| CR-32 | P2 | ops | Bridge gives up after 5 reconnection attempts (~15 s); `npm start` starts the bridge and the server at the same time. In Docker, if one process dies the container keeps running with the other. | Infinite reconnection with backoff; supervise both processes (exit the container when one dies). | [G4](BACKLOG.md#g4) |
| CR-33 | P2 | dev | `npm run dev` doesn't work (CRA dev servers on port 3000, client dev can't reach Socket.IO). | Vite with proxy to the HTTPS server. | [A1](BACKLOG.md#a1) |
| CR-34 | P2 | deps | Every dependency (React, react-scripts, workbox, testing-library) is in the root `dependencies`, so the runtime Docker image installs the whole CRA toolchain. Unused: `qrcode-terminal`, `web-vitals`, `@testing-library/*`, most `workbox-*`. Node 18 (Docker) is end-of-life. | Split server and frontend dependencies (workspaces), remove unused ones, move to Node 22 LTS. | [A1](BACKLOG.md#a1), [X2](BACKLOG.md#x2) |
| CR-35 | P2 | client | The service worker is **unregistered** (`index.js`) although the README described an offline PWA; the `CACHE_VIDEOS` message handler is never used; the video route only matches `.mp4`. The "Download" status only means "video list fetched". | Re-enable with explicit video pre-caching and real progress. | [G3](BACKLOG.md#g3) |
| CR-36 | P2 | server | No real synchronisation: commands are executed on arrival. | Shared clock, scheduled start, drift correction. | [B1](BACKLOG.md#b1)-[B4](BACKLOG.md#b4) |
| CR-37 | P3 | server | Nickname: no maximum length; targeting by nickname picks the first match, disconnected clients included; `clientStatusUpdate` can set a nickname already in use. | Length limit, uniqueness on every change, prefer connected clients. | [X1](BACKLOG.md#x1) |
| CR-38 | P3 | server | SPA fallback: a missing asset under `/admin/static/...` returns `index.html` with 200 instead of 404. | Fallback only for paths without an extension. | |
| CR-39 | P3 | admin | The playback status `<span>` uses class `playing`/`paused` instead of `status-playing`/`status-paused`, so its CSS colours are never applied. | Add the prefix (visual change). | |
| CR-40 | P3 | frontends | `manifest.json` and `index.html` still have the CRA defaults ("React App", "Web site created using create-react-app"). | Real names and icons. | |
| CR-41 | P3 | client | Very verbose console logging (full state object on every report). | Debug flag. | |
| CR-42 | P3 | all | Mixed languages: UI, logs and connection statuses (`Connesso`/`Disconnesso`, which are part of the protocol) in Italian; code and docs in English. | Decide on i18n; use English enum values in the protocol and translate in the UI. | [A3](BACKLOG.md#a3) |
| CR-43 | P3 | bridge | `rejectUnauthorized: false`: the bridge accepts any certificate. Fine on localhost, risky with a remote `BRIDGE_SERVER_URL`. | Pin the server certificate (CA option). | [X1](BACKLOG.md#x1) |
| CR-44 | P3 | tests | No automated tests. | Test harness. | [A4](BACKLOG.md#a4) |

## Verification of this branch

- `npm run build:all`: OK, no ESLint warnings.
- `npm start`: server and bridge start; admin and client pages and bundles are served (`200`).
- Protocol test with simulated Socket.IO clients and a real OSC message (10 checks, all passing): server survives malformed payloads; registration returns `updateState` with a generated id; a foreign socket can't update another client; own updates applied with unknown fields and invalid opacity dropped; unknown command and invalid opacity not delivered; path-like `videoId` doesn't change the video; `setOpacity` by nickname delivered; OSC `/command/pause` reaches the client.
- Not verified: `docker build` (Docker daemon not running), and the React UIs in a real browser (the self-signed certificate must be accepted by a person).
