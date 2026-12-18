# Configuration

Everything works without configuration. To change something, set environment variables or create a `.env` file in the folder you start the server from (normally the repository root), starting from [`.env.example`](../.env.example).

```bash
cp .env.example .env     # then edit only the lines you need
```

- `.env` is loaded automatically on **Node.js 20.12 or later** (`process.loadEnvFile`). On older versions (e.g. the `node:18` Docker image) pass variables through the environment instead (`docker run -e`, `--env-file`).
- Variables already set in the environment take precedence over `.env`.
- Empty values mean "use the default".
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

## TLS certificates

| Variable | Default | Description |
|----------|---------|-------------|
| `CERT_DIR` | `./cert` | Folder where the self-signed certificate is generated on first start. |
| `TLS_KEY_PATH` | `$CERT_DIR/server.key` | Private key used by the HTTPS server. |
| `TLS_CERT_PATH` | `$CERT_DIR/server.crt` | Certificate used by the HTTPS server. |

If either file is missing, a new self-signed pair is generated (CN `localhost`, RSA 2048, valid 365 days) at those paths. To use your own certificate (for example one made with [mkcert](https://github.com/FiloSottile/mkcert) and trusted by your devices), point `TLS_KEY_PATH` and `TLS_CERT_PATH` to it. See [DEPLOYMENT.md](DEPLOYMENT.md#https-and-certificates).

## Static content

| Variable | Default | Description |
|----------|---------|-------------|
| `STATIC_DIR` | `server/static` | Folder holding the frontend builds `admin-frontend/` and `client-webapp/` (written by `npm run build:all`). |
| `VIDEOS_DIR` | `$STATIC_DIR/videos` | Folder scanned for videos (`.mp4`, `.webm`, `.ogg`, `.mov`) and served at `/videos/`. |

## OSC bridge

| Variable | Default | Description |
|----------|---------|-------------|
| `OSC_LISTEN_HOST` | `0.0.0.0` | Interface the bridge listens on (UDP). `127.0.0.1` accepts OSC only from the same machine. |
| `OSC_LISTEN_PORT` | `9000` | UDP port for incoming OSC. |
| `BRIDGE_SERVER_URL` | `https://localhost:$PORT` | Socket.IO server the bridge connects to. Change it if the bridge runs on another machine. The certificate is not verified (self-signed). |

Fixed in code: the bridge tries to reconnect 5 times, 3 seconds apart, then gives up (restart it). The Resolume clip triggers are in `CLIP_TRIGGERS` in `osc-bridge.js`.

## OSC test sender

Used only by `npm run osc:test`.

| Variable | Default | Description |
|----------|---------|-------------|
| `OSC_SENDER_HOST` | `127.0.0.1` | Where to send the test messages. |
| `OSC_SENDER_PORT` | `$OSC_LISTEN_PORT` | UDP port to send to. |

## Frontends

The React apps are configured at **build time** by Create React App.

| Variable / setting | Where | Default | Description |
|--------------------|-------|---------|-------------|
| `REACT_APP_SERVER_URL` | environment when running `npm run dev:admin` | `https://localhost:3000` in development, page origin in production | Server the admin dashboard talks to. |
| `homepage` | `client-webapp/package.json` | `/client` | Base path of the client build. Must match the `/client` route of the server. |
| `homepage` | `admin-frontend/package.json` | `/admin` | Base path of the admin build. |

The client webapp always talks to the server that served it (`window.location.origin`).

## Fixed values

Not configurable today (candidates for the backlog):

| Value | Where |
|-------|-------|
| Video extensions `.mp4 .webm .ogg .mov` | `services/videos.service.js` |
| `Cache-Control: max-age=3600` for `.mp4` | `app.js` |
| CORS `*` (REST and Socket.IO) | `app.js`, `sockets/index.js` |
| Client reconnection: 5 attempts, 1 s apart | `client-webapp/src/App.js` |
| Certificate CN `localhost`, 365 days | `server.js` |
