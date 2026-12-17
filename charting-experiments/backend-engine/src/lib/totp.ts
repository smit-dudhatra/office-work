import { createHmac } from 'node:crypto';

/**
 * RFC 6238 time-based one-time password (HMAC-SHA1, 30 s step), as authenticator apps
 * produce from a base32 setup secret. Used for Angel One's non-interactive login.
 */
export function totp(secretBase32: string, now = Date.now(), digits = 6, stepSeconds = 30): string {
    const key = base32Decode(secretBase32);
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / stepSeconds)));
    const hmac = createHmac('sha1', key).update(counter).digest();
    const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
    const code = hmac.readUInt32BE(offset) & 0x7fffffff;
    return String(code % 10 ** digits).padStart(digits, '0');
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Decode(input: string): Buffer {
    const clean = input.replace(/[\s=-]/g, '').toUpperCase();
    const bytes: number[] = [];
    let bits = 0;
    let value = 0;
    for (const char of clean) {
        const index = ALPHABET.indexOf(char);
        if (index === -1) {
            throw new Error('The TOTP secret is not valid base32.');
        }
        value = (value << 5) | index;
        bits += 5;
        if (bits >= 8) {
            bytes.push((value >>> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }
    if (bytes.length === 0) {
        throw new Error('The TOTP secret is empty.');
    }
    return Buffer.from(bytes);
}
