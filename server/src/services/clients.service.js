/**
 * @file In-memory registry of the clients (screens) and the logic that
 * applies admin commands to their state.
 *
 * The server is the source of truth for what each client *should* show
 * (video, opacity, play/pause). Clients report back what they *actually*
 * do with `clientStatusUpdate`. The registry lives in memory; it can be
 * exported and restored ({@link exportClients}, {@link restoreClients}) so
 * that `server.js` keeps it across restarts in `STATE_FILE`. This module does
 * no file I/O: it only reports changes to the listener set with
 * {@link setChangeListener}.
 *
 * @module services/clients
 */

const crypto = require('crypto');
const config = require('../config');
const videosService = require('./videos.service');
const { STATUS, TARGET_ALL, VIDEO_CHANGE_COMMANDS, MAX_LENGTH, truncate, validateStoredClient } = require('../protocol');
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
 * Clients that received at least one command. When the registry is full they
 * are forgotten last: the others have nothing to lose, and a device that
 * registers fake screens must not push out the real ones.
 *
 * @type {Set<string>}
 */
const assigned = new Set();

/** Called after anything that may have changed {@link exportClients}. */
let changed = () => {};

/**
 * @param {() => void} listener - Called often: it must be cheap.
 * @returns {void}
 */
const setChangeListener = (listener) => { changed = listener; };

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
    changed();
};

/** Download state of a screen that has not reported one yet. */
const initialDownloadState = () => ({
    videoDownloadStatus: 'pending',
    downloadProgress: { cachedCount: 0, totalCount: 0 }
});

/**
 * The part of the registry that survives a restart.
 *
 * @returns {import('../protocol').StoredClient[]} Copies, in registration
 *   order. They contain the secret hashes: for the state file only.
 */
const exportClients = () => [...clients.values()].map(client => ({
    clientId: client.clientId,
    nickname: client.nickname,
    currentVideoId: client.currentVideoId,
    currentVideoFilename: client.currentVideoFilename,
    opacity: client.opacity,
    clientVideoStatus: client.clientVideoStatus,
    disconnectedAt: disconnectedAt.get(client.clientId) ?? null,
    secretHash: secretHashes.get(client.clientId)?.toString('hex') ?? null,
    assigned: assigned.has(client.clientId),
}));

/**
 * Fills the registry with the records of the state file, all disconnected.
 * To be called once, before the server accepts connections.
 *
 * Invalid and duplicate records are skipped. Above `MAX_CLIENTS` the most
 * recently seen are kept. Videos are not checked here (the folder may not be
 * mounted yet): see {@link registerClient}.
 *
 * @param {unknown[]} records - Untrusted content of the file.
 * @param {number|null} savedAt - When the file was written (ms since epoch).
 * @returns {number} How many clients were restored.
 */
const restoreClients = (records, savedAt) => {
    const now = Date.now();
    const valid = new Map();
    const refused = [];
    records.forEach((record, index) => {
        const result = validateStoredClient(record);
        if (!result.ok) refused.push(`#${index}: ${result.error}`);
        else if (valid.has(result.value.clientId)) refused.push(`#${index}: duplicate clientId`);
        else valid.set(result.value.clientId, result.value);
    });
    if (refused.length > 0) {
        log.warn(`File di stato: ${refused.length} record scartati (${refused.slice(0, 5).join(', ')})`);
    }

    let kept = [...valid.values()];
    if (config.maxClients && kept.length > config.maxClients) {
        // `null` means connected when the server stopped: seen last of all.
        const lastSeen = record => record.disconnectedAt ?? Number.MAX_SAFE_INTEGER;
        const recent = new Set([...kept].sort((a, b) => lastSeen(b) - lastSeen(a)).slice(0, config.maxClients));
        log.warn(`File di stato: ${kept.length} client, ripristinati i ${config.maxClients} visti più di recente (MAX_CLIENTS)`);
        kept = kept.filter(record => recent.has(record));
    }

    kept.forEach(({ disconnectedAt: leftAt, secretHash, assigned: wasAssigned, ...record }) => {
        clients.set(record.clientId, {
            ...record,
            socketId: null,
            status: STATUS.DISCONNECTED,
            ...initialDownloadState()
        });
        // Same clock as `disconnectClient` (the eviction order depends on it).
        // A screen that was connected left when the server stopped, taken as
        // the time of the last write. Never in the future, should the clock
        // have been set back, or newer disconnections would be evicted first.
        disconnectedAt.set(record.clientId, Math.min(leftAt ?? savedAt ?? now, now));
        if (secretHash) secretHashes.set(record.clientId, Buffer.from(secretHash, 'hex'));
        if (wasAssigned) assigned.add(record.clientId);
    });
    return kept.length;
};

/**
 * Checks the video of a known client that comes back: the first one if it had
 * none, or, paused, if its own is no longer in the folder. Id and file name are
 * always taken from the same video: a screen may have reported only one of them.
 *
 * @param {ClientState} client - Updated in place.
 * @param {import('../protocol').VideoInfo[]} videos - The available videos;
 *   nothing changes if there are none.
 * @returns {void}
 */
