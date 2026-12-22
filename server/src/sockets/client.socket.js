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

/** How long the socket holding an id has to answer `presenceCheck`. */
const PRESENCE_TIMEOUT_MS = 2000;

/** Probes one registration may make before it settles for a new id. */
const MAX_PRESENCE_PROBES = 3;

/**
 * Wraps a handler so that an exception can never crash the process
 * (in Socket.IO a throw inside a listener becomes an uncaught exception).
 * A rejected promise returned by the handler is caught too.
 *
 * @template {any[]} A
 * @param {string} event - Event name, for the log.
 * @param {IoSocket} socket - Socket the event came from, for the log.
 * @param {(...args: A) => void|Promise<void>} handler - The actual handler.
 * @returns {(...args: A) => void} The guarded handler.
 */
const safe = (event, socket, handler) => (...args) => {
    const report = (err) => log.error(`Errore nell'handler "${event}" (socket ${socket.id}):`, err);
    try {
        const result = handler(...args);
        if (result) result.catch(report);
    } catch (err) {
        report(err);
    }
};

/** Events reserved to admins (dashboard, OSC bridge). */
const ADMIN_EVENTS = Object.freeze(['adminCommand', 'requestAdminStateSync']);

/** Shortest time between two broadcasts of the client list. */
const LIST_INTERVAL_MS = 50;

/** Runs while the next broadcast has to wait. @type {NodeJS.Timeout|null} */
let listTimer = null;

/** `true` if the list changed while {@link listTimer} was running. */
let listPending = false;

/**
 * Sends the full client list (`clientListUpdate`) to the admin sockets: the
 * authenticated ones, or, when `ADMIN_TOKEN` is not set, every socket that is
 * not a registered screen (screens never use the list).
 *
 * At once if the last one is old enough, otherwise when it is: one opacity
 * step for all the screens changes the list once per screen. The last change
 * is always sent.
 *
 * @param {IoServer} io
 * @returns {void}
 */
const broadcastClientList = (io) => {
    if (listTimer) {
        listPending = true;
        return;
    }
    io.to(security.ADMIN_ROOM).emit('clientListUpdate', clientsService.getClientsListForApi());
    listTimer = setTimeout(() => {
        listTimer = null;
        if (!listPending) return;
        listPending = false;
        broadcastClientList(io);
    }, LIST_INTERVAL_MS);
};

/**
 * @returns {string} A new, unguessable client id (`client-` + 12 url-safe characters).
 */
const generateClientId = () => `client-${crypto.randomBytes(9).toString('base64url')}`;

/**
 * Asks a socket whether its page is still there.
 *
 * @param {IoSocket} target
 * @returns {Promise<boolean>} `true` if it acknowledged `presenceCheck` in
 *   time. `false` as soon as it disconnects: until the new socket is
 *   registered the screen counts as disconnected and misses play and pause.
 */
