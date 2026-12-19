/**
 * @file OSC bridge (`npm run start:bridge`), a separate process.
 *
 * Listens for OSC messages over UDP (e.g. from Resolume or TouchDesigner)
 * and turns them into `adminCommand` events for the Socket.IO server, which
 * it joins as a regular Socket.IO client. It keeps a local copy of the client
 * list (`clientListUpdate`) to answer `/command/getTargets`.
 *
 * OSC address space (all documented in `docs/PROTOCOL.md#osc`):
 *
 * | Address                         | Args               | Effect                                   |
 * |---------------------------------|--------------------|------------------------------------------|
 * | `/command/play`                 | -                  | `adminCommand` play                      |
 * | `/command/pause`                | -                  | `adminCommand` pause                     |
 * | `/command/changeVideo`          | `videoId:string`   | `adminCommand` changeVideo               |
 * | `/command/changeVideoAndPlay`   | `videoId:string`   | `adminCommand` changeVideoAndPlay        |
 * | `/command/setOpacity`           | `opacity:float`    | `adminCommand` setOpacity (0.0-1.0)      |
 * | `/command/setTarget`            | `target:string`    | Sets the target of later commands (stateful, default `all`) |
 * | `/command/getVideos`            | -                  | Logs the video list                      |
 * | `/command/getTargets`           | -                  | Logs the known client ids                |
 * | `/composition/layers/1/clips/1/connect` | -          | Resolume trigger: changeVideoAndPlay `video2.mp4` |
 *
 * Security (see `docs/CONFIGURATION.md#security`):
 * - `ADMIN_TOKEN`: the bridge authenticates to the server as an admin;
 * - the server certificate is verified against the local certificate file
 *   (`TLS_CERT_PATH`, or `BRIDGE_CA_PATH`) whenever that file is usable;
 * - `OSC_ALLOWED_SOURCES`: only the listed source IPs may send OSC. OSC has
 *   no authentication of its own, so on a shared network also consider
 *   `OSC_LISTEN_HOST=127.0.0.1` when the VJ software runs on this machine.
 *
 * @module bridge/osc-bridge
 * @example
 * // From TouchDesigner / any OSC sender, to UDP 9000:
 * // /command/setTarget "Schermo 1"
 * // /command/changeVideoAndPlay "intro.mp4"
 * // /command/setOpacity 0.5
 */

const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
const net = require('net');
const tls = require('tls');
const { Server: OscServer } = require('node-osc');
const { io } = require('socket.io-client');
const config = require('../config');
const { TARGET_ALL } = require('../protocol');
const log = require('../utils/logger').createLogger('BRIDGE');

/**
 * Fixed OSC address -> video mappings (Resolume clip triggers).
 * Each matching message becomes `changeVideoAndPlay` of the mapped video.
 *
 * @type {Readonly<Record<string, string>>}
 */
const CLIP_TRIGGERS = Object.freeze({
    '/composition/layers/1/clips/1/connect': 'video2.mp4',
});

log.info('Avvio del ponte OSC -> Socket.IO...');

/** Last TLS mode logged by {@link createAgent}, to log changes only. */
let lastTlsMode = '';

/** `true` when `BRIDGE_SERVER_URL` points to this machine. */
const SERVER_IS_LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(config.bridgeServerUrl).hostname);

/**
 * HTTPS agent that accepts exactly one server certificate, identified by
 * its SHA-256 fingerprint, and nothing else.
 *
 * The check is done on the finished TLS handshake **before** the socket is
 * handed to the HTTP layer, so no request (and no admin token) is ever
 * written to a peer that failed it. Only the fingerprint counts: issuer,
 * host name and validity dates are deliberately ignored, so it works with a
 * self-signed or CA-issued certificate, with a server reached by IP, and
 * with the auto-generated certificate after its 365 days.
 */
class PinnedAgent extends https.Agent {
    /** @param {string} fingerprint256 - As in `X509Certificate.fingerprint256`. */
    constructor(fingerprint256) {
        super();
        this.fingerprint256 = fingerprint256;
    }

