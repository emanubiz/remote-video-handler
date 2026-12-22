/**
 * @file Unit tests of video discovery (`services/videos.service.js`), over
 * temp folders.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useTempCwd, load } = require('./helpers');

const cwd = useTempCwd();

/** The service over a new folder holding `files`. */
function setup(files) {
    const dir = fs.mkdtempSync(path.join(cwd, 'videos-'));
    files.forEach(name => fs.writeFileSync(path.join(dir, name), 'x'));
    return { dir, service: load('services/videos.service', { LOG_LEVEL: 'silent', VIDEOS_DIR: dir }) };
}

const names = (videos) => videos.map(video => video.filename);

describe('listing', () => {
    test('lists .mp4, .webm, .ogg and .mov, in any case, and nothing else', async () => {
        const { service } = setup(['a.mp4', 'b.WEBM', 'c.Ogg', 'd.MOV', 'e.avi', 'f.mp4.part', 'g.txt', 'mp4', '.mp4', 'h.mp3']);
        assert.deepEqual(names(await service.listVideos()), ['a.mp4', 'b.WEBM', 'c.Ogg', 'd.MOV']);
    });

    test('describes each video with its file name as id', async () => {
        const { service } = setup(['intro_loop.mp4']);
        assert.deepEqual(await service.listVideos(), [{ id: 'intro_loop.mp4', name: 'Intro Loop', filename: 'intro_loop.mp4' }]);
    });

    test('sorts by display name, not by file name', () => {
        // No file system lists these in this order: "a_z" is shown as "A Z",
        // before "Aa", and case does not matter.
        const { service } = setup(['Zeta.mp4', 'beta.mp4', 'aa.webm', 'a_z.mov']);
        assert.deepEqual(names(service.listVideosSync()), ['a_z.mov', 'aa.webm', 'beta.mp4', 'Zeta.mp4']);

        // "Intro" comes before "Intro Loop", but "intro_" before "intro.".
        const files = ['intro.mp4', 'intro_loop.mp4'];
        assert.deepEqual([...files].sort((a, b) => a.localeCompare(b)), ['intro_loop.mp4', 'intro.mp4']);
        assert.deepEqual(names(setup(files).service.listVideosSync()), files);
    });

    test('the synchronous and asynchronous lists are the same', async () => {
        const { service } = setup(['b.mp4', 'a.mp4']);
        assert.deepEqual(service.listVideosSync(), await service.listVideos());
    });

    test('a missing folder: the async list rejects, the sync one is empty', async () => {
        const { service, dir } = setup([]);
        assert.deepEqual(service.listVideosSync(), []);
        fs.rmSync(dir, { recursive: true });
        await assert.rejects(service.listVideos(), { code: 'ENOENT' });
        assert.deepEqual(service.listVideosSync(), []);
    });

    test('a folder is not a video, whatever its name', () => {
        const { service, dir } = setup([]);
        fs.mkdirSync(path.join(dir, 'folder.mp4'));
        assert.deepEqual(service.listVideosSync(), []);
    });

    test('a symbolic link to a video is a video', (t) => {
        const { service, dir } = setup(['a.mp4']);
        try {
            fs.symlinkSync(path.join(dir, 'a.mp4'), path.join(dir, 'link.mp4'));
        } catch (err) {
            if (err.code === 'EPERM') return t.skip('Windows without the right to create links');
            throw err;
        }
        assert.deepEqual(names(service.listVideosSync()), ['a.mp4', 'link.mp4']);
    });
});

describe('recentVideos', () => {
    test('reads the folder at most once per second, also if the clock is set back', (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: 10000 });
        const { service, dir } = setup(['a.mp4']);
        assert.deepEqual(names(service.recentVideos()), ['a.mp4']);
        fs.writeFileSync(path.join(dir, 'b.mp4'), 'x');
        t.mock.timers.tick(999);
        assert.deepEqual(names(service.recentVideos()), ['a.mp4']);
        assert.deepEqual(names(service.listVideosSync()), ['a.mp4', 'b.mp4'], 'commands see the new video at once');
        t.mock.timers.tick(1);
        assert.deepEqual(names(service.recentVideos()), ['a.mp4', 'b.mp4']);
        fs.rmSync(path.join(dir, 'a.mp4'));
        t.mock.timers.setTime(1000);
        assert.deepEqual(names(service.recentVideos()), ['b.mp4']);
    });
});

describe('display names', () => {
    const { service } = setup([]);

    test('drop the extension, turn "_" into spaces and capitalise each word', () => {
        assert.equal(service.toDisplayName('intro_loop.mp4'), 'Intro Loop');
        assert.equal(service.toDisplayName('show-finale 2.v1.webm'), 'Show-Finale 2.V1');
        assert.equal(service.toDisplayName('LOGO.mov'), 'LOGO');
        assert.equal(service.toDisplayName('città.mp4'), 'Città');
    });

    test('an accented letter does not split a word, composed or not (macOS)', () => {
        for (const form of ['NFC', 'NFD']) {
            assert.equal(service.toDisplayName('caffèlatte_2nd.mp4'.normalize(form)), 'Caffèlatte 2nd'.normalize(form));
            assert.equal(service.toDisplayName('élite.mp4'.normalize(form)), 'Élite'.normalize(form));
        }
    });
});

describe('findVideo', () => {
    const { service } = setup(['a.mp4', 'b_c.mp4']);
    const videos = service.listVideosSync();

    test('finds by id or file name', () => {
        assert.equal(service.findVideo(videos, 'b_c.mp4').name, 'B C');
        assert.equal(service.findVideo([{ id: 'x', filename: 'y.mp4' }], 'x').filename, 'y.mp4');
        assert.equal(service.findVideo([{ id: 'x', filename: 'y.mp4' }], 'y.mp4').id, 'x');
    });

    test('does not resolve paths, other spellings or prototype names', () => {
        for (const value of ['../a.mp4', '..\\a.mp4', './a.mp4', 'videos/a.mp4', '/etc/passwd', 'C:\\a.mp4', '%2e%2e%2fa.mp4',
            'a.mp4\u0000', 'a.mp4 ', 'A.MP4', 'a', 'B C', '__proto__', 'constructor', '..', '.']) {
            assert.equal(service.findVideo(videos, value), undefined, JSON.stringify(value));
        }
    });

    test('finds nothing for an empty value', () => {
        for (const value of [null, undefined, '']) assert.equal(service.findVideo(videos, value), undefined);
    });
});
