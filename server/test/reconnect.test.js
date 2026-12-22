/**
 * @file Reconnection regression tests, CR-10 (`npm test`).
 *
 * Black-box: the real server runs as a child process; screens are Socket.IO
 * clients. A dead connection is simulated by a client that stays connected but
 * never answers `presenceCheck`.
 */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { io } = require('socket.io-client');

const REPO = path.resolve(__dirname, '..', '..');
const agent = new https.Agent({ rejectUnauthorized: false });
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const newSecret = () => crypto.randomBytes(32).toString('base64url');

/** Longer than the server's `presenceCheck` timeout. */
const AFTER_PROBE_MS = 2600;

/** @returns {Promise<number>} A free TCP port. */
const freeTcpPort = () => new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

/**
 * Starts the server on a free port with its own temp folders.
 *
 * @returns {Promise<{ url: string, output: () => string, stop: () => Promise<void> }>}
 */
async function startServer() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvh-reconnect-'));
    fs.mkdirSync(path.join(dir, 'videos'));
    fs.writeFileSync(path.join(dir, 'videos', 'a.mp4'), 'not really a video');
    fs.writeFileSync(path.join(dir, 'videos', 'b.mp4'), 'not really a video');
    const port = await freeTcpPort();

    const env = { ...process.env };
    for (const name of ['ADMIN_TOKEN', 'ALLOWED_ORIGINS', 'MAX_CLIENTS', 'MAX_CONNECTIONS_PER_IP', 'CLIENT_EVENT_RATE',
        'ADMIN_EVENT_RATE', 'TLS_KEY_PATH', 'TLS_CERT_PATH', 'STATIC_DIR', 'STATE_FILE']) {
        delete env[name];
    }
    Object.assign(env, {
        PORT: String(port), HOST: '127.0.0.1', CERT_DIR: path.join(dir, 'cert'),
        VIDEOS_DIR: path.join(dir, 'videos'), LOG_LEVEL: 'debug',
    });
    const child = spawn(process.execPath, [path.join(REPO, 'server/src/server.js')], { cwd: dir, env });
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

    return {
        url: `https://localhost:${port}`,
        output: () => output,
        stop: async () => {
            if (child.exitCode === null && child.signalCode === null) {
                await new Promise(done => { child.once('exit', done); child.kill(); });
            }
            fs.rmSync(dir, { recursive: true, force: true });
        },
    };
}

const sockets = [];

const connect = (url) => new Promise((resolve, reject) => {
    const socket = io(url, { agent, reconnection: false });
    sockets.push(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
});

/** Waits until `check` returns something truthy. */
async function until(check, timeout = 5000) {
    const end = Date.now() + timeout;
    for (;;) {
        const value = check();
        if (value) return value;
        if (Date.now() > end) throw new Error('timeout');
        await sleep(20);
    }
}

/**
 * Connects a screen without registering it.
 *
 * @param {string} url
 * @param {{ answers?: boolean }} [options] - `answers: false` ignores `presenceCheck`.
 */
async function openScreen(url, { answers = true } = {}) {
    const socket = await connect(url);
    const screen = { socket, commands: [], events: [], probes: 0, disconnectReason: null };
    socket.onAny(event => screen.events.push(event));
    socket.on('videoCommand', command => screen.commands.push(command));
    socket.on('presenceCheck', (ack) => { screen.probes++; if (answers) ack(); });
    socket.on('disconnect', (reason) => { screen.disconnectReason = reason; });
    return screen;
}

/**
 * Connects a screen, registers it and waits for its `updateState`.
 *
 * @param {string} url
 * @param {{ nickname: string, suggestedId?: string|null, clientSecret?: unknown }} payload
 * @param {{ answers?: boolean }} [options]
 */
async function register(url, payload, options) {
    const screen = await openScreen(url, options);
    screen.socket.emit('registerClient', { suggestedId: null, ...payload });
    screen.state = await until(() => screen.commands[0]);
    screen.id = screen.state.clientId;
    return screen;
}

const getClients = (url) => new Promise((resolve, reject) => {
    https.get(`${url}/api/clients`, { agent }, (res) => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve(JSON.parse(body)));
    }).on('error', reject);
});

const findClient = async (url, clientId) => (await getClients(url)).find(c => c.clientId === clientId);

/** Disconnects a screen and waits until the server has noticed. */
async function leave(url, screen) {
    screen.socket.close();
    for (let i = 0; i < 100; i++) {
        if ((await findClient(url, screen.id)).status === 'Disconnesso') return;
        await sleep(20);
    }
    throw new Error('still connected');
}

after(() => { sockets.forEach(socket => socket.close()); });

