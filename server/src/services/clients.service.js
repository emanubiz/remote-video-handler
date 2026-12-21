/**
 * @file In-memory registry of the clients (screens) and the logic that
 * applies admin commands to their state.
 *
 * The server is the source of truth for what each client *should* show
 * (video, opacity, play/pause). Clients report back what they *actually*
 * do with `clientStatusUpdate`. State lives only in memory: it is lost when
 * the server restarts (see `docs/BACKLOG.md`, Sprint G).
 *
 * @module services/clients
 */

const crypto = require('crypto');
const config = require('../config');
const videosService = require('./videos.service');
const { STATUS, TARGET_ALL, VIDEO_CHANGE_COMMANDS } = require('../protocol');
const log = require('../utils/logger').createLogger('SERVICE');

/** @typedef {import('../protocol').ClientState} ClientState */
/** @typedef {import('../protocol').ClientStatusUpdate} ClientStatusUpdate */
/** @typedef {import('../protocol').AdminCommandName} AdminCommandName */

/**
 * Client registry, keyed by clientId. Disconnected clients are kept so that
 * a device that comes back gets its previous id and state.
 *
 * A `Map`, not a plain object: ids come from the network, and on a plain
 * object keys such as `__proto__` or `constructor` resolve to
 * `Object.prototype` members (prototype pollution).
 *
 * @type {Map<string, ClientState>}
 */
const clients = new Map();

/**
 * When each disconnected client left (clientId -> timestamp), to decide
 * which record to forget first when the registry is full.
 *
 * @type {Map<string, number>}
 */
const disconnectedAt = new Map();

/**
 * SHA-256 of each screen's secret (clientId -> digest). Kept apart from
 * {@link ClientState}, which is sent to the admins.
 *
 * @type {Map<string, Buffer>}
 */
const secretHashes = new Map();

/**
 * @param {string} secret
 * @returns {Buffer} SHA-256 digest of the secret.
 */
const hashSecret = (secret) => crypto.createHash('sha256').update(secret).digest();

/**
 * @param {string} clientId
 * @returns {boolean} `true` if the client is protected by a secret.
 */
const hasClientSecret = (clientId) => secretHashes.has(clientId);

/**
 * @param {string} clientId
 * @param {string|null} secret - Secret presented by the screen.
 * @returns {boolean} `true` if it is the secret stored for the client.
 */
const matchesClientSecret = (clientId, secret) => {
    const stored = secretHashes.get(clientId);
    return Boolean(stored && secret) && crypto.timingSafeEqual(stored, hashSecret(secret));
};

/**
 * Protects a known client with a secret. A secret already stored is never
 * replaced.
 *
 * @param {string} clientId
 * @param {string|null} secret - Nothing is stored if `null`.
 * @returns {void}
 */
const setClientSecret = (clientId, secret) => {
    if (!secret || !clients.has(clientId) || secretHashes.has(clientId)) return;
    secretHashes.set(clientId, hashSecret(secret));
};

/**
 * First video in alphabetical order, used as the default for new clients.
 *
 * @returns {{ id: string|null, filename: string|null }} Nulls if there are no videos.
 */
const getFirstVideoDetails = () => {
    const videos = videosService.listVideosSync();
    if (videos.length > 0) {
        return { id: videos[0].id, filename: videos[0].filename };
    }
    return { id: null, filename: null };
};

/**
 * @param {string} clientId
 * @returns {ClientState|undefined} The client, if known.
 */
const getClientById = (clientId) => clients.get(clientId);

/**
 * Every known client, connected or not, in registration order.
 *
 * @returns {ClientState[]} Live objects: don't mutate them outside this module.
 */
const getClientsListForApi = () => [...clients.values()];

/**
 * @param {string} nickname
 * @returns {ClientState|undefined} The connected client with that nickname, or
 *   the first disconnected one if none is currently connected.
 */
const getClientByNickname = (nickname) => {
    const all = getClientsListForApi();
    return all.find(client => client.nickname === nickname && client.status === STATUS.CONNECTED)
        || all.find(client => client.nickname === nickname);
};

