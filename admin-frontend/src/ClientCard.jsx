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

/** Movement, in px, after which a touch is no longer a tap. */
const TAP_SLOP_PX = 10;

/**
 * Handlers of the opacity slider. Browsers move a slider as soon as a finger
 * lands on it, also when the finger is only scrolling the page: during a show
 * that would darken a screen by mistake. So a touch counts only once it clearly
 * moves sideways, or if it ends without moving.
 *
 * @param {(opacity: number) => void} onChange
 * @param {() => void} onRelease
 * @returns {object} Props for the `<input type="range">`.
 */
function useFader(onChange, onRelease) {
    /**
     * The last touch, until the mouse or the keyboard are used. `gesture`:
     * `tap` (not moved), `unclear` (moved, slanting), `drag`, `scroll`, `ended`.
     * `held` is the value not applied yet.
     */
    const touchRef = useRef(null);
    const forgetTouch = () => { touchRef.current = null; };

    return {
        onChange: (e) => {
            const value = parseFloat(e.target.value);
            const touch = touchRef.current;
            if (!touch || touch.gesture === 'drag') {
                onChange(value);
            } else if (touch.gesture === 'ended') {
                // Late: no other release will come to give the slider back to the server.
                onChange(value);
                onRelease();
            } else {
                touch.held = value;
            }
        },
        // `targetTouches`: `touches` also has the fingers elsewhere on the page.
        onTouchStart: (e) => {
            if (e.targetTouches.length > 1) return;
            const { clientX, clientY } = e.targetTouches[0];
            touchRef.current = { x: clientX, y: clientY, gesture: 'tap', held: null };
        },
        onTouchMove: (e) => {
            const touch = touchRef.current;
            if (!touch || (touch.gesture !== 'tap' && touch.gesture !== 'unclear')) return;
            const dx = Math.abs(e.targetTouches[0].clientX - touch.x);
            const dy = Math.abs(e.targetTouches[0].clientY - touch.y);
            if (Math.max(dx, dy) <= TAP_SLOP_PX) return;
            if (dy >= dx) touch.gesture = 'scroll';
            else touch.gesture = dx >= 2 * dy ? 'drag' : 'unclear';
            if (touch.gesture === 'drag' && touch.held !== null) onChange(touch.held);
        },
        onTouchEnd: () => {
            const touch = touchRef.current;
            if (touch) {
                if (touch.gesture === 'tap' && touch.held !== null) onChange(touch.held);
                touch.gesture = touch.gesture === 'tap' || touch.gesture === 'drag' ? 'ended' : 'scroll';
            }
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
        onKeyUp: onRelease,
        onPointerUp: onRelease,
        onBlur: onRelease,
    };
}

/**
 * The one thing to know about a screen: what stops it from working, if
 * anything does, else what it is playing. In the first case `detail` adds the
 * message of the error, or the playback state.
 *
 * @param {ClientState} client
 * @returns {{ text: string, tone: 'playing'|'idle'|'waiting'|'broken', detail?: string }}
 */
function screenState({ status, clientVideoStatus, videoDownloadStatus, downloadProgress, error }) {
    const [playback, playbackTone] = PLAYBACK[clientVideoStatus] || [];
    if (status !== 'Connesso') {
        // Only these two are applied by a screen that comes back.
        const willResume = clientVideoStatus === 'playing' || clientVideoStatus === 'paused';
        return { text: 'Disconnesso', tone: 'broken', detail: willResume ? `Al ritorno: ${playback.toLowerCase()}` : undefined };
    }
    if (videoDownloadStatus === 'error') return { text: 'Catalogo video non letto', tone: 'broken', detail: playback };
    // The server clears it as soon as the video plays.
    if (error) return { text: 'Non funziona', tone: 'broken', detail: error };
    if (videoDownloadStatus !== 'complete') {
        const { cachedCount, totalCount } = downloadProgress || {};
        const progress = totalCount > 0 ? ` ${cachedCount}/${totalCount}` : '';
        return { text: `Lettura catalogo${progress}`, tone: 'waiting', detail: playback };
    }
    return playback ? { text: playback, tone: playbackTone } : { text: 'Stato sconosciuto', tone: 'waiting' };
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
    // For a disconnected screen the server keeps the video changes only: it
    // drops play, pause and opacity.
    const isOnline = client.status === 'Connesso';
    const hasCatalog = client.videoDownloadStatus === 'complete';
    const state = screenState(client);
    const percent = `${Math.round(opacity * 100)}%`;
    const faderId = `opacity-${client.clientId}`;
    const nameId = `name-${client.clientId}`;

    return (
        <li className={`screen${isOnline ? '' : ' is-offline'}`}>
            <div>
                <h3 id={nameId} title={client.nickname}>{client.nickname}</h3>
                <p className="screen-meta">
                    <span className={`state state-${state.tone}`}>{state.text}</span>
                    {' '}
                    {state.detail && <span>{state.detail}</span>}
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
                    aria-valuetext={percent}
                    value={opacity}
                    disabled={!isConnected || !isOnline}
                    style={{ '--level': percent }}
                    {...fader}
                />
                {/* Not a live region: a fade would be read out step by step. */}
                <output htmlFor={faderId} aria-live="off">{percent}</output>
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
                <button
                    aria-describedby={nameId}
                    onClick={() => onCommand('changeVideoAndPlay')}
                    disabled={!isConnected || (isOnline && !hasCatalog)}
                >
                    Carica e avvia
                </button>
                <button
                    className="play-pause"
                    aria-label={isPlaying ? 'Pausa' : 'Play'}
                    aria-describedby={nameId}
                    title={isPlaying ? 'Pausa' : 'Play'}
                    onClick={() => onCommand(isPlaying ? 'pause' : 'play')}
                    disabled={!isConnected || !isOnline || !hasCatalog}
                >
                    {isPlaying ? <PauseIcon /> : <PlayIcon />}
                </button>
            </div>
        </li>
    );
}

export default ClientCard;
