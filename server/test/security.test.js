/**
 * @file Security regression tests (`npm test`).
 *
 * Black-box: each suite starts the real server (and, where needed, the OSC
 * bridge) as child processes on free ports, with a temporary certificate and
 * videos folder, and talks to them like a device on the network would.
 * One test per finding of the security review in `docs/CODE_REVIEW.md`.
 */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const dgram = require('node:dgram');
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { io } = require('socket.io-client');
const { Client: OscClient } = require('node-osc');
const selfsigned = require('selfsigned');

const REPO = path.resolve(__dirname, '..', '..');
const TOKEN = 'test-token-0123456789abcdef';
const agent = new https.Agent({ rejectUnauthorized: false });
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/** @returns {Promise<number>} A free TCP port. */
const freeTcpPort = () => new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

/** @returns {Promise<number>} A free UDP port. */
const freeUdpPort = () => new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    sock.once('error', reject);
    sock.bind(0, '127.0.0.1', () => { const { port } = sock.address(); sock.close(() => resolve(port)); });
});

/**
 * Starts a child Node process and waits until its output matches `ready`.
 *
 * @param {string} script - Path relative to the repository.
 * @param {Record<string, string>} env - Extra environment variables.
 * @param {RegExp} ready - Pattern that means "started".
 * @param {string} cwd - Working directory (a temp folder, so no `.env` is loaded).
 * @returns {Promise<{ child: import('child_process').ChildProcess, output: () => string, stop: () => Promise<void> }>}
 */
function startProcess(script, env, ready, cwd) {
    return new Promise((resolve, reject) => {
        const cleanEnv = { ...process.env };
        for (const name of ['ADMIN_TOKEN', 'ALLOWED_ORIGINS', 'OSC_ALLOWED_SOURCES', 'BRIDGE_CA_PATH', 'MAX_CLIENTS',
            'MAX_CONNECTIONS_PER_IP', 'CLIENT_EVENT_RATE', 'PORT', 'HOST', 'VIDEOS_DIR', 'CERT_DIR', 'TLS_KEY_PATH',
            'TLS_CERT_PATH', 'STATIC_DIR', 'OSC_LISTEN_HOST', 'OSC_LISTEN_PORT', 'BRIDGE_SERVER_URL', 'LOG_LEVEL', 'STATE_FILE']) {
            delete cleanEnv[name];
        }
        const child = spawn(process.execPath, [path.join(REPO, script)], { cwd, env: { ...cleanEnv, ...env } });
        let output = '';
        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) { settled = true; child.kill(); reject(new Error(`${script} not ready:\n${output}`)); }
        }, 20000);
        const onData = (chunk) => {
            output += chunk;
            if (!settled && ready.test(output)) {
                settled = true;
                clearTimeout(timer);
                resolve({
                    child,
                    output: () => output,
                    stop: () => new Promise(done => { if (child.exitCode !== null || child.signalCode !== null) return done(); child.once('exit', () => done()); child.kill(); }),
                });
            }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.once('exit', (code) => {
            if (!settled) { settled = true; clearTimeout(timer); reject(new Error(`${script} exited (${code}):\n${output}`)); }
        });
    });
}

/**
 * Starts the server on a free port with its own temp folders.
 *
 * @param {Record<string, string>} [env]
 * @returns {Promise<{ url: string, port: number, dir: string, certPath: string, output: () => string, stop: () => Promise<void> }>}
 */
async function startServer(env = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvh-test-'));
    fs.mkdirSync(path.join(dir, 'videos'));
    fs.writeFileSync(path.join(dir, 'videos', 'a.mp4'), 'not really a video');
    fs.writeFileSync(path.join(dir, 'videos', 'b.mp4'), 'not really a video');
    const port = await freeTcpPort();
    const proc = await startProcess('server/src/server.js', {
        PORT: String(port), HOST: '127.0.0.1', CERT_DIR: path.join(dir, 'cert'), VIDEOS_DIR: path.join(dir, 'videos'), ...env,
    }, /Server HTTPS in ascolto/, dir);
    return {
        url: `https://localhost:${port}`,
        port,
        dir,
        certPath: path.join(dir, 'cert', 'server.crt'),
        output: proc.output,
        stop: async () => { await proc.stop(); fs.rmSync(dir, { recursive: true, force: true }); },
    };
}

