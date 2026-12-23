/**
 * @file Unit tests of the client registry (`services/clients.service.js`).
 * Every test starts from an empty registry and its own videos folder; the
 * clock is mocked where the order of disconnections matters.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { useTempCwd, load } = require('./helpers');

const cwd = useTempCwd();
const SECRET = 's'.repeat(43);
const OTHER_SECRET = 'o'.repeat(43);

/** A new, empty registry over a folder holding `videos`. */
function setup({ videos = ['b.mp4', 'a.mp4'], env = {} } = {}) {
    const dir = fs.mkdtempSync(path.join(cwd, 'videos-'));
    videos.forEach(name => fs.writeFileSync(path.join(dir, name), 'x'));
    const service = load('services/clients.service', { LOG_LEVEL: 'silent', VIDEOS_DIR: dir, ...env });
    return { service, dir };
}

/** Three screens: `uno` and `due` connected, `tre` disconnected. */
function threeScreens() {
    const { service, dir } = setup();
    service.registerClient('client-1', 's1', 'uno');
    service.registerClient('client-2', 's2', 'due');
    service.registerClient('client-3', 's3', 'tre');
    service.disconnectClient('s3');
    return { service, dir };
}

const ids = (list) => list.map(client => client.clientId);

describe('registration', () => {
    test('a new screen starts connected, paused, opaque, on the first video', () => {
        const { service } = setup();
        const client = service.registerClient('client-1', 's1', 'uno');
        assert.deepEqual(client, {
            clientId: 'client-1',
            socketId: 's1',
            nickname: 'uno',
            status: 'Connesso',
            currentVideoId: 'a.mp4',
            currentVideoFilename: 'a.mp4',
            opacity: 1,
            clientVideoStatus: 'paused',
            videoDownloadStatus: 'pending',
            downloadProgress: { cachedCount: 0, totalCount: 0 },
        });
        assert.equal(service.getClientById('client-1'), client);
        assert.equal(service.getClientById('client-nobody'), undefined);
    });

    test('has no video when the folder is empty', () => {
        const { service } = setup({ videos: [] });
        const client = service.registerClient('client-1', 's1', 'uno');
        assert.equal(client.currentVideoId, null);
        assert.equal(client.currentVideoFilename, null);
    });

    test('a returning screen keeps its state on the new socket, without a duplicate', () => {
        const { service } = setup();
        service.registerClient('client-1', 's1', 'uno');
        service.handleAdminCommand('client-1', 'changeVideoAndPlay', 'b.mp4', null);
        service.handleAdminCommand('client-1', 'setOpacity', null, 0.3);
        service.disconnectClient('s1');
        const back = service.registerClient('client-1', 's9', 'uno bis');
        assert.equal(back.status, 'Connesso');
        assert.equal(back.socketId, 's9');
        assert.equal(back.nickname, 'uno bis');
        assert.equal(back.currentVideoFilename, 'b.mp4');
        assert.equal(back.clientVideoStatus, 'playing');
        assert.equal(back.opacity, 0.3);
        assert.equal(service.getClientsListForApi().length, 1);
    });

    test('gets the first video if it had none', () => {
        const { service, dir } = setup({ videos: [] });
        service.registerClient('client-1', 's1', 'uno');
        fs.writeFileSync(path.join(dir, 'z.mp4'), 'x');
        assert.equal(service.registerClient('client-1', 's2', 'uno').currentVideoFilename, 'z.mp4');
    });

    test('a removed video is replaced by the first one, paused; an empty folder changes nothing', () => {
        const { service, dir } = setup();
        service.registerClient('client-1', 's1', 'uno');
        service.handleAdminCommand('client-1', 'changeVideoAndPlay', 'b.mp4', null);
        fs.rmSync(path.join(dir, 'a.mp4'));
        fs.rmSync(path.join(dir, 'b.mp4'));
        const waiting = service.registerClient('client-1', 's2', 'uno');
        assert.deepEqual([waiting.currentVideoFilename, waiting.clientVideoStatus], ['b.mp4', 'playing']);
        fs.writeFileSync(path.join(dir, 'c.mp4'), 'x');
        const moved = service.registerClient('client-1', 's3', 'uno');
        assert.deepEqual([moved.currentVideoFilename, moved.clientVideoStatus], ['c.mp4', 'paused']);
    });

    test('a nickname in use gets a suffix that is free too', (t) => {
        const { service } = setup();
        const long = 'x'.repeat(64);
        ['Palco', 'Palco-0', long].forEach((name, n) => service.registerClient(`client-${n}`, `s${n}`, name));
        const draws = [0, 0.0425, 0];
        t.mock.method(Math, 'random', () => draws.shift());
        assert.equal(service.uniqueNickname('Libero', 'client-new'), 'Libero');
        assert.equal(service.uniqueNickname('Palco', 'client-0'), 'Palco', 'its own');
        // The first draw gives "Palco-0", taken; the second is out of 2000.
        assert.equal(service.uniqueNickname('Palco', 'client-new'), 'Palco-85');
        assert.equal(service.uniqueNickname(long, 'client-new'), `${'x'.repeat(62)}-0`);
    });

    test('the error of a screen is forgotten when its video plays', () => {
        const { service } = setup();
        const client = service.registerClient('client-1', 's1', 'uno');
        service.updateClientStatus('client-1', { clientVideoStatus: 'unknown', error: 'guasto' });
        service.updateClientStatus('client-1', { opacity: 0.5 });
        assert.equal(client.error, 'guasto');
        service.updateClientStatus('client-1', { clientVideoStatus: 'playing' });
        assert.equal(client.error, null);
    });

    test('the error of a screen is forgotten when it registers again or gets a video', () => {
        const { service } = setup();
        const client = service.registerClient('client-1', 's1', 'uno');
        const fail = () => service.updateClientStatus('client-1', { clientVideoStatus: 'unknown', error: 'guasto' });
        fail();
        service.registerClient('client-1', 's2', 'uno');
        assert.equal(client.error, null);
        fail();
        service.handleAdminCommand('client-1', 'pause', null, null);
        assert.equal(client.error, 'guasto', 'still not working');
        service.handleAdminCommand('client-1', 'changeVideo', 'b.mp4', null);
        assert.equal(client.error, null);
    });

    test('id and file name of the video are always of the same video', () => {
        const { service } = setup();
        service.registerClient('client-1', 's1', 'uno');
        service.updateClientStatus('client-1', { currentVideoId: 'b.mp4' });
        const back = service.registerClient('client-1', 's2', 'uno');
        assert.deepEqual([back.currentVideoId, back.currentVideoFilename], ['b.mp4', 'b.mp4']);
    });

    test('knows which ids and nicknames are held by connected screens', () => {
        const { service } = threeScreens();
        assert.equal(service.isClientIdAlreadyConnected('client-1'), true);
        assert.equal(service.isClientIdAlreadyConnected('client-3'), false);
        assert.equal(service.isClientIdAlreadyConnected('client-9'), false);
        assert.equal(service.isNicknameInUse('uno'), true);
        assert.equal(service.isNicknameInUse('uno', 'client-1'), false);
        assert.equal(service.isNicknameInUse('tre'), false);
    });
});

