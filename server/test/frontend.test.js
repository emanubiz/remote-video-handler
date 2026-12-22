/**
 * @file Frontend toolchain tests (`npm test`): offline, without a browser.
 *
 * - production: both apps are built into a temp folder and served by the real
 *   server (`STATIC_DIR`);
 * - development: the Vite dev server of each app, with its real config, in
 *   front of the real server.
 */

const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { io } = require('socket.io-client');

const REPO = path.resolve(__dirname, '..', '..');
const ADMIN_TOKEN = 'frontend-test-token-0123456789';
const APPS = [
    { app: 'client-webapp', base: '/client/', name: 'Remote Video - Schermo' },
    { app: 'admin-frontend', base: '/admin/', name: 'Remote Video - Regia' },
];
const configFile = (app) => path.join(REPO, app, 'vite.config.mjs');

/** @returns {Promise<number>} A free TCP port. */
const freeTcpPort = () => new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

/** GET over HTTP or HTTPS (self-signed certificate accepted). */
const get = (url, headers = {}) => new Promise((resolve, reject) => {
    const client = url.startsWith('https:') ? https : http;
    const request = client.get(url, { headers, rejectUnauthorized: false, agent: false }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', body }));
    });
    request.setTimeout(30000, () => request.destroy(new Error(`timeout: ${url}`)));
    request.on('error', reject);
});

let dir;
let server;

/** Starts the real server in the temp folder, serving the builds made there. */
async function startServer() {
    const port = await freeTcpPort();
    const env = { ...process.env };
    for (const name of ['ALLOWED_ORIGINS', 'MAX_CLIENTS', 'MAX_CONNECTIONS_PER_IP', 'CLIENT_EVENT_RATE',
        'ADMIN_EVENT_RATE', 'TLS_KEY_PATH', 'TLS_CERT_PATH', 'LOG_LEVEL', 'NODE_ENV']) {
        delete env[name];
    }
    Object.assign(env, {
        PORT: String(port), HOST: '127.0.0.1', ADMIN_TOKEN, STATE_FILE: '',
        CERT_DIR: path.join(dir, 'cert'), VIDEOS_DIR: path.join(dir, 'videos'), STATIC_DIR: path.join(dir, 'static'),
    });
    const child = spawn(process.execPath, [path.join(REPO, 'server/src/server.js')], { cwd: dir, env });
    const exited = new Promise(resolve => child.once('exit', resolve));
    const stop = () => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        return exited;
    };
    let output = '';
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { child.kill(); reject(new Error(`server not ready:\n${output}`)); }, 20000);
        const onData = (chunk) => {
            output += chunk;
            if (/Server HTTPS in ascolto/.test(output)) { clearTimeout(timer); resolve(); }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited (${code}):\n${output}`)); });
    });
    return { url: `https://localhost:${port}`, stop };
}

before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvh-frontend-'));
    fs.mkdirSync(path.join(dir, 'videos'));
    fs.writeFileSync(path.join(dir, 'videos', 'a.mp4'), 'not really a video');
    server = await startServer();
});

