/**
 * @file Admin dashboard: lists the clients (screens) and sends them commands.
 *
 * Data flow:
 * - on connect: `GET /api/clients` and `GET /api/videos`;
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

// In production the admin is served by the same server it talks to.
// In development (CRA dev server on another port) it points to the HTTPS
// server; override with REACT_APP_SERVER_URL.
const SERVER_URL = process.env.REACT_APP_SERVER_URL
    || (process.env.NODE_ENV === 'production' ? window.location.origin : 'https://localhost:3000');

/** `localStorage` key of the admin token. */
const TOKEN_STORAGE_KEY = 'adminToken';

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
 * clients. Per client: status, video selector, opacity slider,
 * "Carica e Avvia" and play/pause (enabled once the client reports
 * `videoDownloadStatus === 'complete'`).
 *
 * @returns {JSX.Element}
 */
function App() {

    const [clients, setClients] = useState([]);
    const [videos, setVideos] = useState([]);
    const [selectedVideoId, setSelectedVideoId] = useState('');
    const [clientSelectedVideos, setClientSelectedVideos] = useState({});
    const [adminToken, setAdminToken] = useState(readStoredToken);
    const [authError, setAuthError] = useState(null); // One of the AUTH_MESSAGES keys, or null
    const [pendingToken, setPendingToken] = useState(''); // Value of the token input
    const [connectAttempt, setConnectAttempt] = useState(0); // Bumped to retry with the same token

    const socketRef = useRef(null);
    const selectRefs = useRef({});

    /**
     * Loads the video list and selects the first video if none is selected.
     * @returns {Promise<void>}
     */
    const fetchVideos = useCallback(async () => {
        try {
            const response = await fetch(`${SERVER_URL}/api/videos`);
            const data = await response.json();
            setVideos(data);
            // Functional update: no dependency on selectedVideoId, so this callback
            // (and the socket effect that uses it) is created only once instead of
            // reconnecting the socket every time the global video changes.
            if (data.length > 0) {
                setSelectedVideoId(prev => prev || data[0].id);
            }
        } catch (error) {
            console.error('[ADMIN] Errore nel recuperare la lista dei video:', error);
        }
    }, []);

    /**
     * Loads the client list over REST (also kept live by `clientListUpdate`).
     * @returns {Promise<void>}
     */
    const fetchClients = useCallback(async () => {
        try {
            const response = await fetch(`${SERVER_URL}/api/clients`, {
                headers: adminToken ? { Authorization: `Bearer ${adminToken}` } : {},
            });
            if (!response.ok) {
                console.error(`[ADMIN] Lista dei client non disponibile (HTTP ${response.status})`);
                return;
            }
            const data = await response.json();
            if (Array.isArray(data)) setClients(data);
        } catch (error) {
            console.error('[ADMIN] Errore nel recuperare la lista dei client:', error);
        }
    }, [adminToken]);

    useEffect(() => {
        // `role: 'admin'` asks the server for the admin role; the token is
        // checked only when the server has ADMIN_TOKEN set.
        socketRef.current = io(SERVER_URL, {
            auth: { role: 'admin', ...(adminToken ? { token: adminToken } : {}) },
        });
        const socket = socketRef.current;

        socket.on('connect', () => {
            console.log('[ADMIN] Connesso al server Socket.IO');
            setAuthError(null);
            fetchClients();
            fetchVideos();
        });

        socket.on('connect_error', (error) => {
            const code = error && error.data && error.data.code;
            if (AUTH_MESSAGES[code]) {
                // Refused by the server: Socket.IO doesn't retry, ask for the token.
                console.warn(`[ADMIN] Accesso rifiutato dal server: ${code}`);
                setAuthError(code);
            }
        });

        socket.on('disconnect', () => {
            console.log('[ADMIN] Disconnesso dal server Socket.IO');
        });

        socket.on('clientListUpdate', (updatedClients) => {
            if (Array.isArray(updatedClients)) {
                setClients(updatedClients);
            }
        });

        return () => {
            socket.disconnect();
        };
    }, [adminToken, connectAttempt, fetchClients, fetchVideos]);

    /**
     * Stores the typed token and reconnects with it.
     * @param {React.FormEvent} event
     * @returns {void}
     */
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

    /**
     * Forgets the stored token (the dashboard will ask for it again).
     * @returns {void}
     */
    const handleLogout = () => {
        try {
            localStorage.removeItem(TOKEN_STORAGE_KEY);
        } catch (e) {
            console.warn('[ADMIN] Impossibile rimuovere il token:', e.message);
        }
        setClients([]);
        setAdminToken('');
    };

    useEffect(() => {
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                if (socketRef.current && socketRef.current.connected) {
                    console.log('[ADMIN] La scheda è tornata visibile, richiedo sync dello stato.');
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
     * Emits an `adminCommand` and refreshes the client list shortly after.
     * Does nothing while disconnected.
     *
     * @param {string} targetClientId - A clientId or `'all'`.
     * @param {'play'|'pause'|'changeVideo'|'changeVideoAndPlay'|'setOpacity'} command
     * @param {string|null} [videoId=selectedVideoId] - For video changes.
     * @param {number|null} [newOpacity=null] - For `setOpacity`, 0..1.
     * @returns {void}
     * @example
     * sendCommand('all', 'changeVideoAndPlay', 'intro.mp4');
     */
    const sendCommand = (targetClientId, command, videoId = selectedVideoId, newOpacity = null) => {
        if (socketRef.current && socketRef.current.connected) {
            socketRef.current.emit('adminCommand', {
                targetClientId,
                command,
                videoId,
                opacity: newOpacity
            }); 
            setTimeout(fetchClients, 200);
        }
    };

    /**
     * Sends a command choosing the right video: the global selection for
     * `'all'`, otherwise the client's own selector (falling back to the global one).
     *
     * @param {string} targetClientId - A clientId or `'all'`.
     * @param {'play'|'pause'|'changeVideo'|'changeVideoAndPlay'} command
     * @returns {void}
     */
    const sendClientCommand = (targetClientId, command) => {
        let videoIdToUse = selectedVideoId;

        if (command === 'changeVideoAndPlay' || command === 'changeVideo') {
            if (targetClientId !== 'all') {
                if (selectRefs.current[targetClientId] && selectRefs.current[targetClientId].value) {
                    videoIdToUse = selectRefs.current[targetClientId].value;
                } else {
                    videoIdToUse = clientSelectedVideos[targetClientId] || selectedVideoId;
                }
            }
        } else if (targetClientId !== 'all') {
            videoIdToUse = clientSelectedVideos[targetClientId] || selectedVideoId;
        }

        sendCommand(targetClientId, command, videoIdToUse);
    };

    /**
     * Opacity slider handler: sends `setOpacity` on every input event.
     * @param {string} clientId
     * @param {number} newOpacity - 0..1
     * @returns {void}
     */
    const handleClientOpacityChange = (clientId, newOpacity) => {
        sendCommand(clientId, 'setOpacity', null, newOpacity);
    };

    /**
     * Remembers the video chosen in a client's selector (nothing is sent yet).
     * @param {string} clientId
     * @param {string} videoId
     * @returns {void}
     */
    const handleClientVideoChange = (clientId, videoId) => {
        setClientSelectedVideos(prev => ({ ...prev, [clientId]: videoId }));
    };

    /**
     * @param {ClientState} client
     * @returns {string} Label for the client's "Download" line.
     */
    const displayDownloadStatusAdmin = (client) => {
        if (client.videoDownloadStatus === 'pending' && client.downloadProgress?.totalCount > 0) {
            return `SCARICAMENTO: ${client.downloadProgress.cachedCount}/${client.downloadProgress.totalCount}`;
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
            {adminToken && (
                <button className="admin-logout" onClick={handleLogout}>Esci</button>
            )}

            <div className="controls-section">
                <h2>Pannello di Controllo Globale</h2>

                <div className="global-controls-panel">
                    <button onClick={() => sendClientCommand('all', 'play')}>▶️ Play Tutti</button>
                    <button onClick={() => sendClientCommand('all', 'pause')}>⏸️ Pausa Tutti</button>
                </div>

                <div className="video-selection">
                    <label>Video Globale:</label>
                    <select
                        value={selectedVideoId}
                        onChange={(e) => setSelectedVideoId(e.target.value)}
                    >
                        {videos.map(video => (
                            <option key={video.id} value={video.id}>{video.name}</option>
                        ))}
                    </select>
                    <button onClick={() => sendClientCommand('all', 'changeVideoAndPlay')}>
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

                            return (
                                <li key={client.clientId} className="client-item">
                                    <h3>ID Client: {client.clientId}</h3>
                                    <p>Stato: <span className={`status-${client.status.toLowerCase()}`}>{client.status}</span></p>
                                    <p>Video Attuale: {client.currentVideoFilename || 'Nessuno'}</p>
                                    <p>Stato Video: <span className={`${(client.clientVideoStatus || 'stopped').toLowerCase()}`}>{client.clientVideoStatus || 'Sconosciuto'}</span></p>
                                    <p>Download: {displayDownloadStatusAdmin(client)}
                                        {client.videoDownloadStatus === 'complete' && ' ✔'}
                                        {client.videoDownloadStatus === 'error' && ' ✖'}
                                    </p>

                                    <div className="client-video-selection">
                                        <label>Video Specifico:</label>
                                        <select
                                            ref={el => (selectRefs.current[client.clientId] = el)}
                                            value={clientSelectedVideos[client.clientId] || client.currentVideoId || selectedVideoId}
                                            onChange={(e) => handleClientVideoChange(client.clientId, e.target.value)}
                                        >
                                            {videos.map(video => (
                                                <option key={video.id} value={video.id}>{video.name}</option>
                                            ))}
                                        </select>
                                    </div>

                                    <div className="client-opacity-control">
                                        <label>Opacità ({Math.round((client.opacity ?? 1) * 100)}%):</label>
                                        <input
                                            type="range"
                                            min="0" max="1" step="0.01"
                                            value={client.opacity ?? 1}
                                            onChange={(e) => handleClientOpacityChange(client.clientId, parseFloat(e.target.value))}
                                        />
                                    </div>

                                    <div className="client-actions">
                                        <button
                                            onClick={() => sendClientCommand(client.clientId, 'changeVideoAndPlay')}
                                            disabled={client.videoDownloadStatus !== 'complete'}
                                        >
                                            Carica e Avvia
                                        </button>
                                        <button
                                            onClick={() => sendClientCommand(client.clientId, isPlaying ? 'pause' : 'play')}
                                            disabled={client.videoDownloadStatus !== 'complete'}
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