/**
 * @file The identity of the screen (id, nickname, secret) kept in the browser.
 */

/**
 * @param {'localStorage'|'sessionStorage'} area
 * @param {string} key
 * @returns {string|null} `null` also if the browser blocks the storage.
 */
function readStored(area, key) {
    try {
        return window[area].getItem(key);
    } catch {
        return null;
    }
}

/**
 * Saves a value. If the storage is full or blocked the screen still works, but
 * forgets the value when the page is closed.
 *
 * @param {'localStorage'|'sessionStorage'} area
 * @param {string} key
 * @param {string} value
 * @returns {void}
 */
export function store(area, key, value) {
    try {
        window[area].setItem(key, value);
    } catch (err) {
        console.warn(`[CLIENT] Impossibile salvare "${key}" nel browser:`, err);
    }
}

/**
 * The identity of this window. The screen's own is in localStorage, shared by
 * all the windows of the browser; that of an extra window, opened while the
 * screen is running, is in sessionStorage and ends with it.
 *
 * @returns {{ area: 'localStorage'|'sessionStorage', clientId: string|null, nickname: string|null }}
 */
export function loadIdentity() {
    const area = readStored('sessionStorage', 'clientId') ? 'sessionStorage' : 'localStorage';
    return {
        area,
        clientId: readStored(area, 'clientId') || null,
        nickname: readStored(area, 'nickname') || readStored('localStorage', 'nickname') || null,
    };
}

/**
 * The secret that lets this screen reclaim its id after a network drop.
 * Created once and kept in localStorage.
 *
 * @returns {string} 32 random bytes, base64url.
 */
export function loadClientSecret() {
    let secret = readStored('localStorage', 'clientSecret');
    if (!secret) {
        const bytes = window.crypto.getRandomValues(new Uint8Array(32));
        secret = window.btoa(String.fromCharCode(...bytes))
            .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        store('localStorage', 'clientSecret', secret);
    }
    return secret;
}
