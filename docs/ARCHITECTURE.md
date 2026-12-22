# Architecture

## Components

```mermaid
flowchart TB
    subgraph proc1["Process 1 - npm run server"]
        direction TB
        HTTPS["server.js<br/>HTTPS server + certificate"]
        APP["app.js<br/>Express: /api, /videos, /admin, /client"]
        IO["sockets/<br/>Socket.IO handlers"]
        SVC["services/clients.service<br/>in-memory client registry"]
        VID["services/videos.service<br/>video discovery"]
        PROTO["protocol.js<br/>types + validation"]
        SEC["security.js<br/>admin token, origins, headers, rate limit"]
        HTTPS --> APP
        APP --> SEC
        IO --> SEC
        HTTPS --> IO
        IO --> PROTO
        IO --> SVC
        APP --> VID
        SVC --> VID
        IO --> VID
    end
    subgraph proc2["Process 2 - npm run start:bridge"]
        BR["bridge/osc-bridge.js<br/>UDP :9000 -> Socket.IO client"]
    end
    FS[("server/static/videos<br/>*.mp4 *.webm *.ogg *.mov")]
    ADMIN["admin-frontend<br/>React dashboard"]
    CLIENT["client-webapp<br/>React player (one per screen)"]
    OSC["Resolume / TouchDesigner"]

    VID --> FS
    APP -. static files .-> ADMIN
    APP -. static files + videos .-> CLIENT
    ADMIN <-- Socket.IO --> IO
    CLIENT <-- Socket.IO --> IO
    OSC -- OSC/UDP --> BR
    BR <-- Socket.IO --> IO
```

| Component | Location | Responsibility |
|-----------|----------|----------------|
| HTTPS server | `server/src/server.js` | Creates the self-signed certificate if missing, starts HTTPS on `PORT`, attaches Socket.IO, prints the LAN URLs |
| Express app | `server/src/app.js` | REST API, static videos (`/videos`), built frontends (`/admin`, `/client`) with SPA fallback |
| REST routes | `server/src/api/` | `GET /api/videos`, `GET /api/clients` |
| Socket handlers | `server/src/sockets/` | Every Socket.IO event: registration, status reports, admin commands, sync requests |
| Protocol | `server/src/protocol.js` | Shared JSDoc types, command list, validation of every incoming payload |
| Security | `server/src/security.js` | Optional admin token (with brute-force throttling), browser origin policy, security headers, per-socket rate limiter |
| Clients service | `server/src/services/clients.service.js` | Registry of screens and their target state; applies admin commands |
| Videos service | `server/src/services/videos.service.js` | Lists playable files in `VIDEOS_DIR` |
| State store | `server/src/services/state.store.js` | Loads and saves the registry in `STATE_FILE` (atomic writes) |
| Config / logger | `server/src/config.js`, `server/src/utils/logger.js` | Environment configuration with defaults; leveled logs |
| OSC bridge | `server/src/bridge/osc-bridge.js` | Separate process: OSC/UDP -> `adminCommand` over Socket.IO |
| Client webapp | `client-webapp/` | One per screen: nickname, registration, fullscreen `<video>`, executes commands, reports status |
| Admin dashboard | `admin-frontend/` | Lists screens, sends commands globally or per screen |

