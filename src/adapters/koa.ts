/**
 * HTTP Response Kit - Koa adapter
 *
 * Zero-dependency (structural typing, no `koa` types needed).
 *
 * @example
 * ```ts
 * import Koa from 'koa';
 * import { koaErrorHandler } from 'http-response-kit/koa';
 *
 * const app = new Koa();
 * app.use(koaErrorHandler()); // register FIRST
 * // ...other middleware...
 * ```
 *
 * @module adapters/koa
 */

import { buildErrorPayload, extractRequestId, type AdapterOptions } from './shared';

/** Minimal structural view of a Koa context */
export interface KoaLikeContext {
    status?: number;
    body?: unknown;
    headers?: Record<string, unknown>;
    request?: { headers?: Record<string, unknown> };
    response?: { get(name: string): unknown };
    req?: { aborted?: boolean };
    set(name: string, value: string): void;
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
                // co-body's mark on a body that does not parse. A SyntaxError with a status proves
                // nothing by itself: superagent makes one of an upstream's answer.
                isNative: ({ name, status, body }) => name === 'SyntaxError' && status === 400 && typeof body === 'string',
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
