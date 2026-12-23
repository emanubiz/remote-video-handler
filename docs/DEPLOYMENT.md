# Deployment

Two ways to run it for real: **Node directly** on a laptop/mini-PC, or **Docker**. In both cases server and OSC bridge run on the same machine, and every screen connects to it over the local network.

## Node directly

```bash
npm ci
npm start            # builds the frontends, then server + bridge
```

Or, after a build, `npm run server` and `npm run start:bridge` in two terminals (easier to read the logs). Configuration: [CONFIGURATION.md](CONFIGURATION.md).

## Docker

The [`Dockerfile`](../Dockerfile) is a multi-stage build:

1. build stage: installs all dependencies from `package-lock.json` (`npm ci`) and builds the two React apps with Vite;
2. runtime image (`node:24-alpine`, like the build stage): runtime dependencies only (no React, no Vite), server code, the two builds; runs [`start.sh`](../start.sh), which starts the server and the bridge and supervises them.

Videos, certificates and `.env` are **not** copied into the image (see [`.dockerignore`](../.dockerignore)): mount them.

```bash
docker build -t remote-video-handler .

docker run -d --name rvh --restart unless-stopped \
  -p 3000:3000 -p 9000:9000/udp \
  -v "$(pwd)/videos:/usr/src/app/server/static/videos" \
  -v "$(pwd)/cert:/usr/src/app/cert" \
  -v "$(pwd)/data:/usr/src/app/data" \
  -e LOG_LEVEL=info \
  remote-video-handler

docker logs -f rvh
```

| Mount / port | Why |
|--------------|-----|
| `-p 3000:3000` | Web apps, REST, Socket.IO (TCP) |
| `-p 9000:9000/udp` | OSC (note `/udp`) |
| `.../server/static/videos` | Your videos. Without it the list is empty. |
| `.../cert` | Keeps the certificate between restarts, so devices don't have to accept a new one every time |
| `.../data` | Keeps the screen assignments (`state.json`) when the container is **recreated**; a plain restart keeps them anyway. Mount the folder, not the single file: the file is replaced at every save. |

Notes:

