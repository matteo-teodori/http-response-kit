/**
 * What every adapter promises, checked on every supported framework (see
 * tests/support/frameworks.ts for why mocks are not enough).
 */
import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import express from 'express';
import Fastify from 'fastify';
import Koa from 'koa';
import { createApi } from '../src/api';
import { HttpError } from '../src/errors/HttpError';
import { express4, frameworks, Koa2, serve } from './support/frameworks';

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe.each(Object.entries(frameworks))('%s', (_name, start) => {
    it('sends an HttpError: status, message, headers, request id', async () => {
        const send = await start({ fail: () => { throw HttpError.tooManyRequests('Slow down', 7); } });
        const res = await send('/fail', { headers: { 'x-request-id': 'r-1' } });
        expect(res.status).toBe(429);
        expect(res.headers.get('content-type')).toMatch(/^application\/json/);
        expect(res.headers.get('retry-after')).toBe('7');
        expect(res.json).toMatchObject({ success: false, status_code: 429, retry_after: 7, request_id: 'r-1', error: { message: 'Slow down' } });
    });

    it('hides an unknown error, and gives it to onError', async () => {
        const onError = vi.fn();
        const send = await start({ options: { onError }, fail: () => { throw new Error('secret dsn'); } });
        const res = await send('/fail', { headers: { 'x-request-id': 'r-2' } });
        expect(res.status).toBe(500);
        expect(res.text).not.toContain('secret');
        expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 500, message: 'secret dsn' }), 'r-2');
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

describe.each([['express 4', express4], ['express 5', express]])('%s: asyncHandler()', (_name, create) => {
    it('never lets a request through after an empty rejection', async () => {
        const { express: adapter } = createApi();
        const app = create();
        app.get('/admin', adapter.asyncHandler(() => Promise.reject()) as never, (_req: Request, res: Response) => { res.json({ secret: true }); });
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
