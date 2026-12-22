/**
 * @file The transport icons. Drawn here because emoji change shape and colour
 * from one device to the next.
 */
import React from 'react';

/** @returns {JSX.Element} */
export const PlayIcon = () => (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1.5v13l11-6.5z" /></svg>
);

/** @returns {JSX.Element} */
export const PauseIcon = () => (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2h3.5v12H3zM9.5 2H13v12H9.5z" /></svg>
);