describe('reconnection (CR-10)', () => {
    let server;
    before(async () => { server = await startServer(); });
    after(async () => { await server.stop(); });

    test('a screen takes its record back from a dead socket', async () => {
        const clientSecret = newSecret();
        const dead = await register(server.url, { nickname: 'Palco', clientSecret }, { answers: false });
        const admin = await connect(server.url);
        admin.emit('adminCommand', { targetClientId: dead.id, command: 'changeVideoAndPlay', videoId: 'b.mp4' });
        admin.emit('adminCommand', { targetClientId: dead.id, command: 'setOpacity', opacity: 0.4 });
        await until(() => dead.commands.length === 3);
        const before = (await getClients(server.url)).length;

        const back = await register(server.url, { nickname: 'Palco', suggestedId: dead.id, clientSecret });
        assert.equal(dead.probes, 1);
        assert.equal(back.id, dead.id);
        assert.equal(back.state.nickname, 'Palco');
        assert.equal(back.state.videoFilename, 'b.mp4');
        assert.equal(back.state.opacity, 0.4);
        assert.equal(back.state.clientVideoStatus, 'playing');
        assert.equal(back.state.extraWindow, false);

        await until(() => dead.disconnectReason);
        // A transport close, after which a real page reconnects by itself.
        assert.equal(dead.disconnectReason, 'transport close');
        await sleep(200);
        const list = await getClients(server.url);
        assert.equal(list.length, before);
        const records = list.filter(c => c.nickname.startsWith('Palco'));
        assert.equal(records.length, 1);
        assert.equal(records[0].status, 'Connesso');
        assert.equal(records[0].socketId, back.socket.id);

        admin.emit('adminCommand', { targetClientId: dead.id, command: 'pause' });
        await until(() => back.commands.length === 2);
        assert.equal(back.commands[1].command, 'pause');
    });

    test('a live window keeps its record, the second one gets a new id', async () => {
        const clientSecret = newSecret();
        const first = await register(server.url, { nickname: 'Finestra', clientSecret });
        const second = await register(server.url, { nickname: 'Finestra', suggestedId: first.id, clientSecret });
        assert.equal(first.probes, 1);
        assert.notEqual(second.id, first.id);
        assert.match(second.state.nickname, /^Finestra-\d+$/);
        // The page must know it before saving the nickname.
        assert.equal(first.state.extraWindow, false);
        assert.equal(second.state.extraWindow, true);
        await until(() => second.events.includes('nicknameUpdated'));
        assert.ok(second.events.indexOf('videoCommand') < second.events.indexOf('nicknameUpdated'));
        const record = await findClient(server.url, first.id);
        assert.equal(record.socketId, first.socket.id);
        assert.equal(record.nickname, 'Finestra');
        assert.equal(record.status, 'Connesso');
        assert.equal(first.disconnectReason, null);
        assert.equal(first.commands.length, 1);
    });

    test('a protected id is refused without the right secret, connected or not', async () => {
        const owner = await register(server.url, { nickname: 'Protetto', clientSecret: newSecret() });
        const attempts = [newSecret(), undefined, 'short', `${newSecret()}!`, 42];

        for (const connected of [true, false]) {
            if (!connected) await leave(server.url, owner);
            for (const clientSecret of attempts) {
                const other = await register(server.url, { nickname: 'Intruso', suggestedId: owner.id, clientSecret });
                assert.notEqual(other.id, owner.id, `secret ${clientSecret}, connected ${connected}`);
                // Not an extra window: the id it had is lost, the new one replaces it.
                assert.equal(other.state.extraWindow, false);
                other.socket.close();
            }
        }
        assert.equal(owner.probes, 0);
        assert.equal((await findClient(server.url, owner.id)).nickname, 'Protetto');
    });

    test('a disconnected protected record is reattached with the right secret', async () => {
        const clientSecret = newSecret();
        const first = await register(server.url, { nickname: 'Ritorno', clientSecret });
        await leave(server.url, first);
        const back = await register(server.url, { nickname: 'Ritorno', suggestedId: first.id, clientSecret });
        assert.equal(back.id, first.id);
        assert.equal(back.state.nickname, 'Ritorno');
    });

    test('screens without a secret behave as before', async () => {
        const old = await register(server.url, { nickname: 'Vecchio' }, { answers: false });
        const clientSecret = newSecret();

        // Connected: new id, with or without a secret, and nobody is probed.
        for (const secret of [undefined, clientSecret]) {
            const other = await register(server.url, { nickname: 'Altro', suggestedId: old.id, clientSecret: secret });
            assert.notEqual(other.id, old.id);
        }
        assert.equal(old.probes, 0);

        // Disconnected: reattached.
        await leave(server.url, old);
        const back = await register(server.url, { nickname: 'Vecchio', suggestedId: old.id });
        assert.equal(back.id, old.id);

        // The first secret presented on a reattach protects the record.
        await leave(server.url, back);
        const upgraded = await register(server.url, { nickname: 'Vecchio', suggestedId: old.id, clientSecret });
        assert.equal(upgraded.id, old.id);
        await leave(server.url, upgraded);
        const without = await register(server.url, { nickname: 'Vecchio', suggestedId: old.id });
        assert.notEqual(without.id, old.id);
    });

    test('an unknown suggested id is used and protected', async () => {
        const suggestedId = 'client-unknown00001';
        const clientSecret = newSecret();
        const first = await register(server.url, { nickname: 'Sconosciuto', suggestedId, clientSecret });
        assert.equal(first.id, suggestedId);
        await leave(server.url, first);
        const other = await register(server.url, { nickname: 'Sconosciuto', suggestedId });
        assert.notEqual(other.id, suggestedId);
    });

    test('a second registerClient during the probe is ignored', async () => {
        const clientSecret = newSecret();
        const dead = await register(server.url, { nickname: 'Doppio', clientSecret }, { answers: false });
        const before = (await getClients(server.url)).length;

        const back = await openScreen(server.url);
        const payload = { nickname: 'Doppio', suggestedId: dead.id, clientSecret };
        back.socket.emit('registerClient', payload);
        back.socket.emit('registerClient', payload);
        back.socket.emit('registerClient', { nickname: 'Doppio-bis', suggestedId: null });
        await sleep(AFTER_PROBE_MS);

        assert.equal(back.commands.length, 1);
        assert.equal(back.commands[0].clientId, dead.id);
        assert.equal((await getClients(server.url)).length, before);
    });

    test('a socket that leaves during the probe registers nothing', async () => {
        const clientSecret = newSecret();
        const dead = await register(server.url, { nickname: 'Sparito', clientSecret }, { answers: false });
        const before = await getClients(server.url);

        const gone = await openScreen(server.url);
        gone.socket.emit('registerClient', { nickname: 'Sparito', suggestedId: dead.id, clientSecret });
        await until(() => dead.probes === 1);
        gone.socket.close();
        await sleep(AFTER_PROBE_MS);

        assert.deepEqual(await getClients(server.url), before);
        assert.equal(dead.disconnectReason, null);
    });

    test('a nickname already in use is never cut in the middle of an emoji', async () => {
        const nickname = `x${'\u{1F600}'.repeat(31)}`;
        await register(server.url, { nickname });
        const { state } = await register(server.url, { nickname });
        assert.match(state.nickname, /-\d+$/);
        assert.ok(state.nickname.length <= 64);
        assert.ok(state.nickname.isWellFormed(), state.nickname);
    });

    test('a record that disconnects during the probe is reattached at once', async () => {
        const clientSecret = newSecret();
        const dead = await register(server.url, { nickname: 'Caduto', clientSecret }, { answers: false });
        const back = await openScreen(server.url);
        back.socket.emit('registerClient', { nickname: 'Caduto', suggestedId: dead.id, clientSecret });
        await until(() => dead.probes === 1);
        dead.socket.close();
        // Without waiting for the timeout of the probe: in the meantime the
        // screen would miss play and pause.
        const state = await until(() => back.commands[0], 1000);
        assert.equal(state.clientId, dead.id);
        assert.equal(state.nickname, 'Caduto');
        assert.equal((await findClient(server.url, dead.id)).status, 'Connesso');
    });

    test('two sockets reclaiming a dead record: only one gets it', async () => {
        const clientSecret = newSecret();
        const dead = await register(server.url, { nickname: 'Conteso', clientSecret }, { answers: false });
        const payload = { nickname: 'Conteso', suggestedId: dead.id, clientSecret };
        const contenders = [await openScreen(server.url), await openScreen(server.url)];
        contenders.forEach(screen => screen.socket.emit('registerClient', payload));
        await until(() => contenders.every(screen => screen.commands.length > 0));

        const ids = contenders.map(screen => screen.commands[0].clientId);
        assert.equal(ids.filter(id => id === dead.id).length, 1);
        assert.equal(new Set(ids).size, 2);
    });

    test('secrets and their hashes never leave the server', async () => {
        const admin = await connect(server.url);
        const lists = [];
        admin.on('clientListUpdate', list => lists.push(list));
        const clientSecret = newSecret();
        const wrong = newSecret();
        const first = await register(server.url, { nickname: 'Segreto', clientSecret });
        await register(server.url, { nickname: 'Segreto', suggestedId: first.id, clientSecret: wrong });
        await register(server.url, { nickname: 'Segreto', suggestedId: first.id, clientSecret });
        await until(() => lists.length >= 3);

        const seen = JSON.stringify(lists) + JSON.stringify(await getClients(server.url)) + server.output();
        for (const secret of [clientSecret, wrong]) {
            const hash = crypto.createHash('sha256').update(secret).digest();
            for (const form of [secret, hash.toString('hex'), hash.toString('base64'), hash.toString('base64url')]) {
                assert.ok(!seen.includes(form));
            }
        }
        assert.doesNotMatch(seen, /clientSecret|secretHash/i);
    });
});
