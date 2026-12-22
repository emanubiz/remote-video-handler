/**
 * @file Shared protocol definitions: event names, commands, the shared
 * JSDoc types and the validators applied to every incoming payload
 * (Socket.IO). The OSC bridge goes through the same validation because it
 * talks to the server as a Socket.IO client.
 *
 * The full protocol is documented in `docs/PROTOCOL.md`.
 *
 * @module protocol
 */

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

/**
 * Command that the admin (or the OSC bridge) can send to clients.
 * `updateState` is server -> client only (sent right after registration).
 *
 * @typedef {'play' | 'pause' | 'changeVideo' | 'changeVideoAndPlay' | 'setOpacity'} AdminCommandName
 */

/**
 * Connection status of a client, as tracked by the server.
 * The values are Italian because they are shown verbatim in the admin UI.
 *
 * @typedef {'Connesso' | 'Disconnesso'} ConnectionStatus
 */

/**
 * Playback status reported by a client.
 *
 * @typedef {'playing' | 'paused' | 'ended' | 'unknown'} ClientVideoStatus
 */

/**
 * Video "download" status reported by a client. With the service worker
 * disabled the client only fetches the list, so it reports `complete` once
 * `GET /api/videos` succeeds.
 *
 * @typedef {'pending' | 'complete' | 'error' | 'not_supported'} VideoDownloadStatus
 */

/**
 * @typedef {object} DownloadProgress
 * @property {number} cachedCount - Videos available locally.
 * @property {number} totalCount - Videos listed by the server.
 */

/**
 * A playable video, as returned by `GET /api/videos` and `videoListUpdate`.
 *
 * @typedef {object} VideoInfo
 * @property {string} id - Unique id; currently the file name (e.g. `intro_loop.mp4`).
 * @property {string} filename - File name inside the videos folder.
 * @property {string} name - Human readable name derived from the file name (`Intro Loop`).
 */

/**
 * State of one client (screen) kept in memory by the server and sent to the
 * admin with `GET /api/clients` / `clientListUpdate`.
 *
 * @typedef {object} ClientState
 * @property {string} clientId - Stable id (stored by the client in localStorage).
 * @property {string|null} socketId - Current Socket.IO id, `null` while disconnected.
 * @property {string} nickname - Human readable name chosen on the device.
 * @property {ConnectionStatus} status - Connection status.
 * @property {string|null} currentVideoId - Id of the loaded video.
 * @property {string|null} currentVideoFilename - File name of the loaded video.
 * @property {number} opacity - Opacity of the whole client page, 0..1.
 * @property {ClientVideoStatus} clientVideoStatus - Last known playback status.
 * @property {VideoDownloadStatus} videoDownloadStatus - Last reported download status.
 * @property {DownloadProgress} downloadProgress - Last reported download progress.
 * @property {string} [error] - Last error message reported by the client, if any.
 */

/**
 * Payload of `registerClient` (client -> server).
 *
 * @typedef {object} RegisterClientPayload
 * @property {string|null} suggestedId - Id saved by the client, or `null` on first start.
 * @property {string} nickname - Nickname typed by the user.
 * @property {string|null} [clientSecret] - Random secret the screen keeps to
 *   prove it owns its id; `null` for screens that don't send one.
 */

/**
 * Payload of `adminCommand` (admin / OSC bridge -> server).
 *
 * @typedef {object} AdminCommandPayload
 * @property {string} targetClientId - A `clientId`, a nickname, or `'all'`.
 * @property {AdminCommandName} command - The command to run.
 * @property {string|null} [videoId] - Video id for `changeVideo` / `changeVideoAndPlay`.
 * @property {number|null} [opacity] - Opacity 0..1 for `setOpacity`.
 */

/**
 * Payload of `videoCommand` (server -> client).
 *
 * @typedef {object} VideoCommandPayload
 * @property {AdminCommandName | 'updateState'} command - What to do.
 * @property {string|null} videoId - Video the client should have loaded.
 * @property {string|null} videoFilename - File name of that video.
 * @property {number} opacity - Opacity to apply.
 * @property {ClientVideoStatus} clientVideoStatus - Expected playback status.
 * @property {string} [clientId] - `updateState` only: the id assigned by the server.
 * @property {string} [nickname] - `updateState` only: the nickname assigned by the server.
 * @property {VideoDownloadStatus} [videoDownloadStatus] - `updateState` only.
 * @property {DownloadProgress} [downloadProgress] - `updateState` only.
 * @property {boolean} [extraWindow] - `updateState` only: the suggested id
 *   belongs to another open window, so this one got a new id.
 */

