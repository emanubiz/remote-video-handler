/**
 * @file Client webapp (the "screen"): plays the video chosen by the server
 * and executes the commands it receives over Socket.IO.
 *
 * Lifecycle:
 * 1. First start: the user types a nickname (saved in localStorage).
 * 2. The app connects and sends `registerClient { suggestedId, nickname, clientSecret }`.
 *    The secret (random, kept in localStorage) proves it owns its id; the app
 *    answers the server's `presenceCheck` to show it is still alive.
 * 3. The server answers `videoCommand { command: 'updateState', ... }`
 *    with the assigned id/nickname and the state to apply.
 * 4. Later `videoCommand`s (play, pause, changeVideo, changeVideoAndPlay,
 *    setOpacity) drive the `<video>`; every change is reported back with
 *    `clientStatusUpdate`.
 *
 * Payload shapes are documented in `docs/PROTOCOL.md`; the JSDoc types live
 * in `server/src/protocol.js`.
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { io } from 'socket.io-client';
import './App.css';
import { store, loadIdentity, loadClientSecret } from './identity';

/**
 * Same origin as the page: the client is always served by the server it talks to.
 * @type {string}
 */
const SERVER_URL = window.location.origin;

/** How long the information stays over a video when there is nothing to report. */
const INFO_VISIBLE_MS = 5000;

/** Movement of the mouse, in px, that shows the information. */
const MOUSE_SLOP_PX = 5;

/** @returns {Element|null|undefined} The fullscreen element, if any (with vendor fallback). */
const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement;

/** @returns {Function|undefined} The fullscreen request of this browser; missing on iPhones. */
const fullscreenRequest = () => {
    const elem = document.documentElement;
    return elem.requestFullscreen || elem.webkitRequestFullscreen || elem.msRequestFullscreen;
};

/**
 * @typedef {object} VideoCommand
 * @property {'updateState'|'play'|'pause'|'changeVideo'|'changeVideoAndPlay'|'setOpacity'} command
 * @property {string|null} [videoId]
 * @property {string|null} [videoFilename]
 * @property {number} [opacity] - 0..1
 * @property {'playing'|'paused'|'ended'|'unknown'} [clientVideoStatus]
 * @property {string} [clientId] - `updateState` only.
 * @property {string} [nickname] - `updateState` only.
 * @property {boolean} [extraWindow] - `updateState` only: the saved id belongs
 *   to another open window, this one got its own.
 */

/**
 * Root component of the client webapp.
 *
 * Shows the nickname form until a nickname is stored, then a fullscreen,
 * muted, looping `<video>`. The name and the state of the screen are shown over
 * it for a few seconds at the start, then only if the video does not work: the
 * audience must not see a network problem, the dashboard reports it. A click/tap
 * anywhere shows them again and requests fullscreen. The opacity command is applied to
 * the whole page.
 *
 * The Socket.IO connection is created once per registration session. All
 * mutable values read inside socket listeners live in refs updated
 * synchronously so that rapid commands never trigger reconnects or report
 * stale values.
 *
 * @returns {JSX.Element}
 */
