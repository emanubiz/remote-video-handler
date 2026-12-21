/**
 * @file Unit tests of the logger (`utils/logger.js`): levels, format and the
 * escaping of text chosen by network peers.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { useTempCwd, load } = require('./helpers');

useTempCwd();

const loadLogger = (level) => load('utils/logger', level === undefined ? {} : { LOG_LEVEL: level });

/**
 * Runs `action` with stdout and stderr captured. Synchronous, so the test
 * runner's own output is not caught.
 */
function capture(action) {
    const out = { stdout: '', stderr: '' };
    const originals = { stdout: process.stdout.write, stderr: process.stderr.write };
    for (const stream of ['stdout', 'stderr']) {
        process[stream].write = (chunk) => { out[stream] += chunk; return true; };
    }
    try {
        action();
    } finally {
        process.stdout.write = originals.stdout;
        process.stderr.write = originals.stderr;
    }
    return out;
}

/** The message part of the only line written at `info`. */
function message(...args) {
    const log = loadLogger('info').createLogger('T');
    const { stdout } = capture(() => log.info(...args));
    return stdout.slice(stdout.indexOf('[T] ') + 4, -1);
}

describe('levels', () => {
    const writtenAt = (level) => {
        const log = loadLogger(level).createLogger('T');
        const { stdout, stderr } = capture(() => ['debug', 'info', 'warn', 'error'].forEach(name => log[name](name)));
        const levels = (text) => text.split('\n').filter(Boolean).map(line => line.split(' ').at(-1));
        return { stdout: levels(stdout), stderr: levels(stderr) };
    };

    test('LOG_LEVEL is the threshold; warn and error go to stderr', () => {
        assert.deepEqual(writtenAt('debug'), { stdout: ['debug', 'info'], stderr: ['warn', 'error'] });
        assert.deepEqual(writtenAt('info'), { stdout: ['info'], stderr: ['warn', 'error'] });
        assert.deepEqual(writtenAt('WARN'), { stdout: [], stderr: ['warn', 'error'] });
        assert.deepEqual(writtenAt('error'), { stdout: [], stderr: ['error'] });
        assert.deepEqual(writtenAt('silent'), { stdout: [], stderr: [] });
    });

    test('defaults to info, also for an unknown value', () => {
        for (const level of [undefined, '', 'verbose']) {
            assert.deepEqual(writtenAt(level), { stdout: ['info'], stderr: ['warn', 'error'] }, String(level));
        }
    });
});

describe('format', () => {
    test('writes timestamp, level, scope and message on one line', () => {
        const log = loadLogger('debug').createLogger('SCOPE');
        const { stdout, stderr } = capture(() => { log.info('a', 'b'); log.error('c'); });
        assert.match(stdout, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z INFO {2}\[SCOPE\] a b\n$/);
        assert.match(stderr, /^\S+Z ERROR \[SCOPE\] c\n$/);
    });

    test('inspects what is not a string', () => {
        assert.equal(message('n', 1, null, undefined, { a: [2] }), 'n 1 null undefined { a: [ 2 ] }');
    });

    test('keeps the multi-line stack of an Error', () => {
        const text = message('failed:', new Error('boom'));
        assert.match(text, /^failed: Error: boom\n\s+at /);
    });

    test('has no %s placeholders', () => {
        assert.equal(message('%s %o %%', 'x'), '%s %o %% x');
    });
});

describe('text chosen by a peer', () => {
    test('control characters are escaped', () => {
        assert.equal(message('a\nb\r\tc'), 'a\\u000ab\\u000d\\u0009c');
        assert.equal(message('\u0000\u001b[31m\u007f\u009b\u2028\u2029'), '\\u0000\\u001b[31m\\u007f\\u009b\\u2028\\u2029');
    });

    test('other characters are left alone', () => {
        assert.equal(message('Città 🎬 \\n'), 'Città 🎬 \\n');
    });

    test('a line cannot be forged from inside an object either', () => {
        assert.ok(!message({ nickname: 'x\n2030 INFO forged' }).includes('\n'));
    });

    test('strings over 500 characters are cut, with the number of characters left out', () => {
        assert.equal(message('x'.repeat(500)), 'x'.repeat(500));
        assert.equal(message('x'.repeat(501)), `${'x'.repeat(500)}...[+1]`);
        assert.equal(message('x'.repeat(10000), 'tail'), `${'x'.repeat(500)}...[+9500] tail`);
    });
});
