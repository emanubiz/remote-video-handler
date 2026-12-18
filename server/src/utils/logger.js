/**
 * @file Minimal leveled logger shared by the server and the OSC bridge.
 *
 * Output format: `<ISO timestamp> <LEVEL> [<SCOPE>] <message>`.
 * `debug` and `info` go to stdout, `warn` and `error` to stderr.
 * The threshold comes from `LOG_LEVEL` (debug | info | warn | error | silent).
 *
 * @module utils/logger
 * @example
 * const log = require('./utils/logger').createLogger('SERVER');
 * log.info('Server in ascolto sulla porta %d', 3000);
 * log.error('Errore durante l\'avvio:', err);
 */

const util = require('util');
const config = require('../config');

/** Numeric weight of each level; a message is printed if its weight >= the threshold. */
const LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40, silent: 100 });

const threshold = LEVELS[config.logLevel] ?? LEVELS.info;

/**
 * @typedef {object} Logger
 * @property {(...args: any[]) => void} debug - Verbose diagnostics (hidden by default).
 * @property {(...args: any[]) => void} info - Normal operational events.
 * @property {(...args: any[]) => void} warn - Unexpected but recoverable situations (invalid input, ...).
 * @property {(...args: any[]) => void} error - Failures that need attention.
 */

/**
 * Creates a logger that prefixes every line with a scope tag.
 *
 * Arguments are formatted like `console.log` (`util.format`), so `%s`/`%d`
 * placeholders and trailing objects work as usual.
 *
 * @param {string} scope - Short tag shown in brackets, e.g. `SERVER`, `BRIDGE`.
 * @returns {Logger} A logger bound to the scope.
 */
function createLogger(scope) {
    const write = (level, args) => {
        if (LEVELS[level] < threshold) return;
        const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${scope}] ${util.format(...args)}`;
        if (LEVELS[level] >= LEVELS.warn) {
            process.stderr.write(line + '\n');
        } else {
            process.stdout.write(line + '\n');
        }
    };
    return {
        debug: (...args) => write('debug', args),
        info: (...args) => write('info', args),
        warn: (...args) => write('warn', args),
        error: (...args) => write('error', args),
    };
}

module.exports = { createLogger, LEVELS };
