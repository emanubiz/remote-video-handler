const express = require('express');
const cors = require('cors');
const path = require('path');
const config = require('./config');

const videosRoutes = require('./api/videos.routes');
const clientsRoutes = require('./api/clients.routes');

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
