import { describe, it, expect, vi } from 'vitest';
import { HttpError } from '../src/errors/HttpError';
import { createResponseKit } from '../src/kit';
import { errorHandler, notFoundHandler, asyncHandler } from '../src/adapters/express';
import { fastifyErrorHandler, fastifyNotFoundHandler } from '../src/adapters/fastify';
import { koaErrorHandler } from '../src/adapters/koa';
import { honoErrorHandler } from '../src/adapters/hono';
import type { AdapterOptions } from '../src/adapters/shared';
import { PROBLEM_CONTENT_TYPE } from '../src/responses/problem';

const kit = createResponseKit({ includeTimestamp: false });

function mockExpressRes() {
    const res: any = {
        headersSent: false,
        headers: {} as Record<string, string>,
        statusCode: 0,
        body: undefined,
        setHeader(name: string, value: string) { this.headers[name] = value; return this; },
        status(code: number) { this.statusCode = code; return this; },
        json(body: unknown) { this.body = body; return this; },
    };
    return res;
}

describe('Express adapter', () => {
    it('should send a formatted error with headers and request id', () => {
        const handler = errorHandler({ kit });
        const res = mockExpressRes();
        const err = HttpError.tooManyRequests('Slow down', 30);

        handler(err, { headers: { 'x-request-id': 'req-7' } }, res, vi.fn());

        expect(res.statusCode).toBe(429);
        expect(res.headers['Retry-After']).toBe('30');
        expect(res.body.error.type).toBe('too_many_requests');
        expect(res.body.request_id).toBe('req-7');
    });

    it('should sanitize unknown errors (500)', () => {
        const handler = errorHandler({ kit });
        const res = mockExpressRes();
        handler(new Error('secret'), { headers: {} }, res, vi.fn());
        expect(res.statusCode).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('secret');
    });

    it('needs of a kit only its public methods: it may come from an older copy of the package', () => {
        const handler = errorHandler({
            kit: { getConfig: () => kit.getConfig(), error: (...args) => kit.error(...args), problem: (...args) => kit.problem(...args) },
        });
        const res = mockExpressRes();
        handler(HttpError.notFound(), { headers: { 'x-request-id': 'req-8' } }, res, vi.fn());
        expect(res.body).toMatchObject({ status_code: 404, request_id: 'req-8' });
    });

    it('logs a bug also when the client has left, but not what failed because it left', () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const gone = { headers: {}, socket: { destroyed: true } };
        const res = mockExpressRes();
        res.statusCode = 404; // set by the handler before it failed
        errorHandler({ kit })(new DOMException('This operation was aborted', 'AbortError'), gone, res, vi.fn());
        expect(log).not.toHaveBeenCalled();
        res.statusCode = 404;
        errorHandler({ kit })(new TypeError('order is undefined'), gone, res, vi.fn());
        expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('order is undefined'));
        log.mockRestore();
    });

    it('should delegate when headers already sent', () => {
        const handler = errorHandler({ kit });
        const next = vi.fn();
        const res = mockExpressRes();
        res.headersSent = true;
        const err = new Error('x');
        handler(err, { headers: {} }, res, next);
        expect(next).toHaveBeenCalledWith(err);
    });

    it('should emit RFC 9457 bodies when problem mode is on', () => {
        const problemKit = createResponseKit({ includeTimestamp: false, format: 'problem' });
        const handler = errorHandler({ kit: problemKit });
        const res = mockExpressRes();
        handler(HttpError.notFound('Nope'), { headers: {} }, res, vi.fn());
        expect(res.headers['Content-Type']).toBe(PROBLEM_CONTENT_TYPE);
        expect(res.body.title).toBe('Not Found');
        expect(res.body.status).toBe(404);
    });

    it('problem:false forces a standard JSON envelope even on a problem-format kit', () => {
        // Regression guard: body and Content-Type must stay consistent.
        const problemKit = createResponseKit({ includeTimestamp: false, format: 'problem' });
        const handler = errorHandler({ kit: problemKit, problem: false });
        const res = mockExpressRes();
        handler(HttpError.notFound('Nope'), { headers: {} }, res, vi.fn());
        expect(res.headers['Content-Type']).toBe('application/json; charset=utf-8');
        expect(res.body.success).toBe(false); // standard envelope, not a problem body
        expect(res.body.error.type).toBe('not_found');
        expect(res.body.status).toBeUndefined(); // no RFC 9457 `status` member
    });

    it('problem:true forces RFC 9457 even on a standard-format kit', () => {
        const stdKit = createResponseKit({ includeTimestamp: false });
        const handler = errorHandler({ kit: stdKit, problem: true });
        const res = mockExpressRes();
        handler(HttpError.notFound('Nope'), { headers: {} }, res, vi.fn());
        expect(res.headers['Content-Type']).toBe(PROBLEM_CONTENT_TYPE);
        expect(res.body.status).toBe(404);
    });

    it('should call onError hook for logging', () => {
        const onError = vi.fn();
        const handler = errorHandler({ kit, onError });
        handler(new Error('log me'), { headers: { 'x-request-id': 'abc' } }, mockExpressRes(), vi.fn());
        expect(onError).toHaveBeenCalledOnce();
        expect(onError.mock.calls[0]![0].message).toBe('log me');
        expect(onError.mock.calls[0]![1]).toBe('abc');
    });

    it('notFoundHandler should forward a 404 HttpError', () => {
        const next = vi.fn();
        notFoundHandler()({ method: 'GET', originalUrl: '/missing' }, mockExpressRes(), next);
        const forwarded = next.mock.calls[0]![0];
        expect(HttpError.isHttpError(forwarded)).toBe(true);
        expect(forwarded.code).toBe(404);
        expect(forwarded.message).toContain('/missing');
    });

    it('asyncHandler forwards a rejected promise to next()', async () => {
        const next = vi.fn();
        const handler = asyncHandler(async () => {
            throw HttpError.badRequest('async boom');
        });
        handler({ headers: {} }, mockExpressRes(), next);
        await new Promise((r) => setImmediate(r));
        expect(next).toHaveBeenCalledOnce();
        expect(HttpError.isHttpError(next.mock.calls[0]![0])).toBe(true);
        expect(next.mock.calls[0]![0].code).toBe(400);
    });

    it.each([undefined, null, ''])('asyncHandler never lets a request through: a guard rejecting with %j is an error', async (reason) => {
        const next = vi.fn();
        asyncHandler(() => Promise.reject(reason))({ headers: {} }, mockExpressRes(), next);
        await new Promise((r) => setImmediate(r));
        expect(next).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
    });

    it('asyncHandler passes through a resolved handler without calling next()', async () => {
        const next = vi.fn();
        const res = mockExpressRes();
        const handler = asyncHandler(async (_req, r) => {
            (r as typeof res).json({ ok: true });
        });
        handler({ headers: {} }, res, next);
        await new Promise((r) => setImmediate(r));
        expect(next).not.toHaveBeenCalled();
        expect(res.body).toEqual({ ok: true });
    });
});

