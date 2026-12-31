import { describe, it, expect } from 'vitest';
import createError from 'http-errors';
import vm from 'node:vm';
import { HttpError } from '../src/errors/HttpError';
import { createResponseKit } from '../src/kit';
import { toProblem } from '../src/responses/problem';
import { HttpClientErrorCode, HttpErrorCode, HttpInfoCode, HttpRedirectCode, HttpServerErrorCode, HttpSuccessCode } from '../src/constants/status-codes';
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
        const factories = {
            badRequest: 400, unauthorized: 401, paymentRequired: 402, forbidden: 403, notFound: 404, methodNotAllowed: 405,
            notAcceptable: 406, proxyAuthenticationRequired: 407, requestTimeout: 408, conflict: 409, gone: 410, lengthRequired: 411,
            preconditionFailed: 412, payloadTooLarge: 413, uriTooLong: 414, unsupportedMediaType: 415, rangeNotSatisfiable: 416,
            expectationFailed: 417, imATeapot: 418, misdirectedRequest: 421, unprocessableEntity: 422, locked: 423,
            failedDependency: 424, tooEarly: 425, upgradeRequired: 426, preconditionRequired: 428, tooManyRequests: 429,
            requestHeaderFieldsTooLarge: 431, unavailableForLegalReasons: 451, internalServerError: 500, notImplemented: 501,
            badGateway: 502, serviceUnavailable: 503, gatewayTimeout: 504, httpVersionNotSupported: 505, variantAlsoNegotiates: 506,
            insufficientStorage: 507, loopDetected: 508, bandwidthLimitExceeded: 509, notExtended: 510, networkAuthenticationRequired: 511,
        } as const;

        it('there is one for every status of the registry', () => {
            expect(Object.values(factories)).toEqual(Object.keys(HttpErrorDefinitions).map(Number));
        });

        it.each(Object.entries(factories))('%s() is a %i, and takes a message and metadata', (name, code) => {
            const make = HttpError[name as keyof typeof factories] as (...args: unknown[]) => HttpError;
            const metadata = { id: 1 };
            // These two have the delay in between.
            const err = [429, 503].includes(code) ? make('Text', 5, metadata) : make('Text', metadata);
            expect(err).toMatchObject({ code, message: 'Text', metadata, expose: code < 500 });
            expect([err.isClientError(), err.isServerError()]).toEqual([code < 500, code >= 500]);
            expect(make().message).toBe(err.details);
            expect(HttpError.isHttpError(err)).toBe(true);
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

        it('should have the status under the names that frameworks and error trackers read', () => {
            expect(new HttpError(404)).toMatchObject({ code: 404, status: 404, statusCode: 404, cause: undefined });
            expect(new HttpError(503, { expose: true })).toMatchObject({ code: 503, status: 503, statusCode: 503 });
        });

        it('should not have it there when its text is hidden: NestJS, micro and others send the text of what has a status', () => {
            for (const hidden of [new HttpError(502), new HttpError(403, { expose: false }), HttpError.fromError(new Error('dsn'))]) {
                expect(['status' in hidden, 'statusCode' in hidden], String(hidden.code)).toEqual([false, false]);
            }
        });

        it('should leave alone a class of the application that has one of the two as a getter', () => {
            class AppError extends HttpError {}
            Object.defineProperty(AppError.prototype, 'statusCode', { get(this: HttpError) { return this.code; } });
            expect([new AppError(404).statusCode, new AppError(502).statusCode]).toEqual([404, 502]);
        });

        describe('through http-errors, which writes a status and an `expose` on any error: `ctx.throw(400, err)`', () => {
            const secret = { message: 'secret', metadata: { dsn: 'secret' }, validationErrors: [{ field: 'secret', message: 'x' }] };
            const through = (make: () => HttpError) =>
                [createError(make()), ...[400, 403, 500, 503].map((status) => createError(status, make()))] as HttpError[];

            it.each([
                ['a 5xx', () => new HttpError(502, secret)],
                ['a 403 with `expose: false`', () => new HttpError(403, { ...secret, expose: false })],
            ])('%s stays hidden', (_what, make) => {
                const seen: unknown[] = [];
                const kit = createResponseKit({ messageResolver: ({ expose }) => { seen.push(expose); return undefined; } });
                for (const error of through(make)) {
                    // Before the kit: it is for whoever has none.
                    expect([error.safeMessage, error.toProblemDetails().detail]).toEqual([error.details, error.details]);
                    expect(JSON.stringify([toProblem(error), kit.error(error), kit.problem(error)])).not.toContain('secret');
                    expect([error.code, error.message]).toEqual([make().code, 'secret']); // for the logs
                }
                expect(seen).toEqual(Array(10).fill(false));
            });

            it('a 404 keeps its text, and so does an error that the application exposes afterwards', () => {
                for (const error of through(() => HttpError.notFound('No such order'))) {
                    expect(createResponseKit().error(error)).toMatchObject({ status_code: 404, error: { message: 'No such order' } });
                }
                const error = Object.assign(HttpError.fromError(new Error('Back at five'), 503), { expose: true });
                expect(createResponseKit().error(error).error.message).toBe('Back at five');
            });
        });

        it('should recognize the errors of every version of the package, by symbols that can never be renamed', () => {
            const [brand, hidden] = [Symbol.for('http-response-kit.HttpError'), Symbol.for('http-response-kit.hiddenOnPurpose')];
            expect(HttpError.isHttpError({ [brand]: true })).toBe(true);
            const hiddenOf = (error: object) => (error as Record<symbol, unknown>)[hidden];
            expect([new HttpError(500, { expose: false }), new HttpError(500), new HttpError(404)].map(hiddenOf)).toEqual([true, false, undefined]);
        });

        it('should have a stack that starts with its own name, at the line that made it', () => {
            expect(new HttpError(404, { message: 'No order' }).stack).toMatch(/^HttpError: No order\n +at .*HttpError\.test\.ts/);
        });

        it('should stop at ten causes, also when they go round in a circle', () => {
            const cause = new Error('loop');
            cause.cause = cause;
            expect(new HttpError(502, { cause }).getCauseChain()).toHaveLength(10);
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

        it('should give JSON for the logs: everything but the extensions, the headers, the stack and the cause', () => {
            const shown = {
                message: 'pool exhausted', errorCode: 'DB_DOWN', metadata: { shard: 7 }, retryAfter: 120,
                validationErrors: [{ field: 'a', message: 'b' }],
            };
            const error = new HttpError(503, { ...shown, headers: { 'X-A': '1' }, extensions: { b: 1 }, cause: new Error('disk') });
            expect(JSON.parse(JSON.stringify(error))).toEqual({
                ...shown, name: 'HttpError', code: 503, type: 'service_unavailable', title: 'Service Unavailable',
                details: error.details, expose: false,
            });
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
            expect(err.stack).toContain('no rows in accounts'); // it has none of its own, and the console prints only that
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
            const refused = [new Error('connect ECONNREFUSED ::1:5432'), new Error('connect ECONNREFUSED 127.0.0.1:5432')];
            expect(HttpError.fromError(new AggregateError(refused, '')).message).toBe('Error: connect ECONNREFUSED ::1:5432; Error: connect ECONNREFUSED 127.0.0.1:5432');
            expect(HttpError.fromError(new AggregateError(refused, 'All promises were rejected')).message).toBe('All promises were rejected');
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
        it.each([
            ['HttpErrorCode', HttpErrorCode, HttpErrorDefinitions], ['HttpSuccessCode', HttpSuccessCode, HttpSuccessDefinitions],
            ['HttpRedirectCode', HttpRedirectCode, HttpRedirectDefinitions], ['HttpInfoCode', HttpInfoCode, HttpInfoDefinitions],
        ])('should have a definition for every status of %s', (_name, statuses, definitions) => {
            const codes = Object.values(statuses).filter((value) => typeof value === 'number');
            expect(codes).toEqual(Object.keys(definitions).map(Number));
        });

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