describe('secrets', () => {
    test('a secret protects a known client and is never replaced', () => {
        const { service } = setup();
        service.registerClient('client-1', 's1', 'uno');
        assert.equal(service.hasClientSecret('client-1'), false);
        service.setClientSecret('client-1', null);
        assert.equal(service.hasClientSecret('client-1'), false);
        service.setClientSecret('client-1', SECRET);
        service.setClientSecret('client-1', OTHER_SECRET);
        assert.equal(service.hasClientSecret('client-1'), true);
        assert.equal(service.matchesClientSecret('client-1', SECRET), true);
        assert.equal(service.matchesClientSecret('client-1', OTHER_SECRET), false);
        assert.equal(service.matchesClientSecret('client-1', null), false);
    });

    test('nothing is stored for an unknown client', () => {
        const { service } = setup();
        service.setClientSecret('client-9', SECRET);
        assert.equal(service.hasClientSecret('client-9'), false);
        assert.equal(service.matchesClientSecret('client-9', SECRET), false);
    });

    test('the list for the admins holds neither secrets nor hashes', () => {
        const { service } = setup();
        service.registerClient('client-1', 's1', 'uno');
        service.setClientSecret('client-1', SECRET);
        service.disconnectClient('s1');
        const sent = JSON.stringify(service.getClientsListForApi());
        const hash = crypto.createHash('sha256').update(SECRET).digest();
        for (const form of [SECRET, hash.toString('hex'), hash.toString('base64'), JSON.stringify(hash)]) {
            assert.ok(!sent.includes(form));
        }
        assert.doesNotMatch(sent, /secret|hash/i);
    });
});

