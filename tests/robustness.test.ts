/**
 * Input robustness: a table of hostile values for every public parameter.
 * Covers C2 (NaN status code), M1 (retryAfter), M2 (pagination), M4 (CRLF
 * headers) and M7 (throwing user hooks). None of these may crash the process
 * or emit a malformed contract.
 */
import { describe, it, expect, vi } from 'vitest';
import vm from 'node:vm';
import { HttpError } from '../src/errors/HttpError';
import { createResponseKit } from '../src/kit';

describe('Status code validation (C2)', () => {
    const bad = [NaN, Infinity, -Infinity, null, undefined, '404', 404.5, 0, 99, 999, -1, 200];
    for (const code of bad) {
        it(`rejects ${String(code)} with a RangeError (never code: null/NaN)`, () => {
            expect(() => new HttpError(code as unknown as number)).toThrow(RangeError);
        });
    }

    it('accepts unmapped but in-range integer codes', () => {
        expect(new HttpError(499).code).toBe(499);
        expect(new HttpError(599).code).toBe(599);
    });
});

describe('retryAfter validation (M1)', () => {
    const foreignDate = vm.runInNewContext('new Date(0)'); // not our Date: it must not pass for a number of seconds
    for (const bad of [-5, -0.5, NaN, Infinity, -Infinity, 1e21, '30', foreignDate]) {
        it(`rejects retryAfter=${String(bad)}`, () => {
            expect(() => new HttpError(429, { retryAfter: bad as number })).toThrow(RangeError);
        });
    }

    it('accepts a non-negative integer of seconds', () => {
        expect(new HttpError(429, { retryAfter: 0 }).getHeaders()['Retry-After']).toBe('0');
        expect(new HttpError(429, { retryAfter: 30 }).getHeaders()['Retry-After']).toBe('30');
    });

    it('rounds a fraction up: a limiter that divides milliseconds must not lose its 429', () => {
        expect(HttpError.tooManyRequests('Slow down', 29.5)).toMatchObject({ code: 429, retryAfter: 30 });
        expect(new HttpError(429, { retryAfter: 0.2 }).getHeaders()['Retry-After']).toBe('1');
    });

    it('sends no hint for null, also through the two factories that have a default', () => {
        for (const err of [new HttpError(503, { retryAfter: null }), HttpError.tooManyRequests('x', null), HttpError.serviceUnavailable('x', null)]) {
            expect(err.getHeaders()).toEqual({});
            expect(createResponseKit().error(err).retry_after).toBeUndefined();
        }
        expect(new HttpError(503).getHeaders()).toEqual({ 'Retry-After': '60' });
    });

    it('takes the delay from a Retry-After header, whatever its case, instead of the default', () => {
        const err = new HttpError(429, { headers: { 'retry-after': '3600', 'X-A': 'b' } });
        expect(err.getHeaders()).toEqual({ 'X-A': 'b', 'Retry-After': '3600' });
        expect(createResponseKit().error(err).retry_after).toBe(3600);
        expect(new HttpError(429, { headers: { 'Retry-After': '7.5' } }).retryAfter).toBe(8);
        expect(new HttpError(429, { headers: { 'Retry-After': 'about 5' } }).retryAfter).toBe(60); // to Date, the 1st of May 2001

        const date = 'Thu, 31 Dec 2026 00:00:00 GMT';
        expect(new HttpError(503, { headers: { 'Retry-After': date } }).getHeaders()).toEqual({ 'Retry-After': date });
        expect(new HttpError(429, { retryAfter: 5, headers: { 'retry-after': '3600' } }).getHeaders()).toEqual({ 'Retry-After': '5' });
    });

    it('refuses a Date that has no HTTP-date, and ignores later changes to the caller\'s own', () => {
        expect(() => new HttpError(503, { retryAfter: new Date('+010000-01-01T00:00:00Z') })).toThrow(RangeError);
        const date = new Date('2026-12-31T00:00:00Z');
        const err = new HttpError(503, { retryAfter: date });
        date.setTime(NaN);
        expect(err.getHeaders()['Retry-After']).toBe('Thu, 31 Dec 2026 00:00:00 GMT');
    });

    it('accepts a Date and serializes it as an HTTP-date in the header only', () => {
        const when = new Date('2026-01-01T00:00:00.000Z');
        const err = new HttpError(503, { retryAfter: when });
        expect(err.getHeaders()['Retry-After']).toBe(when.toUTCString());
        const kit = createResponseKit({ includeTimestamp: false });
        // A Date retryAfter is not a valid body value: it must not appear as retry_after.
        expect((kit.error(err) as { retry_after?: unknown }).retry_after).toBeUndefined();
    });

    it('rejects an invalid Date', () => {
        expect(() => new HttpError(503, { retryAfter: new Date('nope') })).toThrow(RangeError);
    });
});

