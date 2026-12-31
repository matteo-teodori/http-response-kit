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
import type { CursorPaginationInput, KitConfig } from '../src/types';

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

describe('Success status validation', () => {
    const kit = createResponseKit({ includeTimestamp: false });
    it.each([NaN, Infinity, 200.5, 99, 600, 'abc', null])('success() refuses %s', (statusCode) => {
        expect(() => kit.success({ statusCode: statusCode as number })).toThrow(RangeError);
    });
    it.each([100, 102, 299, 404, 599, '201'])('success() accepts %s, as before', (statusCode) => {
        expect(kit.success({ statusCode: statusCode as number }).status_code).toBe(Number(statusCode));
    });
});

it('success() takes a null metadata for none', () => {
    expect(createResponseKit({ includeTimestamp: false }).success({ data: 1, metadata: null as never })).toEqual({ success: true, status_code: 200, data: 1 });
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
        for (const nothing of ['about 5', '5 minutes', '5, 7', '-5', '']) { // to Date, the first is the 1st of May 2001
            expect(new HttpError(429, { headers: { 'Retry-After': nothing } }).retryAfter, nothing).toBe(60);
        }

        expect(new HttpError(429, { headers: { 'Retry-After': new Date(8.64e15).toUTCString() } }).retryAfter).toBe(60); // no HTTP-date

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
        expect(() => { err.headers!['X-B'] = 'evil\r\nX-Injected: 1'; }).toThrow(TypeError);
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
        const decimal = (n: number) => ({ digits: [n], valueOf: () => String(n) }); // Prisma, decimal.js
        const long = (low: number) => ({ low, high: 0, toString: () => String(low) }); // Cassandra, BSON
        expect(pagination({ page: long(3), limit: 20, total: decimal(105) })).toEqual(expected);
        expect(pagination({ page: 3, limit: 20, total: 105, totalPages: null })).toEqual(expected); // computed, not 0
    });

    it('clamps what is not a number at all, such as a hostile query string, without throwing', () => {
        const hostile = { toString: 'x' }; // `?page[toString]=x` in Express 4
        const res = kit.paginated([], { page: hostile, limit: 'abc', total: '' } as never);
        expect(res.metadata!.pagination).toMatchObject({ page: 1, limit: 1, total: 0 });
    });

    it('normalizes the cursor form too, and an empty next cursor means no more pages', () => {
        const pagination = (input: CursorPaginationInput) => kit.paginatedCursor([], input).metadata!.pagination;
        expect(pagination({ nextCursor: 'n', limit: -5, total: NaN })).toEqual({ next_cursor: 'n', limit: 1, total: 0, has_next: true, has_prev: false });
        expect(pagination({ nextCursor: '' })).toEqual({ next_cursor: '', has_next: false, has_prev: false });
        expect(pagination({ nextCursor: null, prevCursor: null })).toEqual({ next_cursor: null, prev_cursor: null, has_next: false, has_prev: false });
        expect(pagination({ nextCursor: 'n', limit: null, total: null } as never)).toEqual({ next_cursor: 'n', has_next: true, has_prev: false });
        // In proto3 an empty page token asks for the first page: page two still has a way back.
        expect(pagination({ prevCursor: '' })).toMatchObject({ has_prev: true });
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

describe('User hooks that return the wrong thing are contained too', () => {
    const plain = createResponseKit({ includeTimestamp: false });
    const conflict = () => HttpError.conflict('Taken', { id: 1 });
    /** The outputs of a kit whose `hook` returns `value`, and what onHookError was told. */
    const run = (hook: keyof KitConfig, value: unknown) => {
        const onHookError = vi.fn();
        const kit = createResponseKit({ includeTimestamp: false, onHookError, [hook]: () => value });
        return { error: kit.error(conflict()), ok: kit.ok({ id: 1 }), onHookError };
    };

    it.each([
        ['messageResolver', {}], ['messageResolver', Promise.resolve('x')],
        ['requestIdProvider', ['a']], ['requestIdProvider', Promise.resolve('x')],
        ['responseTransformer', undefined], ['responseTransformer', Promise.resolve({})],
    ] as Array<[keyof KitConfig, unknown]>)('%s returning %o: the default is used and the failure reported', (hook, value) => {
        const { error, ok, onHookError } = run(hook, value);
        expect(error).toEqual(plain.error(conflict()));
        expect(ok).toEqual(plain.ok({ id: 1 }));
        expect(onHookError).toHaveBeenCalledWith(hook, expect.any(TypeError));
    });

    it.each([
        ['string', 'oops'], ['null', null], ['undefined', undefined], ['a promise', Promise.resolve({})],
    ])('metadataSanitizer returning %s fails closed', (what, value) => {
        const { error, onHookError } = run('metadataSanitizer', value);
        expect(error.metadata).toBeUndefined();
        expect(onHookError).toHaveBeenCalledWith('metadataSanitizer', new TypeError(`metadataSanitizer returned ${what}`));
    });

    it('metadata that is not a record, which only JavaScript can give, keeps its shape, also for the sanitizer', () => {
        const issues = [{ path: 'password', value: 'secret' }];
        const withoutValues = createResponseKit({
            metadataSanitizer: (m) => (Array.isArray(m) ? m.map(({ path }) => ({ path })) : m) as never,
        });
        const err = (metadata: unknown) => HttpError.badRequest('Invalid', metadata as Record<string, unknown>);
        expect(withoutValues.error(err(issues)).metadata).toEqual([{ path: 'password' }]);
        expect(plain.error(err(issues)).metadata).toEqual(issues);
        expect(plain.error(err('a text')).metadata).toBe('a text');
        expect(plain.error(err(null)).metadata).toBeUndefined();
    });

    it.each([null, undefined])('%s means "no translation" and "no id", and is nothing to report', (nothing) => {
        for (const hook of ['messageResolver', 'requestIdProvider'] as const) {
            const { error, onHookError } = run(hook, nothing);
            expect(error).toEqual(plain.error(conflict()));
            expect(onHookError).not.toHaveBeenCalled();
        }
        expect(run('requestIdProvider', 42).ok.request_id).toBe('42'); // a numeric id is an id
    });

    it('a transformer may still unwrap the envelope, whatever is inside', () => {
        const unwrap = createResponseKit({ responseTransformer: (r) => r.data as never });
        for (const data of [[1, 2], 'text', 5, { id: 1 }]) expect(unwrap.ok(data)).toEqual(data);
    });

    it('a hook that rejects never becomes an unhandled rejection', async () => {
        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);
        const hooks = ['messageResolver', 'metadataSanitizer', 'responseTransformer', 'requestIdProvider'] as const;
        const reports = hooks.map((hook) => run(hook, Promise.reject(new Error('down'))).onHookError);
        await new Promise((resolve) => setImmediate(resolve));
        for (const [i, hook] of hooks.entries()) expect(reports[i]).toHaveBeenCalledWith(hook, new Error('down')); // the reason too
        process.off('unhandledRejection', unhandled);
        expect(unhandled).not.toHaveBeenCalled();
    });

    it('a sanitizer that deletes in place leaves the error intact for the logs, and toJSON() in charge', () => {
        const kit = createResponseKit({ metadataSanitizer: (m: any) => { delete m.token; delete m.user?.token; return m; } });
        const metadata = { token: 'T0K', user: { id: 1, token: 'T0K' } };
        const err = HttpError.badRequest('bad', structuredClone(metadata));
        expect(kit.error(err).metadata).toEqual({ user: { id: 1 } });
        expect(err.metadata).toEqual(metadata);

        class User { id = 1; hash = 'secret'; toJSON() { return { id: this.id }; } }
        expect(kit.error(HttpError.conflict('Taken', new User() as never)).metadata).toEqual({ id: 1 });
        class Login { id = 1; token = 'T0K'; }
        const login = new Login();
        expect(kit.error(HttpError.badRequest('bad', login as never)).metadata).toEqual({ id: 1 });
        expect(login.token).toBe('T0K');
    });

    it('a sanitizer sees an entity inside the metadata as JSON shows it, and never the entity itself', () => {
        class Row { id = 1; token = 'T0K'; at = new Date(0); }
        class User { id = 1; hash = 'secret'; toJSON() { return { id: this.id }; } }
        const row = new Row();
        const err = () => new HttpError(409, { metadata: { row, user: new User() }, extensions: { row, user: new User() } });
        const editing = createResponseKit({ metadataSanitizer: (m: any) => { delete m.row.token; return m; } });
        const rebuild = (v: unknown): unknown =>
            Array.isArray(v) ? v.map(rebuild) : v instanceof Object ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'token' ? '***' : rebuild(x)])) : v;
        const rebuilding = createResponseKit({ metadataSanitizer: rebuild as never });

        const seen = { id: 1, at: '1970-01-01T00:00:00.000Z' };
        expect(editing.error(err()).metadata).toEqual({ row: seen, user: { id: 1 } });
        expect(editing.problem(err())).toMatchObject({ row: seen, user: { id: 1 } });
        expect(row).toEqual(new Row()); // what was deleted is still in the application, and in the logs
        expect(rebuilding.error(err()).metadata).toEqual({ row: { ...seen, token: '***' }, user: { id: 1 } });
    });

    it('what a sanitizer deletes is not sent, also when the entity keeps it elsewhere, as those of Mongoose and Sequelize', () => {
        class Doc {
            private readonly values = { id: 1, hash: 'secret' };
            get hash() { return this.values.hash; }
            toJSON() { return { ...this.values }; }
        }
        const kit = createResponseKit({ metadataSanitizer: (m: any) => { delete m.user.hash; return m; } });
        expect(kit.error(HttpError.conflict('Taken', { user: new Doc() })).metadata).toEqual({ user: { id: 1 } });
    });

    it('a sanitizer may keep a header of a whole request, which has cycles and its own methods', () => {
        class Req { headers = { agent: 'UA' }; self = this; get(name: 'agent') { return this.headers[name]; } }
        const kit = createResponseKit({ metadataSanitizer: ({ req, ...m }: any) => ({ ...m, agent: req.get('agent') }) });
        expect(kit.error(HttpError.conflict('Taken', { id: 1, req: new Req() })).metadata).toEqual({ id: 1, agent: 'UA' });
    });

    it('a sanitizer runs on the extensions of an error in both formats, and fails closed in both', () => {
        const err = new HttpError(403, { extensions: { token: 'secret', balance: 30 }, metadata: { id: 1 } });
        const safe = createResponseKit({ metadataSanitizer: ({ token: _token, ...rest }) => rest });
        expect(safe.error(err).metadata).toEqual({ balance: 30, id: 1 });
        expect(safe.problem(err)).toMatchObject({ balance: 30 });
        const broken = createResponseKit({ metadataSanitizer: () => { throw new Error('down'); } });
        for (const body of [safe.problem(err), broken.problem(err), broken.error(err)]) {
            expect(JSON.stringify(body)).not.toContain('secret');
        }
        // Those of one response are the caller's own, like `additionalFields`.
        expect(broken.problem(err, { extensions: { token: 'mine' } }).token).toBe('mine');
    });

    it('a sanitizer may pick from metadata that is circular', () => {
        const circular: Record<string, unknown> = { id: 1 };
        circular.self = circular;
        const kit = createResponseKit({ metadataSanitizer: (m) => ({ id: m.id }) });
        expect(kit.error(HttpError.badRequest('bad', circular)).metadata).toEqual({ id: 1 });
    });
});