/**
 * Makes room for one more record when the registry is full (`MAX_CLIENTS`):
 * the oldest disconnected client is forgotten. Without a limit any device
 * could grow the registry (and every `clientListUpdate`) without bound.
 *
 * @returns {boolean} `false` if the registry is full of connected clients.
 */
const makeRoomForNewClient = () => {
    if (!config.maxClients || clients.size < config.maxClients) return true;
    let oldestId = null;
    let oldestTime = Infinity;
    for (const [clientId, client] of clients) {
        if (client.status === STATUS.CONNECTED) continue;
        const time = disconnectedAt.get(clientId) || 0;
        if (time < oldestTime) {
            oldestTime = time;
            oldestId = clientId;
        }
    }
    if (oldestId === null) return false;
    clients.delete(oldestId);
    disconnectedAt.delete(oldestId);
    secretHashes.delete(oldestId);
    log.warn(`Registro client pieno (${config.maxClients}): rimosso il client disconnesso da più tempo (${oldestId})`);
    return true;
};

/**
 * Registers a new client or re-attaches a known one to a new socket.
 *
 * New clients start paused on the first available video with opacity 1.
 * Known clients keep their video/opacity; they get the first video only if
 * they had none.
 *
 * @param {string} clientId - Id to register (already validated / generated).
 * @param {string} socketId - Socket.IO id of the connection.
 * @param {string} nickname - Final nickname (already de-duplicated).
 * @returns {ClientState|null} The stored state, or `null` if the client is
 *   new and the registry is full of connected clients (`MAX_CLIENTS`).
 */
const registerClient = (clientId, socketId, nickname) => {
    const { id: firstVideoId, filename: firstVideoFilename } = getFirstVideoDetails();
    const known = clients.get(clientId);

    if (!known) {
        if (!makeRoomForNewClient()) return null;
        clients.set(clientId, {
            clientId,
            socketId,
            nickname,
            status: STATUS.CONNECTED,
            currentVideoId: firstVideoId,
            currentVideoFilename: firstVideoFilename,
            opacity: 1,
            clientVideoStatus: 'paused',
            videoDownloadStatus: 'pending',
            downloadProgress: { cachedCount: 0, totalCount: 0 }
        });
        log.info(`Client registrato (nuovo): ${clientId} con nickname ${nickname}`);
    } else {
        // Known client (possibly disconnected before): reattach it to the new socket.
        log.info(`Client riconnesso: ${clientId} con nickname ${nickname}`);
        disconnectedAt.delete(clientId);
        known.socketId = socketId;
        known.status = STATUS.CONNECTED;
        known.nickname = nickname;

        // Give it a video if it had none and one is now available.
        if (!known.currentVideoId && firstVideoId) {
            known.currentVideoId = firstVideoId;
            known.currentVideoFilename = firstVideoFilename;
        }
    }
    return clients.get(clientId);
};

/**
 * Merges a status report into a client's state. Unknown clients are ignored.
 * A nickname already used by another connected client is not applied (the
 * rest of the report is), so a screen can't take over another screen's name
 * and the commands addressed to it.
 *
 * @param {string} clientId
 * @param {ClientStatusUpdate} statusUpdate - Must already be sanitised with
 *   {@link module:protocol.sanitizeStatusUpdate}.
 * @returns {void}
 */
const updateClientStatus = (clientId, statusUpdate) => {
    const client = clients.get(clientId);
    if (!client) return;
    const update = { ...statusUpdate };
    if (update.nickname !== undefined && update.nickname !== client.nickname && isNicknameInUse(update.nickname)) {
        log.warn(`Client ${clientId}: nickname "${update.nickname}" già in uso, cambio ignorato`);
        delete update.nickname;
    }
    Object.assign(client, update);
};

