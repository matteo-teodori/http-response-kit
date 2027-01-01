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
    /** Whether an answer has already been made */
    finalized?: boolean;
    res?: any;
    header?(name: string, value?: string): unknown;
    newResponse?(data: any, init: any): any;
    json(body: any, status?: any, headers?: Record<string, string>): any;
}

/** The answer that a function deep down gives by throwing: `new HTTPException(302, { res: c.redirect('/login') })`. */
function thrownAnswer(err: unknown): any {
    try {
        const { status, getResponse } = Object(err) as { status?: unknown; getResponse?: unknown };
        return typeof getResponse === 'function' && Number(status) < 400 ? getResponse.call(err) : undefined;
    } catch {
        return undefined; // an error that cannot be read: `buildErrorPayload` copes with it
    }
}

/** The headers of an answer, unless it cannot be read: Hono's server for Node finds out only then that a 204 has a body. */
function headersOf(answer: Response): Headers | undefined {
    try {
        return answer.headers;
    } catch {
        return undefined;
    }
}

/**
 * Hono `onError` handler producing consistent JSON (or RFC 9457) bodies.
 * An `HTTPException` keeps its status, its message and, of the headers of its response,
 * those that belong to an error, such as `WWW-Authenticate`. One that carries a redirect
 * is an answer: it is sent as it is.
 */
export function honoErrorHandler(options: AdapterOptions = {}) {
    // `any` is Hono's `Response`, which cannot be named without its types.
    return (err: unknown, c: HonoLikeContext): any => {
        const answer = thrownAnswer(err);
        if (answer) return c.newResponse?.(answer.body, answer) ?? answer;

        // A middleware failed after the answer was made. That answer cannot be edited when it comes from
        // `fetch()` or its body is being read: keep only its headers, which ours is built on.
        if (c.finalized && c.res) {
            const headers = headersOf(c.res);
            c.res = undefined; // or Hono reads the old one again, to merge the two
            c.res = new Response(null, headers && { headers });
        }

        // On Node the connection says whether the client is still there. In version 1 of Hono's server a look at the
        // signal begins to read the body: when nobody goes on, the next request on that connection is lost.
        const { incoming } = c.env ?? {};
        const isThere = incoming?.socket?.destroyed === false && !incoming.aborted;
        const { signal } = isThere ? {} : c.req.raw ?? {};
        const payload = buildErrorPayload(err, {
            // The id of Hono's own middleware first: it is the header, unless that was not acceptable.
            requestId:
                requestIdOf(c.get?.('requestId')) ?? requestIdOf(c.req.header(options.requestIdHeader ?? 'x-request-id')),
            aborted: signal?.aborted,
            abortReason: signal?.reason,
            isHttp2: incoming?.httpVersionMajor === 2,
            getHeader: (name) => c.res?.headers.get(name),
            // Fetch takes some that Node, where there is one, refuses when the answer leaves: a `Keep-Alive` in HTTP/2.
            getHeaders: () => Object.fromEntries((incoming && c.res?.headers.entries?.()) ?? []),
            removeHeader: (name) => c.header?.(name, undefined),
            // An HTTPException, recognized as Hono's own handler does. Its headers are in its `res`.
            isNative: ({ getResponse }) => typeof getResponse === 'function',
            nativeHeaders: ({ res }) => (res as { headers?: unknown } | undefined)?.headers,
            log: logToConsole,
        }, options);

        // Once there is a `c.res`, and reading its headers made one, Hono puts those over the headers of the
        // answer that we return: a `Retry-After`, or the cookie that ends a session, would be the old one.
        for (const name of Object.keys(payload.headers)) c.header?.(name, undefined);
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
