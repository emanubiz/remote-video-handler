/**
 * @file Removes the service worker that an earlier version of the client may
 * have registered on a device. The app no longer ships one.
 */

/**
 * Unregisters any active service worker for this origin/scope.
 *
 * @returns {void}
 */
export function unregister() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.ready
      .then((registration) => {
        registration.unregister();
      })
      .catch((error) => {
        console.error(error.message);
      });
  }
}
