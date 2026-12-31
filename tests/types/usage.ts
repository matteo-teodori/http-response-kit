/**
 * Code that has to compile, checked by `npm run typecheck` and never run: the wiring of the
 * README against the REAL types of the frameworks, and the usages the types once refused.
 */
import express, { type Request, type RequestHandler, type Response } from 'express';
import Fastify from 'fastify';
import Koa from 'koa';
import { Hono } from 'hono';
import { Hono as Hono4 } from 'hono4';
import { createApi, createErrorCatalog, createResponseKit, HttpError } from '../../src';
import type { ErrorResponseConfig, HttpErrorOptions, KitConfig, ProblemOptions, SuccessResponseConfig } from '../../src';
import { asyncHandler, errorHandler, notFoundHandler, type AdapterOptions } from '../../src/adapters/express';
import { fastifyErrorHandler, fastifyNotFoundHandler } from '../../src/adapters/fastify';
import { honoErrorHandler, honoNotFoundHandler } from '../../src/adapters/hono';
import { koaErrorHandler, koaNotFoundHandler } from '../../src/adapters/koa';
import { createRequestContext } from '../../src/context';

const bound = createApi();

export const app = express();
app.get('/:id', asyncHandler(async (req, res) => { res.json(req.params.id); }));
app.get('/:id', asyncHandler(async (req: Request<{ id: string }>, res: Response) => res.json(req.params.id)));
const typed: RequestHandler<{ id: string }> = (req, res) => { res.json(req.params.id.toUpperCase()); };
app.get('/:id', asyncHandler(typed));
app.delete('/:id', bound.express.asyncHandler(async (_req, res) => { res.status(204).end(); }));
app.use(notFoundHandler(), errorHandler(), bound.express.notFoundHandler(), bound.express.errorHandler());

const handler = fastifyErrorHandler();
export const fastify = Fastify({ frameworkErrors: handler });
fastify.setErrorHandler(handler);
fastify.setNotFoundHandler(fastifyNotFoundHandler());
fastify.setErrorHandler(bound.fastify.errorHandler());
fastify.setNotFoundHandler(bound.fastify.notFoundHandler());

export const koa = new Koa();
koa.use(koaErrorHandler()).use(koaNotFoundHandler()).use(bound.koa.errorHandler()).use(bound.koa.notFoundHandler());
export const written: Koa.Middleware[] = [koaErrorHandler(), koaNotFoundHandler()]; // stricter than `use()`

export const hono = new Hono<{ Bindings: { KEY: string } }>();
hono.onError(honoErrorHandler());
hono.notFound(honoNotFoundHandler());
hono.onError(bound.hono.errorHandler());
hono.notFound(bound.hono.notFoundHandler());
export const hono4 = new Hono4();
hono4.onError(honoErrorHandler());
hono4.notFound(honoNotFoundHandler());

// A wrapper around an adapter, with a hook that is async and one that returns something.
export const logged = (options: AdapterOptions) => errorHandler({ ...options, onError: async (err) => { await fetch(err.message); } });
const seen: HttpError[] = [];
errorHandler({ onError: (err) => seen.push(err) });

// What a `catch` gives, and a request context described by an interface, or without an id.
try { app.listen(); } catch (err) { throw new HttpError(502, { cause: err }); }
interface Context { requestId?: string; userId: number }
export const userId = createRequestContext<Context>().get()?.userId;
export const tenantId = createRequestContext<{ tenantId: string }>().get()?.tenantId;
// @ts-expect-error an id that `requestIdProvider` could not use
createRequestContext<{ requestId: number }>();

// Every option takes an explicit `undefined`, which `exactOptionalPropertyTypes` tells from an absent one.
type Refusing<T> = { [K in keyof T]-?: undefined extends Required<T>[K] ? never : K }[keyof T];
type None<T extends never> = T;
export type Options = None<
    Refusing<KitConfig> | Refusing<HttpErrorOptions> | Refusing<SuccessResponseConfig> |
    Refusing<ErrorResponseConfig> | Refusing<ProblemOptions> | Refusing<AdapterOptions>
>;
declare const maybe: string | undefined;
createResponseKit().paginatedCursor([1], { nextCursor: null, prevCursor: maybe });
createErrorCatalog({ GONE: { status: 410, message: maybe } }).GONE(maybe);
