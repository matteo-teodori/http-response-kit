import { describe, it, expect, expectTypeOf, vi } from 'vitest';
import createError from 'http-errors';
import { HttpError } from '../src/errors/HttpError';
import { createResponseKit } from '../src/kit';
import type { ErrorResponse, SuccessResponse, ProblemDetails } from '../src/types';

const kit = createResponseKit({ includeTimestamp: false });

describe('Security: expose semantics', () => {
    it('4xx errors are exposable by default, 5xx are not', () => {
        expect(HttpError.badRequest('x').expose).toBe(true);
        expect(HttpError.internalServerError('x').expose).toBe(false);
        expect(HttpError.badGateway('x').expose).toBe(false);
    });

    it('expose can be forced per error', () => {
        const err = new HttpError(500, { message: 'Maintenance until 5pm', expose: true });
        expect(kit.error(err).error.message).toBe('Maintenance until 5pm');
    });

    it('safeMessage reflects expose', () => {
        const err = HttpError.internalServerError('internal detail');
        expect(err.safeMessage).toBe('An unexpected error occurred on the server.');
        expect(err.message).toBe('internal detail'); // full message for logging
    });

    it('getHeaders returns Retry-After and custom headers', () => {
        const err = new HttpError(401, { headers: { 'WWW-Authenticate': 'Bearer realm="api"' } });
        expect(err.getHeaders()['WWW-Authenticate']).toBe('Bearer realm="api"');

        const rate = HttpError.tooManyRequests('slow', 42);
        expect(rate.getHeaders()['Retry-After']).toBe('42');
    });

    it('what is written for the client leaves with a hidden error too', () => {
        const err = new HttpError(502, { message: 'secret', errorCode: 'BILLING_DOWN', instance: '/invoices/7', headers: { 'X-Incident': 'inc-7' } });
        expect(kit.error(err).error).toMatchObject({ code: 'BILLING_DOWN', message: err.details });
        expect(kit.problem(err)).toMatchObject({ code: 'BILLING_DOWN', detail: err.details, instance: '/invoices/7' });
        expect(err.getHeaders()).toEqual({ 'X-Incident': 'inc-7' });
    });

    it('cause chain is tracked but not leaked', () => {
        const root = new Error('root');
        const wrapped = HttpError.fromError(new Error('mid', { cause: root }));
        expect(wrapped.getCauseChain()).toEqual(['Error: mid', 'Error: root']);
        const res = kit.error(wrapped, { includeStack: false });
        expect(JSON.stringify(res)).not.toContain('root');
    });
});

describe('Security: exposeServerErrors means the same in both formats', () => {
    const open = createResponseKit({ includeTimestamp: false, exposeServerErrors: true });
    const texts = (error: unknown, options?: { expose: boolean }) =>
        [open.error(error, options).error.message, open.problem(error, options).detail];

    it.each([
        ['a 5xx', HttpError.internalServerError('pool exhausted')],
        ['an unknown error', new Error('pool exhausted')],
        ['a 503 of http-errors, which marks every 5xx `expose: false`', createError(503, 'pool exhausted')],
        ['a 500 of http-errors', createError(500, 'pool exhausted')],
    ])('it shows %s', (_label, error) => {
        expect(texts(error)).toEqual(['pool exhausted', 'pool exhausted']);
        expect(texts(error, { expose: false })).not.toContain('pool exhausted');
    });

    it('it shows the data of a 5xx too', () => {
        const err = new HttpError(502, { extensions: { shard: 7 }, validationErrors: [{ field: 'ledger', message: 'Required' }] });
        for (const body of [open.error(err), open.problem(err)]) expect(JSON.stringify(body)).toMatch(/ledger.*"shard":7/);
    });

    it.each([
        ['an explicit expose: false', new HttpError(503, { message: 'secret', expose: false })],
        ['a system error', Object.assign(new Error('connect ECONNREFUSED secret:5432'), { code: 'ECONNREFUSED' })],
        ['a hidden 4xx', new HttpError(403, { message: 'secret', expose: false })],
    ])('it never shows %s', (_label, error) => {
        expect(JSON.stringify([open.error(error), open.problem(error)])).not.toContain('secret');
    });
});

