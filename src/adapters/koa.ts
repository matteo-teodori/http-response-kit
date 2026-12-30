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

/** Minimal structural view of a Koa context */
export interface KoaLikeContext {
    status?: number;
    body?: unknown;
    method?: string;
    path?: string;
    headerSent?: boolean;
    /** `false` when a handler took over the raw response */
    respond?: boolean;
    headers?: Record<string, unknown>;
    request?: { headers?: Record<string, unknown> };
    response?: { get(name: string): unknown };
    req?: { aborted?: boolean };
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
            const payload = buildErrorPayload(err, {
                requestId: extractRequestId(ctx.request?.headers ?? ctx.headers, options.requestIdHeader),
                aborted: ctx.req?.aborted,
                getHeader: (name) => ctx.response?.get(name),
                removeHeader: (name) => ctx.remove?.(name),
                // co-body's mark on a body that does not parse. A SyntaxError with a status proves
                // nothing by itself: superagent makes one of an upstream's answer.
                isNative: ({ name, status, body }) => name === 'SyntaxError' && status === 400 && typeof body === 'string',
                // Ours rather than the original: Koa's listener ignores errors that have `status: 404`
                // or `expose: true`, and an upstream's error can have both.
                log: (error) => ctx.app?.emit?.('error', error, ctx),
            }, options);

            ctx.status = payload.status;
            ctx.set('Content-Type', payload.contentType);
            for (const [name, value] of Object.entries(payload.headers)) {
                ctx.set(name, value);
            }
            ctx.body = payload.body;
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
        throw status === 404 ? routeNotFound(ctx.method, ctx.path) : new HttpError(status, { retryAfter: null });
    };
}
