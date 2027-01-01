/**
 * What every adapter promises, checked on every supported framework (see
 * tests/support/frameworks.ts for why mocks are not enough).
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import diagnostics from 'node:diagnostics_channel';
import http, { type RequestListener } from 'node:http';
import http2 from 'node:http2';
import net from 'node:net';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';
import basicAuth from '@fastify/basic-auth';
import rateLimit from '@fastify/rate-limit';
import { bodyParser } from '@koa/bodyparser';
import express from 'express';
import createError from 'http-errors';
import Fastify, { type FastifyReply, type FastifyRequest, type FastifyServerOptions, type onSendAsyncHookHandler, type onSendHookHandler, type preHandlerHookHandler } from 'fastify';
import { Hono } from 'hono';
import { bearerAuth } from 'hono/bearer-auth';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { requestId } from 'hono/request-id';
import { validator } from 'hono/validator';
import { Hono as Hono4 } from 'hono4';
import { bearerAuth as bearerAuth4 } from 'hono4/bearer-auth';
import { bodyLimit as bodyLimit4 } from 'hono4/body-limit';
import { HTTPException as HTTPException4 } from 'hono4/http-exception';
import { requestId as requestId4 } from 'hono4/request-id';
import { validator as validator4 } from 'hono4/validator';
import Koa from 'koa';
import { z } from 'zod';
import { createApi, type BoundAdapterOptions } from '../src/api';
import { HttpError } from '../src/errors/HttpError';
import { believed, refused, refusedJson } from './support/foreign-errors';
import { express4, frameworks, Koa2, listen, read, serve, type Setup } from './support/frameworks';

const settle = () => new Promise((resolve) => setImmediate(resolve));
const gate = () => { let open = () => {}; const opened = new Promise<void>((resolve) => { open = resolve; }); return { open, opened }; };

/** Hears what would end the process. Vitest has a listener of its own, which fails the run without saying where. */
function watchUncaught() {
    const [uncaught, before] = [vi.fn(), process.listeners('uncaughtException')];
    process.removeAllListeners('uncaughtException').on('uncaughtException', uncaught).on('unhandledRejection', uncaught);
    onTestFinished(() => {
        process.off('uncaughtException', uncaught).off('unhandledRejection', uncaught);
        for (const listener of before) process.on('uncaughtException', listener);
    });
    return uncaught;
}

const hono5 = { Hono, HTTPException, bearerAuth, bodyLimit, requestId, validator };
const hono4 = {
    Hono: Hono4, HTTPException: HTTPException4, bearerAuth: bearerAuth4, bodyLimit: bodyLimit4, requestId: requestId4, validator: validator4,
} as unknown as typeof hono5;

describe.each(Object.entries(frameworks))('%s: which statuses reach the client', (name, start) => {
    // Hono 4 gives its handler only what is an Error.
    for (const { what, make, status, text } of [...believed, ...refused, ...(name === 'hono 4' ? [] : refusedJson)]) {
        it(`${what} -> ${status}`, async () => {
            const send = await start({ fail: async () => { throw await make(); } });
            const res = await send('/fail');
            expect(res.status).toBe(status);
            expect(res.json.status_code).toBe(status);
            if (text !== undefined) expect(res.json.error.message).toBe(text);
            expect(res.text + JSON.stringify([...res.headers])).not.toContain('secret');
            expect(res.headers.get('www-authenticate')).toBeNull();
            expect(res.headers.get('retry-after')).toBeNull();
        });
    }

    it('a connection that the upstream resets -> 502, a call that we cancel -> 500: our client is still there', async () => {
        const status = async (err: unknown) => (await (await start({ fail: () => { throw err; } }))('/fail')).status;
        expect(await status(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))).toBe(502);
        expect(await status(new DOMException('This operation was aborted', 'AbortError'))).toBe(500);
    });

    it('a limiter that writes Retry-After on every answer proves nothing about an upstream', async () => {
        const answer = async (make: () => unknown) => {
            const send = await start({
                fail: (setHeader) => { setHeader('Retry-After', '29.5'); setHeader('X-RateLimit-Remaining', '97'); throw make(); },
            });
            const { status, headers, json } = await send('/fail');
            return [status, headers.get('retry-after'), json.retry_after];
        };
        for (const status of [401, 403, 429, 503]) {
            expect((await answer(() => Object.assign(new Error('secret'), { status })))[0], String(status)).toBe(500);
        }
        // It has computed the delay of our own refusals, and a 404 is not to be tried again.
        expect(await answer(() => HttpError.tooManyRequests())).toEqual([429, '30', 30]);
        expect(await answer(() => HttpError.forbidden('Banned'))).toEqual([403, '30', 30]);
        expect(await answer(() => HttpError.serviceUnavailable())).toEqual([503, '30', 30]);
        expect(await answer(() => HttpError.notFound())).toEqual([404, '29.5', undefined]);
    });

    it('an error whose members cannot even be read -> 500', async () => {
        const broken = Object.defineProperties(new Error(), Object.fromEntries(
            ['name', 'code', 'status', 'expose', 'message'].map((key) => [key, { get() { throw new Error('secret getter'); } }])
        ));
        const send = await start({ fail: () => { throw broken; } });
        expect(await send('/fail')).toMatchObject({ status: 500, json: { success: false, status_code: 500 } });
    });
});

describe.each(Object.entries(frameworks))('%s: the log of the framework', (name, start) => {
    afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

    /** What the framework logged for one failing request */
    const logged = async (setup: Setup, env = 'production'): Promise<string> => {
        vi.stubEnv('NODE_ENV', env);
        const log = vi.spyOn(console, 'error').mockImplementation(() => undefined).mockClear();
        await (await start(setup))('/fail');
        await settle();
        return log.mock.calls.join('\n');
    };
    const boom = () => { throw new Error('orders table is gone', { cause: new Error('disk failure') }); };

    it('gets an unexpected error when there is no onError, and only then', async () => {
        const log = await logged({ options: {}, fail: boom });
        expect(log).toContain('orders table is gone');
        expect(log).toContain('frameworks.test.ts'); // the line that failed
        expect(await logged({ fail: boom })).toBe('');
        expect(await logged({ options: {}, fail: () => { throw HttpError.notFound(); } })).toBe('');
        expect(await logged({ options: {}, fail: () => { throw createError(400, 'Bad JSON'); } })).toBe('');
    });

    if (/express|hono/.test(name)) {
        it('is the console, where each error of the chain is printed once', async () => {
            const log = await logged({ options: {}, fail: boom });
            expect(log.match(/orders table is gone/g)).toHaveLength(1);
            expect(log).toContain('caused by Error: disk failure');
            const wrapped = () => { throw new HttpError(502, { message: 'billing failed', cause: new Error('refused') }); };
            expect(await logged({ options: {}, fail: wrapped })).toMatch(/billing failed[^]*caused by Error: refused/);
        });
    }

    if (/express/.test(name)) {
        it('is silent when NODE_ENV is "test", as in Express itself', async () => {
            expect(await logged({ options: {}, fail: boom }, 'test')).toBe('');
        });
    }

    it("gets an upstream's 404 too, which Koa's own listener skips", async () => {
        const upstream = Object.assign(new Error('no such customer'), { status: 404 });
        expect(await logged({ options: {}, fail: () => { throw upstream; } })).toContain('no such customer');
    });

    it('does not get the request that an SDK keeps on its error, API key included', async () => {
        const sdkError = Object.assign(new Error('Request failed'), { config: { headers: { Authorization: 'Bearer secret' } } });
        expect(await logged({ options: {}, fail: () => { throw sdkError; } })).not.toContain('secret');
    });

    it('gets the error when the onError hook fails', async () => {
        const onError = async () => { throw new Error('log service down'); };
        expect(await logged({ options: { onError }, fail: boom })).toContain('orders table is gone');
    });
});

