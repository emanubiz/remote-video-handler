# Backlog

> **These are ideas for the evolution of the project, not commitments.** Nothing here is planned or promised: it is a list of possible directions, written down so they are not lost and so they can be discussed, reordered or dropped. The grouping into sprints is in [ROADMAP.md](ROADMAP.md).

Each item has an **ID**, a **description**, the **motivation**, its **dependencies**, a verifiable **done when** criterion and a rough **size**: **S** (up to a couple of days), **M** (about a week), **L** (more than a week).

## Cross-cutting requirement: testability

Every item must be testable **offline, headless and without a GPU**:

- clients are simulated with **Playwright** (headless Chromium, `--use-gl=swiftshader` or equivalent software rendering for WebGL);
- test videos are generated with **ffmpeg** (e.g. `testsrc2`, a burned-in frame counter and timecode), so no media files are committed and the tests know exactly which frame should be on screen;
- video effects are verified on **pixel correctness** (comparison with a reference within a tolerance), never on frame rate or timing performance, which depend on the machine.

## Index

| Sprint | Items |
|--------|-------|
| A - Foundations | [A1](#a1) Vite · [A2](#a2) TypeScript · [A3](#a3) Shared protocol package · [A4](#a4) Test harness · [A5](#a5) CI |
| B - Sync between clients | [B1](#b1) Shared clock · [B2](#b2) Play at T · [B3](#b3) Drift correction · [B4](#b4) Drift telemetry · [B5](#b5) Sync acceptance test |
| C - Video effects pipeline | [C1](#c1) WebGL pipeline · [C2](#c2) LUT and grading · [C3](#c3) Chroma key · [C4](#c4) Blur, glitch, feedback, masks · [C5](#c5) Transitions · [C6](#c6) Keyframes and presets · [C7](#c7) Layers and blend modes · [C8](#c8) Pixel reference tests |
| D - Reactive effects and external control | [D1](#d1) OSC parameters · [D2](#d2) MIDI · [D3](#d3) Tap tempo and shared BPM · [D4](#d4) Controller mapping |
| E - Video wall | [E1](#e1) Grid split · [E2](#e2) Bezel and calibration · [E3](#e3) Cross-screen effects |
| F - Show control | [F1](#f1) Cue list · [F2](#f2) Client groups · [F3](#f3) Screen preview · [F4](#f4) Deterministic replay |
| G - Robustness | [G1](#g1) Rejoin current state · [G2](#g2) Persistence · [G3](#g3) Offline video cache · [G4](#g4) Healthcheck and structured logs |
| Extra | [X1](#x1) Security · [X2](#x2) Dependency hygiene · [X3](#x3) Traffic and performance · [X4](#x4) QR code onboarding · [X5](#x5) Identify screen · [X6](#x6) Video management · [X7](#x7) Wake lock and device health · [X8](#x8) Audio |

---

## Sprint A - Foundations

<a id="a1"></a>
### A1 - Migrate client and admin from Create React App to Vite

- **Status: done** ([details](CODE_REVIEW.md#vite)). Left out on purpose: `vite-plugin-pwa`. The service worker was disabled and its code has been removed; [G3](#g3) will add the plugin when offline caching is really built.
- **Description:** replace `react-scripts` with Vite in `client-webapp` and `admin-frontend`; keep the `/client` and `/admin` base paths and the build output in `server/static/*`; dev servers with a proxy to the HTTPS Socket.IO server; the service worker built with `vite-plugin-pwa` (Workbox).
- **Motivation:** CRA is deprecated and brings most of the 101 `npm audit` findings and deprecation warnings; `npm run dev` is broken today (port clash, no proxy: [CR-33](CODE_REVIEW.md)); Vite builds in seconds.
- **Dependencies:** none.
- **Done when:** `npm run dev` starts server + both dev servers with hot reload and a working Socket.IO connection; `npm run build:all` produces working builds served at `/client` and `/admin`; `react-scripts` is no longer in `package.json`; `npm audit` shows no critical/high finding coming from the frontend toolchain.
- **Size:** M

<a id="a2"></a>
### A2 - TypeScript on server and frontends

- **Description:** convert server, bridge and both React apps to TypeScript (`strict`), starting from the JSDoc types in `server/src/protocol.js`.
- **Motivation:** the protocol has many optional fields and three peers; type errors are today found only at runtime during a show.
- **Dependencies:** A1 (simpler with Vite).
- **Done when:** no `.js` source files left in `server/src`, `client-webapp/src`, `admin-frontend/src`; `tsc --noEmit` passes with `strict: true` and no `any` in protocol types; build and start unchanged.
- **Size:** L

<a id="a3"></a>
### A3 - Shared, typed and validated protocol package

- **Description:** a `packages/protocol` workspace with event names, payload schemas (e.g. **zod**) and inferred types, used by server, client, admin and bridge. The server validates with the same schemas (replacing the hand-written validators); the clients get typed `emit`/`on` wrappers. Includes English enum values for connection status (UI translates).
- **Motivation:** today the protocol is duplicated in four places and documented by hand; schema-first removes drift and gives validation for free.
- **Dependencies:** A2.
- **Done when:** every Socket.IO event is defined once in the package; server, client, admin and bridge import it; an invalid payload is rejected by the schema (unit test per event); `docs/PROTOCOL.md` tables are generated or checked against the schemas in CI.
- **Size:** M

<a id="a4"></a>
### A4 - Test harness: simulated clients and generated videos

- **Description:** a test harness that (1) generates test videos with ffmpeg: a large frame counter and a burned-in timecode, several resolutions/frame rates, short loops; (2) starts the server on a free port with a temporary videos folder; (3) opens N clients and the admin with **Playwright** (headless Chromium); (4) reads the frame currently displayed on each client (from the burned-in counter, via canvas capture or `requestVideoFrameCallback` metadata). Plus unit tests for services and validators.
- **Motivation:** today there are only server-level regression tests (`server/test/security.test.js`, `server/test/playback.test.js`): nothing checks what a screen really shows; every later sprint (sync, effects, wall, replay) needs to measure what each screen shows.
- **Dependencies:** none (easier after A1).
- **Done when:** `npm test` runs offline and headless, without a GPU, on Windows and Linux; it generates the videos, starts the server, connects 4 simulated clients and checks that `changeVideoAndPlay` from the admin makes every client display the expected video (frame counter readable and increasing); unit coverage of `protocol` and `services` >= 80%.
- **Size:** L

<a id="a5"></a>
### A5 - Continuous integration

- **Description:** GitHub Actions workflow on every push/PR: install with cache, lint (ESLint), typecheck, unit + Playwright tests (with ffmpeg installed in the runner), build of both frontends, `docker build`.
- **Motivation:** catch regressions automatically; today a broken Docker image went unnoticed ([CR-05](CODE_REVIEW.md)).
- **Dependencies:** A4 (tests), A2 (typecheck).
- **Done when:** a PR shows the checks lint / typecheck / test / build / docker; a deliberately broken test makes the workflow fail; total run time under 15 minutes.
- **Size:** S

## Sprint B - Sync between clients

<a id="b1"></a>
### B1 - Shared clock

- **Description:** each client estimates its offset from the server clock with an NTP-like exchange over Socket.IO (client sends `t0`, server answers `t1/t2`, client records `t3`), repeated periodically, keeping the samples with the lowest round-trip time and filtering outliers (e.g. median of the best N). Exposes `serverNow()` on the client.
- **Motivation:** commands are executed on arrival today, so screens start at different moments ([CR-36](CODE_REVIEW.md)); any synchronisation needs a common time base.
- **Dependencies:** A3 (new events in the protocol), A4 (to test it).
- **Done when:** with simulated network jitter (Playwright network emulation or an artificial delay on the server) of ±20 ms, the estimated offset of every simulated client converges within ±2 ms of the true offset in under 10 s, and stays there; the offset and its uncertainty are visible in the admin.
- **Size:** M

<a id="b2"></a>
### B2 - "Play at T" command

- **Description:** commands carry an execution time on the shared clock (`at: serverTime + lead`, lead configurable, e.g. 500 ms). Clients preload, seek to the right position, and start exactly at `T` (scheduling with the shared clock; late clients start at `position = now - T`). Also replaces the single autoplay flag with a small loading/playing state machine ([CR-28](CODE_REVIEW.md)).
- **Motivation:** a common start time is the base of every multi-screen effect.
- **Dependencies:** B1.
- **Done when:** with 8 simulated clients, after a `changeVideoAndPlay` with `at`, the first displayed frame of every client differs by at most 1 frame from the expected one (read from the frame counter); a client joining 5 s late starts at the correct position.
- **Size:** M

<a id="b3"></a>
### B3 - Continuous drift correction

- **Description:** each client compares its playback position with the expected one (`(serverNow - T) mod duration`) and corrects small errors by changing `playbackRate` slightly (e.g. ±0.5-3%, proportional), seeking only beyond a threshold (e.g. 3 frames) to avoid visible jumps. Handles loops.
- **Motivation:** even with a common start, decoders drift by milliseconds per minute.
- **Dependencies:** B1, B2, B4 (to measure).
- **Done when:** in a 10-minute test with one simulated client slowed down artificially (e.g. CPU throttling via CDP), the measured drift stays within ±1 frame without visible seeks after the first 5 s; corrections are logged.
- **Size:** M

<a id="b4"></a>
### B4 - Drift measurement and telemetry

- **Description:** each client measures the displayed frame with `requestVideoFrameCallback` (`mediaTime`, `presentationTime`) against the expected position, and sends periodic telemetry (drift, playbackRate, dropped frames, clock offset, RTT) to the server; the admin shows it per screen, with a warning colour beyond a threshold.
- **Motivation:** you can't correct or trust what you don't measure; also useful on site to spot weak devices.
- **Dependencies:** B1.
- **Done when:** the admin shows for each screen drift in frames, offset and RTT, updated at least every 2 s; in the test harness the reported drift matches the drift read from the burned-in frame counter within ±1 frame.
- **Size:** M

<a id="b5"></a>
### B5 - Sync acceptance test

- **Description:** long-running Playwright test (nightly, not on every PR) with 8 simulated clients playing a looping test video with a frame counter.
- **Motivation:** the sprint goal must be verified automatically and repeatably.
- **Dependencies:** A4, B1-B4.
- **Done when:** **8 simulated clients stay within ±1 frame of each other for 30 minutes**, verified by reading the frame counter of the test video on every client at least once per second; the test produces a drift report (max, p99) as an artifact.
- **Size:** S

## Sprint C - Video effects pipeline (WebGL)

<a id="c1"></a>
### C1 - WebGL rendering with a composable effect chain

- **Description:** clients render the `<video>` into a WebGL canvas (video as texture) through an ordered chain of effect passes (fragment shaders, ping-pong framebuffers). Effects are declared as data (`{ type, params }`) and the chain can be changed at runtime by a command. Fallback to the plain `<video>` when WebGL is unavailable.
- **Motivation:** all visual features (C2-C7, E) need a programmable pipeline; CSS `opacity` is the only effect today.
- **Dependencies:** A3 (effect commands in the protocol), A4 (headless WebGL in tests).
- **Done when:** a `setEffects` command applies a chain to a client; with an empty chain the canvas output equals the source frame (pixel diff within tolerance) in headless Chromium with software GL; adding/removing effects doesn't interrupt playback.
- **Size:** L

<a id="c2"></a>
### C2 - 3D LUTs (.cube) and colour grading

- **Description:** load `.cube` 3D LUTs (from a `luts/` folder, listed like videos) as 3D textures, with intensity; basic grading controls (exposure, contrast, saturation, temperature, lift/gamma/gain).
- **Motivation:** colour matching between different screens/projectors and the look of the show.
- **Dependencies:** C1.
- **Done when:** for a set of test frames and LUTs, the output matches ffmpeg's `lut3d` filter within the tolerance defined in C8; grading parameters at neutral values give the identity.
- **Size:** M

<a id="c3"></a>
### C3 - Chroma key

- **Description:** key colour, similarity, smoothness, spill suppression; the keyed area shows the layer below (or transparency).
- **Motivation:** classic show effect; needed for layering (C7).
- **Dependencies:** C1.
- **Done when:** on generated green-screen test frames, the alpha/output matches ffmpeg's `chromakey` filter within the C8 tolerance.
- **Size:** S

<a id="c4"></a>
### C4 - Blur, glitch, feedback and masks

- **Description:** separable Gaussian blur; glitch (RGB split, block displacement, scanlines) driven by a seed; feedback (previous output blended into the next frame, with zoom/rotate/decay); masks (shape and image masks, invert, feather).
- **Motivation:** a basic creative toolkit for VJ use.
- **Dependencies:** C1.
- **Done when:** each effect has a pixel test: blur against ffmpeg `gblur`; glitch and feedback deterministic for a given seed and frame index (identical output on two runs); masks against reference images.
- **Size:** L

<a id="c5"></a>
### C5 - Transitions between videos

- **Description:** transitions when changing video: dissolve, wipes (directions, soft edge), and transitions whose duration is expressed in beats and aligned to the shared BPM.
- **Motivation:** hard cuts are the only option today.
- **Dependencies:** C1, B2 (synchronised start of the transition), D3 for BPM-synced transitions.
- **Done when:** a dissolve between two test videos matches ffmpeg `xfade=fade` frame by frame within the C8 tolerance; a wipe matches `xfade=wipeleft`; with BPM 120 a 4-beat transition lasts exactly 2 s (frame count).
- **Size:** M

<a id="c6"></a>
### C6 - Animatable parameters, keyframes and presets

- **Description:** every effect parameter can be animated with keyframes (time on the shared clock, or beats) and easing curves; effect chains and parameter sets can be saved as named presets on the server and recalled.
- **Motivation:** shows need repeatable looks and automated changes.
- **Dependencies:** C1, B1.
- **Done when:** a parameter with keyframes 0 -> 1 over 2 s with `easeInOutCubic` has, at each sampled frame, the expected value within 1e-3; a saved preset reloaded after a server restart (G2) gives the same output pixels.
- **Size:** M

<a id="c7"></a>
### C7 - Multiple layers and blend modes

- **Description:** a client composes several layers (videos, images, solid colours), each with its own effect chain, opacity and blend mode (normal, add, multiply, screen, overlay, difference).
- **Motivation:** composition on the device instead of pre-rendered videos.
- **Dependencies:** C1, C3.
- **Done when:** for each blend mode, two test frames composed by the client match ffmpeg `blend` with the corresponding mode within the C8 tolerance; 3 layers at 1080p play in headless tests without errors.
- **Size:** M

<a id="c8"></a>
### C8 - Pixel reference tests against ffmpeg

- **Description:** test infrastructure that renders selected frames through the client pipeline (headless, software GL, canvas readback) and compares them to the same frames processed by ffmpeg (`lut3d`, `chromakey`, `xfade`, `blend`, `gblur`), with a documented metric and tolerance (e.g. max per-channel error, PSNR) and diff images saved on failure.
- **Motivation:** effects must be verifiably correct, independent of the machine's speed.
- **Dependencies:** A4, C1.
- **Done when:** **for LUT, chroma key and dissolve the output matches the ffmpeg reference within tolerance, checked automatically in CI** (pixel comparison, no fps measurement); a deliberately wrong shader makes the test fail with a diff image.
- **Size:** M

## Sprint D - Reactive effects and external control

<a id="d1"></a>
### D1 - Effect parameters driven by OSC

- **Description:** extend the OSC bridge with an address space for effects, e.g. `/fx/<target>/<effect>/<param> <value>`, plus layer and preset recall; high-rate parameter changes are coalesced (latest value wins) before being sent to clients.
- **Motivation:** Resolume/TouchDesigner should drive the effects, not only play/pause.
- **Dependencies:** C1, A3.
- **Done when:** an OSC message changes a parameter on the target clients within 50 ms on a local network (measured in the harness with timestamps); 1000 messages/s to one parameter don't increase Socket.IO traffic beyond the configured rate (e.g. 60/s per client).
- **Size:** M

<a id="d2"></a>
### D2 - MIDI control

- **Description:** MIDI input either in the admin browser (Web MIDI API) or on the server (a Node MIDI library), mapped to the same parameter commands as D1; MIDI learn.
- **Motivation:** physical controllers for live use.
- **Dependencies:** D4 (mapping), C1.
- **Done when:** in tests (virtual MIDI port or Web MIDI mock), a CC message moves the mapped parameter on the clients with the expected scaling; MIDI learn binds the last moved control.
- **Size:** M

<a id="d3"></a>
### D3 - Tap tempo and shared BPM

- **Description:** BPM set by tap tempo in the admin, by OSC or by MIDI clock; a shared beat phase on the server clock, distributed to every client, usable by effects and transitions.
- **Motivation:** beat-synchronised visuals across all screens.
- **Dependencies:** B1.
- **Done when:** after tapping 8 times at 120 BPM the BPM is 120 ± 0.5; every simulated client computes the same beat index for the same server time (difference 0 in the test); a beat-synced effect toggles on the same frame on all clients (±1 frame).
- **Size:** M

<a id="d4"></a>
### D4 - Configurable controller -> parameter mapping

- **Description:** an admin page to map OSC addresses and MIDI controls to effect parameters (target, range, curve, smoothing); mappings saved on the server.
- **Motivation:** avoid hardcoding mappings like the current Resolume trigger.
- **Dependencies:** D1, G2 (persistence).
- **Done when:** a mapping created in the admin is used immediately by the bridge, survives a server restart, and can be exported/imported as JSON; the existing `/composition/layers/1/clips/1/connect` trigger is expressed as a mapping.
- **Size:** M

## Sprint E - Video wall

<a id="e1"></a>
### E1 - One video split over a grid of screens

- **Description:** define a wall as a grid (rows x columns, or free rectangles); each client renders only its crop of the source video, scaled to its screen.
- **Motivation:** a video wall made of ordinary devices.
- **Dependencies:** C1, B2.
- **Done when:** with a 2x2 wall of 4 simulated clients, stitching the 4 captured frames reproduces the source frame (pixel comparison within tolerance) and all 4 show the same frame number.
- **Size:** M

<a id="e2"></a>
### E2 - Bezel compensation and per-screen calibration

- **Description:** bezel sizes per edge, and per-screen position, scale and rotation adjusted from the admin (with a test pattern), saved in the wall layout.
- **Motivation:** real screens have frames and are never perfectly aligned.
- **Dependencies:** E1, G2.
- **Done when:** with a known bezel of N px, the content hidden behind the bezel is skipped (a line crossing two screens stays straight in the stitched capture); calibration changes are applied live and persist after a restart.
- **Size:** M

<a id="e3"></a>
### E3 - Effects and transitions across screens

- **Description:** effects and transitions computed in wall coordinates, so a wipe or a glitch crosses screens coherently (shared seed, shared clock).
- **Motivation:** the wall should look like one display.
- **Dependencies:** E1, C4, C5, B3.
- **Done when:** a left-to-right wipe on a 1x4 wall reaches each screen boundary on the same frame on both sides (±1 frame); seeded glitch blocks continue across boundaries in the stitched capture.
- **Size:** L

## Sprint F - Show control

<a id="f1"></a>
### F1 - Timeline / cue list in the admin

- **Description:** cues with video, effects, transitions, targets and timing (manual GO, follow, or absolute time); edit, reorder, save, load; GO/back/stop controls; hotkeys.
- **Motivation:** run a show from a prepared list instead of clicking per screen.
- **Dependencies:** B2, C5, F2, G2.
- **Done when:** a 5-cue list with an auto-follow runs end to end on simulated clients, each cue starting at the scheduled time (±1 frame); the list survives a restart.
- **Size:** L

<a id="f2"></a>
### F2 - Client groups

- **Description:** named groups of clients (e.g. "stage left", "wall"), commands per group, group membership from the admin; separate desired and reported state per client ([CR-27](CODE_REVIEW.md)).
- **Motivation:** today the target is one client or all.
- **Dependencies:** A3.
- **Done when:** a command sent to a group reaches exactly its members (test with 6 clients in 2 groups); groups persist (G2); the admin shows desired vs reported state.
- **Size:** M

<a id="f3"></a>
### F3 - Preview of every screen in the admin

- **Description:** thumbnails of what each screen shows: rendered in the admin from the known state (same pipeline, low resolution) and/or low-rate snapshots sent by the clients.
- **Motivation:** see the whole show from the control position.
- **Dependencies:** C1, B4.
- **Done when:** the admin thumbnail of each simulated client matches the client's actual output (pixel comparison at thumbnail size within tolerance) and updates at least once per second.
- **Size:** M

<a id="f4"></a>
### F4 - Deterministic replay

- **Description:** the same cue list, from the same start, produces the same frames on every run: all randomness seeded, all timing on the shared clock, effect state derived from (cue, time).
- **Motivation:** rehearsals must match the show; enables regression tests of whole shows.
- **Dependencies:** F1, C6, B2.
- **Done when:** running the same cue list twice in the harness produces captures with identical frame numbers and pixel-identical output (within the GPU-independent tolerance) at the same sampled times.
- **Size:** M

## Sprint G - Robustness

<a id="g1"></a>
### G1 - A reconnecting client rejoins the current state

- **Status:** [CR-11](CODE_REVIEW.md#cr-11), [CR-12](CODE_REVIEW.md#cr-12), [CR-13](CODE_REVIEW.md#cr-13) and [CR-14](CODE_REVIEW.md#cr-14) are **done** (see the [remediation](CODE_REVIEW.md#remediation)): the socket is no longer recreated, the catalog status always arrives, `playing` is reported only when confirmed, and a screen that comes back resumes playing. [CR-10](CODE_REVIEW.md#cr-10) is **done** too, without waiting for A3 (see [robustness](CODE_REVIEW.md#robustness)): a per-screen secret and a takeover of dead sockets. Left: the playback position (needs B2) and the check in the harness (A4).
- **Description:** on reconnection a client gets back its identity and the current state: video, **playback position** (from the shared clock), play/pause, effects. Includes the fixes for [CR-10](CODE_REVIEW.md#cr-10) (id take-over, ownership token), [CR-11](CODE_REVIEW.md#cr-11) (socket recreated on id change), [CR-12](CODE_REVIEW.md#cr-12), [CR-13](CODE_REVIEW.md#cr-13) (status reported only when confirmed) and [CR-14](CODE_REVIEW.md#cr-14) (paused after reconnection).
- **Motivation:** Wi-Fi drops and page reloads are normal during a show.
- **Dependencies:** A3; B2 for the position.
- **Done when:** in the harness, a client whose network is cut for 10 s (and one that reloads the page) comes back with the same `clientId`, the same video, playing, at the expected position ±1 frame (with B), with no duplicate entry in the admin.
- **Size:** M

<a id="g2"></a>
### G2 - Server resumes after a restart

- **Description:** persist the server state (clients, desired state, groups, presets, cue lists, mappings) to disk (JSON with atomic writes, or SQLite), load it at startup.
- **Already there:** the screens (id, nickname, video, opacity, play/pause) are saved and restored: [CR-31](CODE_REVIEW.md#cr-31) is **done**, tests with a killed process included. The file has a `version` field for the additions below.
- **Left:** groups, presets, cue lists, mappings and effects, each to be saved when it exists.
- **Motivation:** a restart must not lose the setup of a show.
- **Dependencies:** none (more valuable after C6, D4, F1).
- **Done when:** after killing and restarting the server, reconnecting clients show the same video/opacity/effects as before, and the admin shows the same groups, presets and cue lists; a crash during a write never leaves an unreadable state file (test with a killed process).
- **Size:** M

<a id="g3"></a>
### G3 - Video preload and cache with the service worker

- **Description:** re-enable the service worker; pre-cache the videos assigned to the client (or all of them) with real progress reporting, range-request support for cached videos, cache invalidation when a file changes; the app works on a LAN without internet.
- **Motivation:** smoother starts and resilience to network glitches; the "Download" status should mean something ([CR-35](CODE_REVIEW.md)).
- **Dependencies:** none (A1 is done; the PWA plugin and the service worker have to be added here).
- **Done when:** in the harness, after pre-caching, a client plays every video with the network to the server blocked (except Socket.IO); download progress shown in the admin matches the bytes cached; replacing a video file invalidates its cached copy.
- **Size:** M

<a id="g4"></a>
### G4 - Healthcheck and structured logs

- **Status:** the bridge reconnecting forever with backoff and the container exiting when one of its processes dies are **done** (CR-32, see the [remediation](CODE_REVIEW.md#remediation)). Left: `/healthz`, Docker `HEALTHCHECK`, JSON logs.
- **Description:** `GET /healthz` (server up, videos folder readable, bridge connected, number of clients); Docker `HEALTHCHECK`; JSON logs (e.g. pino) with request/socket ids; bridge reconnects forever with backoff; the container exits if one of its processes dies ([CR-32](CODE_REVIEW.md)).
- **Motivation:** know quickly what's wrong on site; let Docker restart a broken container.
- **Dependencies:** none.
- **Done when:** `/healthz` returns 200 with the details and 503 when the videos folder is missing; `docker ps` shows the container healthy; killing the bridge process makes the container exit and restart; logs are valid JSON lines with level, time, scope.
- **Size:** S

## Extra

Ideas found during the code review, not in the original list.

<a id="x1"></a>
### X1 - Security on shared networks (extra)

- **Status:** the first part is **done** in the [security review](CODE_REVIEW.md#security-review): optional admin token (Socket.IO `auth` + REST header), admin room, OSC source IP allow-list, origin policy instead of CORS `*`, nickname length/uniqueness rules, bridge pinning the server certificate, tests for each rule (`npm test`).
  The per-screen secret required to reuse an id is **done** too, with [CR-10](CODE_REVIEW.md#cr-10): a socket that doesn't hold it can't take over the id (test).
- **Description (what is left):** an optional "screen join code" so that only invited devices can register and fetch videos (SEC-R1, SEC-R2); the certificate generated with the LAN addresses as subject alternative names and its fingerprint shown in the log/admin, to make a trusted install or a manual check practical (SEC-R3); authenticated OSC alternative for hostile networks, e.g. the VJ machine connecting over Socket.IO or a tunnel (SEC-R4); run the container as a non-root user (SEC-R6).
- **Motivation:** with the token the screens can no longer be driven by strangers, but on a shared network strangers can still pose as screens, fetch the videos and forge OSC source addresses.
- **Dependencies:** none.
- **Done when:** with a join code set, registration and `/videos` are refused without it (test); the container runs as `node`.
- **Size:** M

<a id="x2"></a>
### X2 - Dependency hygiene (extra)

- **Status:** mostly done. The Docker image is on `node:24-alpine` since the [remediation](CODE_REVIEW.md#remediation); with [Vite](CODE_REVIEW.md#vite) the unused packages are gone, the frontend packages are `devDependencies` (so they are not in the runtime image) and `npm audit` reports 0 findings. Left: measure the image, workspaces (if still wanted), Renovate/Dependabot.
- **Description:** npm workspaces (server, client, admin, protocol) with separate dependencies; remove unused packages (`qrcode-terminal` unless X4, `web-vitals`, `@testing-library/*`, unused `workbox-*`); runtime patch updates from `npm audit fix`; Docker base image on Node 22 LTS; Renovate/Dependabot.
- **Motivation:** the runtime image ships the whole CRA toolchain; 4 critical advisories ([CR-26](CODE_REVIEW.md), [CR-34](CODE_REVIEW.md)).
- **Dependencies:** A1.
- **Done when:** the runtime image contains no frontend build tools and is at least 50% smaller; `npm audit --omit=dev` reports no high/critical finding; Docker uses a supported Node LTS.
- **Size:** S

<a id="x3"></a>
### X3 - Traffic and performance (extra)

- **Status:** the admin room (security review), the throttled opacity slider and the removal of the extra `/api/clients` fetch ([remediation](CODE_REVIEW.md#remediation)) are **done**. So is the limit on how often the list is sent, never to the screens ([optimization review](CODE_REVIEW.md#optimization)), which makes diff updates unnecessary. Left: the cached video list, only worth it for a videos folder on a slow or network disk.
- **Description:** admins in their own room (screens stop receiving `clientListUpdate`); diff updates instead of the full list; throttled opacity slider; cached video list refreshed with `fs.watch`; drop the extra `/api/clients` fetch after each command.
- **Motivation:** [CR-29](CODE_REVIEW.md), [CR-30](CODE_REVIEW.md); matters with dozens of screens on Wi-Fi.
- **Dependencies:** A3.
- **Done when:** dragging the opacity slider for 5 s with 20 simulated clients generates at most 30 commands/s; screens receive no `clientListUpdate`; the videos folder is read at most once per change (counted in a test).
- **Size:** S

<a id="x4"></a>
### X4 - QR code onboarding (extra)

- **Description:** print a QR code of the client URL in the terminal at startup (the `qrcode-terminal` dev dependency is already there) and show it in the admin; optional link with a pre-filled nickname (`/client?name=Schermo%203`).
- **Motivation:** setting up 20 phones by typing an IP is slow and error-prone.
- **Dependencies:** none.
- **Done when:** the server log shows a scannable QR for each LAN URL; the admin shows the same QR; opening a link with `?name=` skips the nickname form.
- **Size:** S

<a id="x5"></a>
### X5 - Identify screen (extra)

- **Description:** an "Identify" button in the admin that makes the chosen screen show its nickname in large text (or flash) for a few seconds.
- **Motivation:** find which physical device is which during setup.
- **Dependencies:** none.
- **Done when:** clicking Identify on one client shows the overlay only on that client for 5 s (verified in the harness), then playback continues unchanged.
- **Size:** S

<a id="x6"></a>
### X6 - Video management from the admin (extra)

- **Description:** upload and delete videos from the admin; thumbnails and metadata (duration, resolution, codec, fps) with ffprobe; warning for formats phones can't play; optional transcode to H.264.
- **Motivation:** no file-system access needed on site; avoid unplayable `.mov` files.
- **Dependencies:** X1 (upload must be protected).
- **Done when:** a file uploaded from the admin appears in every client's list without restart; the admin shows duration/resolution/codec; uploading a ProRes `.mov` shows a compatibility warning; path traversal in uploaded names is rejected (test).
- **Size:** M

<a id="x7"></a>
### X7 - Wake lock and device health (extra)

- **Description:** use the Screen Wake Lock API to keep screens on; report battery level, charging state, visibility and network type to the admin.
- **Motivation:** screens that go to sleep or run out of battery are a common show failure.
- **Dependencies:** none (telemetry channel from B4 if available).
- **Done when:** the client holds a wake lock while playing (verified via the API in the harness) and re-acquires it after visibility changes; the admin shows battery and wake-lock state per screen.
- **Size:** S

<a id="x8"></a>
### X8 - Audio on selected screens (extra)

- **Description:** play audio on designated screens only (e.g. the one connected to the PA), with volume and mute commands; all others stay muted.
- **Motivation:** today every video is muted.
- **Dependencies:** B2 (audio must follow the shared clock), G1.
- **Done when:** a screen marked as audio output plays sound after one user gesture; volume commands change its level; the other screens stay muted (verified in the harness via the media element state).
- **Size:** S
