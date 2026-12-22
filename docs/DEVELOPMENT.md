# Development

## Local setup

```bash
git clone https://github.com/emanubiz/remote-video-handler.git
cd remote-video-handler
npm install          # one install for server + both React apps
npm run build:all    # build client-webapp and admin-frontend into server/static/
npm run dev:server   # HTTPS server with auto-restart (nodemon)
npm run start:bridge # OSC bridge (second terminal), optional
```

Open `https://localhost:3000/admin` and `https://localhost:3000/client` and accept the certificate warning once.

Requirements: Node.js 20.19+ or 22.12+ (needed by Vite), npm.

### Scripts

| Script | What it does |
|--------|--------------|
| `npm start` | `build:all`, then server and bridge together (`concurrently`) |
| `npm run server` | Server only |
| `npm run dev:server` | Server with nodemon |
| `npm run start:bridge` | OSC bridge only |
| `npm run osc:test` | Sends test OSC messages to the bridge |
| `npm test` | All the automated tests, about 50 s |
| `npm run test:unit` | Unit tests only, about 7 s |
| `npm run test:integration` | Integration tests only (start throwaway servers and bridges on free ports) |
| `npm run build:all` | Builds both apps into `server/static/{client-webapp,admin-frontend}`, replacing the previous builds |
| `npm run client:build` / `admin:build` | Builds one app |
| `npm run dev:client` / `dev:admin` | Vite dev server of one app, with hot reload (the server must be running) |
| `npm run dev` | Server (nodemon) + both Vite dev servers. The OSC bridge is not included |

### Frontend development

`npm run dev`, then open:

| Page | URL |
|------|-----|
| Client | `http://localhost:5173/client/` |
| Admin | `http://localhost:5174/admin/` |

The two dev servers forward `/api`, `/videos` and `/socket.io` to `https://localhost:3000`, accepting its self-signed certificate, so the pages work as if the server had served them and there is no warning to accept. If the server uses another port or machine, set `DEV_SERVER_URL` in the shell (it is not read from `.env`), for example in PowerShell:

```powershell
$env:DEV_SERVER_URL='https://localhost:3100'; npm run dev:admin
```

The certificate of that server is **not verified**, on another machine either: on a network you don't trust, someone could impersonate it and read what the pages send, `ADMIN_TOKEN` included.

The dev servers listen on this machine only. To try a change on a phone or tablet, run `npm run build:all` and open the page from the HTTPS server.

The builds target Chrome 64, Edge 79, Firefox 67 and Safari 12 (`vite.shared.mjs`). Vite converts the **syntax** only and adds no polyfills: before using a recent browser API, check that those versions have it.

## Folder structure

```text
remote-video-handler/
├── package.json              # ALL dependencies + scripts (frontends resolve modules from here)
├── .env.example              # configuration template
├── Dockerfile, start.sh      # container build and entry point
├── docs/                     # documentation (this folder)
├── cert/                     # generated TLS certificate (git-ignored)
├── server/
│   ├── src/
│   │   ├── server.js         # entry point: certificate, HTTPS, Socket.IO
│   │   ├── app.js            # Express routes and static files
│   │   ├── config.js         # environment configuration
│   │   ├── protocol.js       # shared types (JSDoc) + payload validation
│   │   ├── security.js       # admin token, origin policy, headers, rate limiter
│   │   ├── api/              # REST routes (videos, clients)
│   │   ├── sockets/          # Socket.IO setup and handlers
│   │   ├── services/         # clients registry, video discovery
│   │   ├── utils/logger.js   # leveled logger
│   │   └── bridge/           # OSC bridge (separate process)
│   ├── scripts/
│   │   └── osc-sender.js     # OSC test sender (npm run osc:test)
│   ├── test/
│   │   ├── unit/             # unit tests of server/src (npm run test:unit)
│   │   ├── security.test.js  # security regression tests (npm run test:integration)
│   │   └── ...               # playback, reconnect, persistence, frontend (see Testing)
│   └── static/
│       ├── videos/           # your videos (git-ignored, folder kept with .gitkeep)
│       ├── client-webapp/    # client build (generated)
│       └── admin-frontend/   # admin build (generated)
├── vite.shared.mjs           # Vite configuration shared by the two apps
├── vitest.config.mjs         # tests of the two apps
├── test-utils/               # fake Socket.IO client for those tests
├── client-webapp/            # React app for the screens (served at /client)
│   ├── index.html, vite.config.mjs, public/
│   └── src/  App.jsx, App.test.jsx, App.css, identity.js (id, nickname and secret in the browser), index.jsx, serviceWorkerRegistration.js
└── admin-frontend/           # React admin dashboard (served at /admin)
    ├── index.html, vite.config.mjs, public/
    └── src/  App.jsx, App.test.jsx, App.css, ClientCard.jsx, LoginForm.jsx, icons.jsx, index.jsx
```

