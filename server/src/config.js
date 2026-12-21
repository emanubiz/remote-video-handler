/**
 * @file Central configuration for the server and the OSC bridge.
 *
 * Every value can be overridden with an environment variable; defaults
 * reproduce the historical hardcoded behaviour. A `.env` file in the current
 * working directory is loaded automatically when the running Node version
 * supports `process.loadEnvFile` (Node >= 20.12). Variables already set in
 * the environment always win over the file.
 *
 * See `docs/CONFIGURATION.md` and `.env.example` for the full list.
 *
 * @module config
 */

const fs = require('fs');
const path = require('path');

const ENV_FILE = path.resolve(process.cwd(), '.env');
if (typeof process.loadEnvFile === 'function' && fs.existsSync(ENV_FILE)) {
    process.loadEnvFile(ENV_FILE);
}

/** Absolute path of the `server/` folder. */
const SERVER_DIR = path.resolve(__dirname, '..');

/**
 * Reads a string variable.
 *
 * @param {string} name - Environment variable name.
 * @param {string} fallback - Value used when the variable is unset or empty.
 * @returns {string} The variable value or the fallback.
 */
function str(name, fallback) {
    const value = process.env[name];
    return value === undefined || value === '' ? fallback : value;
}

/**
 * Reads a TCP/UDP port number.
 *
 * @param {string} name - Environment variable name.
 * @param {number} fallback - Port used when the variable is unset or empty.
 * @returns {number} A port between 1 and 65535.
 * @throws {Error} If the variable is set but is not a valid port.
 */
function port(name, fallback) {
    const raw = str(name, String(fallback));
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
        throw new Error(`Invalid ${name}="${raw}": expected an integer port between 1 and 65535`);
    }
    return value;
}

/**
 * Resolves a path variable. Relative values are resolved against the
 * current working directory (like the historical `./cert`).
 *
 * @param {string} name - Environment variable name.
 * @param {string} fallback - Absolute or cwd-relative default path.
 * @returns {string} An absolute path.
 */
function dir(name, fallback) {
    return path.resolve(process.cwd(), str(name, fallback));
}

/**
 * Reads a non-negative integer (limits, where `0` means "no limit").
 *
 * @param {string} name - Environment variable name.
 * @param {number} fallback - Value used when the variable is unset or empty.
 * @returns {number} An integer >= 0.
 * @throws {Error} If the variable is set but is not a non-negative integer.
 */
function limit(name, fallback) {
    const raw = str(name, String(fallback));
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) {
        throw new Error(`Invalid ${name}="${raw}": expected an integer >= 0 (0 = no limit)`);
    }
    return value;
}

/**
 * Reads a comma-separated list.
 *
 * @param {string} name - Environment variable name.
 * @returns {string[]} Trimmed, non-empty items (empty array when unset).
 */
function list(name) {
    return str(name, '').split(',').map(item => item.trim()).filter(Boolean);
}

const PORT = port('PORT', 3000);
const CERT_DIR = dir('CERT_DIR', './cert');
const STATIC_DIR = dir('STATIC_DIR', path.join(SERVER_DIR, 'static'));

/**
 * Resolved configuration. Frozen: read it, don't mutate it.
 *
 * @type {Readonly<{
 *   port: number,
 *   host: string,
 *   publicHost: string,
 *   logLevel: string,
 *   adminToken: string,
 *   allowedOrigins: string[],
 *   maxClients: number,
 *   maxConnectionsPerIp: number,
 *   clientEventRate: number,
 *   adminEventRate: number,
 *   certDir: string,
 *   tlsKeyPath: string,
 *   tlsCertPath: string,
 *   staticDir: string,
 *   videosDir: string,
 *   adminBuildDir: string,
 *   clientBuildDir: string,
 *   stateFile: string,
 *   oscListenHost: string,
 *   oscListenPort: number,
 *   bridgeServerUrl: string,
 *   bridgeCaPath: string,
 *   oscAllowedSources: string[],
 *   oscSenderHost: string,
 *   oscSenderPort: number
 * }>}
 */
const config = Object.freeze({
    // HTTPS / Socket.IO server
    port: PORT,
    host: str('HOST', '0.0.0.0'),
    publicHost: str('PUBLIC_HOST', ''),
    logLevel: str('LOG_LEVEL', 'info').toLowerCase(),

    // Security (all optional: see docs/CONFIGURATION.md#security)
    // Shared secret for the admin dashboard and the OSC bridge. Empty = no
    // authentication (anyone who reaches the server can control the screens).
    adminToken: str('ADMIN_TOKEN', ''),
    // Extra browser origins allowed to call the API / Socket.IO, besides the
    // server's own origin and loopback origins. `*` allows every origin.
    allowedOrigins: list('ALLOWED_ORIGINS'),
    // Maximum number of client records kept in memory (0 = no limit).
    maxClients: limit('MAX_CLIENTS', 500),
    // Maximum simultaneous Socket.IO connections from one IP (0 = no limit).
    maxConnectionsPerIp: limit('MAX_CONNECTIONS_PER_IP', 50),
    // Events per second accepted from one screen socket (0 = no limit).
    clientEventRate: limit('CLIENT_EVENT_RATE', 50),
    // Admin events per second accepted from one admin socket (0 = no limit).
    adminEventRate: limit('ADMIN_EVENT_RATE', 500),

    // TLS
    certDir: CERT_DIR,
    tlsKeyPath: dir('TLS_KEY_PATH', path.join(CERT_DIR, 'server.key')),
    tlsCertPath: dir('TLS_CERT_PATH', path.join(CERT_DIR, 'server.crt')),

    // Static content
    staticDir: STATIC_DIR,
    videosDir: dir('VIDEOS_DIR', path.join(STATIC_DIR, 'videos')),
    adminBuildDir: path.join(STATIC_DIR, 'admin-frontend'),
    clientBuildDir: path.join(STATIC_DIR, 'client-webapp'),

    // Where the screen assignments are saved across restarts. Unlike the other
    // variables, set but empty is not "use the default": it disables saving.
    stateFile: process.env.STATE_FILE === '' ? '' : dir('STATE_FILE', './data/state.json'),

    // OSC bridge
    oscListenHost: str('OSC_LISTEN_HOST', '0.0.0.0'),
    oscListenPort: port('OSC_LISTEN_PORT', 9000),
    bridgeServerUrl: str('BRIDGE_SERVER_URL', `https://localhost:${PORT}`),
    // Certificate the bridge trusts (empty = the server certificate, TLS_CERT_PATH).
    bridgeCaPath: str('BRIDGE_CA_PATH', '') ? dir('BRIDGE_CA_PATH', '') : '',
    // Source IPs allowed to send OSC (empty = any source).
    oscAllowedSources: list('OSC_ALLOWED_SOURCES'),

    // OSC test sender (server/scripts/osc-sender.js)
    oscSenderHost: str('OSC_SENDER_HOST', '127.0.0.1'),
    oscSenderPort: port('OSC_SENDER_PORT', port('OSC_LISTEN_PORT', 9000)),
});

module.exports = config;