    /**
     * @param {{ host?: string, port?: number|string, servername?: string }} options
     * @param {(err: Error|null, socket?: import('tls').TLSSocket) => void} callback
     * @returns {void} The socket is delivered through `callback` only.
     */
    createConnection(options, callback) {
        let done = false;
        const finish = (err, tlsSocket) => {
            if (done) return;
            done = true;
            callback(err, tlsSocket);
        };
        const host = options.host || 'localhost';
        const tlsSocket = tls.connect({
            host,
            port: Number(options.port),
            servername: net.isIP(host) ? undefined : (options.servername || host),
            rejectUnauthorized: false, // replaced by the fingerprint check below
        });
        tlsSocket.once('secureConnect', () => {
            const peer = tlsSocket.getPeerCertificate();
            if (peer && peer.fingerprint256 === this.fingerprint256) return finish(null, tlsSocket);
            tlsSocket.destroy();
            return finish(new Error('il certificato presentato dal server non è quello atteso dal bridge'));
        });
        tlsSocket.once('error', (err) => finish(err));
    }
}

/**
 * Builds the HTTPS agent used to reach the server, choosing how its
 * certificate is verified:
 *
 * - `BRIDGE_CA_PATH` set: a CA certificate enables a normal verification
 *   (chain + host name); any other certificate is **pinned**
 *   ({@link PinnedAgent});
 * - not set and the server is on this machine: the server's own certificate
 *   (`TLS_CERT_PATH`) is pinned, whatever it is. No configuration needed;
 * - otherwise the certificate is **not verified**, as it always was, and a
 *   warning says so.
 *
 * Called again before every reconnection, so a certificate generated or
 * replaced after the bridge started is picked up.
 *
 * @returns {import('https').Agent|null} `null` when connecting would be
 *   unsafe: `BRIDGE_CA_PATH` can't be read, or `ADMIN_TOKEN` would be sent
 *   to a remote server that can't be verified.
 */
function createAgent() {
    let mode = 'insecure';
    let agent = new https.Agent({ rejectUnauthorized: false });

    if (config.bridgeCaPath) {
        // Explicit trust: a broken file must not silently disable verification.
        let cert;
        let pem;
        try {
            pem = fs.readFileSync(config.bridgeCaPath);
            cert = new crypto.X509Certificate(pem);
        } catch (err) {
            log.error(`BRIDGE_CA_PATH non utilizzabile (${config.bridgeCaPath}): ${err.message}`);
            return null;
        }
        if (cert.ca) {
            mode = `ca:${config.bridgeCaPath}`;
            agent = new https.Agent({ ca: pem, rejectUnauthorized: true });
        } else {
            mode = `pinned:${config.bridgeCaPath}:${cert.fingerprint256}`;
            agent = new PinnedAgent(cert.fingerprint256);
        }
    } else if (SERVER_IS_LOCAL) {
        // Next to the server: pin whatever certificate it is configured to use.
        try {
            const cert = new crypto.X509Certificate(fs.readFileSync(config.tlsCertPath));
            mode = `pinned:${config.tlsCertPath}:${cert.fingerprint256}`;
            agent = new PinnedAgent(cert.fingerprint256);
        } catch (err) {
            // Not there yet (first start: the server is still generating it).
        }
    }

    if (mode === 'insecure' && config.adminToken && !SERVER_IS_LOCAL) {
        log.error(`BRIDGE_SERVER_URL (${config.bridgeServerUrl}) è su un'altra macchina e il suo certificato non può essere verificato: `
            + 'ADMIN_TOKEN non viene inviato. Copiare qui il certificato del server e impostare BRIDGE_CA_PATH.');
        return null;
    }

    if (mode !== lastTlsMode) {
        lastTlsMode = mode;
        if (mode === 'insecure') {
            log.warn('Certificato del server NON verificato'
                + (SERVER_IS_LOCAL ? ` (${config.tlsCertPath} non leggibile).` : ' (server remoto: impostare BRIDGE_CA_PATH per verificarlo).'));
        } else if (mode.startsWith('pinned:')) {
            log.info(`Certificato del server verificato (pinning di ${config.bridgeCaPath || config.tlsCertPath}).`);
        } else {
            log.info(`Certificato del server verificato con la CA ${config.bridgeCaPath}.`);
        }
    }
    return agent;
}