after(async () => {
    if (server) await server.stop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('production build served by the server', () => {
    before(async () => {
        const { build } = await import('vite');
        // `build` sets NODE_ENV=production: the dev server tests must not inherit it.
        const nodeEnv = process.env.NODE_ENV;
        delete process.env.NODE_ENV;
        try {
            for (const { app } of APPS) {
                await build({
                    configFile: configFile(app),
                    logLevel: 'warn',
                    build: { outDir: path.join(dir, 'static', app), emptyOutDir: true },
                });
            }
        } finally {
            if (nodeEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = nodeEnv;
        }
    });

    const TYPES = {
        '.js': /javascript/,
        '.css': /^text\/css/,
        '.ico': /^image\/(x-icon|vnd\.microsoft\.icon)/,
        '.png': /^image\/png/,
        '.json': /^application\/(manifest\+)?json/,
    };

    for (const { app, base, name } of APPS) {
        test(`${base}: the page and everything it references are served`, async () => {
            const page = await get(server.url + base);
            assert.equal(page.status, 200);
            assert.match(page.type, /^text\/html/);
            assert.match(page.body, /<html lang="it">/);

            // `script-src 'self'`: no inline script, no inline event handler.
            const scripts = [...page.body.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
            assert.ok(scripts.length > 0);
            for (const [, attributes, content] of scripts) {
                assert.match(attributes, /\bsrc="/);
                assert.equal(content.trim(), '');
            }
            assert.doesNotMatch(page.body, /<[^>]+\son[a-z]+=|javascript:/i);

            const refs = [...page.body.matchAll(/<(?:script|link)\b[^>]*?\s(?:src|href)="([^"]+)"/gi)].map(m => m[1]);
            for (const ext of Object.keys(TYPES)) {
                assert.ok(refs.some(ref => ref.endsWith(ext)), `no ${ext} referenced by ${base}`);
            }

            // A missing file gets the SPA fallback (200, HTML): check the type too.
            const check = async (url) => {
                const res = await get(url.href);
                assert.equal(res.status, 200, url.pathname);
                assert.match(res.type, TYPES[path.extname(url.pathname)], url.pathname);
                return res;
            };
            for (const ref of refs) {
                assert.ok(ref.startsWith(base), `${ref} is outside ${base}`);
                const url = new URL(ref, server.url);
                const res = await check(url);
                if (ref.endsWith('manifest.json')) {
                    const manifest = JSON.parse(res.body);
                    assert.equal(manifest.name, name);
                    assert.equal(manifest.short_name, name);
                    for (const icon of manifest.icons) await check(new URL(icon.src, url));
                }
            }
        });

        test(`${base}: the bundle contains no process.env`, () => {
            const assets = path.join(dir, 'static', app, 'assets');
            const bundles = fs.readdirSync(assets).filter(file => file.endsWith('.js'));
            assert.ok(bundles.length > 0);
            for (const file of bundles) {
                assert.doesNotMatch(fs.readFileSync(path.join(assets, file), 'utf8'), /process\.env/);
            }
        });
    }

    test('client: black behind the page, so that lowering the opacity fades to black (CR-45)', () => {
        const assets = path.join(dir, 'static', 'client-webapp', 'assets');
        const css = fs.readdirSync(assets).filter(file => file.endsWith('.css'))
            .map(file => fs.readFileSync(path.join(assets, file), 'utf8')).join('\n');
        assert.match(css, /(^|[}\n])body\{[^}]*background(-color)?:#000[;}]/);
    });
});

describe('Vite dev server in front of the server', () => {
    const devServers = [];
    const sockets = [];
    let previousTarget;

    before(() => {
        previousTarget = process.env.DEV_SERVER_URL;
        process.env.DEV_SERVER_URL = server.url;
    });

    after(async () => {
        sockets.splice(0).forEach(socket => socket.close());
        await Promise.all(devServers.splice(0).map(devServer => devServer.close()));
        if (previousTarget === undefined) delete process.env.DEV_SERVER_URL;
        else process.env.DEV_SERVER_URL = previousTarget;
    });

    /** Starts the dev server of an app on a free port, with its own config. */
    async function startDevServer(app) {
        const { createServer } = await import('vite');
        const port = await freeTcpPort();
        const devServer = await createServer({
            configFile: configFile(app),
            cacheDir: path.join(dir, 'vite-cache', app),
            logLevel: 'silent',
            server: { port, strictPort: true },
        });
        devServers.push(devServer);
        await devServer.listen();
        return { url: `http://localhost:${port}`, config: devServer.config };
    }

    /** A Socket.IO connection as a browser page would open it: WebSocket only. */
    const connect = (url, options = {}, origin = url) => new Promise((resolve, reject) => {
        const socket = io(url, {
            transports: ['websocket'], reconnection: false, extraHeaders: { Origin: origin }, ...options,
        });
        sockets.push(socket);
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', reject);
    });

    /** Resolves with the next `event` that satisfies `match`. */
    const next = (socket, event, match = () => true) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no ${event}`)), 5000);
        const listener = (payload) => {
            if (!match(payload)) return;
            clearTimeout(timer);
            socket.off(event, listener);
            resolve(payload);
        };
        socket.on(event, listener);
    });

    async function checkPageAndApi(app, base) {
        const dev = await startDevServer(app);
        for (const [key, options] of Object.entries(dev.config.server.proxy)) {
            assert.ok(!options.changeOrigin, `changeOrigin on ${key}`);
        }
        const page = await get(dev.url + base);
        assert.equal(page.status, 200);
        assert.match(page.body, /<div id="root">/);
        const entry = await get(`${dev.url}${base}src/index.jsx`);
        assert.equal(entry.status, 200);
        assert.match(entry.type, /javascript/);

        // Vite answers these when it has finished preparing them: without
        // waiting, it could still be writing in `dir` when `dir` is deleted.
        const dependencies = [...entry.body.matchAll(/from\s*"([^"]*\/deps\/[^"]+)"/g)].map(match => match[1]);
        assert.ok(dependencies.length > 0, 'the page imports its dependencies');
        for (const dependency of dependencies) {
            const { status, type } = await get(dev.url + dependency);
            assert.equal(status, 200, dependency);
            assert.match(type, /javascript/);
        }

        // Outside the app and node_modules nothing of the repository is served.
        const repo = REPO.replace(/\\/g, '/').replace(/^\//, '');
        assert.equal((await get(`${dev.url}${base}@fs/${repo}/${app}/src/App.jsx`)).status, 200);
        for (const file of ['package.json', 'server/src/config.js']) {
            assert.equal((await get(`${dev.url}${base}@fs/${repo}/${file}?raw`)).status, 403, file);
        }

        const videos = await get(`${dev.url}/api/videos`);
        assert.equal(videos.status, 200);
        assert.match(videos.type, /^application\/json/);
        assert.deepEqual(JSON.parse(videos.body).map(video => video.filename), ['a.mp4']);
        const video = await get(`${dev.url}/videos/a.mp4`);
        assert.equal(video.body, 'not really a video');
        return dev;
    }

    test('client: page, API, videos, and a screen registering over WebSocket', async () => {
        const dev = await checkPageAndApi('client-webapp', '/client/');
        const socket = await connect(dev.url);
        const command = next(socket, 'videoCommand');
        socket.emit('registerClient', { suggestedId: null, nickname: 'Dev' });
        const state = await command;
        assert.equal(state.command, 'updateState');
        assert.equal(state.nickname, 'Dev');

        // The server's origin policy still applies behind the proxy.
        await assert.rejects(connect(dev.url, {}, 'http://foreign.example'));
    });

    test('admin: page, API, and an admin connection over WebSocket', async () => {
        const dev = await checkPageAndApi('admin-frontend', '/admin/');
        const clients = await get(`${dev.url}/api/clients`, { Authorization: `Bearer ${ADMIN_TOKEN}` });
        assert.equal(clients.status, 200);
        assert.ok(Array.isArray(JSON.parse(clients.body)));

        await assert.rejects(connect(dev.url, { auth: { role: 'admin' } }), /ADMIN_AUTH_REQUIRED/);
        const socket = await connect(dev.url, { auth: { role: 'admin', token: ADMIN_TOKEN } });
        const list = next(socket, 'clientListUpdate');
        socket.emit('requestAdminStateSync');
        assert.ok(Array.isArray(await list));
    });
});