- Inside Docker the server can't see the host's LAN address, so the "rete locale" URL in the log shows the container IP: use the host's IP. You can set `-e PUBLIC_HOST=192.168.1.50` to print the right one.
- `.env` is not copied into the image (it is in `.dockerignore`): pass the configuration with `-e` or `--env-file .env` (for example `-e ADMIN_TOKEN=...`, read by both the server and the bridge).
- With Docker Desktop (Windows/macOS) and with some port-publishing setups the server sees **one source address for every device**. The per-IP limits then apply to everybody together: set `-e MAX_CONNECTIONS_PER_IP=0` (or a number above your screens), see [CONFIGURATION.md](CONFIGURATION.md#security). On Linux with the default bridge network the real addresses are normally preserved.
- **Supervision:** if the server or the bridge exits, `start.sh` stops the other one and the container exits with a non-zero code (`[start.sh] One process exited unexpectedly` in `docker logs`, after the lines of the process that died). With a restart policy (`--restart unless-stopped` above) Docker then starts both again; without one the container stays stopped. `docker stop` ends both processes cleanly in about a second.
- On Windows, `start.sh` must have LF line endings; `.gitattributes` takes care of it for fresh clones.

## HTTPS and certificates

The server only speaks HTTPS: browsers need a secure origin for service workers and are stricter about fullscreen and autoplay on plain HTTP.

**Default: self-signed.** On first start a certificate for `localhost` is generated in `cert/` (valid 365 days). It works, but every device shows a warning that must be accepted once per certificate (see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#certificate-warning-on-phones-and-tablets)). Delete `cert/` to regenerate it, for example when it expires; devices then have to accept it again.

**Recommended for shows: a locally trusted certificate**, so no device shows warnings:

1. Install [mkcert](https://github.com/FiloSottile/mkcert) on the server machine and run `mkcert -install`.
2. Create a certificate for every name/IP the screens will use:
   ```bash
   mkcert -key-file cert/server.key -cert-file cert/server.crt localhost 127.0.0.1 192.168.1.50 show-server.local
   ```
3. Install the mkcert root CA (`mkcert -CAROOT` shows where it is) on each device: on iOS install the profile and enable it in *Settings > General > About > Certificate Trust Settings*; on Android install it as a CA certificate (Chrome on recent Android versions may ignore user CAs: test first).
4. Restart the server. To keep the files elsewhere, use `TLS_KEY_PATH` / `TLS_CERT_PATH`.

Never commit keys or certificates: `cert/`, `*.key`, `*.pem`, `*.crt` are git-ignored and docker-ignored.

## Running a show on a local network

### Network

- Use a **dedicated router or access point** with no internet requirement. Everything (apps, videos) is served by the server; no external resources are loaded.
- Give the server a **fixed IP** (DHCP reservation) so the URL on the screens never changes.
- Prefer **wired Ethernet** for the server, and 5 GHz Wi-Fi for the screens. Turn off **client/AP isolation** on the access point, otherwise screens can't reach the server.
- Open the firewall on the server for **TCP 3000** (and **UDP 9000** if OSC comes from another machine). On Windows, allow Node.js on *private* networks.
- Rough bandwidth: every screen streams its video from the server. A 10 Mbit/s video on 20 screens is about 200 Mbit/s at each start/loop (the browser cache helps after the first play).

### On a shared network

When the network is not yours alone (venue Wi-Fi, guests on the same access point), every other device can reach the server. Before the show:

1. **Set `ADMIN_TOKEN`** (see [CONFIGURATION.md](CONFIGURATION.md#security)) for the server and the bridge. `/admin` then asks for the token once per browser ("Esci" forgets it); screens are not affected.
2. **Restrict OSC.** If Resolume/TouchDesigner run on the server machine set `OSC_LISTEN_HOST=127.0.0.1`; otherwise set `OSC_ALLOWED_SOURCES=<ip of the VJ machine>` and, if you can, close UDP 9000 in the firewall to everyone else. OSC is not covered by the token.
3. **Use a certificate the devices trust** (mkcert, [below](#https-and-certificates)) if you can. With the self-signed one, every device is trained to click through a warning, and nobody can tell the real server from someone impersonating it on the same Wi-Fi. At least accept the warning on each device **before** the venue fills up, and treat a warning that reappears during the show (without a server restart) as a red flag.
4. Type the admin token only on `https://<server-ip>:3000/admin` reached directly, never on a page you were sent to.
5. Keep the videos non-confidential: `/videos/*` and `/api/videos` are readable by anyone on the network, by design.

What remains possible for someone on the same network even with all of the above: registering fake screens (they appear in the admin, up to `MAX_CLIENTS`; one could take the nickname of a screen that is offline at that moment, so prefer targeting by id over OSC), opening many connections, and downloading the videos. A dedicated network is still the best protection.

### Before the show

1. Copy the videos to the server (`server/static/videos` or your `VIDEOS_DIR`), H.264 MP4 recommended.
2. Start the server and note the LAN URL printed in the log.
3. On each screen: open `https://<server-ip>:3000/client`, accept the certificate, type a nickname that identifies the position ("Palco SX", "Schermo 3"). Tap once to go fullscreen.
4. Disable sleep / auto-lock and battery saver on phones and tablets (they pause videos and drop the connection).
5. Open `https://<server-ip>:3000/admin`: the top of the page should say *Server connesso*, and every screen you are using should have a row that says *In pausa* or *In play*. Screens used in the past stay in the list as *Disconnesso*, and in the total of *Schermi collegati: 3 su 4*: check the names, not only the count.
6. If using OSC: point Resolume/TouchDesigner to `<server-ip>:9000` and test with `/command/getTargets` (watch the bridge log).
7. Do a full run: change video on all screens, play/pause, opacity.

### During the show

- Screens that reload or reconnect get their video, opacity and play/pause state back by themselves. A reloaded page restarts the file from the beginning, one that stayed open goes on from where it is (there is no position sync yet). They retry the connection for as long as it takes, so a screen left on "Disconnesso" needs no action once the network is back.
- The dashboard shows *Server connesso / Server disconnesso* at the top; while disconnected its commands are disabled instead of silently doing nothing, and the rows, dimmed, show the last known state.
- A screen shows its name and state over the video for 5 seconds when the page opens, then only after a tap (or a mouse movement) or if the video does not work. A lost connection is **not** shown over a video, where the audience would see it: look at the dashboard.
- For a screen marked *Disconnesso* only *Carica e avvia* works: the server keeps the video, and the screen plays it when it comes back. Play, pause and opacity are **not** kept, so they are disabled; the row says how the screen will resume (*Al ritorno: in play* / *in pausa*).
- *Non funziona* means that the screen could not load the video or that the browser refused to play it; the message is next to it. See [TROUBLESHOOTING.md](TROUBLESHOOTING.md).
- OSC cues sent while the bridge is disconnected from the server are **dropped**, not replayed later: check the bridge log if a cue had no effect.
- Keep the admin open in one tab only: several admins work, but each one sends its own commands.
- Watch the server log for `WARN` lines (rejected commands, unknown videos or targets, refused origins, wrong admin tokens, dropped events).
- Avoid restarting the server during playback: the assignments are saved (`data/state.json`) and the screens come back on their own with the same video, opacity and play/pause state, but a video that runs out of buffer while the server is down fails and restarts from the beginning, so the screens may no longer be aligned. After a crash or a power cut the changes of the last half second or so may be missing.
- To start a new show from scratch, stop the server and delete `data/state.json`: the screens start again from the first video, paused.

### Known limits

Screens are not time-synchronised: they start within a network round-trip of each other and may drift during long videos. See [ARCHITECTURE.md](ARCHITECTURE.md#current-limits).
