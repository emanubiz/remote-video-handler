/**
 * @file Socket.IO event handlers. The same handlers serve the three kinds of
 * peers: clients (screens), the admin dashboard and the OSC bridge.
 *
 * Every payload is validated (see {@link module:protocol}) and every handler
 * is wrapped so that an exception is logged instead of crashing the process.
 * The full protocol is in `docs/PROTOCOL.md`.
 *
 * @module sockets/client
 */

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

/**
 * Sends the full client list to every connected socket (`clientListUpdate`).
 *
 * @param {IoServer} io
 * @returns {void}
 */
const broadcastClientList = (io) => {
    io.emit('clientListUpdate', clientsService.getClientsListForApi());
};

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
    /**
     * `registerClient` - a screen announces itself.
     *
     * Reuses `suggestedId` unless it is missing/invalid or bound to another
     * connected socket; adds a random suffix to a nickname already in use
     * (and tells the client with `nicknameUpdated`). Answers with a
     * `videoCommand` of type `updateState` carrying the full state.
     *
     * @example
     * socket.emit('registerClient', { suggestedId: localStorage.getItem('clientId'), nickname: 'Schermo 1' });
     */
    socket.on('registerClient', safe('registerClient', socket, (payload) => {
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
            clientIdToRegister = `client-${Math.random().toString(36).substring(2, 11)}`;
            if (suggestedId) {
                log.warn(`ID suggerito "${suggestedId}" già in uso da un client connesso. Generato nuovo ID: ${clientIdToRegister}`);
            } else {
                log.info(`Nuovo client senza ID salvato. Generato ID: ${clientIdToRegister}`);
            }
        }

        // Nickname already used by a connected client: add a random suffix.
        if (clientsService.isNicknameInUse(finalNickname)) {
            const originalNickname = finalNickname;
            finalNickname = `${finalNickname}-${Math.floor(Math.random() * 1000)}`;
            log.warn(`Nickname "${originalNickname}" già in uso. Nuovo nickname: ${finalNickname}`);
            socket.emit('nicknameUpdated', finalNickname);
        }

        const clientCurrentState = clientsService.registerClient(clientIdToRegister, socket.id, finalNickname);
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
     * Invalid payloads are ignored with a warning. Each affected connected
     * client receives a `videoCommand` with its resulting state; then the
     * client list is broadcast.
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