describe('status reports', () => {
    test('are merged: fields not sent keep their value', () => {
        const { service } = setup();
        service.registerClient('client-1', 's1', 'uno');
        service.updateClientStatus('client-1', { clientVideoStatus: 'playing', opacity: 0.2 });
        service.updateClientStatus('client-1', { error: 'boom' });
        const client = service.getClientById('client-1');
        assert.equal(client.clientVideoStatus, 'playing');
        assert.equal(client.opacity, 0.2);
        assert.equal(client.error, 'boom');
        assert.equal(client.currentVideoFilename, 'a.mp4');
    });

    test('of an unknown client are ignored', () => {
        const { service } = setup();
        service.updateClientStatus('client-9', { opacity: 0 });
        assert.deepEqual(service.getClientsListForApi(), []);
    });

    test('cannot take the nickname of a connected screen, but the rest is applied', () => {
        const { service } = threeScreens();
        const update = { nickname: 'due', opacity: 0.1 };
        service.updateClientStatus('client-1', update);
        assert.equal(service.getClientById('client-1').nickname, 'uno');
        assert.equal(service.getClientById('client-1').opacity, 0.1);
        assert.equal(update.nickname, 'due', 'the report passed in is not modified');
    });

    test('can take the nickname of a disconnected screen', () => {
        const { service } = threeScreens();
        service.updateClientStatus('client-1', { nickname: 'tre' });
        assert.equal(service.getClientById('client-1').nickname, 'tre');
    });
});

describe('admin commands', () => {
    test('play, pause and setOpacity on "all" reach connected screens only', () => {
        const { service } = threeScreens();
        const offline = () => service.getClientById('client-3');

        assert.deepEqual(ids(service.handleAdminCommand('all', 'play', null, null)), ['client-1', 'client-2']);
        assert.equal(service.getClientById('client-2').clientVideoStatus, 'playing');
        assert.equal(offline().clientVideoStatus, 'paused');

        assert.deepEqual(ids(service.handleAdminCommand('all', 'pause', null, null)), ['client-1', 'client-2']);
        assert.equal(service.getClientById('client-1').clientVideoStatus, 'paused');

        assert.deepEqual(ids(service.handleAdminCommand('all', 'setOpacity', null, 0)), ['client-1', 'client-2']);
        assert.equal(service.getClientById('client-1').opacity, 0);
        assert.equal(offline().opacity, 1);
    });

    test('video changes are stored for disconnected screens too', () => {
        const { service } = threeScreens();
        assert.deepEqual(ids(service.handleAdminCommand('all', 'changeVideoAndPlay', 'b.mp4', null)),
            ['client-1', 'client-2', 'client-3']);
        assert.equal(service.getClientById('client-3').currentVideoFilename, 'b.mp4');
        assert.equal(service.getClientById('client-3').clientVideoStatus, 'playing');

        service.handleAdminCommand('client-3', 'changeVideo', 'a.mp4', null);
        assert.equal(service.getClientById('client-3').currentVideoId, 'a.mp4');
        assert.equal(service.getClientById('client-3').clientVideoStatus, 'paused');
    });

    test('a command for one screen leaves the others alone, by id or by nickname', () => {
        for (const target of ['client-2', 'due']) {
            const { service } = threeScreens();
            assert.deepEqual(ids(service.handleAdminCommand(target, 'setOpacity', null, 0.5)), ['client-2']);
            assert.deepEqual(service.getClientsListForApi().map(c => c.opacity), [1, 0.5, 1]);
        }
    });

    test('an id wins over a nickname that looks the same', () => {
        const { service } = setup();
        service.registerClient('client-1', 's1', 'uno');
        service.registerClient('client-2', 's2', 'client-1');
        assert.deepEqual(ids(service.handleAdminCommand('client-1', 'play', null, null)), ['client-1']);
    });

    test('a nickname shared by old records means the connected screen, or the last one seen', (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 1000 });
        const { service } = setup();
        const target = () => ids(service.handleAdminCommand('Palco', 'changeVideo', 'b.mp4', null));
        for (const n of [1, 2, 3]) service.registerClient(`client-${n}`, `s${n}`, 'Palco');
        service.disconnectClient('s1');
        t.mock.timers.tick(1000);
        service.disconnectClient('s3');
        assert.deepEqual(target(), ['client-2'], 'connected');
        t.mock.timers.tick(1000);
        service.disconnectClient('s2');
        assert.deepEqual(target(), ['client-2'], 'last seen, neither the first nor the last record');

        // After a restart too.
        const restarted = setup().service;
        restarted.restoreClients(service.exportClients(), 9000);
        assert.deepEqual(ids(restarted.handleAdminCommand('Palco', 'changeVideo', 'b.mp4', null)), ['client-2']);
    });

    test('an unknown target changes nothing', () => {
        const { service } = threeScreens();
        const before = structuredClone(service.getClientsListForApi());
        for (const target of ['nobody', 'ALL', '__proto__', 'constructor']) {
            assert.deepEqual(service.handleAdminCommand(target, 'changeVideoAndPlay', 'b.mp4', null), [], target);
        }
        assert.deepEqual(service.getClientsListForApi(), before);
    });

    test('an unknown video or a path ignores the whole command', () => {
        const { service } = threeScreens();
        const before = structuredClone(service.getClientsListForApi());
        for (const videoId of ['zzz.mp4', '../a.mp4', '..\\b.mp4', '/videos/b.mp4', 'B.MP4', '', null]) {
            assert.deepEqual(service.handleAdminCommand('all', 'changeVideoAndPlay', videoId, null), [], String(videoId));
        }
        assert.deepEqual(service.getClientsListForApi(), before);
    });
});