function mockReply() {
    const reply: any = {
        statusCode: 0,
        headers: {} as Record<string, string>,
        body: undefined,
        status(code: number) { this.statusCode = code; return this; },
        header(name: string, value: string) { this.headers[name] = value; return this; },
        send(body: unknown) { this.body = body; return this; },
    };
    return reply;
}

describe('Fastify adapter', () => {
    it('should format generic errors', () => {
        const reply = mockReply();
        fastifyErrorHandler({ kit })(HttpError.forbidden('No way'), { headers: {}, id: 'f-1' }, reply);
        expect(reply.statusCode).toBe(403);
        expect(reply.body.error.message).toBe('No way');
        expect(reply.body.request_id).toBe('f-1');
    });

    it('should map Fastify AJV validation errors to structured issues (422 by default)', () => {
        const ajvError = {
            statusCode: 400,
            message: "body/email must match format \"email\"",
            validation: [{ instancePath: '/email', message: 'must match format "email"', keyword: 'format' }],
        };
        const reply = mockReply();
        fastifyErrorHandler({ kit })(ajvError, { headers: {} }, reply);
        // Aligned with HttpError.validation() so the same condition never yields two statuses
        expect(reply.statusCode).toBe(422);
        expect(reply.body.error.errors).toEqual([
            { field: 'email', message: 'must match format "email"', code: 'format' },
        ]);
    });

    it('should honor validationStatus: 400 for AJV errors when configured', () => {
        const ajvError = {
            statusCode: 400,
            message: 'bad',
            validation: [{ instancePath: '/email', message: 'invalid', keyword: 'format' }],
        };
        const reply = mockReply();
        fastifyErrorHandler({ kit, validationStatus: 400 })(ajvError, { headers: {} }, reply);
        expect(reply.statusCode).toBe(400);
    });

    it('leaves the `send` of a mock in place, for the unit tests that look at it', () => {
        const send = vi.fn();
        const reply = { ...mockReply(), send };
        fastifyErrorHandler({ kit })(HttpError.notFound(), { headers: {} }, reply);
        expect(reply.send).toBe(send);
        expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status_code: 404 }));
    });

    it('gives our answer also to a mock with a response that can write, and without headers to read', () => {
        const send = vi.fn();
        const reply = { ...mockReply(), send, raw: { headersSent: false, writeHead: vi.fn(), end: vi.fn() } };
        fastifyErrorHandler({ kit })(HttpError.notFound(), { headers: {} }, reply);
        expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status_code: 404 }));
        expect(reply.raw.headersSent).toBe(false);
    });

    it('removes a stale header from the raw response too: before Fastify 5.12 `removeHeader()` leaves it there', () => {
        const removed: string[] = [];
        const reply = { ...mockReply(), getHeader: () => 'gzip', raw: { removeHeader: (name: string) => removed.push(name) } };
        fastifyErrorHandler({ kit, onError: () => undefined })(new Error('the stream failed'), { headers: {} }, reply);
        expect(removed).toContain('content-encoding');
    });

    it('notFound handler should produce a consistent 404', () => {
        const reply = mockReply();
        fastifyNotFoundHandler({ kit })({ method: 'GET', url: '/nope', headers: {} }, reply);
        expect(reply.statusCode).toBe(404);
        expect(reply.body.error.type).toBe('not_found');
    });
});