describe('CRLF header injection (M4)', () => {
    it('rejects CR/LF/NUL in header values at construction', () => {
        expect(() => new HttpError(401, { headers: { 'X-A': 'a\r\nX-Injected: 1' } })).toThrow(TypeError);
        expect(() => new HttpError(401, { headers: { 'X-A': 'a\nb' } })).toThrow(TypeError);
        expect(() => new HttpError(401, { headers: { 'X-A': 'a\0b' } })).toThrow(TypeError);
    });

    it('rejects CR/LF in header names', () => {
        expect(() => new HttpError(401, { headers: { 'X-A\r\nEvil': 'v' } })).toThrow(TypeError);
    });

    it('accepts normal headers', () => {
        expect(new HttpError(401, { headers: { 'WWW-Authenticate': 'Bearer realm="api"' } }).getHeaders()['WWW-Authenticate'])
            .toBe('Bearer realm="api"');
    });

    it('a defensive copy blocks CRLF injection via post-construction mutation', () => {
        const headers = { 'X-A': 'safe' };
        const err = new HttpError(401, { headers });
        headers['X-A'] = 'evil\r\nX-Injected: 1'; // mutate the caller's object afterwards
        expect(err.getHeaders()['X-A']).toBe('safe');
    });

    it('coerces header values to immutable strings (closes value-toString TOCTOU)', () => {
        let reads = 0;
        const evil = { toString() { reads++; return reads <= 1 ? 'safe' : 'evil\r\nX-Injected: 1'; } };
        const err = new HttpError(401, { headers: { 'X-A': evil as unknown as string } });
        expect(err.getHeaders()['X-A']).toBe('safe'); // stored primitive, not the mutating object
        expect(typeof err.headers!['X-A']).toBe('string');
    });

    it('rejects a header value whose coercion contains CRLF', () => {
        const evil = { toString() { return 'evil\r\nX-Injected: 1'; } };
        expect(() => new HttpError(401, { headers: { 'X-A': evil as unknown as string } })).toThrow(TypeError);
    });
});

describe('Pagination normalization (M2)', () => {
    const kit = createResponseKit({ includeTimestamp: false });

    it('clamps negative/zero/non-integer page, limit and total uniformly', () => {
        const res = kit.paginated([], { page: -5, limit: 0, total: -10 });
        const p = (res.metadata as { pagination: Record<string, number> }).pagination;
        expect(p.page).toBe(1);
        expect(p.limit).toBe(1);
        expect(p.total).toBe(0);
        expect(p.total_pages).toBe(0);
        expect(p.has_prev).toBe(false);
        expect(p.has_next).toBe(false);
    });

    it('never emits a negative page with has_prev false (the audit case)', () => {
        const res = kit.paginated([], { page: -5, limit: 20, total: 100 });
        const p = (res.metadata as { pagination: Record<string, number | boolean> }).pagination;
        expect(p.page).toBe(1);
        expect(p.has_prev).toBe(false);
    });

    it('floors non-integer inputs', () => {
        const res = kit.paginated([], { page: 2.9, limit: 3.9, total: 10.9 });
        const p = (res.metadata as { pagination: Record<string, number> }).pagination;
        expect(p.page).toBe(2);
        expect(p.limit).toBe(3);
        expect(p.total).toBe(10);
    });

    it('keeps the value of numeric strings (COUNT(*) in node-postgres) and BigInt', () => {
        const pagination = (input: object) => kit.paginated([], input as never).metadata!.pagination;
        const expected = { page: 3, limit: 20, total: 105, total_pages: 6, has_next: true, has_prev: true };
        expect(pagination({ page: '3', limit: '20', total: '105' })).toEqual(expected);
        expect(pagination({ page: 3n, limit: 20n, total: 105n })).toEqual(expected);
        expect(pagination({ page: 3, limit: 20, total: 105, totalPages: null })).toEqual(expected); // computed, not 0
    });

    it('clamps what is not a number at all, such as a hostile query string, without throwing', () => {
        const hostile = { toString: 'x' }; // `?page[toString]=x` in Express 4
        const res = kit.paginated([], { page: hostile, limit: 'abc', total: '' } as never);
        expect(res.metadata!.pagination).toMatchObject({ page: 1, limit: 1, total: 0 });
    });

    it('handles values beyond MAX_SAFE_INTEGER without producing NaN', () => {
        const res = kit.paginated([], { page: 1, limit: Number.MAX_SAFE_INTEGER, total: Number.MAX_SAFE_INTEGER });
        const p = (res.metadata as { pagination: Record<string, number> }).pagination;
        expect(Number.isFinite(p.total_pages)).toBe(true);
    });
});