describe('disconnection and eviction', () => {
    test('disconnecting keeps the record and unbinds the socket', () => {
        const { service } = setup();
        service.registerClient('client-1', 's1', 'uno');
        const left = service.disconnectClient('s1');
        assert.equal(left.clientId, 'client-1');
        assert.equal(left.status, 'Disconnesso');
        assert.equal(left.socketId, null);
        assert.equal(service.getClientsListForApi().length, 1);
    });

    test('a socket that is not a screen changes nothing', () => {
        const { service } = threeScreens();
        assert.equal(service.disconnectClient('admin-socket'), undefined);
        assert.equal(service.disconnectClient('s3'), undefined, 'already gone');
    });

    test('a full registry forgets the screen gone for longest, secret included', (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 1000 });
        const { service } = setup({ env: { MAX_CLIENTS: '3' } });
        for (const n of [1, 2, 3]) service.registerClient(`client-${n}`, `s${n}`, `n${n}`);
        service.setClientSecret('client-2', SECRET);
        service.disconnectClient('s2');
        t.mock.timers.tick(1000);
        service.disconnectClient('s1');

        service.registerClient('client-4', 's4', 'n4');
        assert.deepEqual(ids(service.getClientsListForApi()), ['client-1', 'client-3', 'client-4']);
        assert.equal(service.hasClientSecret('client-2'), false);
    });

    test('a full registry forgets the screens that never had a command first, also after a restart', (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 1000 });
        const env = { MAX_CLIENTS: '3' };
        const first = setup({ env }).service;
        first.registerClient('client-real', 's0', 'real');
        first.handleAdminCommand('all', 'changeVideo', 'b.mp4', null);
        first.disconnectClient('s0');

        const { service } = setup({ env });
        service.restoreClients(structuredClone(first.exportClients()), 1000);
        for (let n = 1; n <= 6; n++) {
            t.mock.timers.tick(1000);
            service.registerClient(`client-fake${n}`, `s${n}`, `f${n}`);
            service.disconnectClient(`s${n}`);
            // Reaches the fakes left behind too, which must not count.
            service.handleAdminCommand('all', 'changeVideo', 'b.mp4', null);
        }
        assert.deepEqual(ids(service.getClientsListForApi()), ['client-real', 'client-fake5', 'client-fake6']);

        // When all of them had one, the one gone for longest.
        service.handleAdminCommand('client-fake5', 'changeVideo', 'b.mp4', null);
        service.handleAdminCommand('client-fake6', 'changeVideo', 'b.mp4', null);
        service.registerClient('client-new', 's9', 'new');
        assert.deepEqual(ids(service.getClientsListForApi()), ['client-fake5', 'client-fake6', 'client-new']);
    });

    test('a full registry of connected screens refuses a new one, not a known one', () => {
        const { service } = setup({ env: { MAX_CLIENTS: '1' } });
        service.registerClient('client-1', 's1', 'uno');
        assert.equal(service.registerClient('client-2', 's2', 'due'), null);
        assert.equal(service.getClientsListForApi().length, 1);
        assert.equal(service.registerClient('client-1', 's3', 'uno').socketId, 's3');
    });

    test('MAX_CLIENTS=0 means no limit', () => {
        const { service } = setup({ env: { MAX_CLIENTS: '0' } });
        for (let n = 0; n < 600; n++) service.registerClient(`client-${n}`, `s${n}`, `n${n}`);
        assert.equal(service.getClientsListForApi().length, 600);
    });
});

