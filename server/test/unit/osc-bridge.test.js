/**
 * @file OSC address parsing of the bridge (`docs/PROTOCOL.md#osc`), seen from
 * outside: the real bridge runs as a child process and talks to a stand-in
 * Socket.IO server in this process, which records what it receives. Each step
 * waits for an event or a log line, never for a delay.
 *
 * `/command/play`, unknown senders and the offline drop of an action command
 * are covered by `../security.test.js` and `../playback.test.js`.
 */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const dgram = require('node:dgram');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { Client: OscClient } = require('node-osc');
const { Server } = require('socket.io');
const selfsigned = require('selfsigned');
const { useTempCwd, CONFIG_VARS } = require('./helpers');

const cwd = useTempCwd();
const BRIDGE = path.resolve(__dirname, '..', '..', 'src', 'bridge', 'osc-bridge.js');

/** @returns {Promise<number>} A free UDP port. */
const freeUdpPort = () => new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    sock.once('error', reject);
    sock.bind(0, '127.0.0.1', () => { const { port } = sock.address(); sock.close(() => resolve(port)); });
});

/** Starts the bridge and resolves once its OSC port is open. */
async function startBridge(env) {
    const port = await freeUdpPort();
    const clean = { ...process.env };
    CONFIG_VARS.forEach(name => delete clean[name]);
    const child = spawn(process.execPath, [BRIDGE], {
        cwd,
        env: { ...clean, OSC_LISTEN_HOST: '127.0.0.1', OSC_LISTEN_PORT: String(port), ...env },
    });
    const output = new EventEmitter();
    let text = '';
    const onData = (chunk) => { text += chunk; output.emit('data'); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const client = new OscClient('127.0.0.1', port);
    let read = 0;

    const bridge = {
        send: (address, ...args) => new Promise((resolve, reject) => {
            client.send(address, ...args, err => (err ? reject(err) : resolve()));
        }),
        /** Waits for a log line not matched before, and returns the match. */
        async logs(pattern) {
            const signal = AbortSignal.timeout(10000);
            for (;;) {
                const match = pattern.exec(text.slice(read));
                if (match) {
                    read += match.index + match[0].length;
                    return match;
                }
                await once(output, 'data', { signal }).catch(() => {
                    throw new Error(`no ${pattern} in the bridge log:\n${text}`);
                });
            }
        },
        async stop() {
            await client.close();
            if (child.exitCode === null && child.signalCode === null) {
                const exited = once(child, 'exit');
                child.kill();
                await exited;
            }
        },
    };
    await bridge.logs(/Server OSC in ascolto/);
    return bridge;
}

describe('OSC addresses, bridge connected', () => {
    const received = new EventEmitter();
    const inbox = [];
    let io;
    let bridge;

    /** The next event the bridge sent to the server, in order. */
    async function next() {
        if (inbox.length === 0) await once(received, 'event', { signal: AbortSignal.timeout(10000) });
        return inbox.shift();
    }
    const command = (targetClientId, name, videoId = null, opacity = null) =>
        ['adminCommand', { targetClientId, command: name, videoId, opacity }];

    before(async () => {
        const pems = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], { keySize: 2048 });
        const certPath = path.join(cwd, 'server.crt');
        fs.writeFileSync(certPath, pems.cert);
        const server = https.createServer({ key: pems.private, cert: pems.cert });
        io = new Server(server);
        io.on('connection', (socket) => {
            socket.onAny((...event) => { inbox.push(event); received.emit('event'); });
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        bridge = await startBridge({
            BRIDGE_SERVER_URL: `https://127.0.0.1:${server.address().port}`, TLS_CERT_PATH: certPath,
        });
        assert.deepEqual(await next(), ['requestAdminStateSync'], 'sent on connection');
    });

    after(async () => {
        if (bridge) await bridge.stop();
        if (io) await io.close();
    });

    test('pause, on every screen by default', async () => {
        await bridge.send('/command/pause');
        assert.deepEqual(await next(), command('all', 'pause'));
    });

    test('changeVideo and changeVideoAndPlay carry the video id', async () => {
        await bridge.send('/command/changeVideo', 'intro.mp4');
        assert.deepEqual(await next(), command('all', 'changeVideo', 'intro.mp4'));
        await bridge.send('/command/changeVideoAndPlay', 'outro loop.webm');
        assert.deepEqual(await next(), command('all', 'changeVideoAndPlay', 'outro loop.webm'));
    });

    test('a video command without argument sends a null video, for the server to refuse', async () => {
        await bridge.send('/command/changeVideo');
        assert.deepEqual(await next(), command('all', 'changeVideo'));
        await bridge.send('/command/changeVideoAndPlay', '');
        assert.deepEqual(await next(), command('all', 'changeVideoAndPlay'));
    });

    test('setOpacity sends a number, also from a string', async () => {
        for (const [argument, opacity] of [[0.5, 0.5], [0, 0], [1, 1], ['0.25', 0.25]]) {
            await bridge.send('/command/setOpacity', argument);
            assert.deepEqual(await next(), command('all', 'setOpacity', null, opacity), String(argument));
        }
    });

    test('setOpacity without a usable argument sends null, for the server to refuse', async () => {
        for (const args of [[], ['full']]) {
            await bridge.send('/command/setOpacity', ...args);
            assert.deepEqual(await next(), command('all', 'setOpacity'), JSON.stringify(args));
        }
    });

    test('setTarget sets the target of the following commands', async () => {
        await bridge.send('/command/setTarget', 'Schermo 1');
        await bridge.send('/command/pause');
        await bridge.send('/command/setOpacity', 0.5);
        assert.deepEqual(await next(), command('Schermo 1', 'pause'));
        assert.deepEqual(await next(), command('Schermo 1', 'setOpacity', null, 0.5));
    });

    test('setTarget turns a number into text; no argument or an empty one means "all"', async () => {
        for (const [args, target] of [[[7], '7'], [[], 'all'], [[0], '0'], [[''], 'all']]) {
            await bridge.send('/command/setTarget', ...args);
            await bridge.send('/command/pause');
            assert.deepEqual(await next(), command(target, 'pause'), JSON.stringify(args));
        }
    });

    test('the clip trigger plays video2.mp4 on the current target', async () => {
        await bridge.send('/command/setTarget', 'Palco');
        await bridge.send('/composition/layers/1/clips/1/connect', 1);
        assert.deepEqual(await next(), command('Palco', 'changeVideoAndPlay', 'video2.mp4'));
        await bridge.send('/command/setTarget', 'all');
    });

    test('getVideos asks for the list and logs it', async () => {
        await bridge.send('/command/getVideos');
        assert.deepEqual(await next(), ['requestVideoList']);
        io.emit('videoListUpdate', [{ filename: 'a.mp4' }, { filename: 'b.mp4' }]);
        await bridge.logs(/Video: a\.mp4, b\.mp4/);
    });

    test('getTargets logs the clients of the last list, without asking the server', async () => {
        io.emit('clientListUpdate', [{ clientId: 'client-a', status: 'Connesso' }, { clientId: 'client-b', status: 'Disconnesso' }]);
        await bridge.logs(/Sync \| Client registrati: 2/);
        await bridge.send('/command/getTargets');
        await bridge.logs(/Target disponibili: 2[\s\S]*client-a \(Connesso\), client-b \(Disconnesso\)/);
        await bridge.send('/command/pause');
        assert.deepEqual(await next(), command('all', 'pause'), 'nothing else was sent before it');
    });

    test('unknown addresses are logged and not forwarded', async () => {
        const unknown = ['/command/stop', '/command/Play', '/command/play/now', '/composition/layers/1/clips/2/connect', '/constructor'];
        for (const address of unknown) {
            await bridge.send(address);
            await bridge.logs(new RegExp(`Indirizzo OSC non riconosciuto: ${address}\\s`));
        }
        await bridge.send('/command/pause');
        assert.deepEqual(await next(), command('all', 'pause'));
    });
});

describe('OSC addresses, bridge not connected', () => {
    let bridge;

    before(async () => {
        // Nothing listens on port 1: the bridge stays disconnected.
        bridge = await startBridge({ BRIDGE_SERVER_URL: 'https://127.0.0.1:1', TLS_CERT_PATH: path.join(cwd, 'none.crt') });
    });
    after(async () => { if (bridge) await bridge.stop(); });

    test('setTarget and getTargets still work', async () => {
        await bridge.send('/command/setTarget', 'Sala');
        await bridge.logs(/impostato a: "Sala"/);
        await bridge.send('/command/getTargets');
        await bridge.logs(/Target disponibili: 0/);
    });

    test('getVideos and clip triggers are dropped with a warning', async () => {
        await bridge.send('/command/getVideos');
        await bridge.logs(/WARN .*\/command\/getVideos ignorato/);
        await bridge.send('/composition/layers/1/clips/1/connect');
        await bridge.logs(/WARN .*OSC ignorato \(bridge disconnesso\): changeVideoAndPlay -> /);
    });
});
