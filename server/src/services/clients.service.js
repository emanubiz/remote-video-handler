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
 * @type {Record<string, ClientState>}
 */
const clients = {};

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
const getClientById = (clientId) => clients[clientId];

/**
 * Every known client, connected or not, in registration order.
 *
 * @returns {ClientState[]} Live objects: don't mutate them outside this module.
 */
const getClientsListForApi = () => Object.values(clients);

/**
 * @param {string} nickname
 * @returns {ClientState|undefined} The first client with that nickname, connected or not.
 */
const getClientByNickname = (nickname) => {
    return Object.values(clients).find(client => client.nickname === nickname);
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
 * @returns {ClientState} The stored state.
 */
const registerClient = (clientId, socketId, nickname) => {
    const { id: firstVideoId, filename: firstVideoFilename } = getFirstVideoDetails();

    if (!clients[clientId]) {
        clients[clientId] = {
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
        };
        log.info(`Client registrato (nuovo): ${clientId} con nickname ${nickname}`);
    } else {
        // Known client (possibly disconnected before): reattach it to the new socket.
        log.info(`Client riconnesso: ${clientId} con nickname ${nickname}`);
        clients[clientId].socketId = socketId;
        clients[clientId].status = STATUS.CONNECTED;
        clients[clientId].nickname = nickname;

        // Give it a video if it had none and one is now available.
        if (!clients[clientId].currentVideoId && firstVideoId) {
            clients[clientId].currentVideoId = firstVideoId;
            clients[clientId].currentVideoFilename = firstVideoFilename;
        }
    }
    return clients[clientId];
};

/**
 * Merges a status report into a client's state. Unknown clients are ignored.
 *
 * @param {string} clientId
 * @param {ClientStatusUpdate} statusUpdate - Must already be sanitised with
 *   {@link module:protocol.sanitizeStatusUpdate}.
 * @returns {void}
 */
const updateClientStatus = (clientId, statusUpdate) => {
    if (clients[clientId]) {
        Object.assign(clients[clientId], statusUpdate);
    }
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
        log.warn(`Video "${videoId}" non trovato`);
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
        Object.values(clients).forEach(applyCommandToClient);
    } else {
        const targetClient = clients[targetClientId] || getClientByNickname(targetClientId);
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
    const disconnectedClient = Object.values(clients).find(client => client.socketId === socketId);
    if (disconnectedClient) {
        disconnectedClient.status = STATUS.DISCONNECTED;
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
    return Boolean(clients[clientId] && clients[clientId].status === STATUS.CONNECTED);
};

/**
 * @param {string} nickname
 * @returns {boolean} `true` if a connected client already uses this nickname.
 */
const isNicknameInUse = (nickname) => {
    return Object.values(clients).some(client => client.nickname === nickname && client.status === STATUS.CONNECTED);
};

module.exports = {
    clients,
    getClientById,
    getClientByNickname,
    getClientsListForApi,
    registerClient,
    updateClientStatus,
    handleAdminCommand,
    disconnectClient,
    isClientIdAlreadyConnected,
    isNicknameInUse,
};