describe('export and restore', () => {
    test('a restored registry has the same assignments, all disconnected', (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 5000 });
        const first = threeScreens().service;
        first.setClientSecret('client-1', SECRET);
        first.handleAdminCommand('client-1', 'changeVideoAndPlay', 'b.mp4', null);
        const saved = first.exportClients();
        assert.equal(saved[0].disconnectedAt, null);
        assert.equal(saved[2].disconnectedAt, 5000);
        assert.equal(saved[0].secretHash, crypto.createHash('sha256').update(SECRET).digest('hex'));

        const { service } = setup();
        assert.equal(service.restoreClients(structuredClone(saved), 4000), 3);
        assert.deepEqual(service.getClientsListForApi().map(c => [c.clientId, c.status, c.socketId, c.videoDownloadStatus]),
            ids(saved).map(id => [id, 'Disconnesso', null, 'pending']));
        assert.equal(service.getClientById('client-1').currentVideoFilename, 'b.mp4');
        assert.equal(service.getClientById('client-1').clientVideoStatus, 'playing');
        assert.equal(service.matchesClientSecret('client-1', SECRET), true);
        assert.deepEqual(service.exportClients().map(c => c.disconnectedAt), [4000, 4000, 5000],
            'a screen that was connected left when the file was written');
    });

    test('a disconnection dated in the future (clock set back) counts as now', (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 5000 });
        const { service } = threeScreens();
        const saved = service.exportClients();
        t.mock.timers.setTime(3000);
        const restored = setup().service;
        restored.restoreClients(saved, 4000);
        assert.deepEqual(restored.exportClients().map(c => c.disconnectedAt), [3000, 3000, 3000]);
    });

    test('an exported record is a copy', () => {
        const { service } = threeScreens();
        service.exportClients()[0].nickname = 'changed';
        assert.equal(service.getClientById('client-1').nickname, 'uno');
    });

    test('invalid and duplicate records are skipped', () => {
        const { service } = threeScreens();
        const [one, two] = service.exportClients();
        const other = setup().service;
        assert.equal(other.restoreClients([null, one, { ...one, nickname: 'copy' }, { ...two, opacity: 9 }], null), 1);
        assert.deepEqual(other.getClientsListForApi().map(c => c.nickname), ['uno']);
    });
});

describe('change listener', () => {
    test('is called for every change to the saved state, and not otherwise', () => {
        const { service } = setup();
        let calls = 0;
        service.setChangeListener(() => { calls += 1; });
        /** Number of calls made by `action`. */
        const during = (action) => { const before = calls; action(); return calls - before; };

        assert.equal(during(() => service.registerClient('client-1', 's1', 'uno')), 1);
        assert.equal(during(() => service.setClientSecret('client-1', SECRET)), 1);
        assert.equal(during(() => service.updateClientStatus('client-1', { opacity: 0.5 })), 1);
        assert.equal(during(() => service.handleAdminCommand('all', 'play', null, null)), 1);
        assert.equal(during(() => service.disconnectClient('s1')), 1);

        assert.equal(during(() => service.setClientSecret('client-1', OTHER_SECRET)), 0);
        assert.equal(during(() => service.updateClientStatus('client-9', { opacity: 0 })), 0);
        assert.equal(during(() => service.handleAdminCommand('all', 'changeVideo', 'zzz.mp4', null)), 0);
        assert.equal(during(() => service.disconnectClient('nobody')), 0);
        assert.equal(during(() => service.getClientsListForApi()), 0);
    });
});