describe.each(Object.entries(frameworks))('%s', (name, start) => {
    it('sends an HttpError: status, message, headers, request id', async () => {
        const send = await start({ fail: () => { throw HttpError.tooManyRequests('Slow down', 7); } });
        const res = await send('/fail', { headers: { 'x-request-id': 'r-1' } });
        expect(res.status).toBe(429);
        expect(res.headers.get('content-type')).toMatch(/^application\/json/);
        expect(res.headers.get('retry-after')).toBe('7');
        expect(res.json).toMatchObject({ success: false, status_code: 429, retry_after: 7, request_id: 'r-1', error: { message: 'Slow down' } });
    });

    it('calls the methods that a class of the application overrides, on the error itself', async () => {
        class PlanLimit extends HttpError {
            #plan = 'free'; // cannot be read through an object made from this one
            override getHeaders() { return { ...super.getHeaders(), 'X-Plan': this.#plan }; }
        }
        const send = await start({ fail: (setHeader) => { setHeader('Retry-After', '7'); throw new PlanLimit(429); } });
        const res = await send('/fail');
        expect([res.status, res.headers.get('x-plan'), res.headers.get('retry-after'), res.json.retry_after]).toEqual([429, 'free', '7', 7]);
    });

    it('sends application/problem+json when the kit is in problem format', async () => {
        const send = await start({ config: { format: 'problem' }, fail: () => { throw HttpError.notFound('No such order'); } });
        const res = await send('/fail');
        // JSON has no charset. Express adds one to whatever it sends.
        expect(res.headers.get('content-type')).toBe(/express/.test(name) ? 'application/problem+json; charset=utf-8' : 'application/problem+json');
        expect(res).toMatchObject({ status: 404, json: { status: 404, title: 'Not Found', detail: 'No such order' } });
    });

    it('hides an HttpError that is hidden, also when somebody passes it through http-errors with a 4xx', async () => {
        const onError = vi.fn();
        const send = await start({ options: { onError }, fail: () => { throw createError(400, new HttpError(502, { message: 'secret', metadata: { dsn: 'secret' } })); } });
        const res = await send('/fail');
        expect(res.status).toBe(502);
        expect(res.text).not.toContain('secret');
        expect(onError.mock.lastCall![0]).toMatchObject({ code: 502, message: 'secret', expose: false });
    });

    it('hides an unknown error, and gives it to onError', async () => {
        const onError = vi.fn();
        const send = await start({ options: { onError }, fail: () => { throw new Error('secret dsn'); } });
        const res = await send('/fail', { headers: { 'x-request-id': 'r-2' } });
        expect(res.status).toBe(500);
        expect(res.text).not.toContain('secret');
        expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 500, message: 'secret dsn' }), 'r-2');
    });

    it('answers an unknown route in the same contract, without its query string', async () => {
        const onError = vi.fn();
        const send = await start({ options: { onError } });
        const res = await send('/nope?token=secret', { headers: { 'x-request-id': 'r-3' } });
        expect(res).toMatchObject({ status: 404, json: { success: false, status_code: 404, request_id: 'r-3', error: { message: 'Route GET /nope not found' } } });
        expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 404 }), 'r-3');
    });

    it('gives the client and the log the id that success responses carry', async () => {
        const onError = vi.fn();
        const send = await start({ config: { requestIdProvider: () => 'ours' }, options: { onError }, fail: () => { throw new Error('boom'); } });
        expect((await send('/fail', { headers: { 'x-request-id': 'theirs' } })).json.request_id).toBe('ours');
        expect(onError).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'ours');
        // Outside the provider's scope there is still the header.
        for (const nothing of [undefined, '']) {
            const outside = await start({ config: { requestIdProvider: () => nothing }, fail: () => { throw new Error('boom'); } });
            expect((await outside('/fail', { headers: { 'x-request-id': 'theirs' } })).json.request_id).toBe('theirs');
        }
    });

    it('reads the id from the header that `requestIdHeader` names', async () => {
        const options = { onError: vi.fn(), requestIdHeader: 'X-Correlation-Id' };
        const send = await start({ options, fail: () => { throw HttpError.notFound(); } });
        const res = await send('/fail', { headers: { 'x-correlation-id': 'c-1', 'x-request-id': 'r-1' } });
        expect(res.json.request_id).toBe('c-1');
        expect(options.onError).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'c-1');
    });

    it('keeps the status when a header cannot be sent: that header is dropped and reported', async () => {
        const onHookError = vi.fn();
        const ofAnotherBody = { 'Content-Encoding': 'gzip', 'content-length': '5', 'Transfer-Encoding': 'chunked', Trailer: 'x-sum', 'Content-Type': 'text/html' };
        const headers = { 'WWW-Authenticate': 'Bearer', 'X-Reason': 'L’utente non esiste', 'X Y': 'v', ...ofAnotherBody };
        const send = await start({ config: { onHookError }, fail: () => { throw new HttpError(401, { message: 'Who are you?', headers }); } });
        const res = await send('/fail');
        expect(res).toMatchObject({ status: 401, json: { error: { message: 'Who are you?' } } });
        expect(res.headers.get('www-authenticate')).toBe('Bearer');
        expect(['x-reason', 'content-encoding', 'trailer', 'content-type'].map((name) => res.headers.get(name))).toEqual([null, null, null, 'application/json; charset=utf-8']);
        expect(onHookError.mock.calls).toEqual(Object.keys(headers).slice(1).map((name) => ['headers', new TypeError(`Header "${name}" cannot be sent and was dropped`)]));
        onHookError.mockClear();

        const foreign = createError(401, 'Who are you?', { headers: { 'WWW-Authenticate': 'Bearer error_description="L’utente non esiste"' } });
        const sendForeign = await start({ config: { onHookError }, fail: () => { throw foreign; } });
        expect((await sendForeign('/fail')).status).toBe(401);
        expect(onHookError).toHaveBeenCalledTimes(1);
    });

    it('but an error can have a JSON type of its own: one, and well formed', async () => {
        const onHookError = vi.fn();
        // Of two types, which `fetch` joins like this, some browsers take the last and some the first. Express fails on the lone `;`.
        for (const type of ['application/json; charset=utf-8, text/html', 'application/json;, text/html', 'text/html, application/json', 'text/html; x=json', 'application/json;', 'application/json-seq']) {
            const send = await start({ config: { onHookError }, fail: () => { throw new HttpError(409, { headers: { 'Content-Type': type } }); } });
            const res = await send('/fail');
            expect([res.status, res.headers.get('content-type')], type).toEqual([409, 'application/json; charset=utf-8']);
        }
        // A subclass can give anything. Of a list Express 5 makes `text/html`.
        class Listed extends HttpError { override getHeaders() { return { 'Content-Type': ['application/json'] } as never; } }
        const sendListed = await start({ config: { onHookError }, fail: () => { throw new Listed(409); } });
        expect((await sendListed('/fail')).headers.get('content-type')).toBe('application/json; charset=utf-8');
        expect(onHookError).toHaveBeenCalledTimes(7);
        onHookError.mockClear();
        for (const type of ['application/vnd.api+json; ext="https://a/b, https://a/c"', 'application/json;odata.metadata=minimal', 'Application/JSON']) {
            const send = await start({ config: { onHookError }, fail: () => { throw new HttpError(409, { headers: { 'content-type': type } }); } });
            expect((await send('/fail')).headers.get('content-type')?.toLowerCase().split(';')[0]).toBe(type.toLowerCase().split(';')[0]); // Express writes it anew
        }
        expect(onHookError).not.toHaveBeenCalled();
    });

    it('drops a header when Node would refuse it, and only then', async () => {
        const isRefused = (value: string) => { try { http.validateHeaderValue('x', value); return false; } catch { return true; } };
        const values = [0x01, 0x09, 0x1f, 0x7e, 0x7f, 0x80, 0xe9, 0xff, 0x100, 0x20ac].map((code) => `a${String.fromCharCode(code)}b`);
        const headers = Object.fromEntries(values.map((value, i) => [`X-${i}`, value]));
        const send = await start({ config: { onHookError: () => undefined }, fail: () => { throw new HttpError(401, { headers }); } });
        const res = await send('/fail');
        expect(res.status).toBe(401);
        expect(values.map((_value, i) => res.headers.get(`x-${i}`) === null)).toEqual(values.map(isRefused));
    });

    it('removes the headers of the answer that was not given', async () => {
        const promised = {
            'Content-Encoding': 'br', 'Content-Length': '3', 'Transfer-Encoding': 'chunked', Trailer: 'Server-Timing',
            'Content-Range': 'bytes 0-2/9', 'Content-Disposition': 'attachment; filename="report.csv"',
            'Content-Digest': 'sha-256=:x:', 'Repr-Digest': 'sha-256=:x:', Digest: 'sha-256=x', 'Content-MD5': 'x',
            ETag: '"v1"', 'Last-Modified': 'Wed, 01 Jan 2025 00:00:00 GMT', Expires: 'Fri, 01 Jan 2100 00:00:00 GMT', 'Cache-Control': 'private, max-age=3600',
            'CDN-Cache-Control': 'max-age=3600', 'Cloudflare-CDN-Cache-Control': 'max-age=3600', 'Netlify-CDN-Cache-Control': 'max-age=3600', 'Vercel-CDN-Cache-Control': 'max-age=3600', 'Surrogate-Control': 'max-age=3600',
            'Akamai-Cache-Control': 'max-age=3600', 'Edge-Control': '!no-store, max-age=1d', 'X-LiteSpeed-Cache-Control': 'public,max-age=3600', 'X-Accel-Expires': '3600',
            'X-Accel-Redirect': '/protected/report.csv', 'X-Sendfile': '/srv/report.csv', 'X-LiteSpeed-Location': '/protected/report.csv',
        };
        const kept = { 'Content-Language': 'it', 'X-Keep': 'yes' };
        const after = async (headers: Record<string, string>) => {
            const send = await start({ fail: (setHeader) => { for (const [k, v] of Object.entries(headers)) setHeader(k, v); throw new Error('boom'); } });
            return send('/fail');
        };
        const res = await after({ ...promised, ...kept });
        expect(res.json.status_code).toBe(500); // it could be decoded
        for (const [name, value] of Object.entries(promised)) expect(res.headers.get(name), name).not.toBe(value);
        for (const [name, value] of Object.entries(kept)) expect(res.headers.get(name), name).toBe(value);
        expect((await after({ 'Content-Range': 'bytes */9' })).headers.get('content-range')).toBe('bytes */9'); // for a 416
    });

    it('sends the header of the error, not the same one that the response already had', async () => {
        const before = { 'WWW-Authenticate': 'Basic', 'Cache-Control': 'private', 'Set-Cookie': 'csrf=1' };
        const own = { 'WWW-Authenticate': 'Bearer error="invalid_token"', 'Cache-Control': 'no-store', 'Set-Cookie': 'session=; Max-Age=0' };
        const send = await start({ fail: (setHeader) => { for (const [k, v] of Object.entries(before)) setHeader(k, v); throw new HttpError(401, { headers: own }); } });
        const { headers } = await send('/fail');
        expect([headers.get('www-authenticate'), headers.get('cache-control')]).toEqual([own['WWW-Authenticate'], 'no-store']);
        expect(headers.getSetCookie()).toContain(own['Set-Cookie']); // Fastify sends both cookies
    });

    it('answers with the status of the error, whatever a responseTransformer makes of its body', async () => {
        const cycle: Record<string, unknown> = {};
        cycle.self = cycle;
        const answer = async (responseTransformer: (r: Record<string, unknown>) => unknown) => {
            const send = await start({ config: { responseTransformer: responseTransformer as never }, fail: () => { throw HttpError.forbidden('Admins only'); } });
            const { status, json } = await send('/fail');
            return [status, json];
        };
        const ours = { success: false, status_code: 403, error: { message: 'Admins only' } };
        expect(await answer((r) => ({ ...r, tenant: 7n }))).toMatchObject([403, { ...ours, tenant: '7' }]);
        expect(await answer((r) => ({ ...r, error: cycle }))).toMatchObject([403, ours]);
        expect(await answer(() => null)).toEqual([403, null]); // of which Koa by itself makes a 204
    });

    it('limits the validation issues, but not those of an error with its own limit', async () => {
        const issues = Array.from({ length: 5 }, (_, i) => ({ field: `f${i}`, message: 'Required' }));
        const options = { onError: () => undefined, maxValidationErrors: 2 };
        const sent = async (own?: number) => {
            const send = await start({ options, fail: () => { throw HttpError.validation(issues, undefined, 422, { maxValidationErrors: own }); } });
            return (await send('/fail')).json.error.errors.length as number;
        };
        expect(await sent()).toBe(2);
        expect(await sent(4)).toBe(4);
    });

    it.each(['standard', 'problem'] as const)('passes includeStack: false on, in the %s format', async (format) => {
        const send = await start({
            config: { format, isDevelopment: true },
            options: { onError: () => undefined, includeStack: false },
            fail: () => { throw new Error('secret dsn'); },
        });
        expect((await send('/fail')).text).not.toContain('secret');
    });

    it.each([
        ['throws', () => { throw new Error('secret log service'); }],
        ['rejects', async () => { throw new Error('secret log service'); }],
    ] as Array<[string, () => void]>)('answers as usual when the onError hook %s', async (_how, onError) => {
        const onHookError = vi.fn();
        const send = await start({ config: { onHookError }, options: { onError }, fail: () => { throw HttpError.notFound('No such order'); } });
        const res = await send('/fail');
        expect(res.status).toBe(404);
        expect(res.json.error.message).toBe('No such order');
        await settle();
        expect(onHookError).toHaveBeenCalledExactlyOnceWith('onError', new Error('secret log service'));
    });
});

it.each([
    ['Cache-Control', 'no-store', true], ['Cache-Control', 'no-cache', true], ['Cache-Control', 'private', true],
    ['Cache-Control', 'max-age=0, must-revalidate', true], ['Cache-Control', 'public, max-age=0', true],
    ['Cache-Control', 'private, max-age=3600', false], ['Cache-Control', 'public', false],
    ['Cache-Control', 'max-age=0, s-maxage="60"', false], ['Cache-Control', 'max-age=0, stale-if-error=60', false],
    // Set on every answer they are for the errors as well, whoever obeys them.
    ['Surrogate-Control', 'no-store', true], ['CDN-Cache-Control', 'no-store', true], ['Edge-Control', 'no-store', true], ['X-Accel-Expires', '0', true],
    ['Expires', '0', true], ['Expires', 'Thu, 01 Jan 1970 00:00:00 GMT', true],
    ['Edge-Control', '!no-store', false], ['X-Accel-Expires', '@1893456000', false], ['X-Accel-Expires', '10', false],
])('an error keeps `%s: %s`: %s', async (name, policy, isKept) => {
    const send = await frameworks['express 5']!({ fail: (setHeader) => { setHeader(name, policy); throw HttpError.notFound(); } });
    expect((await send('/fail')).headers.get(name)).toBe(isKept ? policy : null);
});

describe.each([['express 4', express4], ['express 5', express]])('%s: asyncHandler()', (_name, create) => {
    it('never lets a request through after an empty rejection', async () => {
        const { express: adapter } = createApi();
        const app = create();
        app.get('/admin', adapter.asyncHandler(() => Promise.reject()), (_req: Request, res: Response) => { res.json({ secret: true }); });
        app.use(adapter.errorHandler({ onError: () => undefined }));
        const res = await (await serve(app))('/admin');
        expect(res.status).toBe(500);
        expect(res.text).not.toContain('secret');
    });
});

describe('an HttpError where our handler is not in charge keeps its status', () => {
    const notFound = (): never => { throw HttpError.notFound('No such order'); };

    it.each([['express 4', express4], ['express 5', express]])('%s', async (_name, create) => {
        const app = create().set('env', 'test'); // Express does not log then
        app.get('/', notFound);
        expect((await (await serve(app))('/')).status).toBe(404);
    });

    it.each([['koa 2', Koa2], ['koa 3', Koa]])('%s', async (_name, App) => {
        const app = new App();
        app.use(notFound);
        expect(await (await serve(app.callback()))('/')).toMatchObject({ status: 404, text: 'No such order' });
    });

    it('fastify 5, also for the onError hooks of monitoring agents', async () => {
        const app = Fastify();
        const seen: unknown[] = [];
        app.addHook('onError', async (_request, _reply, error) => { seen.push(error.statusCode); });
        app.get('/', async () => notFound());
        expect((await app.inject('/')).statusCode).toBe(404);
        expect(seen).toEqual([404]);
    });
});

const quiet = { onError: () => undefined };
const post = (body: string, type = 'application/json'): RequestInit => ({ method: 'POST', body, headers: { 'content-type': type } });

describe("the framework's own errors keep their status", () => {
    describe.each([['express 4', express4], ['express 5', express]])('%s', (_name, create) => {
        it('a bad body, a body too large, a parameter that does not decode, a file that is not there', async () => {
            const app = create();
            app.use(create.json({ limit: 100 }));
            app.get('/file', (_req, res) => { res.sendFile('/srv/secret/a.png'); });
            app.post('/', (_req, res) => { res.json({}); });
            app.get('/items/:id', (_req, res) => { res.json({}); });
            app.use(createApi().express.errorHandler(quiet));
            const send = await serve(app);
            expect((await send('/', post('{"a":'))).status).toBe(400);
            expect((await send('/', post(JSON.stringify({ a: 'x'.repeat(200) })))).status).toBe(413);
            expect((await send('/items/%ff')).status).toBe(400);
            expect(await send('/file')).toMatchObject({ status: 404, text: expect.not.stringContaining('secret') });
        });
    });

    it.each([['koa 2', Koa2], ['koa 3', Koa]])('%s: ctx.throw(), a bad body, a body too large', async (_name, App) => {
        const app = new App();
        app.use(createApi().koa.errorHandler(quiet));
        app.use(bodyParser({ jsonLimit: 100 }));
        app.use((ctx) => {
            if (ctx.path === '/throw') ctx.throw(403, 'Not yours', { headers: { 'WWW-Authenticate': 'Bearer' } });
            ctx.body = {};
        });
        const send = await serve(app.callback());
        const res = await send('/throw');
        expect(res).toMatchObject({ status: 403, json: { error: { message: 'Not yours' } } });
        expect(res.headers.get('www-authenticate')).toBe('Bearer');
        expect((await send('/', post('{"a":'))).status).toBe(400);
        expect((await send('/', post(JSON.stringify({ a: 'x'.repeat(200) })))).status).toBe(413);
    });

    it('fastify 5: bodies, also with a parser written as in its documentation', async () => {
        const app = Fastify({ bodyLimit: 100 });
        app.setErrorHandler(createApi().fastify.errorHandler(quiet));
        app.addContentTypeParser('application/custom', { parseAs: 'string' }, (_req, body, done) => {
            try { done(null, JSON.parse(body as string)); } catch (err) { done(Object.assign(err as Error, { statusCode: 400 }), undefined); }
        });
        app.post('/', async () => ({}));
        const status = async (payload: string, type = 'application/json') =>
            (await app.inject({ method: 'POST', url: '/', payload, headers: { 'content-type': type } })).statusCode;
        expect(await status('{"a":')).toBe(400);
        expect(await status('')).toBe(400);
        expect(await status('{"a":', 'application/custom')).toBe(400);
        expect(await status('<a/>', 'application/xml')).toBe(415);
        expect(await status(JSON.stringify({ a: 'x'.repeat(200) }))).toBe(413);
    });

    it('fastify 5: those that an application makes with @fastify/error', async () => {
        const app = Fastify();
        app.setErrorHandler(createApi().fastify.errorHandler(quiet));
        app.get('/', async () => { throw Object.assign(new Error('Your plan allows 3 projects'), { name: 'FastifyError', code: 'PLAN_LIMIT', statusCode: 402 }); });
        expect((await app.inject('/')).json()).toMatchObject({ status_code: 402, error: { message: 'Your plan allows 3 projects' } });
    });

    it.each([['hono 4', hono4], ['hono 5', hono5]])('%s: HTTPException and the middleware that throws it', async (_name, hono) => {
        const app = new hono.Hono();
        app.onError(createApi().hono.errorHandler(quiet));
        app.get('/teapot', () => { throw new hono.HTTPException(418, { message: 'Short and stout' }); });
        app.get('/down', () => { throw new hono.HTTPException(503, { message: 'secret pool' }); });
        app.get('/auth', hono.bearerAuth({ token: 't' }), (c) => c.text('in'));
        app.post('/json', hono.validator('json', (value) => value), (c) => c.text('in'));
        app.post('/limited', hono.bodyLimit({ maxSize: 5 }), async (c) => c.text(await c.req.text()));
        const send = async (path: string, init?: RequestInit) => app.request(path, init);
        expect(await (await send('/teapot')).json()).toMatchObject({ status_code: 418, error: { message: 'Short and stout' } });
        expect(await (await send('/down')).text()).not.toContain('secret');
        const auth = await send('/auth');
        expect([auth.status, auth.headers.get('www-authenticate')]).toEqual([401, 'Bearer realm=""']);
        expect((await send('/json', post('{"a":'))).status).toBe(400);
        expect((await send('/limited', post('too long'))).status).toBe(413);
    });
});

