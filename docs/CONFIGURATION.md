# Configuration

Everything works without configuration. To change something, set environment variables or create a `.env` file in the folder you start the server from (normally the repository root), starting from [`.env.example`](../.env.example).

```bash
cp .env.example .env     # then edit only the lines you need
```

- `.env` is loaded automatically on **Node.js 20.12 or later** (`process.loadEnvFile`); on older versions pass variables through the environment instead. In Docker the file is not copied into the image: use `docker run -e` or `--env-file`.
- Variables already set in the environment take precedence over `.env`.
- Empty values mean "use the default", except for `STATE_FILE` ([below](#persistence)).
- Relative paths are resolved from the current working directory.
- `.env` is ignored by git and by Docker: never commit it.

The values are read by [`server/src/config.js`](../server/src/config.js), shared by the server and the OSC bridge.

## Server

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | HTTPS port for the web apps, REST API and Socket.IO. Must be 1-65535, otherwise the server refuses to start. |
| `HOST` | `0.0.0.0` | Interface to bind. Keep `0.0.0.0` so screens on the LAN can connect; `127.0.0.1` for local tests only. |
| `PUBLIC_HOST` | *(auto)* | Host or IP printed in the startup log for the LAN URLs. Empty: every non-internal IPv4 address of the machine is printed. Only affects the log. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` or `silent`. `debug` also logs every socket connection, sync request and ignored status update. |

## Security

Everything here is optional: with no configuration the server behaves as it always did on a local network. On a **shared network** (venue Wi-Fi, other people's devices) set at least `ADMIN_TOKEN` and restrict OSC. The reasons are in [CODE_REVIEW.md](CODE_REVIEW.md#security-review); a checklist is in [DEPLOYMENT.md](DEPLOYMENT.md#on-a-shared-network).

| Variable | Default | Description |
|----------|---------|-------------|
| `ADMIN_TOKEN` | *(empty)* | Shared secret for the admin dashboard and the OSC bridge. **Empty: no authentication**, any device that reaches the server can control the screens (a warning is logged at startup). Set: `adminCommand`, the client list (`clientListUpdate`, `GET /api/clients`) and `requestAdminStateSync` require it; `/admin` asks for it once and remembers it in the browser; screens (`/client`) keep working without it. Use at least 16 random characters. |
| `ALLOWED_ORIGINS` | *(empty)* | Extra browser origins (comma separated, e.g. `https://192.168.1.60:3002`) allowed to call the REST API and Socket.IO. Always allowed: the server's own pages, pages on `localhost` / `127.0.0.1` (dev servers on the same machine) and non-browser programs (the bridge, curl). `*` allows any web page, as before the review. |
| `MAX_CLIENTS` | `500` | Maximum number of screen records kept in memory. When full, the record of a disconnected screen is forgotten: first those that never received a command, then the one gone for longest; if all are connected, a new registration is refused and that connection is closed. `0` = no limit. |
| `MAX_CONNECTIONS_PER_IP` | `50` | Maximum simultaneous Socket.IO connections from one IP address. Raise it if many screens share one address (several browser windows on one PC, or screens behind a NAT). `0` = no limit. |
| `CLIENT_EVENT_RATE` | `50` | Events per second accepted from one screen socket (bursts of twice as many); the rest is dropped with a `WARN`. `0` = no limit. |
| `ADMIN_EVENT_RATE` | `500` | Admin events (`adminCommand`, `requestAdminStateSync`) per second accepted from one admin socket, the bridge included (bursts of twice as many). Far above what the opacity slider or an OSC fader produces; it only stops floods. Raise it if you drive many parameters at high rate over OSC and see `Troppi comandi admin` in the log. `0` = no limit. |

If the server sees **the same address for every device** (Docker Desktop on Windows/macOS, a reverse proxy, a NAT in front of the server), `MAX_CONNECTIONS_PER_IP` becomes a limit on all the screens together, and ten wrong admin tokens from anyone lock every admin out for a minute: raise or disable the first (`0`) and rely on a long random token for the second.

Generate a token:

```bash
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
```

Put the same `ADMIN_TOKEN` in the environment (or `.env`) of the **server and the bridge**: with `npm start` and with Docker they share it automatically. The token is never written to the logs. Ten wrong tokens from one IP block that IP's admin attempts for a minute.

What `ADMIN_TOKEN` does **not** protect: the video files and the video list (screens need them without a token), and OSC, which has no authentication of its own: see `OSC_ALLOWED_SOURCES` and `OSC_LISTEN_HOST` [below](#osc-bridge).

Always on, no configuration: security headers (CSP, `X-Frame-Options`, `nosniff`), 100 kB limit on incoming Socket.IO messages, validation and length limits on everything a screen sends (nickname: 64 characters), error pages without stack traces.

## TLS certificates

| Variable | Default | Description |
|----------|---------|-------------|
| `CERT_DIR` | `./cert` | Folder where the self-signed certificate is generated on first start. |
| `TLS_KEY_PATH` | `$CERT_DIR/server.key` | Private key used by the HTTPS server. |
| `TLS_CERT_PATH` | `$CERT_DIR/server.crt` | Certificate used by the HTTPS server. |

If either file is missing, a new self-signed pair is generated (CN `localhost`, RSA 2048, valid 365 days) at those paths; the private key is written readable by its owner only (mode `0600`, no effect on Windows). To use your own certificate (for example one made with [mkcert](https://github.com/FiloSottile/mkcert) and trusted by your devices), point `TLS_KEY_PATH` and `TLS_CERT_PATH` to it. See [DEPLOYMENT.md](DEPLOYMENT.md#https-and-certificates).

## Static content

| Variable | Default | Description |
|----------|---------|-------------|
| `STATIC_DIR` | `server/static` | Folder holding the frontend builds `admin-frontend/` and `client-webapp/` (written by `npm run build:all`). |
| `VIDEOS_DIR` | `$STATIC_DIR/videos` | Folder scanned for videos (`.mp4`, `.webm`, `.ogg`, `.mov`) and served at `/videos/`. Other files in it are not served. |

## Persistence

| Variable | Default | Description |
|----------|---------|-------------|
| `STATE_FILE` | `./data/state.json` | Where the screen assignments (id, nickname, video, opacity, play/pause) are saved, and read again when the server starts. **Set but empty** (`STATE_FILE=`): nothing is saved, and a restart forgets everything. The folder is created if missing. |

- It must not be inside `STATIC_DIR` or `VIDEOS_DIR`, which are served over HTTP: the server refuses to start. The file holds the ids and the SHA-256 of the screens' secrets, never the secrets; it is readable by its owner only (mode `0600`, no effect on Windows).
- Don't edit it while the server runs: it is overwritten. An unreadable file is renamed to `state.json.corrupt-<date>` and the server starts with no saved state.
- Two servers must not share the same file: when starting both from the same folder, give each its own `STATE_FILE`.

## OSC bridge

| Variable | Default | Description |
|----------|---------|-------------|
| `OSC_LISTEN_HOST` | `0.0.0.0` | Interface the bridge listens on (UDP). `127.0.0.1` accepts OSC only from the same machine: the safest choice when Resolume/TouchDesigner run on the server machine. |
| `OSC_LISTEN_PORT` | `9000` | UDP port for incoming OSC. |
| `OSC_ALLOWED_SOURCES` | *(empty)* | Comma-separated IPv4 addresses allowed to send OSC (e.g. `192.168.1.20,127.0.0.1`). Empty: any address. Messages from other addresses are ignored with a `WARN`. UDP source addresses can be forged by a device on the same network, so this stops mistakes and casual attempts, not a determined attacker: for that, use `OSC_LISTEN_HOST=127.0.0.1` or a dedicated network. |
| `BRIDGE_SERVER_URL` | `https://localhost:$PORT` | Socket.IO server the bridge connects to. Change it if the bridge runs on another machine (then also set `BRIDGE_CA_PATH`). |
| `BRIDGE_CA_PATH` | *(empty)* | How the bridge checks that it is talking to the real server. **Empty, server on the same machine** (the default, Docker included): the bridge reads the server's certificate (`TLS_CERT_PATH`) and **pins** it, i.e. it accepts exactly that certificate and no other; nothing to configure, and it keeps working with an expired or mkcert certificate. **Set to a copy of the server's certificate**: pinned in the same way (for a bridge on another machine). **Set to a CA certificate** (e.g. the mkcert root): normal verification, host name included. **Empty, server on another machine**: the certificate is not verified, as before, with a `WARN`; if `ADMIN_TOKEN` is set the bridge refuses to start rather than send the token to an unverified server. |
| `ADMIN_TOKEN` | *(empty)* | Same value as the server: see [Security](#security). |

Fixed in code: the bridge retries the connection to the server forever, 3 seconds apart at first and up to 15 seconds; OSC commands received while it is disconnected are dropped with a `WARN`, never queued and replayed. The Resolume clip triggers are in `CLIP_TRIGGERS` in `osc-bridge.js`.

## OSC test sender

Used only by `npm run osc:test`.

| Variable | Default | Description |
|----------|---------|-------------|
| `OSC_SENDER_HOST` | `127.0.0.1` | Where to send the test messages. |
| `OSC_SENDER_PORT` | `$OSC_LISTEN_PORT` | UDP port to send to. |

## Frontends

The React apps are built by Vite. The settings shared by both are in `vite.shared.mjs`; each app has a small `vite.config.mjs`. Nothing here needs to be changed for normal use.

| Variable / setting | Where | Default | Description |
|--------------------|-------|---------|-------------|
| `DEV_SERVER_URL` | shell environment (not `.env`) when running `npm run dev`, `dev:client` or `dev:admin` | `https://localhost:3000` | Server the Vite dev servers forward `/api`, `/videos` and `/socket.io` to. Its certificate is not verified. Not used by the builds: the pages always connect to the server they are opened from. It replaces `REACT_APP_SERVER_URL`, which has no effect any more, not even in a build. |
| `base` | `client-webapp/vite.config.mjs` | `/client/` | Base path of the client build. Must match the `/client` route of the server. |
| `base` | `admin-frontend/vite.config.mjs` | `/admin/` | Base path of the admin build. |
| `port` | the two `vite.config.mjs` | `5173` client, `5174` admin | Ports of the dev servers. |
| `BROWSER_TARGETS` | `vite.shared.mjs` | Chrome 64, Edge 79, Firefox 67, Safari 12 | Oldest browsers the builds are compiled for. |

Both apps always talk to the server that served the page (`window.location.origin`).

## Fixed values

Not configurable today (candidates for the backlog):

| Value | Where |
|-------|-------|
| Video extensions `.mp4 .webm .ogg .mov` | `services/videos.service.js` |
| `Cache-Control: max-age=3600` for `.mp4` | `app.js` |
| Incoming Socket.IO message limit (100 kB) | `sockets/index.js` |
| Content Security Policy and other security headers | `security.js` |
| Wrong admin tokens tolerated per IP (10 per minute) | `security.js` |
| Maximum lengths (nickname 64, target 128, video id 255, error 500) | `protocol.js` |
| Client reconnection: unlimited attempts, 1 s apart at first, up to 10 s | `client-webapp/src/App.jsx` |
| Bridge reconnection: unlimited attempts, 3 s apart at first, up to 15 s | `bridge/osc-bridge.js` |
| Admin opacity slider: at most one `setOpacity` every 40 ms per screen (25 per second), last value always sent | `admin-frontend/src/App.jsx` |
| State file: at most one write every 500 ms | `services/state.store.js` |
| Wait for the last save when the server is stopped: 3 s at most | `server.js` |
| Certificate CN `localhost`, 365 days | `server.js` |
