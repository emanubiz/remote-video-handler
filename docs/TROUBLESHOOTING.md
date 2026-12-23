# Troubleshooting

Start the server with `LOG_LEVEL=debug` to see every connection, sync request and ignored message.

- [Certificate warning on phones and tablets](#certificate-warning-on-phones-and-tablets)
- [Autoplay blocked / video doesn't start](#autoplay-blocked--video-doesnt-start)
- [Screens don't register or don't appear in the admin](#screens-dont-register-or-dont-appear-in-the-admin)
- [OSC commands don't arrive](#osc-commands-dont-arrive)
- [Admin token and security limits](#admin-token-and-security-limits)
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

**Symptom:** after *Play* the screen shows a still frame or a black screen; the admin shows it as *Non funziona*, with the message, instead of *In play*, the overlay on the screen shows an error line, and the browser console shows `NotAllowedError` or `Errore play`.

- Videos are **muted** on purpose (browsers allow muted autoplay). Don't remove `muted` from the `<video>`.
- **Tap the screen once** after opening the page: it counts as a user gesture (and enters fullscreen); some browsers then allow playback.
- **Low Power Mode (iOS) / battery saver (Android)** block autoplay: disable them on show devices.
- A **background tab** or a locked screen pauses the video: keep the page in front and disable auto-lock.
- The admin shows *In play* only when the browser really started playback (the screen reports it from the `<video>` `playing` event). If `play()` is refused, the screen reports `paused` and the browser's message, shown in its overlay and in the admin.
- `Errore caricamento video (codice N)` in the overlay and in the admin: the file could not be loaded or decoded. Check that it still exists on the server, and its format (below).
- A screen in a **hidden tab** does not report playback changes: what the admin shows for it may be out of date until the page is visible again.
- A screen that **reloads or reconnects** gets its video back and resumes playing by itself if it was playing: from the beginning of the file after a reload or if the video had failed, otherwise it goes on from where it is.
- **Format:** `.mov` (ProRes/HEVC) often doesn't play in Chrome/Android. Re-encode to H.264 MP4:
  ```bash
  ffmpeg -i input.mov -c:v libx264 -pix_fmt yuv420p -profile:v high -crf 20 -movflags +faststart -an output.mp4
  ```
- **File names** with special characters work, but keep them simple anyway (they are also the ids used by OSC).

## Screens don't register or don't appear in the admin

Check in this order:

1. **Can the device reach the server?** Open `https://<server-ip>:3000/api/videos` on the device. If it doesn't load: wrong IP, different network, firewall (TCP 3000), or AP/client isolation on the Wi-Fi.
2. **Certificate accepted** on that address? See [above](#certificate-warning-on-phones-and-tablets).
3. **Overlay on the screen** (tap the screen to see it over a video): "Connesso" means the socket is up. With "Errore di connessione" or "Disconnesso" the screen keeps retrying by itself (1 to 10 seconds apart, forever): no reload is needed once the server is reachable again.
4. **Server log:** each registration logs `Client registrato` or `Client riconnesso`. `registerClient ignorato ... nickname must be a non-empty string` means the stored nickname is broken: clear the site data on the device and type it again.
5. **Admin out of date:** switch tab and back (the admin asks for a sync), or reload it.
6. **Duplicate / changing ids:** a device that reconnects takes its id back, after a wait of up to 2 seconds if the server had not noticed the drop yet (log: `... non risponde, sostituito da ...`). A new id is normal for a second window of the same browser, and after clearing the site data. The log line `ID suggerito ... non disponibile` means that the id is in use by a live window, or that the secret presented is not the one stored for that id. A custom screen that sends no `clientSecret` still gets a new id if it reconnects too early; the old record goes to *Disconnesso* after about 45 seconds.
7. **Nickname with a number added** (`Schermo 1-482`): another connected screen already uses that nickname. Rename one of them by clearing its site data.
8. **Buttons disabled in the admin** for a screen: they are enabled only while the dashboard itself is connected (*Server connesso* at the top) and the screen has read the video list. *Catalogo video non letto* means the screen could not read `/api/videos` ([below](#other-problems)): fix the cause and reload the screen. For a *Disconnesso* screen only *Carica e avvia* is enabled ([why](DEPLOYMENT.md#during-the-show)).

To reset a screen's identity: clear the site data for the server's address in the browser (removes `clientId`, `nickname` and `clientSecret` from localStorage).

## OSC commands don't arrive

1. **Is the bridge running?** `npm start` starts it; with `npm run server` you must also run `npm run start:bridge`. Its log should show `Server OSC in ascolto su 0.0.0.0:9000` and `Connesso al server Socket.IO`.
2. **Bridge connected to the server?** At startup the bridge may log one `Errore di connessione ... xhr poll error` (it starts before the server); it keeps retrying by itself, 3 s apart at first and up to 15 s, forever. If the server isn't on `https://localhost:3000`, set `BRIDGE_SERVER_URL`.
3. **Test locally:** `npm run osc:test`. If the bridge logs `Invio adminCommand` the bridge works and the problem is on the sender side.
4. **From another machine:** send to the server's **IP**, port **9000**, **UDP**. Open UDP 9000 in the firewall. With Docker, publish it as `-p 9000:9000/udp`.
5. **Address:** must match exactly (case-sensitive, e.g. `/command/changeVideoAndPlay`). Unknown addresses are logged as `Indirizzo OSC non riconosciuto`. With `LOG_LEVEL=debug` the bridge logs every OSC message received.
6. **Arguments:** `changeVideo*` needs the **file name** as a string (`intro.mp4`, as in `/api/videos`); `setOpacity` needs a number between 0 and 1. Invalid values are rejected by the server: look for `adminCommand ignorato` or `Video "..." non trovato` in the **server** log.
7. **Target:** commands go to the target set with `/command/setTarget` (default `all`). A wrong target logs `Target "..." non trovato` in the server log. Use `/command/getTargets` to list the ids.
8. **Resolume:** enable OSC output in *Preferences > OSC*, pointing to the server IP and port 9000. The built-in trigger `/composition/layers/1/clips/1/connect` loads `video2.mp4`: that file must exist.
9. **Cues sent while the bridge was disconnected** are dropped on purpose (`OSC ignorato (bridge disconnesso)` in the bridge log) and never replayed: send them again once the bridge logs `Connesso al server Socket.IO`.

## Admin token and security limits

These apply only if you configured the options in [CONFIGURATION.md](CONFIGURATION.md#security) (or hit a default limit).

| Symptom | Cause / fix |
|---------|-------------|
| `/admin` shows "Questo server richiede il token admin" | The server has `ADMIN_TOKEN` set: type it. It is stored in that browser until you press "Esci". |
| "Token admin errato" with the right token | Check for spaces or quotes in `.env`; the value is used as written. Restart the server after changing it. |
| "Troppi tentativi falliti" | 10 wrong tokens from that IP: wait a minute. |
| Admin buttons do nothing; server log: `"adminCommand" rifiutato: il socket ... non è autenticato come admin` | An old admin page (cached build) or your own controller connects without the token: reload the page, or send `auth: { role: 'admin', token }` ([PROTOCOL.md](PROTOCOL.md#connection-and-authentication)). |
| Bridge log: `Il server ha rifiutato il bridge (ADMIN_AUTH_...)` | The bridge has no `ADMIN_TOKEN` or a different one: give it the same value as the server and restart it. |
| Bridge log: `...il suo certificato non corrisponde a quello atteso dal bridge` (and the server is running) | The bridge pins the certificate in `TLS_CERT_PATH` / `BRIDGE_CA_PATH`, and the server presents another one (e.g. server and bridge started with different `CERT_DIR`). Point the bridge to the server's current `server.crt`. |
| Bridge exits with `BRIDGE_SERVER_URL ... è su un'altra macchina e il suo certificato non può essere verificato: ADMIN_TOKEN non viene inviato` | The bridge runs on a different machine from the server and has a token to send: copy the server's `server.crt` to the bridge machine and set `BRIDGE_CA_PATH` to it. |
| Bridge exits with `BRIDGE_CA_PATH non utilizzabile` | The file doesn't exist or isn't a PEM certificate. |
| Server log: `Troppi comandi admin dal socket ...` | More than `ADMIN_EVENT_RATE` (500/s) admin commands from one socket, usually a very dense OSC stream: raise the limit or thin out the stream. |
| A screen shows "Disconnesso" right after connecting; server log: `registro client pieno` | `MAX_CLIENTS` screens are connected: raise it. |
| Bridge log: `OSC ignorato: sorgente ... non presente in OSC_ALLOWED_SOURCES` | Add that IP to `OSC_ALLOWED_SOURCES` (the address the packets really come from; `127.0.0.1` for software on the same machine). |
| Server log: `Connessione rifiutata: origine non consentita "..."` | A web page served from elsewhere tried to connect. If it is yours (e.g. a dev server on another machine), add its origin to `ALLOWED_ORIGINS`. |
| Server log: `troppe connessioni da <ip>` | More than `MAX_CONNECTIONS_PER_IP` (50) sockets from one address: raise it if many screens really share that IP. |
| Server log: `Troppi eventi dal socket ...` | A screen sends more than `CLIENT_EVENT_RATE` events per second: a misbehaving page, or raise the limit. |
| A screen's nickname is cut | Nicknames are limited to 64 characters. |

## Other problems

| Symptom | Cause / fix |
|---------|-------------|
| `GET /api/videos` returns 500 | The videos folder doesn't exist or isn't readable: create `server/static/videos` (or fix `VIDEOS_DIR`). |
| Admin shows "Impossibile leggere la lista video (HTTP 500)"; a screen shows *Catalogo video non letto* | Same cause as the line above. Fix it, then reload the admin and the screens. |
| Admin shows *Server disconnesso* and its commands are disabled | The dashboard lost the connection to the server. It reconnects by itself when the server is reachable again. |
| Admin shows no videos | The folder is empty or files have an unsupported extension. |
| `/admin` or `/client` shows an `ENOENT ... index.html` error or a blank page | Frontends not built: run `npm run build:all` (or `npm start`). |
| Server exits with `EADDRINUSE` | Port 3000 (or `PORT`) is in use: stop the other process or change `PORT`. |
| `npm run dev`: "Port 5173 is already in use" (or 5174) | Another dev server is still running: stop it. The ports are fixed on purpose. |
| Docker: `start.sh: not found` or `/bin/sh^M` | `start.sh` has CRLF line endings: re-checkout with the `.gitattributes` in place, or convert it to LF. |
| Server exits with `STATE_FILE (...) è dentro ...` | The state file would be downloadable: move it out of `STATIC_DIR` / `VIDEOS_DIR`. |
| Log: `File di stato ...: rinominato in ...corrupt-...` | The saved state was unusable: the server started without it and set the file aside. Assign the videos again; the renamed file can be deleted. |
| Log: `Salvataggio dello stato fallito` | The `STATE_FILE` folder is not writable or the disk is full. The show goes on, but a restart would lose the latest changes. The server keeps trying. |
| Log: `il video "..." non esiste più` | The video assigned to that screen was removed or renamed: it got the first one, paused. |
| Docker: assignments lost when the container is recreated | Mount a volume on `/usr/src/app/data`. |
| Docker: empty video list | Mount the videos volume on `/usr/src/app/server/static/videos`. |
| Docker: the container stops or restarts by itself; log: `[start.sh] One process exited unexpectedly` | The server or the bridge exited and `start.sh` stopped the other one on purpose: the lines just above in `docker logs` say which one and why. |
