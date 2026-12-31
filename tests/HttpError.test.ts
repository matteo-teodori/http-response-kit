import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { HttpError } from '../src/errors/HttpError';
import { createResponseKit } from '../src/kit';
import { HttpClientErrorCode, HttpServerErrorCode } from '../src/constants/status-codes';
import { HttpErrorDefinitions } from '../src/constants/error-definitions';
import { HttpSuccessDefinitions, HttpRedirectDefinitions, HttpInfoDefinitions } from '../src/constants/success-definitions';

describe('HttpError', () => {
    describe('constructor & basic behavior', () => {
        it('should correctly instantiate an error with known status code', () => {
            const error = new HttpError(404);
            expect(error.code).toBe(404);
            expect(error.type).toBe('not_found');
            expect(error.title).toBe('Not Found');
            expect(error.message).toBe('The requested resource could not be found.');
            expect(error.name).toBe('HttpError');
        });

        it('should accept custom messages', () => {
            const error = new HttpError(401, { message: 'Custom unauthorized message' });
            expect(error.code).toBe(401);
            expect(error.message).toBe('Custom unauthorized message');
        });

        it('should merge metadata correctly', () => {
            const error = new HttpError(400, { metadata: { field: 'email' } });
            expect(error.metadata).toEqual({ field: 'email' });
        });

        it('should preserve unknown status codes instead of coercing to 500', () => {
            const errorClient = new HttpError(499);
            expect(errorClient.code).toBe(499);
            expect(errorClient.type).toBe('unknown_client_error');
            expect(errorClient.title).toBe('Unknown Client Error');

            const errorServer = new HttpError(599);
            expect(errorServer.code).toBe(599);
            expect(errorServer.type).toBe('unknown_server_error');
            expect(errorServer.title).toBe('Unknown Server Error');
        });

        it('should throw RangeError for codes outside 400-599', () => {
            expect(() => new HttpError(200)).toThrow(RangeError);
            expect(() => new HttpError(0)).toThrow(RangeError);
            expect(() => new HttpError(-1)).toThrow(RangeError);
            expect(() => new HttpError(300)).toThrow(RangeError);
            expect(() => new HttpError(600)).toThrow(RangeError);
        });

        it('should expose details from error definition', () => {
            const error = new HttpError(404);
            expect(error.details).toBe('The requested resource could not be found.');

            const customMsgError = new HttpError(404, { message: 'Custom' });
            expect(customMsgError.message).toBe('Custom');
            expect(customMsgError.details).toBe('The requested resource could not be found.');
        });
    });

    describe('factory methods', () => {
        // Every factory maps to exactly one status code.
        const factories: Array<[() => HttpError, number]> = [
            [() => HttpError.badRequest(), 400],
            [() => HttpError.unauthorized(), 401],
            [() => HttpError.paymentRequired(), 402],
            [() => HttpError.forbidden(), 403],
            [() => HttpError.notFound(), 404],
            [() => HttpError.methodNotAllowed(), 405],
            [() => HttpError.notAcceptable(), 406],
            [() => HttpError.proxyAuthenticationRequired(), 407],
            [() => HttpError.requestTimeout(), 408],
            [() => HttpError.conflict(), 409],
            [() => HttpError.gone(), 410],
            [() => HttpError.lengthRequired(), 411],
            [() => HttpError.preconditionFailed(), 412],
            [() => HttpError.payloadTooLarge(), 413],
            [() => HttpError.uriTooLong(), 414],
            [() => HttpError.unsupportedMediaType(), 415],
            [() => HttpError.rangeNotSatisfiable(), 416],
            [() => HttpError.expectationFailed(), 417],
            [() => HttpError.imATeapot(), 418],
            [() => HttpError.misdirectedRequest(), 421],
            [() => HttpError.unprocessableEntity(), 422],
            [() => HttpError.locked(), 423],
            [() => HttpError.failedDependency(), 424],
            [() => HttpError.tooEarly(), 425],
            [() => HttpError.upgradeRequired(), 426],
            [() => HttpError.preconditionRequired(), 428],
            [() => HttpError.tooManyRequests(), 429],
            [() => HttpError.requestHeaderFieldsTooLarge(), 431],
            [() => HttpError.unavailableForLegalReasons(), 451],
            [() => HttpError.internalServerError(), 500],
            [() => HttpError.notImplemented(), 501],
            [() => HttpError.badGateway(), 502],
            [() => HttpError.serviceUnavailable(), 503],
            [() => HttpError.gatewayTimeout(), 504],
            [() => HttpError.httpVersionNotSupported(), 505],
            [() => HttpError.variantAlsoNegotiates(), 506],
            [() => HttpError.insufficientStorage(), 507],
            [() => HttpError.loopDetected(), 508],
            [() => HttpError.bandwidthLimitExceeded(), 509],
            [() => HttpError.notExtended(), 510],
            [() => HttpError.networkAuthenticationRequired(), 511],
        ];

        it.each(factories)('maps factory #%# to its status code', (make, code) => {
            const err = make();
            expect(err.code).toBe(code);
            expect(HttpError.isHttpError(err)).toBe(true);
            expect(err.expose).toBe(code < 500);
        });

        it('should create correct 400 error', () => {
            const error = HttpError.badRequest('Invalid params');
            expect(error.code).toBe(HttpClientErrorCode.BAD_REQUEST);
            expect(error.message).toBe('Invalid params');
        });

        it('should create correct 500 error', () => {
            const error = HttpError.internalServerError('Something failed');
            expect(error.code).toBe(HttpServerErrorCode.INTERNAL_SERVER_ERROR);
            expect(error.message).toBe('Something failed');
        });

        it('should use default retryAfter from definition for 503', () => {
            const error = HttpError.serviceUnavailable();
            expect(error.retryAfter).toBe(60);
        });

        it('should allow overriding retryAfter for 503', () => {
            const error = HttpError.serviceUnavailable('Down', 120);
            expect(error.retryAfter).toBe(120);
        });
    });

    describe('utility methods', () => {
        it('should properly classify client and server errors', () => {
            const clientErr = HttpError.notFound();
            expect(clientErr.isClientError()).toBe(true);
            expect(clientErr.isServerError()).toBe(false);

            const serverErr = HttpError.badGateway();
            expect(serverErr.isClientError()).toBe(false);
            expect(serverErr.isServerError()).toBe(true);
        });

        it('should correctly convert unknown errors using fromError', () => {
            const standardError = new Error('Standard failure');
            const httpErr = HttpError.fromError(standardError);

            expect(httpErr.code).toBe(500);
            expect(httpErr.message).toBe('Standard failure');
            expect(httpErr.cause).toBe(standardError);
        });

        it('should use custom fallback via fromError when provided', () => {
            const standardError = new Error('Standard failure');
            const httpErr = HttpError.fromError(standardError, 400);

            expect(httpErr.code).toBe(400);
            expect(httpErr.message).toBe('Standard failure');
        });

        it('should identify HttpError instances correctly', () => {
            const err1 = new Error();
            const err2 = new HttpError(404);

            expect(HttpError.isHttpError(err1)).toBe(false);
            expect(HttpError.isHttpError(err2)).toBe(true);
        });

        it('is not what a copy of its members is: that has none of its methods', () => {
            const error = HttpError.conflict('Taken');
            expect(HttpError.isHttpError(Object.create(error))).toBe(true);
            expect(HttpError.isHttpError({ ...error })).toBe(false);
            expect(HttpError.isHttpError(Object.assign(new Error('Taken'), error))).toBe(false);
        });

        it('should serialize correctly via toJSON', () => {
            const error = new HttpError(429, { retryAfter: 120, metadata: { limit: 100 } });
            const json = error.toJSON();

            expect(json.code).toBe(429);
            expect(json.retryAfter).toBe(120);
            expect(json.details).toBe('The user has sent too many requests in a given amount of time.');
            expect(json.metadata).toEqual({ limit: 100 });
            expect(json.name).toBe('HttpError');
        });

        it('should throw RangeError for invalid fallbackCode in fromError', () => {
            expect(() => HttpError.fromError(new Error('test'), 200)).toThrow(RangeError);
            expect(() => HttpError.fromError(new Error('test'), 99)).toThrow(RangeError);
        });

        it('should handle non-Error objects via fromError', () => {
            const httpErr = HttpError.fromError(42);
            expect(httpErr.message).toBe('42');
            expect(httpErr.code).toBe(500);
        });
    });

    describe('fromError() with whatever can be thrown', () => {
        it.each(['constructor', 'toString', '__proto__'])('an error whose code is %j, a name every object has', (code) => {
            expect(HttpError.fromError(Object.assign(new Error('x'), { code })).code).toBe(500);
        });

        it.each([
            ['an object without a prototype', Object.create(null)],
            ['a toString() that throws', { toString() { throw new Error('no'); } }],
        ])('%s', (_label, thrown) => {
            expect(HttpError.fromError(thrown)).toMatchObject({ code: 500, message: expect.stringMatching(/^\[object/) });
        });

        it('a plain object, as some SDKs throw: its text and the object for the logs, nothing for the client', () => {
            const thrown = { code: 'PGRST116', message: 'no rows in accounts' };
            const err = HttpError.fromError(thrown, 404);
            expect(err.message).toBe('no rows in accounts');
            expect(err.cause?.cause).toBe(thrown);
            expect(JSON.stringify(createResponseKit().error(err))).not.toContain('accounts');
        });

        it('an error of another realm, as in Jest', () => {
            const foreign: unknown = vm.runInNewContext('new TypeError("boom")');
            const err = HttpError.fromError(foreign);
            expect(err.message).toBe('boom');
            expect(err.cause).toBe(foreign);
            expect(err.getCauseChain()).toEqual(['TypeError: boom']);
        });

        it('keeps the stack of the line that failed, not of the error handler', () => {
            function loadInvoice(): unknown { return JSON.parse('{broken'); }
            let err: HttpError | undefined;
            try { loadInvoice(); } catch (e) { err = HttpError.fromError(e); }
            expect(err!.stack).toContain('loadInvoice');
        });

        it('a refused connection to localhost: an AggregateError without a message', () => {
            const refused = new AggregateError([new Error('connect ECONNREFUSED ::1:5432')], '');
            expect(HttpError.fromError(refused).message).toBe('Error: connect ECONNREFUSED ::1:5432');
            const itself = new AggregateError([], '');
            itself.errors.push(itself);
            expect(HttpError.fromError(itself).code).toBe(500);
        });
    });

    it('accepts as cause anything a catch can give', () => {
        const cause = { reason: 'plain object' };
        expect(new HttpError(502, { cause }).cause?.cause).toBe(cause);
        expect(new HttpError(502, { cause: 'text' }).getCauseChain()).toEqual(['Error: text']);
    });

    describe('definition consistency (#5)', () => {
        it('should have matching code between key and value in HttpErrorDefinitions', () => {
            for (const [key, info] of Object.entries(HttpErrorDefinitions)) {
                expect(info.code).toBe(Number(key));
            }
        });

        it('should have matching code between key and value in HttpSuccessDefinitions', () => {
            for (const [key, info] of Object.entries(HttpSuccessDefinitions)) {
                expect(info.code).toBe(Number(key));
            }
        });

        it('should have matching code between key and value in HttpRedirectDefinitions', () => {
            for (const [key, info] of Object.entries(HttpRedirectDefinitions)) {
                expect(info.code).toBe(Number(key));
            }
        });

        it('should have matching code between key and value in HttpInfoDefinitions', () => {
            for (const [key, info] of Object.entries(HttpInfoDefinitions)) {
                expect(info.code).toBe(Number(key));
            }
        });
    });
});