/**
 * @param {string} url
 * @param {Record<string, string>} [headers]
 * @returns {Promise<{ status: number, headers: import('http').IncomingHttpHeaders, body: string }>}
 */
const get = (url, headers = {}) => new Promise((resolve, reject) => {
    https.get(url, { agent, headers }, (res) => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
});

/**
 * Generic HTTPS request (for the cases `get` can't express).
 *
 * @param {string} url
 * @param {{ method?: string, headers?: Record<string, string>, body?: string }} [options]
 * @returns {Promise<{ status: number, body: string }>}
 */
const request = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = https.request(url, { agent: false, rejectUnauthorized: false, method, headers }, (res) => {
        let text = '';
        res.on('data', chunk => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: text }));
    });
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve({ status: res.statusCode, body: '' }); });
    req.on('error', reject);
    req.end(body);
});

const sockets = [];

/**
 * Opens a Socket.IO connection. Resolves with the connected socket, rejects
 * with the `connect_error`.
 *
 * @param {string} url
 * @param {object} [options] - socket.io-client options.
 * @returns {Promise<import('socket.io-client').Socket>}
 */
const connect = (url, options = {}) => new Promise((resolve, reject) => {
    const socket = io(url, { agent, reconnection: false, ...options });
    sockets.push(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => { socket.close(); reject(err); });
});

/**
 * Connects a screen and registers it.
 *
 * @param {string} url
 * @param {string} nickname
 * @param {string|null} [suggestedId]
 * @returns {Promise<{ socket: import('socket.io-client').Socket, state: object, commands: object[] }>}
 */
async function registerScreen(url, nickname, suggestedId = null) {
    const socket = await connect(url);
    const commands = [];
    socket.on('videoCommand', command => commands.push(command));
    socket.emit('registerClient', { suggestedId, nickname });
    for (let i = 0; i < 40 && commands.length === 0; i++) await sleep(50);
    return { socket, state: commands[0], commands };
}

after(() => { sockets.forEach(socket => socket.close()); });

// ---------------------------------------------------------------------------

