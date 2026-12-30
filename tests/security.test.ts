import { describe, it, expect, expectTypeOf } from 'vitest';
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

    it('cause chain is tracked but not leaked', () => {
        const root = new Error('root');
        const wrapped = HttpError.fromError(new Error('mid', { cause: root }));
        expect(wrapped.getCauseChain()).toEqual(['Error: mid', 'Error: root']);
        const res = kit.error(wrapped, { includeStack: false });
        expect(JSON.stringify(res)).not.toContain('root');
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
