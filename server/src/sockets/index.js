/**
 * @file Socket.IO setup: creates the server on top of the HTTPS server and
 * registers the handlers for every connection (clients, admin and OSC bridge
 * all use the same namespace).
 *
 * @module sockets
 */

const { Server } = require('socket.io');
const registerClientHandlers = require('./client.socket');
const log = require('../utils/logger').createLogger('SOCKET');

/**
 * Attaches Socket.IO to an HTTP(S) server.
 *
 * @param {import('https').Server} httpServer - The server created in `server.js`.
 * @returns {import('socket.io').Server} The Socket.IO server.
 */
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