describe('our own response is a proof too', () => {
    it('fastify 5: @fastify/basic-auth, @fastify/rate-limit and its ban', async () => {
        const app = Fastify();
        app.setErrorHandler(createApi().fastify.errorHandler(quiet));
        await app.register(rateLimit, { max: 1, ban: 1, timeWindow: 10_000 });
        await app.register(basicAuth, { validate: async () => { throw new Error('secret'); }, authenticate: { realm: 'staff' } });
        app.get('/auth', { config: { rateLimit: false }, onRequest: app.basicAuth }, async () => 'in');
        app.get('/', async () => 'in');
        const refused = await app.inject({ url: '/auth', headers: { authorization: 'Basic YTpi' } });
        expect([refused.statusCode, refused.headers['www-authenticate']]).toEqual([401, expect.stringContaining('realm="staff"')]);
        expect(refused.payload).not.toContain('secret');
        const answers = [await app.inject('/'), await app.inject('/'), await app.inject('/')];
        expect(answers.map(({ statusCode }) => statusCode)).toEqual([200, 429, 403]);
        for (const res of answers.slice(1)) {
            const delay = Number(res.headers['retry-after']);
            expect(delay).toBeLessThanOrEqual(10); // the limiter's, not our 60
            expect(res.json().retry_after).toBe(delay);
        }
    });

    it('fastify 5: the header that a plugin writes before it throws a bare status', async () => {
        const refusals: Array<[number, Record<string, string>, number]> = [
            [401, { 'www-authenticate': 'Basic' }, 401], // @fastify/basic-auth
            [429, { 'retry-after': '7', 'x-ratelimit-remaining': '0' }, 429], // @fastify/rate-limit
            [403, { 'retry-after': '7', 'ratelimit-remaining': '0' }, 403], // its ban, with the names of the draft
            [429, { 'retry-after': '7', 'ratelimit-remaining': '97' }, 500], // another limiter, on every answer
            [404, { 'retry-after': '7', 'www-authenticate': 'Basic' }, 500],
            [403, {}, 500],
        ];
        for (const [statusCode, headers, status] of refusals) {
            const app = Fastify();
            app.setErrorHandler(createApi().fastify.errorHandler(quiet));
            app.get('/', async (_request, reply) => { reply.headers(headers); throw Object.assign(new Error('secret'), { statusCode }); });
            const res = await app.inject('/');
            expect(res.statusCode, JSON.stringify([statusCode, headers])).toBe(status);
            expect(res.payload).not.toContain('secret');
        }
    });

    it('fastify 5: a rate limiter, by the header it set, whose delay is kept', async () => {
        const app = Fastify();
        app.setErrorHandler(createApi().fastify.errorHandler(quiet));
        app.get('/bare', async (_request, reply) => {
            reply.header('retry-after', 7);
            throw Object.assign(new Error('secret'), { statusCode: 429 });
        });
        app.get('/kit', async (_request, reply) => { reply.header('retry-after', 7); throw HttpError.tooManyRequests('Slow down'); });
        app.get('/kit-own', async (_request, reply) => { reply.header('retry-after', 7); throw HttpError.tooManyRequests('Slow down', 9); });
        for (const [url, delay] of [['/bare', 7], ['/kit', 7], ['/kit-own', 9]] as const) {
            const res = await app.inject(url);
            expect([res.statusCode, res.headers['retry-after'], res.json().retry_after], url).toEqual([429, String(delay), delay]);
            expect(res.payload).not.toContain('secret');
        }
    });

    it.each([['express 4', express4], ['express 5', express]])('%s: the status set before failing, not the text of the error', async (_name, create) => {
        const app = create();
        app.get('/', (_req, res) => { res.status(403); throw new Error('secret'); });
        app.get('/down', (_req, res) => { res.status(503); throw new Error('secret'); });
        app.get('/declared', (_req, res) => { res.status(404); throw createError(409, 'Taken'); });
        app.use(createApi().express.errorHandler(quiet));
        const send = await serve(app);
        const res = await send('/');
        expect(res.status).toBe(403);
        expect(res.text).not.toContain('secret');
        expect((await send('/down')).headers.get('retry-after')).toBeNull(); // no delay is made up
        expect((await send('/declared')).status).toBe(409); // what an error declares comes first
    });

    it('but a 500 does not hide the socket error behind it, on our response or on the error of a plugin', async () => {
        const down = Object.assign(new Error('connect ECONNREFUSED secret:5432'), { code: 'ECONNREFUSED', syscall: 'connect' });
        const api = createApi();
        const app = express();
        app.get('/', (_req, res) => { res.status(500); throw down; });
        app.use(api.express.errorHandler(quiet));
        const proxy = Fastify();
        proxy.setErrorHandler(api.fastify.errorHandler(quiet));
        // What @fastify/reply-from makes, and with it @fastify/http-proxy.
        proxy.get('/', async () => { throw Object.assign(new Error(down.message, { cause: down }), { name: 'FastifyError', code: 'FST_REPLY_FROM_INTERNAL_SERVER_ERROR', statusCode: 500 }); });
        const hono = new Hono();
        hono.onError(api.hono.errorHandler(quiet));
        hono.get('/', () => { throw new HTTPException(500, { message: 'secret', cause: down }); });
        const answers = [(await (await serve(app))('/')).json, (await proxy.inject('/')).json(), await (await hono.request('/')).json()];
        for (const answer of answers) {
            expect(answer).toMatchObject({ status_code: 502, error: { code: 'ECONNREFUSED' } });
            expect(JSON.stringify(answer)).not.toContain('secret');
        }
    });

    it('a failure after that is still logged: nobody chose a 404 for a TypeError, or for the 401 of an upstream', async () => {
        for (const failure of [new TypeError('order is undefined'), Object.assign(new Error('key expired'), { statusCode: 401 })]) {
            const lines: string[] = [];
            const app = Fastify({ logger: { stream: { write: (line: string) => { lines.push(line); } } } });
            app.setErrorHandler(createApi().fastify.errorHandler());
            app.get('/', async (_request, reply) => { reply.code(404); throw failure; });
            expect((await app.inject('/')).statusCode).toBe(404);
            expect(lines.join('')).toContain(failure.message);
        }
    });

    it('fastify 5: but not the status that Fastify itself copies there for a diagnostics subscriber, such as Sentry', async () => {
        const subscriber = vi.fn();
        diagnostics.subscribe('tracing:fastify.request.handler:error', subscriber);
        onTestFinished(() => { diagnostics.unsubscribe('tracing:fastify.request.handler:error', subscriber); });
        const app = Fastify();
        app.setErrorHandler(createApi().fastify.errorHandler(quiet));
        const fails: Record<string, [object, number]> = {
            '/sdk': [{ statusCode: 401 }, 500],
            '/sdk-status': [{ status: 401 }, 500],
            '/sdk-both': [{ status: 400, statusCode: '404' }, 500], // the error of Supabase Storage
            '/refused': [{ code: 'ECONNREFUSED' }, 502],
            '/bug': [{}, 500],
            '/ours': [{ statusCode: 401 }, 409],
        };
        for (const [url, [members]] of Object.entries(fails)) {
            app.get(url, async (_request, reply) => {
                if (url === '/ours') reply.code(409);
                throw Object.assign(new Error('secret'), members);
            });
        }
        for (const [url, [, status]] of Object.entries(fails)) expect((await app.inject(url)).statusCode, url).toBe(status);
        expect(subscriber).toHaveBeenCalledTimes(6); // or Fastify has renamed the channel, and nothing was tested here
    });
});

describe('fastify 5: requests that do not match their schema', () => {
    const start = (options: FastifyServerOptions = {}, config: BoundAdapterOptions = quiet) => {
        const { fastify: adapter } = createApi({ includeTimestamp: false });
        const handler = adapter.errorHandler(config);
        const app = Fastify({ ajv: { customOptions: { allErrors: true } }, frameworkErrors: handler, ...options });
        app.setErrorHandler(handler);
        return app;
    };
    type App = ReturnType<typeof start>;
    const errorOf = async (app: App, url: string, payload?: unknown) => {
        const res = await app.inject({ method: payload === undefined ? 'GET' : 'POST', url, payload: payload as object });
        expect(res.statusCode).toBe(422);
        return res.json().error;
    };
    const fields = (error: { errors: Array<{ field: string }> }) => error.errors.map(({ field }) => field).sort();

    it('names the property that is missing or should not be there, and the part of the request', async () => {
        const app = start();
        const item = { type: 'object', properties: { qty: { type: 'integer' } }, additionalProperties: false };
        const body = { type: 'object', required: ['email'], properties: { 'a/b~c': { type: 'integer' }, items: { type: 'array', items: item } } };
        app.post('/', { schema: { body } }, async () => ({}));
        app.get('/', { schema: { querystring: { type: 'object', required: ['page'] } } }, async () => ({}));
        app.get('/own', { schema: { querystring: { type: 'object', minProperties: 1 } } }, async () => ({}));
        const strict = start({ ajv: { customOptions: { allErrors: true, removeAdditional: false } } });
        strict.post('/', { schema: { body } }, async () => ({}));
        expect(fields(await errorOf(app, '/', { 'a/b~c': 'x' }))).toEqual(['a/b~c', 'email']);
        expect(fields(await errorOf(strict, '/', { email: 'a', items: [{ qty: 'x', extra: 1 }] }))).toEqual(['items.0.extra', 'items.0.qty']);
        expect(fields(await errorOf(app, '/'))).toEqual(['page']);
        expect(fields(await errorOf(app, '/own'))).toEqual(['(querystring)']);
        expect(fields(await errorOf(app, '/', []))).toEqual(['(body)']);
    });

    it("keeps the validator's sentence for one issue, and never glues several together", async () => {
        const app = start();
        app.post('/', { schema: { body: { type: 'object', required: ['a', 'b'] } } }, async () => ({}));
        expect((await errorOf(app, '/', { a: 1 })).message).toBe("body must have required property 'b'");
        expect((await errorOf(app, '/', {})).message).toBe('Validation failed');
    });

    it('bounds the list, for the log too, without losing the count', async () => {
        const seen: HttpError[] = [];
        const app = start({}, { onError: (err) => { seen.push(err); } });
        app.post('/', { schema: { body: { type: 'array', items: { type: 'object' } } } }, async () => ({}));
        const { errors, message } = await errorOf(app, '/', Array(50_000).fill(1));
        expect(message).toBe('Validation failed');
        expect(errors).toHaveLength(1000);
        expect(errors.at(-1)).toEqual({ field: '(body)', message: '49001 more issues not shown', code: 'issues_truncated' });
        expect(seen[0]!.validationErrors).toHaveLength(1000);
    });

    it.each([[undefined, 1200], [3, 3]])('bounds it with the limit of the kit, also when that is higher, unless the adapter has its own: %s', async (own, sent) => {
        const app = Fastify({ ajv: { customOptions: { allErrors: true } } });
        app.setErrorHandler(createApi({ maxValidationErrors: 1500 }).fastify.errorHandler({ ...quiet, maxValidationErrors: own }));
        app.post('/', { schema: { body: { type: 'array', items: { type: 'object' } } } }, async () => ({}));
        expect((await errorOf(app, '/', Array(1200).fill(1))).errors).toHaveLength(sent);
    });

    it('understands a validator wired by hand: by its issues, or by the name of its error', async () => {
        // Zod is the real one. A package for each of the others would be more code in the job that builds what is published.
        const fail = (error: unknown) => () => { throw error; };
        const named = (name: string) => fail(Object.assign(new Error('"items[0].qty" must be a number'), { name }));
        const validators: Record<string, (body: unknown) => unknown> = {
            '/zod': (body) => z.object({ items: z.array(z.object({ qty: z.number() })) }).parse(body),
            '/valibot': fail(Object.assign(new Error('Wrong type'), { issues: [{ path: [{ key: 'items' }, { key: 0 }, { key: 'qty' }], message: 'Expected number' }] })),
            '/joi': named('ValidationError'), // Yup has the same name
            '/superstruct': named('StructError'),
            '/typebox': fail([{ path: '/items/0/qty', message: 'Expected number' }]),
            '/own': fail(HttpError.validation([{ field: 'items.0.qty', message: 'Taken' }])),
        };
        const app = start();
        for (const [url, parse] of Object.entries(validators)) {
            const validate = (body: unknown) => { try { return { value: parse(body) }; } catch (error) { return { error }; } };
            app.post(url, { schema: { body: {} }, validatorCompiler: () => validate as never }, async () => ({}));
        }
        const issues = async (url: string) => (await errorOf(app, url, { items: [{ qty: 'x' }] })).errors;
        expect(await issues('/zod')).toEqual([{ field: 'items.0.qty', message: expect.stringContaining('expected number'), code: 'invalid_type' }]);
        expect(await issues('/valibot')).toEqual([{ field: 'items.0.qty', message: expect.stringContaining('Expected number') }]);
        expect(await issues('/typebox')).toEqual([{ field: 'items.0.qty', message: 'Expected number' }]);
        for (const url of ['/joi', '/superstruct']) {
            expect(await issues(url), url).toEqual([{ field: '(body)', message: expect.stringMatching(/items(\[0\]|\.0)\.qty/) }]);
        }
        expect(await issues('/own')).toEqual([{ field: 'items.0.qty', message: 'Taken' }]);
    });

    it('understands AJV for a schema with $async, which rejects', async () => {
        const app = start();
        app.post('/', { schema: { body: { $async: true, type: 'object', required: ['email'] } } }, async () => ({}));
        expect(fields(await errorOf(app, '/', {}))).toEqual(['email']);
    });

    it('does not take for an invalid request what breaks inside a validator', async () => {
        const broken: Record<string, [() => unknown, number]> = {
            '/bug': [() => { throw new TypeError('secret is undefined'); }, 500],
            '/caught': [() => ({ error: new SyntaxError('secret is not valid JSON') }), 500],
            '/down': [async () => { throw Object.assign(new Error('connect ECONNREFUSED secret'), { code: 'ECONNREFUSED' }); }, 502],
        };
        const onError = vi.fn();
        const app = start({}, { onError });
        for (const [url, [validate]] of Object.entries(broken)) {
            app.post(url, { schema: { body: {} }, validatorCompiler: () => validate as never }, async () => ({}));
        }
        for (const [url, [, status]] of Object.entries(broken)) {
            const res = await app.inject({ method: 'POST', url, payload: {} });
            expect(res.statusCode, url).toBe(status);
            expect(res.payload).not.toContain('secret');
            expect(onError.mock.lastCall![0]).toMatchObject({ code: status, message: expect.stringContaining('secret') });
        }
    });

    it('takes a list that a handler attaches by itself for the client\'s mistake when the error says so, with a 4xx', async () => {
        const app = start();
        const members: Record<string, object> = { '/400': { statusCode: 400 }, '/422': { status: 422 }, '/500': { statusCode: 500 }, '/none': {} };
        for (const [url, status] of Object.entries(members)) {
            app.post(url, async (request) => {
                const validate = request.compileValidationSchema({ type: 'object', required: ['email'] });
                if (!validate(request.body)) throw Object.assign(new Error('Invalid contact'), status, { validation: validate.errors });
            });
        }
        app.post('/whole', async () => { throw Object.assign(new Error('Empty'), { statusCode: 400, validation: [{ instancePath: '', message: 'is empty' }] }); });
        for (const url of ['/400', '/422']) {
            expect(await errorOf(app, url, {}), url).toMatchObject({ message: 'Invalid contact', errors: [{ field: 'email', code: 'required' }] });
        }
        expect(fields(await errorOf(app, '/whole', {}))).toEqual(['(body)']);
        // Without it the list can be about OUR answer: a serializer wired by hand throws one just like that.
        for (const url of ['/500', '/none']) {
            const res = await app.inject({ method: 'POST', url, payload: {} });
            expect(res.statusCode, url).toBe(500);
            expect(res.payload, url).not.toMatch(/contact|email/);
        }
    });

    it('does not take for an invalid request the answer of an upstream that the handler validates', async () => {
        const app = start();
        app.get('/', async () => { throw Object.assign(new Error('secret'), { issues: [{ path: ['secret'], message: 'secret' }] }); });
        const res = await app.inject('/');
        expect(res.statusCode).toBe(500);
        expect(res.payload).not.toContain('secret');
    });

    it('sends the HttpError that a schemaErrorFormatter makes as it is', async () => {
        const app = start({ schemaErrorFormatter: () => new HttpError(400, { message: 'Check the form', errorCode: 'SIGNUP', headers: { 'X-Form': 'signup' } }) });
        app.post('/', { schema: { body: { type: 'object', required: ['email'] } } }, async () => ({}));
        const res = await app.inject({ method: 'POST', url: '/', payload: {} });
        expect(res).toMatchObject({ statusCode: 400, headers: { 'x-form': 'signup' } });
        expect(res.json().error).toMatchObject({ message: 'Check the form', code: 'SIGNUP' });
    });

    it('frameworkErrors: a URL that no route sees gets the same answer', async () => {
        const app = start();
        app.get('/items/:id', async () => ({}));
        for (const [url, status, type] of [['/items/%zz', 400, 'bad_request'], [`/items/${'x'.repeat(200)}`, 414, 'uri_too_long']] as const) {
            expect((await app.inject(url)).json(), url).toMatchObject({ success: false, status_code: status, error: { type } });
        }
    });
});

