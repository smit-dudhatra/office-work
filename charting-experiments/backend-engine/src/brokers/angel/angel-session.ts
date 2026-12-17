import { RateLimiter, UpstreamError, describe, requestJson, withRetry } from '../../lib/http.ts';
import type { Logger } from '../../lib/logger.ts';
import { totp } from '../../lib/totp.ts';
import { BrokerConfigError, BrokerStartError } from '../types.ts';

export const ANGEL_API = 'https://apiconnect.angelone.in';
const LOGIN_PATH = '/rest/auth/angelbroking/user/v1/loginByPassword';
/** Error codes for a missing, invalid or expired JWT: re-login once and retry. */
const AUTH_ERROR_CODES = new Set(['AG8001', 'AG8002', 'AG8003']);
/** Re-login proactively: sessions end overnight, and a long-running server should not find out mid-day. */
const MAX_SESSION_AGE_MS = 6 * 60 * 60 * 1000;

export interface AngelCredentials {
    apiKey: string | undefined;
    clientCode: string | undefined;
    pin: string | undefined;
    totpSecret: string | undefined;
}

interface AngelEnvelope<T> {
    status?: boolean;
    message?: string;
    errorcode?: string;
    data?: T | null;
}

/** Credentials once every one is known to be present. */
interface ResolvedCredentials {
    apiKey: string;
    clientCode: string;
    pin: string;
    totpSecret: string;
}

export interface FeedCredentials {
    jwt: string;
    feedToken: string;
    apiKey: string;
    clientCode: string;
}

/**
 * An Angel One SmartAPI session: TOTP login (from ANGEL_TOTP_SECRET, so it runs unattended),
 * the headers every call needs, and rate-limited POSTs that re-login once on an auth error.
 *
 * Login is never retried on a rejection: repeated wrong PIN/TOTP attempts can lock the account.
 */
export class AngelSession {
    private readonly creds: AngelCredentials;
    private readonly log: Logger;
    /** getCandleData allows 3 req/s; keep a margin. */
    private readonly limiter = new RateLimiter(350);
    private jwt: string | null = null;
    private feedToken: string | null = null;
    private loggedInAt = 0;
    private loginInFlight: Promise<void> | null = null;

    constructor(creds: AngelCredentials, log: Logger) {
        this.creds = creds;
        this.log = log;
    }

    /** Throws BrokerConfigError naming every missing variable. */
    requireCredentials(): ResolvedCredentials {
        const { apiKey, clientCode, pin, totpSecret } = this.creds;
        const missing = Object.entries({ ANGEL_API_KEY: apiKey, ANGEL_CLIENT_CODE: clientCode, ANGEL_PIN: pin, ANGEL_TOTP_SECRET: totpSecret })
            .filter(([, value]) => !value)
            .map(([name]) => name);
        if (missing.length > 0 || !apiKey || !clientCode || !pin || !totpSecret) {
            throw new BrokerConfigError(`Set ${missing.join(', ')} (the TOTP secret is required: the server cannot prompt for a code).`);
        }
        return { apiKey, clientCode, pin, totpSecret };
    }

    /** Log in now, or join a login already in flight. */
    login(): Promise<void> {
        this.loginInFlight ??= this.doLogin().finally(() => {
            this.loginInFlight = null;
        });
        return this.loginInFlight;
    }

    /** Log in again if the session is older than six hours (or absent). */
    async ensureFresh(): Promise<void> {
        if (!this.jwt || Date.now() - this.loggedInAt > MAX_SESSION_AGE_MS) {
            await this.login();
        }
    }

    async feedCredentials(): Promise<FeedCredentials> {
        await this.ensureFresh();
        const { apiKey, clientCode } = this.requireCredentials();
        if (!this.jwt || !this.feedToken) {
            throw new UpstreamError('Angel One session has no feed token');
        }
        return { jwt: this.jwt, feedToken: this.feedToken, apiKey, clientCode };
    }

    /** POST to a secure endpoint; returns `data` (null when Angel answers "no data"). */
    async post<T>(pathname: string, body: unknown): Promise<T | null> {
        await this.ensureFresh();
        try {
            return await this.postOnce<T>(pathname, body);
        } catch (error) {
            if (error instanceof UpstreamError && (error.status === 401 || (error.code && AUTH_ERROR_CODES.has(error.code)))) {
                this.log.info({ code: error.code }, 'Angel One session expired; logging in again');
                await this.login();
                return this.postOnce<T>(pathname, body);
            }
            throw error;
        }
    }

    private async postOnce<T>(pathname: string, body: unknown): Promise<T | null> {
        const { status, body: json } = await withRetry(() =>
            this.limiter.run(() => requestJson(`${ANGEL_API}${pathname}`, { method: 'POST', headers: this.headers(true), body })),
        );
        const envelope = json as AngelEnvelope<T> | null;
        if (status === 200 && envelope?.status) {
            return envelope.data ?? null;
        }
        throw new UpstreamError(`Angel One: ${envelope?.message || `HTTP ${status}`}`, {
            status,
            retryable: status === 429 || status >= 500 || /exceed|rate/i.test(envelope?.message ?? ''),
            ...(envelope?.errorcode ? { code: envelope.errorcode } : {}),
        });
    }

    private async doLogin(): Promise<void> {
        const { clientCode, pin, totpSecret } = this.requireCredentials();
        let code: string;
        try {
            code = totp(totpSecret);
        } catch (error) {
            throw new BrokerStartError(`ANGEL_TOTP_SECRET is not usable: ${describe(error)}`, false);
        }
        let response;
        try {
            response = await requestJson(`${ANGEL_API}${LOGIN_PATH}`, {
                method: 'POST',
                headers: this.headers(false),
                body: { clientcode: clientCode, password: pin, totp: code },
            });
        } catch (error) {
            throw new BrokerStartError(`Could not reach Angel One: ${describe(error)}`, true, error);
        }
        const envelope = response.body as AngelEnvelope<{ jwtToken?: string; feedToken?: string }> | null;
        const data = envelope?.data;
        if (response.status !== 200 || !envelope?.status || !data?.jwtToken || !data.feedToken) {
            const reason = envelope?.message || `HTTP ${response.status}`;
            const retryable = response.status >= 500;
            throw new BrokerStartError(
                `Angel One login failed: ${reason}${envelope?.errorcode ? ` (${envelope.errorcode})` : ''}.${retryable ? '' : ' Not retrying automatically, to avoid locking the account.'}`,
                retryable,
            );
        }
        this.jwt = data.jwtToken;
        this.feedToken = data.feedToken;
        this.loggedInAt = Date.now();
        this.log.info('Angel One login succeeded');
    }

    private headers(authorized: boolean): Record<string, string> {
        const { apiKey } = this.requireCredentials();
        const headers: Record<string, string> = {
            'X-UserType': 'USER',
            'X-SourceID': 'WEB',
            // SmartAPI requires these on every call; market data does not depend on their values.
            'X-ClientLocalIP': '127.0.0.1',
            'X-ClientPublicIP': '127.0.0.1',
            'X-MACAddress': '00:00:00:00:00:00',
            'X-PrivateKey': apiKey,
        };
        if (authorized && this.jwt) {
            headers['Authorization'] = `Bearer ${this.jwt}`;
        }
        return headers;
    }
}