function App() {
    const [{ area: initialArea, clientId: initialClientId, nickname: initialNickname }] = useState(loadIdentity);

    const [clientId, setClientId] = useState(initialClientId);
    const [nickname, setNickname] = useState(initialNickname);
    const [pendingNickname, setPendingNickname] = useState('');
    const [nicknameMissing, setNicknameMissing] = useState(false);
    const [isRegistered, setIsRegistered] = useState(!!initialNickname);

    const [currentVideoFilename, setCurrentVideoFilename] = useState(null);
    const [currentVideoId, setCurrentVideoId] = useState(null);
    const [status, setStatus] = useState('Connessione...');
    const [opacity, setOpacity] = useState(1);
    const [videoDownloadStatus, setVideoDownloadStatus] = useState('pending');
    const [mediaError, setMediaError] = useState(null);
    const [isInfoRecent, setIsInfoRecent] = useState(true);
    const [isFullscreen, setIsFullscreen] = useState(false);

    const videoRef = useRef(null);
    const socketRef = useRef(null);
    const shouldAutoplayAfterLoad = useRef(false);
    const infoTimerRef = useRef(null);
    const nicknameInputRef = useRef(null);
    const pointerRef = useRef(null);

    /** Where id and nickname are saved, see {@link loadIdentity}. */
    const identityAreaRef = useRef(initialArea);
    const clientSecretRef = useRef(null);
    const clientIdRef = useRef(initialClientId);
    const nicknameRef = useRef(initialNickname);
    const currentVideoIdRef = useRef(null);
    const currentVideoFilenameRef = useRef(null);
    const opacityRef = useRef(1);
    const videoDownloadStatusRef = useRef('pending');
    const downloadProgressRef = useRef({ cachedCount: 0, totalCount: 0 });

    /**
     * Emits a partial `clientStatusUpdate` with only the fields that actually
     * changed, so a command never reports stale pre-render ref values.
     *
     * @param {object} update - Fields to report.
     * @returns {void}
     */
    const emitStatusUpdate = useCallback((update) => {
        const socket = socketRef.current;
        const id = clientIdRef.current;
        if (!socket || !socket.connected || !id) return;
        socket.emit('clientStatusUpdate', id, update);
    }, []);

    /**
     * Safely starts playback on the `<video>` element and reports the outcome
     * without optimistically claiming `playing` before the promise resolves.
     *
     * @param {string} context - Label for error logging.
     * @returns {void}
     */
    const attemptPlay = useCallback((context) => {
        const video = videoRef.current;
        if (!video) return;
        const playPromise = video.play();
        if (playPromise && typeof playPromise.then === 'function') {
            playPromise
                .then(() => {
                    setMediaError(null);
                })
                .catch((err) => {
                    // AbortError is normal when a new source interrupts an in-flight play().
                    if (err && err.name === 'AbortError') return;
                    console.warn(`[CLIENT] Errore play (${context}):`, err);
                    setMediaError(err ? err.message : 'Autoplay bloccato');
                    emitStatusUpdate({
                        clientVideoStatus: video.paused ? 'paused' : 'unknown',
                        error: err ? err.message : 'Autoplay bloccato',
                    });
                });
        }
    }, [emitStatusUpdate]);

    /**
     * Loads the current video again if it had failed (server down, network
     * drop): by itself the `<video>` never retries. Playback, if wanted, starts
     * from `handleLoadedData`.
     *
     * @returns {boolean} `true` if it is being loaded again.
     */
    const reloadIfFailed = useCallback(() => {
        const video = videoRef.current;
        if (!video || !video.error) return false;
        setMediaError(null);
        video.load();
        return true;
    }, []);

    /**
     * Uses a nickname from now on, and at the next start.
     *
     * @param {string} newNickname
     * @returns {void}
     */
    const adoptNickname = useCallback((newNickname) => {
        nicknameRef.current = newNickname;
        setNickname(newNickname);
        store(identityAreaRef.current, 'nickname', newNickname);
    }, []);

    /**
     * @param {unknown} newOpacity
     * @returns {boolean} `true` if it is valid and different from the current one.
     */
    const applyOpacity = useCallback((newOpacity) => {
        const valid = typeof newOpacity === 'number' && newOpacity >= 0 && newOpacity <= 1;
        if (!valid || newOpacity === opacityRef.current) return false;
        opacityRef.current = newOpacity;
        setOpacity(newOpacity);
        return true;
    }, []);

    /**
     * Requests fullscreen on the whole document (with vendor fallbacks).
     * Bound to click/touch, because browsers only allow it after a user gesture.
     *
     * @returns {void}
     */
    const enterFullscreen = useCallback(() => {
        if (fullscreenElement()) return;
        const request = fullscreenRequest();
        if (!request) return;
        Promise.resolve(request.call(document.documentElement))
            .then(() => console.log('[CLIENT] Entrato in modalità Fullscreen.'))
            .catch(e => console.warn('[CLIENT] Fullscreen non consentito:', e.message));
    }, []);

    /**
     * Shows the information over the video for {@link INFO_VISIBLE_MS}.
     *
     * @returns {void}
     */
    const showInfo = useCallback(() => {
        clearTimeout(infoTimerRef.current);
        setIsInfoRecent(true);
        infoTimerRef.current = setTimeout(() => setIsInfoRecent(false), INFO_VISIBLE_MS);
    }, []);

    /**
     * Browsers also fire `mousemove` when the page changes under a still
     * pointer: hiding the information would show it again. Nor does a mouse
     * that only vibrates count.
     */
    const handleMouseMove = useCallback(({ screenX, screenY }) => {
        const from = pointerRef.current;
        const distance = from ? Math.max(Math.abs(screenX - from.screenX), Math.abs(screenY - from.screenY)) : 0;
        if (from && distance < MOUSE_SLOP_PX) return;
        pointerRef.current = { screenX, screenY };
        if (from) showInfo();
    }, [showInfo]);

    const handleTap = useCallback(() => {
        showInfo();
        enterFullscreen();
    }, [showInfo, enterFullscreen]);

    // At the start only: not at every new video, which would show it to the audience.
    useEffect(() => {
        showInfo();
        return () => clearTimeout(infoTimerRef.current);
    }, [showInfo, isRegistered]);

    useEffect(() => {
        const update = () => setIsFullscreen(!!fullscreenElement());
        const events = ['fullscreenchange', 'webkitfullscreenchange'];
        events.forEach(name => document.addEventListener(name, update));
        return () => events.forEach(name => document.removeEventListener(name, update));
    }, []);

    /**
     * Fetches `GET /api/videos` and reports the catalog status.
     * Checks `response.ok` and `Array.isArray` so HTTP errors are reported as
     * `error` instead of `complete`.
     *
     * @returns {Promise<void>}
     */
    const preloadVideos = useCallback(async () => {
        try {
            const response = await fetch(`${SERVER_URL}/api/videos`);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            const videos = await response.json();
            if (!Array.isArray(videos)) {
                throw new Error('Risposta catalogo video non valida');
            }

            const progress = { cachedCount: videos.length, totalCount: videos.length };
            videoDownloadStatusRef.current = 'complete';
            downloadProgressRef.current = progress;
            setVideoDownloadStatus('complete');
            emitStatusUpdate({
                videoDownloadStatus: 'complete',
                downloadProgress: progress,
            });
        } catch (error) {
            console.error('[CLIENT] Errore nel recuperare la lista video:', error);
            videoDownloadStatusRef.current = 'error';
            setVideoDownloadStatus('error');
            emitStatusUpdate({
                videoDownloadStatus: 'error',
                error: error.message,
            });
        }
    }, [emitStatusUpdate]);

    /**
     * Takes the id and the nickname assigned by the server (`updateState`).
     *
     * @param {VideoCommand} payload
     * @returns {void}
     */
    const adoptIdentity = useCallback(({ clientId: newClientId, nickname: newNickname, extraWindow }) => {
        // From now on, also after a reconnection: never back to the shared one.
        if (extraWindow) identityAreaRef.current = 'sessionStorage';

        if (newClientId && newClientId !== clientIdRef.current) {
            clientIdRef.current = newClientId;
            setClientId(newClientId);
            store(identityAreaRef.current, 'clientId', newClientId);
            console.log(`[CLIENT] Assegnato/Aggiornato ID dal server: ${newClientId}`);
        }

        if (newNickname && (extraWindow || newNickname !== nicknameRef.current)) {
            adoptNickname(newNickname);
            console.log(`[CLIENT] Assegnato/Aggiornato Nickname dal server: ${newNickname}`);
        }
    }, [adoptNickname]);

    /**
     * Replaces the video on the screen. It is loaded after the next render;
     * playback, if wanted, starts from `handleLoadedData`.
     *
     * @param {string|null} videoId
     * @param {string|null} videoFilename
     * @returns {void}
     */
    const showVideo = useCallback((videoId, videoFilename) => {
        currentVideoIdRef.current = videoId;
        currentVideoFilenameRef.current = videoFilename;
        setMediaError(null);
        setCurrentVideoId(videoId);
        setCurrentVideoFilename(videoFilename);
    }, []);

    /**
     * `updateState`: brings the screen to the state the server has for it.
     *
     * @param {VideoCommand} payload
     * @param {boolean} isSameVideo - Whether that video is already on the screen.
     * @returns {void}
     */
    const applyServerState = useCallback(({ videoId, videoFilename, opacity: newOpacity, clientVideoStatus }, isSameVideo) => {
        const video = videoRef.current;
        if (videoId !== undefined && videoFilename !== undefined && !isSameVideo) {
            showVideo(videoId, videoFilename);
        }
        const reloading = isSameVideo && reloadIfFailed();
        applyOpacity(newOpacity);

        if (clientVideoStatus === 'playing') {
            shouldAutoplayAfterLoad.current = true;
            // If the same video is already loaded, start immediately;
            // otherwise `handleLoadedData` will trigger playback.
            const isLoaded = isSameVideo && !reloading && video && video.readyState >= 2;
            if (isLoaded && video.paused) attemptPlay('updateState');
        } else if (clientVideoStatus === 'paused') {
            shouldAutoplayAfterLoad.current = false;
            if (video && !video.paused) video.pause();
        }

        // Report catalog status immediately if it finished before the socket
        // registered, so admin buttons never stay stuck.
        if (videoDownloadStatusRef.current !== 'pending') {
            emitStatusUpdate({
                videoDownloadStatus: videoDownloadStatusRef.current,
                downloadProgress: downloadProgressRef.current,
            });
        }
    }, [showVideo, reloadIfFailed, applyOpacity, attemptPlay, emitStatusUpdate]);

    /**
     * Applies a command from the server to the `<video>` and local state,
     * updating refs synchronously before reporting back.
     *
     * @param {VideoCommand} payload
     * @returns {void}
     */
    const handleVideoCommand = useCallback((payload) => {
        const { command, videoId, videoFilename, opacity: newOpacity } = payload;
        adoptIdentity(payload);

        const video = videoRef.current;
        const isSameVideo = videoId === currentVideoIdRef.current
            && videoFilename === currentVideoFilenameRef.current;

        switch (command) {
            case 'changeVideo':
                shouldAutoplayAfterLoad.current = false;
                if (!isSameVideo) {
                    showVideo(videoId, videoFilename);
                    emitStatusUpdate({
                        currentVideoId: videoId,
                        currentVideoFilename: videoFilename,
                        clientVideoStatus: 'paused',
                    });
                } else if (!reloadIfFailed() && video && !video.paused) {
                    video.pause();
                } else {
                    emitStatusUpdate({ clientVideoStatus: 'paused' });
                }
                break;

            case 'changeVideoAndPlay':
                shouldAutoplayAfterLoad.current = true;
                if (!isSameVideo) {
                    showVideo(videoId, videoFilename);
                    emitStatusUpdate({
                        currentVideoId: videoId,
                        currentVideoFilename: videoFilename,
                    });
                } else if (video && !reloadIfFailed()) {
                    if (video.paused) {
                        attemptPlay('changeVideoAndPlay');
                    } else {
                        emitStatusUpdate({ clientVideoStatus: 'playing' });
                    }
                }
                break;

            case 'play':
                shouldAutoplayAfterLoad.current = true;
                if (video && !reloadIfFailed()) attemptPlay('play');
                break;

            case 'pause':
                shouldAutoplayAfterLoad.current = false;
                if (video) {
                    video.pause();
                } else {
                    emitStatusUpdate({ clientVideoStatus: 'paused' });
                }
                break;

            case 'setOpacity':
                if (applyOpacity(newOpacity)) emitStatusUpdate({ opacity: newOpacity });
                break;

            case 'updateState':
                applyServerState(payload, isSameVideo);
                break;

            default:
                console.log('[CLIENT] Comando sconosciuto:', command);
        }
    }, [adoptIdentity, showVideo, applyServerState, reloadIfFailed, applyOpacity, attemptPlay, emitStatusUpdate]);


    // Socket lifecycle: created once per registration session.
    useEffect(() => {
        if (!isRegistered) return;

        preloadVideos();

        const socket = io(SERVER_URL, {
            reconnectionAttempts: Infinity,
            reconnectionDelay: 1000,
            reconnectionDelayMax: 10000,
            autoConnect: true,
        });
        socketRef.current = socket;

        socket.on('connect', () => {
            console.log('[CLIENT] Connesso al server Socket.IO');
            setStatus('Connesso');
            // Kept in memory too, in case it can't be saved.
            if (!clientSecretRef.current) clientSecretRef.current = loadClientSecret();
            socket.emit('registerClient', {
                suggestedId: clientIdRef.current,
                nickname: nicknameRef.current,
                clientSecret: clientSecretRef.current,
            });
        });

        socket.on('connect_error', (error) => {
            console.error('[CLIENT] Errore di connessione Socket.IO:', error);
            setStatus('Errore di connessione');
        });

        socket.on('disconnect', (reason) => {
            console.log(`[CLIENT] Disconnesso dal server Socket.IO. Motivo: ${reason}`);
            setStatus('Disconnesso');
        });

        // The server asks whether this window is alive before handing its id to
        // another socket that presents the same secret.
        socket.on('presenceCheck', (ack) => {
            if (typeof ack === 'function') ack();
        });

        socket.on('nicknameUpdated', (newNickname) => {
            if (typeof newNickname !== 'string' || !newNickname) return;
            console.log(`[CLIENT] Nickname aggiornato dal server: ${newNickname}`);
            adoptNickname(newNickname);
        });

        socket.on('videoCommand', handleVideoCommand);

        return () => {
            socket.disconnect();
            socketRef.current = null;
        };
    }, [isRegistered, preloadVideos, adoptNickname, handleVideoCommand]);

    // Loads the new source into the <video> whenever the file name changes.
    useEffect(() => {
        if (videoRef.current && currentVideoFilename) {
            const videoSrc = `${SERVER_URL}/videos/${encodeURIComponent(currentVideoFilename)}`;
            if (videoRef.current.src !== videoSrc) {
                videoRef.current.src = videoSrc;
                videoRef.current.load();
            }
        }
    }, [currentVideoFilename]);

    const handleVideoPlaying = useCallback(() => {
        if (document.hidden) return;
        setMediaError(null);
        emitStatusUpdate({ clientVideoStatus: 'playing' });
    }, [emitStatusUpdate]);

    const handleVideoPause = useCallback(() => {
        if (document.hidden) return;
        emitStatusUpdate({ clientVideoStatus: 'paused' });
    }, [emitStatusUpdate]);

    const handleVideoEnded = useCallback(() => {
        if (document.hidden) return;
        emitStatusUpdate({ clientVideoStatus: 'ended' });
    }, [emitStatusUpdate]);

    const handleVideoError = useCallback(() => {
        const errCode = videoRef.current && videoRef.current.error ? videoRef.current.error.code : 'unknown';
        const message = `Errore caricamento video (codice ${errCode})`;
        console.error(`[CLIENT] ${message}: ${currentVideoFilenameRef.current}`);
        setMediaError(message);
        emitStatusUpdate({
            clientVideoStatus: 'unknown',
            error: message,
        });
    }, [emitStatusUpdate]);

    const handleLoadedData = useCallback(() => {
        if (shouldAutoplayAfterLoad.current && videoRef.current) {
            shouldAutoplayAfterLoad.current = false;
            attemptPlay('loadeddata');
        }
    }, [attemptPlay]);

    const handleConnect = () => {
        if (pendingNickname.trim()) {
            const finalNickname = pendingNickname.trim();
            adoptNickname(finalNickname);
            setIsRegistered(true);
        } else {
            setNicknameMissing(true);
            nicknameInputRef.current?.focus();
        }
    };

    if (!isRegistered) {
        return (
            <div className="App">
                <div className="name-form">
                    <h1><label htmlFor="nickname">Come si chiama questo schermo?</label></h1>
                    <p>La regia lo mostra con questo nome.</p>
                    <div className="name-row">
                        <input
                            id="nickname"
                            ref={nicknameInputRef}
                            type="text"
                            value={pendingNickname}
                            onChange={(e) => {
                                setPendingNickname(e.target.value);
                                setNicknameMissing(false);
                            }}
                            placeholder="Es: Palco sinistro"
                            autoComplete="off"
                            maxLength={64}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') handleConnect();
                            }}
                        />
                        <button onClick={handleConnect}>Connetti</button>
                    </div>
                    {nicknameMissing && <p className="problem" role="alert">Scrivi un nome per collegare lo schermo.</p>}
                </div>
            </div>
        );
    }

    const isConnectionLost = status !== 'Connesso' && status !== 'Connessione...';
    const isQuiet = !!currentVideoFilename && !mediaError && !isInfoRecent;

    return (
        <div
            className={`App${currentVideoFilename ? '' : ' is-idle'}${isQuiet ? ' is-quiet' : ''}`}
            onClick={handleTap}
            onTouchStart={handleTap}
            onMouseMove={handleMouseMove}
            style={{ opacity: opacity }}
        >
            {currentVideoFilename && (
                <video
                    key={currentVideoId}
                    ref={videoRef}
                    className="fullscreen-video"
                    onPlaying={handleVideoPlaying}
                    onPause={handleVideoPause}
                    onEnded={handleVideoEnded}
                    onLoadedData={handleLoadedData}
                    onError={handleVideoError}
                    muted
                    loop
                    controls={false}
                />
            )}
            <div className="overlay-info">
                <h1>{nickname}</h1>
                <p className={isConnectionLost ? 'problem' : undefined}>{status}</p>
                <p>{currentVideoFilename || 'In attesa di un video dalla regia'}</p>
                {videoDownloadStatus === 'pending' && <p>Lettura del catalogo video</p>}
                {videoDownloadStatus === 'error' && <p className="problem">Catalogo video non letto</p>}
                {mediaError && <p className="problem">{mediaError}</p>}
                <p className="screen-id">{clientId || 'ID in attesa'}</p>
                {!isFullscreen && fullscreenRequest() && <p>Tocca o clicca per lo schermo intero</p>}
            </div>
        </div>
    );
}

export default App;