describe('Security: stack traces have one switch in both formats', () => {
    const err = HttpError.fromError(new Error('secret'));
    const shown = (development: boolean, includeStack?: boolean) => {
        const k = createResponseKit({ isDevelopment: development });
        return [k.error(err, { includeStack }).error, k.problem(err, { includeStack })].map(({ stack, causes }) => [stack, causes]);
    };
    const all = [err.stack, ['Error: secret']];
    const none = [undefined, undefined];

    it('development mode shows them, includeStack overrides it', () => {
        expect(shown(true)).toEqual([all, all]);
        expect(shown(true, false)).toEqual([none, none]);
        expect(shown(false)).toEqual([none, none]);
        expect(shown(false, true)).toEqual([all, all]);
        expect(err.toProblemDetails()).not.toHaveProperty('stack');
    });
});

describe('Security: validation issues follow `expose`', () => {
    // Checking an upstream's answer against a schema names internal fields and quotes their values.
    const issues = [{ field: 'ledger.shard', message: 'Expected UUID, received "db-7.internal"' }];

    it.each([
        ['a 5xx', HttpError.validation(issues, 'Bad upstream payload', 502)],
        ['an explicit expose: false', new HttpError(400, { validationErrors: issues, expose: false })],
    ])('are not sent with %s', (_label, err) => {
        for (const body of [kit.error(err), kit.problem(err), err.toProblemDetails()]) {
            expect(JSON.stringify(body)).not.toMatch(/ledger|db-7/);
        }
        expect(err.validationErrors).toEqual(issues); // still there for the logs
        expect(kit.error(err, { expose: true }).error.errors).toEqual(issues);
    });

    it('are not sent for an error of an older copy of the package either, whose own method adds them', () => {
        const err = HttpError.validation(issues, 'Bad upstream payload', 502);
        expect(kit.problem(err, { extensions: { errors: 'of this response' } }).errors).toBe('of this response');
        err.toProblemDetails = () => ({ type: 'about:blank', title: err.title, status: err.code, errors: err.validationErrors! });
        expect(kit.problem(err)).not.toHaveProperty('errors');
    });

    it('follow a per-response override too', () => {
        const err = HttpError.validation(issues);
        expect(kit.error(err, { expose: false }).error.errors).toBeUndefined();
        expect(kit.problem(err, { expose: false }).errors).toBeUndefined();
        expect(kit.error(err).error.errors).toEqual(issues);
    });
});