/**
 * Partial state sent by a client with `clientStatusUpdate`.
 *
 * @typedef {Partial<Pick<ClientState,
 *   'clientVideoStatus' | 'currentVideoId' | 'currentVideoFilename' |
 *   'opacity' | 'videoDownloadStatus' | 'downloadProgress' | 'nickname' | 'error'>>} ClientStatusUpdate
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Commands accepted in `adminCommand`. @type {ReadonlyArray<AdminCommandName>} */
const ADMIN_COMMANDS = Object.freeze(['play', 'pause', 'changeVideo', 'changeVideoAndPlay', 'setOpacity']);

/** Commands that change the loaded video. @type {ReadonlyArray<AdminCommandName>} */
const VIDEO_CHANGE_COMMANDS = Object.freeze(['changeVideo', 'changeVideoAndPlay']);

/** Target value meaning "every client". */
const TARGET_ALL = 'all';

/** Connection status values. */
const STATUS = Object.freeze({ CONNECTED: 'Connesso', DISCONNECTED: 'Disconnesso' });

/**
 * Allowed client ids: only the shape the server itself generates
 * (`client-` + url-safe characters). The fixed prefix also keeps names such
 * as `__proto__` or `constructor` out of every id-keyed structure.
 */
const CLIENT_ID_PATTERN = /^client-[A-Za-z0-9_-]{1,56}$/;

/** Accepted shape of a screen's `clientSecret` (url-safe characters). */
const CLIENT_SECRET_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

/** A SHA-256 digest in hex, as saved in the state file. */
const SECRET_HASH_PATTERN = /^[0-9a-f]{64}$/i;

/** Playback statuses a client may report. @type {ReadonlyArray<ClientVideoStatus>} */
const CLIENT_VIDEO_STATUSES = Object.freeze(['playing', 'paused', 'ended', 'unknown']);

/** Download statuses a client may report. @type {ReadonlyArray<VideoDownloadStatus>} */
const VIDEO_DOWNLOAD_STATUSES = Object.freeze(['pending', 'complete', 'error', 'not_supported']);

/** Maximum lengths of the strings accepted from the network. */
const MAX_LENGTH = Object.freeze({ nickname: 64, target: 128, videoId: 255, error: 500 });

/**
 * Fields a client may set through `clientStatusUpdate`. Each entry returns
 * the value to store, or `undefined` to drop the field.
 *
 * `status` (the connection status) is not here: it is owned by the server.
 *
 * @type {Readonly<Record<string, (value: unknown) => unknown>>}
 */
const STATUS_UPDATE_FIELDS = Object.freeze({
    clientVideoStatus: value => (CLIENT_VIDEO_STATUSES.includes(value) ? value : undefined),
    currentVideoId: value => (isShortStringOrNull(value, MAX_LENGTH.videoId) ? value : undefined),
    currentVideoFilename: value => (isShortStringOrNull(value, MAX_LENGTH.videoId) ? value : undefined),
    opacity: value => (isOpacity(value) ? value : undefined),
    videoDownloadStatus: value => (VIDEO_DOWNLOAD_STATUSES.includes(value) ? value : undefined),
    // Copied field by field: nothing else the peer put in the object is kept.
    downloadProgress: value => (isDownloadProgress(value)
        ? { cachedCount: value.cachedCount, totalCount: value.totalCount }
        : undefined),
    nickname: value => normalizeNickname(value) ?? undefined,
    error: value => {
        if (value === null) return null;
        return typeof value === 'string' ? truncate(value, MAX_LENGTH.error) : undefined;
    },
});

// ---------------------------------------------------------------------------
// Validators
// ---------------------------------------------------------------------------

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>} `true` for plain (non-null, non-array) objects.
 */
function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is string} `true` for strings that are not blank.
 */
function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

/**
 * @param {unknown} value
 * @param {number} maxLength - Longest accepted string.
 * @returns {boolean} `true` for `null` and for strings up to `maxLength` characters.
 */
function isShortStringOrNull(value, maxLength) {
    return value === null || (typeof value === 'string' && value.length <= maxLength);
}

/**
 * Cleans a nickname received from the network: control characters removed,
 * trimmed, cut to {@link MAX_LENGTH}.nickname characters.
 *
 * @param {unknown} value
 * @returns {string|null} The nickname to use, or `null` if nothing usable is left.
 * @example
 * normalizeNickname('  Schermo 1\n'); // => 'Schermo 1'
 */
