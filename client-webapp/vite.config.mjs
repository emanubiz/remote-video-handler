/** @file Vite configuration of the client webapp (the screens). */
import { defineConfig } from 'vite';
import { appConfig } from '../vite.shared.mjs';

export default defineConfig(appConfig({ app: 'client-webapp', base: '/client/', port: 5173 }));
