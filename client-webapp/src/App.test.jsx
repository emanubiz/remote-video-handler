/**
 * @file Behaviour of the screen (`App.jsx`): registration, the commands of
 * `docs/PROTOCOL.md#videocommand` and what it reports back. Socket.IO, `fetch`
 * and the media methods jsdom lacks are mocked.
 */
import React from 'react';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import App from './App';
import { sockets, jsonResponse } from '../../test-utils/fake-socket.js';

vi.mock('socket.io-client', () => import('../../test-utils/fake-socket.js'));

const ORIGIN = window.location.origin;
const VIDEOS = [{ id: 'a.mp4', name: 'A', filename: 'a.mp4' }, { id: 'b.mp4', name: 'B', filename: 'b.mp4' }];
const CATALOG = { videoDownloadStatus: 'complete', downloadProgress: { cachedCount: 2, totalCount: 2 } };

let media;

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    sockets.length = 0;
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(VIDEOS)));
    for (const level of ['log', 'warn', 'error']) vi.spyOn(console, level).mockImplementation(() => {});

    // jsdom has no media playback: `play` and `pause` keep `paused` up to date
    // and fire the events a browser would.
    const playing = new WeakSet();
    vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function paused() { return !playing.has(this); });
    media = {
        play: vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function play() {
            playing.add(this);
            fireEvent.playing(this);
        }),
        pause: vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function pause() {
            if (!playing.delete(this)) return;
            fireEvent.pause(this);
        }),
        load: vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {}),
    };
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------

/** Lets pending promises (fetch, play) settle. */
const settle = () => act(async () => {});
const server = (socket, event, ...args) => act(async () => { socket.receive(event, ...args); });
const video = () => document.querySelector('video');
const emitted = (socket, name) => socket.sent.filter(([event]) => event === name).map(([, ...args]) => args);
/** The status reports sent since the last call. */
function reports(socket) {
    const updates = emitted(socket, 'clientStatusUpdate').map(([, update]) => update);
    socket.sent.length = 0;
    return updates;
}

/** Renders a registered screen, connects it and waits for the catalog. */
async function start({ nickname = 'Schermo 1', clientId = 'client-abc' } = {}) {
    if (nickname) localStorage.setItem('nickname', nickname);
    if (clientId) localStorage.setItem('clientId', clientId);
    const view = render(<App />);
    const socket = sockets.at(-1);
    await act(async () => { socket.open(); });
    return { socket, view };
}

/** A `videoCommand`, by default for `a.mp4`. */
const command = (socket, name, extra = {}) => server(socket, 'videoCommand', {
    command: name, videoId: 'a.mp4', videoFilename: 'a.mp4', opacity: 1, clientVideoStatus: 'paused', ...extra,
});

/** A connected screen with `a.mp4` loaded, playing if asked. */
async function loaded({ playing = false } = {}) {
    const { socket, view } = await start();
    await command(socket, 'updateState');
    if (playing) {
        await command(socket, 'play');
        expect(video().paused).toBe(false);
    }
    socket.sent.length = 0;
    media.play.mockClear();
    media.pause.mockClear();
    media.load.mockClear();
    return { socket, view };
}

/** Fires `loadeddata` as the browser does once the new source is readable. */
const loadedData = () => act(async () => { fireEvent.loadedData(video()); });

// ---------------------------------------------------------------------------

