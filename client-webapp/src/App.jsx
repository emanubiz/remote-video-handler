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

/**
 * Same origin as the page: the client is always served by the server it talks to.
 * @type {string}
 */
const SERVER_URL = window.location.origin;

/**
 * @param {'localStorage'|'sessionStorage'} area
 * @param {string} key
 * @returns {string|null} `null` also if the browser blocks the storage.
 */
function readStored(area, key) {
    try {
        return window[area].getItem(key);
    } catch {
        return null;
    }
}

/**
 * Saves a value. If the storage is full or blocked the screen still works, but
 * forgets the value when the page is closed.
 *
 * @param {'localStorage'|'sessionStorage'} area
 * @param {string} key
 * @param {string} value
 * @returns {void}
 */
function store(area, key, value) {
    try {
        window[area].setItem(key, value);
    } catch (err) {
        console.warn(`[CLIENT] Impossibile salvare "${key}" nel browser:`, err);
    }
}

/**
 * The identity of this window. The screen's own is in localStorage, shared by
 * all the windows of the browser; that of an extra window, opened while the
 * screen is running, is in sessionStorage and ends with it.
 *
 * @returns {{ area: 'localStorage'|'sessionStorage', clientId: string|null, nickname: string|null }}
 */
function loadIdentity() {
    const area = readStored('sessionStorage', 'clientId') ? 'sessionStorage' : 'localStorage';
    return {
        area,
        clientId: readStored(area, 'clientId') || null,
        nickname: readStored(area, 'nickname') || readStored('localStorage', 'nickname') || null,
    };
}

/**
 * The secret that lets this screen reclaim its id after a network drop.
 * Created once and kept in localStorage.
 *
 * @returns {string} 32 random bytes, base64url.
 */