function normalizeNickname(value) {
    if (typeof value !== 'string') return null;
    // eslint-disable-next-line no-control-regex
    const printable = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '').trim();
    const clean = truncate(printable, MAX_LENGTH.nickname).trim();
    return clean.length > 0 ? clean : null;
}

/**
 * Cuts a string without leaving half of a surrogate pair (e.g. an emoji) at the end.
 *
 * @param {string} text
 * @param {number} maxLength - In UTF-16 units, like `String.length`.
 * @returns {string}
 */
function truncate(text, maxLength) {
    if (text.length <= maxLength) return text;
    return text.slice(0, maxLength).replace(/[\ud800-\udbff]$/, '');
}

/**
 * @param {unknown} value
 * @returns {value is number} `true` for finite numbers between 0 and 1 (inclusive).
 */
function isOpacity(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * @param {unknown} value
 * @returns {value is DownloadProgress} `true` for `{ cachedCount, totalCount }` with non-negative numbers.
 */
function isDownloadProgress(value) {
    return isPlainObject(value)
        && Number.isFinite(value.cachedCount) && value.cachedCount >= 0
        && Number.isFinite(value.totalCount) && value.totalCount >= 0;
}

/**
 * @param {unknown} value
 * @returns {boolean} `true` if the value can be used as a client id.
 */
function isValidClientId(value) {
    return typeof value === 'string' && CLIENT_ID_PATTERN.test(value);
}

/**
 * @typedef {{ ok: true, value: T } | { ok: false, error: string }} ValidationResult
 * @template T
 */

/**
 * Validates a `registerClient` payload.
 *
 * An invalid or missing `suggestedId` is not an error: it is normalised to
 * `null` and the server generates a new id, as it always did. A missing or
 * malformed `clientSecret` is normalised to `null` too. The nickname is
 * cleaned with {@link normalizeNickname} (max 64 characters).
 *
 * @param {unknown} payload - Raw payload received from the socket.
 * @returns {ValidationResult<RegisterClientPayload>} The normalised payload or an error.
 * @example
 * validateRegisterClient({ suggestedId: null, nickname: 'Schermo 1' });
 * // => { ok: true, value: { suggestedId: null, nickname: 'Schermo 1', clientSecret: null } }
 */
function validateRegisterClient(payload) {
    if (!isPlainObject(payload)) return { ok: false, error: 'payload must be an object' };
    const nickname = normalizeNickname(payload.nickname);
    if (nickname === null) return { ok: false, error: 'nickname must be a non-empty string' };
    const secret = payload.clientSecret;
    return {
        ok: true,
        value: {
            suggestedId: isValidClientId(payload.suggestedId) ? payload.suggestedId : null,
            nickname,
            clientSecret: typeof secret === 'string' && CLIENT_SECRET_PATTERN.test(secret) ? secret : null,
        },
    };
}

/**
 * Validates an `adminCommand` payload.
 *
 * Only the shape is checked here; whether `videoId` exists is decided by the
 * clients service against the real video list (so a crafted id can never be
 * used as a path).
 *
 * @param {unknown} payload - Raw payload received from the socket.
 * @returns {ValidationResult<AdminCommandPayload>} The normalised payload or an error.
 * @example
 * validateAdminCommand({ targetClientId: 'all', command: 'setOpacity', opacity: 0.5 });
 * // => { ok: true, value: { targetClientId: 'all', command: 'setOpacity', videoId: null, opacity: 0.5 } }
 */
function validateAdminCommand(payload) {
    if (!isPlainObject(payload)) return { ok: false, error: 'payload must be an object' };
    // Own properties only: nothing may be picked up from the prototype chain.
    const own = (key) => (Object.prototype.hasOwnProperty.call(payload, key) ? payload[key] : undefined);
    const targetClientId = own('targetClientId');
    const command = own('command');
    const videoId = own('videoId') ?? null;
    const opacity = own('opacity') ?? null;
    if (!isNonEmptyString(targetClientId) || targetClientId.length > MAX_LENGTH.target) {
        return { ok: false, error: `targetClientId must be a non-empty string (max ${MAX_LENGTH.target} characters)` };
    }
    if (typeof command !== 'string') {
        // Not converted to text: `String()` throws on objects such as { toString: 1 }.
        return { ok: false, error: `unknown command (${typeof command} instead of a string)` };
    }
    if (!ADMIN_COMMANDS.includes(command)) {
        return { ok: false, error: `unknown command "${truncate(command, 40)}"` };
    }
    if (!isShortStringOrNull(videoId, MAX_LENGTH.videoId)) {
        return { ok: false, error: `videoId must be a string (max ${MAX_LENGTH.videoId} characters) or null` };
    }
    if (command === 'setOpacity' && !isOpacity(opacity)) {
        return { ok: false, error: 'opacity must be a number between 0 and 1' };
    }
    return { ok: true, value: { targetClientId, command, videoId, opacity } };
}

/**
 * A client record as saved in the state file (`STATE_FILE`).
 *
 * @typedef {object} StoredClient
 * @property {string} clientId
 * @property {string} nickname
 * @property {string|null} currentVideoId
 * @property {string|null} currentVideoFilename
 * @property {number} opacity
 * @property {ClientVideoStatus} clientVideoStatus
 * @property {number|null} disconnectedAt - Ms since epoch, `null` if the
 *   screen was connected.
 * @property {string|null} secretHash - SHA-256 of the screen's secret (hex).
 * @property {boolean} assigned - Whether it ever received a command; `false` if
 *   missing from the file.
 */

/**
 * Validates one record read from the state file, which is untrusted input.
 * Every field must be valid: a record with, say, a damaged `secretHash` is
 * refused as a whole rather than restored without protection.
 *
 * @param {unknown} record
 * @returns {ValidationResult<StoredClient>} A copy with the known fields only,
 *   or the name of the first invalid one.
 */
function validateStoredClient(record) {
    if (!isPlainObject(record)) return { ok: false, error: 'record must be an object' };
    const nickname = normalizeNickname(record.nickname);
    const { clientId, currentVideoId, currentVideoFilename, opacity, clientVideoStatus, disconnectedAt, secretHash } = record;
    const invalid = Object.entries({
        clientId: isValidClientId(clientId),
        nickname: nickname !== null,
        currentVideoId: isShortStringOrNull(currentVideoId, MAX_LENGTH.videoId),
        currentVideoFilename: isShortStringOrNull(currentVideoFilename, MAX_LENGTH.videoId),
        opacity: isOpacity(opacity),
        clientVideoStatus: CLIENT_VIDEO_STATUSES.includes(clientVideoStatus),
        disconnectedAt: disconnectedAt === null || (Number.isFinite(disconnectedAt) && disconnectedAt >= 0),
        secretHash: secretHash === null || (typeof secretHash === 'string' && SECRET_HASH_PATTERN.test(secretHash)),
    }).find(([, valid]) => !valid);
    if (invalid) return { ok: false, error: `invalid ${invalid[0]}` };
    return {
        ok: true,
        value: {
            clientId, nickname, currentVideoId, currentVideoFilename, opacity, clientVideoStatus, disconnectedAt, secretHash,
            assigned: record.assigned === true,
        },
    };
}

/**
 * Keeps only the known, well-typed fields of a `clientStatusUpdate`.
 * Unknown fields (e.g. `socketId`, `clientId`, `status`), fields with the
 * wrong type, unknown enum values and over-long strings are dropped, so a
 * client can't corrupt server-owned state or make the server store (and
 * broadcast) arbitrary data.
 *
 * @param {unknown} update - Raw status update.
 * @returns {ClientStatusUpdate} A sanitised copy (possibly empty).
 * @example
 * sanitizeStatusUpdate({ clientVideoStatus: 'playing', socketId: 'x', opacity: 7 });
 * // => { clientVideoStatus: 'playing' }
 */
function sanitizeStatusUpdate(update) {
    /** @type {Record<string, unknown>} */
    const clean = {};
    if (!isPlainObject(update)) return clean;
    for (const [field, normalize] of Object.entries(STATUS_UPDATE_FIELDS)) {
        if (!Object.prototype.hasOwnProperty.call(update, field)) continue;
        const value = normalize(update[field]);
        if (value !== undefined) clean[field] = value;
    }
    return /** @type {ClientStatusUpdate} */ (clean);
}

module.exports = {
    ADMIN_COMMANDS,
    VIDEO_CHANGE_COMMANDS,
    TARGET_ALL,
    STATUS,
    MAX_LENGTH,
    isValidClientId,
    isOpacity,
    truncate,
    normalizeNickname,
    validateRegisterClient,
    validateAdminCommand,
    validateStoredClient,
    sanitizeStatusUpdate,
};
