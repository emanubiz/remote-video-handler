/**
 * @file Persistence regression tests, CR-31 (`npm test`).
 *
 * Black-box for the restarts: the real server runs as a child process in a
 * temp folder, which is kept between runs; screens are Socket.IO clients. The
 * state store is also tested in-process.
 */

const { test, describe, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { io } = require('socket.io-client');
const stateStore = require('../src/services/state.store');

const REPO = path.resolve(__dirname, '..', '..');
const agent = new https.Agent({ rejectUnauthorized: false });
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const newSecret = () => crypto.randomBytes(32).toString('base64url');
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const posixOnly = { skip: process.platform === 'win32' };

/** @returns {Promise<number>} A free TCP port. */
const freeTcpPort = () => new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

const dirs = [];
const servers = [];
const sockets = [];

/** @returns {string} A new temp folder with two videos. */
function makeDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvh-persist-'));
    dirs.push(dir);
    fs.mkdirSync(path.join(dir, 'videos'));
    fs.writeFileSync(path.join(dir, 'videos', 'a.mp4'), 'not really a video');
    fs.writeFileSync(path.join(dir, 'videos', 'b.mp4'), 'not really a video');
    return dir;
}

const statePath = (dir) => path.join(dir, 'data', 'state.json');
const readState = (dir) => JSON.parse(fs.readFileSync(statePath(dir), 'utf8'));

function writeState(dir, content) {
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.writeFileSync(statePath(dir), typeof content === 'string' ? content : JSON.stringify(content));
}

/** A valid record of the state file. */
const storedClient = (suffix, extra = {}) => ({
    clientId: `client-${suffix}`,
    nickname: suffix,
    currentVideoId: 'b.mp4',
    currentVideoFilename: 'b.mp4',
    opacity: 0.5,
    clientVideoStatus: 'playing',
    disconnectedAt: 1000,
    secretHash: null,
    ...extra,
});

const stateOf = (clients, extra = {}) => ({ version: 1, savedAt: new Date().toISOString(), clients, ...extra });

/**
 * Starts the server in `dir` with the default `STATE_FILE`.
 *
 * @param {string} dir - Working directory, reused to simulate a restart.
 * @param {Record<string, string>} [extraEnv]
 */
async function startServer(dir, extraEnv = {}) {
    const port = await freeTcpPort();
    const env = { ...process.env };
    for (const name of ['ADMIN_TOKEN', 'ALLOWED_ORIGINS', 'MAX_CLIENTS', 'MAX_CONNECTIONS_PER_IP', 'CLIENT_EVENT_RATE',
        'ADMIN_EVENT_RATE', 'TLS_KEY_PATH', 'TLS_CERT_PATH', 'STATIC_DIR', 'STATE_FILE', 'LOG_LEVEL']) {
        delete env[name];
    }
    Object.assign(env, {
        PORT: String(port), HOST: '127.0.0.1', CERT_DIR: path.join(dir, 'cert'), VIDEOS_DIR: path.join(dir, 'videos'), ...extraEnv,
    });
    const child = spawn(process.execPath, [path.join(REPO, 'server/src/server.js')], { cwd: dir, env });
    const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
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
    const server = {
        url: `https://localhost:${port}`,
        output: () => output,
        /** @param {NodeJS.Signals} [signal] - The default is a hard kill. */
        stop: (signal = 'SIGKILL') => {
            if (child.exitCode === null && child.signalCode === null) child.kill(signal);
            return exited;
        },
    };
    servers.push(server);
    return server;
}

