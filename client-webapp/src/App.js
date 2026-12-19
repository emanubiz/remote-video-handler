/**
 * @file Client webapp (the "screen"): plays the video chosen by the server
 * and executes the commands it receives over Socket.IO.
 *
 * Lifecycle:
 * 1. First start: the user types a nickname (saved in localStorage).
 * 2. The app connects and sends `registerClient { suggestedId, nickname }`.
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
 * @typedef {object} VideoCommand
 * @property {'updateState'|'play'|'pause'|'changeVideo'|'changeVideoAndPlay'|'setOpacity'} command
 * @property {string|null} [videoId]
 * @property {string|null} [videoFilename]
 * @property {number} [opacity] - 0..1
 * @property {'playing'|'paused'|'ended'|'unknown'} [clientVideoStatus]
 * @property {string} [clientId] - `updateState` only.
 * @property {string} [nickname] - `updateState` only.
 */

/**
 * Root component of the client webapp.
 *
 * Shows the nickname form until a nickname is stored, then a fullscreen,
 * muted, looping `<video>` with a small status overlay. A click/tap anywhere
 * requests fullscreen. The opacity command is applied to the whole page.
 *
 * Latest values are mirrored into refs so that the socket listeners (created
 * once per connection) always read fresh state.
 *
 * @returns {JSX.Element}
 */
