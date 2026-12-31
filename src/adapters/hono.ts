/**
 * HTTP Response Kit - Hono adapter
 *
 * Zero-dependency (structural typing, no `hono` types needed).
 *
 * @example
 * ```ts
 * import { Hono } from 'hono';
 * import { honoErrorHandler, honoNotFoundHandler } from 'http-response-kit/hono';
 *
 * const app = new Hono();
 * app.onError(honoErrorHandler());
 * app.notFound(honoNotFoundHandler());
 * ```
 *
 * @module adapters/hono
 */

import { buildErrorPayload, logToConsole, requestIdOf, routeNotFound, type AdapterOptions } from './shared';

export type { AdapterOptions };

/** Minimal structural view of a Hono context */
export interface HonoLikeContext {
    req: {
        header(name: string): string | undefined;
        method?: string;
        path?: string;
        raw?: { signal?: { aborted: boolean; reason?: unknown } };
    };
    /** What the platform gives. On Node it has the request of `node:http` */
    env?: any;
    /** Reads what middleware stored: Hono's own `requestId()` keeps the id under that name */
    get?(key: any): unknown;
    res?: { headers: { get(name: string): string | null } };
    header?(name: string, value?: string): unknown;
    json(body: any, status?: any, headers?: Record<string, string>): any;
}

/**
 * Hono `onError` handler producing consistent JSON (or RFC 9457) bodies.
 * An `HTTPException` keeps its status, its message and, of the headers of its response,
 * those that belong to an error, such as `WWW-Authenticate`.
 */
export function honoErrorHandler(options: AdapterOptions = {}) {
    // `any` is Hono's `Response`, which cannot be named without its types.
    return (err: unknown, c: HonoLikeContext): any => {
        const { signal } = c.req.raw ?? {};
        const payload = buildErrorPayload(err, {
            // The id of Hono's own middleware first: it is the header, unless that was not acceptable.
            requestId:
                requestIdOf(c.get?.('requestId')) ?? requestIdOf(c.req.header(options.requestIdHeader ?? 'x-request-id')),
            aborted: signal?.aborted,
            abortReason: signal?.reason,
            isHttp2: c.env?.incoming?.httpVersionMajor === 2,
            getHeader: (name) => c.res?.headers.get(name),
            removeHeader: (name) => c.header?.(name, undefined),
            // An HTTPException, recognized as Hono's own handler does. Its headers are in its `res`.
            isNative: ({ getResponse }) => typeof getResponse === 'function',
            nativeHeaders: ({ res }) => (res as { headers?: unknown } | undefined)?.headers,
            log: logToConsole,
        }, options);

        return c.json(payload.body, payload.status, {
            'Content-Type': payload.contentType,
            ...payload.headers,
        });
    };
}

/** Hono `notFound` handler producing a consistent 404 body */
export function honoNotFoundHandler(options: AdapterOptions = {}) {
    const answer = honoErrorHandler(options);
    return (c: HonoLikeContext): any => answer(routeNotFound(c.req.method, c.req.path), c);
}
