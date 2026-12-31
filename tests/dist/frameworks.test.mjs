/**
 * The built adapters on the real frameworks, each behind a server of its own, in both module
 * formats. What they answer depends on how Node behaves when a socket fails, a call times out
 * or a client leaves, and that is not the same in every version.
 */
import test from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const [major] = process.versions.node.split('.').map(Number);
const formats = { ESM: (path) => import(path), CommonJS: async (path) => require(path) };

/** Starts a server until the end of the test, and gives its port. */
async function listen(t, listener) {
    const server = http.createServer(listener).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    return server.address().port;
}

/** Reads a body bit by bit, and says when it has begun. */
let begun = () => {};
const drain = async (body) => { for await (const _chunk of body) begun(); };

/*
 * Every framework gets the same `routes`, all GET, and three of its own:
 * POST /json, whose body is parsed; POST /upload, whose body is drained; and none for the rest.
 */
const express = (name) => async ({ errorHandler, notFoundHandler, asyncHandler }, routes, options) => {
    const create = require(name);
    const app = create();
    for (const [path, handler] of Object.entries(routes)) app.get(path, asyncHandler(async (_req, res) => { res.json(await handler()); }));
    app.post('/json', create.json(), (_req, res) => { res.json({}); });
    app.post('/upload', asyncHandler((req) => drain(req)));
    app.use(notFoundHandler());
    app.use(errorHandler(options));
    return app;
};

const fastify = async ({ errorHandler, notFoundHandler }, routes, options) => {
    const app = require('fastify')({ logger: { level: 'error', stream: { write: (line) => { console.error(line); } } } });
    app.setErrorHandler(errorHandler(options));
    app.setNotFoundHandler(notFoundHandler(options));
    for (const [path, handler] of Object.entries(routes)) app.get(path, async () => handler());
    app.post('/json', async () => ({}));
    app.addContentTypeParser('text/plain', (_request, payload, done) => { done(null, payload); });
    app.post('/upload', async (request) => { await drain(request.body); });
    await app.ready();
    return (req, res) => { app.routing(req, res); };
};

const koa = (name) => async ({ errorHandler, notFoundHandler }, routes, options) => {
    const app = new (require(name))();
    app.use(errorHandler(options));
    app.use(notFoundHandler());
    app.use(async (ctx) => {
        if (ctx.path in routes) ctx.body = await routes[ctx.path]();
        if (ctx.path === '/json') ctx.throw(400, 'Unexpected end of JSON input'); // Koa has no parser: this is how they fail
        if (ctx.path === '/upload') await drain(ctx.req);
    });
    return app.callback();
};

const hono = (name) => async ({ errorHandler, notFoundHandler }, routes, options) => {
    const app = new (require(name).Hono)();
    app.onError(errorHandler(options));
    app.notFound(notFoundHandler(options));
    for (const [path, handler] of Object.entries(routes)) app.get(path, async (c) => c.json(await handler()));
    app.post('/json', require(`${name}/validator`).validator('json', (value) => value), (c) => c.json({}));
    return async (req, res) => { // what @hono/node-server does, as far as it is needed here
        const body = [];
        for await (const chunk of req) body.push(chunk);
        const answer = await app.fetch(new Request(`http://localhost${req.url}`, {
            method: req.method, headers: req.headers, body: body.length === 0 ? null : Buffer.concat(body),
        }));
        res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(await answer.text());
    };
};

const frameworks = {
    'express 4': ['express', express('express4')],
    'express 5': ['express', express('express')],
    'fastify 5': ['fastify', fastify],
    'koa 2': ['koa', koa('koa2')],
    'koa 3': ['koa', koa('koa')],
    'hono 4': ['hono', hono('hono4')],
    'hono 5': ['hono', hono('hono')],
};

