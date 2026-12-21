/**
 * @file Helpers of the unit tests: load a server module in-process with a
 * chosen environment, from an empty temp folder.
 *
 * `config.js` reads the environment (and `./.env`) when it is first required,
 * so every load clears the `require` cache of `server/src` and every test file
 * works from its own empty folder: the developer's `.env` is never read.
 */

const { after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SRC = path.resolve(__dirname, '..', '..', 'src');

/** Every variable `config.js` reads. */
const CONFIG_VARS = Object.freeze([
    'PORT', 'HOST', 'PUBLIC_HOST', 'LOG_LEVEL', 'ADMIN_TOKEN', 'ALLOWED_ORIGINS', 'MAX_CLIENTS',
    'MAX_CONNECTIONS_PER_IP', 'CLIENT_EVENT_RATE', 'ADMIN_EVENT_RATE', 'CERT_DIR', 'TLS_KEY_PATH', 'TLS_CERT_PATH',
    'STATIC_DIR', 'VIDEOS_DIR', 'STATE_FILE', 'OSC_LISTEN_HOST', 'OSC_LISTEN_PORT', 'OSC_ALLOWED_SOURCES',
    'BRIDGE_SERVER_URL', 'BRIDGE_CA_PATH', 'OSC_SENDER_HOST', 'OSC_SENDER_PORT',
]);

/**
 * Moves the test process into a new temp folder, removed when the file ends.
 * Call it before the first {@link load}.
 *
 * @returns {string} The folder, as `process.cwd()` reports it.
 */
function useTempCwd() {
    const previous = process.cwd();
    process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'rvh-unit-')));
    const dir = process.cwd();
    after(() => {
        process.chdir(previous);
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return dir;
}

/**
 * Requires a module of `server/src` afresh.
 *
 * @param {string} modulePath - Relative to `server/src`.
 * @param {Record<string, string>} [env] - The only configuration variables set.
 */
function load(modulePath, env = {}) {
    for (const name of CONFIG_VARS) delete process.env[name];
    Object.assign(process.env, env);
    for (const key of Object.keys(require.cache)) {
        if (key.startsWith(SRC + path.sep)) delete require.cache[key];
    }
    return require(path.join(SRC, modulePath));
}

module.exports = { CONFIG_VARS, useTempCwd, load };
