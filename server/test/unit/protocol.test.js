/**
 * @file Unit tests of the payload validators (`protocol.js`), described in
 * `docs/PROTOCOL.md`.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const protocol = require('../../src/protocol');

const {
    ADMIN_COMMANDS, VIDEO_CHANGE_COMMANDS, MAX_LENGTH,
    isValidClientId, isOpacity, normalizeNickname,
    validateRegisterClient, validateAdminCommand, validateStoredClient, sanitizeStatusUpdate,
} = protocol;

const NOT_OBJECTS = [undefined, null, 0, 1, true, 'payload', [], [{ nickname: 'x' }]];
const NOT_OPACITIES = [-0.000001, 1.000001, -1, 2, NaN, Infinity, -Infinity, '0.5', '1', '', null, undefined, true, [0.5], {}];
const CONTROL_CHARS = ['\u0000', '\t', '\n', '\r', '\u001b', '\u001f', '\u007f', '\u0085', '\u009f', '\u2028', '\u2029'];
const SECRET = 'A'.repeat(32);
/** As Socket.IO builds payloads: `__proto__` is an own key. */
const parse = (json) => JSON.parse(json);

describe('constants', () => {
    test('the commands of the protocol, and the ones that change the video', () => {
        assert.deepEqual([...ADMIN_COMMANDS], ['play', 'pause', 'changeVideo', 'changeVideoAndPlay', 'setOpacity']);
        assert.deepEqual([...VIDEO_CHANGE_COMMANDS], ['changeVideo', 'changeVideoAndPlay']);
        assert.deepEqual({ ...MAX_LENGTH }, { nickname: 64, target: 128, videoId: 255, error: 500 });
    });
});

describe('isValidClientId', () => {
    test('accepts only the shape the server generates, up to 56 characters after the prefix', () => {
        for (const id of ['client-a', 'client-Zk3J9x0a1b_Q', 'client--_', `client-${'a'.repeat(56)}`]) {
            assert.equal(isValidClientId(id), true, id);
        }
        for (const id of ['client-', `client-${'a'.repeat(57)}`, 'Client-a', 'client_a', 'x-client-a', 'client-a b',
            'client-a.b', 'client-à', 'client-a\n', ' client-a', '__proto__', 'constructor', '', null, undefined, 42,
            ['client-a']]) {
            assert.equal(isValidClientId(id), false, String(id));
        }
    });
});

describe('isOpacity', () => {
    test('accepts finite numbers from 0 to 1, both included', () => {
        for (const value of [0, -0, 0.000001, 0.5, 0.999999, 1]) assert.equal(isOpacity(value), true, String(value));
        for (const value of NOT_OPACITIES) assert.equal(isOpacity(value), false, String(value));
    });
});

describe('normalizeNickname', () => {
    test('trims and removes control characters', () => {
        assert.equal(normalizeNickname('  Schermo 1  '), 'Schermo 1');
        for (const char of CONTROL_CHARS) {
            assert.equal(normalizeNickname(`Scher${char}mo`), 'Schermo', JSON.stringify(char));
        }
    });

    test('keeps accented letters and emoji', () => {
        assert.equal(normalizeNickname('Città 🎬'), 'Città 🎬');
    });

    test('cuts to 64 characters and trims again', () => {
        assert.equal(normalizeNickname('a'.repeat(64)), 'a'.repeat(64));
        assert.equal(normalizeNickname('a'.repeat(65)), 'a'.repeat(64));
        assert.equal(normalizeNickname(`${'a'.repeat(63)} bbb`), 'a'.repeat(63));
        assert.equal(normalizeNickname(`   ${'a'.repeat(64)}`), 'a'.repeat(64), 'leading blanks do not count');
    });

    test('returns null when nothing usable is left', () => {
        for (const value of ['', '   ', '\n\t', '\u0000\u001b', null, undefined, 7, {}, ['a']]) {
            assert.equal(normalizeNickname(value), null, JSON.stringify(value));
        }
    });

    test('does not split an emoji in two when it cuts', () => {
        assert.equal(normalizeNickname(`${'a'.repeat(63)}🎬`), 'a'.repeat(63));
        assert.equal(normalizeNickname(`${'a'.repeat(62)}🎬b`), `${'a'.repeat(62)}🎬`);
    });
});

