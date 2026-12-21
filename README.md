# Remote Video Handler

Control the video shown on many screens (phones, tablets, PCs, projectors driven by a browser) from one admin dashboard, or from VJ software over OSC.

Each screen opens the **client** web app, picks a nickname and waits for instructions. From the **admin** dashboard (or from Resolume / TouchDesigner through the **OSC bridge**) you choose which video every screen loads, play and pause it, and change its opacity, either per screen or on all screens at once. Everything runs on a single Node.js server on the local network, with no internet connection needed during a show.

Designed for digital signage, multi-screen installations, video walls and live shows.

## Features

- **Real-time control** of every connected screen over Socket.IO
- **Per-screen or global commands**: `play`, `pause`, `changeVideo`, `changeVideoAndPlay`, `setOpacity`
- **OSC bridge** for Resolume, TouchDesigner or any OSC sender (UDP port 9000)
- **Admin dashboard**: live list of screens with their status, current video and playback state
- **Stable screen identity**: a screen that reloads or drops off the network gets its id, nickname, video, opacity and play/pause state back, also after a restart of the server (saved in `data/state.json`)
- **Self-healing connections**: screens and the OSC bridge reconnect by themselves, for as long as it takes
- **Automatic video discovery**: drop `.mp4`, `.webm`, `.ogg` or `.mov` files in a folder
- **HTTPS built in**: a self-signed certificate is generated on first start
- **Optional admin token** and OSC source allow-list for shared networks (off by default)
- **Docker image** with server and bridge; the container exits if either stops, so a restart policy brings both back

> **Current limits:** commands reach every screen within network latency, but there is **no time synchronisation** between screens, so videos may drift apart over time. Offline caching of the videos (service worker) is disabled. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#current-limits) and the [roadmap](docs/ROADMAP.md).

## How it works

```mermaid
flowchart LR
    subgraph control["Show control"]
        A["Admin dashboard<br/>/admin"]
        V["Resolume / TouchDesigner"]
    end
    subgraph node["Node.js"]
        S["HTTPS server<br/>Express + Socket.IO<br/>:3000"]
        B["OSC bridge<br/>UDP :9000"]
    end
    subgraph screens["Screens"]
        C1["Client /client"]
        C2["Client /client"]
        C3["Client /client"]
    end
    A -- adminCommand --> S
    V -- OSC --> B
    B -- adminCommand --> S
    S -- videoCommand --> C1 & C2 & C3
    C1 & C2 & C3 -- clientStatusUpdate --> S
    S -- clientListUpdate --> A & B
    S -. "/videos/*.mp4" .-> C1 & C2 & C3
```

## Requirements

- **Node.js 18 or later** and npm (`.env` files need 20.12+). Verified on Node 24 (the Docker image) and Node 26; older versions are no longer tested
- Every screen on the **same network** as the server, with a modern browser (Chrome, Safari, Firefox, Edge)
- Optional: Docker, and Resolume / TouchDesigner or another OSC sender

## Installation

```bash
git clone https://github.com/emanubiz/remote-video-handler.git
cd remote-video-handler
npm install
```

All dependencies (server and both React apps) are installed from the root `package.json`.

Put your videos in `server/static/videos/` (see [Adding videos](docs/DEVELOPMENT.md#adding-videos)).

## Usage

### Production (show)

```bash
npm start
```

This builds `client-webapp` and `admin-frontend`, copies the builds to `server/static/`, then starts the HTTPS server and the OSC bridge together.

If the frontends are already built:

```bash
npm run server        # HTTPS + Socket.IO server
npm run start:bridge  # OSC bridge, in a second terminal
```

### Development

```bash
npm run dev:server    # server with auto-restart (nodemon)
npm run build:all     # rebuild the frontends after changing them
npm run osc:test      # send test OSC messages to the bridge
npm test              # security and playback regression tests
```

The React dev servers (`npm run dev:client`, `npm run dev:admin`) need some extra setup: see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md#frontend-development).

## URLs

| What | URL |
|------|-----|
| Client (screens) | `https://<server-ip>:3000/client` |
| Admin dashboard | `https://<server-ip>:3000/admin` |
| Video list (REST) | `https://<server-ip>:3000/api/videos` |
| Client list (REST) | `https://<server-ip>:3000/api/clients` (needs the admin token when one is set) |
| OSC bridge | `udp://<server-ip>:9000` |

On startup the server prints the LAN addresses to use. The certificate is self-signed, so each device must accept the browser warning once ([how](docs/TROUBLESHOOTING.md#certificate-warning-on-phones-and-tablets)).

## Configuration

Everything works with the defaults. Port, paths, certificates, OSC settings and log level can be changed with environment variables or a `.env` file. Start from [`.env.example`](.env.example); the full reference is [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

### Security

By default there is **no authentication**: any device that can reach the server can open `/admin` and control the screens. That is fine on a network dedicated to the show. On a shared network (for example a venue Wi-Fi) set an admin token and restrict OSC:

```bash
# .env
ADMIN_TOKEN=<at least 16 random characters>
OSC_ALLOWED_SOURCES=192.168.1.20      # or OSC_LISTEN_HOST=127.0.0.1
```

The dashboard then asks for the token; screens keep working without it. See [docs/CONFIGURATION.md](docs/CONFIGURATION.md#security) and the [shared network checklist](docs/DEPLOYMENT.md#on-a-shared-network).

## Docker

```bash
docker build -t remote-video-handler .
docker run -p 3000:3000 -p 9000:9000/udp \
  -v "$(pwd)/videos:/usr/src/app/server/static/videos" \
  -v "$(pwd)/cert:/usr/src/app/cert" \
  -v "$(pwd)/data:/usr/src/app/data" \
  remote-video-handler
```

Details are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Documentation

| Document | Content |
|----------|---------|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, main flows, server state, limits |
| [docs/PROTOCOL.md](docs/PROTOCOL.md) | Socket.IO events, REST endpoints, OSC commands |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | Environment variables and options |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Local setup, folder structure, how to add videos and commands |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Docker, HTTPS and certificates, running a show on a LAN |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Certificates, autoplay, registration, OSC |
| [docs/CODE_REVIEW.md](docs/CODE_REVIEW.md) | Code review, security review and remediation: what was fixed, what is left |
| [docs/REMEDIATION_PLAN.md](docs/REMEDIATION_PLAN.md) | Second review pass: findings and phased plan (Phase 1 and the Docker part of Phase 2 are done) |
| [docs/BACKLOG.md](docs/BACKLOG.md) / [docs/ROADMAP.md](docs/ROADMAP.md) | Ideas for the evolution of the project, grouped in sprints |

## Tech stack

| Component | Technology |
|-----------|------------|
| Backend | Node.js, Express 4, `https` |
| Real time | Socket.IO 4 |
| External control | OSC (`node-osc`) |
| Frontends | React 18 (Create React App) |
| PWA | Workbox service worker (currently not registered) |
