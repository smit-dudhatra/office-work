import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';

/** `backend-engine/`, whatever the working directory. */
export const BACKEND_DIR = fileURLToPath(new URL('..', import.meta.url));

/**
 * Env files, first wins: `backend-engine/.env` (this machine's settings), then the repo-root
 * `.env` the Python scripts use (the broker credentials: UPSTOX_ACCESS_TOKEN, ANGEL_*).
 */
export const ENV_FILES = [path.join(BACKEND_DIR, '.env'), path.resolve(BACKEND_DIR, '..', '..', '.env')];

export interface Config {
    host: string;
    port: number;
    logLevel: string;
    prettyLogs: boolean;
    /** Broker ids in priority order: the first ready broker wins `NSE:NIFTY`. */
    brokers: string[];
    cacheDir: string;
    /** The built frontend, served by `npm start` when present. */
    frontendDist: string;
    optionUnderlyings: string[];
    optionExpiries: number;
    upstox: { accessToken: string | undefined };
    angel: { apiKey: string | undefined; clientCode: string | undefined; pin: string | undefined; totpSecret: string | undefined };
}

/**
 * Load the env files that exist, the first file to give a variable a value winning; returns
 * their paths (never their contents). A value already in the environment (the shell) is kept.
 * An EMPTY value counts as unset, in the environment and in a file, so a blank placeholder
 * such as `UPSTOX_ACCESS_TOKEN=` copied from .env.example never hides the root file's token.
 */
export function loadEnvFiles(files = ENV_FILES, env: NodeJS.ProcessEnv = process.env): string[] {
    const loaded: string[] = [];
    for (const file of files) {
        if (!existsSync(file)) {
            continue;
        }
        for (const [name, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) {
            if (value?.trim() && !env[name]?.trim()) {
                env[name] = value;
            }
        }
        loaded.push(file);
    }
    return loaded;
}

/**
 * Command-line flags, returned as the env vars they override (a flag beats the environment).
 * `--brokers=demo` sets BROKERS: npm runs scripts through cmd.exe on Windows, where a
 * `BROKERS=demo node …` prefix does not work. Unknown flags throw, so a typo is not ignored.
 */
export function cliOverrides(argv: string[] = process.argv.slice(2)): NodeJS.ProcessEnv {
    const { values } = parseArgs({ args: argv, options: { brokers: { type: 'string' } }, strict: true, allowPositionals: false });
    return values.brokers === undefined ? {} : { BROKERS: values.brokers };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
    const text = (name: string): string | undefined => env[name]?.trim() || undefined;
    const list = (name: string, fallback: string): string[] =>
        (text(name) ?? fallback).split(',').map((s) => s.trim()).filter(Boolean);

    return {
        host: text('HOST') ?? '127.0.0.1',
        port: integer(text('PORT'), 8792, 1, 65_535, 'PORT'),
        logLevel: text('LOG_LEVEL') ?? 'info',
        prettyLogs: text('LOG_PRETTY') !== '0',
        brokers: list('BROKERS', 'upstox,angel').map((id) => id.toLowerCase()),
        cacheDir: path.resolve(BACKEND_DIR, text('CACHE_DIR') ?? '.cache'),
        frontendDist: path.resolve(BACKEND_DIR, '..', 'frontend', 'dist'),
        optionUnderlyings: list('OPTION_UNDERLYINGS', 'NIFTY,BANKNIFTY,FINNIFTY,MIDCPNIFTY,SENSEX').map((u) => u.toUpperCase()),
        optionExpiries: integer(text('OPTION_EXPIRIES'), 2, 0, 12, 'OPTION_EXPIRIES'),
        upstox: { accessToken: text('UPSTOX_ACCESS_TOKEN') },
        angel: {
            apiKey: text('ANGEL_API_KEY'),
            clientCode: text('ANGEL_CLIENT_CODE'),
            pin: text('ANGEL_PIN'),
            totpSecret: text('ANGEL_TOTP_SECRET'),
        },
    };
}

function integer(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
    if (value === undefined) {
        return fallback;
    }
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) {
        throw new Error(`${name} must be an integer from ${min} to ${max}, got "${value}"`);
    }
    return n;
}