describe('validateRegisterClient', () => {
    const valid = { suggestedId: 'client-abc', nickname: 'Schermo 1', clientSecret: SECRET };

    test('keeps the known fields of a valid payload', () => {
        assert.deepEqual(validateRegisterClient({ ...valid, admin: true, status: 'Connesso' }), { ok: true, value: valid });
    });

    test('refuses what is not an object', () => {
        for (const payload of NOT_OBJECTS) {
            assert.equal(validateRegisterClient(payload).ok, false, JSON.stringify(payload));
        }
    });

    test('requires a non-blank string nickname', () => {
        for (const nickname of [undefined, null, '', '  ', '\n', 5, ['a'], { toString: 'a' }]) {
            const result = validateRegisterClient({ ...valid, nickname });
            assert.equal(result.ok, false, JSON.stringify(nickname));
            assert.match(result.error, /nickname/);
        }
    });

    test('cleans the nickname', () => {
        assert.equal(validateRegisterClient({ nickname: `  ${'n'.repeat(70)}\n` }).value.nickname, 'n'.repeat(64));
    });

    test('a missing or invalid suggestedId is not an error: it becomes null', () => {
        for (const suggestedId of [undefined, null, '', 'abc', '__proto__', 7, `client-${'a'.repeat(57)}`]) {
            const result = validateRegisterClient({ ...valid, suggestedId });
            assert.equal(result.ok, true);
            assert.equal(result.value.suggestedId, null, String(suggestedId));
        }
    });

    test('a clientSecret is 32 to 128 url-safe characters, otherwise null', () => {
        for (const clientSecret of ['a'.repeat(32), 'Z_-9'.repeat(32)]) {
            assert.equal(validateRegisterClient({ ...valid, clientSecret }).value.clientSecret, clientSecret);
        }
        for (const clientSecret of [undefined, null, '', 'a'.repeat(31), 'a'.repeat(129), `${SECRET}=`, `${SECRET} `,
            `${SECRET}\n`, 42, [SECRET]]) {
            const result = validateRegisterClient({ ...valid, clientSecret });
            assert.equal(result.ok, true);
            assert.equal(result.value.clientSecret, null, JSON.stringify(clientSecret));
        }
    });

    test('nothing is taken from a "__proto__" key', () => {
        const payload = parse(`{"__proto__":{"nickname":"evil","clientSecret":"${SECRET}"}}`);
        assert.equal(validateRegisterClient(payload).ok, false);
        assert.equal({}.nickname, undefined);
    });
});

