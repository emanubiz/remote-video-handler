const express = require('express');
const videosService = require('../services/videos.service');
const log = require('../utils/logger').createLogger('API');

const router = express.Router();

router.get('/videos', async (req, res) => {
    try {
        res.json(await videosService.listVideos());
    } catch (err) {
        log.error('Errore lettura cartella videos:', err.message);
        res.status(500).json({ error: 'Impossibile leggere i video' });
    }
});

module.exports = router;
