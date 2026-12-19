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
 * log.info(`Server in ascolto sulla porta ${port}`);
 * log.error('Errore durante l\'avvio:', err);
 */

const util = require('util');
const config = require('../config');

/** Numeric weight of each level; a message is printed if its weight >= the threshold. */
const LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40, silent: 100 });

const threshold = LEVELS[config.logLevel] ?? LEVELS.info;

/** Longest string argument written to the log; the rest is cut. */
const MAX_ARG_LENGTH = 500;

/**
 * Makes a string argument safe to print: control characters (new lines,
 * terminal escape sequences) are escaped and very long values are cut.
 * Log lines often contain text chosen by a network peer (nicknames, OSC
 * addresses, ids): without this a peer could forge log lines or send escape
 * sequences to the operator's terminal. `Error` objects are not strings and
 * keep their multi-line stack.
 *
 * @param {unknown} arg
 * @returns {unknown}
 */
function sanitizeArg(arg) {
    if (typeof arg !== 'string') return arg;
    const cut = arg.length > MAX_ARG_LENGTH ? `${arg.slice(0, MAX_ARG_LENGTH)}...[+${arg.length - MAX_ARG_LENGTH}]` : arg;
    // eslint-disable-next-line no-control-regex
    return cut.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,
        c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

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
 * Arguments are joined with a space: strings as they are (after
 * {@link sanitizeArg}), everything else through `util.inspect` (so an
 * `Error` shows its stack). There are no `%s`-style placeholders: log lines
 * contain text chosen by network peers, which must never act as a format.
 *
 * @param {string} scope - Short tag shown in brackets, e.g. `SERVER`, `BRIDGE`.
 * @returns {Logger} A logger bound to the scope.
 */
function createLogger(scope) {
    const write = (level, args) => {
        if (LEVELS[level] < threshold) return;
        const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${scope}] ${args.map(arg => (typeof arg === 'string' ? sanitizeArg(arg) : util.inspect(arg))).join(' ')}`;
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