const probePresence = (target) => new Promise((resolve) => {
    const onDisconnect = () => resolve(false);
    target.once('disconnect', onDisconnect);
    target.timeout(PRESENCE_TIMEOUT_MS).emit('presenceCheck', (err) => {
        target.off('disconnect', onDisconnect);
        resolve(!err);
    });
});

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
 * `clientListUpdate`, `videoListUpdate`, `presenceCheck` (with acknowledgement).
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
     * Reuses `suggestedId` unless it is missing/invalid, protected by a secret
     * that `clientSecret` doesn't match, or held by a live socket; adds a
     * random suffix to a nickname already in use (and tells the client with
     * `nicknameUpdated`). Answers with a `videoCommand` of type `updateState`
     * carrying the full state.
     *
     * With the right secret, an id still bound to another socket is probed with
     * `presenceCheck`: if there is no answer in time the record is taken over
     * and the old socket closed. Only this case is asynchronous.
     *
     * A socket can register one client only: further `registerClient`
     * events on the same socket are ignored (each would otherwise create a
     * record that stays "connected" forever).
     *
     * @example
     * socket.emit('registerClient', { suggestedId: localStorage.getItem('clientId'), nickname: 'Schermo 1', clientSecret });
     */
    socket.on('registerClient', safe('registerClient', socket, (payload) => {
        if (socket.data.clientId) {
            log.warn(`registerClient ignorato da ${socket.id}: il socket è già registrato come ${socket.data.clientId}`);
            return undefined;
        }
        if (socket.data.registering) {
            log.warn(`registerClient ignorato da ${socket.id}: registrazione già in corso`);
            return undefined;
        }
        const result = protocol.validateRegisterClient(payload);
        if (!result.ok) {
            log.warn(`registerClient ignorato da ${socket.id}: ${result.error}`);
            return undefined;
        }
        const { clientId, holder, inUse } = resolveClientId(result.value);
        if (!holder) return completeRegistration(result.value, clientId, inUse);

        socket.data.registering = true;
        return registerAfterProbe(result.value, holder).finally(() => { socket.data.registering = false; });
    }));

    /**
     * Which id a registration can have right now. A record protected by a secret
     * is given only to who presents it; an unprotected one is reattached only
     * while disconnected.
     *
     * @param {import('../protocol').RegisterClientPayload} request - Validated payload.
     * @returns {{ clientId: string|null, holder?: IoSocket, inUse?: boolean }}
     *   `clientId` is `null` if a new id is needed, with `inUse` if that is
     *   because another window has it. With `holder`, the record is bound to
     *   that other socket, which may or may not be alive.
     */
    function resolveClientId({ suggestedId, clientSecret }) {
        if (!suggestedId) return { clientId: null };
        const record = clientsService.getClientById(suggestedId);
        if (!record) return { clientId: suggestedId };
        const isProtected = clientsService.hasClientSecret(suggestedId);
        if (isProtected && !clientsService.matchesClientSecret(suggestedId, clientSecret)) return { clientId: null };
        if (!clientsService.isClientIdAlreadyConnected(suggestedId)) return { clientId: suggestedId };
        if (!isProtected) return { clientId: null, inUse: true };
        // No holder if its socket is already gone: the record is free to take.
        return { clientId: suggestedId, holder: io.sockets.sockets.get(record.socketId) };
    }

    /**
     * Registration of an id held by another socket: probes it, then reads the
     * record again, as it may have changed in the meantime.
     *
     * @param {import('../protocol').RegisterClientPayload} request - Validated payload.
     * @param {IoSocket} holder - Socket currently bound to the record.
     * @returns {Promise<void>}
     */
    async function registerAfterProbe(request, holder) {
        let probed = holder;
        for (let probes = 1; ; probes++) {
            const alive = await probePresence(probed);
            // This socket left while waiting: register nothing.
            if (!socket.connected) return undefined;
            const { clientId, holder: current, inUse } = resolveClientId(request);
            // No other socket holds it (any more): reattach, or new id.
            if (!current) return completeRegistration(request, clientId, inUse);
            if (current === probed) return completeRegistration(request, alive ? null : clientId, alive);
            if (probes >= MAX_PRESENCE_PROBES) return completeRegistration(request, null, true);
            probed = current;
        }
    }

    /**
     * Binds this socket to a client record and sends it its state. A record
     * still marked connected is taken over from its unresponsive socket.
     *
     * @param {import('../protocol').RegisterClientPayload} request - Validated payload.
     * @param {string|null} clientId - Id to use, or `null` to generate one.
     * @param {boolean} [extraWindow] - The suggested id belongs to another open
     *   window: the page must not save the new one over it.
     * @returns {void}
     */
    function completeRegistration({ suggestedId, nickname, clientSecret }, clientId, extraWindow = false) {
        const clientIdToRegister = clientId || generateClientId();
        if (!clientId) {
            if (suggestedId) {
                log.warn(`ID suggerito "${suggestedId}" non disponibile (in uso o segreto non valido). Generato nuovo ID: ${clientIdToRegister}`);
            } else {
                log.info(`Nuovo client senza ID salvato. Generato ID: ${clientIdToRegister}`);
            }
        }

        const takenOver = clientsService.isClientIdAlreadyConnected(clientIdToRegister)
            ? clientsService.getClientById(clientIdToRegister)
            : null;
        const oldSocket = takenOver ? io.sockets.sockets.get(takenOver.socketId) : undefined;
        // A takeover keeps the nickname of the record.
        const wantedNickname = takenOver ? takenOver.nickname : nickname;
        const finalNickname = clientsService.uniqueNickname(wantedNickname, clientIdToRegister);
        if (finalNickname !== wantedNickname) {
            log.warn(`Nickname "${wantedNickname}" già in uso. Nuovo nickname: ${finalNickname}`);
        }

        const clientCurrentState = clientsService.registerClient(clientIdToRegister, socket.id, finalNickname);
        if (!clientCurrentState) {
            log.warn(`registerClient rifiutato per ${socket.id}: registro client pieno (MAX_CLIENTS=${config.maxClients})`);
            // Closed by the server, so the screen shows "Disconnesso" instead of
            // waiting forever (Socket.IO does not reconnect by itself after this).
            socket.disconnect(true);
            return;
        }
        clientsService.setClientSecret(clientIdToRegister, clientSecret);
        socket.data.clientId = clientIdToRegister;
        // Without ADMIN_TOKEN every socket starts in the room; a screen can
        // still send commands, it only stops receiving the list.
        socket.leave(security.ADMIN_ROOM);
        // Closed only after the record moved, so its `disconnect` finds nothing.
        // A transport close (not `disconnect(true)`) lets a page that is just
        // slow reconnect by itself.
        if (oldSocket) {
            log.warn(`Client ${clientIdToRegister}: il socket ${oldSocket.id} non risponde, sostituito da ${socket.id}`);
            oldSocket.conn.close(true);
        }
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
            clientVideoStatus: clientCurrentState.clientVideoStatus,
            extraWindow
        });
        // After `updateState`: `extraWindow` tells the page where to save it.
        if (finalNickname !== nickname) socket.emit('nicknameUpdated', finalNickname);
        log.info(`Inviato stato iniziale a ${clientIdToRegister} (${finalNickname}). Video: ${clientCurrentState.currentVideoFilename || 'Nessuno'}`);
    }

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