function loadClientSecret() {
    let secret = readStored('localStorage', 'clientSecret');
    if (!secret) {
        const bytes = window.crypto.getRandomValues(new Uint8Array(32));
        secret = window.btoa(String.fromCharCode(...bytes))
            .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        store('localStorage', 'clientSecret', secret);
    }
    return secret;
}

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
 * muted, looping `<video>` with a small status overlay. A click/tap anywhere
 * requests fullscreen. The opacity command is applied to the whole page.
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
    const [isRegistered, setIsRegistered] = useState(!!initialNickname);

    const [currentVideoFilename, setCurrentVideoFilename] = useState(null);
    const [currentVideoId, setCurrentVideoId] = useState(null);
    const [status, setStatus] = useState('Connessione...');
    const [opacity, setOpacity] = useState(1);
    const [videoDownloadStatus, setVideoDownloadStatus] = useState('pending');
    const [downloadProgress, setDownloadProgress] = useState({ cachedCount: 0, totalCount: 0 });
    const [mediaError, setMediaError] = useState(null);

    const videoRef = useRef(null);
    const socketRef = useRef(null);
    const shouldAutoplayAfterLoad = useRef(false);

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
    const videoListRef = useRef([]);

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
     * Requests fullscreen on the whole document (with vendor fallbacks).
     * Bound to click/touch, because browsers only allow it after a user gesture.
     *
     * @returns {void}
     */
    const enterFullscreen = useCallback(() => {
        if (document.fullscreenElement || document.webkitFullscreenElement) return;
        const elem = document.documentElement;
        const request = elem.requestFullscreen || elem.webkitRequestFullscreen || elem.msRequestFullscreen;
        if (!request) return;
        Promise.resolve(request.call(elem))
            .then(() => console.log('[CLIENT] Entrato in modalità Fullscreen.'))
            .catch(e => console.warn('[CLIENT] Fullscreen non consentito:', e.message));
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
            videoListRef.current = videos;

            const progress = { cachedCount: videos.length, totalCount: videos.length };
            videoDownloadStatusRef.current = 'complete';
            downloadProgressRef.current = progress;
            setVideoDownloadStatus('complete');
            setDownloadProgress(progress);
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
            nicknameRef.current = newNickname;
            setNickname(newNickname);
            store(identityAreaRef.current, 'nickname', newNickname);
        });

        /**
         * Applies a command from the server to the `<video>` and local state,
         * updating refs synchronously before reporting back.
         *
         * @param {VideoCommand} payload
         */
        socket.on('videoCommand', ({ command, videoId, videoFilename, opacity: newOpacity, clientVideoStatus: newVideoStatus, clientId: assignedClientId, nickname: assignedNickname, extraWindow }) => {
            // From now on, also after a reconnection: never back to the shared one.
            if (extraWindow) identityAreaRef.current = 'sessionStorage';

            if (assignedClientId && assignedClientId !== clientIdRef.current) {
                clientIdRef.current = assignedClientId;
                setClientId(assignedClientId);
                store(identityAreaRef.current, 'clientId', assignedClientId);
                console.log(`[CLIENT] Assegnato/Aggiornato ID dal server: ${assignedClientId}`);
            }

            if (assignedNickname && (extraWindow || assignedNickname !== nicknameRef.current)) {
                nicknameRef.current = assignedNickname;
                setNickname(assignedNickname);
                store(identityAreaRef.current, 'nickname', assignedNickname);
                console.log(`[CLIENT] Assegnato/Aggiornato Nickname dal server: ${assignedNickname}`);
            }

            const updateVideoState = (nextId, nextFilename) => {
                currentVideoIdRef.current = nextId;
                currentVideoFilenameRef.current = nextFilename;
                setMediaError(null);
                setCurrentVideoId(nextId);
                setCurrentVideoFilename(nextFilename);
            };

            const isSameVideo = videoId === currentVideoIdRef.current
                && videoFilename === currentVideoFilenameRef.current;

            switch (command) {
                case 'changeVideo':
                    shouldAutoplayAfterLoad.current = false;
                    if (!isSameVideo) {
                        updateVideoState(videoId, videoFilename);
                        emitStatusUpdate({
                            currentVideoId: videoId,
                            currentVideoFilename: videoFilename,
                            clientVideoStatus: 'paused',
                        });
                    } else if (!reloadIfFailed() && videoRef.current && !videoRef.current.paused) {
                        videoRef.current.pause();
                    } else {
                        emitStatusUpdate({ clientVideoStatus: 'paused' });
                    }
                    break;

                case 'changeVideoAndPlay':
                    shouldAutoplayAfterLoad.current = true;
                    if (!isSameVideo) {
                        updateVideoState(videoId, videoFilename);
                        emitStatusUpdate({
                            currentVideoId: videoId,
                            currentVideoFilename: videoFilename,
                        });
                    } else if (videoRef.current && !reloadIfFailed()) {
                        if (videoRef.current.paused) {
                            attemptPlay('changeVideoAndPlay');
                        } else {
                            emitStatusUpdate({ clientVideoStatus: 'playing' });
                        }
                    }
                    break;

                case 'play':
                    shouldAutoplayAfterLoad.current = true;
                    if (videoRef.current && !reloadIfFailed()) {
                        attemptPlay('play');
                    }
                    break;

                case 'pause':
                    shouldAutoplayAfterLoad.current = false;
                    if (videoRef.current) {
                        videoRef.current.pause();
                    } else {
                        emitStatusUpdate({ clientVideoStatus: 'paused' });
                    }
                    break;

                case 'setOpacity':
                    if (typeof newOpacity === 'number' && newOpacity >= 0 && newOpacity <= 1 && newOpacity !== opacityRef.current) {
                        opacityRef.current = newOpacity;
                        setOpacity(newOpacity);
                        emitStatusUpdate({ opacity: newOpacity });
                    }
                    break;

                case 'updateState': {
                    const catalogReady = videoDownloadStatusRef.current !== 'pending';
                    if (videoId !== undefined && videoFilename !== undefined && !isSameVideo) {
                        updateVideoState(videoId, videoFilename);
                    }
                    const reloading = isSameVideo && reloadIfFailed();
                    if (typeof newOpacity === 'number' && newOpacity >= 0 && newOpacity <= 1 && newOpacity !== opacityRef.current) {
                        opacityRef.current = newOpacity;
                        setOpacity(newOpacity);
                    }

                    if (newVideoStatus === 'playing') {
                        shouldAutoplayAfterLoad.current = true;
                        // If the same video is already loaded, start immediately;
                        // otherwise `handleLoadedData` will trigger playback.
                        if (isSameVideo && !reloading && videoRef.current && videoRef.current.readyState >= 2 && videoRef.current.paused) {
                            attemptPlay('updateState');
                        }
                    } else if (newVideoStatus === 'paused') {
                        shouldAutoplayAfterLoad.current = false;
                        if (videoRef.current && !videoRef.current.paused) {
                            videoRef.current.pause();
                        }
                    }

                    // Report catalog status immediately if it finished before
                    // the socket registered, so admin buttons never stay stuck.
                    if (catalogReady) {
                        emitStatusUpdate({
                            videoDownloadStatus: videoDownloadStatusRef.current,
                            downloadProgress: downloadProgressRef.current,
                        });
                    }
                    break;
                }

                default:
                    console.log('[CLIENT] Comando sconosciuto:', command);
            }
        });

        return () => {
            socket.disconnect();
            socketRef.current = null;
        };
    }, [isRegistered, preloadVideos, emitStatusUpdate, attemptPlay, reloadIfFailed]);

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

    const displayCatalogStatus = () => {
        if (videoDownloadStatus === 'pending' && downloadProgress.totalCount > 0) {
            return `CARICAMENTO: ${downloadProgress.cachedCount}/${downloadProgress.totalCount}`;
        }
        return videoDownloadStatus.toUpperCase();
    };

    const handleConnect = () => {
        if (pendingNickname.trim()) {
            const finalNickname = pendingNickname.trim();
            nicknameRef.current = finalNickname;
            setNickname(finalNickname);
            store('localStorage', 'nickname', finalNickname);
            setIsRegistered(true);
        } else {
            alert('Per favore, inserisci un nickname.');
        }
    };

    if (!isRegistered) {
        return (
            <div className="App name-input-screen">
                <div className="name-input-container">
                    <h1>Scegli un Nickname</h1>
                    <input
                        type="text"
                        value={pendingNickname}
                        onChange={(e) => setPendingNickname(e.target.value)}
                        placeholder="Es: Il tuo nickname"
                        maxLength={64}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') handleConnect();
                        }}
                    />
                    <button onClick={handleConnect}>Connetti</button>
                </div>
            </div>
        );
    }

    return (
        <div className="App" onClick={enterFullscreen} onTouchStart={enterFullscreen} style={{ opacity: opacity }}>
            <header className="App-header">
                {currentVideoFilename ? (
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
                ) : (
                    <p>Nessun video selezionato. ID Client: {clientId}</p>
                )}
                <div className="overlay-info">
                    <p>Stato: {status}</p>
                    <p>ID Client: {clientId || 'In attesa...'}</p>
                    <p>Nickname: {nickname}</p>
                    <p>Video: {currentVideoFilename || 'Nessuno'}</p>
                    <p>Catalogo video: <span className={`status-${videoDownloadStatus}`}>{displayCatalogStatus()}</span></p>
                    {mediaError && <p className="status-error">{mediaError}</p>}
                    <p>Clicca/Tocca per Fullscreen</p>
                </div>
            </header>
        </div>
    );
}

export default App;
