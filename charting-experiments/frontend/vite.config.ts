import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Where backend-engine listens (its PORT, default 8792). */
const backend = process.env['BACKEND_URL'] ?? 'http://127.0.0.1:8792';
const proxy = { '/api': { target: backend, ws: true } };

export default defineConfig({
    plugins: [react()],
    // Explicit IPv4: on Windows `localhost` can bind ::1 only, and http://127.0.0.1:5192 then fails.
    server: { host: '127.0.0.1', port: 5192, strictPort: true, proxy },
    preview: { host: '127.0.0.1', port: 5193, strictPort: true, proxy },
    build: {
        // Vela's renderer and the inlined PineTS worker are large by nature.
        chunkSizeWarningLimit: 6_000,
    },
});
