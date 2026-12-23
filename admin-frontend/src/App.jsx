/**
 * @file Admin dashboard: lists the clients (screens) and sends them commands.
 *
 * Data flow:
 * - on connect: `requestAdminStateSync` and `GET /api/videos`;
 * - live updates: `clientListUpdate` (pushed by the server on every change);
 * - commands: `adminCommand { targetClientId, command, videoId, opacity }`;
 * - when the tab becomes visible again: `requestAdminStateSync`.
 *
 * When the server has `ADMIN_TOKEN` set, it refuses the Socket.IO handshake
 * until the right token is presented: the dashboard then asks for it and
 * keeps it in `localStorage` (button "Esci" to forget it).
 *
 * Payload shapes are documented in `docs/PROTOCOL.md`; the JSDoc types live
 * in `server/src/protocol.js`.
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { io } from 'socket.io-client';
import ClientCard from './ClientCard';
import LoginForm from './LoginForm';
import { PlayIcon, PauseIcon } from './icons';
import './App.css';

/**
 * @typedef {object} ClientState
 * @property {string} clientId
 * @property {string} nickname
 * @property {'Connesso'|'Disconnesso'} status
 * @property {string|null} currentVideoId
 * @property {string|null} currentVideoFilename
 * @property {number} opacity - 0..1
 * @property {'playing'|'paused'|'ended'|'unknown'} clientVideoStatus
 * @property {'pending'|'complete'|'error'|'not_supported'} videoDownloadStatus
 * @property {{ cachedCount: number, totalCount: number }} downloadProgress
 * @property {string|null} [error] - Why its video does not work, if so.
 */

/**
 * @typedef {object} VideoInfo
 * @property {string} id
 * @property {string} name
 * @property {string} filename
 */

// Same origin as the page: the admin is served by the server it talks to (in
// development the Vite dev server proxies to it, see `vite.shared.mjs`).
const SERVER_URL = window.location.origin;

/**
 * What to open on a device to make it a screen. `localhost` would be the device itself.
 */
const CLIENT_URL = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
    ? `${window.location.protocol}//<IP di questo computer>:${window.location.port}/client`
    : `${SERVER_URL}/client`;

/** @param {ClientState} client */
const isOnline = (client) => client.status === 'Connesso';

/** `localStorage` key of the admin token. */
const TOKEN_STORAGE_KEY = 'adminToken';

/** Minimum interval between opacity `adminCommand` emits per client (25 Hz). */
const OPACITY_THROTTLE_MS = 40;

/** Messages for the handshake errors sent by the server (`err.data.code`). */
const AUTH_MESSAGES = {
    ADMIN_AUTH_REQUIRED: 'Questo server richiede il token admin.',
    ADMIN_AUTH_INVALID: 'Token admin errato.',
    ADMIN_AUTH_THROTTLED: 'Troppi tentativi falliti: riprova tra un minuto.',
};

/**
 * @returns {string} The stored admin token, or `''`.
 */
const readStoredToken = () => {
    try {
        return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
    } catch (e) {
        return '';
    }
};

/**
 * @param {string} token - `''` to forget it.
 * @returns {void}
 */