describe('validateAdminCommand', () => {
    const play = { targetClientId: 'all', command: 'play' };

    test('accepts every command, with null for the fields not sent', () => {
        for (const command of ['play', 'pause', 'changeVideo', 'changeVideoAndPlay']) {
            assert.deepEqual(validateAdminCommand({ targetClientId: 'all', command }),
                { ok: true, value: { targetClientId: 'all', command, videoId: null, opacity: null } });
        }
        assert.deepEqual(validateAdminCommand({ targetClientId: 'Schermo 1', command: 'setOpacity', opacity: 0, extra: 1 }),
            { ok: true, value: { targetClientId: 'Schermo 1', command: 'setOpacity', videoId: null, opacity: 0 } });
    });

    test('refuses what is not an object', () => {
        for (const payload of NOT_OBJECTS) {
            assert.equal(validateAdminCommand(payload).ok, false, JSON.stringify(payload));
        }
    });

    test('requires a target of 1 to 128 characters', () => {
        assert.equal(validateAdminCommand({ ...play, targetClientId: 't'.repeat(128) }).ok, true);
        for (const targetClientId of [undefined, null, '', '   ', 1, ['all'], 't'.repeat(129)]) {
            const result = validateAdminCommand({ ...play, targetClientId });
            assert.equal(result.ok, false, JSON.stringify(targetClientId));
            assert.match(result.error, /targetClientId/);
        }
    });

    test('refuses unknown commands, "updateState" included', () => {
        for (const command of [undefined, null, '', 'PLAY', 'play ', 'updateState', 'toString', '__proto__', 1, ['play']]) {
            const result = validateAdminCommand({ ...play, command });
            assert.equal(result.ok, false, JSON.stringify(command));
            assert.match(result.error, /unknown command/);
        }
    });

    test('does not echo a long unknown command in full', () => {
        assert.ok(validateAdminCommand({ ...play, command: 'x'.repeat(10000) }).error.length < 100);
    });

    test('videoId is a string up to 255 characters, or null', () => {
        for (const videoId of ['a.mp4', '', 'v'.repeat(255), null]) {
            assert.equal(validateAdminCommand({ ...play, command: 'changeVideo', videoId }).value.videoId, videoId);
        }
        for (const videoId of ['v'.repeat(256), 1, true, {}, ['a.mp4']]) {
            const result = validateAdminCommand({ ...play, command: 'changeVideo', videoId });
            assert.equal(result.ok, false, JSON.stringify(videoId));
            assert.match(result.error, /videoId/);
        }
    });

    test('setOpacity needs a number from 0 to 1', () => {
        for (const opacity of [0, 0.5, 1]) {
            assert.equal(validateAdminCommand({ ...play, command: 'setOpacity', opacity }).value.opacity, opacity);
        }
        for (const opacity of NOT_OPACITIES) {
            const result = validateAdminCommand({ ...play, command: 'setOpacity', opacity });
            assert.equal(result.ok, false, String(opacity));
            assert.match(result.error, /opacity/);
        }
    });

    test('nothing is picked up from a "__proto__" key or from the prototype chain', () => {
        const fromJson = parse('{"__proto__":{"targetClientId":"all","command":"pause"}}');
        assert.equal(validateAdminCommand(fromJson).ok, false);
        const inherited = Object.create({ opacity: 0 });
        Object.assign(inherited, { targetClientId: 'all', command: 'setOpacity' });
        assert.equal(validateAdminCommand(inherited).ok, false);
        assert.equal({}.command, undefined);
    });

    test('a command that cannot be turned into text is refused, without throwing', () => {
        assert.equal(validateAdminCommand(parse('{"targetClientId":"all","command":{"toString":1}}')).ok, false);
    });
});

describe('validateStoredClient', () => {
    const record = {
        clientId: 'client-abc',
        nickname: 'Schermo 1',
        currentVideoId: 'a.mp4',
        currentVideoFilename: 'a.mp4',
        opacity: 0.5,
        clientVideoStatus: 'paused',
        disconnectedAt: 1000,
        secretHash: 'ab'.repeat(32),
        assigned: true,
    };

    test('returns a copy with the known fields only', () => {
        const result = validateStoredClient({ ...record, socketId: 'x', status: 'Connesso' });
        assert.deepEqual(result, { ok: true, value: record });
    });

    test('`assigned` is false if missing (older files) or not a boolean', () => {
        for (const assigned of [undefined, null, 1, 'true', {}]) {
            assert.equal(validateStoredClient({ ...record, assigned }).value.assigned, false);
        }
    });

    test('accepts null video, disconnectedAt and secretHash, and the boundaries', () => {
        for (const change of [
            { currentVideoId: null, currentVideoFilename: null }, { disconnectedAt: null }, { disconnectedAt: 0 },
            { secretHash: null }, { secretHash: 'AB'.repeat(32) }, { opacity: 0 }, { opacity: 1 },
            { currentVideoId: 'v'.repeat(255), currentVideoFilename: 'v'.repeat(255) },
        ]) {
            assert.equal(validateStoredClient({ ...record, ...change }).ok, true, JSON.stringify(change));
        }
    });

    test('names the invalid field, for every field missing or wrong', () => {
        const wrong = {
            clientId: ['abc', '__proto__', 1],
            nickname: ['', '  ', 1],
            currentVideoId: [1, 'v'.repeat(256)],
            currentVideoFilename: [{}, 'v'.repeat(256)],
            opacity: [null, -0.1, 1.1, '0.5', NaN],
            clientVideoStatus: [null, 'dancing'],
            disconnectedAt: [-1, NaN, Infinity, '1000'],
            secretHash: ['ab', 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), 1],
        };
        for (const [field, values] of Object.entries(wrong)) {
            for (const value of [undefined, ...values]) {
                assert.deepEqual(validateStoredClient({ ...record, [field]: value }),
                    { ok: false, error: `invalid ${field}` }, `${field}=${String(value)}`);
            }
        }
    });

    test('refuses what is not an object', () => {
        for (const value of NOT_OBJECTS) assert.equal(validateStoredClient(value).ok, false);
    });

    test('a "__proto__" key does not supply missing fields', () => {
        const result = validateStoredClient(parse(`{"__proto__":${JSON.stringify(record)}}`));
        assert.equal(result.ok, false);
        assert.equal({}.clientId, undefined);
    });
});

