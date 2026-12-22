/**
 * @file Discovery of the playable videos in the videos folder
 * (`VIDEOS_DIR`, default `server/static/videos`).
 *
 * Single source of truth for both `GET /api/videos` and the Socket.IO side
 * (`requestVideoList`, admin commands), which used to have two copies of the
 * same code.
 *
 * @module services/videos
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const log = require('../utils/logger').createLogger('VIDEOS');

/** @typedef {import('../protocol').VideoInfo} VideoInfo */

/** How old the list of {@link recentVideos} may be. */
const RECENT_MS = 1000;

/** Last list read by {@link recentVideos}. @type {{ videos: VideoInfo[], readAt: number }|null} */
let recent = null;

/** File extensions treated as videos (compared case-insensitively). */
const VIDEO_EXTENSIONS = Object.freeze(['.mp4', '.webm', '.ogg', '.mov']);

/**
 * Turns a file name into a display name: extension removed, `_` -> space,
 * every word capitalised.
 *
 * @param {string} filename - e.g. `intro_loop.mp4`.
 * @returns {string} e.g. `Intro Loop`; the file name itself if the result is empty.
 */
function toDisplayName(filename) {
    const name = path.basename(filename, path.extname(filename))
        .replace(/_/g, ' ')
        // First letter of each word. Not `\b\w`: it takes "è" for a word break.
        .replace(/(?<![\p{L}\p{M}\p{N}])\p{L}/gu, c => c.toUpperCase());
    return name || filename;
}

/**
 * @param {string} file - File name or path.
 * @returns {boolean} `true` if its extension is that of a video.
 */
const isVideoFile = (file) => VIDEO_EXTENSIONS.includes(path.extname(file).toLowerCase());

/**
 * Filters a directory listing down to videos and sorts them by display name.
 *
 * @param {import('fs').Dirent[]} entries - From `readdir` with `withFileTypes`.
 * @returns {VideoInfo[]} The videos, sorted by `name`.
 */
function toVideoList(entries) {
    return entries
        // Not `isFile()`: it is false for symbolic links, which are allowed.
        .filter(entry => !entry.isDirectory())
        .map(entry => entry.name)
        .filter(isVideoFile)
        .map(file => ({ id: file, name: toDisplayName(file), filename: file }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Lists the available videos (async).
 *
 * @returns {Promise<VideoInfo[]>} The videos, sorted by name.
 * @throws {NodeJS.ErrnoException} If the folder can't be read (e.g. `ENOENT`).
 */
async function listVideos() {
    return toVideoList(await fs.promises.readdir(config.videosDir, { withFileTypes: true }));
}

/**
 * Lists the available videos synchronously. Errors are logged and an empty
 * list is returned, so callers never throw.
 *
 * @returns {VideoInfo[]} The videos, sorted by name, or `[]` on error.
 */
function listVideosSync() {
    try {
        return toVideoList(fs.readdirSync(config.videosDir, { withFileTypes: true }));
    } catch (err) {
        log.error(`Errore nella lettura della cartella video (${config.videosDir}):`, err.message);
        return [];
    }
}

/**
 * Like {@link listVideosSync}, but reads the folder at most once per second.
 * For requests that any device can repeat at will: reading it every time would
 * block the server. Commands don't use it, so a video just copied works at once.
 *
 * @returns {VideoInfo[]}
 */
function recentVideos() {
    const now = Date.now();
    // `abs`: the clock may be set back.
    if (!recent || Math.abs(now - recent.readAt) >= RECENT_MS) recent = { videos: listVideosSync(), readAt: now };
    return recent.videos;
}

/**
 * Finds a video by id or file name in a list.
 *
 * @param {VideoInfo[]} videos - List from {@link listVideos} / {@link listVideosSync}.
 * @param {string|null|undefined} idOrFilename - Value received from the admin or OSC.
 * @returns {VideoInfo|undefined} The matching video, if any.
 */
function findVideo(videos, idOrFilename) {
    if (!idOrFilename) return undefined;
    return videos.find(v => v.id === idOrFilename || v.filename === idOrFilename);
}

module.exports = { VIDEO_EXTENSIONS, isVideoFile, listVideos, listVideosSync, recentVideos, findVideo, toDisplayName };