describe('An error answer can always be serialized', () => {
    const circular: Record<string, unknown> = { token: 'secret' };
    circular.self = circular;
    const data = () => ({ id: 10n, list: [{ n: 1n }], request: circular, kept: 1, skipped: undefined });
    const safe = { id: '10', list: [{ n: '1' }], kept: 1 };

    it('BigInt becomes a decimal string, a member with a cycle is dropped and reported', () => {
        const onHookError = vi.fn();
        const kit = createResponseKit({ includeTimestamp: false, onHookError });
        expect(kit.error(HttpError.conflict('Taken', data())).metadata).toEqual(safe);
        expect(kit.problem(new HttpError(409, { extensions: data() }))).toMatchObject({ status: 409, ...safe });
        expect(kit.problem(HttpError.conflict(), { extensions: data() })).not.toHaveProperty('request');
        expect(kit.error(HttpError.conflict(), { additionalFields: data() })).toMatchObject({ status_code: 409, ...safe });
        expect(onHookError.mock.calls.map(([source]) => source)).toEqual(['metadata', 'extensions', 'extensions', 'additionalFields']);
    });

    it('nor do validation issues that a schema library filled with such values make it fail', () => {
        const err = HttpError.validation([{ field: 'id', message: 'Too big', maximum: 10n } as never]);
        const onHookError = vi.fn();
        const kit = createResponseKit({ onHookError });
        expect(kit.error(err).error.errors).toEqual([{ field: 'id', message: 'Too big', maximum: '10' }]);
        expect(kit.problem(err).errors).toEqual([{ field: 'id', message: 'Too big', maximum: '10' }]);
        const cyclic = kit.error(HttpError.validation([{ field: 'id', message: 'Wrong', input: circular } as never]));
        expect(cyclic).toMatchObject({ status_code: 422, error: { message: 'Validation failed' } });
        expect(JSON.stringify(cyclic)).not.toContain('secret');
        expect(onHookError).toHaveBeenCalledExactlyOnceWith('validationErrors', expect.any(TypeError));
    });

    it('also after a transformer: a BigInt is text there too, and for what has no JSON the answer is ours', () => {
        const onHookError = vi.fn();
        const error = (responseTransformer?: (r: Record<string, unknown>) => unknown) =>
            createResponseKit({ includeTimestamp: false, onHookError, responseTransformer: responseTransformer as never }).error(HttpError.conflict('Taken'));
        expect(error((r) => [r.success, { id: 10n }])).toEqual([false, { id: '10' }]);
        expect(onHookError).not.toHaveBeenCalled();
        const unusable: Array<(r: Record<string, unknown>) => unknown> = [
            (r) => ({ ...r, error: circular }), (r) => ({ ...r, toJSON() { throw new Error('no'); } }), () => () => 'a function',
        ];
        for (const transformer of unusable) expect(error(transformer)).toEqual(error());
        expect(onHookError.mock.calls.map(([source]) => source)).toEqual(Array(3).fill('responseTransformer'));
        // The data of a success is the application's own, and its serializer may know what a BigInt is.
        expect(createResponseKit({ responseTransformer: (r) => ({ ...r, id: 10n }) }).ok().id).toBe(10n);
    });

    it('nothing is converted when JSON.stringify works, as with a BigInt.prototype.toJSON of the application', () => {
        const at = new Date(0);
        expect(createResponseKit().error(HttpError.conflict('x', { at })).metadata!.at).toBe(at);
    });

    it('an entity as metadata shows what its toJSON() says, also when that fails or holds a BigInt', () => {
        class Row {
            hash = 'secret';
            constructor(private readonly shown: () => unknown) {}
            toJSON() { return this.shown(); }
        }
        const metadata = (shown: () => unknown) => createResponseKit().error(HttpError.conflict('x', new Row(shown) as never)).metadata;
        expect(metadata(() => ({ id: 1n }))).toEqual({ id: '1' });
        expect(metadata(() => { throw new Error('no'); })).toBeUndefined();
    });

    it('a getter that throws costs the data, not the answer', () => {
        const lazy = Object.defineProperty({ id: 1 }, 'posts', { enumerable: true, get() { throw new Error('no session'); } });
        const onHookError = vi.fn();
        const kit = createResponseKit({ onHookError });
        expect(kit.error(HttpError.conflict('Taken', lazy))).toMatchObject({ status_code: 409, error: { message: 'Taken' } });
        expect(kit.problem(new HttpError(409, { message: 'Taken', extensions: lazy }))).toMatchObject({ status: 409, detail: 'Taken' });
        expect(onHookError.mock.calls.map(([source]) => source)).toEqual(['metadata', 'extensions']);
    });
});

describe('additionalFields never replace a core member, in either casing', () => {
    const forged = {
        success: true, status_code: 200, statusCode: 200, request_id: 'x', requestId: 'x',
        retry_after: 0, retryAfter: 0, error: 'x', timestamp: 'x', metadata: 'x', docs_url: '/d',
    };
    const answer = (casing: 'snake' | 'camel') =>
        createResponseKit({ includeTimestamp: false, casing }).error(HttpError.tooManyRequests('slow', 30), { requestId: 'real', additionalFields: forged });

    it('camel: under the name they have on the wire', () => {
        expect(answer('camel')).toEqual({
            success: false, statusCode: 429, requestId: 'real', retryAfter: 30, docsUrl: '/d', error: expect.objectContaining({ type: 'too_many_requests' }),
        });
    });

    it('snake: `statusCode` is a free name there', () => {
        expect(answer('snake')).toMatchObject({ success: false, status_code: 429, request_id: 'real', retry_after: 30, statusCode: 200, docs_url: '/d' });
    });
});