describe("fastify 5: our answers do not pass through the route's own response schema", () => {
    const expected = { success: false, status_code: 404, error: { message: 'No such order', code: 'NO_ORDER' } };
    const notFound = async () => { throw new HttpError(404, { message: 'No such order', errorCode: 'NO_ORDER' }); };

    it.each([
        ['of another shape', undefined],
        // What the Zod type provider does: it refuses a body that does not match.
        ['with a compiler that validates', () => () => { throw new Error('does not match'); }],
    ])('%s', async (_label, serializerCompiler) => {
        const app = Fastify();
        app.setErrorHandler(createApi().fastify.errorHandler(quiet));
        app.get('/', {
            schema: { response: { 404: { type: 'object', properties: { message: { type: 'string' } } } } },
            ...(serializerCompiler && { serializerCompiler }),
            preSerialization: async (_request, _reply, payload) => ({ ...(payload as object), hooked: true }),
        }, notFound);
        const res = await app.inject('/');
        expect(res.statusCode).toBe(404);
        expect(res.json()).toMatchObject({ ...expected, hooked: true }); // hooks still run
    });

    it('a transformer that serializes the body itself is not serialized twice', async () => {
        const app = Fastify();
        const { fastify: adapter } = createApi({ responseTransformer: (r) => JSON.stringify(r) as never });
        app.setErrorHandler(adapter.errorHandler(quiet));
        app.get('/', notFound);
        expect((await app.inject('/')).json()).toMatchObject(expected);
    });
});

describe("the framework's own request id", () => {
    it('fastify 5: request.id, also when the header is empty or the route unknown', async () => {
        const { fastify: adapter } = createApi();
        const app = Fastify({ genReqId: () => 'fastify-id' });
        app.setErrorHandler(adapter.errorHandler(quiet));
        app.setNotFoundHandler(adapter.notFoundHandler(quiet));
        app.get('/', async () => { throw HttpError.conflict(); });
        for (const url of ['/', '/nope']) {
            expect((await app.inject({ url, headers: { 'x-request-id': '' } })).json().request_id, url).toBe('fastify-id');
        }
    });

    it.each([['hono 4', hono4], ['hono 5', hono5]])('%s: the one of its requestId() middleware', async (_name, hono) => {
        const app = new hono.Hono();
        app.use(hono.requestId({ generator: () => 'hono-id' }));
        app.onError(createApi().hono.errorHandler(quiet));
        app.get('/', () => { throw HttpError.conflict(); });
        const id = async (sent?: string) => (await read(await app.request('/', { headers: sent ? { 'x-request-id': sent } : {} }))).json.request_id;
        expect(await id()).toBe('hono-id');
        expect(await id('theirs')).toBe('theirs');
        expect(await id('not <acceptable>')).toBe('hono-id'); // what the log has
    });
});

describe.each([['koa 2', Koa2], ['koa 3', Koa]])('%s: a handler that writes to the raw response', (_name, App) => {
    const onError = vi.fn();
    const onEvent = vi.fn();
    const start = async (fail: (ctx: Koa.Context) => void) => {
        const app = new App();
        app.on('error', onEvent);
        app.use(createApi().koa.errorHandler({ onError }));
        app.use(async (ctx) => { fail(ctx); throw new Error('boom'); });
        onError.mockClear();
        return serve(app.callback());
    };

    it('and fails half way: the answer is cut, not completed with an error', async () => {
        const send = await start((ctx) => { ctx.res.write('half'); });
        await expect(send('/')).rejects.toThrow();
        expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'boom' }), undefined);
        await settle();
        expect(onEvent).not.toHaveBeenCalled(); // Koa has nothing to add
    });

    it('and fails after ending it: the answer arrives whole', async () => {
        const page = 'a'.repeat(3_000_000); // more than the socket takes at once
        const send = await start((ctx) => { ctx.respond = false; ctx.res.end(page); });
        expect((await send('/')).text).toHaveLength(page.length);
        expect(onError).toHaveBeenCalledOnce();
    });

    it('and fails before writing: the error is still answered', async () => {
        const send = await start((ctx) => { ctx.respond = false; });
        expect(await send('/')).toMatchObject({ status: 500, json: { status_code: 500 } });
    });
});

it.each([['koa 2', Koa2], ['koa 3', Koa]])('%s: a bare status, as router.allowedMethods() leaves, gets a body', async (_name, App) => {
    const { koa: adapter } = createApi();
    const app = new App();
    app.use(adapter.errorHandler(quiet));
    app.use(adapter.notFoundHandler());
    app.use((ctx) => {
        if (ctx.path === '/405') { ctx.status = 405; ctx.set('Allow', 'GET'); }
        if (ctx.path === '/503') ctx.status = 503;
        if (ctx.path === '/own') { ctx.status = 404; ctx.body = 'my own 404'; }
        if (ctx.path === '/204') ctx.status = 204;
        if (ctx.path === '/proxy') { ctx.respond = false; setImmediate(() => { ctx.res.writeHead(200).end('from upstream'); }); }
        if (ctx.path === '/raw') ctx.res.end('raw');
    });
    const send = await serve(app.callback());
    const res = await send('/405');
    expect(res).toMatchObject({ status: 405, json: { status_code: 405 } });
    expect(res.headers.get('allow')).toBe('GET');
    expect((await send('/503')).headers.get('retry-after')).toBeNull();
    expect((await send('/own')).text).toBe('my own 404');
    expect((await send('/204')).status).toBe(204);
    expect(await send('/proxy')).toMatchObject({ status: 200, text: 'from upstream' });
    expect((await send('/raw')).text).toBe('raw');
});

describe('a client that hangs up is a 400, not our 502', () => {
    /** A handler calls it when it has begun: from then on the client may leave. */
    let begun = () => {};
    /** Sends a request and leaves while the handler is busy. The result is what onError was told. */
    const leave = async (port: number, seen: HttpError[], request: string): Promise<HttpError | undefined> => {
        const isBusy = new Promise<void>((resolve) => { begun = resolve; });
        const socket = net.connect(port, '127.0.0.1');
        socket.write(`POST / HTTP/1.1\r\nHost: a\r\n${request}`);
        await isBusy;
        socket.destroy();
        await vi.waitFor(() => { expect(seen).toHaveLength(1); }, { timeout: 20_000 });
        return seen[0];
    };
    const half = 'Content-Type: text/x\r\nContent-Length: 500\r\n\r\nhalf';
    const whole = 'Content-Type: application/json\r\nContent-Length: 7\r\n\r\n{"a":1}';
    const drain = async (body: AsyncIterable<unknown>) => { for await (const _chunk of body) begun(); };

    it.each([['express 4', express4], ['express 5', express]])('%s: while its body is read', async (_name, create) => {
        const { express: adapter } = createApi();
        const told = async (handler: (req: Request) => Promise<void>) => {
            const seen: HttpError[] = [];
            const app = create();
            app.post('/', adapter.asyncHandler(handler));
            app.use(adapter.errorHandler({ onError: (err) => { seen.push(err); } }));
            return leave(await listen(app), seen, half);
        };
        expect(await told(drain)).toMatchObject({ code: 400, message: 'Request aborted by the client' });
        // But not whatever fails after that: a bug is still a bug.
        const bug = (req: Request) => drain(req).catch(() => { throw new TypeError('order is undefined'); });
        expect(await told(bug)).toMatchObject({ code: 500, message: 'order is undefined' });
    });

    it('koa 3: while its body is read', async () => {
        const seen: HttpError[] = [];
        const app = new Koa();
        app.silent = true;
        app.use(createApi().koa.errorHandler({ onError: (err) => { seen.push(err); } }));
        app.use((ctx) => drain(ctx.req));
        expect(await leave(await listen(app.callback()), seen, half)).toMatchObject({ code: 400 });
    });

    class APIUserAbortError extends Error {} // OpenAI, Anthropic: no name of its own
    const cancelled: Record<string, () => Error> = {
        'fetch()': () => new DOMException('This operation was aborted', 'AbortError'),
        axios: () => Object.assign(new Error('canceled'), { name: 'CanceledError', code: 'ERR_CANCELED' }),
        'the SDK of a model': () => new APIUserAbortError('Request was aborted.'),
        'pipeline(stream, res)': () => Object.assign(new Error('Premature close'), { code: 'ERR_STREAM_PREMATURE_CLOSE' }),
        'res.sendFile()': () => Object.assign(new Error('Request aborted'), { code: 'ECONNABORTED' }),
    };
    /** Fails with `make()` when the connection closes, as a call given that signal does. */
    const waitFor = (res: { on(event: 'close', listener: () => void): unknown }, make: () => Error) =>
        new Promise((_resolve, reject) => { res.on('close', () => { reject(make()); }); begun(); });

    describe.each(Object.entries(cancelled))('after its body was read, as %s says it', (_how, make) => {
        it.each([['express 4', express4], ['express 5', express]])('%s', async (_name, create) => {
            const seen: HttpError[] = [];
            const { express: adapter } = createApi();
            const app = create();
            app.post('/', create.json(), adapter.asyncHandler((_req: Request, res: Response) => waitFor(res, make)));
            app.use(adapter.errorHandler({ onError: (err) => { seen.push(err); } }));
            expect(await leave(await listen(app), seen, whole)).toMatchObject({ code: 400 });
        });

        it.each([['koa 2', Koa2], ['koa 3', Koa]])('%s', async (_name, App) => {
            const seen: HttpError[] = [];
            const app = new App();
            app.use(createApi().koa.errorHandler({ onError: (err) => { seen.push(err); } }));
            app.use(async (ctx) => { await text(ctx.req); await waitFor(ctx.res, make); });
            expect(await leave(await listen(app.callback()), seen, whole)).toMatchObject({ code: 400 });
        });

        it('fastify 5', async () => {
            const seen: HttpError[] = [];
            const app = Fastify();
            app.setErrorHandler(createApi().fastify.errorHandler({ onError: (err) => { seen.push(err); } }));
            app.post('/', async (_request, reply) => { await waitFor(reply.raw, make); });
            await app.ready();
            expect(await leave(await listen((req, res) => app.routing(req, res)), seen, whole)).toMatchObject({ code: 400 });
        });
    });

    it('but the failure of an upstream is one, also when the client has not waited for it', async () => {
        const seen: HttpError[] = [];
        const app = Fastify();
        app.setErrorHandler(createApi().fastify.errorHandler({ onError: (err) => { seen.push(err); } }));
        app.post('/', async (_request, reply) => { await waitFor(reply.raw, () => Object.assign(new Error('timeout of 80ms exceeded'), { code: 'ECONNABORTED' })); });
        await app.ready();
        expect(await leave(await listen((req, res) => app.routing(req, res)), seen, whole)).toMatchObject({ code: 502 });
    });

    it('hono 5: when the reason of the signal is a text, as on Node', async () => {
        const seen: HttpError[] = [];
        const app = new Hono();
        app.onError(createApi().hono.errorHandler({ onError: (err) => { seen.push(err); } }));
        app.get('/', (c) => { c.req.raw.signal.throwIfAborted(); return c.text('still there'); });
        await app.request(new globalThis.Request('http://localhost/', { signal: AbortSignal.abort('Client connection prematurely closed.') }));
        expect(seen).toMatchObject([{ code: 400 }]);
    });

    it('fastify 5: while an upstream call is waiting, cancelled with request.signal', async () => {
        const upstream = await listen(() => { begun(); });
        const seen: HttpError[] = [];
        const app = Fastify();
        app.setErrorHandler(createApi().fastify.errorHandler({ onError: (err) => { seen.push(err); } }));
        app.addContentTypeParser('text/x', (_request, payload, done) => { done(null, payload); });
        app.post('/', async (request) => { await fetch(`http://127.0.0.1:${upstream}`, { signal: request.signal }); });
        await app.ready();
        expect(await leave(await listen((req, res) => app.routing(req, res)), seen, half)).toMatchObject({ code: 400 });
    });

    it('hono 5: a call cancelled with the signal of the request, which is nothing to log', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const app = new Hono();
        app.onError(createApi().hono.errorHandler());
        app.get('/', (c) => { c.req.raw.signal.throwIfAborted(); return c.text('still there'); });
        expect((await app.request(new globalThis.Request('http://localhost/', { signal: AbortSignal.abort() }))).status).toBe(400);
        expect(log).not.toHaveBeenCalled();
        log.mockRestore();
    });
});

