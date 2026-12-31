import { describe, it, expect } from 'vitest';
import { createErrorCatalog } from '../src/errors/catalog';
import { HttpError } from '../src/errors/HttpError';

describe('createErrorCatalog', () => {
    const Errors = createErrorCatalog({
        USER_NOT_FOUND: { status: 404, message: 'User does not exist' },
        PLAN_LIMIT_REACHED: { status: 402, message: 'Upgrade your plan' },
        GATEWAY_DOWN: { status: 502, message: 'Payment gateway offline' },
        LOUD_FAILURE: { status: 500, message: 'Visible 500', expose: true },
    });

    it('should create factories with stable errorCode', () => {
        const err = Errors.USER_NOT_FOUND();
        expect(HttpError.isHttpError(err)).toBe(true);
        expect(err.code).toBe(404);
        expect(err.errorCode).toBe('USER_NOT_FOUND');
        expect(err.message).toBe('User does not exist');
    });

    it('should allow message override at call site', () => {
        const err = Errors.USER_NOT_FOUND('No user with id 42');
        expect(err.message).toBe('No user with id 42');
        expect(err.errorCode).toBe('USER_NOT_FOUND');
    });

    it('should default expose from status (4xx true, 5xx false)', () => {
        expect(Errors.PLAN_LIMIT_REACHED().expose).toBe(true);
        expect(Errors.GATEWAY_DOWN().expose).toBe(false);
    });

    it('should honor explicit expose in the catalog entry', () => {
        expect(Errors.LOUD_FAILURE().expose).toBe(true);
    });

    it('should give every error its own copy of the metadata and extensions', () => {
        const shared = { docs: '/billing', limits: { seats: 1 } };
        const { QUOTA } = createErrorCatalog({ QUOTA: { status: 402, metadata: shared, extensions: shared } });
        for (const member of ['metadata', 'extensions'] as const) {
            const first = QUOTA()[member]!;
            first.customer = 'alice@example.com';
            (first.limits as { seats: number }).seats = 99;
            expect(QUOTA()[member]).toEqual({ docs: '/billing', limits: { seats: 1 } });
        }
    });

    it('should carry a problem type and extensions, which a call can replace', () => {
        const { OUT_OF_CREDIT } = createErrorCatalog({ OUT_OF_CREDIT: { status: 403, type: 'out-of-credit', title: 'No credit', extensions: { balance: 0 } } });
        const typeBase = 'https://err.io';
        expect(OUT_OF_CREDIT().toProblemDetails({ typeBase })).toMatchObject({ type: 'https://err.io/out-of-credit', title: 'No credit', code: 'OUT_OF_CREDIT', balance: 0 });
        expect(OUT_OF_CREDIT('x', { title: 'None', extensions: { balance: 30 } }).toProblemDetails({ typeBase })).toMatchObject({ title: 'None', detail: 'x', balance: 30 });
    });

    it('should honor a message given in the options', () => {
        expect(Errors.USER_NOT_FOUND(undefined, { message: 'No user 42' }).message).toBe('No user 42');
    });

    it('should refuse an impossible status when the catalog is created, not inside a request', () => {
        expect(() => createErrorCatalog({ TYPO: { status: 4040 } })).toThrow(RangeError);
    });

    it('should take the other options of an error, which win over the entry', () => {
        const { DOWN } = createErrorCatalog({
            DOWN: { status: 503, message: 'entry', expose: true, type: 'entry', title: 'entry', metadata: { from: 'entry' }, extensions: { from: 'entry' } },
        });
        const cause = new Error('refused');
        const options = { expose: false, type: 'call', title: 'call', metadata: { from: 'call' }, extensions: { from: 'call' }, retryAfter: 7, instance: '/x', headers: { 'X-A': '1' }, cause };
        const { type: problemType, title: problemTitle, ...others } = options;
        expect(DOWN('call', options)).toMatchObject({ message: 'call', problemType, problemTitle, ...others });
    });
});