describe('nickname form', () => {
    const input = () => screen.getByPlaceholderText('Es: Palco sinistro');
    const type = (value) => fireEvent.change(input(), { target: { value } });

    test('is shown on first start, without connecting', async () => {
        render(<App />);
        await settle();
        expect(input().maxLength).toBe(64);
        expect(sockets).toHaveLength(0);
        expect(fetch).not.toHaveBeenCalled();
    });

    test('refuses an empty or blank nickname', () => {
        render(<App />);
        for (const value of ['', '   ']) {
            type(value);
            fireEvent.click(screen.getByRole('button', { name: 'Connetti' }));
        }
        expect(screen.getByRole('alert')).toBeTruthy();
        expect(document.activeElement).toBe(screen.getByPlaceholderText('Es: Palco sinistro'));
        expect(localStorage.getItem('nickname')).toBeNull();
        expect(sockets).toHaveLength(0);
        type('P');
        expect(screen.queryByRole('alert')).toBeNull();
    });

    test('saves the trimmed nickname and connects to the page\'s server', async () => {
        render(<App />);
        type('  Palco  ');
        fireEvent.click(screen.getByRole('button', { name: 'Connetti' }));
        await settle();
        expect(localStorage.getItem('nickname')).toBe('Palco');
        expect(sockets).toHaveLength(1);
        expect(sockets[0].url).toBe(ORIGIN);
        await act(async () => { sockets[0].open(); });
        expect(emitted(sockets[0], 'registerClient')[0][0].nickname).toBe('Palco');
    });

    test('Enter submits, other keys do not', async () => {
        render(<App />);
        type('Palco');
        fireEvent.keyDown(input(), { key: 'a' });
        expect(sockets).toHaveLength(0);
        fireEvent.keyDown(input(), { key: 'Enter' });
        await settle();
        expect(sockets).toHaveLength(1);
    });
});

