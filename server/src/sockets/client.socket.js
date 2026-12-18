const clientsService = require('../services/clients.service');
const videosService = require('../services/videos.service');
const protocol = require('../protocol');
const log = require('../utils/logger').createLogger('SOCKET');

// Wraps a handler so that an exception can never crash the process:
// in Socket.IO a throw inside a listener becomes an uncaught exception.
const safe = (event, socket, handler) => (...args) => {
    try {
        handler(...args);
    } catch (err) {
        log.error(`Errore nell'handler "${event}" (socket ${socket.id}):`, err);
    }
};

const broadcastClientList = (io) => {
    io.emit('clientListUpdate', clientsService.getClientsListForApi());
};

module.exports = (io, socket) => {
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

    socket.on('requestAdminStateSync', safe('requestAdminStateSync', socket, () => {
        log.debug(`Richiesta di sync dal socket ${socket.id}`);
        socket.emit('clientListUpdate', clientsService.getClientsListForApi());
    }));

    socket.on('requestVideoList', safe('requestVideoList', socket, () => {
        log.debug(`Richiesta lista video dal socket ${socket.id}`);
        socket.emit('videoListUpdate', videosService.listVideosSync());
    }));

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

    socket.on('disconnect', safe('disconnect', socket, () => {
        const disconnectedClient = clientsService.disconnectClient(socket.id);
        if (disconnectedClient) {
            log.info(`Client disconnesso: ${disconnectedClient.clientId}`);
            broadcastClientList(io);
        }
    }));
};