const initialAgent = createAgent();
if (!initialAgent) {
    process.exit(1);
}

const socket = io(config.bridgeServerUrl, {
    reconnectionAttempts: Infinity,
    reconnectionDelay: 3000,
    reconnectionDelayMax: 15000,
    agent: initialAgent,
    // Admin role; the token is needed only when the server has ADMIN_TOKEN set.
    auth: { role: 'admin', ...(config.adminToken ? { token: config.adminToken } : {}) },
});

socket.io.on('reconnect_attempt', () => {
    // Keep the previous agent if the trust material became unusable meanwhile.
    socket.io.opts.agent = createAgent() || socket.io.opts.agent;
});

socket.on('connect', () => {
    log.info(`Connesso al server Socket.IO: ${config.bridgeServerUrl}`);
    socket.emit('requestAdminStateSync');
});

socket.on('disconnect', (reason) => {
    log.warn(`Disconnesso dal server Socket.IO (${reason}).`);
});

socket.on('connect_error', (err) => {
    const code = err.data && err.data.code;
    if (typeof code === 'string' && code.startsWith('ADMIN_AUTH_')) {
        // The server refused the handshake: Socket.IO does not retry by itself.
        log.error(`Il server ha rifiutato il bridge (${code}): controllare che ADMIN_TOKEN sia lo stesso del server, poi riavviare il bridge.`);
        return;
    }
    log.error(`Errore di connessione a Socket.IO: ${err.message}. Nuovo tentativo in corso...`
        + (lastTlsMode === 'insecure' ? '' : ' (Se il server è attivo, il suo certificato non corrisponde a quello atteso dal bridge.)'));
});

/**
 * Last client list received from the server.
 *
 * @type {import('../protocol').ClientState[]}
 */
let knownClients = [];

/**
 * Logs the ids and status of {@link knownClients}.
 *
 * @returns {void}
 */
const logClientIds = () => {
    if (knownClients.length > 0) {
        log.info('  -> IDs: ' + knownClients.map(c => `${c.clientId} (${c.status})`).join(', '));
    }
};

socket.on('clientListUpdate', (clients) => {
    knownClients = Array.isArray(clients) ? clients : [];
    log.info(`Sync | Client registrati: ${knownClients.length}`);
    logClientIds();
});

socket.on('videoListUpdate', (videos) => {
    const list = Array.isArray(videos) ? videos : [];
    log.info(`Ricevuta lista video. Video disponibili: ${list.length}`);
    if (list.length > 0) {
        log.info('  -> Video: ' + list.map(v => v.filename).join(', '));
    }
});

const oscServer = new OscServer(config.oscListenPort, config.oscListenHost, () => {
    log.info(`Server OSC in ascolto su ${config.oscListenHost}:${config.oscListenPort}`);
    log.info('Comandi OSC: /command/getVideos, /command/getTargets, /command/play, /command/pause, '
        + '/command/changeVideo <videoId>, /command/changeVideoAndPlay <videoId>, '
        + '/command/setOpacity <0.0-1.0>, /command/setTarget <clientId|nickname|all>');
    Object.entries(CLIP_TRIGGERS).forEach(([address, video]) => {
        log.info(`Trigger: ${address} -> changeVideoAndPlay ${video}`);
    });
});

oscServer.on('error', (err) => {
    log.error('Errore del server OSC:', err.message);
});

if (config.oscAllowedSources.length > 0) {
    log.info(`OSC accettato solo da: ${config.oscAllowedSources.join(', ')}`);
} else if (!['127.0.0.1', 'localhost'].includes(config.oscListenHost)) {
    log.warn(`OSC accettato da qualsiasi indirizzo su ${config.oscListenHost}:${config.oscListenPort}`
        + (config.adminToken ? ' (aggira ADMIN_TOKEN)' : '')
        + ': su una rete condivisa impostare OSC_ALLOWED_SOURCES oppure OSC_LISTEN_HOST=127.0.0.1.');
}

/** Last warning per refused source address, to log at most one every 10 s. @type {Map<string, number>} */
const refusedSources = new Map();

/**
 * @param {{ address: string }|undefined} rinfo - UDP sender, as given by node-osc.
 * @returns {boolean} `true` if the sender may send commands (`OSC_ALLOWED_SOURCES`).
 */