describe('over HTTP/2', () => {
    /** One request over HTTP/2. `code` is the one that the stream was closed with. */
    const ask = async (server: http2.Http2Server, method = 'GET'): Promise<{ status: number | undefined; headers: http2.IncomingHttpHeaders; text: string; code: number }> => {
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        onTestFinished(() => { server.close(); });
        const client = http2.connect(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
        onTestFinished(() => { client.destroy(); });
        const stream = client.request({ ':path': '/', ':method': method });
        let status: number | undefined;
        let headers: http2.IncomingHttpHeaders = {};
        let text = '';
        stream.on('response', (received) => { status = received[':status']; headers = received; });
        stream.on('data', (chunk) => { text += String(chunk); });
        stream.on('error', () => undefined);
        await new Promise((resolve) => stream.on('close', resolve));
        return { status, headers, text, code: stream.rstCode ?? 0 };
    };
    // The first two are what the README asks for with a 426. HTTP/2 has none of them, and Node throws after our answer.
    const ofConnection = ['Upgrade', 'Connection', 'Keep-Alive', 'Proxy-Connection', 'Transfer-Encoding', 'TE', 'HTTP2-Settings'];
    const upgrade = () => new HttpError(426, { headers: { ...Object.fromEntries(ofConnection.map((name) => [name, 'websocket'])), 'X-Keep': 'yes' } });
    const unhandled = vi.fn();
    const warned = vi.fn(); // as Node does for who asks the `statusMessage`, which HTTP/2 does not have
    const onHookError = vi.fn();
    beforeEach(() => { onHookError.mockClear(); unhandled.mockClear(); process.on('unhandledRejection', unhandled).on('warning', warned); });
    afterEach(() => { process.off('unhandledRejection', unhandled).off('warning', warned); expect(warned.mock.calls).toEqual([]); });

    it('fastify 5: the headers of the connection are dropped and reported, and never end the process', async () => {
        const app = Fastify({ http2: true });
        app.setErrorHandler(createApi({ onHookError }).fastify.errorHandler(quiet));
        app.get('/', async () => { throw upgrade(); });
        await app.ready();
        expect(await ask(app.server)).toMatchObject({ status: 426, code: 0 });
        expect(onHookError.mock.calls).toEqual(ofConnection.map((name) => ['headers', new TypeError(`Header "${name}" cannot be sent and was dropped`)]));
        expect(unhandled).not.toHaveBeenCalled();
    });

    it.each<[string, 'onRequest' | 'onSend', (reply: FastifyReply) => void]>([
        ['as express-session, whose last byte waits for the store', 'onRequest', ({ raw }) => {
            const { write, end } = raw;
            raw.end = ((text: string) => { write.call(raw, text.slice(0, -1), 'utf8'); setImmediate(() => { end.call(raw, text.slice(-1), 'utf8'); }); return raw; }) as typeof end;
        }],
        ['its `end()`, which it calls later', 'onRequest', ({ raw }) => {
            const { end } = raw;
            raw.end = ((text: string) => { setImmediate(() => { end.call(raw, text, 'utf8'); }); return raw; }) as typeof end;
        }],
        ['its `end()`, which it puts back and calls later', 'onRequest', (reply) => {
            const { end } = reply.raw;
            reply.raw.end = ((text: string) => { reply.raw.end = end; setImmediate(() => { reply.raw.end(text); }); return reply.raw; }) as typeof end;
        }],
        ['all of it, until its cache has the answer', 'onRequest', (reply) => {
            const { writeHead, end } = reply.raw;
            let status = 0;
            reply.raw.writeHead = ((code: number) => { status = code; return reply.raw; }) as typeof writeHead;
            reply.raw.end = ((text: string) => {
                Object.assign(reply.raw, { writeHead, end });
                setImmediate(() => { reply.raw.writeHead(status).end(text); });
                return reply.raw;
            }) as typeof end;
        }],
        ['its `end()`, on every answer', 'onSend', (reply) => {
            const { end } = reply.raw;
            reply.raw.end = function (this: http.ServerResponse, text: string) { return end.call(this, text, 'utf8'); } as typeof end;
        }],
        ['its `end()`, on every answer, which it puts back first', 'onSend', (reply) => {
            const { end } = reply.raw;
            reply.raw.end = ((text: string) => { reply.raw.end = end; return reply.raw.end(text); }) as typeof end;
        }],
        ['its `writeHead()`, on every answer, as the package `on-headers`', 'onSend', (reply) => {
            const { writeHead } = reply.raw;
            reply.raw.writeHead = function (this: http.ServerResponse, ...args: [number]) { this.setHeader('X-Time', '1'); return writeHead.apply(this, args); } as typeof writeHead;
        }],
    ])('fastify 5: an answer is whole where the response has been wrapped, also when a hook fails: %s', async (how, hook, wrap) => {
        const closed = vi.fn();
        const start = async (options: object) => {
            const app = Fastify(options);
            app.setErrorHandler(createApi().fastify.errorHandler(quiet));
            app.addHook('onRequest', async (_request, { raw }) => { raw.on('close', closed); });
            app.addHook(hook as 'onSend', async (_request, reply) => { wrap(reply); });
            app.addHook('onSend', async () => { throw new Error('the store is down'); });
            app.get('/', async () => { throw HttpError.notFound('No such order'); });
            await app.ready();
            return app;
        };
        const ours = { status_code: 404, error: { message: 'No such order' } };
        const { status, text, code } = await ask((await start({ http2: true })).server as unknown as http2.Http2Server);
        expect([status, code]).toEqual([404, http2.constants.NGHTTP2_NO_ERROR]);
        expect(JSON.parse(text)).toMatchObject(ours);
        const app = await start({});
        expect((await app.inject('/')).json()).toMatchObject(ours);
        // Twice on one connection: the next answer has to wait until this one is over.
        const send = await serve((req, res) => { app.routing(req, res); });
        for (const _time of [1, 2]) {
            const res = await send('/', { signal: AbortSignal.timeout(5000) });
            expect(res).toMatchObject({ status: 404, json: ours });
            expect(res.headers.get('x-time')).toBe(how.includes('on-headers') ? '1' : null);
        }
        await vi.waitFor(() => { expect(closed).toHaveBeenCalledTimes(4); });
    });

    it.each<[string, 'onSend' | 'onRequest', () => object, number, object?]>([
        ['that fails', 'onRequest', () => { throw new HttpError(426); }, 426, { 'x-null': null }],
        ['whose answer Node then refuses', 'onRequest', () => ({}), 500],
        ['that fails, and Node refuses ours for what a hook adds', 'onSend', () => { throw new HttpError(426); }, 426],
    ])('fastify 5: nor do those given to Fastify cost the answer of a handler %s, or a text that would arrive damaged', async (_what, hook, handle, status, others = {}) => {
        const app = Fastify({ http2: true });
        app.setErrorHandler(createApi({ onHookError }).fastify.errorHandler(quiet));
        const given = { upgrade: 'TLS/1.3', 'keep-alive': 'timeout=5', 'x-name': 'Łukasz', ...others };
        app.addHook(hook as 'onRequest', async (_request, reply) => { reply.headers({ ...given, 'x-ok': '1' }); });
        app.get('/', async () => handle());
        await app.ready();
        const { headers, text, ...rest } = await ask(app.server);
        expect(rest).toEqual({ status, code: 0 });
        expect(JSON.parse(text)).toMatchObject({ success: false, status_code: status });
        expect(headers).toMatchObject({ 'x-ok': '1', 'content-length': String(text.length) });
        expect(headers).not.toHaveProperty('x-name');
        expect(onHookError.mock.calls).toEqual(Object.keys(given).map((name) => ['headers', new TypeError(`Header "${name}" cannot be sent and was dropped`)]));
        expect(unhandled).not.toHaveBeenCalled();
    });

    it('fastify 5: an error arrives, without its other headers, when Node has a reason of its own to refuse one', async () => {
        const app = Fastify({ http2: true });
        app.setErrorHandler(createApi({ onHookError }).fastify.errorHandler(quiet));
        app.get('/', async (_request, reply) => {
            reply.raw.setHeader('x-raw', '1');
            reply.headers({ 'x-reply': '1', 'content-language': ['it', 'en'] }); // HTTP/2 allows one value there
            throw new HttpError(409);
        });
        const left = vi.fn();
        app.addHook('onResponse', async (_request, reply) => { left(reply.getHeaders()); });
        await app.ready();
        const { headers, text, ...rest } = await ask(app.server);
        expect(rest).toEqual({ status: 409, code: 0 });
        expect(JSON.parse(text)).toMatchObject({ success: false, status_code: 409 });
        const ours = { 'content-type': 'application/json; charset=utf-8', 'content-length': String(text.length) };
        expect(Object.fromEntries(Object.entries(headers))).toEqual({ ':status': 409, date: expect.any(String), ...ours });
        expect(onHookError.mock.calls).toEqual([['headers', expect.objectContaining({ code: 'ERR_HTTP2_HEADER_SINGLE_VALUE' })]]);
        await vi.waitFor(() => { expect(left.mock.calls).toEqual([[{ ':status': 409, ...ours }]]); });
        expect(unhandled).not.toHaveBeenCalled();
    });

    it('fastify 5: half an answer does not look whole', async () => {
        const app = Fastify({ http2: true });
        app.setErrorHandler(createApi().fastify.errorHandler(quiet));
        app.get('/', async (_request, reply) => { reply.raw.write('half'); throw HttpError.badGateway(); });
        await app.ready();
        expect(await ask(app.server)).toMatchObject({ status: 200, text: 'half', code: http2.constants.NGHTTP2_INTERNAL_ERROR });
        expect(unhandled).not.toHaveBeenCalled();
    });

    it('fastify 5: who waits for the end of an answer to a HEAD hears of it', async () => {
        const app = Fastify({ http2: true });
        const closed = gate();
        app.setErrorHandler(createApi().fastify.errorHandler(quiet));
        app.get('/', async (_request, reply) => { reply.raw.on('close', closed.open).write('half'); await settle(); throw HttpError.badGateway(); });
        await app.ready();
        expect(await ask(app.server, 'HEAD')).toMatchObject({ status: 200, code: http2.constants.NGHTTP2_NO_ERROR });
        await closed.opened;
    });

    it.each([['koa 2', Koa2], ['koa 3', Koa]])('%s: the same, and half an answer does not look whole', async (_name, App) => {
        const start = (fail: (ctx: Koa.Context) => void) => {
            const app = new App();
            app.silent = true;
            app.use(createApi({ onHookError }).koa.errorHandler(quiet));
            app.use(async (ctx) => { fail(ctx); throw upgrade(); });
            return http2.createServer(app.callback());
        };
        expect(await ask(start(() => undefined))).toMatchObject({ status: 426, code: 0 });
        // So do those that were already set, such as the headers of another service.
        onHookError.mockClear();
        expect(await ask(start((ctx) => {
            ctx.set({ 'Keep-Alive': 'timeout=5', 'X-Name': 'Łukasz', 'X-Ok': '1' });
            ctx.set('Set-Cookie', ['a=1', 'b=Łódź']);
            try { ctx.res.writeHead(200); } catch { /* and now `:status` is among them */ }
        }))).toMatchObject({ status: 426, code: 0, headers: { 'x-ok': '1', 'set-cookie': ['a=1'] } });
        expect(onHookError.mock.calls.slice(ofConnection.length).map(([, error]) => (error as Error).message)).toEqual([
            'Header "keep-alive" cannot be sent and was dropped', 'Header "x-name" cannot be sent and was dropped', 'A value of header "set-cookie" cannot be sent and was dropped',
        ]);
        onHookError.mockClear();
        expect((await ask(start((ctx) => { ctx.set('X-Name', 'Łukasz'); ctx.res.write('half'); }))).code).toBe(http2.constants.NGHTTP2_INTERNAL_ERROR);
        expect(onHookError).toHaveBeenCalledTimes(ofConnection.length); // that header has left
        expect(unhandled).not.toHaveBeenCalled();
    });

    it('koa 3: a type that the handler had set as a list does not stop ours', async () => {
        const app = new Koa();
        app.use(createApi({ onHookError }).koa.errorHandler(quiet));
        app.use((ctx) => { ctx.res.setHeader('Content-Type', ['text/html']); throw HttpError.conflict(); });
        const res = await (await serve(app.callback()))('/');
        expect([res.status, res.headers.get('content-type')]).toEqual([409, 'application/json; charset=utf-8']);
    });

    it('koa 3: but in HTTP/1.1 Node has already looked at what was set, and sends it', async () => {
        const app = new Koa();
        app.use(createApi({ onHookError }).koa.errorHandler(quiet));
        app.use((ctx) => { ctx.set('Set-Cookie', ['a=1', undefined as never]); throw HttpError.conflict(); });
        const res = await (await serve(app.callback()))('/');
        expect([res.status, res.headers.getSetCookie()[0]]).toEqual([409, 'a=1']);
        expect(onHookError).not.toHaveBeenCalled();
    });

    it('hono 5: the platform tells, on Node, which protocol it is', async () => {
        const app = new Hono();
        app.onError(createApi({ onHookError }).hono.errorHandler(quiet));
        app.get('/', () => { throw upgrade(); });
        app.get('/set', (c) => { c.header('keep-alive', 'timeout=5'); c.header('x-name', 'a\u0001b'); c.header('x-ok', '1'); throw HttpError.notFound(); }); // Fetch takes them all
        const headers = async (url: string, names: string[], httpVersionMajor: number) => {
            const res = await app.request(url, {}, { incoming: { httpVersionMajor } });
            return names.map((name) => res.headers.get(name));
        };
        // A Worker has no Node behind it, and sends what Fetch has taken.
        expect((await app.request('/set')).headers.get('x-name')).toBe('a\u0001b');
        expect(await headers('/', ['upgrade', 'x-keep'], 1)).toEqual(['websocket', 'yes']);
        expect(await headers('/', ['upgrade', 'x-keep'], 2)).toEqual([null, 'yes']);
        expect(await headers('/set', ['keep-alive', 'x-name', 'x-ok'], 1)).toEqual(['timeout=5', null, '1']);
        expect(await headers('/set', ['keep-alive', 'x-name', 'x-ok'], 2)).toEqual([null, null, '1']);
    });
});

describe('fastify 5: an answer that a hook refuses', () => {
    const start = (config: BoundAdapterOptions = quiet, fastifyOptions: FastifyServerOptions = {}) => {
        const app = Fastify(fastifyOptions);
        app.setErrorHandler(createApi().fastify.errorHandler(config));
        return app;
    };

    it('because it does not match its schema is our failure, a 500 that is logged', async () => {
        const lines: string[] = [];
        const app = start({}, { logger: { level: 'error', stream: { write: (line: string) => { lines.push(line); } } } });
        // What @fastify/response-validation does.
        const invalid = Object.assign(new Error("response must have required property 'secret'"), {
            statusCode: 500, validation: [{ instancePath: '', message: "must have required property 'secret'", params: { missingProperty: 'secret' } }],
        });
        app.get('/orders/:id', { preSerialization: async (_request, reply) => { if (reply.statusCode === 200) { reply.code(500); throw invalid; } } }, async () => ({}));
        const res = await app.inject('/orders/42');
        expect(res.statusCode).toBe(500);
        expect(res.payload).not.toContain('secret');
        // Where only errors are logged, nothing else says which request it was.
        expect(JSON.parse(lines[0]!)).toMatchObject({ req: { method: 'GET', url: '/orders/42' }, err: { message: expect.stringContaining('secret') } });
    });

    it('whatever it is: ours arrives, not the text of the hook', async () => {
        const down = async () => { throw new Error('connect ECONNREFUSED secret:6379'); }; // a session store
        const app = start();
        app.addHook('onRequest', async (_request, reply) => { reply.header('x-cors', 'yes'); });
        app.get('/success', { onSend: down }, async () => ({ ok: true }));
        app.get('/error', { onSend: [async (_request, reply, payload) => { reply.header('content-encoding', 'gzip'); return payload; }, down] }, async () => { throw HttpError.notFound('No such order'); });
        app.get('/serialization', { preSerialization: down }, async () => ({ ok: true }));
        for (const [url, status] of [['/success', 500], ['/error', 404], ['/serialization', 500]] as const) {
            const res = await app.inject(url);
            expect(res.json(), url).toMatchObject({ success: false, status_code: status });
            expect(res, url).toMatchObject({ statusCode: status, headers: { 'x-cors': 'yes', 'content-type': 'application/json; charset=utf-8' } });
            expect(res.headers['content-encoding'], url).toBeUndefined();
            expect(res.payload, url).not.toContain('secret');
        }
    });

    const theirs = { 'X-Store': 'secret', 'Set-Cookie': ['store=secret'], Vary: 'secret', 'Content-Type': 'text/html', constructor: 'secret' };
    it.each<[string, () => unknown]>([
        ['an Error', () => new Error('secret store')],
        ['an Error with the answer of a service', () => Object.assign(new Error('secret store'), { statusCode: 503, headers: theirs })],
        ['the answer of a service', () => ({ status: 503, headers: theirs, data: 'secret store' })],
    ])('with what the other hooks say of it, such as a cookie, and nothing that the failure brings: %s', async (_what, failure) => {
        const sign = (text: unknown) => createHash('sha256').update(String(text)).digest('hex');
        const fail = async () => { throw failure(); };
        const app = start();
        app.addHook('onRequest', async (_request, reply) => { reply.headers({ vary: 'Origin', 'x-internal': 'secret' }); });
        app.addHook('onSend', async (_request, reply, payload) => {
            // `reply.clearCookie()` of @fastify/cookie, a signature, a header that is not for the client.
            reply.headers({ 'set-cookie': 'token=; Max-Age=0', 'x-signature': sign(payload), 'x-status': String(reply.statusCode), 'last-modified': 'now' }).removeHeader('x-internal');
            const { message } = JSON.parse(String(payload));
            if (message) reply.header('x-message', message);
        });
        const handler = async ({ url }: FastifyRequest, reply: FastifyReply) => {
            reply.header('set-cookie', url === '/onSend' ? ['a=1', 'b=2'] : 'a=1');
            throw new HttpError(412, { message: 'It has changed', headers: { ETag: '"v2"' } });
        };
        app.get('/onSend', { onSend: fail }, handler);
        app.get('/preSerialization', { preSerialization: fail }, handler);
        for (const url of ['/onSend', '/preSerialization']) {
            const res = await app.inject(url);
            expect(res, url).toMatchObject({ statusCode: 412, headers: { vary: 'Origin', etag: '"v2"', 'x-status': '412' } });
            expect(res.json().error.message).toBe('It has changed');
            expect(new Set(res.headers['set-cookie'])).toEqual(new Set([...(url === '/onSend' ? ['a=1', 'b=2'] : ['a=1']), 'token=; Max-Age=0']));
            if (url === '/onSend') expect(res.headers['x-signature']).toBe(sign(res.payload));
            for (const name of ['last-modified', 'constructor']) expect(Object.keys(res.headers), url).not.toContain(name);
            expect(JSON.stringify(res.headers) + res.payload, url).not.toContain('secret');
        }
    });

    it('with what only the response of Node has: the headers of @fastify/helmet, the cookie of a middleware', async () => {
        const startWith = async (...hooks: onSendAsyncHookHandler[]) => {
            const app = start();
            app.setNotFoundHandler(createApi().fastify.notFoundHandler(quiet));
            app.addHook('onRequest', async (_request, { raw }) => { raw.setHeader('X-Frame-Options', 'DENY').setHeader('Set-Cookie', 'csrf=ours'); });
            for (const hook of hooks) app.addHook('onSend', hook);
            app.get('/error', async () => { throw HttpError.unauthorized(); });
            app.get('/redirect', async (_request, reply) => reply.redirect('/users/Łukasz'));
            await app.ready();
            return serve((req, res) => { app.routing(req, res); });
        };
        const failing = await startWith(async () => { throw Object.assign(new Error('the store refuses'), { headers: { 'Set-Cookie': 'lb=secret' } }); });
        const healthy = await startWith(); // Node refuses that address: no hook has to fail
        for (const [send, url, status] of [[failing, '/nope', 404], [failing, '/error', 401], [healthy, '/redirect', 500]] as const) {
            const res = await send(url, { redirect: 'manual' });
            expect([res.status, res.json.status_code, res.headers.get('x-frame-options'), res.headers.getSetCookie()], url).toEqual([status, status, 'DENY', ['csrf=ours']]);
        }
    });

    it.each([1, 99])('the first one, also where Fastify asks us again: the hook fails %i times', async (times) => {
        const onError = vi.fn();
        const lines: string[] = [];
        const app = start({ onError }, { logger: { stream: { write: (line: string) => { lines.push(line); } } } });
        let failures = 0;
        app.addHook('onSend', async () => { if (failures-- > 0) throw Object.assign(new Error('the store refuses'), { statusCode: 403 }); });
        app.setNotFoundHandler(createApi().fastify.notFoundHandler(quiet));
        await app.register(async (plugin) => {
            plugin.setErrorHandler(createApi().fastify.errorHandler(quiet));
            plugin.get('/plugin', async () => { throw new HttpError(429, { message: 'Slow down', retryAfter: 7, headers: { ETag: '"v2"' } }); });
        });
        for (const [url, statusCode, message, headers] of [
            ['/plugin', 429, 'Slow down', { 'retry-after': '7', etag: '"v2"' }],
            ['/nope', 404, 'Route GET /nope not found', {}],
        ] as const) {
            failures = times;
            const res = await app.inject(url);
            expect(res, url).toMatchObject({ statusCode, headers });
            expect(res.json(), url).toMatchObject({ status_code: statusCode, error: { message } });
            expect(onError, url).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'the store refuses' }), expect.any(String));
            onError.mockClear();
        }
        // What Fastify logs of what we have told it
        expect(lines.join('')).toContain('A hook failed: the store refuses');
    });

    it('also when the hook has put into our own body what JSON cannot carry', async () => {
        const app = start();
        // The schema of a route can carry a BigInt. Our answer does not pass through it.
        app.addHook('preSerialization', async (_request, _reply, payload) => Object.assign(payload as object, { tenant: 7n }));
        app.get<{ Params: { id: string } }>('/users/:id', { schema: { response: { 200: { type: 'object', properties: { tenant: { type: 'integer' } } } } } }, async ({ params }) => {
            if (params.id !== '1') throw HttpError.notFound('No such user');
            return {};
        });
        expect((await app.inject('/users/1')).json()).toEqual({ tenant: 7 });
        const res = await app.inject('/users/2');
        expect([res.statusCode, res.json()]).toEqual([404, expect.objectContaining({ success: false, error: expect.objectContaining({ message: 'No such user' }) })]);
    });

    it.each<[string, (failure: () => Error | undefined) => onSendAsyncHookHandler | onSendHookHandler]>([
        ['rejects', (failure) => async () => { await settle(); const err = failure(); if (err) throw err; }],
        ['calls back', (failure) => (_request, _reply, payload, done) => { setImmediate(() => { const err = failure(); if (err) done(err); else done(null, payload); }); }],
    ])('also when a handler that does not return its `reply.send()` has a second answer on the way: the hook %s', async (_how, hook) => {
        const app = start();
        let failures = 0;
        app.addHook('onSend', hook(() => (failures-- > 0 ? new Error('connect ECONNREFUSED secret:6379') : undefined)) as onSendAsyncHookHandler);
        app.get('/created', async (_request, reply) => { reply.code(201).send({ id: 1 }); });
        app.get('/late', async (_request, reply) => { reply.send({ id: 1 }); throw HttpError.notFound('No such order'); });
        const uncaught = watchUncaught();
        await app.ready();
        const send = await serve((req, res) => { app.routing(req, res); });
        // The last time the store is back for the last of the four runs: what comes after ours is then not a failure.
        for (const [url, status, times] of [['/created', 500, 99], ['/late', 404, 99], ['/created', 500, 3]] as const) {
            failures = times;
            const res = await send(url);
            for (let i = 0; i < 10; i++) await settle(); // for the second one
            expect([res.status, res.json], url).toEqual([status, expect.objectContaining({ success: false, status_code: status })]);
            expect(res.text, url).not.toContain('secret');
        }
        expect(uncaught.mock.calls).toEqual([]);
    });

    // `const { error } = await db.from('audit').insert(row); if (error) throw error;`
    it.each<[string, () => unknown]>([
        ['the plain object of a database client', () => ({ code: '42501', message: 'secret store' })],
        ['the answer of a service', () => ({ status: 401, headers: { 'content-type': 'application/json; charset=utf-8', 'content-length': '2' }, data: 'secret store' })],
        ['a Response', () => new globalThis.Response('secret store', { status: 401 })],
        ['a text', () => 'secret store'],
        ['an Error of another realm, as those of Node are in Jest', () => runInNewContext("new Error('secret store')")],
    ])('also when the hook fails with %s, once or every time', async (_what, failure) => {
        const app = start();
        let failures = 0;
        const hook = async (_request: unknown, _reply: unknown, payload: unknown) => {
            if (!(payload instanceof Readable) && failures-- > 0) throw failure();
            return payload;
        };
        for (const name of ['onSend', 'preSerialization'] as const) {
            app.get(`/${name}/success`, { [name]: hook }, async () => ({ ok: true }));
            app.get(`/${name}/error`, { [name]: hook }, async () => { throw HttpError.notFound('No such order'); });
            // It leaves its headers on the response, with the type that ours has.
            app.get(`/${name}/stream`, { [name]: hook }, async (_request, reply) =>
                reply.type('application/json; charset=utf-8').send(new Readable({ read() { this.destroy(new Error('secret file')); } })));
        }
        const uncaught = watchUncaught();
        await app.ready();
        const send = await serve((req, res) => { app.routing(req, res); });
        for (const name of ['onSend', 'preSerialization']) {
            for (const [url, status] of [['success', 500], ['error', 404], ['stream', 500]] as const) {
                for (const times of [1, 2, 3, 99]) {
                    failures = times;
                    const res = await send(`/${name}/${url}`);
                    expect([res.status, res.json], `${name} ${url} ${times}`).toEqual([status, expect.objectContaining({ success: false, status_code: status })]);
                    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
                    expect(res.text).not.toContain('secret');
                }
            }
        }
        expect(uncaught.mock.calls).toEqual([]);
    });

    it('whole, when a hook streams it, as compression does, and a second answer fails in the meantime', async () => {
        const [begun, failed, done] = [gate(), gate(), gate()];
        const app = start();
        app.addHook('onSend', async (_request, _reply, payload) => {
            if (payload === '{"id":1}') throw new Error('secret store');
            // What Fastify sends when the handler has not returned its `reply.send()`, and then the text of its failure.
            if (payload === undefined) { await begun.opened; setImmediate(failed.open); throw new Error('secret store'); }
            if (String(payload).includes('A hook failed')) { await done.opened; return payload; }
            return Readable.from((async function* () { yield '{"ours":'; begun.open(); await failed.opened; yield 'true}'; setImmediate(done.open); })());
        });
        app.get('/', async (_request, reply) => { reply.send({ id: 1 }); });
        await app.ready();
        expect(await (await serve((req, res) => { app.routing(req, res); }))('/')).toMatchObject({ status: 500, text: '{"ours":true}' });
        await settle();
    });

    it('in place of an answer of Express too: `@fastify/express` says that it has left while the hooks still run', async () => {
        const app = start();
        app.addHook('onSend', async () => { throw new Error('connect ECONNREFUSED secret:6379'); });
        app.get('/', async (_request, reply) => {
            reply.raw.setHeader('X-Sendfile', '/secret.pdf').setHeader('ETag', '"v1"');
            Object.defineProperty(reply.raw, 'headersSent', { get: () => true, configurable: true });
            return reply.send('{}'); // `res.json({})`
        });
        await app.ready();
        const res = await (await serve((req, res) => { app.routing(req, res); }))('/');
        expect(res).toMatchObject({ status: 500, json: { success: false, status_code: 500 } });
        expect([res.headers.get('x-sendfile'), res.headers.get('etag')]).toEqual([null, null]);
        expect(res.text).not.toContain('secret');
    });

    it('as it is, also when the hook works again and the next one compresses what Fastify had to say', async () => {
        const app = start();
        let saves = 0;
        app.addHook('onSend', async (_request, _reply, payload) => { if (++saves <= 2) throw new Error('secret store'); return payload; });
        app.addHook('onSend', async (_request, reply, payload) => { reply.header('content-encoding', 'gzip'); return Readable.from([gzipSync(payload as string)]); });
        app.get('/', async () => ({ ok: true }));
        await app.ready();
        const res = await (await serve((req, res) => { app.routing(req, res); }))('/');
        expect(saves).toBe(3);
        expect(res).toMatchObject({ status: 500, json: { success: false, status_code: 500 } });
        expect(res.headers.get('content-length')).toBe(String(res.text.length));
    });

    it.each([undefined, 500])('nor does a header of the application that Node refuses end the process or the contract, or take the others with it (its own handler sets the status %s, then calls ours)', async (code) => {
        const app = Fastify();
        const handler = createApi().fastify.errorHandler(quiet);
        app.setErrorHandler((error, request, reply) => { if (code) reply.code(code); handler(error, request, reply); });
        const headers = { 'access-control-allow-origin': '*', 'x-name': 'Łukasz', 'set-cookie': 'a=1' };
        app.get('/ok', async (_request, reply) => { reply.headers(headers); return {}; });
        // Node has then already noted that there is no body, or that it goes in chunks.
        app.get('/empty', async (_request, reply) => reply.code(204).headers(headers).send());
        app.get('/empty/words', async (_request, reply) => { reply.raw.statusMessage = 'Deleted'; return reply.code(204).headers(headers).send(); });
        app.get('/chunks', async (_request, reply) => { reply.header('transfer-encoding', 'chunked').headers(headers); return {}; });
        app.get('/list', async (_request, reply) => { reply.headers({ ...headers, 'set-cookie': ['a=1', undefined, 'b=Łódź'] as never }); return {}; });
        app.get('/error', async (_request, reply) => { reply.headers(headers); throw HttpError.notFound('No such order'); });
        app.get('/hook', { onSend: async (_request, reply) => { reply.headers(headers); } }, async () => { throw HttpError.notFound('No such order'); });
        app.get('/hook/chunks', { onSend: async (_request, reply) => { reply.header('transfer-encoding', 'chunked').headers(headers); } }, async () => { throw HttpError.notFound('No such order'); });
        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);
        await app.ready();
        const send = await serve((req, res) => { app.routing(req, res); });
        for (const [url, status, message, cookies] of [
            ['/ok', 500, expect.any(String), 'a=1'],
            ['/empty', 500, expect.any(String), 'a=1'],
            ...(code ? [] : [['/empty/words', 500, expect.any(String), 'a=1'] as const]), // otherwise nothing says any more that it was empty
            ['/chunks', 500, expect.any(String), 'a=1'],
            ['/list', 500, expect.any(String), 'a=1'],
            ['/error', 404, 'No such order', 'a=1'],
            ['/hook', 404, 'No such order', 'a=1, a=1'], // it has run twice
            ['/hook/chunks', 404, 'No such order', 'a=1, a=1'],
        ] as const) {
            const res = await send(url, { signal: AbortSignal.timeout(5000) });
            expect(res, url).toMatchObject({ status, json: { success: false, status_code: status, error: { message } } });
            expect(res.headers.get('content-length'), url).toBe(String(res.text.length));
            expect(['access-control-allow-origin', 'x-name', 'set-cookie'].map((name) => res.headers.get(name)), url).toEqual(['*', null, cookies]);
        }
        process.off('unhandledRejection', unhandled);
        expect(unhandled).not.toHaveBeenCalled();
    });

    it('nor does a HEAD get a body, when Node has refused an answer or when somebody has renamed it to GET', async () => {
        const app = start();
        for (const [url, status] of [['/refused', 200], ['/refused/renamed', 200], ['/refused/empty', 204]] as const) {
            app.get(url, { onSend: async (_request, reply) => { reply.header('x-name', 'Łukasz'); } }, async (_request, reply) => reply.code(status).send({}));
        }
        app.get('/orders/:id', async () => { throw HttpError.notFound('No such order'); });
        await app.ready();
        const port = await listen((req, res) => {
            if (req.url?.endsWith('/renamed')) req.method = 'GET'; // Node has already seen what it was
            app.routing(req, res);
        });
        const socket = net.connect(port, '127.0.0.1');
        onTestFinished(() => { socket.destroy(); });
        let received = '';
        socket.on('data', (chunk) => { received += String(chunk); });
        socket.write(['HEAD /refused', 'HEAD /refused/renamed', 'HEAD /refused/empty', 'HEAD /orders/renamed', 'GET /orders/last'].map((line) => `${line} HTTP/1.1\r\nHost: a\r\n\r\n`).join(''));
        await vi.waitFor(() => { expect(received).toContain('No such order'); });
        const parts = received.split('\r\n\r\n');
        expect(parts.map((part) => part.split(' ', 2).join(' '))).toEqual(['HTTP/1.1 500', 'HTTP/1.1 500', 'HTTP/1.1 500', 'HTTP/1.1 404', 'HTTP/1.1 404', expect.stringMatching(/^{/)]);
    });

    it('and an error leaves without such a header, which is reported, also where a hook calls back and nobody would catch what Node throws', async () => {
        const onHookError = vi.fn();
        const app = Fastify();
        const unreadable = Proxy.revocable([], {});
        unreadable.revoke();
        app.setErrorHandler(createApi({ onHookError }).fastify.errorHandler(quiet));
        app.addHook('onSend', (_request, _reply, payload, done) => { setImmediate(done, null, payload); });
        app.get('/', async (_request, reply) => {
            reply.headers({ 'access-control-allow-origin': '*', 'x-name': 'Łukasz', 'x user': '1', 'x-query': Object.create(null), 'x-id': Symbol('7') as never, 'x-list': [undefined, 'Ł'] as never, 'x-proxy': unreadable.proxy as never, link: ['</a>', '</Ł>'], 'set-cookie': ['a=1', undefined, 'b=2'] as never, age: 7 });
            throw HttpError.notFound('No such order');
        });
        const uncaught = watchUncaught();
        await app.ready();
        const res = await (await serve((req, res) => { app.routing(req, res); }))('/');
        expect(res).toMatchObject({ status: 404, json: { error: { message: 'No such order' } } });
        expect(['access-control-allow-origin', 'x-name', 'x-query', 'x-list', 'link', 'set-cookie', 'age'].map((name) => res.headers.get(name))).toEqual(['*', null, null, null, '</a>', 'a=1, b=2', '7']);
        expect(onHookError.mock.calls).toEqual([
            ...['x-name', 'x user', 'x-query', 'x-id', 'x-list', 'x-proxy'].map((name) => ['headers', new TypeError(`Header "${name}" cannot be sent and was dropped`)]),
            ...['link', 'set-cookie'].map((name) => ['headers', new TypeError(`A value of header "${name}" cannot be sent and was dropped`)]),
        ]);
        expect(uncaught.mock.calls).toEqual([]);
    });

    it('and `onHookError` hears once of a header that a hook adds to an error, a 404 of ours included', async () => {
        const onHookError = vi.fn();
        const { fastify } = createApi({ onHookError });
        const app = Fastify();
        app.setErrorHandler(fastify.errorHandler(quiet));
        app.setNotFoundHandler(fastify.notFoundHandler(quiet));
        app.addHook('onSend', async (_request, reply) => { reply.headers({ 'x-name': 'Łukasz', 'x-ok': '1' }); });
        app.get('/', async () => { throw HttpError.notFound('No such order'); });
        await app.ready();
        const send = await serve((req, res) => { app.routing(req, res); });
        for (const url of ['/', '/unknown']) {
            onHookError.mockClear();
            const res = await send(url);
            expect([res.status, res.json.success, res.headers.get('x-ok')], url).toEqual([404, false, '1']);
            expect(onHookError.mock.calls, url).toEqual([['headers', new TypeError('Header "x-name" cannot be sent and was dropped')]]);
        }
    });

    it.each<[string, FastifyServerOptions, ((reply: FastifyReply) => void)?]>([
        ['Fastify', { handlerTimeout: 50 }],
        ['the application', {}, (reply) => { setTimeout(() => { reply.raw.destroy(); }, 50); }],
        ['the application, which says why', {}, (reply) => { setTimeout(() => { reply.raw.destroy(new Error('too slow')); }, 50); }],
    ])('and a time limit still cuts the one that a middleware never ends: that of %s', async (_whose, options, limit) => {
        const app = start(quiet, options);
        app.addHook('onRequest', async (_request, reply) => {
            reply.raw.end = () => reply.raw; // it waits for a store that does not answer
            limit?.(reply);
        });
        app.addHook('onSend', async () => { throw new Error('the store is down'); });
        app.get('/', async () => ({}));
        await app.ready();
        const send = await serve((req, res) => { app.routing(req, res); });
        await expect(send('/', { signal: AbortSignal.timeout(5000) })).rejects.toThrow(/terminated|fetch failed/);
    });

    it('as it is, while `reply.raw` is still the response for the hooks that run on the text of the failure', async () => {
        const app = start({ ...quiet, problem: true });
        const raws: unknown[] = [];
        const closed = vi.fn();
        // What a plugin keeps for a request can be under `reply.raw`: it has to find it again, to give back a connection.
        for (const hook of ['onRequest', 'onSend', 'onResponse'] as const) app.addHook(hook as 'onSend', async (_request, { raw }) => { raws.push(raw); });
        app.addHook('onSend', async (_request, { raw }, payload) => {
            if (!String(payload).includes('A hook failed')) throw new Error('secret store');
            raw.setHeader('X-Hook', 'yes').on('close', closed);
            raw.statusMessage = 'Not Here';
            raw.statusCode = 200;
            await new Promise<unknown>((done) => { raw.writeHead(200).write('by hand', done); }); // what it writes there is not for the client
            return payload;
        });
        app.get('/', async () => { throw HttpError.notFound('No such order'); });
        await app.ready();
        const port = await listen((req, res) => { app.routing(req, res); });
        const res = await fetch(`http://127.0.0.1:${port}`);
        expect([res.status, res.statusText, res.headers.get('x-hook'), res.headers.get('content-type')]).toEqual([404, 'Not Here', 'yes', 'application/problem+json']);
        expect(await res.json()).toMatchObject({ status: 404, detail: 'No such order' });
        await vi.waitFor(() => { expect(closed).toHaveBeenCalledTimes(1); });
        expect(raws).toHaveLength(4);
        expect(new Set(raws).size).toBe(1);
    });

    it('with the type that the error has chosen', async () => {
        const app = start();
        app.addHook('onSend', async () => { throw new Error('the store is down'); });
        app.get('/', async () => { throw new HttpError(409, { headers: { 'Content-Type': 'application/vnd.api+json' } }); });
        expect((await app.inject('/')).headers['content-type']).toBe('application/vnd.api+json');
    });

    it('and a hook gets back what it has taken for each answer, in the callback of `end()`', async () => {
        const app = start();
        let busy = 0;
        app.addHook('onSend', async (_request, { raw }) => {
            const { end } = raw;
            busy++;
            raw.end = ((text: string) => end.call(raw, text, 'utf8', () => { busy--; })) as typeof end;
        });
        app.addHook('onSend', async () => { throw new Error('the store is down'); });
        app.get('/', async () => { expect(busy).toBe(0); throw HttpError.notFound('No such order'); });
        await app.ready();
        const res = await (await serve((req, res) => { app.routing(req, res); }))('/');
        expect(res).toMatchObject({ status: 404, json: { error: { message: 'No such order' } } });
        await vi.waitFor(() => { expect(busy).toBe(0); });
    });

    it('with its headers where Fastify puts those of any answer: on the reply, and next to the status', async () => {
        // There @idempot/fastify-middleware reads what it gives again to a client that tries again, and a middleware that adds to a body changes its length.
        const seen: object[] = [];
        const app = start({ ...quiet, problem: true });
        app.addHook('onRequest', async (_request, reply) => {
            const { raw } = reply;
            const { writeHead, end } = raw.setHeader('x-frame-options', 'DENY');
            raw.writeHead = ((status: number, headers: Record<string, string>) => {
                seen.push({ ...headers }, reply.getHeaders());
                headers['content-length'] = String(Number(headers['content-length']) + 1);
                return writeHead.call(raw, status, headers);
            }) as typeof writeHead;
            raw.end = ((text: string) => end.call(raw, `${text}\n`, 'utf8')) as typeof end;
        });
        app.addHook('onSend', async (_request, reply, payload) => {
            reply.header('x-user', 'Łukasz').header('etag', `"${String(payload).length}"`).header('x-hook', 'yes');
            throw new Error('the store is down');
        });
        app.addHook('onResponse', async (_request, reply) => { seen.push(reply.getHeaders()); });
        app.get('/', async () => { throw HttpError.notFound('No such order'); });
        await app.ready();
        const res = await (await serve((req, res) => { app.routing(req, res); }))('/');
        expect(res).toMatchObject({ status: 404, json: { detail: 'No such order' } });
        const head = { 'content-type': 'application/problem+json', 'content-length': String(res.text.length - 1), 'x-hook': 'yes' };
        const all = { ...head, 'x-frame-options': 'DENY' };
        await vi.waitFor(() => { expect(seen).toEqual([head, all, all]); });
    });

    it('and what nobody can write is cut: a `statusMessage` that Node refuses, a head that a hook has sent past us', async () => {
        const onHookError = vi.fn();
        const app = Fastify();
        app.setErrorHandler(createApi({ onHookError }).fastify.errorHandler(quiet));
        app.get('/words', async (_request, reply) => { reply.raw.statusMessage = 'Zamówienie przyjęte'; return {}; });
        const onSend = async (_request: unknown, { raw }: FastifyReply, payload: unknown) => {
            if (!String(payload).includes('A hook failed')) throw new Error('the store is down');
            Reflect.apply(http.ServerResponse.prototype.writeHead, raw, [200]);
            Reflect.apply(http.ServerResponse.prototype.write, raw, ['half']);
            return payload;
        };
        app.get('/begun', { onSend }, async () => { throw HttpError.notFound('No such order'); });
        const uncaught = watchUncaught();
        await app.ready();
        const send = await serve((req, res) => { app.routing(req, res); });
        await expect(send('/words', { signal: AbortSignal.timeout(10_000) })).rejects.toThrow('fetch failed');
        expect(onHookError.mock.calls).toEqual([['headers', expect.objectContaining({ code: 'ERR_INVALID_CHAR' })]]);
        await expect(send('/begun', { signal: AbortSignal.timeout(10_000) })).rejects.toThrow(/terminated|fetch failed/);
        expect(onHookError).toHaveBeenCalledTimes(1);
        expect(uncaught.mock.calls).toEqual([]);
    });
});