/**
 * Applies an admin command to the target client(s) and returns those that
 * must be notified.
 *
 * - `play` / `pause` / `setOpacity` apply to connected clients only.
 * - `changeVideo` / `changeVideoAndPlay` are stored for disconnected clients
 *   too, so they show the right video when they come back.
 * - The video is looked up in the real video list: an unknown id (or a path
 *   such as `../x`) leaves the client's video unchanged.
 *
 * @param {string} targetClientId - A clientId, a nickname, or `'all'`.
 * @param {AdminCommandName} command - Already validated command.
 * @param {string|null} videoId - Video id or file name, for video changes.
 * @param {number|null} opacity - 0..1, for `setOpacity`.
 * @returns {ClientState[]} Clients whose state was updated (may include
 *   disconnected ones, which the caller can't reach).
 * @example
 * handleAdminCommand('all', 'changeVideoAndPlay', 'intro.mp4', null);
 * handleAdminCommand('Schermo 1', 'setOpacity', null, 0.5);
 */
const handleAdminCommand = (targetClientId, command, videoId, opacity) => {
    const clientsToUpdate = [];

    const isVideoChange = VIDEO_CHANGE_COMMANDS.includes(command);
    const videoToPlay = isVideoChange
        ? videosService.findVideo(videosService.listVideosSync(), videoId)
        : undefined;

    if (isVideoChange && !videoToPlay) {
        log.warn(`Video "${videoId}" non trovato: comando "${command}" ignorato`);
        return clientsToUpdate;
    }

    /** @param {ClientState} client */
    const applyCommandToClient = (client) => {
        // Commands apply to connected clients. Video changes are also stored
        // for disconnected clients, so they get the right video on reconnect.
        if (client.status !== STATUS.CONNECTED && !isVideoChange) {
            log.debug(`Saltato comando per client disconnesso "${client.clientId}" (comando: ${command})`);
            return;
        }

        if (isVideoChange && videoToPlay) {
            client.currentVideoId = videoToPlay.id;
            client.currentVideoFilename = videoToPlay.filename;
            client.clientVideoStatus = command === 'changeVideoAndPlay' ? 'playing' : 'paused';
        }
        if (command === 'setOpacity') {
            client.opacity = opacity;
        }
        if (command === 'play') {
            client.clientVideoStatus = 'playing';
        }
        if (command === 'pause') {
            client.clientVideoStatus = 'paused';
        }
        clientsToUpdate.push(client);
    };

    if (targetClientId === TARGET_ALL) {
        clients.forEach(applyCommandToClient);
    } else {
        const targetClient = clients.get(targetClientId) || getClientByNickname(targetClientId);
        if (targetClient) {
            applyCommandToClient(targetClient);
        } else {
            log.warn(`Target "${targetClientId}" non trovato (comando: ${command})`);
        }
    }

    return clientsToUpdate;
};

/**
 * Marks the client bound to a socket as disconnected and unbinds the socket.
 * The client record is kept.
 *
 * @param {string} socketId - Id of the socket that closed.
 * @returns {ClientState|undefined} The client, or `undefined` if the socket
 *   wasn't a registered client (e.g. the admin or the OSC bridge).
 */
const disconnectClient = (socketId) => {
    const disconnectedClient = getClientsListForApi().find(client => client.socketId === socketId);
    if (disconnectedClient) {
        disconnectedClient.status = STATUS.DISCONNECTED;
        disconnectedAt.set(disconnectedClient.clientId, Date.now());
        // Drop the socket binding but keep the client record.
        disconnectedClient.socketId = null;
    }
    return disconnectedClient;
};

/**
 * @param {string} clientId
 * @returns {boolean} `true` if a connected client already uses this id.
 */
const isClientIdAlreadyConnected = (clientId) => {
    const client = clients.get(clientId);
    return Boolean(client && client.status === STATUS.CONNECTED);
};

/**
 * @param {string} nickname
 * @param {string} [exceptClientId] - Record to ignore (the one being reattached).
 * @returns {boolean} `true` if a connected client already uses this nickname.
 */
function isNicknameInUse(nickname, exceptClientId) {
    return getClientsListForApi().some(client => client.clientId !== exceptClientId
        && client.nickname === nickname && client.status === STATUS.CONNECTED);
}

module.exports = {
    getClientById,
    getClientByNickname,
    getClientsListForApi,
    registerClient,
    updateClientStatus,
    handleAdminCommand,
    disconnectClient,
    isClientIdAlreadyConnected,
    isNicknameInUse,
    hasClientSecret,
    matchesClientSecret,
    setClientSecret,
};