## Conventions

- **Language:** code, comments, JSDoc and documentation in English. UI texts and log messages are in Italian (as the existing UI); connection statuses `Connesso` / `Disconnesso` are part of the protocol.
- **Server modules:** CommonJS (`require`), one responsibility per file; configuration only through `config.js` (no `process.env` elsewhere, no hardcoded ports or paths).
- **Logging:** server and bridge use `createLogger('SCOPE')` from `utils/logger.js`, never `console.*`. Levels: `debug` for per-event noise, `info` for normal events, `warn` for rejected input, `error` for failures.
- **Input:** every Socket.IO payload goes through a validator in `protocol.js`; handlers are wrapped with `safe()` so an exception can't crash the process. Never use a value from the network as a key of a plain object (use a `Map`): `__proto__` is a valid string. Give every accepted string a maximum length.
- **Authorisation:** events that control screens or expose the client list go in `ADMIN_EVENTS` (`sockets/client.socket.js`); REST routes that expose them use `requireAdmin` (`security.js`).
- **JSDoc:** every module, exported function, route, socket handler and React component has a JSDoc block; shared types live in `protocol.js` (`@typedef`).
- **Frontends:** function components and hooks. Values read inside socket listeners live in refs that are updated **synchronously in the handler** (not in an effect after the render), so a listener never reads or reports a stale value; the client reports with `emitStatusUpdate({...})`, passing only the fields that changed.
- **Look of the two apps:** colour means state, never decoration (green playing, amber waiting, red broken); one white button per page, for the main action; rows that share the columns of the global commands, not cards. Controls are at least 44 px high. The font (Barlow Semi Condensed, SIL OFL 1.1) comes from `@fontsource` and is served by us: the Content Security Policy allows no CDN and a show network may have no internet. No `gap` in flex layouts: the oldest target browsers lack it.
- **Over the video** the client shows as little as possible, because the audience is watching.
- **Line endings:** `.gitattributes` keeps `*.sh` and `Dockerfile` with LF (needed inside Linux containers).

## Adding videos

1. Copy the files into `server/static/videos/` (or the folder set in `VIDEOS_DIR`).
   Supported extensions: `.mp4`, `.webm`, `.ogg`, `.mov` (any case).
2. That's it: the folder is read on every request, so no restart is needed. Reload the admin page to see the new list.

Tips:

