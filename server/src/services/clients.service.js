const videosService = require('./videos.service');
const { STATUS, TARGET_ALL, VIDEO_CHANGE_COMMANDS } = require('../protocol');
const log = require('../utils/logger').createLogger('SERVICE');

// In-memory client registry, keyed by clientId. Disconnected clients are kept
// so that a device that comes back gets its previous id and state.
const clients = {};

const getFirstVideoDetails = () => {
    const videos = videosService.listVideosSync();
    if (videos.length > 0) {
        return { id: videos[0].id, filename: videos[0].filename };
    }
    return { id: null, filename: null };
};

const getClientById = (clientId) => clients[clientId];

const getClientsListForApi = () => Object.values(clients);

const getClientByNickname = (nickname) => {
    return Object.values(clients).find(client => client.nickname === nickname);
};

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

// `statusUpdate` must already be sanitised (protocol.sanitizeStatusUpdate).
const updateClientStatus = (clientId, statusUpdate) => {
    if (clients[clientId]) {
        Object.assign(clients[clientId], statusUpdate);
    }
};

const handleAdminCommand = (targetClientId, command, videoId, opacity) => {
    const clientsToUpdate = [];

    const isVideoChange = VIDEO_CHANGE_COMMANDS.includes(command);
    const videoToPlay = isVideoChange
        ? videosService.findVideo(videosService.listVideosSync(), videoId)
        : undefined;

    if (isVideoChange && !videoToPlay) {
        log.warn(`Video "${videoId}" non trovato`);
    }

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

const disconnectClient = (socketId) => {
    const disconnectedClient = Object.values(clients).find(client => client.socketId === socketId);
    if (disconnectedClient) {
        disconnectedClient.status = STATUS.DISCONNECTED;
        // Drop the socket binding but keep the client record.
        disconnectedClient.socketId = null;
    }
    return disconnectedClient;
};

const isClientIdAlreadyConnected = (clientId) => {
    return Boolean(clients[clientId] && clients[clientId].status === STATUS.CONNECTED);
};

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
