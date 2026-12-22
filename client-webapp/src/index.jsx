/**
 * @file Entry point of the client webapp: mounts {@link App} into `#root`.
 *
 * There is no service worker (see `docs/CODE_REVIEW.md`): videos are streamed
 * from the server, not cached offline. One registered by an earlier version is
 * unregistered here.
 */
import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource/barlow-semi-condensed/latin-500.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import App from './App';
import * as serviceWorkerRegistration from './serviceWorkerRegistration';

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

serviceWorkerRegistration.unregister();