describe('fastify 5: an error that comes when the answer has begun', () => {
    const start = (hook?: onSendHookHandler | onSendAsyncHookHandler, options: FastifyServerOptions = {}) => {
        const app = Fastify(options);
        app.setErrorHandler(createApi().fastify.errorHandler(quiet));
        if (hook) app.addHook('onSend', hook as onSendHookHandler);
        return app;
    };

    const hooks: Array<[string, onSendHookHandler?]> = [
        ['without a hook'],
        ['with one that waits, as that of a session', (_request, _reply, payload, done) => { setTimeout(done, 1, null, payload); }],
        ['with one that makes a stream of a text', (_request, _reply, payload, done) => { done(null, typeof payload === 'string' ? Readable.from([payload]) : payload); }],
        ['with one that does so and wants a text', (_request, _reply, payload, done) => { if (payload === undefined) done(new TypeError('no text')); else done(null, typeof payload === 'string' ? Readable.from([payload]) : payload); }],
    ];
    it.each(hooks.flatMap(([what, hook]) => [['Fastify', what, hook] as const, ['`@fastify/express`', what, hook] as const]))('cuts it: in %s, %s', async (host, _what, hook) => {
        const clientErrorHandler = vi.fn();
        const app = start(hook, { clientErrorHandler });
        if (host !== 'Fastify') {
            // It gives the response a `headersSent` of its own, which tells only whether Express has answered.
            app.addHook('onRequest', async (_request, reply) => { Object.defineProperty(reply.raw, 'headersSent', { get: () => false, configurable: true }); });
        }
        app.get('/raw', async (_request, reply) => { reply.raw.write('half'); throw HttpError.badGateway(); });
        // The commonest mistake: it is too late for a status.
        app.get('/status', async (_request, reply) => { reply.raw.write('half'); reply.raw.writeHead(500); });
        const rows = async function* () { yield 'id;name\n'; await settle(); throw new Error('the upstream is gone'); };
        app.get('/stream', async (_request, reply) => reply.send(Readable.from(rows())));
        app.get('/file', async (_request, reply) => reply.header('Content-Disposition', 'attachment').send(Readable.from(rows())));
        const uncaught = watchUncaught();
        const address = await app.listen({ port: 0, host: '127.0.0.1' });
        onTestFinished(() => app.close());
        for (const path of ['/raw', '/status', '/stream', '/file']) {
            await expect(fetch(address + path, { signal: AbortSignal.timeout(10_000) }).then((res) => res.text()), path).rejects.toThrow(/terminated|fetch failed/);
        }
        await expect(fetch(`${address}/raw`, { method: 'HEAD', signal: AbortSignal.timeout(10_000) })).rejects.toThrow('fetch failed');
        await expect(app.inject('/status')).rejects.toThrow('response destroyed before completion'); // a test sees it too
        await new Promise((resolve) => setTimeout(resolve, 20)); // for what the hooks still do
        expect(uncaught.mock.calls).toEqual([]);
        expect(clientErrorHandler).not.toHaveBeenCalled(); // it was not the client
    });

    it('also when there was a second one, and the hooks fail on both', async () => {
        const app = start(async () => { await settle(); throw new Error('the store is down'); });
        // It calls back after its answer, so the handler runs as well.
        const preHandler: preHandlerHookHandler = (_request, reply, done) => { reply.code(401).send('no'); done(); };
        app.get('/', { preHandler }, async (_request, reply) => { reply.raw.write('half'); reply.raw.writeHead(500); });
        const uncaught = watchUncaught();
        await app.ready();
        const send = await serve((req, res) => { app.routing(req, res); });
        await expect(send('/', { signal: AbortSignal.timeout(10_000) })).rejects.toThrow(/terminated|fetch failed/);
        for (let i = 0; i < 10; i++) await settle(); // for the other one
        expect(uncaught.mock.calls).toEqual([]);
    });

    it('at once: a hook that never calls back does not keep it open', async () => {
        const app = start(() => undefined);
        app.get('/', async (_request, reply) => { reply.raw.write('half'); throw HttpError.badGateway(); });
        await app.ready();
        const send = await serve((req, res) => { app.routing(req, res); });
        await expect(send('/', { signal: AbortSignal.timeout(10_000) })).rejects.toThrow(/terminated|fetch failed/);
    });

    it.each([['a stream', Readable.from], ['a web stream', ReadableStream.from]])('leaves it the time of the hooks when Fastify has only tried to send a second one: %s', async (_what, from) => {
        const [begun, done] = [gate(), gate()];
        let empty = 0;
        const app = start(async (_request: unknown, _reply: unknown, payload: unknown) => {
            if (payload !== undefined) return payload;
            // What Fastify sends for a handler that does not return its `reply.send()`.
            await (empty++ === 0 ? begun : done).opened;
            return 'nothing';
        });
        app.get('/', async (_request, reply) => {
            const parts = async function* () { yield Buffer.from('first,'); begun.open(); await settle(); yield Buffer.from('last'); setImmediate(done.open); };
            reply.send(from(parts()));
        });
        const uncaught = watchUncaught();
        await app.ready();
        expect(await (await serve((req, res) => { app.routing(req, res); }))('/')).toMatchObject({ status: 200, text: 'first,last' });
        for (let i = 0; i < 5; i++) await settle(); // for the second one
        expect([empty, uncaught.mock.calls]).toEqual([2, []]);
    });

    it('nor cuts an answer that has ended, of which a part can still be on its way', async () => {
        const done = gate();
        const app = start(async (_request: unknown, _reply: unknown, payload: unknown) => {
            if (payload !== '{}') await settle();
            if (payload !== undefined) return payload;
            await done.opened;
            throw new Error('the store is down'); // for the second one
        });
        const big = 'x'.repeat(20_000_000);
        app.get('/sent', async (_request, reply) => { reply.send(big); done.open(); });
        // Fastify cannot send the second one, and this one ends before the hooks do.
        app.get('/by-hand', async (_request, reply) => { reply.raw.write('x'); setImmediate(() => { reply.raw.end(big); done.open(); }); return {}; });
        await app.ready();
        const send = await serve((req, res) => { app.routing(req, res); });
        expect((await send('/sent')).text).toHaveLength(20_000_000);
        expect((await send('/by-hand')).text).toHaveLength(20_000_001);
    });

    it('nor writes after its end: with a trailer Fastify writes a text before it ends the answer', async () => {
        const ended = gate();
        const app = start((_request, _reply, payload, done) => {
            if (payload !== undefined) done(null, payload);
            else void ended.opened.then(() => { done(null, 'nothing'); }); // for the second one
        });
        const big = 'x'.repeat(20_000_000);
        app.get('/', async (_request, reply) => {
            reply.trailer('x-sum', async () => '1').raw.write('x');
            setImmediate(() => { reply.raw.end(big); ended.open(); });
            return {};
        });
        const uncaught = watchUncaught();
        await app.ready();
        expect((await (await serve((req, res) => { app.routing(req, res); }))('/')).text).toHaveLength(20_000_001);
        expect(uncaught.mock.calls).toEqual([]);
    });
});

