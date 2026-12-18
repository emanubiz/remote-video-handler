const fs = require('fs');
const os = require('os');
const https = require('https');
const selfsigned = require('selfsigned');
const config = require('./config');
const app = require('./app');
const initializeSocketIO = require('./sockets');
const log = require('./utils/logger').createLogger('SERVER');

// Generates a self-signed certificate if the configured key/cert are missing.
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

// LAN IPv4 addresses, to print URLs reachable from phones and other screens.
function lanAddresses() {
    return Object.values(os.networkInterfaces())
        .flat()
        .filter(iface => iface && iface.family === 'IPv4' && !iface.internal)
        .map(iface => iface.address);
}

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
