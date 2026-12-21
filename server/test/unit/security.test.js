/**
 * @file Unit tests of `security.js`: origin policy, admin token and its
 * throttle, rate limiter. The clock is mocked, nothing waits.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { useTempCwd, load } = require('./helpers');

useTempCwd();

const TOKEN = 'unit-token-0123456789abcdef';
const HOST = '192.168.1.50:3000';
const loadSecurity = (env = {}) => load('security', { LOG_LEVEL: 'silent', ...env });
const mockClock = (t) => t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });

describe('isOriginAllowed', () => {
    const { isOriginAllowed } = loadSecurity();

    test('allows peers without an Origin (bridge, curl)', () => {
        assert.equal(isOriginAllowed(undefined, HOST), true);
        assert.equal(isOriginAllowed('', HOST), true);
    });

    test('allows the server\'s own origin: same host and port', () => {
        assert.equal(isOriginAllowed(`https://${HOST}`, HOST), true);
        assert.equal(isOriginAllowed('https://192.168.1.50:3001', HOST), false, 'another port');
        assert.equal(isOriginAllowed('https://192.168.1.51:3000', HOST), false, 'another machine');
    });

    test('allows loopback origins on any port', () => {
        for (const origin of ['http://localhost:5173', 'https://127.0.0.1:8080', 'http://[::1]:5174', 'http://localhost']) {
            assert.equal(isOriginAllowed(origin, HOST), true, origin);
        }
    });

    test('refuses foreign, look-alike and unreadable origins', () => {
        for (const origin of ['https://evil.example', 'http://localhost.evil.example', 'http://127.0.0.1.evil.example',
            `https://${HOST}@evil.example`, 'null', 'not a url', '*']) {
            assert.equal(isOriginAllowed(origin, HOST), false, origin);
        }
        assert.equal(isOriginAllowed('https://evil.example', undefined), false);
    });

    test('allows the origins of ALLOWED_ORIGINS, exactly', () => {
        const security = loadSecurity({ ALLOWED_ORIGINS: 'https://192.168.1.60:3002, https://panel.example' });
        assert.equal(security.isOriginAllowed('https://192.168.1.60:3002', HOST), true);
        assert.equal(security.isOriginAllowed('https://panel.example', HOST), true);
        for (const origin of ['http://panel.example', 'https://panel.example:8443', 'https://sub.panel.example',
            'https://192.168.1.60:3003']) {
            assert.equal(security.isOriginAllowed(origin, HOST), false, origin);
        }
    });

    test('ALLOWED_ORIGINS=* allows any page', () => {
        const security = loadSecurity({ ALLOWED_ORIGINS: '*' });
        assert.equal(security.isOriginAllowed('https://evil.example', HOST), true);
        assert.equal(security.isOriginAllowed('null', HOST), true);
    });
});

describe('isSocketRequestAllowed', () => {
    const { isSocketRequestAllowed } = loadSecurity();
    const request = (headers = {}, query = {}) => ({ headers: { host: HOST, ...headers }, _query: query });

    test('allows a non-browser peer and the server\'s own pages', () => {
        assert.equal(isSocketRequestAllowed(request()), true);
        assert.equal(isSocketRequestAllowed({ headers: { host: HOST } }), true, 'without a parsed query');
        assert.equal(isSocketRequestAllowed(request({ origin: `https://${HOST}`, 'sec-fetch-site': 'same-origin' })), true);
    });

    test('refuses a foreign origin', () => {
        assert.equal(isSocketRequestAllowed(request({ origin: 'https://evil.example' })), false);
    });

    test('refuses JSONP polling, even from an allowed origin', () => {
        assert.equal(isSocketRequestAllowed(request({}, { j: '0' })), false);
        assert.equal(isSocketRequestAllowed(request({ origin: `https://${HOST}` }, { j: '' })), false);
    });

    test('refuses a cross-site request without an Origin, not one with an allowed Origin', () => {
        assert.equal(isSocketRequestAllowed(request({ 'sec-fetch-site': 'cross-site' })), false);
        assert.equal(isSocketRequestAllowed(request({ origin: 'http://localhost:5173', 'sec-fetch-site': 'cross-site' })), true);
    });

    test('ALLOWED_ORIGINS=* lifts all three checks', () => {
        const security = loadSecurity({ ALLOWED_ORIGINS: '*' });
        assert.equal(security.isSocketRequestAllowed(request({ origin: 'https://evil.example' }, { j: '0' })), true);
        assert.equal(security.isSocketRequestAllowed(request({ 'sec-fetch-site': 'cross-site' })), true);
    });
});

describe('checkAdminToken', () => {
    const ip = '10.0.0.1';
    const fail = (security, times, from = ip) => Array.from({ length: times }, () => security.checkAdminToken('wrong', from));

    test('is always "ok" without ADMIN_TOKEN', () => {
        const security = loadSecurity();
        assert.equal(security.adminAuthEnabled, false);
        for (const token of [undefined, '', 'anything', {}]) assert.equal(security.checkAdminToken(token, ip), 'ok');
    });

    test('tells a right, a missing and a wrong token apart', () => {
        const security = loadSecurity({ ADMIN_TOKEN: TOKEN });
        assert.equal(security.adminAuthEnabled, true);
        assert.equal(security.checkAdminToken(TOKEN, ip), 'ok');
        for (const token of [undefined, null, '', 0, [TOKEN], { token: TOKEN }]) {
            assert.equal(security.checkAdminToken(token, ip), 'required', JSON.stringify(token));
        }
        for (const token of [TOKEN.slice(0, -1), `${TOKEN}x`, TOKEN.toUpperCase(), ` ${TOKEN}`]) {
            assert.equal(security.checkAdminToken(token, ip), 'invalid', token);
        }
    });

    test('after 10 wrong tokens the IP is throttled, right token included; other IPs are not', (t) => {
        mockClock(t);
        const security = loadSecurity({ ADMIN_TOKEN: TOKEN });
        assert.deepEqual(fail(security, 10), Array(10).fill('invalid'));
        assert.equal(security.checkAdminToken('wrong', ip), 'throttled');
        assert.equal(security.checkAdminToken(TOKEN, ip), 'throttled');
        assert.equal(security.checkAdminToken(TOKEN, '10.0.0.2'), 'ok');
        assert.equal(security.checkAdminToken('', ip), 'required');
    });

    test('a missing token does not count as a wrong one', () => {
        const security = loadSecurity({ ADMIN_TOKEN: TOKEN });
        for (let i = 0; i < 30; i++) security.checkAdminToken('', ip);
        assert.equal(security.checkAdminToken(TOKEN, ip), 'ok');
    });

    test('the throttle ends one minute after the first wrong token', (t) => {
        mockClock(t);
        const security = loadSecurity({ ADMIN_TOKEN: TOKEN });
        fail(security, 1);
        t.mock.timers.tick(30_000);
        fail(security, 9);
        t.mock.timers.tick(29_999);
        assert.equal(security.checkAdminToken(TOKEN, ip), 'throttled');
        t.mock.timers.tick(1);
        assert.equal(security.checkAdminToken(TOKEN, ip), 'ok');
        assert.deepEqual(fail(security, 10), Array(10).fill('invalid'), 'the count starts again');
    });

    test('wrong tokens older than the window are forgotten', (t) => {
        mockClock(t);
        const security = loadSecurity({ ADMIN_TOKEN: TOKEN });
        fail(security, 9);
        t.mock.timers.tick(60_000);
        fail(security, 9);
        assert.equal(security.checkAdminToken(TOKEN, ip), 'ok');
    });
});

describe('requireAdmin', () => {
    /** Runs the middleware against a fake request and records the outcome. */
    function run(security, authorization, ip = '10.0.0.1') {
        const outcome = { next: false, status: null, body: null, headers: {} };
        const res = {
            set(name, value) { outcome.headers[name] = value; return res; },
            status(code) { outcome.status = code; return res; },
            json(body) { outcome.body = body; return res; },
        };
        const req = { headers: authorization === undefined ? {} : { authorization }, socket: { remoteAddress: ip } };
        security.requireAdmin(req, res, () => { outcome.next = true; });
        return outcome;
    }

    test('lets everything through without ADMIN_TOKEN', () => {
        const outcome = run(loadSecurity(), undefined);
        assert.equal(outcome.next, true);
        assert.equal(outcome.status, null);
    });

    test('lets the right Bearer token through', () => {
        const outcome = run(loadSecurity({ ADMIN_TOKEN: TOKEN }), `Bearer ${TOKEN}`);
        assert.equal(outcome.next, true);
        assert.equal(outcome.status, null);
    });

    test('answers 401 with WWW-Authenticate otherwise', () => {
        const security = loadSecurity({ ADMIN_TOKEN: TOKEN });
        for (const header of [undefined, '', TOKEN, `Basic ${TOKEN}`, 'Bearer ', 'Bearer wrong']) {
            const outcome = run(security, header);
            assert.equal(outcome.next, false, String(header));
            assert.equal(outcome.status, 401);
            assert.equal(outcome.headers['WWW-Authenticate'], 'Bearer');
            assert.deepEqual(outcome.body, { error: 'Admin token required' });
        }
    });

    test('answers 429 to a throttled IP', () => {
        const security = loadSecurity({ ADMIN_TOKEN: TOKEN });
        for (let i = 0; i < 10; i++) run(security, 'Bearer wrong');
        const outcome = run(security, `Bearer ${TOKEN}`);
        assert.equal(outcome.next, false);
        assert.equal(outcome.status, 429);
        assert.match(outcome.body.error, /retry/);
    });
});

