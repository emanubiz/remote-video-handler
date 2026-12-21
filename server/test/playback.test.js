/**
 * @file Functional playback and OSC bridge regression tests (`npm test`).
 *
 * Covers the Phase 1 fixes documented in `docs/REMEDIATION_PLAN.md`:
 * - nickname lookup prefers a connected screen over an older disconnected record;
 * - unknown video commands are not forwarded to screens;
 * - OSC cues received while the bridge is disconnected are dropped instead of
 *   being buffered and replayed after reconnection.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const dgram = require('node:dgram');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { Client: OscClient } = require('node-osc');

const REPO = path.resolve(__dirname, '..', '..');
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
                    stop: () => new Promise(done => {
                        if (child.exitCode !== null || child.signalCode !== null) return done();
                        child.once('exit', () => done());
                        child.kill();
                    }),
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

function sendOsc(port, address, ...args) {
    return new Promise((resolve, reject) => {
        const client = new OscClient('127.0.0.1', port);
        client.send(address, ...args, (err) => {
            client.close();
            if (err) reject(err);
            else resolve();
        });
    });
}

describe('clients.service nickname resolution and video validation', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvh-playback-svc-'));
    const videosDir = path.join(dir, 'videos');
    fs.mkdirSync(videosDir);
    fs.writeFileSync(path.join(videosDir, 'a.mp4'), 'video a');
    fs.writeFileSync(path.join(videosDir, 'b.mp4'), 'video b');
    process.env.VIDEOS_DIR = videosDir;

    const clientsService = require('../src/services/clients.service');

    test('getClientByNickname prefers connected screen over disconnected one', () => {
        clientsService.registerClient('client-old0000001', 'sock-old', 'Stage');
        clientsService.disconnectClient('sock-old');
        clientsService.registerClient('client-new0000002', 'sock-new', 'Stage');

        const found = clientsService.getClientByNickname('Stage');
        assert.equal(found.clientId, 'client-new0000002');
        assert.equal(found.socketId, 'sock-new');

        const updated = clientsService.handleAdminCommand('Stage', 'play', null, null);
        assert.equal(updated.length, 1);
        assert.equal(updated[0].clientId, 'client-new0000002');
        assert.equal(updated[0].clientVideoStatus, 'playing');

        // Also verify video-change commands target the connected screen.
        const changed = clientsService.handleAdminCommand('Stage', 'changeVideoAndPlay', 'b.mp4', null);
        assert.equal(changed.length, 1);
        assert.equal(changed[0].clientId, 'client-new0000002');
        assert.equal(changed[0].currentVideoFilename, 'b.mp4');
    });

    test('getClientByNickname falls back to disconnected client when none is connected', () => {
        clientsService.registerClient('client-only000003', 'sock-only', 'Lobby');
        clientsService.disconnectClient('sock-only');

        const found = clientsService.getClientByNickname('Lobby');
        assert.equal(found.clientId, 'client-only000003');
    });

    test('handleAdminCommand ignores non-existent video without notifying targets', () => {
        clientsService.registerClient('client-vid0000004', 'sock-vid', 'Wall');
        const before = clientsService.getClientById('client-vid0000004').currentVideoFilename;
        const updated = clientsService.handleAdminCommand('client-vid0000004', 'changeVideoAndPlay', 'does-not-exist.mp4', null);
        assert.equal(updated.length, 0);
        assert.equal(clientsService.getClientById('client-vid0000004').currentVideoFilename, before);
        fs.rmSync(dir, { recursive: true, force: true });
    });
});

describe('osc-bridge offline cue drop', () => {
    test('drops OSC commands while disconnected instead of buffering for replay', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvh-bridge-drop-'));
        const videosDir = path.join(dir, 'videos');
        fs.mkdirSync(videosDir);
        fs.writeFileSync(path.join(videosDir, 'a.mp4'), 'video a');

        const port = await freeTcpPort();
        const udpPort = await freeUdpPort();
        const bridge = await startProcess('server/src/bridge/osc-bridge.js', {
            BRIDGE_SERVER_URL: `https://localhost:${port}`,
            OSC_LISTEN_HOST: '127.0.0.1',
            OSC_LISTEN_PORT: String(udpPort),
            TLS_CERT_PATH: path.join(dir, 'cert', 'server.crt'),
        }, /Server OSC in ascolto/, dir);

        try {
            await sendOsc(udpPort, '/command/play');
            await sleep(300);
            assert.match(bridge.output(), /OSC ignorato \(bridge disconnesso\): play/);

            // Now start the server and make sure the dropped cue is NOT replayed.
            const server = await startProcess('server/src/server.js', {
                PORT: String(port),
                HOST: '127.0.0.1',
                CERT_DIR: path.join(dir, 'cert'),
                VIDEOS_DIR: videosDir,
            }, /Server HTTPS in ascolto/, dir);

            try {
                await sleep(4500);
                assert.doesNotMatch(server.output(), /Comando admin: "play"/);
            } finally {
                await server.stop();
            }
        } finally {
            await bridge.stop();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