describe('Koa adapter', () => {
    it('should catch downstream errors and set ctx fields', async () => {
        const ctx: any = {
            status: 0,
            body: undefined,
            request: { headers: { 'x-request-id': 'k-1' } },
            headersMap: {} as Record<string, string>,
            set(name: string, value: string) { this.headersMap[name] = value; },
        };
        await koaErrorHandler({ kit })(ctx, async () => {
            throw HttpError.conflict('Duplicate');
        });
        expect(ctx.status).toBe(409);
        expect(ctx.body.error.message).toBe('Duplicate');
        expect(ctx.body.request_id).toBe('k-1');
    });

    it('should pass through when no error occurs', async () => {
        const ctx: any = { set: vi.fn() };
        const next = vi.fn(async () => undefined);
        await koaErrorHandler({ kit })(ctx, next);
        expect(next).toHaveBeenCalledOnce();
    });
});

describe('Hono adapter', () => {
    it('should return c.json with status and headers', () => {
        const captured: any = {};
        const c = {
            req: { header: (n: string) => (n === 'x-request-id' ? 'h-1' : undefined) },
            json(body: unknown, status?: number, headers?: Record<string, string>) {
                captured.body = body; captured.status = status; captured.headers = headers;
                return 'response';
            },
        };
        const result = honoErrorHandler({ kit })(HttpError.serviceUnavailable('Down', 15), c);
        expect(result).toBe('response');
        expect(captured.status).toBe(503);
        expect(captured.headers['Retry-After']).toBe('15');
        expect(captured.body.request_id).toBe('h-1');
        // 503 message is not exposable by default
        expect(captured.body.error.message).not.toBe('Down');
    });

    it.each([
        ['on Node, where the client is still there', { incoming: { aborted: false, socket: { destroyed: false } } }, false],
        ['on Node, where the connection is closed', { incoming: { aborted: false, socket: { destroyed: true } } }, true],
        ['on Node over HTTP/2, where the client gave up this request only', { incoming: { aborted: true, socket: { destroyed: false } } }, true],
        ['on Workers, whose `env` has only the bindings', { incoming: {} }, true],
        ['where there is no `env`', undefined, true],
    ])('looks at the signal of the request, which on Node can begin to read its body, only if it has to: %s', (_where, env, isRead) => {
        const signal = vi.fn(() => AbortSignal.abort());
        const raw = Object.defineProperty({}, 'signal', { get: signal });
        honoErrorHandler({ kit, onError: () => undefined })(new Error('x'), { env, req: { header: () => undefined, raw }, json: () => undefined });
        expect(signal.mock.calls.length > 0).toBe(isRead);
    });
});

describe('an onError hook that fails', () => {
    /** Each adapter answers a thrown 404; the result is the status it sent. */
    const adapters: Record<string, (options: AdapterOptions) => Promise<number>> = {
        express: async (options) => {
            const res = mockExpressRes();
            errorHandler(options)(HttpError.notFound(), { headers: {} }, res, vi.fn());
            return res.statusCode;
        },
        fastify: async (options) => {
            const reply = mockReply();
            fastifyErrorHandler(options)(HttpError.notFound(), { headers: {} }, reply);
            return reply.statusCode;
        },
        koa: async (options) => {
            const ctx: any = { headers: {}, set: vi.fn() };
            await koaErrorHandler(options)(ctx, async () => { throw HttpError.notFound(); });
            return ctx.status;
        },
        hono: async (options) => {
            const c = { req: { header: () => undefined }, json: (_body: unknown, status?: number) => status };
            return honoErrorHandler(options)(HttpError.notFound(), c) as number;
        },
    };
    const failures: Array<[string, () => void]> = [
        ['throws', () => { throw new Error('log service down'); }],
        ['rejects', async () => { throw new Error('log service down'); }],
    ];
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    describe.each(Object.entries(adapters))('%s', (_name, answer) => {
        it.each(failures)('never affects the answer when it %s, and onHookError is told', async (_how, onError) => {
            const onHookError = vi.fn();
            expect(await answer({ kit: createResponseKit({ onHookError }), onError })).toBe(404);
            await settle();
            expect(onHookError).toHaveBeenCalledExactlyOnceWith('onError', new Error('log service down'));
        });
    });

    it.each(failures)('goes to the console when it %s and there is no onHookError', async (_how, onError) => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await adapters.express!({ onError });
        await settle();
        expect(log).toHaveBeenCalledExactlyOnceWith('[http-response-kit] onError:', expect.stringContaining('Error: log service down'));
        log.mockRestore();
    });

    it('never ends the process, even when the reporter is down too', async () => {
        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);
        const down = async () => { throw new Error('down'); };
        await adapters.express!({ onError: down, kit: createResponseKit({ onHookError: down }) });
        createResponseKit({ messageResolver: () => { throw new Error('x'); }, onHookError: down }).error(HttpError.notFound());
        await settle();
        process.off('unhandledRejection', unhandled);
        expect(unhandled).not.toHaveBeenCalled();
    });
});
