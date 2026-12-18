/**
 * @file Express application: REST API, static videos and the two built
 * frontends.
 *
 * | Path        | Content                                                    |
 * |-------------|------------------------------------------------------------|
 * | `/api/*`    | REST API ({@link module:api/videos}, {@link module:api/clients}) |
 * | `/videos/*` | Video files from `VIDEOS_DIR` (MP4 cached 1 hour)          |
 * | `/admin/*`  | Admin dashboard build (SPA fallback to `index.html`)       |
 * | `/client/*` | Client PWA build (SPA fallback to `index.html`)            |
 * | anything else | `404 Not Found`                                          |
 *
 * `express.static` rejects `..` segments, so `/videos/../x` can't escape
 * the videos folder.
 *
 * @module app
 */

const express = require('express');
const cors = require('cors');
const path = require('path');
const config = require('./config');

const videosRoutes = require('./api/videos.routes');
const clientsRoutes = require('./api/clients.routes');

/** @type {import('express').Express} */
const app = express();

app.use(cors());
app.use(express.json());

app.use('/videos', express.static(config.videosDir, {
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('.mp4')) {
            res.set('Cache-Control', 'public, max-age=3600');
        }
    }
}));

app.use('/api', videosRoutes);
app.use('/api', clientsRoutes);

app.use('/admin', express.static(config.adminBuildDir));
app.get(['/admin', '/admin/', '/admin/*'], (req, res) => {
    res.sendFile(path.join(config.adminBuildDir, 'index.html'));
});

app.use('/client', express.static(config.clientBuildDir));
app.get(['/client', '/client/', '/client/*'], (req, res) => {
    res.sendFile(path.join(config.clientBuildDir, 'index.html'));
});

app.get('*', (req, res) => {
    res.status(404).send('Not Found');
});

module.exports = app;
