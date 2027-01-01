/**
 * HTTP Response Kit - Koa adapter
 *
 * Zero-dependency (structural typing, no `koa` types needed).
 *
 * @example
 * ```ts
 * import Koa from 'koa';
 * import { koaErrorHandler, koaNotFoundHandler } from 'http-response-kit/koa';
 *
 * const app = new Koa();
 * app.use(koaErrorHandler());    // register FIRST
 * app.use(koaNotFoundHandler()); // right after
 * // ...other middleware...
 * ```
 *
 * @module adapters/koa
 */

import { HttpError } from '../errors/HttpError';
import { claimedStatus } from '../errors/own-status';
import { buildErrorPayload, extractRequestId, routeNotFound, type AdapterOptions } from './shared';

export type { AdapterOptions };

/** Minimal structural view of a Koa context */
export interface KoaLikeContext {
    status?: number;
    body?: unknown;
    method?: string;
    path?: string;
    originalUrl?: string;
    headerSent?: boolean;
    /** `false` when a handler took over the raw response */
    respond?: boolean | undefined;
    headers?: Record<string, unknown>;
    request?: { headers?: Record<string, unknown> };
    response?: { get(name: string): unknown; headers?: Record<string, unknown> };
    req?: { aborted?: boolean; socket?: { destroyed?: boolean }; httpVersionMajor?: number };
    res?: { writableEnded?: boolean; destroy?(error?: Error): unknown };
    app?: { emit?(event: string, ...args: any[]): unknown };
    set(name: string, value: string): void;
    remove?(name: string): void;
}

/**
 * Koa error-handling middleware. Register it as the FIRST middleware so it
 * wraps everything downstream.
 */
export function koaErrorHandler(options: AdapterOptions = {}) {
    return async (ctx: KoaLikeContext, next: () => Promise<unknown>): Promise<void> => {
        try {
            await next();
        } catch (err) {
            const isHttp2 = ctx.req?.httpVersionMajor === 2;
            const payload = buildErrorPayload(err, {
                requestId: extractRequestId(ctx.request?.headers ?? ctx.headers, options.requestIdHeader),
                // `aborted` alone is not enough: a request whose body has been read is complete, and stays so.
                aborted: ctx.req?.aborted || ctx.req?.socket?.destroyed,
                isHttp2,
                getHeader: (name) => ctx.response?.get(name),
                // In HTTP/2 Node looks at some only when the answer leaves, and Koa then sends a 500 of its own.
                getHeaders: () => (isHttp2 && !ctx.headerSent ? ctx.response?.headers ?? {} : {}),
                setHeader: (name, value) => ctx.set(name, value),
                removeHeader: (name) => ctx.remove?.(name),
                // co-body's mark on a body that does not parse. A SyntaxError with a status proves
                // nothing by itself: superagent makes one of an upstream's answer.
                isNative: ({ name, status, body }) => name === 'SyntaxError' && status === 400 && typeof body === 'string',
                // Ours rather than the original: Koa's listener ignores errors that have `status: 404`
                // or `expose: true`, and an upstream's error can have both.
                log: (error) => ctx.app?.emit?.('error', error, ctx),
            }, options);

            if (ctx.headerSent) {
                // An error added to what has left would make a corrupt body that looks complete.
                // Cut it, unless the handler has already ended it. In HTTP/2 that takes an error: without
                // one the stream closes as if it were complete. In HTTP/1.1 it would be one more in the log.
                if (!ctx.res?.writableEnded) ctx.res?.destroy?.(isHttp2 ? new Error('The answer was cut') : undefined);
                return;
            }

            ctx.respond = true; // a handler that took over the raw response did not answer
            // The type of the answer that was not given. Koa 3 reads it while it takes our body, and fails on a list, such as
            // what `headers.raw()` of node-fetch gives.
            ctx.remove?.('Content-Type');
            ctx.status = payload.status;
            // The text, for the `null` that a transformer can return: of the value itself Koa makes a 204.
            ctx.body = payload.body ?? 'null';
            // After the body: given an object, Koa 2 sets the type to application/json again.
            ctx.set('Content-Type', payload.contentType);
            for (const [name, value] of Object.entries(payload.headers)) {
                ctx.set(name, value);
            }
        }
    };
}

/**
 * Koa middleware for what nobody answered: an unknown route (404), or a bare status such as the
 * 405 of `router.allowedMethods()`. Register it right after `koaErrorHandler()`, which formats
 * what this one throws.
 */
export function koaNotFoundHandler() {
    return async (ctx: KoaLikeContext, next: () => Promise<unknown>): Promise<void> => {
        await next();
        const isAnswered = ctx.headerSent || ctx.respond === false || (ctx.body !== undefined && ctx.body !== null);
        const status = claimedStatus({ status: ctx.status }); // Koa starts from a 404
        if (isAnswered || status === undefined) return;
        throw status === 404 ? routeNotFound(ctx.method, ctx.originalUrl ?? ctx.path) : new HttpError(status, { retryAfter: null });
    };
}
