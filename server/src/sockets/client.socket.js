/**
 * @file Socket.IO event handlers. The same handlers serve the three kinds of
 * peers: clients (screens), the admin dashboard and the OSC bridge.
 *
 * Every payload is validated (see {@link module:protocol}) and every handler
 * is wrapped so that an exception is logged instead of crashing the process.
 * The full protocol is in `docs/PROTOCOL.md`.
 *
 * Admin events (`adminCommand`, `requestAdminStateSync`) are accepted only
 * from admin sockets (every socket when `ADMIN_TOKEN` is not set); the other
 * events are rate limited per socket (`CLIENT_EVENT_RATE`).
 *
 * @module sockets/client
 */

const crypto = require('crypto');
const config = require('../config');
const security = require('../security');
const clientsService = require('../services/clients.service');
const videosService = require('../services/videos.service');
const protocol = require('../protocol');
const log = require('../utils/logger').createLogger('SOCKET');

/** @typedef {import('socket.io').Server} IoServer */
/** @typedef {import('socket.io').Socket} IoSocket */

/**
 * Wraps a handler so that an exception can never crash the process
 * (in Socket.IO a throw inside a listener becomes an uncaught exception).
 *
 * @template {any[]} A
 * @param {string} event - Event name, for the log.
 * @param {IoSocket} socket - Socket the event came from, for the log.
 * @param {(...args: A) => void} handler - The actual handler.
 * @returns {(...args: A) => void} The guarded handler.
 */
const safe = (event, socket, handler) => (...args) => {
    try {
        handler(...args);
    } catch (err) {
        log.error(`Errore nell'handler "${event}" (socket ${socket.id}):`, err);
    }
};

/** Events reserved to admins (dashboard, OSC bridge). */
const ADMIN_EVENTS = Object.freeze(['adminCommand', 'requestAdminStateSync']);

/**
 * Sends the full client list (`clientListUpdate`) to the admin sockets:
 * every socket when `ADMIN_TOKEN` is not set, only the authenticated ones
 * otherwise (screens never use the list, and it contains every client id).
 *
 * @param {IoServer} io
 * @returns {void}
 */
const broadcastClientList = (io) => {
    io.to(security.ADMIN_ROOM).emit('clientListUpdate', clientsService.getClientsListForApi());
};

/**
 * @returns {string} A new, unguessable client id (`client-` + 12 url-safe characters).
 */
const generateClientId = () => `client-${crypto.randomBytes(9).toString('base64url')}`;

/**
 * Registers all event handlers on a new socket.
 *
 * Client -> server events handled here:
 * - `registerClient` ({@link module:protocol~RegisterClientPayload})
 * - `clientStatusUpdate` (clientId, {@link module:protocol~ClientStatusUpdate})
 * - `requestAdminStateSync` ()
 * - `requestVideoList` ()
 * - `adminCommand` ({@link module:protocol~AdminCommandPayload})
 * - `disconnect` (built-in)
 *
 * Server -> client events emitted: `videoCommand`, `nicknameUpdated`,
 * `clientListUpdate`, `videoListUpdate`.
 *
 * @param {IoServer} io - Socket.IO server (for broadcasts).
 * @param {IoSocket} socket - The newly connected socket.
 * @returns {void}
 */