describe('Throwing user hooks are contained (M7)', () => {
    it('a throwing messageResolver falls back and preserves the status', () => {
        const onHookError = vi.fn();
        const kit = createResponseKit({
            includeTimestamp: false,
            messageResolver: () => { throw new Error('resolver boom'); },
            onHookError,
        });
        const res = kit.error(HttpError.notFound('User missing'));
        expect(res.status_code).toBe(404);
        expect(res.error.message).toBe('User missing');
        expect(onHookError).toHaveBeenCalledWith('messageResolver', expect.any(Error));
    });

    it('a throwing metadataSanitizer fails closed (metadata omitted)', () => {
        const kit = createResponseKit({
            includeTimestamp: false,
            metadataSanitizer: () => { throw new Error('sanitizer boom'); },
        });
        const res = kit.error(HttpError.badRequest('bad', { secret: 'x' }));
        expect(res.status_code).toBe(400);
        expect(res.metadata).toBeUndefined();
    });

    it('a throwing responseTransformer falls back to the untransformed response', () => {
        const kit = createResponseKit({
            includeTimestamp: false,
            responseTransformer: () => { throw new Error('transformer boom'); },
        });
        const res = kit.ok({ id: 1 });
        expect(res.success).toBe(true);
        expect(res.data).toEqual({ id: 1 });
    });

    it('a transformer that mutates in place then throws does not corrupt the fallback (incl. nested)', () => {
        const kit = createResponseKit({
            includeTimestamp: false,
            responseTransformer: (r) => {
                r.injected = 'LEAK';
                delete r.status_code;
                // nested mutation of the sanitized error object (the dangerous case)
                (r.error as Record<string, unknown>).message = 'INTERNAL SECRET leaked';
                throw new Error('transformer boom');
            },
        });
        const res = kit.error(HttpError.internalServerError('db password'));
        expect(res.status_code).toBe(500); // top-level core field preserved
        expect(res.injected).toBeUndefined(); // no leaked field
        // nested error.message must remain the sanitized fallback, not the leaked value
        expect(res.error.message).toBe('An unexpected error occurred on the server.');
    });

    it('protects the nested error even when the response holds a function', () => {
        const kit = createResponseKit({
            includeTimestamp: false,
            responseTransformer: (r) => {
                (r.error as Record<string, unknown>).message = 'LEAKED SECRET';
                throw new Error('transformer boom');
            },
        });
        const res = kit.error(HttpError.internalServerError('db pw'), {
            additionalFields: { debugFn: (() => 42) as unknown as string },
        });
        expect(res.status_code).toBe(500);
        expect(res.error.message).toBe('An unexpected error occurred on the server.');
    });

    it('protects nested success data that holds a function', () => {
        const kit = createResponseKit({
            includeTimestamp: false,
            responseTransformer: (r) => {
                const data = r.data as Record<string, unknown>;
                data.keep = 'CORRUPTED';
                data.secret = 'LEAK';
                throw new Error('transformer boom');
            },
        });
        const res = kit.success({ data: { keep: 'ORIGINAL', fn: () => 42 } });
        const data = res.data as Record<string, unknown>;
        expect(data.keep).toBe('ORIGINAL');
        expect(data.secret).toBeUndefined();
    });

    it('a throwing requestIdProvider is swallowed', () => {
        const kit = createResponseKit({
            includeTimestamp: false,
            requestIdProvider: () => { throw new Error('provider boom'); },
        });
        expect(kit.ok({ id: 1 }).request_id).toBeUndefined();
    });
});
