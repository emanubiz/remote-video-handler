/**
 * @file OSC test sender (`npm run osc:test`): sends three test messages to
 * the bridge (`OSC_SENDER_HOST`:`OSC_SENDER_PORT`, default 127.0.0.1:9000)
 * and exits. Useful to check the bridge without Resolume/TouchDesigner.
 *
 * Messages sent:
 * 1. `/composition/layers/1/clips/1/connect` (Resolume trigger -> video2.mp4)
 * 2. `/command/play`
 * 3. `/command/changeVideo "video123.mp4"` (unknown video: the server logs a warning)
 *
 * @module scripts/osc-sender
 */

const { Client: OscClient } = require('node-osc');
const config = require('../src/config');
const log = require('../src/utils/logger').createLogger('SENDER');

log.info(`Invio messaggi OSC a ${config.oscSenderHost}:${config.oscSenderPort}...`);

const client = new OscClient(config.oscSenderHost, config.oscSenderPort);

// Test 1: the Resolume clip trigger
client.send('/composition/layers/1/clips/1/connect', () => {
    log.info('Inviato: /composition/layers/1/clips/1/connect');
});

// Test 2: a plain command
client.send('/command/play', () => {
    log.info('Inviato: /command/play');
});

// Test 3: video change with a fake id (the server will log "non trovato")
client.send('/command/changeVideo', 'video123.mp4', () => {
    log.info('Inviato: /command/changeVideo video123.mp4');
});

// Close after a short delay so the UDP packets are flushed.
setTimeout(() => {
    client.close();
    log.info('Client OSC chiuso.');
}, 500);