describe('registration', () => {
    test('sends the saved id, the nickname and a new secret', async () => {
        const { socket } = await start();
        const [[payload]] = emitted(socket, 'registerClient');
        expect(payload).toEqual({ suggestedId: 'client-abc', nickname: 'Schermo 1', clientSecret: localStorage.getItem('clientSecret') });
        // 32 random bytes, base64url: what the server accepts.
        expect(payload.clientSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    test('has no id on first start', async () => {
        const { socket } = await start({ clientId: null });
        expect(emitted(socket, 'registerClient')[0][0].suggestedId).toBeNull();
    });

    test('keeps the same secret across restarts, not a fixed one', async () => {
        const first = await start();
        const secret = emitted(first.socket, 'registerClient')[0][0].clientSecret;
        first.view.unmount();
        const second = await start();
        expect(emitted(second.socket, 'registerClient')[0][0].clientSecret).toBe(secret);
        second.view.unmount();
        localStorage.clear();
        const other = await start();
        expect(emitted(other.socket, 'registerClient')[0][0].clientSecret).not.toBe(secret);
    });

    test('a reconnection registers again with the id the server assigned', async () => {
        const { socket } = await start({ clientId: null });
        const secret = emitted(socket, 'registerClient')[0][0].clientSecret;
        await command(socket, 'updateState', { clientId: 'client-new', nickname: 'Schermo 1-42' });
        await act(async () => { socket.drop(); });
        expect(screen.getByText('Disconnesso')).toBeTruthy();
        await act(async () => { socket.open(); });
        expect(screen.getByText('Connesso')).toBeTruthy();
        expect(emitted(socket, 'registerClient').at(-1)[0])
            .toEqual({ suggestedId: 'client-new', nickname: 'Schermo 1-42', clientSecret: secret });
        expect(sockets).toHaveLength(1);
    });

    test('an extra window keeps its own identity and leaves the screen\'s alone', async () => {
        const { socket, view } = await start();
        await command(socket, 'updateState', { clientId: 'client-extra', nickname: 'Schermo 1-42', extraWindow: true });
        await server(socket, 'nicknameUpdated', 'Schermo 1-42');
        // A later registration of the same window is not marked any more.
        await command(socket, 'updateState', { clientId: 'client-extra2', nickname: 'Schermo 1-43', extraWindow: false });
        expect(localStorage.getItem('clientId')).toBe('client-abc');
        expect(localStorage.getItem('nickname')).toBe('Schermo 1');
        view.unmount();

        // Reloaded, it is still the extra window.
        const reloaded = await start();
        expect(emitted(reloaded.socket, 'registerClient')[0][0])
            .toMatchObject({ suggestedId: 'client-extra2', nickname: 'Schermo 1-43' });
        reloaded.view.unmount();

        // Closed (its sessionStorage ends), the next one is the screen.
        sessionStorage.clear();
        const next = await start();
        expect(emitted(next.socket, 'registerClient')[0][0])
            .toMatchObject({ suggestedId: 'client-abc', nickname: 'Schermo 1' });
    });

    test('works with the browser storage blocked, keeping its identity until closed', async () => {
        const blocked = () => { throw new DOMException('blocked', 'SecurityError'); };
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
        render(<App />);
        fireEvent.change(screen.getByPlaceholderText('Es: Palco sinistro'), { target: { value: 'Palco' } });
        fireEvent.click(screen.getByRole('button', { name: 'Connetti' }));
        const socket = sockets.at(-1);
        await act(async () => { socket.open(); });
        await command(socket, 'updateState', { clientId: 'client-new', nickname: 'Palco' });
        await act(async () => { socket.drop(); });
        await act(async () => { socket.open(); });
        const [[first], [again]] = emitted(socket, 'registerClient');
        expect(first.clientSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(again).toEqual({ suggestedId: 'client-new', nickname: 'Palco', clientSecret: first.clientSecret });
    });

    test('a connection error is shown', async () => {
        const { socket } = await start();
        await server(socket, 'connect_error', new Error('xhr poll error'));
        expect(screen.getByText('Errore di connessione')).toBeTruthy();
    });

    test('a nickname changed by the server is shown and saved', async () => {
        const { socket } = await start();
        await server(socket, 'nicknameUpdated', 'Schermo 1-7');
        expect(screen.getByText('Schermo 1-7')).toBeTruthy();
        expect(localStorage.getItem('nickname')).toBe('Schermo 1-7');
        for (const value of ['', null, 5]) await server(socket, 'nicknameUpdated', value);
        expect(localStorage.getItem('nickname')).toBe('Schermo 1-7');
    });

    test('presenceCheck is acknowledged', async () => {
        const { socket } = await start();
        const ack = vi.fn();
        await server(socket, 'presenceCheck', ack);
        expect(ack).toHaveBeenCalledTimes(1);
        await server(socket, 'presenceCheck');
    });

    test('the socket is closed on unmount', async () => {
        const { socket, view } = await start();
        expect(socket.closed).toBe(false);
        view.unmount();
        expect(socket.closed).toBe(true);
    });
});

describe('updateState', () => {
    test('stores id and nickname, loads the video, applies the opacity', async () => {
        const { socket } = await start({ clientId: null });
        reports(socket);
        await command(socket, 'updateState', { clientId: 'client-new', nickname: 'Schermo 9', opacity: 0.4 });
        expect(localStorage.getItem('clientId')).toBe('client-new');
        expect(localStorage.getItem('nickname')).toBe('Schermo 9');
        expect(screen.getByText('client-new')).toBeTruthy();
        expect(screen.getByText('Schermo 9')).toBeTruthy();
        expect(video().src).toBe(`${ORIGIN}/videos/a.mp4`);
        expect(video().muted).toBe(true);
        expect(video().loop).toBe(true);
        expect(document.querySelector('.App').style.opacity).toBe('0.4');
        expect(emitted(socket, 'clientStatusUpdate')).toEqual([['client-new', CATALOG]]);
    });

    test('encodes the file name in the URL', async () => {
        const { socket } = await start();
        await command(socket, 'updateState', { videoId: 'a b#1?.mp4', videoFilename: 'a b#1?.mp4' });
        expect(video().src).toBe(`${ORIGIN}/videos/a%20b%231%3F.mp4`);
    });

    test('without a video shows the id', async () => {
        const { socket } = await start();
        await command(socket, 'updateState', { videoId: null, videoFilename: null });
        expect(video()).toBeNull();
        expect(screen.getByText('In attesa di un video dalla regia')).toBeTruthy();
        expect(screen.getByText('client-abc')).toBeTruthy();
    });

    test('"playing" starts the video once it has loaded', async () => {
        const { socket } = await start();
        await command(socket, 'updateState', { clientVideoStatus: 'playing' });
        expect(media.play).not.toHaveBeenCalled();
        reports(socket);
        await loadedData();
        expect(video().paused).toBe(false);
        expect(reports(socket)).toEqual([{ clientVideoStatus: 'playing' }]);
    });

    test('"paused" does not start it, and pauses a playing one', async () => {
        const fresh = await start();
        await command(fresh.socket, 'updateState');
        await loadedData();
        expect(media.play).not.toHaveBeenCalled();
        fresh.view.unmount();

        const { socket } = await loaded({ playing: true });
        await command(socket, 'updateState');
        expect(video().paused).toBe(true);
    });

    test('"playing" for the video already loaded resumes it without reloading', async () => {
        const { socket } = await loaded();
        Object.defineProperty(video(), 'readyState', { value: 4, configurable: true });
        await command(socket, 'updateState', { clientVideoStatus: 'playing' });
        expect(video().paused).toBe(false);
        expect(media.load).not.toHaveBeenCalled();
    });
});

describe('videoCommand', () => {
    test('changeVideo loads the new video without playing it, even over a playing one', async () => {
        const { socket } = await loaded({ playing: true });
        await command(socket, 'changeVideo', { videoId: 'b.mp4', videoFilename: 'b.mp4' });
        expect(video().src).toBe(`${ORIGIN}/videos/b.mp4`);
        expect(media.load).toHaveBeenCalledTimes(1);
        await loadedData();
        expect(media.play).not.toHaveBeenCalled();
        expect(reports(socket)).toEqual([{ currentVideoId: 'b.mp4', currentVideoFilename: 'b.mp4', clientVideoStatus: 'paused' }]);
    });

    test('changeVideo with the video already loaded pauses it and reports "paused"', async () => {
        const { socket } = await loaded({ playing: true });
        await command(socket, 'changeVideo');
        expect(video().paused).toBe(true);
        expect(media.load).not.toHaveBeenCalled();
        expect(reports(socket)).toEqual([{ clientVideoStatus: 'paused' }]);
        // Already paused: still reported.
        await command(socket, 'changeVideo');
        expect(reports(socket)).toEqual([{ clientVideoStatus: 'paused' }]);
    });

    test('changeVideoAndPlay loads the new video and plays it on loadeddata', async () => {
        const { socket } = await loaded();
        await command(socket, 'changeVideoAndPlay', { videoId: 'b.mp4', videoFilename: 'b.mp4' });
        expect(video().src).toBe(`${ORIGIN}/videos/b.mp4`);
        expect(media.play).not.toHaveBeenCalled();
        expect(reports(socket)).toEqual([{ currentVideoId: 'b.mp4', currentVideoFilename: 'b.mp4' }]);
        await loadedData();
        expect(video().paused).toBe(false);
        expect(reports(socket)).toEqual([{ clientVideoStatus: 'playing' }]);
    });

    test('changeVideoAndPlay with the video already loaded plays it, or confirms it is playing', async () => {
        const { socket } = await loaded();
        await command(socket, 'changeVideoAndPlay');
        expect(video().paused).toBe(false);
        expect(media.load).not.toHaveBeenCalled();
        expect(reports(socket)).toEqual([{ clientVideoStatus: 'playing' }]);
        await command(socket, 'changeVideoAndPlay');
        expect(media.play).toHaveBeenCalledTimes(1);
        expect(reports(socket)).toEqual([{ clientVideoStatus: 'playing' }]);
    });

    test('the same video again, then another one, then back', async () => {
        const { socket } = await loaded();
        for (const name of ['b.mp4', 'b.mp4', 'a.mp4']) {
            await command(socket, 'changeVideoAndPlay', { videoId: name, videoFilename: name });
            await loadedData();
            expect(video().src).toBe(`${ORIGIN}/videos/${name}`);
            expect(video().paused).toBe(false);
        }
        expect(media.load).toHaveBeenCalledTimes(2);
    });

    test('play and pause drive the video and report what happened', async () => {
        const { socket } = await loaded();
        await command(socket, 'play');
        expect(video().paused).toBe(false);
        expect(reports(socket)).toEqual([{ clientVideoStatus: 'playing' }]);
        await command(socket, 'pause');
        expect(video().paused).toBe(true);
        expect(reports(socket)).toEqual([{ clientVideoStatus: 'paused' }]);
    });

    test('a pause cancels the autoplay of a video still loading', async () => {
        const { socket } = await loaded();
        await command(socket, 'changeVideoAndPlay', { videoId: 'b.mp4', videoFilename: 'b.mp4' });
        await command(socket, 'pause');
        await loadedData();
        expect(media.play).not.toHaveBeenCalled();
    });

    test('pause without a video still reports "paused"', async () => {
        const { socket } = await start();
        await command(socket, 'updateState', { videoId: null, videoFilename: null });
        reports(socket);
        await command(socket, 'pause', { videoId: null, videoFilename: null });
        expect(reports(socket)).toEqual([{ clientVideoStatus: 'paused' }]);
    });

    test('setOpacity applies and reports a new value from 0 to 1 only', async () => {
        const { socket } = await loaded();
        const opacity = () => document.querySelector('.App').style.opacity;
        for (const value of [0, 0.5, 1]) {
            await command(socket, 'setOpacity', { opacity: value });
            expect(opacity()).toBe(String(value));
            expect(reports(socket)).toEqual([{ opacity: value }]);
        }
        for (const value of [1, -0.1, 1.1, '0.2', null, undefined, NaN]) {
            await command(socket, 'setOpacity', { opacity: value });
            expect(opacity()).toBe('1');
        }
        expect(reports(socket)).toEqual([]);
    });

    test('an unknown command changes nothing', async () => {
        const { socket } = await loaded();
        await command(socket, 'selfDestruct', { videoId: 'b.mp4', videoFilename: 'b.mp4' });
        expect(video().src).toBe(`${ORIGIN}/videos/a.mp4`);
        expect(reports(socket)).toEqual([]);
    });
});

describe('what the <video> reports', () => {
    test('ended', async () => {
        const { socket } = await loaded();
        fireEvent.ended(video());
        expect(reports(socket)).toEqual([{ clientVideoStatus: 'ended' }]);
    });

    test('playing, pause and ended are not reported while the tab is hidden', async () => {
        const { socket } = await loaded();
        vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
        fireEvent.playing(video());
        fireEvent.pause(video());
        fireEvent.ended(video());
        expect(reports(socket)).toEqual([]);
    });

    test('a file that cannot be loaded is shown and reported, until the video changes', async () => {
        const { socket } = await loaded();
        Object.defineProperty(video(), 'error', { value: { code: 4 }, configurable: true });
        await act(async () => { fireEvent.error(video()); });
        const message = 'Errore caricamento video (codice 4)';
        expect(screen.getByText(message)).toBeTruthy();
        expect(reports(socket)).toEqual([{ clientVideoStatus: 'unknown', error: message }]);
        await command(socket, 'changeVideo', { videoId: 'b.mp4', videoFilename: 'b.mp4' });
        expect(screen.queryByText(message)).toBeNull();
    });

    test('a video that failed is loaded again by a reconnection or by a command for the same video', async () => {
        const cases = [
            ['updateState', 'playing', true],
            ['updateState', 'paused', false],
            ['play', 'playing', true],
            ['changeVideoAndPlay', 'playing', true],
            ['changeVideo', 'paused', false],
        ];
        for (const [name, clientVideoStatus, plays] of cases) {
            const { socket, view } = await loaded();
            Object.defineProperty(video(), 'error', { value: { code: 2 }, configurable: true });
            await act(async () => { fireEvent.error(video()); });
            await command(socket, name, { clientVideoStatus });
            expect(media.load, name).toHaveBeenCalledTimes(1);
            expect(media.play, name).not.toHaveBeenCalled();
            expect(screen.queryByText(/Errore caricamento video/), name).toBeNull();

            Object.defineProperty(video(), 'error', { value: null, configurable: true });
            await loadedData();
            expect(!video().paused, name).toBe(plays);
            view.unmount();
        }
    });

    test('a refused play() is shown and reported, never as "playing"', async () => {
        const { socket } = await loaded();
        media.play.mockRejectedValue(Object.assign(new Error('autoplay blocked'), { name: 'NotAllowedError' }));
        await command(socket, 'play');
        expect(screen.getByText('autoplay blocked')).toBeTruthy();
        expect(reports(socket)).toEqual([{ clientVideoStatus: 'paused', error: 'autoplay blocked' }]);
    });

    test('an AbortError from play() is ignored', async () => {
        const { socket } = await loaded();
        media.play.mockRejectedValue(Object.assign(new Error('interrupted'), { name: 'AbortError' }));
        await command(socket, 'play');
        expect(media.play).toHaveBeenCalled();
        expect(screen.queryByText('interrupted')).toBeNull();
        expect(reports(socket)).toEqual([]);
    });
});

describe('video catalog', () => {
    test('is read from /api/videos and reported as complete', async () => {
        const { socket } = await start();
        expect(fetch).toHaveBeenCalledWith(`${ORIGIN}/api/videos`);
        expect(screen.queryByText(/catalogo/i)).toBeNull();
        await command(socket, 'updateState');
        expect(emitted(socket, 'clientStatusUpdate').at(-1)).toEqual(['client-abc', CATALOG]);
    });

    test('that arrives after registration is reported when it does', async () => {
        let answer;
        fetch.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
        const { socket } = await start();
        await command(socket, 'updateState');
        expect(screen.getByText('Lettura del catalogo video')).toBeTruthy();
        expect(reports(socket)).toEqual([]);
        await act(async () => { answer(jsonResponse(VIDEOS)); });
        expect(reports(socket)).toEqual([CATALOG]);
    });

    test.each([
        ['an HTTP error', async () => jsonResponse({ error: 'x' }, 500), 'HTTP 500'],
        ['a network error', async () => { throw new Error('offline'); }, 'offline'],
        ['a body that is not a list', async () => jsonResponse({ videos: [] }), 'Risposta catalogo video non valida'],
        ['a body that is not JSON', async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } }), 'bad json'],
    ])('with %s is shown and reported as error', async (_name, respond, message) => {
        let answer;
        fetch.mockImplementation(() => new Promise(resolve => { answer = resolve; }).then(respond));
        const { socket } = await start();
        reports(socket);
        await act(async () => { answer(); });
        expect(screen.getByText('Catalogo video non letto')).toBeTruthy();
        expect(reports(socket)).toEqual([{ videoDownloadStatus: 'error', error: message }]);
    });
});

describe('fullscreen', () => {
    test('a click or a tap asks for it, unless already there', async () => {
        const request = vi.fn(async () => {});
        document.documentElement.requestFullscreen = request;
        try {
            await start();
            fireEvent.click(document.querySelector('.App'));
            fireEvent.touchStart(document.querySelector('.App'));
            expect(request).toHaveBeenCalledTimes(2);
            Object.defineProperty(document, 'fullscreenElement', { value: document.documentElement, configurable: true });
            fireEvent.click(document.querySelector('.App'));
            expect(request).toHaveBeenCalledTimes(2);
        } finally {
            delete document.documentElement.requestFullscreen;
            delete document.fullscreenElement;
        }
    });

    test('the hint is there only where it can be asked for, and not in fullscreen', async () => {
        const hint = () => screen.queryByText('Tocca o clicca per lo schermo intero');
        const first = await start();
        expect(hint()).toBeNull();
        first.view.unmount();
        document.documentElement.requestFullscreen = vi.fn(async () => {});
        try {
            await start();
            expect(hint()).toBeTruthy();
            Object.defineProperty(document, 'fullscreenElement', { value: document.documentElement, configurable: true });
            fireEvent(document, new Event('fullscreenchange'));
            expect(hint()).toBeNull();
        } finally {
            delete document.documentElement.requestFullscreen;
            delete document.fullscreenElement;
        }
    });
});

describe('information over the video', () => {
    afterEach(() => { vi.useRealTimers(); });

    const page = () => document.querySelector('.App');
    const isQuiet = () => page().classList.contains('is-quiet');
    const wait = (ms) => act(async () => { vi.advanceTimersByTime(ms); });

    async function quiet() {
        vi.useFakeTimers();
        const { socket } = await loaded({ playing: true });
        expect(isQuiet()).toBe(false);
        await wait(5000);
        expect(isQuiet()).toBe(true);
        return socket;
    }

    test('goes away after 5 s, comes back with a tap', async () => {
        await quiet();
        for (const wake of [
            () => fireEvent.click(page()),
            () => fireEvent.touchStart(page()),
        ]) {
            await wake();
            expect(isQuiet()).toBe(false);
            await wait(4999);
            expect(isQuiet()).toBe(false);
            await wait(1);
            expect(isQuiet()).toBe(true);
        }
    });

    test('commands and a lost connection do not show it to the audience', async () => {
        const socket = await quiet();
        for (const [name, extra] of [['pause'], ['play'], ['setOpacity', { opacity: 0.5 }]]) {
            await command(socket, name, extra);
            expect(isQuiet(), name).toBe(true);
        }
        await command(socket, 'changeVideoAndPlay', { videoId: 'b.mp4', videoFilename: 'b.mp4' });
        expect(isQuiet()).toBe(true);
        await act(async () => { socket.drop(); });
        expect(isQuiet()).toBe(true);
        fireEvent.click(page());
        expect(isQuiet()).toBe(false);
        expect(screen.getByText('Disconnesso').className).toBe('problem');
    });

    test('comes back when the pointer really moves', async () => {
        await quiet();
        const move = (screenX) => fireEvent.mouseMove(page(), { screenX, screenY: 5 });
        move(10);
        move(10);
        expect(isQuiet()).toBe(true);
        move(12);
        expect(isQuiet(), 'a vibration').toBe(true);
        move(16);
        expect(isQuiet()).toBe(false);
    });

    test('stays while the video does not work', async () => {
        await quiet();
        Object.defineProperty(video(), 'error', { value: { code: 4 }, configurable: true });
        await act(async () => { fireEvent.error(video()); });
        await wait(60000);
        expect(isQuiet()).toBe(false);
        await act(async () => { fireEvent.playing(video()); });
        expect(isQuiet()).toBe(true);
    });

    test('is shown for 5 s from when the nickname is given, not from when the page opened', async () => {
        vi.useFakeTimers();
        render(<App />);
        await wait(60000);
        fireEvent.change(screen.getByPlaceholderText('Es: Palco sinistro'), { target: { value: 'Uno' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connetti' })); });
        const socket = sockets.at(-1);
        await act(async () => { socket.open(); });
        await command(socket, 'updateState', { clientId: 'client-1', nickname: 'Uno', videoId: 'a.mp4', videoFilename: 'a.mp4', opacity: 1, clientVideoStatus: 'paused' });
        await wait(4000);
        expect(isQuiet()).toBe(false);
        await wait(1000);
        expect(isQuiet()).toBe(true);
    });

    test('stays while there is no video', async () => {
        vi.useFakeTimers();
        await start();
        await wait(60000);
        expect(isQuiet()).toBe(false);
    });
});
