import { describe, it, expect } from 'vitest';
import { HttpError } from '../src/errors/HttpError';
import { createResponseKit } from '../src/kit';
import { toProblem, isProblemDetails, PROBLEM_CONTENT_TYPE } from '../src/responses/problem';

describe('RFC 9457 Problem Details', () => {
    it('exports the correct media type', () => {
        expect(PROBLEM_CONTENT_TYPE).toBe('application/problem+json');
    });

    it('should produce a minimal compliant problem object', () => {
        const problem = HttpError.notFound('User not found').toProblemDetails();
        expect(problem).toMatchObject({
            type: 'about:blank',
            title: 'Not Found',
            status: 404,
            detail: 'User not found',
        });
    });

    it('should build type URI from typeBase (trailing slash tolerant)', () => {
        const p1 = HttpError.notFound().toProblemDetails({ typeBase: 'https://err.io' });
        const p2 = HttpError.notFound().toProblemDetails({ typeBase: 'https://err.io/' });
        expect(p1.type).toBe('https://err.io/not_found');
        expect(p2.type).toBe('https://err.io/not_found');
    });

    it('should sanitize non-exposable messages', () => {
        const problem = HttpError.fromError(new Error('secret db string')).toProblemDetails();
        expect(problem.detail).toBe('An unexpected error occurred on the server.');
        expect(JSON.stringify(problem)).not.toContain('secret db string');
    });

    it('should carry extensions, code, errors and request_id', () => {
        const err = HttpError.validation([{ field: 'a', message: 'bad' }]);
        const problem = err.toProblemDetails({
            requestId: 'req-9',
            extensions: { balance: 30 },
        });
        expect(problem.code).toBe('VALIDATION_FAILED');
        expect(problem.errors).toHaveLength(1);
        expect(problem.request_id).toBe('req-9');
        expect(problem.balance).toBe(30);
    });

    it('what a call says wins over the error, and over the kit', () => {
        const err = new HttpError(404, { message: 'No user 42', instance: '/error' });
        expect(err.toProblemDetails()).toMatchObject({ detail: 'No user 42', instance: '/error' });
        expect(err.toProblemDetails({ expose: false, instance: '/call' })).toMatchObject({ detail: err.details, instance: '/call' });
        const kit = createResponseKit({ problemTypeBase: 'https://kit.io' });
        expect(kit.problem(err, { typeBase: 'https://call.io' }).type).toBe('https://call.io/not_found');
    });

    it('extensions must not override reserved members', () => {
        const problem = new HttpError(404, { extensions: { status: 200 } }).toProblemDetails({ extensions: { title: 'x' } });
        expect(problem).toMatchObject({ status: 404, title: 'Not Found' });
    });

    it('extensions may be called like a member of every object', () => {
        expect(HttpError.notFound().toProblemDetails({ extensions: { constructor: 'ACME' } }).constructor).toBe('ACME');
        const problem = new HttpError(409, { extensions: JSON.parse('{"__proto__":{"code":"FORGED"}}') }).toProblemDetails();
        expect(problem.code).toBeUndefined();
        expect(Object.getPrototypeOf(problem)).toBe(Object.prototype);
    });

    describe('a type and extensions of its own (the example of RFC 9457)', () => {
        const typeBase = 'https://example.com/probs';
        const outOfCredit = new HttpError(403, {
            message: 'Your balance is 30, but that costs 50.',
            type: 'out-of-credit',
            title: 'You do not have enough credit.',
            extensions: { balance: 30, accounts: ['/account/1'] },
        });

        it('a name is joined to the base, and identifies nothing without one', () => {
            expect(outOfCredit.toProblemDetails({ typeBase })).toEqual({
                type: 'https://example.com/probs/out-of-credit',
                title: 'You do not have enough credit.',
                status: 403,
                detail: 'Your balance is 30, but that costs 50.',
                balance: 30,
                accounts: ['/account/1'],
            });
            expect(outOfCredit.toProblemDetails()).toMatchObject({ type: 'about:blank', title: 'Forbidden' });
            expect(new HttpError(403, { type: 'billing/no-credit' }).toProblemDetails({ typeBase }).type).toBe(`${typeBase}/billing/no-credit`);
        });

        it.each(['https://other.io/p', 'urn:problem:x', '/probs/x'])('the URI %s is sent as it is', (type) => {
            expect(new HttpError(403, { type }).toProblemDetails({ typeBase }).type).toBe(type);
            expect(new HttpError(403, { type }).toProblemDetails().type).toBe(type);
        });

        it('without one, a title says nothing: that of the status is sent', () => {
            expect(new HttpError(403, { title: 'Mine' }).toProblemDetails({ typeBase }).title).toBe('Forbidden');
            expect(new HttpError(403, { type: 'mine' }).toProblemDetails({ typeBase }).title).toBe('Forbidden');
        });

        it('those of one response are added to those of the error, and win', () => {
            const problem = outOfCredit.toProblemDetails({ extensions: { balance: 31, help: '/topup' } });
            expect(problem).toMatchObject({ balance: 31, help: '/topup', accounts: ['/account/1'] });
        });

        it('a hidden error keeps its extensions to itself', () => {
            const hidden = new HttpError(502, { extensions: { shard: 'secret' } });
            expect(hidden.toProblemDetails()).not.toHaveProperty('shard');
            expect(createResponseKit().error(hidden).metadata).toBeUndefined();
        });

        it('an ORM entity given as extensions sends what its toJSON() shows, in both formats', () => {
            class User { id = 1; passwordHash = 'secret'; toJSON() { return { id: this.id }; } }
            const extensions = new User() as never;
            const err = new HttpError(409, { extensions });
            for (const body of [
                err.toProblemDetails(), HttpError.conflict().toProblemDetails({ extensions }),
                createResponseKit().problem(err), createResponseKit().error(err).metadata,
            ]) {
                expect(body).toMatchObject({ id: 1 });
                expect(body).not.toHaveProperty('passwordHash');
            }
        });

        it('the standard envelope shows them inside metadata, and keeps the type of the status', () => {
            const err = new HttpError(403, { type: 'out-of-credit', title: 'Mine', extensions: { balance: 30, a: 1 }, metadata: { a: 2 } });
            const body = createResponseKit({ problemTypeBase: typeBase }).error(err);
            expect(body.metadata).toEqual({ balance: 30, a: 2 });
            expect(body.error).toMatchObject({ type: 'forbidden', title: 'Forbidden' });
        });
    });

    it('toProblem() should accept any error type', () => {
        const problem = toProblem('boom');
        expect(problem.status).toBe(500);
        expect(isProblemDetails(problem)).toBe(true);
        for (const missing of ['type', 'title', 'status']) expect(isProblemDetails({ ...problem, [missing]: undefined }), missing).toBe(false);
        for (const other of [null, undefined, 'text', []]) expect(isProblemDetails(other)).toBe(false);
    });
});
