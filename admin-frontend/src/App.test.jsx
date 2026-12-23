/**
 * @file Behaviour of the admin dashboard (`App.jsx`): login, client list and
 * the `adminCommand`s it sends. Socket.IO and `fetch` are mocked.
 */
import React from 'react';
import { render, screen, within, fireEvent, act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import App from './App';
import { sockets, jsonResponse } from '../../test-utils/fake-socket.js';

vi.mock('socket.io-client', () => import('../../test-utils/fake-socket.js'));

const ORIGIN = window.location.origin;
const VIDEOS = [{ id: 'a.mp4', name: 'Alfa', filename: 'a.mp4' }, { id: 'b.mp4', name: 'Beta', filename: 'b.mp4' }];

const client = (suffix, extra = {}) => ({
    clientId: `client-${suffix}`,
    socketId: `socket-${suffix}`,
    nickname: `Schermo ${suffix}`,
    status: 'Connesso',
    currentVideoId: 'a.mp4',
    currentVideoFilename: 'a.mp4',
    opacity: 1,
    clientVideoStatus: 'paused',
    videoDownloadStatus: 'complete',
    downloadProgress: { cachedCount: 2, totalCount: 2 },
    ...extra,
});

/** What `GET /api/videos` answers. */
let api;

beforeEach(() => {
    localStorage.clear();
    sockets.length = 0;
    api = { videos: () => jsonResponse(VIDEOS) };
    vi.stubGlobal('fetch', vi.fn(async () => api.videos()));
    for (const level of ['log', 'warn', 'error']) vi.spyOn(console, level).mockImplementation(() => {});
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------

const server = (socket, event, ...args) => act(async () => { socket.receive(event, ...args); });
const open = (socket) => act(async () => { socket.open(); });
const refuse = (socket, code) => server(socket, 'connect_error', Object.assign(new Error(code), { data: { code } }));
const emitted = (socket, name) => socket.sent.filter(([event]) => event === name).map(([, payload]) => payload);
const commands = (socket) => emitted(socket, 'adminCommand');
const button = (name, scope = screen) => scope.getByRole('button', { name });
const click = (element) => fireEvent.click(element);
const choose = (select, value) => fireEvent.change(select, { target: { value } });
/** The global video selector is the first one on the page. */
const globalSelect = () => screen.getAllByRole('combobox')[0];
/** Queries limited to the row of one screen. */
const card = (suffix) => within(screen.getByText(`client-${suffix}`).closest('li'));
const slider = (suffix) => card(suffix).getByRole('slider');

/** Renders the dashboard, connected, showing `clients`. */
async function start(clients = []) {
    const view = render(<App />);
    const socket = sockets.at(-1);
    await open(socket);
    await server(socket, 'clientListUpdate', clients);
    return { socket, view };
}

const payload = (targetClientId, command, videoId = 'a.mp4', opacity = null) => ({ targetClientId, command, videoId, opacity });

// ---------------------------------------------------------------------------

describe('login', () => {
    const tokenField = () => screen.getByLabelText('Token admin');
    const submit = async (value) => {
        fireEvent.change(tokenField(), { target: { value } });
        await act(async () => { click(button('Entra')); });
    };

    test('without a saved token connects as admin with no token and no "Esci"', async () => {
        const { socket } = await start();
        expect(socket.url).toBe(ORIGIN);
        expect(socket.options.auth).toEqual({ role: 'admin' });
        expect(screen.queryByRole('button', { name: 'Esci' })).toBeNull();
    });

    test.each([
        ['ADMIN_AUTH_REQUIRED', 'Questo server richiede il token admin.'],
        ['ADMIN_AUTH_INVALID', 'Token admin errato.'],
        ['ADMIN_AUTH_THROTTLED', 'Troppi tentativi falliti: riprova tra un minuto.'],
    ])('%s shows the form with its message', async (code, message) => {
        render(<App />);
        await refuse(sockets[0], code);
        expect(screen.getByText(message)).toBeTruthy();
        expect(tokenField().type).toBe('password');
    });

    test('other connection errors do not ask for a token', async () => {
        const { socket } = await start();
        await refuse(socket, 'TOO_MANY_CONNECTIONS');
        await server(socket, 'connect_error', new Error('xhr poll error'));
        expect(screen.queryByLabelText('Token admin')).toBeNull();
        expect(screen.getByText('Server disconnesso')).toBeTruthy();
    });

    test('saves the trimmed token and reconnects with it', async () => {
        render(<App />);
        await refuse(sockets[0], 'ADMIN_AUTH_REQUIRED');
        await submit('  s3cret  ');
        expect(localStorage.getItem('adminToken')).toBe('s3cret');
        expect(sockets).toHaveLength(2);
        expect(sockets[0].closed).toBe(true);
        expect(sockets[1].options.auth).toEqual({ role: 'admin', token: 's3cret' });
        await open(sockets[1]);
        expect(screen.getByText('Server connesso')).toBeTruthy();
        expect(button('Esci')).toBeTruthy();
    });

    test('a blank token is not submitted', async () => {
        render(<App />);
        await refuse(sockets[0], 'ADMIN_AUTH_REQUIRED');
        await submit('   ');
        expect(sockets).toHaveLength(1);
        expect(localStorage.getItem('adminToken')).toBeNull();
    });

    test('the same token can be tried again after it was refused', async () => {
        render(<App />);
        await refuse(sockets[0], 'ADMIN_AUTH_REQUIRED');
        await submit('same');
        await refuse(sockets[1], 'ADMIN_AUTH_THROTTLED');
        await submit('same');
        expect(sockets).toHaveLength(3);
    });

    test('a saved token is used at once', async () => {
        localStorage.setItem('adminToken', 'kept');
        const { socket } = await start();
        expect(socket.options.auth).toEqual({ role: 'admin', token: 'kept' });
    });

    test('"Esci" forgets the token and the client list, and reconnects without it', async () => {
        localStorage.setItem('adminToken', 'kept');
        const { socket } = await start([client('1')]);
        await act(async () => { click(button('Esci')); });
        expect(localStorage.getItem('adminToken')).toBeNull();
        expect(socket.closed).toBe(true);
        expect(sockets.at(-1).options.auth).toEqual({ role: 'admin' });
        expect(screen.queryByText('client-1')).toBeNull();
        expect(screen.getByText('Server disconnesso')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Esci' })).toBeNull();
    });

    test('the socket is closed on unmount', async () => {
        const { socket, view } = await start();
        view.unmount();
        expect(socket.closed).toBe(true);
    });
});

describe('client list', () => {
    test('says when there is no client', async () => {
        await start();
        expect(screen.getByText(`Nessuno schermo collegato. Apri ${ORIGIN}/client sul dispositivo da usare come schermo.`)).toBeTruthy();
    });

    test('shows each client with its video and its opacity', async () => {
        await start([
            client('1', { opacity: 0.25 }),
            client('2', { status: 'Disconnesso', currentVideoId: null, currentVideoFilename: null, opacity: undefined }),
        ]);
        const text = (suffix) => screen.getByText(`client-${suffix}`).closest('li').textContent;
        for (const part of ['Schermo 1', 'a.mp4', '25%']) expect(text('1')).toContain(part);
        for (const part of ['Schermo 2', 'Nessun video', '100%']) expect(text('2')).toContain(part);
        expect(screen.getByText('Schermi collegati: 1 su 2')).toBeTruthy();
    });

    test.each([
        ['In play', 'playing', { clientVideoStatus: 'playing' }],
        ['In pausa', 'idle', { clientVideoStatus: 'paused' }],
        ['Finito', 'idle', { clientVideoStatus: 'ended' }],
        ['Stato sconosciuto', 'waiting', { clientVideoStatus: 'unknown' }],
        ['Stato sconosciuto', 'waiting', { clientVideoStatus: undefined }],
        ['Lettura catalogo', 'waiting', { videoDownloadStatus: 'pending', downloadProgress: { cachedCount: 0, totalCount: 0 } }],
        ['Lettura catalogo', 'waiting', { videoDownloadStatus: undefined, downloadProgress: undefined }],
        ['Lettura catalogo 1/2', 'waiting', { videoDownloadStatus: 'pending', downloadProgress: { cachedCount: 1, totalCount: 2 } }],
        // What stops a screen comes before what it was playing.
        ['Catalogo video non letto', 'broken', { clientVideoStatus: 'playing', videoDownloadStatus: 'error' }],
        ['Disconnesso', 'broken', { status: 'Disconnesso', clientVideoStatus: 'playing', videoDownloadStatus: 'error' }],
        ['Non funziona', 'broken', { clientVideoStatus: 'unknown', error: 'codice 4' }],
        ['Non funziona', 'broken', { clientVideoStatus: 'paused', error: 'autoplay' }],
        ['Catalogo video non letto', 'broken', { videoDownloadStatus: 'error', error: 'HTTP 500' }],
        ['Disconnesso', 'broken', { status: 'Disconnesso', error: 'codice 4' }],
    ])('says "%s" (%s) for %o', async (text, tone, extra) => {
        await start([client('1', extra)]);
        expect(card('1').getByText(text).className).toBe(`state state-${tone}`);
    });

    test.each([
        ['Al ritorno: in play', { status: 'Disconnesso', clientVideoStatus: 'playing' }],
        ['Al ritorno: in pausa', { status: 'Disconnesso', clientVideoStatus: 'paused' }],
        ['In play', { clientVideoStatus: 'playing', videoDownloadStatus: 'error' }],
        ['In pausa', { clientVideoStatus: 'paused', videoDownloadStatus: 'pending' }],
        ['codice 4', { clientVideoStatus: 'unknown', error: 'codice 4' }],
    ])('adds "%s" for %o', async (text, extra) => {
        await start([client('1', extra)]);
        expect(card('1').getByText(text).classList.contains('state')).toBe(false);
    });

    test('marks the screens that are gone, and every row while the server is', async () => {
        const { socket } = await start([client('1'), client('2', { status: 'Disconnesso' })]);
        const isOffline = (suffix) => screen.getByText(`client-${suffix}`).closest('li').classList.contains('is-offline');
        expect([isOffline('1'), isOffline('2')]).toEqual([false, true]);
        const isStale = () => screen.getByRole('main').classList.contains('is-stale');
        expect(isStale()).toBe(false);
        await act(async () => { socket.drop(); });
        expect(isStale()).toBe(true);
        await open(socket);
        expect(isStale()).toBe(false);
    });

    test('follows clientListUpdate, ignoring what is not a list', async () => {
        const { socket } = await start([client('1')]);
        await server(socket, 'clientListUpdate', [client('2')]);
        expect(screen.queryByText('client-1')).toBeNull();
        expect(screen.getByText('client-2')).toBeTruthy();
        await server(socket, 'clientListUpdate', { error: 'x' });
        expect(screen.getByText('client-2')).toBeTruthy();
    });

    test('is asked for over the socket at every connection', async () => {
        const { socket } = await start();
        expect(emitted(socket, 'requestAdminStateSync')).toHaveLength(1);
        await act(async () => { socket.drop(); });
        await open(socket);
        expect(emitted(socket, 'requestAdminStateSync')).toHaveLength(2);
    });
});

describe('global commands', () => {
    test('"Play tutti" and "Pausa tutti"', async () => {
        const { socket } = await start();
        click(button('Play tutti'));
        click(button('Pausa tutti'));
        expect(commands(socket)).toEqual([payload('all', 'play'), payload('all', 'pause')]);
    });

    test('"Carica e avvia su tutti" sends the chosen video, the first one by default', async () => {
        const { socket } = await start([client('1')]);
        click(button('Carica e avvia su tutti'));
        choose(globalSelect(), 'b.mp4');
        // The choice made on one card does not apply to "all".
        choose(card('1').getByRole('combobox'), 'a.mp4');
        click(button('Carica e avvia su tutti'));
        expect(commands(socket)).toEqual([payload('all', 'changeVideoAndPlay'), payload('all', 'changeVideoAndPlay', 'b.mp4')]);
    });

    test('are disabled until connected and after a disconnection, when nothing is sent', async () => {
        render(<App />);
        const names = ['Play tutti', 'Pausa tutti', 'Carica e avvia su tutti'];
        names.forEach(name => expect(button(name).disabled).toBe(true));
        await open(sockets[0]);
        names.forEach(name => expect(button(name).disabled).toBe(false));
        await act(async () => { sockets[0].drop(); });
        names.forEach(name => expect(button(name).disabled).toBe(true));
        names.forEach(name => click(button(name)));
        expect(commands(sockets[0])).toEqual([]);
    });
});

describe('per-screen commands', () => {
    test('"Carica e avvia" sends the video shown on that card', async () => {
        const { socket } = await start([client('1', { currentVideoId: 'b.mp4' }), client('2')]);
        click(button('Carica e avvia', card('1')));
        choose(card('2').getByRole('combobox'), 'b.mp4');
        click(button('Carica e avvia', card('2')));
        choose(card('1').getByRole('combobox'), 'a.mp4');
        click(button('Carica e avvia', card('1')));
        expect(commands(socket)).toEqual([
            payload('client-1', 'changeVideoAndPlay', 'b.mp4'),
            payload('client-2', 'changeVideoAndPlay', 'b.mp4'),
            payload('client-1', 'changeVideoAndPlay', 'a.mp4'),
        ]);
    });

    test('a video no longer in the folder is neither shown nor sent', async () => {
        const { socket } = await start([client('1', { currentVideoId: 'gone.mp4' }), client('2')]);
        choose(globalSelect(), 'b.mp4');
        expect(card('1').getByRole('combobox').value).toBe('b.mp4');
        click(button('Carica e avvia', card('1')));
        expect(commands(socket)).toEqual([payload('client-1', 'changeVideoAndPlay', 'b.mp4')]);

        // The one chosen on the card disappears: back to the one the screen has.
        choose(card('2').getByRole('combobox'), 'b.mp4');
        api.videos = () => jsonResponse([VIDEOS[0]]);
        await open(socket);
        click(button('Carica e avvia', card('2')));
        expect(commands(socket).at(-1)).toEqual(payload('client-2', 'changeVideoAndPlay', 'a.mp4'));
    });

    test('one button plays or pauses, depending on the screen', async () => {
        const { socket } = await start([client('1'), client('2', { clientVideoStatus: 'playing' })]);
        click(button('Play', card('1')));
        click(button('Pausa', card('2')));
        expect(commands(socket)).toEqual([payload('client-1', 'play'), payload('client-2', 'pause')]);
        await server(socket, 'clientListUpdate', [client('1', { clientVideoStatus: 'playing' })]);
        expect(button('Pausa', card('1'))).toBeTruthy();
    });

    test('buttons are disabled until the screen has the catalog', async () => {
        await start([
            client('1'),
            client('2', { videoDownloadStatus: 'pending' }),
            client('3', { videoDownloadStatus: 'error' }),
        ]);
        for (const [suffix, disabled] of [['1', false], ['2', true], ['3', true]]) {
            expect(button('Carica e avvia', card(suffix)).disabled).toBe(disabled);
            expect(button('Play', card(suffix)).disabled).toBe(disabled);
            expect(slider(suffix).disabled).toBe(false);
        }
    });

    test('a disconnected screen only takes the command the server keeps for it', async () => {
        const { socket } = await start([
            client('1', { status: 'Disconnesso' }),
            // As restored after a restart of the server.
            client('2', { status: 'Disconnesso', videoDownloadStatus: 'pending' }),
        ]);
        for (const suffix of ['1', '2']) {
            expect(button('Play', card(suffix)).disabled).toBe(true);
            expect(slider(suffix).disabled).toBe(true);
            click(button('Carica e avvia', card(suffix)));
        }
        expect(commands(socket)).toEqual([payload('client-1', 'changeVideoAndPlay'), payload('client-2', 'changeVideoAndPlay')]);
    });

    test('everything on a card is disabled when the server is gone', async () => {
        const { socket } = await start([client('1')]);
        await act(async () => { socket.drop(); });
        expect(button('Carica e avvia', card('1')).disabled).toBe(true);
        expect(button('Play', card('1')).disabled).toBe(true);
        expect(slider('1').disabled).toBe(true);
    });
});

describe('opacity slider', () => {
    const opacity = (value, suffix = '1') => payload(`client-${suffix}`, 'setOpacity', null, value);
    const move = (value, suffix = '1') => act(() => { fireEvent.change(slider(suffix), { target: { value: String(value) } }); });
    const wait = (ms) => act(() => { vi.advanceTimersByTime(ms); });

    async function withFakeClock(clients = [client('1')]) {
        const started = await start(clients);
        vi.useFakeTimers();
        return started;
    }

    test('sends the first value at once, then at most one every 40 ms, ending with the last', async () => {
        const { socket } = await withFakeClock();
        await move(0.9);
        expect(commands(socket)).toEqual([opacity(0.9)]);
        await move(0.8);
        await wait(10);
        await move(0.7);
        await wait(29);
        expect(commands(socket)).toEqual([opacity(0.9)]);
        await wait(1);
        expect(commands(socket)).toEqual([opacity(0.9), opacity(0.7)]);
        await move(0.6);
        await wait(40);
        expect(commands(socket)).toEqual([opacity(0.9), opacity(0.7), opacity(0.6)]);
        await wait(1000);
        expect(commands(socket)).toHaveLength(3);
    });

    test('sends at once after a pause longer than 40 ms', async () => {
        const { socket } = await withFakeClock();
        await move(0.9);
        await wait(40);
        await move(0.5);
        expect(commands(socket)).toEqual([opacity(0.9), opacity(0.5)]);
    });

    test('throttles each screen on its own', async () => {
        const { socket } = await withFakeClock([client('1'), client('2')]);
        await move(0.9, '1');
        await move(0.3, '2');
        expect(commands(socket)).toEqual([opacity(0.9, '1'), opacity(0.3, '2')]);
    });

    test.each(['mouseUp', 'touchEnd', 'pointerUp', 'blur'])('%s sends the waiting value at once, only once', async (release) => {
        const { socket } = await withFakeClock();
        await move(0.9);
        await move(0.2);
        await act(() => { fireEvent[release](slider('1')); });
        expect(commands(socket)).toEqual([opacity(0.9), opacity(0.2)]);
        await wait(1000);
        await act(() => { fireEvent[release](slider('1')); });
        expect(commands(socket)).toHaveLength(2);
    });

    test('shows the value being dragged, then the server\'s again after release', async () => {
        const { socket } = await withFakeClock();
        await move(0.3);
        await server(socket, 'clientListUpdate', [client('1', { opacity: 0.8 })]);
        expect(slider('1').value).toBe('0.3');
        expect(card('1').getByText('30%')).toBeTruthy();
        await act(() => { fireEvent.pointerUp(slider('1')); });
        expect(slider('1').value).toBe('0.8');
    });

    test.each([
        ['the screen', async (socket) => {
            await server(socket, 'clientListUpdate', [client('1', { status: 'Disconnesso', opacity: 0.8 })]);
            await server(socket, 'clientListUpdate', [client('1', { opacity: 0.8 })]);
        }],
        ['the server', async (socket) => {
            await act(async () => { socket.drop(); });
            await open(socket);
            await server(socket, 'clientListUpdate', [client('1', { opacity: 0.8 })]);
        }],
    ])('follows the server again if %s goes away during a drag', async (who, leaveAndReturn) => {
        const { socket } = await start([client('1')]);
        await move(0.3);
        await leaveAndReturn(socket);
        expect(slider('1').value).toBe('0.8');
    });

    test('from the keyboard follows the server again when the key is released', async () => {
        const { socket } = await start([client('1')]);
        fireEvent.keyDown(slider('1'), { key: 'ArrowLeft' });
        await move(0.99);
        fireEvent.keyUp(slider('1'), { key: 'ArrowLeft' });
        await server(socket, 'clientListUpdate', [client('1', { opacity: 0.4 })]);
        expect(slider('1').value).toBe('0.4');
    });

    test('still works if the token changes during a drag', async () => {
        localStorage.setItem('adminToken', 'kept');
        await withFakeClock();
        await move(0.9);
        await move(0.2);
        await act(async () => { click(button('Esci')); });
        const socket = sockets.at(-1);
        await open(socket);
        await server(socket, 'clientListUpdate', [client('1')]);
        await move(0.5);
        await wait(40);
        expect(commands(socket)).toEqual([opacity(0.5)]);
    });

    describe('with a finger', () => {
        /** One finger on the slider; `others` are elsewhere on the page. */
        const at = (clientX, clientY, others = []) => {
            const finger = { clientX, clientY };
            return { touches: [...others, finger], targetTouches: [finger], changedTouches: [finger] };
        };
        const change = (value) => fireEvent.change(slider('1'), { target: { value } });
        const values = (socket) => commands(socket).map(({ opacity }) => opacity);

        test('scrolling the page from the slider does not change the opacity', async () => {
            const { socket } = await start([client('1')]);
            fireEvent.touchStart(slider('1'), at(100, 100));
            fireEvent.change(slider('1'), { target: { value: '0.2' } });
            fireEvent.touchMove(slider('1'), at(102, 120));
            fireEvent.change(slider('1'), { target: { value: '0.21' } });
            fireEvent.touchCancel(slider('1'), at(102, 120));
            fireEvent.change(slider('1'), { target: { value: '0.22' } });
            fireEvent.blur(slider('1'));
            expect(values(socket)).toEqual([]);
            expect(slider('1').value).toBe('1');
        });

        test('neither does a scroll the browser takes over before any movement is seen', async () => {
            const { socket } = await start([client('1')]);
            fireEvent.touchStart(slider('1'), at(100, 100));
            fireEvent.change(slider('1'), { target: { value: '0.2' } });
            fireEvent.touchCancel(slider('1'), at(100, 100));
            expect(values(socket)).toEqual([]);
        });

        test('a sideways drag and a tap do', async () => {
            const { socket } = await start([client('1')]);
            fireEvent.touchStart(slider('1'), at(100, 100));
            fireEvent.change(slider('1'), { target: { value: '0.2' } });
            expect(values(socket)).toEqual([]);
            fireEvent.touchMove(slider('1'), at(120, 103));
            expect(values(socket)).toEqual([0.2]);
            fireEvent.change(slider('1'), { target: { value: '0.4' } });
            fireEvent.touchEnd(slider('1'), at(120, 103));
            expect(values(socket)).toEqual([0.2, 0.4]);

            fireEvent.touchStart(slider('1'), at(200, 100));
            fireEvent.change(slider('1'), { target: { value: '0.7' } });
            fireEvent.touchEnd(slider('1'), at(200, 100));
            expect(values(socket)).toEqual([0.2, 0.4, 0.7]);
        });

        // Browsers that keep sending touch events while the page scrolls.
        test('neither does a scroll that ends with touchend; the next tap works', async () => {
            const { socket } = await start([client('1')]);
            fireEvent.touchStart(slider('1'), at(100, 100));
            change('0.2');
            fireEvent.touchMove(slider('1'), at(102, 120));
            change('0.21');
            fireEvent.touchEnd(slider('1'), at(102, 120));
            change('0.22');
            expect(values(socket)).toEqual([]);
            fireEvent.touchStart(slider('1'), at(100, 100));
            change('0.5');
            fireEvent.touchEnd(slider('1'), at(100, 100));
            expect(values(socket)).toEqual([0.5]);
        });

        test('a movement at first slanting is decided by how it goes on', async () => {
            const { socket } = await start([client('1')]);
            const slanting = () => {
                fireEvent.touchStart(slider('1'), at(100, 100));
                change('0.3');
                fireEvent.touchMove(slider('1'), at(111, 108));
                expect(values(socket)).toEqual([]);
            };
            slanting();
            fireEvent.touchMove(slider('1'), at(114, 140));
            fireEvent.touchEnd(slider('1'), at(114, 140));
            expect(values(socket)).toEqual([]);

            // Never decided: not a tap either.
            slanting();
            fireEvent.touchEnd(slider('1'), at(111, 108));
            expect(values(socket)).toEqual([]);

            slanting();
            fireEvent.touchMove(slider('1'), at(130, 110));
            expect(values(socket)).toEqual([0.3]);
        });

        test('a finger resting elsewhere does not matter', async () => {
            const { socket } = await start([client('1')]);
            const resting = [{ clientX: 10, clientY: 500 }];
            fireEvent.touchStart(slider('1'), at(100, 100, resting));
            change('0.2');
            fireEvent.touchMove(slider('1'), at(125, 102, resting));
            expect(values(socket)).toEqual([0.2]);
        });

        test('a value that comes just after the release does not hold the slider', async () => {
            const { socket } = await start([client('1')]);
            fireEvent.touchStart(slider('1'), at(100, 100));
            fireEvent.touchMove(slider('1'), at(125, 100));
            fireEvent.touchEnd(slider('1'), at(125, 100));
            change('0.6');
            expect(values(socket)).toEqual([0.6]);
            await server(socket, 'clientListUpdate', [client('1', { opacity: 0.8 })]);
            expect(slider('1').value).toBe('0.8');
        });

        test.each(['mouseDown', 'keyDown'])('%s takes over after a scroll', async (event) => {
            const { socket } = await start([client('1')]);
            fireEvent.touchStart(slider('1'), at(100, 100));
            fireEvent.touchCancel(slider('1'), at(100, 100));
            fireEvent[event](slider('1'));
            change('0.99');
            expect(values(socket)).toEqual([0.99]);
        });
    });

    test('a waiting value is not sent after unmount', async () => {
        const { socket, view } = await withFakeClock();
        await move(0.9);
        await move(0.2);
        view.unmount();
        await wait(1000);
        expect(commands(socket)).toEqual([opacity(0.9)]);
    });
});

describe('video list', () => {
    test('fills the selectors with the names', async () => {
        await start([client('1')]);
        for (const select of screen.getAllByRole('combobox')) {
            expect(within(select).getAllByRole('option').map(option => [option.value, option.textContent]))
                .toEqual([['a.mp4', 'Alfa'], ['b.mp4', 'Beta']]);
        }
    });

    test.each([
        ['an HTTP error', () => jsonResponse({ error: 'x' }, 500), 'HTTP 500'],
        ['a body that is not a list', () => jsonResponse({}), 'Risposta lista video non valida'],
        ['a network error', () => { throw new Error('offline'); }, 'offline'],
    ])('with %s shows a message and disables the video controls', async (_name, respond, reason) => {
        api.videos = respond;
        await start([client('1')]);
        expect(screen.getByText(`Impossibile leggere la lista video (${reason}).`)).toBeTruthy();
        screen.getAllByRole('combobox').forEach(select => expect(select.disabled).toBe(true));
        expect(button('Carica e avvia su tutti').disabled).toBe(true);
        expect(button('Play tutti').disabled).toBe(false);
    });

    test('the message goes away when a later read succeeds', async () => {
        api.videos = () => jsonResponse({}, 500);
        const { socket } = await start();
        api.videos = () => jsonResponse(VIDEOS);
        await open(socket);
        expect(screen.queryByText(/Impossibile leggere/)).toBeNull();
        expect(button('Carica e avvia su tutti').disabled).toBe(false);
    });

    test('sends the video the selector shows after the chosen one was removed', async () => {
        const { socket } = await start();
        choose(globalSelect(), 'b.mp4');
        api.videos = () => jsonResponse([VIDEOS[0]]);
        await open(socket);
        expect(globalSelect().value).toBe('a.mp4');
        click(button('Carica e avvia su tutti'));
        expect(commands(socket).at(-1).videoId).toBe('a.mp4');
    });
});

describe('tab visibility', () => {
    test('asks for a state sync when the tab becomes visible, if connected', async () => {
        let state = 'hidden';
        vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state);
        const change = (next) => { state = next; fireEvent(document, new Event('visibilitychange')); };
        const { socket, view } = await start();
        const syncs = () => socket.sent.filter(([event]) => event === 'requestAdminStateSync').length;

        socket.sent.length = 0; // the one sent on connection
        change('hidden');
        expect(syncs()).toBe(0);
        change('visible');
        expect(syncs()).toBe(1);
        await act(async () => { socket.drop(); });
        change('visible');
        expect(syncs()).toBe(1);
        await open(socket);
        expect(syncs()).toBe(2);
        view.unmount();
        socket.connected = true;
        change('visible');
        expect(syncs()).toBe(2);
    });
});