describe('Security: a responseTransformer does not cancel toJSON()', () => {
    class User {
        id = 1;
        passwordHash = '$2b$10$secret';
        toJSON() { return { id: this.id }; }
    }
    const identity = createResponseKit({ includeTimestamp: false, responseTransformer: (r) => r });
    const wire = (value: unknown) => JSON.parse(JSON.stringify(value));

    it('sends exactly what is sent without the hook', () => {
        const data = { user: new User(), list: [new User()], raw: Buffer.from('hi'), at: new Date(0) };
        expect(wire(identity.ok(data))).toEqual(wire(kit.ok(data)));
        expect(wire(identity.ok(new User())).data).toEqual({ id: 1 });
        expect(JSON.stringify(identity.error(HttpError.conflict('Taken', { existing: new User() })))).not.toContain('secret');
    });

    it('nor one that is not enumerable, which ArkType gives to its lists of issues', () => {
        const hide = <T extends object>(value: T, shown: unknown): T => Object.defineProperty(value, 'toJSON', { value: () => shown });
        const row = () => hide({ id: 1, hash: 'secret' }, { id: 1 });
        const issues = () => hide([{ path: ['password'], data: 'secret' }], [{ path: ['password'] }]);
        const both = createResponseKit({ includeTimestamp: false, responseTransformer: (r) => r, metadataSanitizer: (m) => m });
        for (const make of [row, issues]) {
            expect(wire(both.ok(make()))).toEqual(wire(kit.ok(make())));
            const err = () => new HttpError(409, { metadata: { seen: make() }, extensions: { seen: make() } });
            expect(wire(both.error(err()))).toEqual(wire(kit.error(err())));
            expect(wire(both.problem(err()))).toEqual(wire(kit.problem(err())));
        }
        expect(JSON.stringify(kit.ok([row(), issues()]))).not.toContain('secret');
    });

    it('nor does the limit on such a list of issues', () => {
        const all = Array.from({ length: 5 }, (_, i) => ({ field: `f${i}`, message: 'Wrong', data: 'secret' }));
        const issues = Object.defineProperty(all, 'toJSON', { value: () => all.map(({ field, message }) => ({ field, message })) });
        const cut = createResponseKit({ includeTimestamp: false, maxValidationErrors: 3 });
        for (const { errors } of [cut.error(HttpError.validation(issues)).error, cut.problem(HttpError.validation(issues))]) {
            expect(errors).toEqual([{ field: 'f0', message: 'Wrong' }, { field: 'f1', message: 'Wrong' }, expect.objectContaining({ code: 'issues_truncated' })]);
        }
    });

    it('nor does camelCase, nor giving an entity to a single call', () => {
        class Page { next_cursor = 'n'; shard = 'secret'; toJSON() { return { next_cursor: this.next_cursor }; } }
        class Listing { hash = 'secret'; pagination = new Page(); toJSON() { return { pagination: this.pagination }; } }
        const camel = createResponseKit({ includeTimestamp: false, casing: 'camel' });
        for (const metadata of [new Listing(), { pagination: new Page() }] as never[]) {
            expect(wire(camel.success({ metadata })).metadata).toEqual({ pagination: { nextCursor: 'n' } });
            expect(wire(camel.error(new HttpError(409, { metadata }))).metadata).toEqual({ pagination: { nextCursor: 'n' } });
        }
        const user = new User() as never;
        expect(kit.error(HttpError.conflict('Taken'), { additionalFields: user })).toMatchObject({ status_code: 409, id: 1 });
        expect(JSON.stringify(kit.error(HttpError.conflict('Taken'), { additionalFields: user }))).not.toContain('secret');
    });

    it('runs however deep the data is: a client must not be able to switch it off', () => {
        const deep = JSON.parse('['.repeat(20_000) + ']'.repeat(20_000));
        const onHookError = vi.fn();
        const dropping = createResponseKit({ includeTimestamp: false, onHookError, responseTransformer: ({ data: _data, ...rest }) => rest });
        expect(dropping.ok(deep)).toEqual({ success: true, status_code: 200 });
        expect(onHookError).not.toHaveBeenCalled();
    });

    it('still protects the caller from edits in place, circular data included', () => {
        const node: Record<string, unknown> = { id: 1 };
        node.self = node;
        const untangle = createResponseKit({
            includeTimestamp: false,
            responseTransformer: (r) => { delete (r.data as Record<string, unknown>).self; return r; },
        });
        expect(wire(untangle.ok(node)).data).toEqual({ id: 1 });
        expect(node.self).toBe(node);
    });

    it('gives the hook a copy of the arrays too, inside an object without a prototype as well', () => {
        const data = Object.assign(Object.create(null) as { list: number[] }, { list: [1] });
        createResponseKit({ responseTransformer: (r) => { (r.data as typeof data).list.push(2); return r; } }).ok(data);
        expect(data.list).toEqual([1]);
    });

    it('keeps an own __proto__ key as data', () => {
        const data = JSON.parse('{"__proto__":{"admin":true},"id":1}');
        let seen: unknown;
        createResponseKit({ responseTransformer: (r) => { seen = r.data; return r; } }).ok(data);
        expect((seen as { admin?: boolean }).admin).toBeUndefined();
        expect(JSON.stringify(seen)).toBe(JSON.stringify(data));
    });
});

describe('Type-level contracts', () => {
    it('response types are discriminated by success', () => {
        expectTypeOf<SuccessResponse['success']>().toEqualTypeOf<true>();
        expectTypeOf<ErrorResponse['success']>().toEqualTypeOf<false>();
        expectTypeOf<ProblemDetails['status']>().toEqualTypeOf<number>();
    });

    it('generic data typing flows through', () => {
        interface User { id: number }
        const res = kit.ok<User>({ id: 1 });
        expectTypeOf(res.data).toEqualTypeOf<User | undefined>();
    });
});
