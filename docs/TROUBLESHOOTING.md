# Troubleshooting

Start the server with `LOG_LEVEL=debug` to see every connection, sync request and ignored message.

- [Certificate warning on phones and tablets](#certificate-warning-on-phones-and-tablets)
- [Autoplay blocked / video doesn't start](#autoplay-blocked--video-doesnt-start)
- [Screens don't register or don't appear in the admin](#screens-dont-register-or-dont-appear-in-the-admin)
- [OSC commands don't arrive](#osc-commands-dont-arrive)
- [Other problems](#other-problems)

## Certificate warning on phones and tablets

**Symptom:** "Your connection is not private" / "This connection is not private", or a blank page.

The server uses a self-signed certificate, so every browser warns once.

| Browser | How to accept |
|---------|---------------|
| Chrome / Edge (desktop, Android) | *Advanced* -> *Proceed to <ip> (unsafe)*. If there is no link, type `thisisunsafe` on the warning page (Chrome only). |
| Safari (iOS, macOS) | *Show Details* -> *visit this website* -> *Visit Website*, confirm. |
| Firefox | *Advanced* -> *Accept the Risk and Continue*. |

Then:

- Accept it on the **exact address** the screens use (`https://192.168.1.50:3000`): accepting `localhost` doesn't cover the IP.
- The page loads but stays on "Connessione..." / "Errore di connessione": the page was accepted, but the WebSocket can be blocked on some browsers until the certificate is accepted for the same origin. Reload the page after accepting.
- The warning comes back after a restart: the certificate was regenerated. Keep `cert/` (in Docker mount it as a volume).
- To avoid warnings entirely, use a locally trusted certificate (mkcert): see [DEPLOYMENT.md](DEPLOYMENT.md#https-and-certificates).
- The certificate expires after 365 days: delete `cert/` and restart to get a new one.

## Autoplay blocked / video doesn't start

**Symptom:** the admin says *playing* but the screen shows a still frame or a black screen; the browser console shows `NotAllowedError` or `Errore play`.

- Videos are **muted** on purpose (browsers allow muted autoplay). Don't remove `muted` from the `<video>`.
- **Tap the screen once** after opening the page: it counts as a user gesture (and enters fullscreen); some browsers then allow playback.
- **Low Power Mode (iOS) / battery saver (Android)** block autoplay: disable them on show devices.
- A **background tab** or a locked screen pauses the video: keep the page in front and disable auto-lock.
- The admin may show *playing* even if playback was refused, because the client reports `playing` before the browser confirms it ([CR-13](CODE_REVIEW.md#cr-13)). Check the screen itself.
- After a **reconnection** a screen can stay paused although the server state says playing ([CR-14](CODE_REVIEW.md#cr-14)): send *Play* again.
- **Format:** `.mov` (ProRes/HEVC) often doesn't play in Chrome/Android. Re-encode to H.264 MP4:
  ```bash
  ffmpeg -i input.mov -c:v libx264 -pix_fmt yuv420p -profile:v high -crf 20 -movflags +faststart -an output.mp4
  ```
- **File names** with special characters work, but keep them simple anyway (they are also the ids used by OSC).

## Screens don't register or don't appear in the admin

Check in this order:

1. **Can the device reach the server?** Open `https://<server-ip>:3000/api/videos` on the device. If it doesn't load: wrong IP, different network, firewall (TCP 3000), or AP/client isolation on the Wi-Fi.
2. **Certificate accepted** on that address? See [above](#certificate-warning-on-phones-and-tablets).
3. **Overlay on the screen:** "Stato: Connesso" means the socket is up. "Errore di connessione" after 5 attempts: reload the page.
4. **Server log:** each registration logs `Client registrato` or `Client riconnesso`. `registerClient ignorato ... nickname must be a non-empty string` means the stored nickname is broken: clear the site data on the device and type it again.
5. **Admin out of date:** switch tab and back (the admin asks for a sync), or reload it.
6. **Duplicate / changing ids:** a device that reconnects before the server noticed its old connection dropped gets a new id, and the old one stays *Connesso* for a while ([CR-10](CODE_REVIEW.md#cr-10)). It cleans up by itself after about 45 seconds.
7. **Nickname with a number added** (`Schermo 1-482`): another connected screen already uses that nickname. Rename one of them by clearing its site data.
8. **Buttons disabled in the admin** for a screen: they are enabled only when the screen reports download *COMPLETE*. Reload the screen; if it persists see [CR-12](CODE_REVIEW.md#cr-12).

To reset a screen's identity: clear the site data for the server's address in the browser (removes `clientId` and `nickname` from localStorage).

## OSC commands don't arrive

1. **Is the bridge running?** `npm start` starts it; with `npm run server` you must also run `npm run start:bridge`. Its log should show `Server OSC in ascolto su 0.0.0.0:9000` and `Connesso al server Socket.IO`.
2. **Bridge connected to the server?** At startup the bridge may log one `Errore di connessione ... xhr poll error` (it starts before the server); it retries every 3 s. After 5 failures it stops (`Riconnessione al server fallita`): restart it. If the server isn't on `https://localhost:3000`, set `BRIDGE_SERVER_URL`.
3. **Test locally:** `npm run osc:test`. If the bridge logs `Invio adminCommand` the bridge works and the problem is on the sender side.
4. **From another machine:** send to the server's **IP**, port **9000**, **UDP**. Open UDP 9000 in the firewall. With Docker, publish it as `-p 9000:9000/udp`.
5. **Address:** must match exactly (case-sensitive, e.g. `/command/changeVideoAndPlay`). Unknown addresses are logged as `Indirizzo OSC non riconosciuto`. With `LOG_LEVEL=debug` the bridge logs every OSC message received.
6. **Arguments:** `changeVideo*` needs the **file name** as a string (`intro.mp4`, as in `/api/videos`); `setOpacity` needs a number between 0 and 1. Invalid values are rejected by the server: look for `adminCommand ignorato` or `Video "..." non trovato` in the **server** log.
7. **Target:** commands go to the target set with `/command/setTarget` (default `all`). A wrong target logs `Target "..." non trovato` in the server log. Use `/command/getTargets` to list the ids.
8. **Resolume:** enable OSC output in *Preferences > OSC*, pointing to the server IP and port 9000. The built-in trigger `/composition/layers/1/clips/1/connect` loads `video2.mp4`: that file must exist.

## Other problems

| Symptom | Cause / fix |
|---------|-------------|
| `GET /api/videos` returns 500 | The videos folder doesn't exist or isn't readable: create `server/static/videos` (or fix `VIDEOS_DIR`). |
| Admin shows no videos | The folder is empty or files have an unsupported extension. |
| `/admin` or `/client` shows an `ENOENT ... index.html` error or a blank page | Frontends not built: run `npm run build:all` (or `npm start`). |
| Server exits with `EADDRINUSE` | Port 3000 (or `PORT`) is in use: stop the other process or change `PORT`. |
| `npm run dev` stops with "Something is already running on port 3000" | Known: see [DEVELOPMENT.md](DEVELOPMENT.md#frontend-development). |
| Docker: `start.sh: not found` or `/bin/sh^M` | `start.sh` has CRLF line endings: re-checkout with the `.gitattributes` in place, or convert it to LF. |
| Docker: empty video list | Mount the videos volume on `/usr/src/app/server/static/videos`. |