describe('createRateLimiter', () => {
    const { createRateLimiter } = loadSecurity();
    /** How many of `count` immediate events are accepted. */
    const accepted = (allow, count) => Array.from({ length: count }, allow).filter(Boolean).length;

    test('accepts a burst of twice the rate', (t) => {
        mockClock(t);
        assert.equal(accepted(createRateLimiter(5), 50), 10);
    });

    test('refills at the rate', (t) => {
        mockClock(t);
        const allow = createRateLimiter(5);
        accepted(allow, 10);
        t.mock.timers.tick(100);
        assert.equal(allow(), false, 'half a token is not enough');
        t.mock.timers.tick(100);
        assert.equal(accepted(allow, 5), 1);
        t.mock.timers.tick(1000);
        assert.equal(accepted(allow, 50), 5);
    });

    test('never saves up more than one burst', (t) => {
        mockClock(t);
        const allow = createRateLimiter(5);
        t.mock.timers.tick(3_600_000);
        assert.equal(accepted(allow, 50), 10);
    });

    test('0 means no limit', () => {
        assert.equal(accepted(createRateLimiter(0), 100_000), 100_000);
    });
});

describe('createLogThrottle', () => {
    const { createLogThrottle } = loadSecurity();

    test('allows one line per second for each key', (t) => {
        mockClock(t);
        const mayLog = createLogThrottle();
        assert.equal(mayLog('a'), true);
        assert.equal(mayLog('a'), false);
        assert.equal(mayLog('b'), true);
        t.mock.timers.tick(999);
        assert.equal(mayLog('a'), false);
        t.mock.timers.tick(1);
        assert.equal(mayLog('a'), true, 'refused calls do not postpone the next line');
    });

    test('two throttles are independent', (t) => {
        mockClock(t);
        assert.equal(createLogThrottle()('a'), true);
        assert.equal(createLogThrottle()('a'), true);
    });
});
