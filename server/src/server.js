/**
 * @file Server entry point (`npm run server`).
 *
 * Makes sure a TLS certificate exists (generating a self-signed one on first
 * start), creates the HTTPS server around the Express app, attaches
 * Socket.IO and starts listening. HTTPS is required because browsers only
 * allow fullscreen/autoplay-friendly PWA features on secure origins.
 *
 * Before listening it restores the screen assignments from `STATE_FILE`, then
 * keeps that file up to date and writes pending changes on SIGINT / SIGTERM.
 *
 * @module server
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const selfsigned = require('selfsigned');
const config = require('./config');
const app = require('./app');
const initializeSocketIO = require('./sockets');
const security = require('./security');
const clientsService = require('./services/clients.service');
const stateStore = require('./services/state.store');
const log = require('./utils/logger').createLogger('SERVER');

/** Longest wait for the last write before exiting anyway. */
const FLUSH_TIMEOUT_MS = 3000;

/** Exit code Windows gives a process ended by Ctrl+C (`STATUS_CONTROL_C_EXIT`). */
const WINDOWS_CTRL_C_EXIT = 0xC000013A | 0;

/**
 * Resolves symbolic links, also for a path that doesn't exist (yet).
 *
 * @param {string} target - Absolute path.
 * @returns {string}
 */
function realPath(target) {
    try {
        return fs.realpathSync.native(target);
    } catch {
        const parent = path.dirname(target);
        return parent === target ? target : path.join(realPath(parent), path.basename(target));
    }
}

/**
 * @param {string} file - Absolute path.
 * @param {string} folder - Absolute path.
 * @returns {boolean} `true` if the file is inside the folder.
 */
function isInside(file, folder) {
    const relative = path.relative(folder, file);
    return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * Refuses a `STATE_FILE` inside a folder whose content is served over HTTP:
 * the file holds client ids and secret hashes.
 *
 * @returns {void}
 * @throws {Error} If it is inside `STATIC_DIR` or `VIDEOS_DIR`.
 */
function assertStateFileNotServed() {
    for (const [name, folder] of [['STATIC_DIR', config.staticDir], ['VIDEOS_DIR', config.videosDir]]) {
        if (isInside(config.stateFile, folder) || isInside(realPath(config.stateFile), realPath(folder))) {
            throw new Error(`STATE_FILE (${config.stateFile}) è dentro ${name} (${folder}), servita via HTTP: spostarlo altrove`);
        }
    }
}

/**
 * Ends the process the way the signal would have without a handler.
 *
 * @param {'SIGINT'|'SIGTERM'} signal - Its handler must already be removed.
 * @returns {void}
 */
function exitBySignal(signal) {
    // Windows delivers only Ctrl+C, and can't re-raise it.
    if (process.platform === 'win32') process.exit(WINDOWS_CTRL_C_EXIT);
    process.kill(process.pid, signal);
    // The kernel ignores the signal if this is PID 1 of a container.
    setTimeout(() => process.exit(128 + os.constants.signals[signal]), 500);
}

/**
 * Restores the saved clients and starts saving changes. Does nothing when
 * `STATE_FILE` is empty.
 *
 * @returns {Promise<void>}
 * @throws {Error} If `STATE_FILE` is in a folder served over HTTP.
 */
async function startPersistence() {
    if (!config.stateFile) {
        log.info('Persistenza dello stato disattivata (STATE_FILE vuoto).');
        return;
    }
    assertStateFileNotServed();
    const { clients, savedAt, writable } = await stateStore.load(config.stateFile);
    if (clients) {
        const count = clientsService.restoreClients(clients, savedAt);
        log.info(`Stato ripristinato da ${config.stateFile}: ${count} client`);
    }
    if (!writable) return;

    const writer = stateStore.createWriter(config.stateFile, clientsService.exportClients);
    clientsService.setChangeListener(writer.schedule);
    for (const signal of ['SIGINT', 'SIGTERM']) {
        // `once`: a second signal ends the process at once.
        process.once(signal, async () => {
            const timeout = new Promise(resolve => setTimeout(resolve, FLUSH_TIMEOUT_MS).unref());
            await Promise.race([writer.flush(), timeout]);
            exitBySignal(signal);
        });
    }
}

/**
 * Generates a self-signed certificate (CN=localhost, 365 days, RSA 2048)
 * if the configured key or certificate file is missing. The private key is
 * written with mode `0600`.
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
    // Private key readable by the owner only (no effect on Windows).
    fs.writeFileSync(config.tlsKeyPath, pems.private, { mode: 0o600 });
    try {
        // `mode` only applies when the file is created: also cover a key file
        // that already existed and is being overwritten.
        fs.chmodSync(config.tlsKeyPath, 0o600);
    } catch (err) {
        log.warn(`Impossibile restringere i permessi di ${config.tlsKeyPath}: ${err.message}`);
    }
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
 * @throws {Error} If the certificate can't be created/read, the port can't
 *   be bound (e.g. `EADDRINUSE`) or `STATE_FILE` would be served over HTTP.
 */
async function startServer() {
    await startPersistence();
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
    security.logStartupSummary();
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
