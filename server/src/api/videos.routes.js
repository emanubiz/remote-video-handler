/**
 * @file REST route for the video list.
 * @module api/videos
 */

const express = require('express');
const videosService = require('../services/videos.service');
const log = require('../utils/logger').createLogger('API');

const router = express.Router();

/**
 * `GET /api/videos` - lists the playable videos.
 *
 * @name GET /api/videos
 * @function
 * @param {import('express').Request} req
 * @param {import('express').Response} res - `200` with {@link module:protocol~VideoInfo}[]
 *   sorted by name, or `500 { error: 'Impossibile leggere i video' }` if the
 *   videos folder can't be read.
 * @example
 * // curl -k https://localhost:3000/api/videos
 * [{ "id": "intro_loop.mp4", "name": "Intro Loop", "filename": "intro_loop.mp4" }]
 */
router.get('/videos', async (req, res) => {
    try {
        res.json(await videosService.listVideos());
    } catch (err) {
        log.error('Errore lettura cartella videos:', err.message);
        res.status(500).json({ error: 'Impossibile leggere i video' });
    }
});

module.exports = router;
