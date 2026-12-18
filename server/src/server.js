/**
 * @file Server entry point (`npm run server`).
 *
 * Makes sure a TLS certificate exists (generating a self-signed one on first
 * start), creates the HTTPS server around the Express app, attaches
 * Socket.IO and starts listening. HTTPS is required because browsers only
 * allow fullscreen/autoplay-friendly PWA features on secure origins.
 *
 * @module server
 */

const fs = require('fs');
const os = require('os');
const https = require('https');
const selfsigned = require('selfsigned');
const config = require('./config');
const app = require('./app');
const initializeSocketIO = require('./sockets');
const log = require('./utils/logger').createLogger('SERVER');

/**
 * Generates a self-signed certificate (CN=localhost, 365 days, RSA 2048)
 * if the configured key or certificate file is missing.
 *
 * @returns {Promise<void>} Resolves once both files exist.
 * @throws {Error} If the certificate folder or files can't be written.
 */
async function ensureCertificate() {
    if (fs.existsSync(config.tlsKeyPath) && fs.existsSync(config.tlsCertPath)) {
        return;
    }
    log.info('Generazione di certificati SSL/TLS self-signed...');
    fs.mkdirSync(config.certDir, { recursive: true });
    const attrs = [{ name: 'commonName', value: 'localhost' }];
    const pems = await selfsigned.generate(attrs, { days: 365, keySize: 2048, algorithm: 'sha256' });
    fs.writeFileSync(config.tlsKeyPath, pems.private);
    fs.writeFileSync(config.tlsCertPath, pems.cert);
    log.info(`Certificati generati in ${config.certDir}`);
}

/**
 * Lists the non-internal IPv4 addresses of this machine, used to print the
 * URLs that phones and other screens on the LAN should open.
 *
 * @returns {string[]} e.g. `['192.168.1.19']`.
 */
function lanAddresses() {
    return Object.values(os.networkInterfaces())
        .flat()
        .filter(iface => iface && iface.family === 'IPv4' && !iface.internal)
        .map(iface => iface.address);
}

/**
 * Starts the HTTPS + Socket.IO server.
 *
 * @returns {Promise<{ server: import('https').Server, io: import('socket.io').Server }>}
 *   The running servers.
 * @throws {Error} If the certificate can't be created/read or the port can't
 *   be bound (e.g. `EADDRINUSE`).
 */
async function startServer() {
    await ensureCertificate();

    const server = https.createServer({
        key: fs.readFileSync(config.tlsKeyPath),
        cert: fs.readFileSync(config.tlsCertPath),
    }, app);

    const io = initializeSocketIO(server);

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, config.host, resolve);
    });

    log.info(`Server HTTPS in ascolto su ${config.host}:${config.port}`);
    log.info(`Dashboard Admin disponibile su https://localhost:${config.port}/admin`);
    log.info(`Client PWA disponibile su https://localhost:${config.port}/client`);
    const hosts = config.publicHost ? [config.publicHost] : lanAddresses();
    hosts.forEach(host => {
        log.info(`Client PWA in rete locale: https://${host}:${config.port}/client (accettare il warning del certificato)`);
    });

    return { server, io };
}

startServer().catch(err => {
    log.error('Errore durante l\'avvio del server:', err);
    process.exit(1);
});
