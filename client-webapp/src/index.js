/**
 * @file Entry point of the client webapp: mounts {@link App} into `#root`.
 *
 * The service worker is currently **unregistered** on purpose (see
 * `docs/CODE_REVIEW.md`): videos are streamed from the server, not cached
 * offline. Call `serviceWorkerRegistration.register()` instead to enable it.
 */
import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App from './App';
import * as serviceWorkerRegistration from './serviceWorkerRegistration';

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

serviceWorkerRegistration.unregister();
