/**
 * @file The row of one client (screen) in the dashboard: its state and its commands.
 */
import React, { useRef } from 'react';
import { PlayIcon, PauseIcon } from './icons';

/** @typedef {import('./App').ClientState} ClientState */
/** @typedef {import('./App').VideoInfo} VideoInfo */

/** Text and colour (`state-*` in `App.css`) of each playback state. */
const PLAYBACK = {
    playing: ['In play', 'playing'],
    paused: ['In pausa', 'idle'],
    ended: ['Finito', 'idle'],
};

/** Movement, in px, after which a touch is a drag or a scroll and no longer a tap. */
const TAP_SLOP_PX = 6;

/**
 * Handlers of the opacity slider. Browsers move a slider as soon as a finger
 * lands on it, also when the finger is only scrolling the page: during a show
 * that would darken a screen by mistake. So a touch counts only once it moves
 * sideways, or if it ends without moving.
 *
 * @param {(opacity: number) => void} onChange
 * @param {() => void} onRelease
 * @returns {object} Props for the `<input type="range">`.
 */
function useFader(onChange, onRelease) {
    /** Current touch, or the last one if the page scrolled: `held` is the value not applied yet. */
    const touchRef = useRef(null);
    const forgetTouch = () => { touchRef.current = null; };

    return {
        onChange: (e) => {
            const value = parseFloat(e.target.value);
            const touch = touchRef.current;
            if (touch && touch.gesture !== 'drag') touch.held = value;
            else onChange(value);
        },
        onTouchStart: (e) => {
            const { clientX, clientY } = e.touches[0];
            touchRef.current = { x: clientX, y: clientY, gesture: 'tap', held: null };
        },
        onTouchMove: (e) => {
            const touch = touchRef.current;
            if (!touch || touch.gesture !== 'tap') return;
            const dx = Math.abs(e.touches[0].clientX - touch.x);
            const dy = Math.abs(e.touches[0].clientY - touch.y);
            if (Math.max(dx, dy) <= TAP_SLOP_PX) return;
            touch.gesture = dx > dy ? 'drag' : 'scroll';
            if (touch.gesture === 'drag' && touch.held !== null) onChange(touch.held);
        },
        onTouchEnd: () => {
            const touch = touchRef.current;
            if (touch && touch.gesture === 'tap' && touch.held !== null) onChange(touch.held);
            if (touch && touch.gesture !== 'scroll') forgetTouch();
            onRelease();
        },
        // The browser took the touch to scroll. What the slider still says is ignored.
        onTouchCancel: () => {
            if (touchRef.current) touchRef.current.gesture = 'scroll';
            onRelease();
        },
        onMouseDown: forgetTouch,
        onKeyDown: forgetTouch,
        onMouseUp: onRelease,
        onPointerUp: onRelease,
        onBlur: onRelease,
    };
}

/**
 * The one thing to know about a screen: what stops it from working, if
 * anything does, else what it is playing.
 *
 * @param {ClientState} client
 * @returns {[text: string, tone: 'playing'|'idle'|'waiting'|'broken']}
 */
function screenState({ status, clientVideoStatus, videoDownloadStatus, downloadProgress }) {
    if (status !== 'Connesso') return ['Disconnesso', 'broken'];
    if (videoDownloadStatus === 'error') return ['Catalogo video non letto', 'broken'];
    if (videoDownloadStatus !== 'complete') {
        const { cachedCount, totalCount } = downloadProgress || {};
        return [totalCount > 0 ? `Lettura catalogo ${cachedCount}/${totalCount}` : 'Lettura catalogo', 'waiting'];
    }
    return PLAYBACK[clientVideoStatus] || ['Stato sconosciuto', 'waiting'];
}

/**
 * @param {object} props
 * @param {ClientState} props.client
 * @param {VideoInfo[]} props.videos
 * @param {string} props.videoId - The video selected on this row, `''` if none.
 * @param {number} props.opacity - The value of the slider, 0..1.
 * @param {boolean} props.isConnected - Whether the dashboard is connected to the server.
 * @param {(videoId: string) => void} props.onVideoChange
 * @param {(opacity: number) => void} props.onOpacityChange - At every step of a drag.
 * @param {() => void} props.onOpacityRelease - At the end of a drag; may be called more than once.
 * @param {(command: string) => void} props.onCommand - Sends a command with the selected video.
 * @returns {JSX.Element}
 */
function ClientCard({ client, videos, videoId, opacity, isConnected, onVideoChange, onOpacityChange, onOpacityRelease, onCommand }) {
    const fader = useFader(onOpacityChange, onOpacityRelease);
    const isPlaying = client.clientVideoStatus === 'playing';
    const actionsDisabled = !isConnected || client.videoDownloadStatus !== 'complete';
    const [stateText, stateTone] = screenState(client);
    const percent = `${Math.round(opacity * 100)}%`;
    const faderId = `opacity-${client.clientId}`;

    return (
        <li className={`screen${client.status === 'Connesso' ? '' : ' is-offline'}`}>
            <div>
                <h3 title={client.nickname}>{client.nickname}</h3>
                <p className="screen-meta">
                    <span className={`state state-${stateTone}`}>{stateText}</span>
                    {' '}
                    <span>{client.currentVideoFilename || 'Nessun video'}</span>
                    {' '}
                    <span className="screen-id">{client.clientId}</span>
                </p>
            </div>

            <div className="fader">
                <label htmlFor={faderId}>Opacità</label>
                <input
                    id={faderId}
                    type="range"
                    aria-label={`Opacità di ${client.nickname}`}
                    min="0" max="1" step="0.01"
                    value={opacity}
                    disabled={!isConnected}
                    style={{ '--level': percent }}
                    {...fader}
                />
                <output htmlFor={faderId}>{percent}</output>
            </div>

            <div className="load">
                <select
                    aria-label={`Video per ${client.nickname}`}
                    value={videoId}
                    onChange={(e) => onVideoChange(e.target.value)}
                    disabled={videos.length === 0}
                >
                    {videos.map(video => (
                        <option key={video.id} value={video.id}>{video.name}</option>
                    ))}
                </select>
                <button onClick={() => onCommand('changeVideoAndPlay')} disabled={actionsDisabled}>
                    Carica e avvia
                </button>
                <button
                    className="play-pause"
                    aria-label={isPlaying ? 'Pausa' : 'Play'}
                    title={isPlaying ? 'Pausa' : 'Play'}
                    onClick={() => onCommand(isPlaying ? 'pause' : 'play')}
                    disabled={actionsDisabled}
                >
                    {isPlaying ? <PauseIcon /> : <PlayIcon />}
                </button>
            </div>
        </li>
    );
}

export default ClientCard;
