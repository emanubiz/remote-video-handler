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

Requirements: Node.js 18+ (`.env` files need 20.12+), npm.

### Scripts

| Script | What it does |
|--------|--------------|
| `npm start` | `build:all`, then server and bridge together (`concurrently`) |
| `npm run server` | Server only |
| `npm run dev:server` | Server with nodemon |
| `npm run start:bridge` | OSC bridge only |
| `npm run osc:test` | Sends test OSC messages to the bridge |
| `npm test` | Security and playback regression tests (starts throwaway servers and bridges on free ports, about 20 s) |
| `npm run build:all` | Cleans `server/static/{client-webapp,admin-frontend}`, builds both apps and copies them there |
| `npm run client:build` / `admin:build` | Builds one app and copies it |
| `npm run dev:client` / `dev:admin` | CRA dev servers (see below) |
| `npm run dev` | Server + both CRA dev servers. **Currently fails**: see below |

### Frontend development

The CRA dev servers default to port 3000, which the HTTPS server already uses: started together (`npm run dev`) they stop with *"Something is already running on port 3000"*. Until the move to Vite ([backlog A1](BACKLOG.md#a1)), use one of these:

- **Simplest:** edit, then `npm run admin:build` / `npm run client:build` and reload the page served by the server.
- **Admin with hot reload:** start the server, then in another terminal give CRA a different port (PowerShell):

  ```powershell
  $env:PORT=3002; npm run dev:admin
  ```

  The dev admin talks to `https://localhost:3000` (`REACT_APP_SERVER_URL` to change it). Open `https://localhost:3000` once in the same browser to accept the certificate, otherwise the connection fails silently. Pages on `localhost` are always allowed by the server; if you open the dev admin from another machine, add its origin to `ALLOWED_ORIGINS`.
- **Client with hot reload:** not supported. The client connects to its own origin (`window.location.origin`), which in dev is the CRA server, not the Socket.IO server. Use the build.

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
│   │   ├── security.test.js  # security regression tests (npm test)
│   │   └── playback.test.js  # playback and OSC bridge regression tests (npm test)
│   └── static/
│       ├── videos/           # your videos (git-ignored, folder kept with .gitkeep)
│       ├── client-webapp/    # client build (generated)
│       └── admin-frontend/   # admin build (generated)
├── client-webapp/            # React app for the screens (CRA, homepage /client)
│   └── src/  App.js, App.css, index.js, service-worker.js, serviceWorkerRegistration.js
└── admin-frontend/           # React admin dashboard (CRA, homepage /admin)
    └── src/  App.js, App.css, index.js
```

## Conventions

- **Language:** code, comments, JSDoc and documentation in English. UI texts and log messages are in Italian (as the existing UI); connection statuses `Connesso` / `Disconnesso` are part of the protocol.
- **Server modules:** CommonJS (`require`), one responsibility per file; configuration only through `config.js` (no `process.env` elsewhere, no hardcoded ports or paths).
- **Logging:** server and bridge use `createLogger('SCOPE')` from `utils/logger.js`, never `console.*`. Levels: `debug` for per-event noise, `info` for normal events, `warn` for rejected input, `error` for failures.
- **Input:** every Socket.IO payload goes through a validator in `protocol.js`; handlers are wrapped with `safe()` so an exception can't crash the process. Never use a value from the network as a key of a plain object (use a `Map`): `__proto__` is a valid string. Give every accepted string a maximum length.
- **Authorisation:** events that control screens or expose the client list go in `ADMIN_EVENTS` (`sockets/client.socket.js`); REST routes that expose them use `requireAdmin` (`security.js`).
- **JSDoc:** every module, exported function, route, socket handler and React component has a JSDoc block; shared types live in `protocol.js` (`@typedef`).
- **Frontends:** function components and hooks. Values read inside socket listeners live in refs that are updated **synchronously in the handler** (not in an effect after the render), so a listener never reads or reports a stale value; the client reports with `emitStatusUpdate({...})`, passing only the fields that changed.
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
4. **Client** (`client-webapp/src/App.js`)
   - add a `case 'seek':` to the `switch (command)` of the `videoCommand` listener, e.g. `videoRef.current.currentTime = time`;
   - report the result with `emitStatusUpdate({...})` if the state changes (only the changed fields; update the matching ref first).
5. **Admin** (`admin-frontend/src/App.js`)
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

runs the files in `server/test/` (listed in the `test` script of `package.json`) with the built-in Node test runner (no extra dependency).

**[`security.test.js`](../server/test/security.test.js).** Each suite starts the real server (and the OSC bridge) as child processes on free ports with a temporary certificate and videos folder, then behaves like a device on the network: there is one test per finding of the [security review](CODE_REVIEW.md#security-review), plus one that checks the zero-configuration behaviour is unchanged. When you fix a security bug, add its test there.

**[`playback.test.js`](../server/test/playback.test.js).** Regression tests for the server and bridge fixes of the [remediation](CODE_REVIEW.md#remediation): a command addressed by nickname reaches the connected screen rather than an older disconnected record (with the fallback when none is connected), a video change with an unknown video returns no target, and the bridge drops an OSC cue received while it is disconnected.

**[`reconnect.test.js`](../server/test/reconnect.test.js).** Identity of a reconnecting screen ([CR-10](CODE_REVIEW.md#cr-10)): takeover of a record held by a dead socket (simulated by a client that never answers `presenceCheck`), a live second window, wrong or missing secrets, screens without a secret, the races during the probe, and a check that secrets and hashes never reach the admins, the REST API or the log.

**[`persistence.test.js`](../server/test/persistence.test.js).** State kept across restarts ([CR-31](CODE_REVIEW.md#cr-31)): the server is killed and started again in the same temp folder. Covers what a screen gets back, protected ids, repeated kills during a stream of changes, unusable files and bad records, a deleted video, `MAX_CLIENTS`, persistence turned off, and the save on SIGTERM / SIGINT (skipped on Windows, where a signal just kills the process).

There are no browser or UI tests yet (the CRA example tests were removed: they tested the CRA template, not this app), so nothing automated covers the playback logic of `client-webapp` or the dashboard. A harness with simulated clients (Playwright) and generated test videos (ffmpeg) is [backlog item A4](BACKLOG.md#a4). Until then, the manual check above is the reference for the two React apps.
