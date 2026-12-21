/**
 * @file Unit tests of `config.js` against `docs/CONFIGURATION.md`. Each case
 * loads the module afresh from an empty temp folder.
 */

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { useTempCwd, load, CONFIG_VARS } = require('./helpers');

const cwd = useTempCwd();
const SERVER = path.resolve(__dirname, '..', '..');
const loadConfig = (env) => load('config', env);
const inCwd = (...parts) => path.join(cwd, ...parts);

afterEach(() => { fs.rmSync(inCwd('.env'), { force: true }); });

describe('defaults', () => {
    const expected = {
        port: 3000,
        host: '0.0.0.0',
        publicHost: '',
        logLevel: 'info',
        adminToken: '',
        allowedOrigins: [],
        maxClients: 500,
        maxConnectionsPerIp: 50,
        clientEventRate: 50,
        adminEventRate: 500,
        certDir: inCwd('cert'),
        tlsKeyPath: inCwd('cert', 'server.key'),
        tlsCertPath: inCwd('cert', 'server.crt'),
        staticDir: path.join(SERVER, 'static'),
        videosDir: path.join(SERVER, 'static', 'videos'),
        adminBuildDir: path.join(SERVER, 'static', 'admin-frontend'),
        clientBuildDir: path.join(SERVER, 'static', 'client-webapp'),
        stateFile: inCwd('data', 'state.json'),
        oscListenHost: '0.0.0.0',
        oscListenPort: 9000,
        bridgeServerUrl: 'https://localhost:3000',
        bridgeCaPath: '',
        oscAllowedSources: [],
        oscSenderHost: '127.0.0.1',
        oscSenderPort: 9000,
    };

    test('with nothing set', () => {
        assert.deepEqual({ ...loadConfig() }, expected);
    });

    test('empty values mean the default, except STATE_FILE', () => {
        const env = Object.fromEntries(CONFIG_VARS.map(name => [name, '']));
        assert.deepEqual({ ...loadConfig(env) }, { ...expected, stateFile: '' });
    });

    test('the configuration cannot be changed', () => {
        const config = loadConfig();
        assert.ok(Object.isFrozen(config));
    });
});

describe('values', () => {
    test('strings, numbers and limits are read; 0 is a valid limit', () => {
        const config = loadConfig({
            PORT: '8443', HOST: '127.0.0.1', PUBLIC_HOST: 'show.lan', LOG_LEVEL: 'WARN', ADMIN_TOKEN: 'secret',
            MAX_CLIENTS: '0', MAX_CONNECTIONS_PER_IP: '7', CLIENT_EVENT_RATE: '0', ADMIN_EVENT_RATE: '9',
            OSC_LISTEN_HOST: '127.0.0.1', OSC_SENDER_HOST: '10.0.0.5',
        });
        assert.equal(config.port, 8443);
        assert.equal(config.host, '127.0.0.1');
        assert.equal(config.publicHost, 'show.lan');
        assert.equal(config.logLevel, 'warn');
        assert.equal(config.adminToken, 'secret');
        assert.deepEqual([config.maxClients, config.maxConnectionsPerIp, config.clientEventRate, config.adminEventRate],
            [0, 7, 0, 9]);
        assert.equal(config.oscListenHost, '127.0.0.1');
        assert.equal(config.oscSenderHost, '10.0.0.5');
    });

    test('ports from 1 to 65535 only, for every port variable', () => {
        assert.equal(loadConfig({ PORT: '1' }).port, 1);
        assert.equal(loadConfig({ PORT: '65535' }).port, 65535);
        for (const name of ['PORT', 'OSC_LISTEN_PORT', 'OSC_SENDER_PORT']) {
            for (const value of ['0', '-1', '65536', '80.5', 'abc', '3000a', 'Infinity', ' ']) {
                assert.throws(() => loadConfig({ [name]: value }), new RegExp(`Invalid ${name}=`), `${name}="${value}"`);
            }
        }
    });

    test('limits refuse negative, fractional and non-numeric values', () => {
        for (const name of ['MAX_CLIENTS', 'MAX_CONNECTIONS_PER_IP', 'CLIENT_EVENT_RATE', 'ADMIN_EVENT_RATE']) {
            for (const value of ['-1', '1.5', 'abc', '10x', 'Infinity']) {
                assert.throws(() => loadConfig({ [name]: value }), new RegExp(`Invalid ${name}=`), `${name}="${value}"`);
            }
        }
    });

    test('lists are split on commas, trimmed, without empty items', () => {
        const config = loadConfig({ ALLOWED_ORIGINS: ' https://a.example ,, https://b.example , ', OSC_ALLOWED_SOURCES: ',10.0.0.1' });
        assert.deepEqual(config.allowedOrigins, ['https://a.example', 'https://b.example']);
        assert.deepEqual(config.oscAllowedSources, ['10.0.0.1']);
        assert.deepEqual(loadConfig({ ALLOWED_ORIGINS: ' , ' }).allowedOrigins, []);
    });

    test('the bridge URL follows PORT, the OSC sender follows OSC_LISTEN_PORT, unless set', () => {
        const derived = loadConfig({ PORT: '8443', OSC_LISTEN_PORT: '7000' });
        assert.equal(derived.bridgeServerUrl, 'https://localhost:8443');
        assert.equal(derived.oscListenPort, 7000);
        assert.equal(derived.oscSenderPort, 7000);
        const set = loadConfig({ BRIDGE_SERVER_URL: 'https://10.0.0.2:3000', OSC_LISTEN_PORT: '7000', OSC_SENDER_PORT: '7001' });
        assert.equal(set.bridgeServerUrl, 'https://10.0.0.2:3000');
        assert.equal(set.oscSenderPort, 7001);
    });
});

