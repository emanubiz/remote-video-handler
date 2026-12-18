/**
 * @file osc-bridge.js
 * Bridge between OSC messages (e.g. from Resolume or TouchDesigner) and the
 * Socket.IO server: it listens for OSC commands and turns them into
 * `adminCommand` events, keeping a local copy of the client list.
 */

const https = require('https');
const { Server: OscServer } = require('node-osc');
const { io } = require('socket.io-client');
const config = require('../config');
const { TARGET_ALL } = require('../protocol');
const log = require('../utils/logger').createLogger('BRIDGE');

// Fixed OSC address -> video mappings (Resolume clip triggers).
const CLIP_TRIGGERS = Object.freeze({
    '/composition/layers/1/clips/1/connect': 'video2.mp4',
});

log.info('Avvio del ponte OSC -> Socket.IO...');

const socket = io(config.bridgeServerUrl, {
    reconnectionAttempts: 5,
    reconnectionDelay: 3000,
    // The server uses a self-signed certificate.
    agent: new https.Agent({ rejectUnauthorized: false })
});

socket.on('connect', () => {
    log.info(`Connesso al server Socket.IO: ${config.bridgeServerUrl}`);
    socket.emit('requestAdminStateSync');
});

socket.on('disconnect', (reason) => {
    log.warn(`Disconnesso dal server Socket.IO (${reason}).`);
});

socket.on('connect_error', (err) => {
    log.error(`Errore di connessione a Socket.IO: ${err.message}. Nuovo tentativo tra 3 secondi...`);
});

socket.io.on('reconnect_failed', () => {
    log.error('Riconnessione al server fallita dopo 5 tentativi: riavviare il bridge.');
});

let knownClients = [];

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

let currentTarget = TARGET_ALL;

oscServer.on('message', (msg) => {
    const [address, ...args] = msg;
    log.debug(`Ricevuto OSC: ${address} | Argomenti: ${args}`);

    const commandPayload = {
        targetClientId: currentTarget,
        command: '',
        videoId: null,
        opacity: null,
    };

    if (CLIP_TRIGGERS[address]) {
        commandPayload.command = 'changeVideoAndPlay';
        commandPayload.videoId = CLIP_TRIGGERS[address];
    } else {
        switch (address) {
            case '/command/getVideos':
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

    log.info(`Invio adminCommand: ${commandPayload.command} -> ${commandPayload.targetClientId}`
        + (commandPayload.videoId ? ` | video ${commandPayload.videoId}` : '')
        + (commandPayload.opacity !== null ? ` | opacità ${commandPayload.opacity}` : ''));
    socket.emit('adminCommand', commandPayload);
});

const shutdown = () => {
    log.info('Chiusura del server OSC e disconnessione...');
    oscServer.close();
    socket.disconnect();
    process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
