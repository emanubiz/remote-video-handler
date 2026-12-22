/**
 * @file Vite configuration shared by the two React apps: base path, build
 * output inside `server/static/`, browser targets and the dev server with its
 * proxy to the HTTPS server.
 *
 * Environment variable `DEV_SERVER_URL` (dev only): the server the dev servers
 * proxy to, `https://localhost:3000` by default.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';

const REPO = path.dirname(fileURLToPath(import.meta.url));

/** Oldest browsers the screens must run on (old tablets and TVs). */
const BROWSER_TARGETS = ['chrome64', 'edge79', 'firefox67', 'safari12'];

/**
 * @param {object} options
 * @param {string} options.app - Folder of the app, also its name in `server/static/`.
 * @param {string} options.base - Path the server serves the app from.
 * @param {number} options.port - Port of the dev server.
 * @returns {import('vite').UserConfig}
 */
export function appConfig({ app, base, port }) {
    const target = process.env.DEV_SERVER_URL || 'https://localhost:3000';
    // No `changeOrigin`: the server compares the `Origin` header with `Host`.
    // `secure: false` accepts its self-signed certificate.
    const proxy = { target, secure: false };

    return {
        root: path.join(REPO, app),
        base,
        plugins: [react()],
        // One cache per app: without their own package.json both would share one.
        cacheDir: path.join(REPO, 'node_modules', '.vite', app),
        build: {
            outDir: path.join(REPO, 'server', 'static', app),
            emptyOutDir: true,
            // CSS follows the same targets (`build.cssTarget` defaults to this).
            target: BROWSER_TARGETS,
        },
        server: {
            port,
            strictPort: true,
            // By default it would serve the whole repository, saved state included.
            fs: { allow: [path.join(REPO, app), path.join(REPO, 'node_modules')] },
            proxy: {
                '/api': proxy,
                '/videos': proxy,
                '/socket.io': { ...proxy, ws: true },
            },
        },
    };
}
