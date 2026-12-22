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
 * Root component of the admin dashboard.
 *
 * Global panel: play/pause all, choose a video and load+play it on all
 * clients. Per client: status, video selector, opacity slider (throttled with
 * trailing emit), "Carica e Avvia" and play/pause (enabled once the client
 * reports `videoDownloadStatus === 'complete'`).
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
    const [pendingToken, setPendingToken] = useState('');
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
        });

        socket.on('clientListUpdate', (updatedClients) => {
            if (Array.isArray(updatedClients)) {
                setClients(updatedClients);
            }
        });

        return () => {
            Object.values(opacityThrottleRef.current).forEach(entry => clearTimeout(entry.timer));
            opacityThrottleRef.current = {};
            socket.disconnect();
            socketRef.current = null;
        };
    }, [adminToken, connectAttempt, fetchVideos]);

    const handleTokenSubmit = (event) => {
        event.preventDefault();
        const token = pendingToken.trim();
        if (!token) return;
        try {
            localStorage.setItem(TOKEN_STORAGE_KEY, token);
        } catch (e) {
            console.warn('[ADMIN] Impossibile salvare il token:', e.message);
        }
        setPendingToken('');
        setAuthError(null);
        setAdminToken(token);
        setConnectAttempt(n => n + 1);
    };

    const handleLogout = () => {
        try {
            localStorage.removeItem(TOKEN_STORAGE_KEY);
        } catch (e) {
            console.warn('[ADMIN] Impossibile rimuovere il token:', e.message);
        }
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

    const displayCatalogStatusAdmin = (client) => {
        if (client.videoDownloadStatus === 'pending' && client.downloadProgress?.totalCount > 0) {
            return `CARICAMENTO: ${client.downloadProgress.cachedCount}/${client.downloadProgress.totalCount}`;
        }
        return (client.videoDownloadStatus || 'pending').toUpperCase();
    };

    if (authError) {
        return (
            <div className="AdminApp">
                <h1>Dashboard Amministratore</h1>
                <form className="controls-section admin-login" onSubmit={handleTokenSubmit}>
                    <h2>Accesso</h2>
                    <p>{AUTH_MESSAGES[authError]}</p>
                    <label htmlFor="admin-token">Token admin:</label>
                    <input
                        id="admin-token"
                        type="password"
                        autoComplete="current-password"
                        autoFocus
                        value={pendingToken}
                        onChange={(e) => setPendingToken(e.target.value)}
                    />
                    <button type="submit">Entra</button>
                </form>
            </div>
        );
    }

    return (
        <div className="AdminApp">
            <h1>Dashboard Amministratore</h1>
            <p>
                Server:{' '}
                <span className={isConnected ? 'status-connesso' : 'status-disconnesso'}>
                    {isConnected ? 'Connesso' : 'Disconnesso'}
                </span>
            </p>
            {adminToken && (
                <button className="admin-logout" onClick={handleLogout}>Esci</button>
            )}
            {videosError && (
                <p className="status-error">{videosError}</p>
            )}

            <div className="controls-section">
                <h2>Pannello di Controllo Globale</h2>

                <div className="global-controls-panel">
                    <button disabled={!isConnected} onClick={() => sendCommand('all', 'play', selectedVideoId)}>▶️ Play Tutti</button>
                    <button disabled={!isConnected} onClick={() => sendCommand('all', 'pause', selectedVideoId)}>⏸️ Pausa Tutti</button>
                </div>

                <div className="video-selection">
                    <label>Video Globale:</label>
                    <select
                        value={selectedVideoId}
                        onChange={(e) => setSelectedVideoId(e.target.value)}
                        disabled={videos.length === 0}
                    >
                        {videos.map(video => (
                            <option key={video.id} value={video.id}>{video.name}</option>
                        ))}
                    </select>
                    <button
                        disabled={!isConnected || !selectedVideoId}
                        onClick={() => sendCommand('all', 'changeVideoAndPlay', selectedVideoId)}
                    >
                        Carica e Avvia su Tutti
                    </button>
                </div>
            </div>

            <div className="clients-section">
                <h2>Client Connessi</h2>
                {clients.length === 0 ? (
                    <p>Nessun client connesso.</p>
                ) : (
                    <ul className="client-list">
                        {clients.map(client => {
                            const isPlaying = client.clientVideoStatus === 'playing';
                            const displayOpacity = client.clientId in pendingOpacities
                                ? pendingOpacities[client.clientId]
                                : (client.opacity ?? 1);
                            const actionsDisabled = !isConnected || client.videoDownloadStatus !== 'complete';

                            return (
                                <li key={client.clientId} className="client-item">
                                    <h3>ID Client: {client.clientId}</h3>
                                    <p>Nickname: {client.nickname}</p>
                                    <p>Stato: <span className={`status-${client.status.toLowerCase()}`}>{client.status}</span></p>
                                    <p>Video Attuale: {client.currentVideoFilename || 'Nessuno'}</p>
                                    <p>Stato Video: <span className={`status-${(client.clientVideoStatus || 'stopped').toLowerCase()}`}>{client.clientVideoStatus || 'Sconosciuto'}</span></p>
                                    <p>Catalogo video: {displayCatalogStatusAdmin(client)}
                                        {client.videoDownloadStatus === 'complete' && ' ✔'}
                                        {client.videoDownloadStatus === 'error' && ' ✖'}
                                    </p>

                                    <div className="client-video-selection">
                                        <label>Video Specifico:</label>
                                        <select
                                            value={videoForClient(client)}
                                            onChange={(e) => handleClientVideoChange(client.clientId, e.target.value)}
                                            disabled={videos.length === 0}
                                        >
                                            {videos.map(video => (
                                                <option key={video.id} value={video.id}>{video.name}</option>
                                            ))}
                                        </select>
                                    </div>

                                    <div className="client-opacity-control">
                                        <label>Opacità ({Math.round(displayOpacity * 100)}%):</label>
                                        <input
                                            type="range"
                                            min="0" max="1" step="0.01"
                                            value={displayOpacity}
                                            disabled={!isConnected}
                                            onChange={(e) => handleClientOpacityChange(client.clientId, parseFloat(e.target.value))}
                                            onMouseUp={() => flushClientOpacity(client.clientId)}
                                            onTouchEnd={() => flushClientOpacity(client.clientId)}
                                            onPointerUp={() => flushClientOpacity(client.clientId)}
                                            onBlur={() => flushClientOpacity(client.clientId)}
                                        />
                                    </div>

                                    <div className="client-actions">
                                        <button
                                            onClick={() => sendCommand(client.clientId, 'changeVideoAndPlay', videoForClient(client))}
                                            disabled={actionsDisabled}
                                        >
                                            Carica e Avvia
                                        </button>
                                        <button
                                            onClick={() => sendCommand(client.clientId, isPlaying ? 'pause' : 'play', videoForClient(client))}
                                            disabled={actionsDisabled}
                                        >
                                            {isPlaying ? '⏸ Pausa' : '▶️ Play'}
                                        </button>
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </div>
        </div>
    );
}

export default App;
