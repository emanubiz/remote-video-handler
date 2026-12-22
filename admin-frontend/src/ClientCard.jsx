/**
 * @file The card of one client (screen) in the dashboard: its state and its commands.
 */
import React from 'react';

/** @typedef {import('./App').ClientState} ClientState */
/** @typedef {import('./App').VideoInfo} VideoInfo */

/**
 * @param {ClientState} client
 * @returns {string} The text shown for the video list of a screen.
 */
function catalogStatusText({ videoDownloadStatus, downloadProgress }) {
    if (videoDownloadStatus === 'pending' && downloadProgress?.totalCount > 0) {
        return `CARICAMENTO: ${downloadProgress.cachedCount}/${downloadProgress.totalCount}`;
    }
    return (videoDownloadStatus || 'pending').toUpperCase();
}

/**
 * @param {object} props
 * @param {ClientState} props.client
 * @param {VideoInfo[]} props.videos
 * @param {string} props.videoId - The video selected on this card, `''` if none.
 * @param {number} props.opacity - The value of the slider, 0..1.
 * @param {boolean} props.isConnected - Whether the dashboard is connected to the server.
 * @param {(videoId: string) => void} props.onVideoChange
 * @param {(opacity: number) => void} props.onOpacityChange - At every step of a drag.
 * @param {() => void} props.onOpacityRelease - At the end of a drag; may be called more than once.
 * @param {(command: string) => void} props.onCommand - Sends a command with the selected video.
 * @returns {JSX.Element}
 */
function ClientCard({ client, videos, videoId, opacity, isConnected, onVideoChange, onOpacityChange, onOpacityRelease, onCommand }) {
    const isPlaying = client.clientVideoStatus === 'playing';
    const actionsDisabled = !isConnected || client.videoDownloadStatus !== 'complete';

    return (
        <li className="client-item">
            <h3>ID Client: {client.clientId}</h3>
            <p>Nickname: {client.nickname}</p>
            <p>Stato: <span className={`status-${client.status.toLowerCase()}`}>{client.status}</span></p>
            <p>Video Attuale: {client.currentVideoFilename || 'Nessuno'}</p>
            <p>Stato Video: <span className={`status-${(client.clientVideoStatus || 'stopped').toLowerCase()}`}>{client.clientVideoStatus || 'Sconosciuto'}</span></p>
            <p>Catalogo video: {catalogStatusText(client)}
                {client.videoDownloadStatus === 'complete' && ' ✔'}
                {client.videoDownloadStatus === 'error' && ' ✖'}
            </p>

            <div className="client-video-selection">
                <label>Video Specifico:</label>
                <select
                    value={videoId}
                    onChange={(e) => onVideoChange(e.target.value)}
                    disabled={videos.length === 0}
                >
                    {videos.map(video => (
                        <option key={video.id} value={video.id}>{video.name}</option>
                    ))}
                </select>
            </div>

            <div className="client-opacity-control">
                <label>Opacità ({Math.round(opacity * 100)}%):</label>
                <input
                    type="range"
                    min="0" max="1" step="0.01"
                    value={opacity}
                    disabled={!isConnected}
                    onChange={(e) => onOpacityChange(parseFloat(e.target.value))}
                    onMouseUp={onOpacityRelease}
                    onTouchEnd={onOpacityRelease}
                    onPointerUp={onOpacityRelease}
                    onBlur={onOpacityRelease}
                />
            </div>

            <div className="client-actions">
                <button onClick={() => onCommand('changeVideoAndPlay')} disabled={actionsDisabled}>
                    Carica e Avvia
                </button>
                <button onClick={() => onCommand(isPlaying ? 'pause' : 'play')} disabled={actionsDisabled}>
                    {isPlaying ? '⏸ Pausa' : '▶️ Play'}
                </button>
            </div>
        </li>
    );
}

export default ClientCard;
