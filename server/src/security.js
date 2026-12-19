/**
 * @file Security helpers shared by the Express app and the Socket.IO server:
 * admin token check (with brute-force throttling), browser origin policy,
 * HTTP security headers and a small per-socket rate limiter.
 *
 * Everything here is opt-in or has a default that keeps a plain local
 * installation working: see `docs/CONFIGURATION.md#security`.
 *
 * @module security
 */

const crypto = require('crypto');
const cors = require('cors');
const config = require('./config');
const log = require('./utils/logger').createLogger('SECURITY');

// ---------------------------------------------------------------------------
// Admin token
// ---------------------------------------------------------------------------

/** Socket.IO room joined by the admin dashboard and the OSC bridge. */
const ADMIN_ROOM = 'admins';

/** `true` when `ADMIN_TOKEN` is set: admin actions then require the token. */
const adminAuthEnabled = config.adminToken.length > 0;

/** Tokens shorter than this get a warning at startup. */
const MIN_TOKEN_LENGTH = 16;

/** Wrong tokens tolerated from one IP inside {@link FAILURE_WINDOW_MS}. */
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 60 * 1000;

/**
 * Failed attempts per IP.
 * @type {Map<string, { count: number, resetAt: number }>}
 */
const failures = new Map();

/**
 * Constant-time string comparison (both sides are hashed first, so the
 * length of the secret doesn't leak either).
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function safeEqual(a, b) {
    const ha = crypto.createHash('sha256').update(a).digest();
    const hb = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(ha, hb);
}

/**
 * Checks an admin token coming from `ip`.
 *
 * @param {unknown} token - Value received from the peer.
 * @param {string} ip - Remote address, used to throttle wrong guesses.
 * @returns {'ok' | 'required' | 'invalid' | 'throttled'} `ok` also when
 *   authentication is disabled; `required` when no token was sent.
 */
function checkAdminToken(token, ip) {
    if (!adminAuthEnabled) return 'ok';
    if (typeof token !== 'string' || token === '') return 'required';

    const now = Date.now();
    const entry = failures.get(ip);
    if (entry && entry.resetAt <= now) failures.delete(ip);
    const current = failures.get(ip);
    if (current && current.count >= MAX_FAILURES) return 'throttled';

    if (safeEqual(token, config.adminToken)) return 'ok';

    if (failures.size > 10000) failures.clear(); // bound the map, whatever happens
    const updated = current || { count: 0, resetAt: now + FAILURE_WINDOW_MS };
    updated.count += 1;
    failures.set(ip, updated);
    if (updated.count === 1 || updated.count === MAX_FAILURES) {
        log.warn(`Token admin errato da ${ip}`
            + (updated.count === MAX_FAILURES ? `: ${MAX_FAILURES} tentativi falliti, IP sospeso per 60 secondi` : ''));
    }
    return 'invalid';
}

/**
 * Express middleware: lets the request through only with a valid admin
 * token (`Authorization: Bearer <token>`). A no-op when `ADMIN_TOKEN` is
 * not set.
 *
 * @type {import('express').RequestHandler}
 */
function requireAdmin(req, res, next) {
    if (!adminAuthEnabled) return next();
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const result = checkAdminToken(token, req.socket.remoteAddress || 'unknown');
    if (result === 'ok') return next();
    if (result === 'throttled') {
        return res.status(429).json({ error: 'Too many failed attempts, retry in a minute' });
    }
    res.set('WWW-Authenticate', 'Bearer');
    return res.status(401).json({ error: 'Admin token required' });
}

// ---------------------------------------------------------------------------
// Browser origin policy
// ---------------------------------------------------------------------------

const LOOPBACK_HOSTS = Object.freeze(['localhost', '127.0.0.1', '[::1]']);

/**
 * Decides whether a browser page from `origin` may talk to this server.
 *
 * Allowed: requests without an `Origin` header (non-browser peers such as
 * the OSC bridge or curl), the server's own origin (the pages it serves),
 * loopback origins (dev servers on the same machine) and the origins listed
 * in `ALLOWED_ORIGINS` (`*` = any). Everything else is a foreign web page
 * and is refused, so a site opened on a device of the network can't drive
 * the screens through that device's browser.
 *
 * @param {string|undefined} origin - Value of the `Origin` header.
 * @param {string|undefined} host - Value of the `Host` header.
 * @returns {boolean}
 */
function isOriginAllowed(origin, host) {
    if (!origin) return true;
    if (config.allowedOrigins.includes('*')) return true;
    let url;
    try {
        url = new URL(origin);
    } catch {
        return false; // e.g. "null" (sandboxed frames, file://)
    }
    if (host && url.host === host) return true;
    if (LOOPBACK_HOSTS.includes(url.hostname)) return true;
    return config.allowedOrigins.includes(url.origin);
}

