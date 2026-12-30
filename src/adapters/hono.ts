/**
 * HTTP Response Kit - Hono adapter
 *
 * Zero-dependency (structural typing, no `hono` types needed).
 *
 * @example
 * ```ts
 * import { Hono } from 'hono';
 * import { honoErrorHandler } from 'http-response-kit/hono';
 *
 * const app = new Hono();
 * app.onError(honoErrorHandler());
 * ```
 *
 * @module adapters/hono
 */

import { buildErrorPayload, extractRequestId, logToConsole, type AdapterOptions } from './shared';

/** Minimal structural view of a Hono context */
export interface HonoLikeContext {
    req: { header(name: string): string | undefined; raw?: { signal?: { aborted: boolean } } };
    res?: { headers: { get(name: string): string | null } };
    header?(name: string, value?: string): unknown;
    json(body: unknown, status?: number, headers?: Record<string, string>): unknown;
}

/**
 * Hono `onError` handler producing consistent JSON (or RFC 9457) bodies.
 * An `HTTPException` keeps its status, its message and the headers of its response.
 */
export function honoErrorHandler(options: AdapterOptions = {}) {
    return (err: unknown, c: HonoLikeContext): unknown => {
        const payload = buildErrorPayload(err, {
            requestId: extractRequestId({ id: c.req.header(options.requestIdHeader ?? 'x-request-id') }, 'id'),
            aborted: c.req.raw?.signal?.aborted,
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