const connect = (url) => new Promise((resolve, reject) => {
    const socket = io(url, { agent, reconnection: false });
    sockets.push(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
});

/** Waits until `check` returns something truthy (errors count as "not yet"). */
async function until(check, timeout = 5000) {
    const end = Date.now() + timeout;
    for (;;) {
        try {
            const value = await check();
            if (value) return value;
        } catch (err) {
            if (Date.now() > end) throw err;
        }
        if (Date.now() > end) throw new Error('timeout');
        await sleep(20);
    }
}

/** Connects a screen, registers it and waits for its `updateState`. */
async function register(url, payload) {
    const socket = await connect(url);
    const commands = [];
    socket.on('videoCommand', command => commands.push(command));
    socket.emit('registerClient', { suggestedId: null, ...payload });
    const state = await until(() => commands[0]);
    return { socket, commands, state, id: state.clientId };
}

const getText = (url) => new Promise((resolve, reject) => {
    https.get(url, { agent }, (res) => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
});

const getClients = async (url) => JSON.parse((await getText(`${url}/api/clients`)).body);

/** Waits until the saved record of a client satisfies `check`. */
const saved = (dir, clientId, check = () => true) => until(() => {
    const record = readState(dir).clients.find(c => c.clientId === clientId);
    return record && check(record) && record;
});

afterEach(async () => {
    sockets.splice(0).forEach(socket => socket.close());
    await Promise.all(servers.splice(0).map(server => server.stop()));
});
after(() => { dirs.forEach(dir => fs.rmSync(dir, { recursive: true, force: true })); });

describe('persistence across restarts (CR-31)', () => {
    test('after a hard kill a screen gets back its id, nickname, video, opacity and playing status', async () => {
        const dir = makeDir();
        const clientSecret = newSecret();
        const first = await startServer(dir);
        const screen = await register(first.url, { nickname: 'Palco', clientSecret });
        const admin = await connect(first.url);
        admin.emit('adminCommand', { targetClientId: screen.id, command: 'changeVideoAndPlay', videoId: 'b.mp4' });
        admin.emit('adminCommand', { targetClientId: screen.id, command: 'setOpacity', opacity: 0.4 });
        await saved(dir, screen.id, c => c.opacity === 0.4 && c.clientVideoStatus === 'playing');
        await first.stop();

        const second = await startServer(dir);
        const [record, ...others] = await getClients(second.url);
        assert.equal(others.length, 0);
        assert.equal(record.clientId, screen.id);
        assert.equal(record.status, 'Disconnesso');
        assert.equal(record.socketId, null);
        assert.equal(record.videoDownloadStatus, 'pending');
        assert.deepEqual(record.downloadProgress, { cachedCount: 0, totalCount: 0 });

        const back = await register(second.url, { nickname: 'Palco', suggestedId: screen.id, clientSecret });
        assert.equal(back.id, screen.id);
        assert.equal(back.state.nickname, 'Palco');
        assert.equal(back.state.videoFilename, 'b.mp4');
        assert.equal(back.state.opacity, 0.4);
        assert.equal(back.state.clientVideoStatus, 'playing');
    });

    test('a protected id stays protected, and no secret is saved, served or logged', async () => {
        const dir = makeDir();
        const clientSecret = newSecret();
        const first = await startServer(dir, { LOG_LEVEL: 'debug' });
        const screen = await register(first.url, { nickname: 'Protetto', clientSecret });
        const record = await saved(dir, screen.id);
        assert.equal(record.secretHash, sha256(clientSecret));
        assert.deepEqual(Object.keys(record).sort(), ['clientId', 'clientVideoStatus', 'currentVideoFilename',
            'currentVideoId', 'disconnectedAt', 'nickname', 'opacity', 'secretHash'].concat('assigned').sort());
        const text = fs.readFileSync(statePath(dir), 'utf8');
        assert.ok(!text.includes(clientSecret));
        assert.ok(!text.includes(screen.socket.id));
        assert.doesNotMatch(text, /socketId/);
        if (process.platform !== 'win32') assert.equal(fs.statSync(statePath(dir)).mode & 0o777, 0o600);
        await first.stop();

        const second = await startServer(dir, { LOG_LEVEL: 'debug' });
        for (const secret of [undefined, newSecret()]) {
            const intruder = await register(second.url, { nickname: 'Intruso', suggestedId: screen.id, clientSecret: secret });
            assert.notEqual(intruder.id, screen.id);
        }
        const back = await register(second.url, { nickname: 'Protetto', suggestedId: screen.id, clientSecret });
        assert.equal(back.id, screen.id);

        const seen = (await getText(`${second.url}/api/clients`)).body + first.output() + second.output();
        assert.ok(!seen.includes(clientSecret));
        assert.ok(!seen.includes(sha256(clientSecret)));
        assert.doesNotMatch(seen, /secretHash/);
        assert.equal((await getText(`${second.url}/data/state.json`)).status, 404);
    });

    test('a change made to a disconnected screen survives the restart', async () => {
        const dir = makeDir();
        const first = await startServer(dir);
        const screen = await register(first.url, { nickname: 'Assente' });
        screen.socket.close();
        const gone = await saved(dir, screen.id, c => c.disconnectedAt !== null);
        assert.equal(gone.currentVideoFilename, 'a.mp4');
        const admin = await connect(first.url);
        admin.emit('adminCommand', { targetClientId: screen.id, command: 'changeVideo', videoId: 'b.mp4' });
        await saved(dir, screen.id, c => c.currentVideoFilename === 'b.mp4');
        await first.stop();

        const second = await startServer(dir);
        const back = await register(second.url, { nickname: 'Assente', suggestedId: screen.id });
        assert.equal(back.id, screen.id);
        assert.equal(back.state.videoFilename, 'b.mp4');
        assert.equal(back.state.clientVideoStatus, 'paused');
    });

    test('a video deleted between the two runs is replaced by the default one, paused', async () => {
        const dir = makeDir();
        writeState(dir, stateOf([storedClient('orfano')]));
        fs.rmSync(path.join(dir, 'videos', 'b.mp4'));
        const server = await startServer(dir);
        assert.equal((await getClients(server.url))[0].currentVideoFilename, 'b.mp4', 'not decided at load time');

        const back = await register(server.url, { nickname: 'orfano', suggestedId: 'client-orfano' });
        assert.equal(back.state.videoFilename, 'a.mp4');
        assert.equal(back.state.clientVideoStatus, 'paused');
        assert.equal(back.state.opacity, 0.5);
        assert.match(server.output(), /WARN .*il video "b\.mp4" non esiste più/);
    });

    test('an empty videos folder does not erase the assignment', async () => {
        const dir = makeDir();
        writeState(dir, stateOf([storedClient('attesa')]));
        fs.rmSync(path.join(dir, 'videos'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'videos'));
        const server = await startServer(dir);
        const back = await register(server.url, { nickname: 'attesa', suggestedId: 'client-attesa' });
        assert.equal(back.state.videoFilename, 'b.mp4');
        assert.equal(back.state.clientVideoStatus, 'playing');
    });

    for (const [name, content] of [
        // The parse error of V8 would quote the text around the damage.
        ['corrupt file', `{"version":1,"clients":[{"secretHash":"${'ab'.repeat(32)}" oops`],
        ['unknown version', stateOf([storedClient('futuro')], { version: 2 })],
        ['wrong structure', 'null'],
    ]) {
        test(`${name}: the server starts empty and sets the file aside`, async () => {
            const dir = makeDir();
            writeState(dir, content);
            const server = await startServer(dir);
            assert.deepEqual(await getClients(server.url), []);
            const aside = fs.readdirSync(path.join(dir, 'data')).filter(f => f.startsWith('state.json.corrupt-'));
            assert.equal(aside.length, 1);
            assert.equal(fs.readFileSync(path.join(dir, 'data', aside[0]), 'utf8'),
                typeof content === 'string' ? content : JSON.stringify(content));
            assert.match(server.output(), /ERROR \[STATE\] File di stato/);
            assert.doesNotMatch(server.output(), /abababab/);

            const screen = await register(server.url, { nickname: 'Nuovo' });
            await saved(dir, screen.id);
        });
    }

    test('bad records are dropped, the good ones are kept', async () => {
        const dir = makeDir();
        const bad = [
            null,
            'client-stringa',
            storedClient('x', { clientId: '__proto__' }),
            storedClient('x', { clientId: 'constructor' }),
            storedClient('nome', { nickname: '  ' }),
            storedClient('opaco', { opacity: 2 }),
            storedClient('stato', { clientVideoStatus: 'dancing' }),
            storedClient('video', { currentVideoId: 'v'.repeat(256) }),
            storedClient('tempo', { disconnectedAt: 'ieri' }),
            storedClient('hash', { secretHash: 'abc' }),
            storedClient('senza', { secretHash: undefined }),
            storedClient('primo', { nickname: 'doppione' }),
        ];
        const good = JSON.stringify(storedClient('primo'));
        const polluting = '{"__proto__":{"opacity":0},' + JSON.stringify(storedClient('secondo')).slice(1);
        writeState(dir, `{"version":1,"clients":[${good},${bad.map(r => JSON.stringify(r)).join(',')},${polluting}]}`);

        const server = await startServer(dir);
        const list = await getClients(server.url);
        assert.deepEqual(list.map(c => c.clientId), ['client-primo', 'client-secondo']);
        assert.equal(list[0].nickname, 'primo');
        assert.equal(list[1].opacity, 0.5);
        assert.match(server.output(), new RegExp(`${bad.length} record scartati`));
    });

    test('above MAX_CLIENTS the most recently seen are restored and evicted last', async () => {
        const dir = makeDir();
        const future = Date.now() + 1e9;
        writeState(dir, stateOf([
            storedClient('collegato', { disconnectedAt: null }),
            storedClient('vecchio', { disconnectedAt: 10 }),
            storedClient('futuro', { disconnectedAt: future }),
            storedClient('recente', { disconnectedAt: 5000 }),
        ]));
        const server = await startServer(dir, { MAX_CLIENTS: '3' });
        const ids = async () => (await getClients(server.url)).map(c => c.clientId);
        assert.deepEqual(await ids(), ['client-collegato', 'client-futuro', 'client-recente']);

        await register(server.url, { nickname: 'Nuovo1' });
        assert.deepEqual((await ids()).slice(0, 2), ['client-collegato', 'client-futuro']);
        // A screen that was connected left when the file was written: after the
        // record that had already been gone for long.
        await register(server.url, { nickname: 'Nuovo2' });
        const left = await ids();
        assert.ok(!left.includes('client-collegato'));
        assert.ok(left.includes('client-futuro'));
        assert.equal(left.length, 3);
    });

    // A write interrupted halfway is in `unit/state.store.test.js`: here the
    // kill almost never lands on one.
    test('a stream of changes does not postpone the writes, and the server restarts after a kill', async () => {
        const dir = makeDir();
        const clientSecret = newSecret();
        let suggestedId = null;
        for (let round = 0; round < 8; round++) {
            const server = await startServer(dir);
            const screen = await register(server.url, { nickname: 'Flusso', suggestedId, clientSecret });
            if (suggestedId) assert.equal(screen.id, suggestedId);
            suggestedId = screen.id;
            const admin = await connect(server.url);
            let step = 0;
            const stream = setInterval(() => {
                admin.emit('adminCommand', { targetClientId: 'all', command: 'setOpacity', opacity: (step++ % 97) / 100 });
            }, 5);
            try {
                // The changes never stop, yet they are written, again and again.
                let savedAt = (await until(() => readState(dir))).savedAt;
                for (let write = 0; write < 2; write++) {
                    savedAt = await until(() => {
                        const now = readState(dir).savedAt;
                        return now !== savedAt && now;
                    });
                }
                await sleep(round * 71);
                await server.stop();
                const record = readState(dir).clients.find(c => c.clientId === screen.id);
                assert.ok(record.opacity >= 0 && record.opacity <= 1);
            } finally {
                clearInterval(stream);
            }
            assert.doesNotMatch(server.output(), /File di stato|record scartati/);
            sockets.splice(0).forEach(socket => socket.close());
        }
    });

    test('STATE_FILE= writes nothing', async () => {
        const dir = makeDir();
        const server = await startServer(dir, { STATE_FILE: '' });
        const screen = await register(server.url, { nickname: 'Volatile' });
        const admin = await connect(server.url);
        admin.emit('adminCommand', { targetClientId: screen.id, command: 'setOpacity', opacity: 0.2 });
        await sleep(stateStore.WRITE_DELAY_MS + 500);
        assert.deepEqual(fs.readdirSync(dir).sort(), ['cert', 'videos']);
        assert.match(server.output(), /Persistenza dello stato disattivata/);
    });

    test('a STATE_FILE that cannot be written does not stop the server, and is written as soon as it can', async () => {
        const dir = makeDir();
        const server = await startServer(dir);
        // After the start, or on Linux persistence would be off altogether.
        fs.writeFileSync(path.join(dir, 'data'), 'a file where the folder should be');
        await register(server.url, { nickname: 'Primo' });
        await until(() => /Salvataggio dello stato fallito/.test(server.output()));
        await sleep(stateStore.WRITE_DELAY_MS * 3);
        const second = await register(server.url, { nickname: 'Secondo' });
        assert.equal((await getClients(server.url)).length, 2);
        assert.equal(server.output().match(/ERROR \[STATE\]/g).length, 1, 'not logged at every attempt');

        fs.rmSync(path.join(dir, 'data'));
        await saved(dir, second.id);
    });

    test('a STATE_FILE inside a served folder is refused', async () => {
        const dir = makeDir();
        for (const env of [
            { STATE_FILE: path.join(dir, 'videos', 'state.json') },
            { STATE_FILE: './static/data/state.json', STATIC_DIR: path.join(dir, 'static') },
        ]) {
            await assert.rejects(startServer(dir, env), /server exited \(1\)[\s\S]*servita via HTTP/);
        }
    });

    for (const signal of ['SIGTERM', 'SIGINT']) {
        test(`${signal} saves a change made just before and still ends by that signal`, posixOnly, async () => {
            const dir = makeDir();
            const server = await startServer(dir);
            const screen = await register(server.url, { nickname: 'Spegnimento' });
            await saved(dir, screen.id);
            const admin = await connect(server.url);
            admin.emit('adminCommand', { targetClientId: screen.id, command: 'setOpacity', opacity: 0.3 });
            await until(() => screen.commands.length === 2);
            assert.equal(readState(dir).clients[0].opacity, 1, 'still within the debounce delay');

            const exit = await server.stop(signal);
            assert.deepEqual(exit, { code: null, signal });
            assert.equal(readState(dir).clients[0].opacity, 0.3);
        });
    }
});

describe('state store', () => {
    const tempFile = () => path.join(makeDir(), 'data', 'state.json');
    const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

    test('flush writes the pending change at once, and only if something changed', async () => {
        const file = tempFile();
        let records = [];
        const writer = stateStore.createWriter(file, () => records, { delayMs: 60000 });
        writer.schedule();
        await writer.flush();
        assert.ok(!fs.existsSync(file), 'unchanged: not written');

        records = [{ n: 1 }];
        writer.schedule();
        await writer.flush();
        assert.equal(read(file).version, 1);
        assert.deepEqual(read(file).clients, records);
        assert.ok(!Number.isNaN(Date.parse(read(file).savedAt)));
        assert.deepEqual(fs.readdirSync(path.dirname(file)), ['state.json']);

        fs.rmSync(file);
        writer.schedule();
        await writer.flush();
        assert.ok(!fs.existsSync(file));
    });

    test('flush also saves a change made while a write is in progress', async () => {
        const file = tempFile();
        let records = [];
        const writer = stateStore.createWriter(file, () => records, { delayMs: 0 });
        records = [{ n: 1 }];
        writer.schedule();
        await sleep(1);
        records = [{ n: 2 }];
        writer.schedule();
        await writer.flush();
        assert.deepEqual(read(file).clients, records);
    });

    test('load tells a first start from a folder given as the file', async () => {
        const file = tempFile();
        assert.deepEqual(await stateStore.load(file), { clients: null, savedAt: null, writable: true });
        fs.mkdirSync(file, { recursive: true });
        assert.equal((await stateStore.load(file)).writable, false);
        assert.ok(fs.statSync(file).isDirectory(), 'left where it is');
    });
});