/**
 * Decides whether a request to the Socket.IO endpoint may proceed. Applied
 * to **every** request (handshake, long-polling with a session id,
 * WebSocket upgrade), because a session id alone must not be enough:
 *
 * - the `Origin` header, when present, must be allowed ({@link isOriginAllowed});
 * - JSONP polling (`?j=`) is refused: it exists for browsers without CORS
 *   and lets any page read a session id through a `<script>` tag, which
 *   sends no `Origin`;
 * - a request that the browser itself marks as cross-site
 *   (`Sec-Fetch-Site`) but that carries no `Origin` is refused too.
 *
 * @param {import('http').IncomingMessage & { _query?: Record<string, string> }} req
 * @returns {boolean}
 */
function isSocketRequestAllowed(req) {
    const { origin, host } = req.headers;
    if (!isOriginAllowed(origin, host)) return false;
    if (config.allowedOrigins.includes('*')) return true;
    if (req._query && req._query.j !== undefined) return false;
    if (!origin && req.headers['sec-fetch-site'] === 'cross-site') return false;
    return true;
}

/**
 * Creates a guard for log lines that a peer can trigger at will: each key
 * (typically an IP address) gets at most one line per second.
 *
 * @returns {(key: string) => boolean} `true` if the line may be logged now.
 */
function createLogThrottle() {
    /** @type {Map<string, number>} */
    const lastLogAt = new Map();
    return (key) => {
        const now = Date.now();
        if (now - (lastLogAt.get(key) || 0) < 1000) return false;
        if (lastLogAt.size > 1000) lastLogAt.clear();
        lastLogAt.set(key, now);
        return true;
    };
}

/**
 * Options delegate for the `cors` package: CORS headers are sent only to
 * allowed origins. Used by Express and by Socket.IO (HTTP long-polling).
 *
 * @param {import('http').IncomingMessage} req
 * @param {(err: Error|null, options: import('cors').CorsOptions) => void} callback
 * @returns {void}
 */
function corsDelegate(req, callback) {
    callback(null, { origin: isOriginAllowed(req.headers.origin, req.headers.host) });
}

/** Express middleware built on {@link corsDelegate}. */
const corsMiddleware = cors(corsDelegate);

// ---------------------------------------------------------------------------
// HTTP security headers
// ---------------------------------------------------------------------------

/**
 * Content Security Policy for the two React apps: only same-origin scripts
 * and media, WebSocket connections, and no framing by other sites.
 */
const CONTENT_SECURITY_POLICY = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "media-src 'self' blob:",
    "connect-src 'self' ws: wss:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
].join('; ');

/**
 * Express middleware: sets the security headers on every response.
 *
 * @type {import('express').RequestHandler}
 */
function securityHeaders(req, res, next) {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'SAMEORIGIN');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    next();
}

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

/**
 * Creates a token bucket: `rate` events per second, with bursts of up to
 * two seconds' worth of events.
 *
 * @param {number} rate - Events per second; `0` disables the limit.
 * @returns {() => boolean} Call once per event: `false` means "drop it".
 */
function createRateLimiter(rate) {
    if (!rate) return () => true;
    const capacity = rate * 2;
    let tokens = capacity;
    let last = Date.now();
    return () => {
        const now = Date.now();
        tokens = Math.min(capacity, tokens + ((now - last) / 1000) * rate);
        last = now;
        if (tokens < 1) return false;
        tokens -= 1;
        return true;
    };
}

/**
 * Logs what is (not) protected, once at startup.
 *
 * @returns {void}
 */
function logStartupSummary() {
    if (!adminAuthEnabled) {
        log.warn('ADMIN_TOKEN non impostato: chiunque raggiunga il server può comandare gli schermi. '
            + 'Va bene su una rete dedicata; su una rete condivisa impostare ADMIN_TOKEN (docs/CONFIGURATION.md#security).');
    } else {
        log.info('Autenticazione admin attiva (ADMIN_TOKEN).');
        if (config.adminToken.length < MIN_TOKEN_LENGTH) {
            log.warn(`ADMIN_TOKEN è corto (${config.adminToken.length} caratteri): usarne almeno ${MIN_TOKEN_LENGTH}, casuali.`);
        }
    }
    if (config.allowedOrigins.includes('*')) {
        log.warn('ALLOWED_ORIGINS=*: qualsiasi sito web aperto su un dispositivo della rete può parlare con il server.');
    }
}

module.exports = {
    ADMIN_ROOM,
    adminAuthEnabled,
    checkAdminToken,
    requireAdmin,
    isOriginAllowed,
    isSocketRequestAllowed,
    createLogThrottle,
    corsDelegate,
    corsMiddleware,
    securityHeaders,
    createRateLimiter,
    logStartupSummary,
};