module.exports = (io, socket) => {
    const allowEvent = security.createRateLimiter(config.clientEventRate);
    const allowAdminEvent = security.createRateLimiter(config.adminEventRate);
    let lastDropLogAt = 0;

    /** Logs a dropped event at most once per second per socket. */
    const logDropped = (message) => {
        const now = Date.now();
        if (now - lastDropLogAt < 1000) return;
        lastDropLogAt = now;
        log.warn(message);
    };

    // Gate in front of every handler: authorisation of admin events and rate
    // limit of the others. A dropped event simply never reaches its handler.
    socket.use(([event], next) => {
        if (ADMIN_EVENTS.includes(event)) {
            if (socket.data.isAdmin) {
                // Far above what a slider or an OSC fader produces: it only
                // stops a flood (every admin event re-sends the client list).
                if (allowAdminEvent()) return next();
                return logDropped(`Troppi comandi admin dal socket ${socket.id} (${socket.handshake.address}): "${event}" scartato`);
            }
            // Unauthorised attempts consume the rate budget too.
            allowEvent();
            return logDropped(`"${event}" rifiutato: il socket ${socket.id} (${socket.handshake.address}) non è autenticato come admin`);
        }
        if (allowEvent()) return next();
        return logDropped(`Troppi eventi dal socket ${socket.id} (${socket.handshake.address}): "${event}" scartato`);
    });

    /**
     * `registerClient` - a screen announces itself.
     *
     * Reuses `suggestedId` unless it is missing/invalid or bound to another
     * connected socket; adds a random suffix to a nickname already in use
     * (and tells the client with `nicknameUpdated`). Answers with a
     * `videoCommand` of type `updateState` carrying the full state.
     *
     * A socket can register one client only: further `registerClient`
     * events on the same socket are ignored (each would otherwise create a
     * record that stays "connected" forever).
     *
     * @example
     * socket.emit('registerClient', { suggestedId: localStorage.getItem('clientId'), nickname: 'Schermo 1' });
     */
    socket.on('registerClient', safe('registerClient', socket, (payload) => {
        if (socket.data.clientId) {
            log.warn(`registerClient ignorato da ${socket.id}: il socket è già registrato come ${socket.data.clientId}`);
            return;
        }
        const result = protocol.validateRegisterClient(payload);
        if (!result.ok) {
            log.warn(`registerClient ignorato da ${socket.id}: ${result.error}`);
            return;
        }
        const { suggestedId, nickname } = result.value;

        let clientIdToRegister = suggestedId;
        let finalNickname = nickname;

        // Missing/invalid id, or id already bound to a connected socket: generate a new one.
        if (!suggestedId || clientsService.isClientIdAlreadyConnected(suggestedId)) {
            clientIdToRegister = generateClientId();
            if (suggestedId) {
                log.warn(`ID suggerito "${suggestedId}" già in uso da un client connesso. Generato nuovo ID: ${clientIdToRegister}`);
            } else {
                log.info(`Nuovo client senza ID salvato. Generato ID: ${clientIdToRegister}`);
            }
        }

        // Nickname already used by a connected client: add a random suffix.
        if (clientsService.isNicknameInUse(finalNickname)) {
            const originalNickname = finalNickname;
            const suffix = `-${Math.floor(Math.random() * 1000)}`;
            finalNickname = `${finalNickname.slice(0, protocol.MAX_LENGTH.nickname - suffix.length)}${suffix}`;
            log.warn(`Nickname "${originalNickname}" già in uso. Nuovo nickname: ${finalNickname}`);
        }

        const clientCurrentState = clientsService.registerClient(clientIdToRegister, socket.id, finalNickname);
        if (!clientCurrentState) {
            log.warn(`registerClient rifiutato per ${socket.id}: registro client pieno (MAX_CLIENTS=${config.maxClients})`);
            // Closed by the server, so the screen shows "Disconnesso" instead of
            // waiting forever (Socket.IO does not reconnect by itself after this).
            socket.disconnect(true);
            return;
        }
        socket.data.clientId = clientIdToRegister;
        if (finalNickname !== nickname) socket.emit('nicknameUpdated', finalNickname);
        broadcastClientList(io);

        socket.emit('videoCommand', {
            command: 'updateState',
            clientId: clientIdToRegister,
            nickname: finalNickname,
            videoId: clientCurrentState.currentVideoId,
            videoFilename: clientCurrentState.currentVideoFilename,
            opacity: clientCurrentState.opacity,
            videoDownloadStatus: clientCurrentState.videoDownloadStatus,
            downloadProgress: clientCurrentState.downloadProgress,
            clientVideoStatus: clientCurrentState.clientVideoStatus
        });
        log.info(`Inviato stato iniziale a ${clientIdToRegister} (${finalNickname}). Video: ${clientCurrentState.currentVideoFilename || 'Nessuno'}`);
    }));

    /**
     * `clientStatusUpdate` - a screen reports what it is actually doing.
     *
     * Accepted only from the socket currently bound to that clientId; only
     * known, well-typed fields are stored. Broadcasts `clientListUpdate`.
     *
     * @example
     * socket.emit('clientStatusUpdate', 'client-k3j9x0a1b', { clientVideoStatus: 'playing' });
     */
    socket.on('clientStatusUpdate', safe('clientStatusUpdate', socket, (clientId, statusUpdate) => {
        // Only the socket currently bound to a client may update it.
        const client = clientsService.getClientById(clientId);
        if (!client || client.socketId !== socket.id) {
            log.debug(`clientStatusUpdate ignorato: ${socket.id} non è il socket di "${clientId}"`);
            return;
        }
        clientsService.updateClientStatus(clientId, protocol.sanitizeStatusUpdate(statusUpdate));
        broadcastClientList(io);
    }));

    /**
     * `requestAdminStateSync` - the admin or the bridge asks for the client
     * list; answered with `clientListUpdate` to the requester only.
     * Admin only (see the gate above).
     */
    socket.on('requestAdminStateSync', safe('requestAdminStateSync', socket, () => {
        log.debug(`Richiesta di sync dal socket ${socket.id}`);
        socket.emit('clientListUpdate', clientsService.getClientsListForApi());
    }));

    /**
     * `requestVideoList` - answered with `videoListUpdate`
     * ({@link module:protocol~VideoInfo}[]) to the requester only.
     */
    socket.on('requestVideoList', safe('requestVideoList', socket, () => {
        log.debug(`Richiesta lista video dal socket ${socket.id}`);
        socket.emit('videoListUpdate', videosService.listVideosSync());
    }));

    /**
     * `adminCommand` - the admin or the OSC bridge controls one/all screens.
     *
     * Admin only (see the gate above). Invalid payloads are ignored with a
     * warning. Each affected connected client receives a `videoCommand` with
     * its resulting state; then the client list is broadcast.
     *
     * @example
     * socket.emit('adminCommand', { targetClientId: 'all', command: 'changeVideoAndPlay', videoId: 'intro.mp4' });
     */
    socket.on('adminCommand', safe('adminCommand', socket, (payload) => {
        const result = protocol.validateAdminCommand(payload);
        if (!result.ok) {
            log.warn(`adminCommand ignorato da ${socket.id}: ${result.error}`);
            return;
        }
        const { targetClientId, command, videoId, opacity } = result.value;
        log.info(`Comando admin: "${command}" per ${targetClientId} | Video: ${videoId} | Opacità: ${opacity}`);

        const updatedClients = clientsService.handleAdminCommand(targetClientId, command, videoId, opacity);

        updatedClients.forEach(client => {
            if (client.socketId && io.sockets.sockets.has(client.socketId)) {
                io.to(client.socketId).emit('videoCommand', {
                    command,
                    videoId: client.currentVideoId,
                    videoFilename: client.currentVideoFilename,
                    opacity: client.opacity,
                    clientVideoStatus: client.clientVideoStatus
                });
            } else {
                log.debug(`Client ${client.clientId} non connesso: stato aggiornato, comando ${command} non inviato`);
            }
        });

        broadcastClientList(io);
    }));

    /**
     * `disconnect` - marks the client (if this socket was one) as
     * disconnected and broadcasts the list.
     */
    socket.on('disconnect', safe('disconnect', socket, () => {
        const disconnectedClient = clientsService.disconnectClient(socket.id);
        if (disconnectedClient) {
            log.info(`Client disconnesso: ${disconnectedClient.clientId}`);
            broadcastClientList(io);
        }
    }));
};
