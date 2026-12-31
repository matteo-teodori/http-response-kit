/**
 * HTTP Response Kit - Express adapter
 *
 * Zero-dependency (structural typing, no `@types/express` needed).
 *
 * @example
 * ```ts
 * import express from 'express';
 * import { errorHandler, notFoundHandler } from 'http-response-kit/express';
 *
 * const app = express();
 * // ...routes...
 * app.use(notFoundHandler());
 * app.use(errorHandler({ onError: (e, id) => logger.error({ err: e, requestId: id }) }));
 * ```
 *
 * @module adapters/express
 */

import { HttpError } from '../errors/HttpError';
import { buildErrorPayload, extractRequestId, logToConsole, routeNotFound, type AdapterOptions } from './shared';

export type { AdapterOptions };

/** Minimal structural view of an Express request */
export interface ExpressLikeRequest {
    headers?: Record<string, unknown>;
    method?: string;
    originalUrl?: string;
    url?: string;
    aborted?: boolean;
    socket?: { destroyed?: boolean };
    app?: { get?(setting: string): any };
}

/** Minimal structural view of an Express response */
export interface ExpressLikeResponse {
    headersSent?: boolean;
    statusCode?: number;
    status(code: number): ExpressLikeResponse;
    getHeader?(name: string): unknown;
    setHeader(name: string, value: string): unknown;
    removeHeader?(name: string): unknown;
    json(body: unknown): unknown;
}

export type ExpressErrorHandler = (
    err: unknown,
    req: ExpressLikeRequest,
    res: ExpressLikeResponse,
    next: (err?: unknown) => void
) => void;

/**
 * Express error-handling middleware. Register it LAST (after all routes).
 * Converts any thrown/forwarded error into a consistent JSON (or RFC 9457) body,
 * sets error headers (Retry-After, ...), and echoes the request id.
 */
export function errorHandler(options: AdapterOptions = {}): ExpressErrorHandler {
    return (err, req, res, next) => {
        const isTooLate = res.headersSent === true;
        const payload = buildErrorPayload(err, {
            requestId: extractRequestId(req.headers, options.requestIdHeader),
            // `aborted` alone is not enough: a request whose body has been read is complete, and stays so.
            aborted: req.aborted || req.socket?.destroyed,
            status: () => res.statusCode,
            getHeader: (name) => res.getHeader?.(name),
            removeHeader: (name) => { if (!isTooLate) res.removeHeader?.(name); },
            // The router's mark on a path parameter that does not decode. Bodies have `expose`.
            isNative: ({ name, status }) => name === 'URIError' && status === 400,
            // As Express itself, which says nothing when the `env` of the app is "test".
            log: (error) => { if (!isTooLate && req.app?.get?.('env') !== 'test') logToConsole(error); },
        }, options);

        if (isTooLate) {
            // Express cuts the answer that has begun, and writes the error on the console.
            next(err);
            return;
        }

        res.setHeader('Content-Type', payload.contentType);
        for (const [name, value] of Object.entries(payload.headers)) {
            res.setHeader(name, value);
        }

        res.status(payload.status).json(payload.body);
    };
}

/**
 * An async-capable Express route handler, as far as this library is concerned.
 * `asyncHandler()` takes handlers with Express's own types, or with none.
 */
export type ExpressAsyncHandler = (
    req: ExpressLikeRequest,
    res: ExpressLikeResponse,
    next: (err?: unknown) => void
) => void | Promise<unknown>;

/**
 * Wrap an async Express route handler so a rejected promise is forwarded to
 * `next()` (and therefore to `errorHandler()`), instead of becoming an
 * unhandled rejection that crashes the process.
 *
 * Express 4 does NOT await handlers, so `async (req, res) => { throw ... }`
 * escapes the error pipeline entirely — this is the framework's most common
 * footgun. Express 5 handles rejected promises natively and does not need this;
 * `express-async-errors` is an alternative global shim.
 *
 * Express cannot pass its types through a wrapper: parameters without a type are
 * `any`, those that you annotate (`req: Request<{ id: string }>`) are checked.
 *
 * @example
 * ```ts
 * import { asyncHandler } from 'http-response-kit/express';
 * app.get('/users/:id', asyncHandler(async (req, res) => {
 *   const user = await findUser(req.params.id);
 *   if (!user) throw HttpError.notFound('User not found');
 *   res.json(api.ok(user));
 * }));
 * ```
 */
export function asyncHandler<Req = any, Res = any>(
    handler: (req: Req, res: Res, next: (err?: unknown) => void) => unknown
): (req: Req, res: Res, next: (err?: unknown) => void) => void {
    return (req, res, next) => {
        Promise.resolve()
            .then(() => handler(req, res, next))
            // To Express `next()` without an error means "carry on": a guard that rejects with
            // nothing would let the request through. Express 5 makes the same substitution.
            .catch((err: unknown) => next(err || new Error('Rejected without a reason')));
    };
}

/**
 * Express catch-all 404 middleware. Register it after all routes,
 * before `errorHandler()`.
 */
export function notFoundHandler(message?: string) {
    return (req: ExpressLikeRequest, _res: ExpressLikeResponse, next: (err?: unknown) => void): void => {
        next(message === undefined ? routeNotFound(req.method, req.originalUrl ?? req.url) : HttpError.notFound(message));
    };
}
