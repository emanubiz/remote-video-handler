# Protocol

Everything that travels between the server, the clients (screens), the admin dashboard and the OSC bridge.

- [Socket.IO events](#socketio-events)
- [REST endpoints](#rest-endpoints)
- [OSC](#osc)
- [Shared types](#shared-types)

The types are defined with JSDoc in [`server/src/protocol.js`](../server/src/protocol.js), which also validates every incoming payload. Invalid payloads are **ignored** and a `WARN` line is written to the server log; they never crash the server.

## Socket.IO events

All parties connect to the default namespace of `https://<server>:<PORT>` (default port 3000).

### Overview

| Event | Direction | Payload | Answer |
|-------|-----------|---------|--------|
| [`registerClient`](#registerclient) | client -> server | `{ suggestedId, nickname }` | `videoCommand` (`updateState`), maybe `nicknameUpdated`; `clientListUpdate` to all |
| [`clientStatusUpdate`](#clientstatusupdate) | client -> server | `clientId, statusUpdate` | `clientListUpdate` to all |
| [`adminCommand`](#admincommand) | admin / bridge -> server | `{ targetClientId, command, videoId?, opacity? }` | `videoCommand` to targets; `clientListUpdate` to all |
| [`requestAdminStateSync`](#requestadminstatesync) | admin / bridge -> server | none | `clientListUpdate` to the sender |
| [`requestVideoList`](#requestvideolist) | any -> server | none | `videoListUpdate` to the sender |
| [`videoCommand`](#videocommand) | server -> client | `VideoCommandPayload` | client answers with `clientStatusUpdate` |
| [`nicknameUpdated`](#nicknameupdated) | server -> client | `string` | none |
| [`clientListUpdate`](#clientlistupdate) | server -> all / sender | `ClientState[]` | none |
| [`videoListUpdate`](#videolistupdate) | server -> sender | `VideoInfo[]` | none |

### `registerClient`

**Client -> server.** Sent by a screen on every (re)connection.

| Field | Type | Notes |
|-------|------|-------|
| `suggestedId` | `string \| null` | Id saved in `localStorage`; `null` on first start. Must match `^[A-Za-z0-9_-]{1,64}$`, otherwise treated as `null`. |
| `nickname` | `string` | Required, not blank. |

```js
socket.emit('registerClient', { suggestedId: 'client-k3j9x0a1b', nickname: 'Schermo 1' });
```

Server behaviour:

1. If `suggestedId` is `null`/invalid, or already bound to a **connected** client, a new id `client-xxxxxxxxx` is generated.
2. If `nickname` is used by a connected client, a random suffix is added (`Schermo 1-482`) and `nicknameUpdated` is sent.
3. The record is created (first video alphabetically, `paused`, opacity `1`) or re-attached.
4. `clientListUpdate` is broadcast and `videoCommand` with `command: 'updateState'` is sent to the screen.

### `clientStatusUpdate`

**Client -> server.** The screen reports what it is actually doing. Two arguments:

| Argument | Type | Notes |
|----------|------|-------|
| `clientId` | `string` | Must be the id bound to **this socket**, otherwise the update is ignored. |
| `statusUpdate` | `object` | Only the fields below are kept; anything else (e.g. `socketId`) or a wrong type is dropped. |

| Field | Type |
|-------|------|
| `status` | `string \| null` |
| `clientVideoStatus` | `string \| null` (`playing`, `paused`, `ended`, `unknown`) |
| `currentVideoId`, `currentVideoFilename` | `string \| null` |
| `opacity` | `number` 0..1 |
| `videoDownloadStatus` | `string \| null` (`pending`, `complete`, `error`, `not_supported`) |
| `downloadProgress` | `{ cachedCount: number, totalCount: number }` |
| `nickname` | non-empty `string` |
| `error` | `string \| null` |

```js
socket.emit('clientStatusUpdate', 'client-k3j9x0a1b', { clientVideoStatus: 'playing' });
```

### `adminCommand`

**Admin or OSC bridge -> server.**

| Field | Type | Notes |
|-------|------|-------|
| `targetClientId` | `string` | A `clientId`, a nickname (first match), or `'all'`. Required. |
| `command` | `string` | `play`, `pause`, `changeVideo`, `changeVideoAndPlay`, `setOpacity`. |
| `videoId` | `string \| null` | Video id or file name, for `changeVideo*`. Looked up in the real video list: unknown ids (or paths such as `../x`) leave the video unchanged. |
| `opacity` | `number \| null` | Required for `setOpacity`, between 0 and 1. |

| Command | Effect on the target state | Applies to disconnected clients |
|---------|----------------------------|---------------------------------|
| `play` | `clientVideoStatus = 'playing'` | no |
| `pause` | `clientVideoStatus = 'paused'` | no |
| `changeVideo` | video = `videoId`, `paused` | yes (stored for reconnection) |
| `changeVideoAndPlay` | video = `videoId`, `playing` | yes (stored for reconnection) |
| `setOpacity` | `opacity = opacity` | no |

```js
socket.emit('adminCommand', { targetClientId: 'all', command: 'changeVideoAndPlay', videoId: 'intro.mp4' });
socket.emit('adminCommand', { targetClientId: 'Schermo 1', command: 'setOpacity', opacity: 0.5 });
```

Every connected target receives a `videoCommand`; then `clientListUpdate` is broadcast.

### `requestAdminStateSync`

**Admin or bridge -> server**, no payload. The server answers only to the sender with `clientListUpdate`. The admin sends it when its tab becomes visible again; the bridge on connect.

### `requestVideoList`

**Any -> server**, no payload. Answered to the sender with `videoListUpdate`. Used by the bridge (`/command/getVideos`).

### `videoCommand`

**Server -> client.**

| Field | Type | Notes |
|-------|------|-------|
| `command` | `string` | One of the admin commands, or `updateState` |
| `videoId` | `string \| null` | Video the screen should have loaded |
| `videoFilename` | `string \| null` | Its file name; the screen loads `/videos/<encoded filename>` |
| `opacity` | `number` | Opacity to apply to the page |
| `clientVideoStatus` | `string` | Expected playback status |
| `clientId` | `string` | `updateState` only: the assigned id |
| `nickname` | `string` | `updateState` only: the assigned nickname |
| `videoDownloadStatus`, `downloadProgress` | | `updateState` only |

```json
{ "command": "changeVideoAndPlay", "videoId": "intro.mp4", "videoFilename": "intro.mp4", "opacity": 1, "clientVideoStatus": "playing" }
```

How the client applies it:

| Command | Client behaviour |
|---------|------------------|
| `updateState` | Stores id/nickname, loads the video, applies opacity, calls play/pause on the current element |
| `changeVideo` | Loads the new video; no autoplay |
| `changeVideoAndPlay` | Loads the new video and plays it on `loadeddata` (or just sets autoplay if it's the same video) |
| `play` / `pause` | `video.play()` / `video.pause()` |
| `setOpacity` | Sets the page opacity (only if 0..1 and different) |

### `nicknameUpdated`

**Server -> client**, payload: the new nickname (`string`). Sent when the requested nickname was already in use.

### `clientListUpdate`

**Server -> everyone** (or only the sender after `requestAdminStateSync`). Payload: `ClientState[]`, every client seen since the server started. Sent after each registration, status report, admin command and disconnection.

### `videoListUpdate`

**Server -> sender.** Payload: `VideoInfo[]`.

## REST endpoints

Base URL: `https://<server>:<PORT>`. No authentication. CORS allows any origin.

### `GET /api/videos`

Lists the playable files in `VIDEOS_DIR` (`.mp4`, `.webm`, `.ogg`, `.mov`, case-insensitive), sorted by display name.

```bash
curl -k https://localhost:3000/api/videos
```

`200 OK`

```json
[
  { "id": "intro_loop.mp4", "name": "Intro Loop", "filename": "intro_loop.mp4" },
  { "id": "outro.webm", "name": "Outro", "filename": "outro.webm" }
]
```

`500 Internal Server Error` if the folder can't be read:

```json
{ "error": "Impossibile leggere i video" }
```

### `GET /api/clients`

All clients seen since the server started, connected or not (same data as `clientListUpdate`).

```bash
curl -k https://localhost:3000/api/clients
```

`200 OK`

```json
[
  {
    "clientId": "client-k3j9x0a1b",
    "socketId": "aG5oi9tG_7vhZ-quAAAB",
    "nickname": "Schermo 1",
    "status": "Connesso",
    "currentVideoId": "intro_loop.mp4",
    "currentVideoFilename": "intro_loop.mp4",
    "opacity": 1,
    "clientVideoStatus": "playing",
    "videoDownloadStatus": "complete",
    "downloadProgress": { "cachedCount": 2, "totalCount": 2 }
  }
]
```

### Static routes

| Route | Content |
|-------|---------|
| `GET /videos/<file>` | Video files from `VIDEOS_DIR`. `.mp4` files are sent with `Cache-Control: public, max-age=3600`. Range requests are supported (seeking). `..` segments are rejected. |
| `GET /admin/*` | Admin build; unknown paths return `index.html` |
| `GET /client/*` | Client build; unknown paths return `index.html` |
| anything else | `404 Not Found` |

## OSC

The bridge (`npm run start:bridge`) listens for OSC over **UDP** on `OSC_LISTEN_HOST:OSC_LISTEN_PORT` (default `0.0.0.0:9000`, so it is reachable from other machines on the network) and forwards commands to the server as `adminCommand`.

### Targeting

The bridge keeps a **current target**, `all` at startup. Every action command goes to the current target until it is changed with `/command/setTarget`. The target can be a `clientId` or a nickname.

### Control commands

| Address | Arguments | Effect |
|---------|-----------|--------|
| `/command/setTarget` | `target` (string; numbers are converted to strings) | Sets the target of the next commands. Missing or empty argument: `all`. |
| `/command/getTargets` | none | Logs the known clients (`clientId (status)`) in the bridge console |
| `/command/getVideos` | none | Asks the server for the video list and logs it in the bridge console |

### Action commands

| Address | Arguments | Sent as |
|---------|-----------|---------|
| `/command/play` | none | `play` |
| `/command/pause` | none | `pause` |
| `/command/changeVideo` | `videoId` (string, e.g. `video1.mp4`) | `changeVideo` (video loaded, paused) |
| `/command/changeVideoAndPlay` | `videoId` (string) | `changeVideoAndPlay` |
| `/command/setOpacity` | `opacity` (float 0.0-1.0) | `setOpacity` |

### Clip triggers

Fixed address -> video mappings, defined in `CLIP_TRIGGERS` in `osc-bridge.js`:

| Address | Effect |
|---------|--------|
| `/composition/layers/1/clips/1/connect` | `changeVideoAndPlay` of `video2.mp4` on the current target (Resolume clip 1 of layer 1) |

### Validation

The bridge does only basic conversions; the server validates the resulting `adminCommand`. Unknown videos, opacity outside 0..1 (or not a number) and unknown addresses are ignored with a warning (unknown addresses in the bridge log, the rest in the server log).

### Example session

```text
/command/getTargets
/command/setTarget "Schermo 1"
/command/changeVideoAndPlay "intro.mp4"
/command/setOpacity 0.5
/command/setTarget "all"
/command/pause
```

Test without VJ software: `npm run osc:test` sends `/composition/layers/1/clips/1/connect`, `/command/play` and `/command/changeVideo "video123.mp4"`.

## Shared types

Defined in [`server/src/protocol.js`](../server/src/protocol.js):

| Type | Description |
|------|-------------|
| `VideoInfo` | `{ id, name, filename }` |
| `ClientState` | The server record of a screen (see [ARCHITECTURE.md](ARCHITECTURE.md#state-kept-by-the-server)) |
| `RegisterClientPayload` | `{ suggestedId, nickname }` |
| `AdminCommandPayload` | `{ targetClientId, command, videoId?, opacity? }` |
| `VideoCommandPayload` | Payload of `videoCommand` |
| `ClientStatusUpdate` | Fields accepted in `clientStatusUpdate` |
| `AdminCommandName`, `ConnectionStatus`, `ClientVideoStatus`, `VideoDownloadStatus`, `DownloadProgress` | Enumerations and helpers |