describe('paths', () => {
    test('relative paths are resolved from the working directory', () => {
        const config = loadConfig({
            CERT_DIR: 'tls', STATIC_DIR: 'public', VIDEOS_DIR: './media', STATE_FILE: 'run/state.json',
            TLS_KEY_PATH: 'k.pem', TLS_CERT_PATH: 'c.pem', BRIDGE_CA_PATH: 'ca.pem',
        });
        assert.equal(config.certDir, inCwd('tls'));
        assert.equal(config.staticDir, inCwd('public'));
        assert.equal(config.videosDir, inCwd('media'));
        assert.equal(config.stateFile, inCwd('run', 'state.json'));
        assert.equal(config.tlsKeyPath, inCwd('k.pem'));
        assert.equal(config.tlsCertPath, inCwd('c.pem'));
        assert.equal(config.bridgeCaPath, inCwd('ca.pem'));
    });

    test('the key, the certificate, the videos and the builds follow their folder', () => {
        const absolute = inCwd('abs');
        const config = loadConfig({ CERT_DIR: path.join(absolute, 'tls'), STATIC_DIR: path.join(absolute, 'public') });
        assert.equal(config.tlsKeyPath, path.join(absolute, 'tls', 'server.key'));
        assert.equal(config.tlsCertPath, path.join(absolute, 'tls', 'server.crt'));
        assert.equal(config.videosDir, path.join(absolute, 'public', 'videos'));
        assert.equal(config.adminBuildDir, path.join(absolute, 'public', 'admin-frontend'));
        assert.equal(config.clientBuildDir, path.join(absolute, 'public', 'client-webapp'));
    });
});

describe('.env file', () => {
    const skip = typeof process.loadEnvFile !== 'function' && 'needs Node 20.12';

    test('is read from the working directory, and the environment wins', { skip }, () => {
        fs.writeFileSync(inCwd('.env'), 'PORT=4000\nPUBLIC_HOST=from-file\nSTATE_FILE=\n');
        const config = loadConfig({ PUBLIC_HOST: 'from-env' });
        assert.equal(config.port, 4000);
        assert.equal(config.publicHost, 'from-env');
        assert.equal(config.stateFile, '');
    });
});
