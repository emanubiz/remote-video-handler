/**
 * @file File I/O for the persisted server state (`STATE_FILE`): loading at
 * startup and debounced, atomic writes. It knows nothing about sockets, and
 * nothing about the fields of a record: validating them is up to the caller.
 *
 * File format: `{ "version": 1, "savedAt": <ISO date>, "clients": [...] }`.
 *
 * The content includes the hashes of the screens' secrets, so it is never
 * logged (not even through the message of a JSON parse error, which quotes
 * the text it could not parse).
 *
 * @module services/state-store
 */

const fs = require('fs');
const path = require('path');
const log = require('../utils/logger').createLogger('STATE');

const VERSION = 1;

/** Shortest time between two writes. */
const WRITE_DELAY_MS = 500;

/** A persisting write failure is logged once per this interval. */
const ERROR_LOG_INTERVAL_MS = 60 * 1000;

/** Errors that on Windows are often momentary (antivirus, indexer). */
const TRANSIENT_CODES = Object.freeze(['EPERM', 'EBUSY', 'EACCES']);
const RETRY_DELAYS_MS = Object.freeze([20, 40, 80, 160, 320]);

/**
 * Runs a file operation, retrying it a few times on a transient error.
 *
 * @template T
 * @param {() => Promise<T>} operation
 * @returns {Promise<T>}
 */
async function withRetry(operation) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await operation();
        } catch (err) {
            if (!TRANSIENT_CODES.includes(err.code) || attempt >= RETRY_DELAYS_MS.length) throw err;
            await new Promise(resolve => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
        }
    }
}

/**
 * @typedef {object} LoadedState
 * @property {unknown[]|null} clients - Records as found in the file
 *   (**not validated**), or `null` if there is nothing to restore.
 * @property {number|null} savedAt - When the file was written (ms since epoch).
 * @property {boolean} writable - `false` if the path must not be written to,
 *   because that would destroy something that could not be set aside.
 */

/**
 * Renames an unusable state file to `<name>.corrupt-<timestamp>`.
 *
 * @param {string} filePath
 * @param {string} reason - For the log.
 * @returns {Promise<LoadedState>}
 */
async function setAside(filePath, reason) {
    const target = `${filePath}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
        await withRetry(() => fs.promises.rename(filePath, target));
    } catch (err) {
        log.error(`File di stato ${reason} e non rinominabile (${err.code}): persistenza disattivata per non sovrascriverlo (${filePath})`);
        return { clients: null, savedAt: null, writable: false };
    }
    log.error(`File di stato ${reason}: rinominato in ${target}, si parte senza stato salvato`);
    return { clients: null, savedAt: null, writable: true };
}

/**
 * Reads the state file. Never rejects: a missing file is a normal first
 * start, an unusable one is set aside.
 *
 * @param {string} filePath
 * @returns {Promise<LoadedState>}
 */
async function load(filePath) {
    let text;
    try {
        // A folder (or a pipe) is a configuration mistake: don't rename it.
        if (!(await fs.promises.stat(filePath)).isFile()) {
            log.error(`STATE_FILE non è un file (${filePath}): persistenza disattivata`);
            return { clients: null, savedAt: null, writable: false };
        }
        text = await withRetry(() => fs.promises.readFile(filePath, 'utf8'));
    } catch (err) {
        if (err.code === 'ENOENT') return { clients: null, savedAt: null, writable: true };
        return setAside(filePath, `non leggibile (${err.code})`);
    }
    let data;
    try {
        data = JSON.parse(text);
    } catch {
        return setAside(filePath, 'con JSON non valido');
    }
    if (!data || data.version !== VERSION || !Array.isArray(data.clients)) {
        return setAside(filePath, 'di versione o struttura sconosciuta');
    }
    // `Date.parse` throws on an object that can't be converted to text.
    const savedAt = typeof data.savedAt === 'string' ? Date.parse(data.savedAt) : NaN;
    return { clients: data.clients, savedAt: Number.isNaN(savedAt) ? null : savedAt, writable: true };
}

/**
 * Replaces the file in one step: temp file in the same folder, fsync, rename.
 * A reader (or a restart after a crash) sees the old content or the new one.
 *
 * @param {string} filePath
 * @param {string} content
 * @returns {Promise<void>}
 */
async function writeAtomic(filePath, content) {
    const tempPath = `${filePath}.tmp`;
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    // Removed first so that the mode below applies (`mode` is ignored on an
    // existing file). No effect of the mode on Windows.
    await fs.promises.rm(tempPath, { force: true });
    const handle = await fs.promises.open(tempPath, 'wx', 0o600);
    try {
        await handle.writeFile(content);
        await handle.sync();
    } finally {
        await handle.close();
    }
    await withRetry(() => fs.promises.rename(tempPath, filePath));
}

/**
 * @typedef {object} StateWriter
 * @property {() => void} schedule - Call after a change: writes within the delay.
 * @property {() => Promise<void>} flush - Writes any pending change now,
 *   including those made while it writes. Gives up if a write fails.
 */

/**
 * Creates the writer of the state file. Writes are asynchronous, never
 * overlap, and happen at most once per delay: the first change starts a timer
 * that later changes don't restart, so a continuous stream of them can't
 * postpone the write. Nothing is written if the snapshot did not change. A
 * failed write is retried.
 *
 * @param {string} filePath
 * @param {() => object[]} snapshot - Current records to persist. Its value
 *   when the writer is created counts as already saved.
 * @param {{ delayMs?: number }} [options]
 * @returns {StateWriter}
 */
function createWriter(filePath, snapshot, { delayMs = WRITE_DELAY_MS } = {}) {
    let saved = JSON.stringify(snapshot());
    let dirty = false;
    let timer = null;
    /** Promise of the write in progress. */
    let writing = null;
    let failing = false;
    let lastErrorLogAt = 0;

    async function write() {
        dirty = false;
        try {
            const clients = JSON.stringify(snapshot());
            if (clients === saved) return;
            const savedAt = JSON.stringify(new Date().toISOString());
            await writeAtomic(filePath, `{"version":${VERSION},"savedAt":${savedAt},"clients":${clients}}\n`);
            saved = clients;
            if (failing) log.info(`Salvataggio dello stato ripristinato (${filePath})`);
            failing = false;
            lastErrorLogAt = 0;
        } catch (err) {
            dirty = true;
            failing = true;
            if (Date.now() - lastErrorLogAt >= ERROR_LOG_INTERVAL_MS) {
                lastErrorLogAt = Date.now();
                log.error(`Salvataggio dello stato fallito (${filePath}), nuovo tentativo in corso: ${err.message}`);
            }
        }
    }

    function arm() {
        if (!timer && !writing) timer = setTimeout(run, delayMs);
    }

    function disarm() {
        clearTimeout(timer);
        timer = null;
    }

    function run() {
        disarm();
        writing = write().finally(() => {
            writing = null;
            if (dirty) arm();
        });
        return writing;
    }

    return {
        schedule() {
            dirty = true;
            arm();
        },
        async flush() {
            // Again if something changed during the write, but not if it failed.
            do {
                while (writing) await writing;
                if (dirty) await run();
            } while (dirty && !failing);
        },
    };
}

module.exports = { load, createWriter, WRITE_DELAY_MS };