function App() {
    const [clientId, setClientId] = useState(localStorage.getItem('clientId') || null);
    const [nickname, setNickname] = useState(localStorage.getItem('nickname') || null);
    const [pendingNickname, setPendingNickname] = useState(''); // Value of the nickname input
    const [isRegistered, setIsRegistered] = useState(!!localStorage.getItem('nickname')); // A nickname has been chosen

    const [currentVideoFilename, setCurrentVideoFilename] = useState(null);
    const [currentVideoId, setCurrentVideoId] = useState(null);
    const [status, setStatus] = useState('Connessione...');
    const [opacity, setOpacity] = useState(1);
    const [videoDownloadStatus, setVideoDownloadStatus] = useState('pending');
    const [downloadProgress, setDownloadProgress] = useState({ cachedCount: 0, totalCount: 0 });

    const videoRef = useRef(null);
    const socketRef = useRef(null);
    const isConnectingRef = useRef(false);
    const shouldAutoplayAfterLoad = useRef(false);

    const currentVideoIdRef = useRef(currentVideoId);
    const currentVideoFilenameRef = useRef(currentVideoFilename);
    const opacityRef = useRef(opacity);
    const videoDownloadStatusRef = useRef(videoDownloadStatus);
    const downloadProgressRef = useRef(downloadProgress);
    const videoListRef = useRef([]);
    const statusRef = useRef(status);

    useEffect(() => {
        currentVideoIdRef.current = currentVideoId;
        currentVideoFilenameRef.current = currentVideoFilename;
        opacityRef.current = opacity;
        videoDownloadStatusRef.current = videoDownloadStatus;
        downloadProgressRef.current = downloadProgress;
        statusRef.current = status;
    }, [currentVideoId, currentVideoFilename, opacity, videoDownloadStatus, downloadProgress, status]);

    /**
     * Holds the function that reports this client's state to the server.
     * Kept in a ref so callbacks created once can always call the latest version.
     *
     * @type {React.MutableRefObject<((update: object) => void) | undefined>}
     */
    const sendClientStatusInternal = useRef();

    useEffect(() => {
        /**
         * Emits `clientStatusUpdate` with the full current state, overridden by
         * `newStatusUpdate`. No-op while disconnected or before an id exists.
         *
         * @param {object} newStatusUpdate - Fields to override (e.g. `{ clientVideoStatus: 'playing' }`).
         * @returns {void}
         */
        sendClientStatusInternal.current = (newStatusUpdate) => {
            if (socketRef.current && socketRef.current.connected && clientId) {
                const currentClientState = {
                    status: statusRef.current,
                    clientVideoStatus: videoRef.current ? (videoRef.current.paused ? 'paused' : 'playing') : 'unknown',
                    currentVideoId: currentVideoIdRef.current,
                    currentVideoFilename: currentVideoFilenameRef.current,
                    opacity: opacityRef.current,
                    videoDownloadStatus: videoDownloadStatusRef.current,
                    downloadProgress: downloadProgressRef.current,
                    nickname: nickname,
                    ...newStatusUpdate
                };
                socketRef.current.emit('clientStatusUpdate', clientId, currentClientState);
                console.log(`[CLIENT] Stato inviato al server per ${clientId}:`, currentClientState);
            }
        };
    }, [clientId, nickname]);

    /**
     * Requests fullscreen on the whole document (with vendor fallbacks).
     * Bound to click/touch, because browsers only allow it after a user gesture.
     *
     * @returns {void}
     */
    const enterFullscreen = useCallback(() => {
        // Already fullscreen: nothing to do (avoids a request on every tap).
        if (document.fullscreenElement || document.webkitFullscreenElement) return;
        const elem = document.documentElement;
        const request = elem.requestFullscreen || elem.webkitRequestFullscreen || elem.msRequestFullscreen;
        if (!request) return;
        // requestFullscreen returns a Promise in modern browsers and rejects when the
        // gesture is not allowed (e.g. some touchstart events): don't leave it unhandled.
        Promise.resolve(request.call(elem))
            .then(() => console.log('[CLIENT] Entrato in modalità Fullscreen.'))
            .catch(e => console.warn('[CLIENT] Fullscreen non consentito:', e.message));
    }, []);

    /**
     * Fetches `GET /api/videos` and reports the "download" status.
     *
     * Despite the name, nothing is pre-downloaded while the service worker is
     * disabled: once the list is fetched the status becomes `complete`
     * (which enables the per-client buttons in the admin), `error` otherwise.
     *
     * @returns {Promise<void>}
     */
    const preloadVideos = useCallback(async () => {
        console.log('[CLIENT] La funzionalità di precaricamento video tramite Service Worker è disabilitata.');
        try {
            const response = await fetch(`${SERVER_URL}/api/videos`);
            const videos = await response.json();
            videoListRef.current = videos;
            console.log('[CLIENT] Lista video dal server (per riferimento):', videos);

            setVideoDownloadStatus('complete');
            setDownloadProgress({ cachedCount: videos.length, totalCount: videos.length });
            if (sendClientStatusInternal.current) {
                sendClientStatusInternal.current({ videoDownloadStatus: 'complete', downloadProgress: { cachedCount: videos.length, totalCount: videos.length } });
            }

        } catch (error) {
            console.error('[CLIENT] Errore nel recuperare la lista video:', error);
            setVideoDownloadStatus('error');
            if (sendClientStatusInternal.current) {
                sendClientStatusInternal.current({ videoDownloadStatus: 'error', error: error.message });
            }
        }
    }, []);

    useEffect(() => {
        console.warn('[CLIENT] Service Workers disabilitati o non supportati per scelta.');
        setVideoDownloadStatus('not_supported');
        if (sendClientStatusInternal.current) {
            sendClientStatusInternal.current({ videoDownloadStatus: 'not_supported' });
        }
    }, []);
    
    /*
     * Socket lifecycle: connect, register, listen for commands.
     * Re-runs (disconnect + reconnect) when clientId or nickname change, e.g.
     * after the server assigns them - see docs/CODE_REVIEW.md (CR-11).
     * The cleanup disconnects the socket, which removes all its listeners.
     */
    useEffect(() => {
        if (!isRegistered || isConnectingRef.current) return;
        isConnectingRef.current = true;

        preloadVideos();

        socketRef.current = io(SERVER_URL, {
            reconnectionAttempts: 5,
            reconnectionDelay: 1000,
            autoConnect: true
        });

        socketRef.current.on('connect', () => {
            console.log('[CLIENT] Connesso al server Socket.IO');
            setStatus('Connesso');
            // Invia l'ID del client (preso da localStorage) e il nickname
            socketRef.current.emit('registerClient', { suggestedId: clientId, nickname });
            isConnectingRef.current = false;
        });

        socketRef.current.on('connect_error', (error) => {
            console.error('[CLIENT] Errore di connessione Socket.IO:', error);
            setStatus('Errore di connessione');
            isConnectingRef.current = false;
        });

        socketRef.current.on('disconnect', (reason) => {
            console.log(`[CLIENT] Disconnesso dal server Socket.IO. Motivo: ${reason}`);
            setStatus('Disconnesso');
        });

        socketRef.current.on('nicknameUpdated', (newNickname) => {
            console.log(`[CLIENT] Nickname aggiornato dal server: ${newNickname}`);
            setNickname(newNickname);
            localStorage.setItem('nickname', newNickname);
        });

        /**
         * Applies a command from the server to the `<video>` and the local
         * state, then reports the new state if something changed.
         *
         * @param {VideoCommand} payload
         */
        socketRef.current.on('videoCommand', ({ command, videoId, videoFilename, opacity: newOpacity, clientVideoStatus: newVideoStatus, clientId: assignedClientId, nickname: assignedNickname }) => {
            console.log('[CLIENT] Comando video ricevuto:', { command, videoId, videoFilename, newOpacity, newVideoStatus, assignedClientId, assignedNickname });

            if (assignedClientId && assignedClientId !== clientId) {
                setClientId(assignedClientId);
                localStorage.setItem('clientId', assignedClientId);
                console.log(`[CLIENT] Assegnato/Aggiornato ID dal server: ${assignedClientId}`);
            }

            if (assignedNickname && assignedNickname !== nickname) {
                setNickname(assignedNickname);
                localStorage.setItem('nickname', assignedNickname);
                console.log(`[CLIENT] Assegnato/Aggiornato Nickname dal server: ${assignedNickname}`);
            }

            let statusUpdate = {};
            let clientStateChanged = false;

            switch (command) {
                case 'changeVideo':
                    if (videoId !== currentVideoIdRef.current || videoFilename !== currentVideoFilenameRef.current) {
                        setCurrentVideoId(videoId);
                        setCurrentVideoFilename(videoFilename);
                        console.log(`[CLIENT] Cambio video a: ${videoFilename}`);
                        clientStateChanged = true;
                        shouldAutoplayAfterLoad.current = false;
                    }
                    break;

                case 'changeVideoAndPlay':
                    if (videoId !== currentVideoIdRef.current || videoFilename !== currentVideoFilenameRef.current) {
                        setCurrentVideoId(videoId);
                        setCurrentVideoFilename(videoFilename);
                        console.log(`[CLIENT] Cambio video a: ${videoFilename} e avvio riproduzione.`);
                        clientStateChanged = true;
                        shouldAutoplayAfterLoad.current = true;
                    } else {
                        shouldAutoplayAfterLoad.current = true;
                    }
                    break;

                case 'play':
                    if (videoRef.current) {
                        videoRef.current.play().catch(e => console.error("[CLIENT] Errore play:", e));
                        statusUpdate.clientVideoStatus = 'playing';
                        clientStateChanged = true;
                        shouldAutoplayAfterLoad.current = true;
                    }
                    break;

                case 'pause':
                    if (videoRef.current) {
                        videoRef.current.pause();
                        statusUpdate.clientVideoStatus = 'paused';
                        clientStateChanged = true;
                        shouldAutoplayAfterLoad.current = false;
                    }
                    break;

                case 'setOpacity':
                    if (typeof newOpacity === 'number' && newOpacity >= 0 && newOpacity <= 1 && newOpacity !== opacityRef.current) {
                        setOpacity(newOpacity);
                        console.log(`[CLIENT] Opacità impostata a: ${newOpacity}`);
                        clientStateChanged = true;
                    }
                    break;

                case 'updateState':
                    if (assignedClientId && assignedClientId !== clientId) {
                        setClientId(assignedClientId);
                        localStorage.setItem('clientId', assignedClientId);
                    }
                    if (assignedNickname && assignedNickname !== nickname) {
                        setNickname(assignedNickname);
                        localStorage.setItem('nickname', assignedNickname);
                    }
                    
                    if (videoId !== undefined && videoFilename !== undefined && (videoId !== currentVideoIdRef.current || videoFilename !== currentVideoFilenameRef.current)) {
                        setCurrentVideoId(videoId);
                        setCurrentVideoFilename(videoFilename);
                        clientStateChanged = true;
                    }
                    if (typeof newOpacity === 'number' && newOpacity !== opacityRef.current) {
                        setOpacity(newOpacity);
                        clientStateChanged = true;
                    }
                    if (newVideoStatus && newVideoStatus === 'playing' && videoRef.current && videoRef.current.paused) {
                        videoRef.current.play().catch(e => console.error("[CLIENT] Errore play in updateState:", e));
                        clientStateChanged = true;
                    } else if (newVideoStatus === 'paused' && videoRef.current && !videoRef.current.paused) {
                        videoRef.current.pause();
                        clientStateChanged = true;
                    }
                    break;

                default:
                    console.log('[CLIENT] Comando sconosciuto:', command);
            }

            if (Object.keys(statusUpdate).length > 0 || clientStateChanged) {
                if (sendClientStatusInternal.current) {
                    sendClientStatusInternal.current(statusUpdate);
                }
            }
        });

        return () => {
            if (socketRef.current) {
                socketRef.current.disconnect();
                socketRef.current = null;
            }
            isConnectingRef.current = false;
        };
    }, [isRegistered, clientId, nickname, preloadVideos]);

    // Loads the new source into the <video> whenever the file name changes.
    useEffect(() => {
        if (videoRef.current && currentVideoFilename) {
            // Encode the name: files with spaces, '#' or '?' must still resolve.
            const videoSrc = `${SERVER_URL}/videos/${encodeURIComponent(currentVideoFilename)}`;
            if (videoRef.current.src !== videoSrc) {
                videoRef.current.src = videoSrc;
                videoRef.current.load();
            }
        }
    }, [currentVideoFilename]);

    /**
     * `<video>` event handlers: report the real playback status to the server.
     * Ignored while the tab is hidden (the browser may pause it on its own).
     *
     * @returns {void}
     */
    const handleVideoPlay = useCallback(() => {
        if (document.hidden) return;
        if (sendClientStatusInternal.current) {
            sendClientStatusInternal.current({ clientVideoStatus: 'playing' });
        }
    }, []);

    const handleVideoPause = useCallback(() => {
        if (document.hidden) return;
        if (sendClientStatusInternal.current) {
            sendClientStatusInternal.current({ clientVideoStatus: 'paused' });
        }
    }, []);

    const handleVideoEnded = useCallback(() => {
        if (document.hidden) return;
        if (sendClientStatusInternal.current) {
            sendClientStatusInternal.current({ clientVideoStatus: 'ended' });
        }
    }, []);

    /**
     * `loadeddata` handler: starts playback if the last command asked for it
     * (`changeVideoAndPlay` / `play` received while the video was loading).
     *
     * @returns {void}
     */
    const handleLoadedData = useCallback(() => {
        if (shouldAutoplayAfterLoad.current && videoRef.current) {
            videoRef.current.play().catch(e => console.error("[CLIENT] Errore nell'autoplay dopo caricamento dati:", e));
            shouldAutoplayAfterLoad.current = false;
            if (sendClientStatusInternal.current) {
                sendClientStatusInternal.current({ clientVideoStatus: 'playing' });
            }
        }
    }, []);

    /**
     * @returns {string} Label for the "Download Video" line of the overlay.
     */
    const displayDownloadStatus = () => {
        if (videoDownloadStatus === 'pending' && downloadProgress.totalCount > 0) {
            return `SCARICAMENTO (browser): ${downloadProgress.cachedCount}/${downloadProgress.totalCount}`;
        } else if (videoDownloadStatus === 'not_supported') {
            return 'NON SUPPORTATO (SW disabilitato)';
        }
        return videoDownloadStatus.toUpperCase();
    };

    /**
     * Saves the typed nickname and enables the connection effect.
     * Shows an alert if the nickname is blank.
     *
     * @returns {void}
     */
    const handleConnect = () => {
        if (pendingNickname.trim()) {
            const finalNickname = pendingNickname.trim();
            setNickname(finalNickname);
            localStorage.setItem('nickname', finalNickname);
            setIsRegistered(true);

            // Se non c'è un clientId, non fa nulla qui. La registrazione avverrà nell'useEffect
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
                        onPlay={handleVideoPlay}
                        onPause={handleVideoPause}
                        onEnded={handleVideoEnded}
                        onLoadedData={handleLoadedData}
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
                    <p>Download Video: <span className={`status-${videoDownloadStatus}`}>{displayDownloadStatus()}</span></p>
                    <p>Clicca/Tocca per Fullscreen</p>
                </div>
            </header>
        </div>
    );
}

export default App;
