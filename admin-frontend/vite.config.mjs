/** @file Vite configuration of the admin dashboard. */
import { defineConfig } from 'vite';
import { appConfig } from '../vite.shared.mjs';

export default defineConfig(appConfig({ app: 'admin-frontend', base: '/admin/', port: 5174 }));