const storeToken = (token) => {
    try {
        if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
        else localStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch (e) {
        console.warn('[ADMIN] Impossibile salvare o rimuovere il token:', e.message);
    }
};

/**
 * Root component of the admin dashboard.
 *
 * Global commands, always in sight: play/pause all, choose a video and
 * load+play it on all clients. Then one row per client: status, opacity slider
 * (throttled with trailing emit), video selector, "Carica e avvia" and
 * play/pause (enabled once the client reports `videoDownloadStatus === 'complete'`).
 * A disconnected client only takes "Carica e avvia", which the server keeps for it.
 *
 * @returns {JSX.Element}
 */
function App() {
    const [clients, setClients] = useState([]);
    const [videos, setVideos] = useState([]);
    const [videosError, setVideosError] = useState(null);
    const [isConnected, setIsConnected] = useState(false);
    const [selectedVideoId, setSelectedVideoId] = useState('');
    const [clientSelectedVideos, setClientSelectedVideos] = useState({});
    const [pendingOpacities, setPendingOpacities] = useState({});
    const [adminToken, setAdminToken] = useState(readStoredToken);
    const [authError, setAuthError] = useState(null);
    /** Changes at every login, to connect again even with the same token. */
    const [connectAttempt, setConnectAttempt] = useState(0);

    const socketRef = useRef(null);
    const opacityThrottleRef = useRef({});

    /**
     * Loads the video list and selects the first video if none is selected or
     * the selected one is gone.
     * Validates `response.ok` and array shape so server errors never crash the UI.
     * @returns {Promise<void>}
     */
    const fetchVideos = useCallback(async () => {
        try {
            const response = await fetch(`${SERVER_URL}/api/videos`);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            const data = await response.json();
            if (!Array.isArray(data)) {
                throw new Error('Risposta lista video non valida');
            }
            setVideosError(null);
            setVideos(data);
            // Keep the choice only while that video exists: otherwise the
            // selector would show the first one and the command send the old one.
            setSelectedVideoId(prev => (data.some(video => video.id === prev) ? prev : data[0]?.id ?? ''));
        } catch (error) {
            console.error('[ADMIN] Errore nel recuperare la lista dei video:', error);
            setVideosError(`Impossibile leggere la lista video (${error.message}).`);
        }
    }, []);

    useEffect(() => {
        const socket = io(SERVER_URL, {
            auth: { role: 'admin', ...(adminToken ? { token: adminToken } : {}) },
        });
        socketRef.current = socket;

        socket.on('connect', () => {
            console.log('[ADMIN] Connesso al server Socket.IO');
            setIsConnected(true);
            setAuthError(null);
            // Over the socket, not REST: a slow answer could replace a newer list.
            socket.emit('requestAdminStateSync');
            fetchVideos();
        });

        socket.on('connect_error', (error) => {
            setIsConnected(false);
            const code = error && error.data && error.data.code;
            if (AUTH_MESSAGES[code]) {
                console.warn(`[ADMIN] Accesso rifiutato dal server: ${code}`);
                setAuthError(code);
            }
        });

        socket.on('disconnect', () => {
            console.log('[ADMIN] Disconnesso dal server Socket.IO');
            setIsConnected(false);
            setPendingOpacities({});
        });

        socket.on('clientListUpdate', (updatedClients) => {
            if (Array.isArray(updatedClients)) {
                setClients(updatedClients);
                // The slider of a screen that is gone gets disabled, and the end
                // of a drag may never come: from now on it follows the server.
                const online = new Set(updatedClients.filter(isOnline).map(({ clientId }) => clientId));
                setPendingOpacities(prev => {
                    const kept = Object.entries(prev).filter(([clientId]) => online.has(clientId));
                    return kept.length === Object.keys(prev).length ? prev : Object.fromEntries(kept);
                });
            }
        });

        return () => {
            Object.values(opacityThrottleRef.current).forEach(entry => clearTimeout(entry.timer));
            opacityThrottleRef.current = {};
            socket.disconnect();
            socketRef.current = null;
        };
    }, [adminToken, connectAttempt, fetchVideos]);

    const handleLogin = (token) => {
        storeToken(token);
        setAuthError(null);
        setAdminToken(token);
        setConnectAttempt(n => n + 1);
    };

    const handleLogout = () => {
        storeToken('');
        setClients([]);
        setIsConnected(false);
        setAdminToken('');
    };

    useEffect(() => {
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                if (socketRef.current && socketRef.current.connected) {
                    socketRef.current.emit('requestAdminStateSync');
                }
            }
        };

        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => {
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        };
    }, []);

    /**
     * Emits an `adminCommand` over Socket.IO. Relies on pushed
     * `clientListUpdate` instead of scheduling a redundant REST poll.
     */
    const sendCommand = useCallback((targetClientId, command, videoId, opacity = null) => {
        if (socketRef.current && socketRef.current.connected) {
            socketRef.current.emit('adminCommand', { targetClientId, command, videoId, opacity });
        }
    }, []);

    /**
     * The video selected on a screen's card: the one chosen there, else the one
     * it has, else the global one. Videos no longer in the folder are skipped.
     *
     * @param {ClientState} client
     * @returns {string} Its id, `''` if there are no videos.
     */
    const videoForClient = (client) => [clientSelectedVideos[client.clientId], client.currentVideoId, selectedVideoId]
        .find(id => videos.some(video => video.id === id)) ?? '';

    /**
     * Sends the opacity still waiting for `clientId`, if any.
     */
    const sendPendingOpacity = useCallback((clientId) => {
        const entry = opacityThrottleRef.current[clientId];
        if (!entry) return;
        clearTimeout(entry.timer);
        entry.timer = null;
        if (entry.pending === null) return;
        const value = entry.pending;
        entry.pending = null;
        entry.lastSentAt = Date.now();
        sendCommand(clientId, 'setOpacity', null, value);
    }, [sendCommand]);

    /**
     * End of a drag: sends the last value, then the slider follows the server again.
     */
    const flushClientOpacity = useCallback((clientId) => {
        sendPendingOpacity(clientId);
        setPendingOpacities(prev => {
            if (!(clientId in prev)) return prev;
            const next = { ...prev };
            delete next[clientId];
            return next;
        });
    }, [sendPendingOpacity]);

    /**
     * Opacity slider handler: throttled to ~25 Hz with guaranteed trailing emit.
     */
    const handleClientOpacityChange = (clientId, newOpacity) => {
        setPendingOpacities(prev => ({ ...prev, [clientId]: newOpacity }));
        const now = Date.now();
        let entry = opacityThrottleRef.current[clientId];
        if (!entry) {
            entry = { lastSentAt: 0, pending: null, timer: null };
            opacityThrottleRef.current[clientId] = entry;
        }

        const elapsed = now - entry.lastSentAt;
        if (elapsed >= OPACITY_THROTTLE_MS && !entry.timer) {
            entry.lastSentAt = now;
            entry.pending = null;
            sendCommand(clientId, 'setOpacity', null, newOpacity);
            return;
        }

        entry.pending = newOpacity;
        if (!entry.timer) {
            entry.timer = setTimeout(() => sendPendingOpacity(clientId), Math.max(0, OPACITY_THROTTLE_MS - elapsed));
        }
    };

    const handleClientVideoChange = (clientId, videoId) => {
        setClientSelectedVideos(prev => ({ ...prev, [clientId]: videoId }));
    };

    const connectedCount = clients.filter(isOnline).length;

    if (authError) return <LoginForm message={AUTH_MESSAGES[authError]} onSubmit={handleLogin} />;

    return (
        <div className="AdminApp">
            <header className="topbar">
                <h1>Regia</h1>
                <p className={`server-status${isConnected ? '' : ' is-down'}`} role="status">
                    {isConnected ? 'Server connesso' : 'Server disconnesso'}
                </p>
                {adminToken && (
                    <button className="logout" onClick={handleLogout}>Esci</button>
                )}
            </header>

            <section className="master">
                <h2>Tutti gli schermi</h2>
                <div className="master-transport">
                    <button disabled={!isConnected} onClick={() => sendCommand('all', 'play', selectedVideoId)}>
                        <PlayIcon /><span>Play tutti</span>
                    </button>
                    <button disabled={!isConnected} onClick={() => sendCommand('all', 'pause', selectedVideoId)}>
                        <PauseIcon /><span>Pausa tutti</span>
                    </button>
                </div>
                <div className="load">
                    <select
                        aria-label="Video per tutti gli schermi"
                        value={selectedVideoId}
                        onChange={(e) => setSelectedVideoId(e.target.value)}
                        disabled={videos.length === 0}
                    >
                        {videos.map(video => (
                            <option key={video.id} value={video.id}>{video.name}</option>
                        ))}
                    </select>
                    <button
                        className="primary"
                        disabled={!isConnected || !selectedVideoId}
                        onClick={() => sendCommand('all', 'changeVideoAndPlay', selectedVideoId)}
                    >
                        Carica e avvia su tutti
                    </button>
                </div>
            </section>

            {videosError && (
                <p className="video-list-error" role="alert">{videosError}</p>
            )}

            <main className={isConnected ? undefined : 'is-stale'}>
                <div className="list-head">
                    <h2>{clients.length === 0 ? 'Schermi' : `Schermi collegati: ${connectedCount} su ${clients.length}`}</h2>
                    {clients.length > 0 && <span aria-hidden="true">Opacità</span>}
                    {clients.length > 0 && <span aria-hidden="true">Video da caricare</span>}
                </div>
                {clients.length === 0 ? (
                    <p className="empty">Nessuno schermo collegato. Apri {CLIENT_URL} sul dispositivo da usare come schermo.</p>
                ) : (
                    <ul className="screens">
                        {clients.map(client => {
                            const { clientId } = client;
                            const videoId = videoForClient(client);
                            return (
                                <ClientCard
                                    key={clientId}
                                    client={client}
                                    videos={videos}
                                    videoId={videoId}
                                    opacity={pendingOpacities[clientId] ?? client.opacity ?? 1}
                                    isConnected={isConnected}
                                    onVideoChange={(newVideoId) => handleClientVideoChange(clientId, newVideoId)}
                                    onOpacityChange={(opacity) => handleClientOpacityChange(clientId, opacity)}
                                    onOpacityRelease={() => flushClientOpacity(clientId)}
                                    onCommand={(command) => sendCommand(clientId, command, videoId)}
                                />
                            );
                        })}
                    </ul>
                )}
            </main>
        </div>
    );
}

export default App;