- The **file name is the id**. `intro_loop.mp4` is shown as "Intro Loop" (underscores become spaces, words capitalised) and is the value used by OSC (`/command/changeVideo "intro_loop.mp4"`). Avoid renaming files during a show.
- Prefer **H.264 MP4** (or VP9 WebM) for compatibility with phones; `.mov` files often don't play in Chrome/Android.
- New screens start on the **first video in alphabetical order** (by display name).
- Videos are played **muted and looped**.
- With Docker, mount the folder as a volume (see [DEPLOYMENT.md](DEPLOYMENT.md#docker)).

## Adding a new command (admin -> client)

Example: a `seek` command that moves every screen to a given second.

1. **Protocol** (`server/src/protocol.js`)
   - add `'seek'` to `ADMIN_COMMANDS` and to the `AdminCommandName` typedef;
   - add the payload field (e.g. `time`) to the `AdminCommandPayload` typedef and validate it in `validateAdminCommand()` (a finite number >= 0), returning it in `value`.
2. **Server state** (`server/src/services/clients.service.js`)
   - in `handleAdminCommand()`, decide what the command changes in the target state, if anything, and whether it applies to disconnected clients;
   - extend the signature if the command needs new data.
3. **Socket handler** (`server/src/sockets/client.socket.js`)
   - pass the new field from `result.value` to `handleAdminCommand()` and add it to the `videoCommand` payload sent to each client.
4. **Client** (`client-webapp/src/App.jsx`)
   - add a `case 'seek':` to the `switch (command)` of `handleVideoCommand`, e.g. `videoRef.current.currentTime = time`;
   - report the result with `emitStatusUpdate({...})` if the state changes (only the changed fields; update the matching ref first).
5. **Admin** (`admin-frontend/src/App.jsx`, and `ClientCard.jsx` for the controls of one screen)
   - add the control (button, input) and call `sendCommand(targetClientId, 'seek', null, null)`, extending `sendCommand` to include the new field in the emitted payload.
6. **OSC (optional)** (`server/src/bridge/osc-bridge.js`)
   - add a `case '/command/seek':` that fills `commandPayload`.

   A new event that only admins may send must also be added to `ADMIN_EVENTS` in `sockets/client.socket.js`.
7. **Docs:** update [PROTOCOL.md](PROTOCOL.md) (adminCommand table, videoCommand table, OSC table).
8. **Check:** `npm run build:all`, `npm run server`, then send the command from the admin and from OSC and watch the client and the server log (`LOG_LEVEL=debug`).

## Testing

```bash
npm test
```

runs the unit tests, then the integration tests. The tests need a newer Node than the build: 22.22.2+, 24.15+ or 26+ (jsdom).

### Unit tests

`npm run test:unit`: fast, run them while you work.

- **Server**, [`server/test/unit/`](../server/test/unit), with the built-in Node test runner: `protocol`, `security`, `config`, `clients.service`, `videos.service`, `state.store` (interrupted and failed writes included), `logger`, and the address mapping of the OSC bridge. [`helpers.js`](../server/test/unit/helpers.js) loads a module with a chosen environment from an empty folder, so your `.env` is never read.
- **React apps**, `App.test.jsx` next to each `App.jsx`, with Vitest, Testing Library and jsdom. The server is replaced by [`test-utils/fake-socket.js`](../test-utils/fake-socket.js) and a fake `fetch`; the screen test also replaces the `<video>` methods, which jsdom does not implement.

New server files named `*.test.js` in that folder and new `*.test.jsx` files in the apps are picked up automatically. Test what the user or the peer sees (messages sent, text on the page), not the internals.

### Integration tests

`npm run test:integration` runs the files directly in `server/test/`, listed in that script of `package.json`: add new ones there.

**[`security.test.js`](../server/test/security.test.js).** Each suite starts the real server (and the OSC bridge) as child processes on free ports with a temporary certificate and videos folder, then behaves like a device on the network: there is one test per finding of the [security review](CODE_REVIEW.md#security-review), plus one that checks the zero-configuration behaviour is unchanged. When you fix a security bug, add its test there.

**[`playback.test.js`](../server/test/playback.test.js).** Regression tests for the server and bridge fixes of the [remediation](CODE_REVIEW.md#remediation): a command addressed by nickname reaches the connected screen rather than an older disconnected record (with the fallback when none is connected), a video change with an unknown video returns no target, and the bridge drops an OSC cue received while it is disconnected.

**[`reconnect.test.js`](../server/test/reconnect.test.js).** Identity of a reconnecting screen ([CR-10](CODE_REVIEW.md#cr-10)): takeover of a record held by a dead socket (simulated by a client that never answers `presenceCheck`), a live second window, wrong or missing secrets, screens without a secret, the races during the probe, and a check that secrets and hashes never reach the admins, the REST API or the log.

**[`persistence.test.js`](../server/test/persistence.test.js).** State kept across restarts ([CR-31](CODE_REVIEW.md#cr-31)): the server is killed and started again in the same temp folder. Covers what a screen gets back, protected ids, repeated kills during a stream of changes, unusable files and bad records, a deleted video, `MAX_CLIENTS`, persistence turned off, and the save on SIGTERM / SIGINT (skipped on Windows, where a signal just kills the process).

**[`frontend.test.js`](../server/test/frontend.test.js).** Builds both apps with Vite into a temp folder and serves them with the real server: every file referenced by the pages must exist, under the right path and with the right type. Then it starts the two dev servers and connects a screen and an admin through their proxy.

No test opens a real browser yet: the unit tests cover the logic of the two apps, not real video playback, autoplay rules, fullscreen or layout. A harness with simulated clients (Playwright) and generated test videos (ffmpeg) is [backlog item A4](BACKLOG.md#a4). Until then, check those by hand.