describe('sanitizeStatusUpdate', () => {
    test('keeps every known field when it is valid', () => {
        const update = {
            clientVideoStatus: 'ended',
            currentVideoId: 'a.mp4',
            currentVideoFilename: null,
            opacity: 0,
            videoDownloadStatus: 'not_supported',
            downloadProgress: { cachedCount: 0, totalCount: 3 },
            nickname: 'Schermo 2',
            error: null,
        };
        assert.deepEqual(sanitizeStatusUpdate(update), update);
    });

    test('accepts each status value', () => {
        for (const clientVideoStatus of ['playing', 'paused', 'ended', 'unknown']) {
            assert.deepEqual(sanitizeStatusUpdate({ clientVideoStatus }), { clientVideoStatus });
        }
        for (const videoDownloadStatus of ['pending', 'complete', 'error', 'not_supported']) {
            assert.deepEqual(sanitizeStatusUpdate({ videoDownloadStatus }), { videoDownloadStatus });
        }
    });

    test('drops each wrong value and keeps the rest', () => {
        const wrong = {
            clientVideoStatus: ['stopped', 1, null],
            currentVideoId: [1, 'v'.repeat(256), {}],
            currentVideoFilename: [false, 'v'.repeat(256)],
            opacity: NOT_OPACITIES,
            videoDownloadStatus: ['done', null],
            downloadProgress: [null, 3, [], {}, { cachedCount: 1 }, { totalCount: 1 }, { cachedCount: -1, totalCount: 1 },
                { cachedCount: 1, totalCount: Infinity }, { cachedCount: NaN, totalCount: 1 }, { cachedCount: '1', totalCount: 1 }],
            nickname: ['', '  ', 1, null],
            error: [1, {}, false],
        };
        for (const [field, values] of Object.entries(wrong)) {
            for (const value of values) {
                assert.deepEqual(sanitizeStatusUpdate({ [field]: value, clientVideoStatus: field === 'clientVideoStatus' ? value : 'paused' }),
                    field === 'clientVideoStatus' ? {} : { clientVideoStatus: 'paused' }, `${field}=${String(value)}`);
            }
        }
    });

    test('drops server-owned and unknown fields', () => {
        assert.deepEqual(sanitizeStatusUpdate({ status: 'Disconnesso', socketId: 'x', clientId: 'client-x', junk: 1 }), {});
    });

    test('applies the length limits', () => {
        assert.equal(sanitizeStatusUpdate({ currentVideoId: 'v'.repeat(255) }).currentVideoId.length, 255);
        assert.equal(sanitizeStatusUpdate({ error: 'e'.repeat(500) }).error.length, 500);
        assert.equal(sanitizeStatusUpdate({ error: 'e'.repeat(501) }).error.length, 500);
        assert.equal(sanitizeStatusUpdate({ error: `${'e'.repeat(499)}🎬` }).error, 'e'.repeat(499));
        assert.equal(sanitizeStatusUpdate({ nickname: 'n'.repeat(65) }).nickname, 'n'.repeat(64));
        assert.equal(sanitizeStatusUpdate({ nickname: ' Sa\nla ' }).nickname, 'Sala');
    });

    test('returns an empty object for what is not an object', () => {
        for (const value of NOT_OBJECTS) assert.deepEqual(sanitizeStatusUpdate(value), {});
    });

    test('a "__proto__" key pollutes nothing', () => {
        const clean = sanitizeStatusUpdate(parse('{"__proto__":{"opacity":0},"downloadProgress":{"__proto__":{"x":1},"cachedCount":1,"totalCount":1}}'));
        assert.deepEqual(clean, { downloadProgress: { cachedCount: 1, totalCount: 1 } });
        assert.equal(Object.getPrototypeOf(clean), Object.prototype);
        assert.equal({}.opacity, undefined);
    });
});