The admin, the clients and the bridge all connect to the **same Socket.IO namespace** and use the same handlers. A socket has a role, decided at the handshake: *admin* (dashboard, bridge) or *screen*. Admin sockets join the `admins` room, the only one that receives the client list, and only they may send `adminCommand`. By default (`ADMIN_TOKEN` not set) every socket is an admin, so any device that can reach the server can control the screens; with `ADMIN_TOKEN` set a socket must present the token to become one (see [PROTOCOL.md](PROTOCOL.md#connection-and-authentication) and the [security review](CODE_REVIEW.md#security-review)).

## Main flows

### 1. Client registration

```mermaid
sequenceDiagram
    autonumber
    participant U as User (screen)
    participant C as Client webapp
    participant S as Server
    participant A as Admin

    U->>C: opens /client, types nickname
    Note over C: nickname and clientId<br/>saved in localStorage
    C->>S: GET /api/videos
    S-->>C: VideoInfo[] (status "complete")
    C->>S: connect (Socket.IO)
    C->>S: registerClient { suggestedId, nickname, clientSecret }
    alt id missing, invalid, used by a live client or not owned
        S->>S: generate client-xxxxxxxxx
    end
    alt nickname used by a connected client
        S->>S: nickname-NNN (sent again as nicknameUpdated after updateState)
    end
    S->>S: registerClient(): new record (first video, paused, opacity 1)<br/>or reattach existing record
    S-->>A: clientListUpdate (broadcast)
    S-->>C: videoCommand { command: "updateState", clientId, nickname, videoId, ... }
    C->>C: save id/nickname, load video, apply opacity,<br/>play if the state says "playing"
    C->>S: clientStatusUpdate(clientId, { videoDownloadStatus, downloadProgress })
    S-->>A: clientListUpdate (broadcast)
```

The socket is created once per page load: receiving an id or a different nickname from the server does not reconnect it. The video list is fetched in parallel with the connection; whichever finishes last, the catalog status is reported once the screen has its id.

### 2. Command from the admin

```mermaid
sequenceDiagram
    autonumber
    participant A as Admin
    participant S as Server
    participant C1 as Client 1
    participant C2 as Client 2 (disconnected)

    A->>S: adminCommand { targetClientId: "all", command: "changeVideoAndPlay", videoId: "intro.mp4" }
    S->>S: validateAdminCommand()
    S->>S: handleAdminCommand(): look up video,<br/>update target state of every client
    Note over S,C2: video changes are stored for disconnected<br/>clients too (applied when they reconnect)
    S-->>C1: videoCommand { command, videoId, videoFilename, opacity, clientVideoStatus }
    S-->>A: clientListUpdate (broadcast)
    C1->>S: clientStatusUpdate { currentVideoId, currentVideoFilename }
    S-->>A: clientListUpdate (broadcast)
    C1->>C1: load video, play on "loadeddata"
    Note over C1: reported only when the browser<br/>fires the "playing" event
    C1->>S: clientStatusUpdate { clientVideoStatus: "playing" }
    S-->>A: clientListUpdate (broadcast)
```

A screen reports **only the fields that changed**, never its full state, so a report can't put stale values back over a command that has just arrived. If the video doesn't exist, the command stops in `handleAdminCommand()`: nothing is stored and no `videoCommand` is sent.

### 3. OSC command to the clients

```mermaid
sequenceDiagram
    autonumber
    participant R as Resolume / TouchDesigner
    participant B as OSC bridge
    participant S as Server
    participant C as Client

    B->>S: connect, requestAdminStateSync
    S-->>B: clientListUpdate (kept as knownClients)
    R->>B: /command/setTarget "Schermo 1"
    Note over B: currentTarget = "Schermo 1"<br/>(stateful, default "all")
    R->>B: /command/setOpacity 0.5
    B->>S: adminCommand { targetClientId: "Schermo 1", command: "setOpacity", opacity: 0.5 }
    S->>S: validate, resolve target by id or nickname<br/>(connected screen first)
    S-->>C: videoCommand { command: "setOpacity", opacity: 0.5, ... }
    C->>C: page opacity = 0.5
```

While the bridge is not connected to the server it **drops** the OSC commands it receives (with a `WARN`) instead of queueing them: a cue replayed late, after a reconnection, is worse than a missed one.

### 4. Disconnection and reconnection

When a socket closes, the server marks the client `Disconnesso` and clears its `socketId`, keeping the record. When the screen reconnects with the same `suggestedId`, the record is reattached and the client receives `updateState` with the stored video, opacity and playback status: if that says `playing`, playback starts as soon as the video is loaded. A page that stayed open with that video loaded goes on from where it is; a reloaded page, or a video that failed in the meantime, starts from the beginning of the file. The screen then reports its catalog status again.

A dropped network is noticed by the server only after up to about 45 s (ping interval + timeout), so a screen often comes back while its record is still *Connesso*. To get it back it presents its `clientSecret`; the server then asks the old socket for a sign of life (`presenceCheck`, 2 s). No answer: the record moves to the new socket with its video, opacity, playback status and nickname, and the old connection is closed. An answer means it is another open window of the same browser (windows share `localStorage`): it is left alone and the new one gets its own id, kept in `sessionStorage` until it is closed. The rules are in [PROTOCOL.md](PROTOCOL.md#registerclient).

Screens and the bridge retry the connection forever, with a growing delay (up to 10 s for screens, 15 s for the bridge).

## State kept by the server

The state is **in memory** in `clients.service.js` (a `Map` keyed by `clientId`, at most `MAX_CLIENTS` records). The part that must survive a restart is also saved to `STATE_FILE` (`data/state.json`) by `state.store.js`: id, nickname, video, opacity, playback status, time of disconnection, hash of the screen's secret and whether it ever received a command.

- **Saving:** at most once every 500 ms and only if something changed, with a temp file, fsync and rename, so a crash leaves the previous file or the new one, never half of one. Pending changes are written on SIGINT / SIGTERM.
- **Loading:** before the server listens. The content is validated like network input; bad records are skipped, an unusable file is set aside. Restored screens are *Disconnesso* until they come back and are reattached as in [flow 4](#4-disconnection-and-reconnection).
- **Missing video:** checked when the screen reattaches, not at load. It gets the first video, paused; an empty videos folder changes nothing.

```js
clients = Map {
  "client-Zk3J9x0a1b_Q" => {
    clientId: "client-Zk3J9x0a1b_Q",
    socketId: "aG5oi9tG_7vhZ-quAAAB",   // null while disconnected
    nickname: "Schermo 1",
    status: "Connesso",                  // or "Disconnesso"
    currentVideoId: "intro.mp4",
    currentVideoFilename: "intro.mp4",
    opacity: 1,
    clientVideoStatus: "playing",        // playing | paused | ended | unknown
    videoDownloadStatus: "complete",     // pending | complete | error | not_supported
    downloadProgress: { cachedCount: 3, totalCount: 3 }
  }
}
```

Two parties write to this record:

| Field | Written by | Meaning |
|-------|------------|---------|
| `clientId`, `socketId`, `status` | server only | identity and connection |
| `currentVideo*`, `opacity`, `clientVideoStatus` | server (commands) **and** client (reports) | what the screen should show / what it reports it shows |
| `videoDownloadStatus`, `downloadProgress`, `nickname` | client reports | reported by the screen |

Because the same fields hold both the *target* state (set by commands) and the *reported* state (set by the client), the admin sees whichever arrived last: a command is shown as applied before the screen confirms it. Separating the two is a backlog item. Reports are partial (only the changed fields), which keeps a screen from overwriting a fresh command with old values.

Other state:

- **Video list**: not cached; the folder is read on every request, registration and video command.
- **OSC bridge**: the current target (`currentTarget`) and the last client list.
- **Client webapp**: `clientId`, `nickname` and `clientSecret` in `localStorage`; an extra window keeps its own `clientId` and `nickname` in `sessionStorage`. If the browser blocks the storage the screen works, but is a new one every time the page is opened.

## Current limits

- **No time synchronisation**: each screen executes a command when it arrives. Network latency, decoding and loading times differ, so screens start at slightly different moments and drift during long videos. Sprint B of the [roadmap](ROADMAP.md) addresses this.
- **Playback position is not kept**: the server does not know it. A reloaded screen gets its video back, but from the beginning of the file; screens that stayed open go on from where they are, so after a reconnection they may not be aligned.
- **Authentication is opt-in**: without `ADMIN_TOKEN` anyone on the network can open `/admin`; OSC is never authenticated (it can only be restricted by sender IP or bound to localhost). See [DEPLOYMENT.md](DEPLOYMENT.md#on-a-shared-network).
- **Screens are not authenticated**: anyone on the network can register as a screen and download the videos. The id of a screen, though, can be reused only with its secret.
- **No offline caching**: there is no service worker, so videos are streamed from the server (cached by the browser for 1 hour). The status shown as "Catalogo video" (field `videoDownloadStatus`) only means the video list was fetched.
- **Broadcast to every admin**: every state change sends the full client list to every admin socket (to every socket, screens included, when `ADMIN_TOKEN` is not set).
- **Two processes, supervised only in Docker**: server and bridge are separate processes. The bridge reconnects to the server by itself, forever. In the Docker image `start.sh` stops the container when either process exits, so a restart policy brings both back; with `npm start` nothing stops or restarts the other one.