describe('default configuration (no ADMIN_TOKEN)', () => {
    let server;
    before(async () => { server = await startServer(); });
    after(async () => { await server.stop(); });

    test('local use is unchanged: an anonymous socket can send admin commands', async () => {
        const screen = await registerScreen(server.url, 'Schermo 1');
        assert.equal(screen.state.command, 'updateState');
        assert.match(screen.state.clientId, /^client-[A-Za-z0-9_-]{12}$/);

        const admin = await connect(server.url);
        const lists = [];
        admin.on('clientListUpdate', list => lists.push(list));
        admin.emit('adminCommand', { targetClientId: 'all', command: 'changeVideoAndPlay', videoId: 'b.mp4' });
        await sleep(300);
        assert.deepEqual(screen.commands.map(c => c.command), ['updateState', 'changeVideoAndPlay']);
        assert.equal(screen.commands[1].videoFilename, 'b.mp4');
        assert.ok(lists.length > 0, 'the admin receives the client list');

        const res = await get(`${server.url}/api/clients`);
        assert.equal(res.status, 200);
        assert.equal(JSON.parse(res.body).length, 1);
    });

    test('the client list goes to the admins only, and a burst of commands sends few of them', async () => {
        const screen = await registerScreen(server.url, 'Senza lista');
        const admin = await connect(server.url);
        const lists = { screen: [], admin: [] };
        screen.socket.on('clientListUpdate', list => lists.screen.push(list));
        admin.on('clientListUpdate', list => lists.admin.push(list));
        for (let i = 1; i <= 100; i++) {
            admin.emit('adminCommand', { targetClientId: 'Senza lista', command: 'setOpacity', opacity: i / 200 });
        }
        await sleep(500);
        assert.equal(screen.commands.at(-1).opacity, 0.5);
        assert.equal(screen.commands.length, 101, 'every command reaches the screen');
        assert.ok(lists.admin.length >= 1 && lists.admin.length <= 20, `${lists.admin.length} lists for 100 commands`);
        assert.equal(lists.admin.at(-1).find(c => c.clientId === screen.state.clientId).opacity, 0.5, 'the last change is sent');
        assert.equal(lists.screen.length, 0);

        // A screen that asks for the list still gets it.
        screen.socket.emit('requestAdminStateSync');
        await sleep(200);
        assert.equal(lists.screen.length, 1);
        screen.socket.close();
        admin.close();
        await sleep(200);
    });

    test('security headers are set and errors do not leak stack traces', async () => {
        const res = await get(`${server.url}/api/videos`);
        assert.equal(res.status, 200);
        assert.equal(res.headers['x-content-type-options'], 'nosniff');
        assert.equal(res.headers['x-frame-options'], 'SAMEORIGIN');
        assert.match(res.headers['content-security-policy'], /frame-ancestors 'self'/);
        assert.equal(res.headers['x-powered-by'], undefined);

        const bad = await get(`${server.url}/videos/%E0%A4%A`);
        assert.equal(bad.status, 400);
        assert.equal(bad.body, 'Bad Request');
        assert.doesNotMatch(bad.body, /node_modules|at /);
    });

    test('only the videos of the videos folder are served', async () => {
        const videos = path.join(server.dir, 'videos');
        for (const file of ['notes.txt', 'page.html', 'script.js', 'show.toe', 'C.MOV', 'con spazio.webm']) {
            fs.writeFileSync(path.join(videos, file), 'x');
        }
        fs.mkdirSync(path.join(videos, 'site.mp4'));
        fs.writeFileSync(path.join(videos, 'site.mp4', 'index.html'), 'x');
        const status = async (file) => (await get(`${server.url}/videos/${file}`)).status;
        for (const file of ['a.mp4', 'C.MOV', 'con%20spazio.webm', 'a%2Emp4']) assert.equal(await status(file), 200, file);
        for (const file of ['notes.txt', 'page.html', 'page%2Ehtml', 'script.js', 'show.toe', 'site.mp4', 'site.mp4/', 'site.mp4/index.html', '']) {
            assert.equal(await status(file), 404, file);
        }
    });

    test('pages from a foreign origin are refused, same-origin and loopback pages are not', async () => {
        const foreign = { Origin: 'https://evil.example' };
        await assert.rejects(connect(server.url, { extraHeaders: foreign, transports: ['websocket'] }));
        await assert.rejects(connect(server.url, { extraHeaders: foreign, transports: ['polling'] }));
        await assert.rejects(connect(server.url, { extraHeaders: { Origin: 'null' }, transports: ['websocket'] }));
        const rest = await get(`${server.url}/api/clients`, foreign);
        assert.equal(rest.headers['access-control-allow-origin'], undefined);

        const same = await connect(server.url, { extraHeaders: { Origin: server.url }, transports: ['websocket'] });
        assert.ok(same.connected);
        const lan = await connect(server.url, {
            extraHeaders: { Origin: `https://192.168.1.50:${server.port}`, Host: `192.168.1.50:${server.port}` },
            transports: ['websocket'],
        });
        assert.ok(lan.connected, 'a page served by this server on its LAN address is same-origin');
        const dev = await connect(server.url, { extraHeaders: { Origin: 'http://localhost:3001' }, transports: ['websocket'] });
        assert.ok(dev.connected, 'a dev server on the same machine is allowed');
        const devRest = await get(`${server.url}/api/videos`, { Origin: 'http://localhost:3001' });
        assert.equal(devRest.headers['access-control-allow-origin'], 'http://localhost:3001');
    });

    test('a session id obtained without an Origin cannot be used from a foreign origin', async () => {
        const foreign = { Origin: 'https://evil.example' };
        const base = `${server.url}/socket.io/?EIO=4`;

        // JSONP polling would let any page read a session id through a <script> tag.
        assert.equal((await request(`${base}&transport=polling&j=0`)).status, 400);
        // A request the browser marks as cross-site, with no Origin header.
        assert.equal((await request(`${base}&transport=polling`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 400);

        // A session opened by a legitimate (non-browser) peer...
        const handshake = await request(`${base}&transport=polling`);
        assert.equal(handshake.status, 200);
        const { sid } = JSON.parse(handshake.body.slice(1));
        // ...can't be continued by a page of another origin: polling GET, POST, WebSocket upgrade.
        assert.equal((await request(`${base}&transport=polling&sid=${sid}`, { headers: foreign })).status, 400);
        const post = await request(`${base}&transport=polling&sid=${sid}`, {
            method: 'POST',
            headers: foreign,
            body: '40\x1e42["adminCommand",{"targetClientId":"all","command":"pause"}]',
        });
        assert.equal(post.status, 400);
        const upgrade = await request(`${base}&transport=websocket&sid=${sid}`, {
            headers: {
                ...foreign,
                Connection: 'Upgrade',
                Upgrade: 'websocket',
                'Sec-WebSocket-Version': '13',
                'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
            },
        });
        assert.equal(upgrade.status, 400);
        // The same session still works for its owner.
        assert.equal((await request(`${base}&transport=polling&sid=${sid}`, { method: 'POST', body: '40' })).status, 200);
    });

    test('"__proto__" / "constructor" as client id cannot pollute Object.prototype', async () => {
        const victim = await registerScreen(server.url, 'Vittima');
        for (const id of ['__proto__', 'constructor', 'prototype', 'toString']) {
            const attacker = await registerScreen(server.url, `polluter ${id}`, id);
            assert.match(attacker.state.clientId, /^client-/, 'the suggested id is replaced by a generated one');
            attacker.socket.emit('clientStatusUpdate', id, { opacity: 0, error: 'polluted' });
            attacker.socket.emit('adminCommand', { targetClientId: id, command: 'changeVideoAndPlay', videoId: 'a.mp4' });
        }
        await sleep(300);
        // Before the fix `opacity` was inherited from the polluted prototype and this passed validation.
        const before = victim.commands.length;
        const admin = await connect(server.url);
        admin.emit('adminCommand', { targetClientId: 'all', command: 'setOpacity' });
        await sleep(300);
        assert.equal(victim.commands.length, before, 'setOpacity without opacity is still invalid');
        // Before the fix the server process crashed here.
        assert.equal((await get(`${server.url}/api/clients`)).status, 200);
    });

    test('a socket registers one client only, and leaves no ghost behind', async () => {
        const ghost = await connect(server.url);
        for (let i = 0; i < 5; i++) ghost.emit('registerClient', { suggestedId: null, nickname: `ghost-${i}` });
        await sleep(300);
        let list = JSON.parse((await get(`${server.url}/api/clients`)).body);
        assert.equal(list.filter(c => c.nickname.startsWith('ghost-')).length, 1);
        ghost.close();
        await sleep(300);
        list = JSON.parse((await get(`${server.url}/api/clients`)).body);
        assert.equal(list.filter(c => c.nickname.startsWith('ghost-') && c.status === 'Connesso').length, 0);
    });

    test('data reported by a screen is bounded and typed', async () => {
        const screen = await registerScreen(server.url, `  ${'N'.repeat(5000)}\u001b[31m\n`);
        assert.equal(screen.state.nickname, 'N'.repeat(64));
        const id = screen.state.clientId;
        screen.socket.emit('clientStatusUpdate', id, {
            status: 'Disconnesso',
            clientVideoStatus: 'x'.repeat(5000),
            videoDownloadStatus: 'complete',
            currentVideoFilename: 'f'.repeat(1000),
            error: 'e'.repeat(5000),
            downloadProgress: { cachedCount: 1, totalCount: 2, junk: 'j'.repeat(5000) },
            nickname: 'Schermo 1',
        });
        await sleep(300);
        const me = JSON.parse((await get(`${server.url}/api/clients`)).body).find(c => c.clientId === id);
        assert.equal(me.status, 'Connesso', 'the connection status is owned by the server');
        assert.equal(me.clientVideoStatus, 'paused', 'unknown enum value dropped');
        assert.equal(me.videoDownloadStatus, 'complete');
        assert.notEqual(me.currentVideoFilename, 'f'.repeat(1000));
        assert.equal(me.error.length, 500);
        assert.deepEqual(me.downloadProgress, { cachedCount: 1, totalCount: 2 });
        assert.equal(me.nickname, 'N'.repeat(64), 'cannot take the nickname of another connected screen');
    });

    test('events from one socket are rate limited', async () => {
        const flooder = await connect(server.url);
        let answers = 0;
        flooder.on('videoListUpdate', () => { answers += 1; });
        for (let i = 0; i < 1000; i++) flooder.emit('requestVideoList');
        await sleep(800);
        assert.ok(answers >= 50 && answers < 300, `answered ${answers} of 1000`);
        // The limit is per socket: another peer is not affected.
        const other = await registerScreen(server.url, 'Altro schermo');
        assert.equal(other.state.command, 'updateState');
    });

    test('an oversized message closes that connection only', async () => {
        const big = await connect(server.url);
        const closed = new Promise(resolve => big.once('disconnect', resolve));
        big.emit('registerClient', { suggestedId: null, nickname: 'x'.repeat(300000) });
        await Promise.race([closed, sleep(3000).then(() => { throw new Error('not disconnected'); })]);
        assert.equal((await get(`${server.url}/api/videos`)).status, 200);
    });

    test('log lines cannot be forged with control characters', async () => {
        const admin = await connect(server.url);
        admin.emit('adminCommand', { targetClientId: 'x\n2030-01-01T00:00:00.000Z INFO  [SERVER] forged line', command: 'play' });
        await sleep(300);
        assert.doesNotMatch(server.output(), /^2030-01-01T00:00:00\.000Z INFO {2}\[SERVER\] forged line/m);
        assert.match(server.output(), /x\\u000a2030-01-01/);
    });

    test('the private key is not world readable (POSIX)', { skip: process.platform === 'win32' }, () => {
        const mode = fs.statSync(path.join(server.dir, 'cert', 'server.key')).mode & 0o777;
        assert.equal(mode, 0o600);
    });
});

describe('resource limits', () => {
    let server;
    before(async () => { server = await startServer({ MAX_CLIENTS: '3', MAX_CONNECTIONS_PER_IP: '6' }); });
    after(async () => { await server.stop(); });

    test('connections that never complete do not use up the per-IP quota', async () => {
        // A Socket.IO CONNECT immediately followed by an Engine.IO close, in one
        // polling request: the connection is accepted and gone at once.
        for (let i = 0; i < 12; i++) {
            const handshake = await get(`${server.url}/socket.io/?EIO=4&transport=polling`);
            const { sid } = JSON.parse(handshake.body.slice(1));
            await request(`${server.url}/socket.io/?EIO=4&transport=polling&sid=${sid}`, { method: 'POST', body: '40\x1e1' });
        }
        await sleep(300);
        const socket = await connect(server.url);
        assert.ok(socket.connected, 'the quota (6) was not consumed by the 12 aborted connections');
        socket.close();
        await sleep(200);
    });

    test('the client registry and the connections per IP are capped', async () => {
        const screens = [];
        for (let i = 0; i < 3; i++) screens.push(await registerScreen(server.url, `S${i}`));
        const refused = await registerScreen(server.url, 'S3');
        assert.equal(refused.state, undefined, 'registry full of connected clients: registration refused');
        assert.ok(refused.socket.disconnected, 'and the server closes that connection');
        let list = JSON.parse((await get(`${server.url}/api/clients`)).body);
        assert.equal(list.length, 3);

        // 3 sockets are open: three more are accepted, the next one is refused.
        const extra = [await connect(server.url), await connect(server.url), await connect(server.url)];
        await assert.rejects(connect(server.url), /TOO_MANY_CONNECTIONS/);
        extra.forEach(socket => socket.close());

        // When a screen leaves, its record is the one evicted to make room.
        screens[0].socket.close();
        await sleep(300);
        const next = await registerScreen(server.url, 'S4');
        assert.equal(next.state.command, 'updateState');
        list = JSON.parse((await get(`${server.url}/api/clients`)).body);
        assert.deepEqual(list.map(c => c.nickname).sort(), ['S1', 'S2', 'S4']);
    });
});

describe('with ADMIN_TOKEN', () => {
    let server;
    before(async () => { server = await startServer({ ADMIN_TOKEN: TOKEN }); });
    after(async () => { await server.stop(); });

    test('screens work without the token but cannot act as admins', async () => {
        const screen = await registerScreen(server.url, 'Schermo 1');
        assert.equal(screen.state.command, 'updateState');
        const intruder = await registerScreen(server.url, 'Intruso');
        const lists = [];
        intruder.socket.on('clientListUpdate', list => lists.push(list));
        intruder.socket.emit('adminCommand', { targetClientId: 'all', command: 'setOpacity', opacity: 0 });
        intruder.socket.emit('requestAdminStateSync');
        screen.socket.emit('clientStatusUpdate', screen.state.clientId, { clientVideoStatus: 'playing' });
        await sleep(400);
        assert.deepEqual(screen.commands.map(c => c.command), ['updateState'], 'the command did not reach the screen');
        assert.equal(lists.length, 0, 'the client list is not sent to non-admin sockets');
        assert.equal((await get(`${server.url}/api/videos`)).status, 200, 'the video list stays public (screens need it)');
    });

    test('the REST client list requires the token', async () => {
        const anonymous = await get(`${server.url}/api/clients`);
        assert.equal(anonymous.status, 401);
        assert.doesNotMatch(anonymous.body, /client-/);
        assert.equal((await get(`${server.url}/api/clients`, { Authorization: 'Bearer nope' })).status, 401);
        const ok = await get(`${server.url}/api/clients`, { Authorization: `Bearer ${TOKEN}` });
        assert.equal(ok.status, 200);
        assert.ok(Array.isArray(JSON.parse(ok.body)));
    });

    test('the admin role needs the right token', async () => {
        await assert.rejects(connect(server.url, { auth: { role: 'admin' } }), /ADMIN_AUTH_REQUIRED/);
        await assert.rejects(connect(server.url, { auth: { role: 'admin', token: 'wrong' } }), /ADMIN_AUTH_INVALID/);
        await assert.rejects(connect(server.url, { auth: { token: { $ne: '' } } }), /ADMIN_AUTH_REQUIRED/);

        const screen = await registerScreen(server.url, 'Schermo 2');
        const admin = await connect(server.url, { auth: { role: 'admin', token: TOKEN } });
        const lists = [];
        admin.on('clientListUpdate', list => lists.push(list));
        admin.emit('requestAdminStateSync');
        admin.emit('adminCommand', { targetClientId: 'Schermo 2', command: 'setOpacity', opacity: 0.5 });
        await sleep(400);
        assert.equal(screen.commands.at(-1).command, 'setOpacity');
        assert.equal(screen.commands.at(-1).opacity, 0.5);
        assert.ok(lists.length >= 2);
        assert.doesNotMatch(server.output(), new RegExp(TOKEN), 'the token is never logged');
    });

    test('wrong tokens are throttled per IP', async () => {
        // Runs last in this suite: it locks this IP out for a minute.
        for (let i = 0; i < 12; i++) {
            await assert.rejects(connect(server.url, { auth: { role: 'admin', token: `guess-${i}` } }), /ADMIN_AUTH_(INVALID|THROTTLED)/);
        }
        await assert.rejects(connect(server.url, { auth: { role: 'admin', token: TOKEN } }), /ADMIN_AUTH_THROTTLED/);
        assert.equal((await get(`${server.url}/api/clients`, { Authorization: `Bearer ${TOKEN}` })).status, 429);
        // Screens are not affected by the lock-out.
        const screen = await registerScreen(server.url, 'Schermo 3');
        assert.equal(screen.state.command, 'updateState');
    });
});

describe('OSC bridge', () => {
    let server;
    const bridges = [];
    before(async () => { server = await startServer({ ADMIN_TOKEN: TOKEN }); });
    after(async () => { await Promise.all(bridges.map(b => b.stop())); await server.stop(); });

    /**
     * @param {Record<string, string>} env
     * @param {RegExp} ready
     * @returns {Promise<{ oscPort: number, output: () => string }>}
     */
    async function startBridge(env, ready) {
        const oscPort = await freeUdpPort();
        const bridge = await startProcess('server/src/bridge/osc-bridge.js', {
            BRIDGE_SERVER_URL: server.url,
            TLS_CERT_PATH: server.certPath,
            OSC_LISTEN_HOST: '127.0.0.1',
            OSC_LISTEN_PORT: String(oscPort),
            ...env,
        }, ready, server.dir);
        bridges.push(bridge);
        return { oscPort, output: bridge.output };
    }

    /** Sends one OSC message to a local port. */
    const sendOsc = (port, address) => new Promise((resolve) => {
        const client = new OscClient('127.0.0.1', port);
        client.send(address, () => { client.close(); resolve(); });
    });

    test('authenticates with the token, pins the certificate and honours OSC_ALLOWED_SOURCES', async () => {
        const screen = await registerScreen(server.url, 'Schermo OSC');
        const allowed = await startBridge({ ADMIN_TOKEN: TOKEN, OSC_ALLOWED_SOURCES: '127.0.0.1' }, /Connesso al server Socket\.IO/);
        assert.match(allowed.output(), /Certificato del server verificato \(pinning/);
        await sendOsc(allowed.oscPort, '/command/play');
        await sleep(500);
        assert.equal(screen.commands.at(-1).command, 'play');

        const filtered = await startBridge({ ADMIN_TOKEN: TOKEN, OSC_ALLOWED_SOURCES: '10.255.255.1' }, /Connesso al server Socket\.IO/);
        const before = screen.commands.length;
        await sendOsc(filtered.oscPort, '/command/pause');
        await sleep(500);
        assert.equal(screen.commands.length, before, 'OSC from a source outside the allow-list is ignored');
        assert.match(filtered.output(), /OSC ignorato: sorgente 127\.0\.0\.1/);
    });

    test('is refused without the token', async () => {
        const bridge = await startBridge({}, /Il server ha rifiutato il bridge \(ADMIN_AUTH_REQUIRED\)/);
        assert.doesNotMatch(bridge.output(), /Connesso al server/);
    });

    test('does not connect to a server that presents a different certificate', async () => {
        const pems = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], { keySize: 2048 });
        const otherCert = path.join(server.dir, 'other.crt');
        fs.writeFileSync(otherCert, pems.cert);
        const bridge = await startBridge({ ADMIN_TOKEN: TOKEN, BRIDGE_CA_PATH: otherCert }, /Errore di connessione a Socket\.IO/);
        await sleep(500);
        assert.doesNotMatch(bridge.output(), /Connesso al server/);
        assert.doesNotMatch(server.output(), /Token admin errato|non è autenticato/, 'nothing from this bridge reached the server');
    });

    test('refuses to start when the token would go to a remote server it cannot verify', async () => {
        const oscPort = await freeUdpPort();
        const exited = startProcess('server/src/bridge/osc-bridge.js', {
            ADMIN_TOKEN: TOKEN,
            BRIDGE_SERVER_URL: 'https://192.0.2.1:3000',
            OSC_LISTEN_HOST: '127.0.0.1',
            OSC_LISTEN_PORT: String(oscPort),
        }, /never matches/, server.dir);
        await assert.rejects(exited, /exited \(1\)[\s\S]*ADMIN_TOKEN non viene inviato/);
    });

    test('keeps working when the pinned certificate has expired', async () => {
        // An expired self-signed pair with another name, as the auto-generated one after a year.
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvh-expired-'));
        const pems = await selfsigned.generate([{ name: 'commonName', value: 'old-show-server' }], {
            keySize: 2048,
            notBeforeDate: new Date(Date.now() - 400 * 86400000),
            notAfterDate: new Date(Date.now() - 30 * 86400000),
        });
        fs.writeFileSync(path.join(dir, 'server.key'), pems.private);
        fs.writeFileSync(path.join(dir, 'server.crt'), pems.cert);
        const old = await startServer({ TLS_KEY_PATH: path.join(dir, 'server.key'), TLS_CERT_PATH: path.join(dir, 'server.crt') });
        try {
            const oscPort = await freeUdpPort();
            const bridge = await startProcess('server/src/bridge/osc-bridge.js', {
                BRIDGE_SERVER_URL: old.url,
                TLS_CERT_PATH: path.join(dir, 'server.crt'),
                OSC_LISTEN_HOST: '127.0.0.1',
                OSC_LISTEN_PORT: String(oscPort),
            }, /Connesso al server Socket\.IO/, old.dir);
            bridges.push(bridge);
            assert.match(bridge.output(), /Certificato del server verificato \(pinning/);
            const screen = await registerScreen(old.url, 'Schermo vecchio certificato');
            await sendOsc(oscPort, '/command/play');
            await sleep(500);
            assert.equal(screen.commands.at(-1).command, 'play');
            await bridge.stop();
        } finally {
            await old.stop();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