describe('a middleware that compresses our answer takes its length away', () => {
    /** Asks twice, on one connection if it can. */
    const ask = async (listener: RequestListener) => {
        const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
        onTestFinished(() => { agent.destroy(); });
        const port = await listen(listener);
        const once = () => new Promise((resolve, reject) => {
            const req = http.get({ port, agent }, (res) => {
                res.resume().on('end', () => { resolve([res.statusCode, res.headers['transfer-encoding'], req.reusedSocket]); });
            }).on('error', reject);
        });
        return [await once(), await once()];
    };
    // Node must then send it in chunks. If it cannot, only the end of the connection says where the body ends.
    const kept = [[422, 'chunked', false], [422, 'chunked', true]];
    const fail = () => { throw HttpError.validation([{ field: 'a', message: 'Required' }]); };

    it.each([['express 4', express4], ['express 5', express]])('%s: the connection is kept', async (_name, create) => {
        const app = create();
        app.use((_req, res, next) => {
            const { writeHead } = res;
            // At the last moment, as `compression` does.
            res.writeHead = ((...args: Parameters<typeof writeHead>) => { res.removeHeader('Content-Length'); return writeHead.apply(res, args); }) as typeof writeHead;
            next();
        });
        app.get('/', fail);
        app.use(createApi().express.errorHandler(quiet));
        expect(await ask(app)).toEqual(kept);
    });

    it.each([['koa 2', Koa2], ['koa 3', Koa]])('%s: the connection is kept', async (_name, App) => {
        const app = new App();
        // As `koa-compress`, before our handler.
        app.use(async (ctx, next) => { await next(); ctx.body = Readable.from([JSON.stringify(ctx.body)]); });
        app.use(createApi().koa.errorHandler(quiet));
        app.use(fail);
        expect(await ask(app.callback())).toEqual(kept);
    });
});

