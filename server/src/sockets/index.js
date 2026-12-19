/**
 * @file Socket.IO setup: creates the server on top of the HTTPS server and
 * registers the handlers for every connection (clients, admin and OSC bridge
 * all use the same namespace).
 *
 * Connection-level protections (see `docs/CONFIGURATION.md#security`):
 * - browser pages from foreign origins are refused on every request
 *   (handshake, long-polling, WebSocket upgrade, which CORS alone does not
 *   cover) and JSONP polling is disabled;
 * - incoming messages are capped at 100 kB (the protocol needs far less);
 * - at most `MAX_CONNECTIONS_PER_IP` simultaneous connections per address;
 * - with `ADMIN_TOKEN` set, a peer becomes an admin only by presenting the
 *   token in the handshake (`auth: { role: 'admin', token }`); admins join
 *   the `admins` room, the only one that receives the client list.
 *
 * @module sockets
 */

const { Server } = require('socket.io');
const config = require('../config');
const security = require('../security');
const registerClientHandlers = require('./client.socket');
const log = require('../utils/logger').createLogger('SOCKET');

/**
 * Builds the error passed to a rejected handshake. The client receives
 * `connect_error` with `err.message === code` and `err.data.code === code`.
 *
 * @param {string} code - e.g. `ADMIN_AUTH_REQUIRED`.
 * @returns {Error}
 */
function handshakeError(code) {
    const err = new Error(code);
    err.data = { code };
    return err;
}

/**
 * Attaches Socket.IO to an HTTP(S) server.
 *
 * @param {import('https').Server} httpServer - The server created in `server.js`.
 * @returns {import('socket.io').Server} The Socket.IO server.
 */
module.exports = (httpServer) => {
    const io = new Server(httpServer, {
        // CORS headers (long-polling) only for allowed origins; the requests
        // themselves are filtered by the engine middleware below.
        cors: security.corsDelegate,
        // Largest message accepted from a peer (default: 1 MB).
        maxHttpBufferSize: 1e5,
        // The frontends bundle their own client: don't serve /socket.io/socket.io.js.
        serveClient: false,
    });

    const mayLog = security.createLogThrottle();

    // Runs on every Engine.IO request and on WebSocket upgrades. `allowRequest`
    // would not be enough: it is consulted for the handshake only, so a peer
    // holding a session id could continue from any origin.
    io.engine.use((req, res, next) => {
        if (security.isSocketRequestAllowed(req)) return next();
        const ip = req.socket.remoteAddress || 'unknown';
        if (mayLog(`origin:${ip}`)) {
            log.warn(`Connessione rifiutata: origine non consentita "${req.headers.origin || '(nessuna, richiesta cross-site o JSONP)'}" (${ip})`);
        }
        return next(new Error('origin not allowed'));
    });

    /** Open connections per remote address. @type {Map<string, number>} */
    const connectionsPerIp = new Map();

    io.use((socket, next) => {
        const ip = socket.handshake.address;

        if (config.maxConnectionsPerIp && (connectionsPerIp.get(ip) || 0) >= config.maxConnectionsPerIp) {
            if (mayLog(`cap:${ip}`)) {
                log.warn(`Connessione rifiutata: troppe connessioni da ${ip} (max ${config.maxConnectionsPerIp})`);
            }
            return next(handshakeError('TOO_MANY_CONNECTIONS'));
        }

        // Admin role: everyone when authentication is off (historical
        // behaviour), otherwise only peers that present the token.
        const auth = socket.handshake.auth || {};
        const wantsAdmin = auth.role === 'admin' || auth.token !== undefined;
        if (!security.adminAuthEnabled) {
            socket.data.isAdmin = true;
        } else if (!wantsAdmin) {
            socket.data.isAdmin = false; // a screen
        } else {
            const result = security.checkAdminToken(auth.token, ip);
            if (result !== 'ok') {
                return next(handshakeError(`ADMIN_AUTH_${result.toUpperCase()}`));
            }
            socket.data.isAdmin = true;
        }
        return next();
    });

    io.on('connection', (socket) => {
        // Counted here, not in the middleware: only from this point on is the
        // 'disconnect' event guaranteed, so the counter can't leak.
        const ip = socket.handshake.address;
        connectionsPerIp.set(ip, (connectionsPerIp.get(ip) || 0) + 1);
        socket.once('disconnect', () => {
            const left = (connectionsPerIp.get(ip) || 1) - 1;
            if (left > 0) connectionsPerIp.set(ip, left); else connectionsPerIp.delete(ip);
        });

        log.debug(`Connessione Socket.IO: ${socket.id}${security.adminAuthEnabled && socket.data.isAdmin ? ' (admin)' : ''}`);

        if (socket.data.isAdmin) socket.join(security.ADMIN_ROOM);

        registerClientHandlers(io, socket);

        socket.on('disconnect', (reason) => {
            log.debug(`Socket disconnesso: ${socket.id} (${reason})`);
        });
    });

    return io;
};
