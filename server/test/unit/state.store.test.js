/**
 * @file Unit tests of the state file (`services/state.store.js`): what is
 * accepted at startup, and what is left on disk when a write is interrupted,
 * fails or is overtaken by a new change.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useTempCwd, load } = require('./helpers');

const cwd = useTempCwd();

/** The store and the path of a state file in a new folder. */
function setup(content) {
    const file = path.join(fs.mkdtempSync(path.join(cwd, 'state-')), 'state.json');
    if (content !== undefined) fs.writeFileSync(file, content);
    return { store: load('services/state.store', { LOG_LEVEL: 'warn' }), file };
}

/** Collects the log lines instead of printing them. */
function captureLog(t) {
    const lines = [];
    const collect = (line) => { lines.push(String(line)); return true; };
    t.mock.method(process.stderr, 'write', collect);
    return lines;
}

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).clients;

/** Waits until `check` returns something truthy (errors count as "not yet"). */
async function until(check, timeout = 3000) {
    const end = Date.now() + timeout;
    for (;;) {
        try {
            if (check()) return;
        } catch { /* not yet */ }
        if (Date.now() > end) throw new Error('timeout');
        await new Promise(resolve => setTimeout(resolve, 5));
    }
}

describe('loading', () => {
    test('a missing file is a normal first start', async () => {
        const { store, file } = setup();
        assert.deepEqual(await store.load(file), { clients: null, savedAt: null, writable: true });
    });

    test('any savedAt that is not a date counts as unknown, without losing the clients', async () => {
        for (const savedAt of ['{"toString":1}', '[]', '42', 'null', '"yesterday"']) {
            const { store, file } = setup(`{"version":1,"savedAt":${savedAt},"clients":[{"a":1}]}`);
            assert.deepEqual(await store.load(file), { clients: [{ a: 1 }], savedAt: null, writable: true }, savedAt);
        }
    });

    test('an unusable file is set aside, not deleted', async (t) => {
        captureLog(t);
        for (const content of ['{"version":1,"clie', 'null', '{"version":2,"clients":[]}', '{"version":1,"clients":{}}']) {
            const { store, file } = setup(content);
            assert.deepEqual(await store.load(file), { clients: null, savedAt: null, writable: true }, content);
            const [name, ...others] = fs.readdirSync(path.dirname(file));
            assert.match(name, /^state\.json\.corrupt-/);
            assert.deepEqual(others, []);
            assert.equal(fs.readFileSync(path.join(path.dirname(file), name), 'utf8'), content);
        }
    });
});

describe('writing', () => {
    test('what was written can be loaded; the starting value is not written', async () => {
        const { store, file } = setup();
        let clients = [{ n: 0 }];
        const writer = store.createWriter(file, () => clients);
        writer.schedule();
        await writer.flush();
        assert.equal(fs.existsSync(file), false);

        clients = [{ n: 1 }];
        writer.schedule();
        await writer.flush();
        const loaded = await store.load(file);
        assert.deepEqual(loaded.clients, [{ n: 1 }]);
        assert.ok(Math.abs(Date.now() - loaded.savedAt) < 60000);
        assert.deepEqual(fs.readdirSync(path.dirname(file)), ['state.json']);
    });

    test('a flush also saves a change that arrives while it writes', async (t) => {
        const { store, file } = setup();
        let clients = [];
        // A delay that never ends during the test: only the flush can write.
        const writer = store.createWriter(file, () => clients, { delayMs: 60000 });
        const { rename } = fs.promises;
        let late = 2;
        t.mock.method(fs.promises, 'rename', async (...args) => {
            if (late > 0) {
                late -= 1;
                clients = [...clients, { late }];
                writer.schedule();
            }
            return rename(...args);
        });
        clients = [{ first: true }];
        writer.schedule();
        await writer.flush();
        assert.deepEqual(read(file), [{ first: true }, { late: 1 }, { late: 0 }]);
    });

    test('a write that stops halfway leaves the previous file, is logged once and retried', async (t) => {
        const log = captureLog(t);
        const { store, file } = setup();
        let clients = [];
        const writer = store.createWriter(file, () => clients, { delayMs: 5 });
        clients = [{ n: 1 }];
        writer.schedule();
        await writer.flush();

        // Disk full: half of the content gets written.
        const { open } = fs.promises;
        const full = t.mock.method(fs.promises, 'open', async (...args) => {
            const handle = await open(...args);
            const { writeFile } = handle;
            handle.writeFile = async (content) => {
                await writeFile.call(handle, content.slice(0, content.length / 2));
                throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
            };
            return handle;
        });
        clients = [{ n: 2 }];
        writer.schedule();
        await until(() => full.mock.callCount() >= 3);
        assert.deepEqual(read(file), [{ n: 1 }]);
        assert.equal(log.filter(line => line.includes('Salvataggio dello stato fallito')).length, 1);

        // What a crash at this point leaves behind does not prevent a restart.
        assert.deepEqual((await store.load(file)).clients, [{ n: 1 }]);

        full.mock.restore();
        await until(() => read(file)[0].n === 2);
        await writer.flush();
        assert.deepEqual(fs.readdirSync(path.dirname(file)), ['state.json']);
    });

    test('a flush gives up when the disk does not work, instead of blocking the shutdown', async (t) => {
        captureLog(t);
        const { store, file } = setup();
        let clients = [];
        const writer = store.createWriter(file, () => clients, { delayMs: 60000 });
        const open = t.mock.method(fs.promises, 'open', async () => {
            throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
        });
        clients = [{ n: 1 }];
        writer.schedule();
        await writer.flush();
        assert.equal(open.mock.callCount(), 1);
        open.mock.restore();
        await writer.flush();
        assert.deepEqual(read(file), [{ n: 1 }]);
    });
});
