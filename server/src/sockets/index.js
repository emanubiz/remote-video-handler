const { Server } = require('socket.io');
const registerClientHandlers = require('./client.socket');
const log = require('../utils/logger').createLogger('SOCKET');

module.exports = (httpServer) => {
    const io = new Server(httpServer, {
        cors: {
            origin: "*",
            methods: ["GET", "POST"]
        }
    });

    io.on('connection', (socket) => {
        log.debug(`Connessione Socket.IO: ${socket.id}`);

        registerClientHandlers(io, socket);

        socket.on('disconnect', (reason) => {
            log.debug(`Socket disconnesso: ${socket.id} (${reason})`);
        });
    });

    return io;
};