function isSourceAllowed(rinfo) {
    if (config.oscAllowedSources.length === 0) return true;
    const address = rinfo && rinfo.address;
    if (config.oscAllowedSources.includes(address)) return true;
    const now = Date.now();
    if (now - (refusedSources.get(address) || 0) > 10000) {
        if (refusedSources.size > 1000) refusedSources.clear();
        refusedSources.set(address, now);
        log.warn(`OSC ignorato: sorgente ${address} non presente in OSC_ALLOWED_SOURCES`);
    }
    return false;
}

/**
 * Target of the next commands: a clientId, a nickname or `'all'`.
 * Changed with `/command/setTarget`.
 *
 * @type {string}
 */
let currentTarget = TARGET_ALL;

/**
 * Handles one OSC message.
 *
 * Arguments are not validated here beyond the basic conversions: the server
 * validates every `adminCommand` (unknown videos, opacity out of 0..1 and
 * malformed payloads are ignored there, with a warning in the server log).
 *
 * @param {Array<string|number|boolean>} msg - `[address, ...args]` as delivered by node-osc.
 * @param {{ address: string, port: number }} rinfo - UDP sender.
 * @returns {void}
 */
oscServer.on('message', (msg, rinfo) => {
    if (!isSourceAllowed(rinfo)) return;
    const [address, ...args] = msg;
    log.debug(`Ricevuto OSC: ${address} | Argomenti: ${args}`);

    const commandPayload = {
        targetClientId: currentTarget,
        command: '',
        videoId: null,
        opacity: null,
    };

    if (Object.prototype.hasOwnProperty.call(CLIP_TRIGGERS, address)) {
        commandPayload.command = 'changeVideoAndPlay';
        commandPayload.videoId = CLIP_TRIGGERS[address];
    } else {
        switch (address) {
            case '/command/getVideos':
                if (!socket.connected) {
                    log.warn('OSC /command/getVideos ignorato: bridge non connesso al server.');
                    return;
                }
                socket.emit('requestVideoList');
                return;

            case '/command/getTargets':
                log.info(`Target disponibili: ${knownClients.length}`);
                logClientIds();
                return;

            case '/command/play':
                commandPayload.command = 'play';
                break;

            case '/command/pause':
                commandPayload.command = 'pause';
                break;

            case '/command/changeVideo':
                commandPayload.command = 'changeVideo';
                commandPayload.videoId = args[0] || null;
                break;

            case '/command/changeVideoAndPlay':
                commandPayload.command = 'changeVideoAndPlay';
                commandPayload.videoId = args[0] || null;
                break;

            case '/command/setOpacity':
                commandPayload.command = 'setOpacity';
                commandPayload.opacity = args[0] !== undefined ? parseFloat(args[0]) : null;
                break;

            case '/command/setTarget':
                // OSC may deliver numbers: ids/nicknames are strings on the server.
                currentTarget = args[0] !== undefined && args[0] !== '' ? String(args[0]) : TARGET_ALL;
                log.info(`Target per i comandi futuri impostato a: "${currentTarget}"`);
                return;

            default:
                log.warn(`Indirizzo OSC non riconosciuto: ${address}`);
                return;
        }
    }

    // Never let Socket.IO buffer cues while offline: replaying stale OSC
    // commands after a network drop would disrupt a live show.
    if (!socket.connected) {
        log.warn(`OSC ignorato (bridge disconnesso): ${commandPayload.command} -> ${commandPayload.targetClientId}`);
        return;
    }

    log.info(`Invio adminCommand: ${commandPayload.command} -> ${commandPayload.targetClientId}`
        + (commandPayload.videoId ? ` | video ${commandPayload.videoId}` : '')
        + (commandPayload.opacity !== null ? ` | opacità ${commandPayload.opacity}` : ''));
    socket.emit('adminCommand', commandPayload);
});

/**
 * Closes the UDP socket and the Socket.IO connection, then exits.
 *
 * @returns {void}
 */
const shutdown = () => {
    log.info('Chiusura del server OSC e disconnessione...');
    oscServer.close();
    socket.disconnect();
    process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