for (const [name, [family, mount]] of Object.entries(frameworks)) {
    for (const [format, load] of Object.entries(formats)) {
        test(`${name}, ${format}`, { skip: name === 'hono 5' && major < 22 && 'Hono 5 needs Node 22' }, async (t) => {
            const { HttpError, createApi, createResponseKit } = await load('http-response-kit');
            const silent = await listen(t, () => {});
            const closed = await new Promise((resolve) => {
                const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
            });
            const routes = {
                '/ok': () => createResponseKit().ok({ id: 1 }),
                '/limited': () => { throw HttpError.tooManyRequests('Slow down', 7); },
                '/bug': () => { throw new Error('secret table'); },
                '/down': () => fetch(`http://127.0.0.1:${closed}/`),
                '/slow': () => fetch(`http://127.0.0.1:${silent}/`, { signal: AbortSignal.timeout(20) }),
            };
            const start = async (adapter, options) => {
                const port = await listen(t, await mount(adapter, routes, options));
                return { port, send: async (path, init) => {
                    const answer = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { 'x-request-id': 'r-1' }, ...init });
                    const text = await answer.text();
                    return { status: answer.status, headers: answer.headers, text, json: JSON.parse(text) };
                } };
            };

            await t.test('with createApi()', async (t) => {
                const told = [];
                let tell = () => {};
                const onError = (error, id) => { told.push([error.code, error.message, id]); tell(); };
                const { port, send } = await start(createApi()[family], { onError });

                await t.test('a route that works', async () => {
                    const { status, json } = await send('/ok');
                    assert.deepStrictEqual([status, json.success, json.data, told], [200, true, { id: 1 }, []]);
                });
                await t.test('an HttpError, with its header and the id of the request', async () => {
                    const { status, headers, json } = await send('/limited');
                    assert.deepStrictEqual([status, headers.get('retry-after'), json.retry_after, json.request_id], [429, '7', 7, 'r-1']);
                    assert.strictEqual(json.error.message, 'Slow down');
                });
                await t.test('a bug: the text is for onError, not for the client', async () => {
                    told.length = 0;
                    const { status, text } = await send('/bug');
                    assert.strictEqual(status, 500);
                    assert.doesNotMatch(text, /secret/);
                    assert.deepStrictEqual(told, [[500, 'secret table', 'r-1']]);
                });
                await t.test('an upstream that is down, and one that does not answer', async () => {
                    const down = await send('/down');
                    assert.deepStrictEqual([down.status, down.json.error.code], [502, 'ECONNREFUSED']);
                    assert.doesNotMatch(down.text, /127\.0\.0\.1/);
                    const slow = await send('/slow');
                    assert.deepStrictEqual([slow.status, slow.json.error.code], [504, 'ETIMEDOUT']);
                });
                await t.test('a route that does not exist, a body that does not parse', async () => {
                    const { status, json } = await send('/nope?token=secret');
                    assert.deepStrictEqual([status, json.error.message], [404, 'Route GET /nope not found']);
                    assert.strictEqual((await send('/json', { method: 'POST', body: '{"a":', headers: { 'content-type': 'application/json' } })).status, 400);
                });
                await t.test('a client that hangs up is not a failure of ours', { skip: family === 'hono' && 'its server is not a dependency' }, async (t) => {
                    t.mock.method(console, 'error', () => {}); // Koa itself prints that the request was cut
                    told.length = 0;
                    const reading = new Promise((resolve) => { begun = resolve; });
                    const heard = new Promise((resolve) => { tell = resolve; });
                    const client = net.connect(port, '127.0.0.1');
                    client.write('POST /upload HTTP/1.1\r\nHost: a\r\nContent-Type: text/plain\r\nContent-Length: 500\r\n\r\nhalf');
                    await reading;
                    client.destroy();
                    await heard;
                    assert.strictEqual(told[0][0], 400);
                });
            });

            await t.test('with the adapter of the subpath, Problem Details and no onError', async (t) => {
                const module = await load(`http-response-kit/${family}`);
                const adapter = family === 'express' ? module : { errorHandler: module[`${family}ErrorHandler`], notFoundHandler: module[`${family}NotFoundHandler`] };
                const { send } = await start(adapter, { kit: createResponseKit({ format: 'problem' }) });
                const log = t.mock.method(console, 'error', () => {});

                const { status, headers, json } = await send('/limited');
                assert.deepStrictEqual([status, headers.get('retry-after'), json.title, json.detail], [429, '7', 'Too Many Requests', 'Slow down']);
                assert.match(headers.get('content-type'), /^application\/problem\+json/);
                assert.strictEqual(log.mock.callCount(), 0); // nothing unexpected yet

                assert.doesNotMatch((await send('/bug')).text, /secret/);
                const logged = log.mock.calls.map((call) => call.arguments.join(' ')).join('\n');
                assert.match(logged, /secret table/);
                assert.match(logged, /frameworks\.test\.mjs/); // the line that failed
            });
        });
    }
}

for (const [format, load] of Object.entries(formats)) {
    test(`fastify 5, ${format}: a request that does not match its schema`, async () => {
        const { fastify: adapter } = (await load('http-response-kit')).createApi();
        const onError = adapter.errorHandler({ onError: () => {} });
        const app = require('fastify')({ frameworkErrors: onError });
        app.setErrorHandler(onError);
        app.post('/', { schema: { body: { type: 'object', required: ['email'] } } }, async () => ({}));
        const refused = await app.inject({ method: 'POST', url: '/', payload: {} });
        assert.strictEqual(refused.statusCode, 422);
        assert.deepStrictEqual(refused.json().error.errors.map(({ field }) => field), ['email']);
        assert.strictEqual((await app.inject('/%zz')).json().status_code, 400);
    });

    test(`${format}: each request keeps its own id across its awaits`, async (t) => {
        const { HttpError, createResponseKit } = await load('http-response-kit');
        const context = (await load('http-response-kit/context')).createRequestContext();
        const kit = createResponseKit({ requestIdProvider: () => context.getRequestId() });
        const port = await listen(t, (req, res) => context.run({ requestId: req.headers['x-request-id'] }, async () => {
            await new Promise((resolve) => setTimeout(resolve, Math.random() * 20));
            res.end(JSON.stringify([kit.ok(1).request_id, kit.error(HttpError.notFound()).request_id]));
        }));
        await Promise.all(Array.from({ length: 50 }, async (_, i) => {
            const answer = await fetch(`http://127.0.0.1:${port}/`, { headers: { 'x-request-id': `r-${i}` } });
            assert.deepStrictEqual(await answer.json(), [`r-${i}`, `r-${i}`]);
        }));
    });
}
