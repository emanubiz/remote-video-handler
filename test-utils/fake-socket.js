/**
 * @file Stand-in for `socket.io-client` in the tests of the React apps:
 *
 *     vi.mock('socket.io-client', () => import('../../test-utils/fake-socket.js'));
 *
 * The app's events are recorded in `socket.sent`; the test plays the server
 * with `open`, `receive` and `drop`.
 */

/** Every socket created by `io`, oldest first. */
export const sockets = [];

export function io(url, options) {
    const handlers = new Map();
    const socket = {
        url,
        options,
        connected: false,
        closed: false,
        /** @type {Array<[string, ...unknown[]]>} */
        sent: [],
        on(event, handler) { handlers.set(event, handler); },
        emit(event, ...args) { socket.sent.push([event, ...args]); },
        disconnect() { socket.connected = false; socket.closed = true; },
        receive(event, ...args) { handlers.get(event)?.(...args); },
        open() { socket.connected = true; socket.receive('connect'); },
        drop(reason = 'transport close') { socket.connected = false; socket.receive('disconnect', reason); },
    };
    sockets.push(socket);
    return socket;
}

/** A `fetch` response carrying `body` as JSON. */
export const jsonResponse = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
});
