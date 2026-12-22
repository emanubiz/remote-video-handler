/**
 * @file Express application: REST API, static videos and the two built
 * frontends.
 *
 * | Path        | Content                                                    |
 * |-------------|------------------------------------------------------------|
 * | `/api/*`    | REST API ({@link module:api/videos}, {@link module:api/clients}) |
 * | `/videos/*` | Video files from `VIDEOS_DIR`, no others (MP4 cached 1 hour) |
 * | `/admin/*`  | Admin dashboard build (SPA fallback to `index.html`)       |
 * | `/client/*` | Client PWA build (SPA fallback to `index.html`)            |
 * | anything else | `404 Not Found`                                          |
 *
 * `express.static` rejects `..` segments, so `/videos/../x` can't escape
 * the videos folder.
 *
 * Security (see {@link module:security}): security headers on every
 * response, CORS only for allowed origins, `/api/clients` behind the admin
 * token when `ADMIN_TOKEN` is set, and errors answered without stack traces.
 *
 * @module app
 */

const express = require('express');
const path = require('path');
const config = require('./config');
const security = require('./security');
const { isVideoFile } = require('./services/videos.service');
const log = require('./utils/logger').createLogger('HTTP');

const videosRoutes = require('./api/videos.routes');
const clientsRoutes = require('./api/clients.routes');

/** @type {import('express').Express} */
const app = express();

app.disable('x-powered-by');
app.use(security.securityHeaders);
app.use(security.corsMiddleware);
// No body parser: the API is read-only, request bodies are never read.

// Only videos: anything else left in the folder (notes, project files, a web
// page, which would run with the origin of the admin) is not served.
app.use('/videos', (req, res, next) => {
    let file;
    try {
        file = decodeURIComponent(req.path);
    } catch {
        return next(); // `express.static` answers 400
    }
    return isVideoFile(file) ? next() : res.status(404).send('Not Found');
}, express.static(config.videosDir, {
    index: false,
    redirect: false,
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

// Error handler: Express' default one sends the stack trace (with absolute
// paths) to the peer unless NODE_ENV=production. Answer with the status only.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) {
        log.error(`Errore su ${req.method} ${req.originalUrl}:`, err);
    } else {
        log.debug(`Richiesta rifiutata (${status}) ${req.method} ${req.originalUrl}: ${err.message}`);
    }
    if (res.headersSent) return res.destroy();
    res.status(status).type('text/plain').send(status >= 500 ? 'Internal Server Error' : 'Bad Request');
});

module.exports = app;
