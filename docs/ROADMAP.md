# Roadmap

> Like the [backlog](BACKLOG.md), this is a **possible** path for the evolution of the project, not a commitment. Sprints have no dates; their order follows the dependencies between items.

Cross-cutting rule for every sprint: tests run **offline, headless and without a GPU** (Playwright + ffmpeg-generated videos); effects are verified on pixels, never on frame rate.

```mermaid
flowchart LR
    A["A - Foundations"] --> B["B - Sync"]
    A --> G["G - Robustness"]
    B --> C["C - Effects (WebGL)"]
    C --> D["D - Reactive control"]
    B --> E["E - Video wall"]
    C --> E
    C --> F["F - Show control"]
    D --> F
    G -.->|G1 and G2 can start right after A| B
```

## Sprint A - Foundations

**Goal:** a modern, typed, tested codebase, so the following sprints can be built and verified safely.

| Item | Size |
|------|------|
| [A1](BACKLOG.md#a1) Migrate client and admin from CRA to Vite | M |
| [A2](BACKLOG.md#a2) TypeScript on server and frontends | L |
| [A3](BACKLOG.md#a3) Shared, typed and validated protocol package (zod) | M |
| [A4](BACKLOG.md#a4) Test harness: Playwright clients, ffmpeg test videos | L |
| [A5](BACKLOG.md#a5) CI: lint, typecheck, test, build | S |
| Recommended extras: [X2](BACKLOG.md#x2) dependency hygiene, [X3](BACKLOG.md#x3) traffic | S + S |

**Final demo:** `npm run dev` with hot reload on both apps; a PR on GitHub runs lint, typecheck, tests and build; `npm test` generates the test videos, starts the server, opens 4 headless clients and shows them all playing the video chosen from the admin, with the frame counter read from each one.

## Sprint B - Sync between clients

**Goal:** all screens show the same frame at the same time.

| Item | Size |
|------|------|
| [B1](BACKLOG.md#b1) Shared clock (NTP-like over Socket.IO) | M |
| [B2](BACKLOG.md#b2) "Play at T" command | M |
| [B3](BACKLOG.md#b3) Drift correction with playbackRate, seek over a threshold | M |
| [B4](BACKLOG.md#b4) Drift measurement (requestVideoFrameCallback) and telemetry to the admin | M |
| [B5](BACKLOG.md#b5) Sync acceptance test | S |

**Done when:** 8 simulated clients stay within **±1 frame for 30 minutes**, verified by reading the frame counter in the test videos.

**Final demo:** 4 phones and a laptop side by side playing the frame-counter video, all showing the same number; the admin shows drift, offset and RTT per screen; a phone that reloads joins at the right position within a second.

## Sprint C - Video effects pipeline (WebGL)

**Goal:** effects, transitions and layers rendered on every screen, verifiably correct.

| Item | Size |
|------|------|
| [C1](BACKLOG.md#c1) WebGL rendering with a composable effect chain | L |
| [C2](BACKLOG.md#c2) 3D LUTs (.cube) and colour grading | M |
| [C3](BACKLOG.md#c3) Chroma key | S |
| [C4](BACKLOG.md#c4) Blur, glitch, feedback, masks | L |
| [C5](BACKLOG.md#c5) Transitions: dissolve, wipe, BPM-synced | M |
| [C6](BACKLOG.md#c6) Keyframes with easing, presets | M |
| [C7](BACKLOG.md#c7) Multiple layers and blend modes | M |
| [C8](BACKLOG.md#c8) Pixel reference tests against ffmpeg | M |

**Done when:** for LUT, chroma key and dissolve the output matches ffmpeg's `lut3d`, `chromakey` and `xfade` within tolerance, with automatic pixel comparison in the tests.

**Final demo:** from the admin, load a LUT on all screens, key a green-screen clip over a background layer, then dissolve to the next video on every screen at the same moment; the CI report shows the pixel diffs against ffmpeg.

## Sprint D - Reactive effects and external control

**Goal:** effects driven live by OSC, MIDI and tempo.

| Item | Size |
|------|------|
| [D1](BACKLOG.md#d1) Effect parameters from OSC (bridge extension) | M |
| [D2](BACKLOG.md#d2) MIDI (Web MIDI or server side) | M |
| [D3](BACKLOG.md#d3) Tap tempo and shared BPM | M |
| [D4](BACKLOG.md#d4) Configurable controller -> parameter mapping in the admin | M |

**Final demo:** a MIDI controller knob moves the blur on all screens, TouchDesigner drives the LUT intensity over OSC, and a glitch hits every screen on the beat after tapping the tempo in the admin.

## Sprint E - Video wall

**Goal:** many screens act as one display.

| Item | Size |
|------|------|
| [E1](BACKLOG.md#e1) One video split over a grid | M |
| [E2](BACKLOG.md#e2) Bezel compensation, per-screen calibration | M |
| [E3](BACKLOG.md#e3) Effects and transitions across screens | L |

**Final demo:** four tablets in a 2x2 grid show one video as a single image, with straight lines across the bezels after calibration from the admin, and a wipe that travels across all four.

## Sprint F - Show control

**Goal:** prepare a show as a list of cues and run it reliably.

| Item | Size |
|------|------|
| [F1](BACKLOG.md#f1) Timeline / cue list in the admin | L |
| [F2](BACKLOG.md#f2) Client groups and per-group commands | M |
| [F3](BACKLOG.md#f3) Preview of every screen in the admin | M |
| [F4](BACKLOG.md#f4) Deterministic replay | M |

**Final demo:** a 10-cue show with two screen groups runs from the admin with GO, with live thumbnails of every screen; running it twice in the test harness produces identical captures.

## Sprint G - Robustness

**Goal:** the system survives the real world: drops, reloads, restarts, no internet.

| Item | Size |
|------|------|
| [G1](BACKLOG.md#g1) A reconnecting client rejoins the current state | M |
| [G2](BACKLOG.md#g2) Server resumes after a restart with persisted state | M |
| [G3](BACKLOG.md#g3) Video preload and cache via service worker, offline LAN | M |
| [G4](BACKLOG.md#g4) Healthcheck and structured logs | S |
| Recommended extras: [X1](BACKLOG.md#x1) security, [X7](BACKLOG.md#x7) wake lock | M + S |

**Final demo:** during playback, unplug the Wi-Fi router for 10 seconds and restart the server: every screen comes back by itself on the right video and position, with no internet connection, and the healthcheck turns green again.

## Notes on the order

- The order A -> G follows the list of ideas. **G1 and G2 don't depend on B-F**: since they fix P1 issues found in the [code review](CODE_REVIEW.md) (reconnection race, state lost on restart; screens coming back paused were fixed in the [remediation](CODE_REVIEW.md#remediation)), they can be pulled forward right after Sprint A, and extended later (playback position needs B, effects need C).
- The **extra** items ([X1](BACKLOG.md#x1)-[X8](BACKLOG.md#x8)) are not assigned to a sprint, except where recommended above; X4 (QR code) and X5 (identify screen) are small and useful from the first show.