describe.each([['express 4', express4], ['express 5', express]])('%s: what Express does by itself', (_name, create) => {
    it('cuts an answer that fails half way and prints the error, and onError is told', async () => {
        const print = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const onError = vi.fn();
        const { express: adapter } = createApi();
        for (const options of [{ onError }, {}]) {
            const app = create().set('env', 'production');
            app.get('/', (_req, res) => { res.set('ETag', '"v1"').write('half'); throw new Error('disk failure'); });
            app.use(adapter.errorHandler(options));
            await expect((await serve(app))('/')).rejects.toThrow();
        }
        expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 500, message: 'disk failure' }), undefined);
        expect(print.mock.calls.map(([text]) => String(text).split('\n')[0])).toEqual(['Error: disk failure', 'Error: disk failure']);
        print.mockRestore();
    });
});

describe.each([['koa 2', Koa2], ['koa 3', Koa]])('%s', (_name, App) => {
    it('names the path that the client asked for, also inside a mounted application', async () => {
        const { koa: adapter } = createApi();
        const app = new App();
        app.use(async (ctx, next) => { ctx.path = ctx.path.slice('/api'.length); await next(); }); // koa-mount
        app.use(adapter.errorHandler(quiet));
        app.use(adapter.notFoundHandler());
        expect((await (await serve(app.callback()))('/api/nope?token=secret')).json.error.message).toBe('Route GET /api/nope not found');
    });
});

describe.each([['hono 4', hono4], ['hono 5', hono5]])('%s', (_name, hono) => {
    it('answers a middleware that fails after the answer was made', async () => {
        const afterwards: Record<string, (res: globalThis.Response) => unknown> = {
            'nobody touched it': () => undefined,
            'it was read': (res) => res.text(),
            'it is being read': (res) => { res.body!.getReader(); },
        };
        for (const [what, touch] of Object.entries(afterwards)) {
            const onError = vi.fn();
            const app = new hono.Hono();
            app.onError(createApi().hono.errorHandler({ onError }));
            app.use(async (c, next) => { c.header('X-Cors', 'yes'); await next(); await touch(c.res); throw new Error('boom'); });
            // The headers of an answer of fetch() cannot be changed.
            app.get('/proxy', async () => fetch('data:application/json,{"from":"upstream"}'));
            app.get('/own', (c) => { c.header('Content-Encoding', 'br'); c.header('Set-Cookie', 'a=1', { append: true }); c.header('Set-Cookie', 'b=2', { append: true }); return c.text('own'); });
            for (const path of ['/proxy', '/own']) {
                const res = await app.request(path);
                expect(await res.json(), `${path}: ${what}`).toMatchObject({ success: false, status_code: 500 });
                expect(res.status).toBe(500);
                expect(res.headers.get('content-encoding')).toBeNull();
                expect(res.headers.getSetCookie()).toEqual(path === '/own' ? ['a=1', 'b=2'] : []);
            }
            expect(onError).toHaveBeenCalledTimes(2);
        }
    });

    it('answers also when what the handler made cannot even be read, and onError is told', async () => {
        const refuse = () => { throw new TypeError('Invalid response status code 204'); };
        const onError = vi.fn();
        const app = new hono.Hono();
        app.onError(createApi().hono.errorHandler({ onError }));
        app.use(async (c, next) => { await next(); c.header('Set-Cookie', 'sid=1'); });
        app.delete('/', (c) => {
            // What `c.json(kit.noContent(), 204)` is with Hono's server for Node, which leaves it to the first reader to find out.
            c.res = Object.defineProperties(new globalThis.Response(), { body: { get: refuse }, headers: { get: refuse } });
            return undefined as never;
        });
        const res = await app.request('/', { method: 'DELETE' });
        expect([res.status, await res.json()]).toEqual([500, expect.objectContaining({ success: false, status_code: 500 })]);
        expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'Invalid response status code 204' }), undefined);
    });

    it('sends the answer that an HTTPException carries when that is not an error, such as a redirect', async () => {
        const onError = vi.fn();
        const app = new hono.Hono();
        app.onError(createApi().hono.errorHandler({ onError }));
        app.use(async (c, next) => { c.header('X-Cors', 'yes'); await next(); });
        app.get('/', (c) => { throw new hono.HTTPException(302, { res: c.redirect('/login') }); });
        app.get('/deep', () => { throw new hono.HTTPException(302, { res: new globalThis.Response(null, { status: 302, headers: { Location: '/login' } }) }); }); // without a `c`
        for (const path of ['/', '/deep']) {
            const res = await app.request(path);
            expect([res.status, res.headers.get('location'), res.headers.get('x-cors')], path).toEqual([302, '/login', 'yes']);
        }
        expect(onError).not.toHaveBeenCalled();
    });
});

describe('hono 5', () => {
    it('logs what was thrown, which Hono wraps when it is not an Error', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const app = new Hono();
        app.onError(createApi().hono.errorHandler());
        app.get('/thrown', () => { throw { message: 'duplicate key', code: '23505' }; });
        app.get('/cause', () => { throw new Error('Cannot save the user', { cause: { message: 'duplicate key' } }); });
        for (const path of ['/thrown', '/cause']) {
            log.mockClear();
            expect((await app.request(path)).status).toBe(500);
            expect(log.mock.calls.join(), path).toContain('duplicate key');
        }
        log.mockRestore();
    });
});
