/**
 * @file Unit tests of the two React apps (`npm run test:unit`). Each project
 * extends the app's own Vite config, so plugin and settings are those of the
 * build (`vite.shared.mjs`).
 */
import { defineConfig } from 'vitest/config';

/** @param {string} app - Folder of the app. */
const project = (app) => ({
    extends: `./${app}/vite.config.mjs`,
    test: {
        name: app,
        include: [`${app}/src/**/*.test.jsx`],
        // Vitest keeps its own root: the tests are found from the repository.
        dir: '.',
        environment: 'jsdom',
        // The page origin, used by the apps as server URL. It does not resolve:
        // anything not mocked fails instead of reaching a local server.
        environmentOptions: { jsdom: { url: 'https://screens.test/' } },
    },
});

export default defineConfig({
    test: { projects: [project('client-webapp'), project('admin-frontend')] },
});
