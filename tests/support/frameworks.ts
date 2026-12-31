/**
 * The adapters mounted on the REAL frameworks, reached over real requests.
 *
 * tests/adapters.test.ts uses mocks, and a mock accepts anything: malformed JSON
 * answered with a 500 went through that suite for two releases. This file is also
 * type-checked, so the wiring shown in the README is known to compile.
 */
import { onTestFinished } from 'vitest';
import { createRequire } from 'node:module';
import http, { type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import Fastify from 'fastify';
import { Hono } from 'hono';
import { Hono as Hono4 } from 'hono4';
import Koa from 'koa';
import { createApi, type BoundAdapterOptions } from '../../src/api';
import type { KitConfig } from '../../src/types';

// No types under these aliases: the newer major describes what is used here.
const require = createRequire(import.meta.url);
export const express4 = require('express4') as typeof express;
export const Koa2 = require('koa2') as typeof Koa;

export interface Answer { status: number; headers: Headers; text: string; json: any }
export type Send = (path: string, init?: RequestInit) => Promise<Answer>;

export async function read(res: Response): Promise<Answer> {
    const text = await res.text();
    let json: unknown;
    try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, headers: res.headers, text, json };
}

/** Serves `listener` on a free port until the test ends. */
export async function listen(listener: RequestListener): Promise<number> {
    const server = http.createServer(listener);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => { server.closeAllConnections(); server.close(); });
    return (server.address() as AddressInfo).port;
}

export async function serve(listener: RequestListener): Promise<Send> {
    const base = `http://127.0.0.1:${await listen(listener)}`;
    return async (path, init) => read(await fetch(base + path, init));
}

export interface Setup {
    config?: KitConfig;
    /** Adapter options. A quiet `onError` is the default: most tests fail on purpose. */
    options?: BoundAdapterOptions;
    /** What the handler of `GET /fail` does. It can set headers on the response before failing. */
    fail?: (setHeader: (name: string, value: string) => void) => unknown;
}

const quiet: BoundAdapterOptions = { onError: () => undefined };
const bind = ({ config, options = quiet }: Setup) => ({ api: createApi({ includeTimestamp: false, ...config }), options });

const onExpress = (create: typeof express) => async (setup: Setup): Promise<Send> => {
    const { api, options } = bind(setup);
    const app = create();
    app.get('/fail', api.express.asyncHandler(async (_req, res) => { await setup.fail?.((name, value) => { res.setHeader(name, value); }); }));
    app.use(api.express.notFoundHandler());
    app.use(api.express.errorHandler(options));
    return serve(app);
};

const onKoa = (App: typeof Koa) => async (setup: Setup): Promise<Send> => {
    const { api, options } = bind(setup);
    const app = new App();
    app.use(api.koa.errorHandler(options));
    app.use(api.koa.notFoundHandler());
    app.use(async (ctx) => { if (ctx.path === '/fail') await setup.fail?.((name, value) => { ctx.set(name, value); }); });
    return serve(app.callback());
};

const onHono = (App: typeof Hono) => async (setup: Setup): Promise<Send> => {
    const { api, options } = bind(setup);
    const app = new App();
    app.onError(api.hono.errorHandler(options));
    app.notFound(api.hono.notFoundHandler(options));
    app.use(async (_c, next) => { await next(); }); // any middleware: with one, Hono merges the headers in another way
    app.get('/fail', async (c) => { await setup.fail?.((name, value) => { c.header(name, value); }); return c.text('no failure'); });
    return async (path, init) => read(await app.request(path, init));
};

const onFastify = async (setup: Setup): Promise<Send> => {
    const { api, options } = bind(setup);
    // Its log goes to console.error, where the other frameworks write theirs.
    const app = Fastify({ logger: { level: 'error', stream: { write: (line: string) => { console.error(line); } } } });
    app.setErrorHandler(api.fastify.errorHandler(options));
    app.setNotFoundHandler(api.fastify.notFoundHandler(options));
    app.get('/fail', async (_request, reply) => { await setup.fail?.((name, value) => { reply.header(name, value); }); });
    await app.ready();
    return serve((req, res) => app.routing(req, res));
};

/** Every supported framework, wired as in the README. Each entry starts an app and returns its client. */
export const frameworks: Record<string, (setup: Setup) => Promise<Send>> = {
    'express 4': onExpress(express4),
    'express 5': onExpress(express),
    'fastify 5': onFastify,
    'koa 2': onKoa(Koa2),
    'koa 3': onKoa(Koa),
    'hono 4': onHono(Hono4 as unknown as typeof Hono),
    'hono 5': onHono(Hono),
};
