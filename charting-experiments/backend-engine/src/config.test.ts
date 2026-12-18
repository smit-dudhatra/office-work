import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { cliOverrides, loadConfig, loadEnvFiles } from './config.ts';

describe('loadEnvFiles', () => {
    it('lets the first file with a value win, never overrides the shell, and treats blanks as unset', () => {
        const dir = mkdtempSync(path.join(tmpdir(), 'env-test-'));
        try {
            const local = path.join(dir, 'local.env');
            const root = path.join(dir, 'root.env');
            writeFileSync(local, '# settings\nBROKERS=upstox\nUPSTOX_ACCESS_TOKEN=\nPORT=1\n');
            writeFileSync(root, 'UPSTOX_ACCESS_TOKEN=from-root\nBROKERS=angel\nANGEL_PIN="12 34"\n');
            const env: NodeJS.ProcessEnv = { PORT: '9000', ANGEL_API_KEY: '' };
            const loaded = loadEnvFiles([local, path.join(dir, 'missing.env'), root], env);
            assert.deepEqual(loaded, [local, root]);
            assert.deepEqual(env, {
                PORT: '9000', // the shell wins
                ANGEL_API_KEY: '', // nothing offered a value
                BROKERS: 'upstox', // the first file wins
                UPSTOX_ACCESS_TOKEN: 'from-root', // a blank placeholder does not hide the root value
                ANGEL_PIN: '12 34',
            });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('cliOverrides', () => {
    it('turns --brokers into BROKERS, in both flag spellings', () => {
        assert.deepEqual(cliOverrides(['--brokers=demo']), { BROKERS: 'demo' });
        assert.deepEqual(cliOverrides(['--brokers', 'demo,upstox']), { BROKERS: 'demo,upstox' });
        assert.deepEqual(cliOverrides([]), {});
    });

    it('rejects unknown flags and stray arguments', () => {
        assert.throws(() => cliOverrides(['--broker=demo']));
        assert.throws(() => cliOverrides(['demo']));
    });

    it('beats the environment', () => {
        const config = loadConfig({ BROKERS: 'upstox,angel', ...cliOverrides(['--brokers=demo']) });
        assert.deepEqual(config.brokers, ['demo']);
    });
});
