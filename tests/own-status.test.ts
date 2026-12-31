/**
 * Which foreign statuses HttpError.fromError() believes. The same table runs through every
 * adapter in tests/frameworks.test.ts.
 */
import { describe, expect, it } from 'vitest';
import createError from 'http-errors';
import { HttpError } from '../src/errors/HttpError';
import { createResponseKit } from '../src/kit';
import { believed, refused, refusedJson } from './support/foreign-errors';

const kit = createResponseKit({ includeTimestamp: false });

describe('HttpError.fromError() and the status of a foreign error', () => {
    for (const { what, make, status, text } of [...believed, ...refused, ...refusedJson]) {
        it(`${what} -> ${status}`, async () => {
            const original = await make();
            const err = HttpError.fromError(original);
            expect(err.code).toBe(status);
            expect(kit.error(err).error.message).toBe(text ?? err.details);
            expect(JSON.stringify([kit.error(err), kit.problem(err), err.getHeaders()])).not.toContain('secret');
            expect(original instanceof Error ? err.cause : err.cause?.cause).toBe(original); // the logs keep everything
        });
    }

    it('takes from a believed error only the headers that belong to an error status', () => {
        const headers = { Allow: 'GET, HEAD', 'Set-Cookie': 'a=1', 'Content-Type': 'text/plain', 'WWW-Authenticate': 'Bearer\r\nX: 1' };
        expect(HttpError.fromError(createError(405, 'Read only', { headers })).getHeaders()).toEqual({ allow: 'GET, HEAD' });
        const upgrade = { upgrade: 'websocket', connection: 'Upgrade' }; // RFC 9110 §7.8: one without the other is not valid
        expect(HttpError.fromError(createError(426, { headers: upgrade })).getHeaders()).toEqual(upgrade);
        expect(HttpError.fromError(createError(415, { headers: { Accept: 'image/png' } })).getHeaders()).toEqual({ accept: 'image/png' });
    });

    it('takes its delay, and makes up none', () => {
        expect(HttpError.fromError(createError(429, { headers: { 'retry-after': '9' } }))).toMatchObject({ code: 429, retryAfter: 9 });
        expect(HttpError.fromError(createError(429)).getHeaders()).toEqual({});
        expect(HttpError.fromError(createError(503, { headers: { 'Retry-After': 'soon' } })).retryAfter).toBeUndefined();
    });

    it('gives an error without a text that of its status', () => {
        const err = HttpError.fromError(Object.assign(new Error(), { expose: true, status: 409 }));
        expect(err).toMatchObject({ code: 409, message: err.details });
    });

    it('reads members that are not enumerable too', () => {
        const hidden = Object.defineProperty(new Error('secret'), 'status', { value: 401, writable: true, configurable: true });
        expect(HttpError.fromError(createError(502, hidden)).code).toBe(500);
    });
});
