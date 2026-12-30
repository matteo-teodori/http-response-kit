/**
 * HTTP Response Kit - Fastify adapter
 *
 * Zero-dependency (structural typing, no `fastify` types needed).
 *
 * @example
 * ```ts
 * import Fastify from 'fastify';
 * import { fastifyErrorHandler, fastifyNotFoundHandler } from 'http-response-kit/fastify';
 *
 * const app = Fastify();
 * app.setErrorHandler(fastifyErrorHandler());
 * app.setNotFoundHandler(fastifyNotFoundHandler());
 * ```
 *
 * @module adapters/fastify
 */

import { HttpError } from '../errors/HttpError';
import { claimedStatus, type ForeignError } from '../errors/own-status';
import { buildErrorPayload, extractRequestId, type AdapterOptions } from './shared';

/** Minimal structural view of a Fastify request */
export interface FastifyLikeRequest {
    headers?: Record<string, unknown>;
    method?: string;
    url?: string;
    /** Fastify's own request id */
    id?: string | number;
    raw?: { aborted?: boolean };
    log?: { error(details: object, message: string): void };
}

/** Minimal structural view of a Fastify reply */
export interface FastifyLikeReply {
    statusCode?: number;
    status(code: number): FastifyLikeReply;
    getHeader?(name: string): unknown;
    header(name: string, value: string): FastifyLikeReply;
    removeHeader?(name: string): unknown;
    send(body: unknown): unknown;
}

/** Shape of Fastify AJV validation errors */
interface FastifyValidationError {
    validation?: Array<{ instancePath?: string; message?: string; keyword?: string }>;
    statusCode?: number;
    message?: string;
}

/** The status that our reply already has for this error, if somebody chose it */
function statusOf(reply: FastifyLikeReply, error: ForeignError): number | undefined {
    const header = (name: string): unknown => reply.getHeader?.(name);
    const claimed = claimedStatus(error);
    // @fastify/basic-auth and @fastify/rate-limit throw an error that has only a status, exactly
    // like an SDK, but first they write the header that goes with it. (A ban is a 403.)
    const isUnauthorized = claimed === 401 && header('www-authenticate') !== undefined;
    // Other limiters write the delay on every answer, next to the number of requests that are left.
    const left = Number(header('x-ratelimit-remaining') ?? header('ratelimit-remaining') ?? 0);
    const isLimited = (claimed === 403 || claimed === 429) && header('retry-after') !== undefined && left === 0;
    if (isUnauthorized || isLimited) {
        return claimed;
    }
    // With a subscriber on its diagnostics channel, as Sentry has, Fastify copies onto the reply
    // the status of the error, or a 500, before it calls us. That is nobody's choice.
    const { status, statusCode } = error;
    return [status, statusCode, 500].some((code) => Number(code) === reply.statusCode) ? undefined : reply.statusCode;
}

/** Sends the error, whoever found it */
function answer(error: unknown, request: FastifyLikeRequest, reply: FastifyLikeReply, options: AdapterOptions): void {
    const payload = buildErrorPayload(error, {
        requestId:
            extractRequestId(request.headers, options.requestIdHeader) ??
            (request.id !== undefined ? String(request.id) : undefined),
        aborted: request.raw?.aborted,
        status: (foreign) => statusOf(reply, foreign),
        getHeader: (name) => reply.getHeader?.(name),
        removeHeader: (name) => reply.removeHeader?.(name),
        // The name that @fastify/error gives, for an application too. Not the code (`FST_...`): the JSON
        // error of another Fastify service, copied onto an Error, has it. The rest is how Fastify's
        // documentation tells a content type parser to report a bad body.
        isNative: ({ name, status, statusCode }) =>
            /^Fastify/.test(String(name)) || (name === 'SyntaxError' && statusCode === 400 && status === undefined),
        log: (err) => request.log?.error({ err }, err.message),
    }, options);

    reply.status(payload.status);
    reply.header('content-type', payload.contentType);
    for (const [name, value] of Object.entries(payload.headers)) {
        reply.header(name, value);
    }
    reply.send(payload.body);
}

/**
 * Fastify error handler. Converts every error (including Fastify's AJV
 * validation errors, mapped to structured `error.errors`) into a consistent
 * JSON (or RFC 9457) body.
 */
export function fastifyErrorHandler(options: AdapterOptions = {}) {
    return (error: unknown, request: FastifyLikeRequest, reply: FastifyLikeReply): void => {
        let normalized: unknown = error;

        // Map Fastify/AJV schema validation errors to structured validation issues.
        // Default to 422 (same as HttpError.validation) so schema failures and
        // hand-thrown validation errors never disagree on status; override with
        // `validationStatus: 400` for the traditional Bad Request.
        const maybeValidation = error as FastifyValidationError;
        if (!HttpError.isHttpError(error) && Array.isArray(maybeValidation?.validation)) {
            normalized = HttpError.validation(
                maybeValidation.validation.map((issue) => ({
                    field: (issue.instancePath ?? '').replace(/^\//, '').replaceAll('/', '.') || '(body)',
                    message: issue.message ?? 'Invalid value',
                    code: issue.keyword,
                })),
                maybeValidation.message ?? 'Validation failed',
                options.validationStatus ?? 422
            );
        }

        answer(normalized, request, reply, options);
    };
}

/** Fastify not-found handler producing a consistent 404 body */
export function fastifyNotFoundHandler(options: AdapterOptions = {}) {
    return (request: FastifyLikeRequest, reply: FastifyLikeReply): void => {
        const err = HttpError.notFound(`Route ${request.method ?? ''} ${request.url ?? ''} not found`.trim());
        answer(err, request, reply, options);
    };
}
