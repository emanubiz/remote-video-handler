# Remediation Plan

Joint review of `chore/cleanup-docs-backlog` (`c629a45`) carried out with an independent second pass (`gpt-6.3-astra`). Every finding below was verified against the source files; reproduction notes come from in-memory checks against the real server services and simulated Socket.IO / media APIs.

## Status

| Phase | State |
|-------|-------|
| 1 - Immediate stabilization | **Done** on `fix/playback-stability-and-ops` (PR #4). |
| 2 - Docker & process supervision | `Dockerfile` and `start.sh` **done** in the same PR; the `devDependencies` split in `package.json` is still to do. |
| 3 - State model & reconnect identity | Ownership secret and takeover (CR-10) and persistence (CR-31) **done** ([details](CODE_REVIEW.md#robustness)); the `desired` / `reported` split is open. |
| 4 - Modernization & optional features | Open. |

What was fixed and how it was verified (tests, a real `docker build` / `docker run`, a real browser) is recorded in [CODE_REVIEW.md](CODE_REVIEW.md#remediation). The file and line references below describe the code **before** the fixes (`c629a45`).

## 1. Confirmed Findings & Corrections

### Confirmed
- **Client reconnect loop on id/nickname change** (`client-webapp/src/App.js:185-203,216-240,334-341`): the socket `useEffect` depends on `[isRegistered, clientId, nickname, preloadVideos]`, so assigning `clientId` or renaming on collision tears down and reopens the socket.
- **Autoplay lost on reconnect** (`client-webapp/src/App.js:295-321,343-353,388-396`): `updateState` calls `videoRef.current.play()` directly without setting `shouldAutoplayAfterLoad`, so if the `<video>` is not mounted yet or is still loading a new source, playback never starts.
- **Desired vs reported state overlap** (`server/src/services/clients.service.js:162-170,214-228`): admin commands and client reports mutate the same fields.
- **Redundant REST polling & unthrottled opacity slider** (`admin-frontend/src/App.js:234-243,278-280,389-396`): every command schedules `setTimeout(fetchClients, 200)` despite `clientListUpdate` pushes, and every slider `onChange` emits `adminCommand`.
- **Finite reconnection attempts** (`server/src/bridge/osc-bridge.js:192-227`, `client-webapp/src/App.js:191-195`): Socket.IO already provides backoff with jitter, but both cap attempts at `5`.
- **Synchronous video listing** (`server/src/services/clients.service.js:47-48,115-116,196-199`): `readdirSync` runs on registration, video-change commands, and `requestVideoList` (not on play/pause/opacity).
- **Wrong CSS class on playback state** (`admin-frontend/src/App.js:370` vs `App.css:259-260`): renders `playing`/`paused` instead of `status-playing`/`status-paused`.
- **Deprecated toolchain & EOL runtime**: `react-scripts` 5 (CRA) and `node:18-alpine` across all four `Dockerfile` stages (`Dockerfile:6,14,22,30`).
- **Disabled SW / misleading label**: `client-webapp/src/index.js:21`, `App.js:148-159,474`.
- **Mixed protocol language**: `Connesso`/`Disconnesso` enum values in `server/src/protocol.js:24-28,132`.
- **No time synchronization** between screens.

### Corrections to the initial scan & `docs/CODE_REVIEW.md`
- `qrcode-terminal` and `rimraf` are already `devDependencies` (`package.json:69-72`), so they are excluded from the Docker runtime image.
- **CR-29** (`docs/CODE_REVIEW.md:63`): the admin room already exists (`sockets/index.js:82-96,112`). With `ADMIN_TOKEN` set, screens do not receive `clientListUpdate`.
- **CR-44** (`docs/CODE_REVIEW.md:76`): outdated — `server/test/security.test.js` already has 22 security tests. What is missing is functional playback coverage.

## 2. Additional Bugs Found in the Second Pass

### P1 — Fix before a live show
1. **Stale refs reported immediately after a command** (`client-webapp/src/App.js:76-83,101-115,327-331`): React refs update *after* render, so emitting the full state inside the `videoCommand` handler sends the **previous** values (e.g., opacity `0.25` reported as `1`, video B reported as A, initial `updateState` reported as `unknown` + video `null`).
2. **`changeVideoAndPlay` / `changeVideo` on the same file** (`client-webapp/src/App.js:247-267`): if the requested video is already loaded and paused, `changeVideoAndPlay` only sets `shouldAutoplayAfterLoad = true` with zero `play()` calls. Symmetrically, `changeVideo` on the same playing video does not pause it.
3. **Unchecked `response.ok` on `/api/videos`** (`server/src/api/videos.routes.js:25-31`, both `App.js`): HTTP 500 returns `{ error }`; admin crashes with `videos.map is not a function`, client marks catalog as `complete`.
4. **Nickname lookup hits disconnected records first** (`server/src/services/clients.service.js:72-73,209-212,234,277-279`): if a nickname is reused while an older record is offline, `getClientByNickname` returns the first match (offline), dropping `play`/`pause`/`setOpacity` and storing video changes on the wrong record.
5. **Offline OSC cue buffering** (`server/src/bridge/osc-bridge.js:383-386`): emitting while disconnected lets Socket.IO buffer events and replay stale cues after reconnect.
6. **Optimistic `playing` status & missing media `onError`** (`client-webapp/src/App.js:269-275,388-394,454-465`): `playing` is reported before `play()` resolves, and `<video>` has no `onError` handler.
7. **Reconnect identity race (CR-10)** (`server/src/sockets/client.socket.js:144-162`): if the old socket has not timed out yet, a reconnecting client gets a new id/nickname. (Deferred to Phase 3 as it needs per-client ownership proof.)

### P2 — Reliability & ops
- Catalog fetch finishing before socket connect never reports `complete` to the server, leaving per-client admin buttons disabled (`admin-frontend/src/App.js:402,408`).
- Unknown `videoId` in `handleAdminCommand` (`clients.service.js:201-203,228`) still returns the targets, so `client.socket.js:248-256` forwards a command with the previous video.
- Admin dashboard has no visible connection indicator when disconnected (`admin-frontend/src/App.js:147-158,234-244`).
- `start.sh:9-21` waits without supervising server and bridge; killing one leaves the container running half-broken, and `npm` does not guarantee signal forwarding to child Node processes.
- `selfsigned` -> `@peculiar/x509` declares Node >= 22 (`package-lock.json`); Node 18 Docker image is risky for first-start cert generation.
- State is in-memory only.

## 3. Phased Remediation Plan

### Phase 1 — Immediate Stabilization (no protocol change) — **Done**
| File | Changes |
|---|---|
| `client-webapp/src/App.js` | Keep Socket.IO connection stable (read `clientId`/`nickname` from refs, connect once per `isRegistered`). Unlimited reconnection with backoff. Fix stale-ref reporting by sending only the updated/committed fields. Make `changeVideo`/`changeVideoAndPlay`/`updateState` handle both new and already-loaded videos and set `shouldAutoplayAfterLoad` consistently. Check `response.ok` on `/api/videos` and re-send catalog status on connect. Report `playing` only after `play()` resolves (or via media events) and add `<video onError>`. Rename overlay label from "Download Video" to "Catalogo video". |
| `admin-frontend/src/App.js` | Check `response.ok` and `Array.isArray` on `/api/videos`. Remove redundant `setTimeout(fetchClients, 200)`. Throttle opacity slider (~25 Hz) with guaranteed trailing emit for the final value. Show connection status badge and disable controls while disconnected. Fix playback class (`status-${...}`). Rename label "Download" to "Catalogo video". |
| `server/src/services/clients.service.js` | Prefer connected clients in `getClientByNickname`, falling back to disconnected only when none is connected. Skip notifying targets when a video-change command references a non-existent video. |
| `server/src/bridge/osc-bridge.js` | Unlimited reconnection attempts (`Infinity`) with backoff for transient failures; keep distinct handling for `ADMIN_AUTH_*`. Drop and warn on OSC cue commands emitted while disconnected instead of buffering them in Socket.IO. |
| `server/test/playback.test.js` + `package.json` | Add automated tests covering nickname resolution, unknown video rejection, bridge offline cue drop, and `npm test` running both `security.test.js` and `playback.test.js`. |
| `docs/CODE_REVIEW.md` | Correct outdated notes on CR-29 and CR-44. |

**Acceptance criteria:**
- `npm test` passes (all security + new playback tests).
- `npm run build:all` succeeds without ESLint errors.
- Single initial `registerClient` even when server assigns id or renames nickname.
- Opacity / video-change commands do not get overwritten by stale client reports.
- `changeVideoAndPlay` on same paused video triggers `play()`; `changeVideo` on same playing video pauses it.
- HTTP 500 on `/api/videos` does not crash admin or mark client catalog `complete`.
- Bridge drops cues while disconnected and does not replay them after reconnect.

### Phase 2 — Docker & Process Supervision (independent of Vite) — **`Dockerfile` and `start.sh` done**
| File | Changes |
|---|---|
| `Dockerfile` | Upgrade all stages from `node:18-alpine` to `node:24-alpine`. |
| `start.sh` | Run `node server/src/server.js` and `node server/src/bridge/osc-bridge.js` directly (no `npm` wrapper), forward `INT`/`TERM`, and terminate both + exit non-zero if either exits unexpectedly. |
| `package.json` | Separate frontend build-only deps into `devDependencies` where safe (keeping `socket.io-client` in `dependencies` for the bridge) in a dedicated follow-up after verifying `npm ci --omit=dev` and `npm run build:all`. |

**Acceptance criteria:**
- `start.sh` syntax check passes (`sh -n start.sh`).
- Docker build / first-start cert check noted honestly if Docker daemon is unavailable.
  *Result:* built and run on `node:24-alpine` during the review of the PR: the certificate is generated on first start and the container exits when either process dies ([details](CODE_REVIEW.md#remediation-verification)).

### Phase 3 — State Model & Reconnect Identity (protocol evolution)
- Split `desired` vs `reported` state in `clients.service.js` and `protocol.js` with command revisions/acks while keeping legacy fields temporarily.
- Add per-device ownership secret to safely reclaim an apparently-connected socket (CR-10 / SEC-R1). **Done.**
- Atomic persistence of client assignments to disk. **Done.**

### Phase 4 — Modernization & Optional Features
- Migrate `client-webapp` and `admin-frontend` from CRA to Vite with HTTPS proxy and working `npm run dev`. **Done** ([details](CODE_REVIEW.md#vite)), together with the dependency split of Phase 2.
- Async cached `videos.service.js` (`fs.watch`), reduce broadcast payloads / OSC log volume.
- Optional shared-clock time synchronization between screens.
- Optional real offline video caching via service worker.
- Protocol v2: English enum values (`connected`/`disconnected`) with UI-only translation.
