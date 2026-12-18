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

1. installs all dependencies from `package-lock.json` (`npm ci`);
2. builds `client-webapp` and copies it to `server/static/client-webapp`;
3. builds `admin-frontend` and copies it to `server/static/admin-frontend`;
4. runtime image (`node:18-alpine`): production dependencies, server code, the two builds; runs [`start.sh`](../start.sh), which starts the server and the bridge.

Videos, certificates and `.env` are **not** copied into the image (see [`.dockerignore`](../.dockerignore)): mount them.

```bash
docker build -t remote-video-handler .

docker run -d --name rvh --restart unless-stopped \
  -p 3000:3000 -p 9000:9000/udp \
  -v "$(pwd)/videos:/usr/src/app/server/static/videos" \
  -v "$(pwd)/cert:/usr/src/app/cert" \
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

Notes:

- Inside Docker the server can't see the host's LAN address, so the "rete locale" URL in the log shows the container IP: use the host's IP. You can set `-e PUBLIC_HOST=192.168.1.50` to print the right one.
- The image uses Node 18, so `.env` files are not loaded automatically: use `-e` or `--env-file .env`.
- If one of the two processes dies the container keeps running with the other one (known limit, [backlog](BACKLOG.md)). Check `docker logs`.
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

### Before the show

1. Copy the videos to the server (`server/static/videos` or your `VIDEOS_DIR`), H.264 MP4 recommended.
2. Start the server and note the LAN URL printed in the log.
3. On each screen: open `https://<server-ip>:3000/client`, accept the certificate, type a nickname that identifies the position ("Palco SX", "Schermo 3"). Tap once to go fullscreen.
4. Disable sleep / auto-lock and battery saver on phones and tablets (they pause videos and drop the connection).
5. Open `https://<server-ip>:3000/admin`: every screen should appear as **Connesso** with download **COMPLETE**.
6. If using OSC: point Resolume/TouchDesigner to `<server-ip>:9000` and test with `/command/getTargets` (watch the bridge log).
7. Do a full run: change video on all screens, play/pause, opacity.

### During the show

- Screens that reload or reconnect get their video and opacity back, but may come back **paused** even if they were playing ([CR-14](CODE_REVIEW.md#cr-14)): send *Play* again for that screen.
- Keep the admin open in one tab only: several admins work, but each one sends its own commands.
- Watch the server log for `WARN` lines (rejected commands, unknown videos or targets).
- Do **not** restart the server unless necessary: the screen assignments are in memory and would be lost (screens reconnect on their own, starting from the first video).

### Known limits

Screens are not time-synchronised: they start within a network round-trip of each other and may drift during long videos. See [ARCHITECTURE.md](ARCHITECTURE.md#current-limits).