const refreshClientVideo = (client, videos) => {
    if (videos.length === 0) return;
    const ownId = client.currentVideoId;
    const own = ownId ? videosService.findVideo(videos, ownId) : undefined;
    const video = own || videos[0];
    if (ownId && !own) {
        log.warn(`Client ${client.clientId}: il video "${ownId}" non esiste più, uso "${video.id}" in pausa`);
        client.clientVideoStatus = 'paused';
    }
    client.currentVideoId = video.id;
    client.currentVideoFilename = video.filename;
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
 *   the last one seen if none is connected: a screen that lost its id leaves
 *   an old record with the same nickname behind.
 */
const getClientByNickname = (nickname) => {
    const sameName = getClientsListForApi().filter(client => client.nickname === nickname);
    const lastSeen = client => disconnectedAt.get(client.clientId) ?? 0;
    return sameName.find(client => client.status === STATUS.CONNECTED)
        // The newest record if they were last seen at the same time.
        || sameName.reduce((last, client) => (last && lastSeen(last) > lastSeen(client) ? last : client), undefined);
};

/**
 * Makes room for one more record when the registry is full (`MAX_CLIENTS`):
 * the client disconnected for longest is forgotten, starting from those that
 * never received a command ({@link assigned}). Without a limit any device could
 * grow the registry (and every `clientListUpdate`) without bound.
 *
 * @returns {boolean} `false` if the registry is full of connected clients.
 */
const makeRoomForNewClient = () => {
    if (!config.maxClients || clients.size < config.maxClients) return true;
    const gone = [...clients.keys()].filter(clientId => clients.get(clientId).status !== STATUS.CONNECTED);
    if (gone.length === 0) return false;
    const unassigned = gone.filter(clientId => !assigned.has(clientId));
    const leftAt = clientId => disconnectedAt.get(clientId) || 0;
    const oldestId = (unassigned.length > 0 ? unassigned : gone)
        .reduce((oldest, clientId) => (leftAt(clientId) < leftAt(oldest) ? clientId : oldest));
    clients.delete(oldestId);
    disconnectedAt.delete(oldestId);
    secretHashes.delete(oldestId);
    assigned.delete(oldestId);
    log.warn(`Registro client pieno (${config.maxClients}): rimosso un client disconnesso (${oldestId})`);
    return true;
};

/**
 * Registers a new client or re-attaches a known one to a new socket.
 *
 * New clients start paused on the first available video with opacity 1.
 * Known clients keep their video/opacity; they get the first video if they
 * had none, or, paused, if theirs is no longer in the videos folder. An empty
 * (or unreadable) folder changes nothing.
 *
 * @param {string} clientId - Id to register (already validated / generated).
 * @param {string} socketId - Socket.IO id of the connection.
 * @param {string} nickname - Final nickname (already de-duplicated).
 * @returns {ClientState|null} The stored state, or `null` if the client is
 *   new and the registry is full of connected clients (`MAX_CLIENTS`).
 */
const registerClient = (clientId, socketId, nickname) => {
    const videos = videosService.listVideosSync();
    const firstVideo = videos[0];
    const known = clients.get(clientId);

    if (!known) {
        if (!makeRoomForNewClient()) return null;
        clients.set(clientId, {
            clientId,
            socketId,
            nickname,
            status: STATUS.CONNECTED,
            currentVideoId: firstVideo?.id ?? null,
            currentVideoFilename: firstVideo?.filename ?? null,
            opacity: 1,
            clientVideoStatus: 'paused',
            ...initialDownloadState()
        });
        log.info(`Client registrato (nuovo): ${clientId} con nickname ${nickname}`);
    } else {
        // Known client (possibly disconnected before): reattach it to the new socket.
        log.info(`Client riconnesso: ${clientId} con nickname ${nickname}`);
        disconnectedAt.delete(clientId);
        known.socketId = socketId;
        known.status = STATUS.CONNECTED;
        known.nickname = nickname;
        // It tries again, and reports again if it still does not work.
        if (known.error) known.error = null;
        refreshClientVideo(known, videos);
    }
    changed();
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
    // A video that plays has recovered from the last error.
    if (update.clientVideoStatus === 'playing' && client.error && update.error === undefined) update.error = null;
    Object.assign(client, update);
    changed();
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

        if (videoToPlay) {
            client.currentVideoId = videoToPlay.id;
            client.currentVideoFilename = videoToPlay.filename;
            client.clientVideoStatus = command === 'changeVideoAndPlay' ? 'playing' : 'paused';
            if (client.error) client.error = null;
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
        // Not a disconnected one reached by `all`: it may be a fake left behind.
        if (client.status === STATUS.CONNECTED || targetClientId !== TARGET_ALL) assigned.add(client.clientId);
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

    changed();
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
        changed();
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

/**
 * @param {string} nickname - Nickname wanted by a screen.
 * @param {string} clientId - Its id.
 * @returns {string} The same nickname, or with a random suffix (`-482`) if
 *   another connected client uses it. Never longer than a nickname can be.
 */
const uniqueNickname = (nickname, clientId) => {
    let candidate = nickname;
    // The range grows, so a free suffix is found however many are taken.
    for (let range = 1000; isNicknameInUse(candidate, clientId); range *= 2) {
        const suffix = `-${Math.floor(Math.random() * range)}`;
        candidate = `${truncate(nickname, MAX_LENGTH.nickname - suffix.length)}${suffix}`;
    }
    return candidate;
};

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
    uniqueNickname,
    hasClientSecret,
    matchesClientSecret,
    setClientSecret,
    setChangeListener,
    exportClients,
    restoreClients,
};
