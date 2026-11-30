import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import { pcrApi } from './server/pcr-api.ts';

const projectDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
    // Optional overrides, from the shell or a pcr-chart/.env file:
    //   PCR_JSON_FILE        base path used by angel_nifty_oi.py (default: ../oi_data/nifty_pcr.json)
    //   PCR_REFRESH_SECONDS  file polling interval (default: 0.5)
    //   PCR_PORT             dev server port (default: 5191)
    const env = loadEnv(mode, projectDir, 'PCR_');
    const baseFile = path.resolve(projectDir, env.PCR_JSON_FILE || '../oi_data/nifty_pcr.json');
    const refreshSeconds = Number(env.PCR_REFRESH_SECONDS || 0.5);
    if (!(refreshSeconds > 0 && Number.isFinite(refreshSeconds))) {
        throw new Error('PCR_REFRESH_SECONDS must be finite and greater than zero');
    }
    const port = Number(env.PCR_PORT || 5191);

    return {
        plugins: [pcrApi({ baseFile, pollMs: Math.max(100, Math.round(refreshSeconds * 1000)) })],
        server: { port, open: true },
        preview: { port, open: true },
    };
});
