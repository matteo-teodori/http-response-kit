/**
 * HTTP Response Kit - Shared adapter internals
 * @module adapters/shared
 */

import type { ErrorResponse, ProblemDetails } from '../types';
import { getErrorDefinition } from '../constants/error-definitions';
import { formatRetryAfter, HttpError, isError, parseRetryAfter, wrapError } from '../errors/HttpError';
import { adoptError, claimedStatus, declaredStatus, type ForeignError } from '../errors/own-status';
import { ResponseKit } from '../kit';
import { PROBLEM_CONTENT_TYPE } from '../responses/problem';

/** Stateless fallback kit used when no kit is passed to an adapter */
const fallbackKit = new ResponseKit();

/** Options shared by all framework adapters */
export interface AdapterOptions {
    /** Kit instance to use (default: an internal kit with default config) */
    kit?: Pick<ResponseKit, 'getConfig' | 'error' | 'problem'> | undefined;
    /** Request header carrying the correlation id (default: "x-request-id") */
    requestIdHeader?: string | undefined;
    /**
     * Called with every error that reaches the handler, 404s included — hook your logger
     * here. (On Fastify and Hono an unknown route does not reach it: give `notFoundHandler()`
     * the same options.) It may be async. Without it, unexpected errors go to the framework's
     * own error log, which on Fastify is silent until you pass `logger`. One that throws or
     * rejects never affects the answer: the kit's `onHookError` is told or, without it,
     * `console.error`, and the error is logged as if there were no hook.
     */
    onError?: ((error: HttpError, requestId?: string) => unknown) | undefined;
    /** Override stack inclusion (default: kit dev mode) */
    includeStack?: boolean | undefined;
    /** Force RFC 9457 output regardless of kit `format` config */
    problem?: boolean | undefined;
    /**
     * HTTP status used when mapping a framework's schema-validation error
     * (e.g. Fastify/AJV) to a structured validation error. Defaults to `422`,
     * matching `HttpError.validation()`, so the same semantic condition always
     * yields the same status. Set to `400` for the traditional Bad Request.
     */
    validationStatus?: 400 | 422 | undefined;
    /** Limit on the validation issues sent for one error (default: that of the kit, 1,000) */
    maxValidationErrors?: number | undefined;
}

/** What an adapter knows about the exchange it is answering */
export interface Exchange {
    /** Correlation id from the request header, or the framework's own */
    requestId: string | undefined;
    /** The client hung up */
    aborted: boolean | undefined;
    /** What the calls that this cancels fail with, where it can be any value: a text, for Hono on Node */
    abortReason?: unknown;
    /** HTTP/2, which has no headers for the connection */
    isHttp2?: boolean | undefined;
    /**
     * The status that OUR response already has for this error. Left out for Koa and Hono,
     * which do not use the one set before a failure either.
     */
    status?(error: ForeignError): number | undefined;
    /** Reads and removes a header already set on OUR response */
    getHeader(name: string): unknown;
    removeHeader(name: string): void;
    /** All of them, where nobody has looked yet whether Node will send them, and how to set one again */
    getHeaders?(): Record<string, unknown>;
    setHeader?(name: string, value: any): unknown;
    /** Whether the framework itself made this error, so that its status is for our client */
    isNative(error: ForeignError): boolean;
    /** The headers of a native error, where they are not in its `headers` */
    nativeHeaders?(error: ForeignError): unknown;
    /** The framework's own error log */
    log(error: HttpError): void;
}

/** Normalized payload ready to be sent by any framework */
export interface ErrorPayload {
    status: number;
    headers: Record<string, string>;
    contentType: string;
    body: ErrorResponse | ProblemDetails;
    /** What can be sent of a header, if anything. What cannot is reported. */
    keep(name: string, value: unknown): any;
    /** Tells `onHookError` that a header had to be left out */
    report(cause: unknown): void;
}

/**
 * Whether the error says that somebody cancelled a call or cut a stream. By name, code or class: axios
 * has a `CanceledError`, the SDKs of OpenAI and Anthropic an `APIUserAbortError`.
 */
function isCancelled({ name, code, message, constructor }: ForeignError): boolean {
    // `res.sendFile()` of Express. For axios the same code is a timeout.
    if (code === 'ECONNABORTED') return message === 'Request aborted';
    const names = [name, code, (constructor as { name?: unknown } | undefined)?.name];
    return names.some((text) => /Abort|Cancel|^(ECONNRESET|EPIPE|ERR_STREAM_PREMATURE_CLOSE)$/.test(String(text)));
}

/** What fails because the client did not wait: nobody's mistake, and nothing for the error log. */
const CLIENT_LEFT = 'Request aborted by the client';

/** Applies the rule of `errors/own-status`, with the two proofs that only an adapter has. */
function readError(err: unknown, exchange: Exchange): HttpError {
    if (HttpError.isHttpError(err)) {
        return HttpError.fromError(err);
    }
    const error = Object(err) as ForeignError;
    const { aborted, abortReason } = exchange;
    if (aborted && (isCancelled(error) || (abortReason !== undefined && [err, error.cause].includes(abortReason)))) {
        return wrapError(err, 400, { message: CLIENT_LEFT });
    }
    if (declaredStatus(err) === undefined) {
        const claimed = claimedStatus(err);
        // Only an Error, here too: the JSON of another service can have any name and code.
        if (claimed !== undefined && isError(err) && exchange.isNative(error)) {
            return adoptError(error, claimed, error.headers ?? exchange.nativeHeaders?.(error));
        }
        const ours = claimedStatus({ status: exchange.status?.(error), cause: err });
        if (ours !== undefined) {
            // The status, not the text: that can still be an upstream's.
            return wrapError(err, ours, { expose: ours < 500 ? false : undefined, retryAfter: null });
        }
    }
    return HttpError.fromError(err);
}

function toHttpError(err: unknown, exchange: Exchange): HttpError {
    try {
        return readError(err, exchange);
    } catch {
        // A getter that throws, a revoked Proxy.
        return new HttpError(500, { message: 'A value that cannot be read was thrown' });
    }
}

/**
 * The delay that our limiter wrote on the response, when the error has only the default of its
 * status. Not for every status (403 is that of a ban): some limiters write it on every answer,
 * and a 404 is not to be tried again.
 */
function delayOf(error: HttpError, exchange: Exchange): number | Date | undefined {
    const isDefault = error.retryAfter === undefined || error.retryAfter === getErrorDefinition(error.code).retryAfter;
    return isDefault && [403, 429, 503].includes(error.code) ? parseRetryAfter(exchange.getHeader('retry-after')) : undefined;
}

/** What a handler says about the answer that it then fails to give */
export const ABANDONED_HEADERS = [
    'content-encoding', 'content-length', 'transfer-encoding', 'trailer', 'content-disposition', 'etag', 'last-modified',
    'content-digest', 'repr-digest', 'digest', 'content-md5',
    // To the server in front. nginx and lighttpd obey whatever the status is: a 403 would deliver the file.
    'x-accel-redirect', 'x-sendfile', 'x-litespeed-location',
];

/** For how long that answer may be kept, by a browser, a CDN or the server in front */
const CACHE_POLICIES = [
    'cache-control', 'cdn-cache-control', 'cloudflare-cdn-cache-control', 'netlify-cdn-cache-control', 'vercel-cdn-cache-control',
    'akamai-cache-control', 'edge-control', 'surrogate-control', 'x-litespeed-cache-control', 'x-accel-expires',
];

/** Whether a cache policy only forbids. `private, max-age=3600` does not, nor does Akamai's `!no-store`. */
const isForbidding = (policy: string): boolean =>
    /(?<!!)no-(store|cache)|^0$/i.test(policy) || (/private|max-?age/i.test(policy) && !/=[\s"0]*[1-9]/.test(policy));

/**
 * Removes them. On an error they make the message or its body unreadable, save it as `report.csv`,
 * or let a cache keep it for as long as the real answer. `Content-Language` stays: what sets it
 * is an i18n middleware, for the errors as well. So does a policy that forbids.
 */
function dropAbandonedHeaders(exchange: Exchange): void {
    const drop = (names: readonly string[], isForErrorsToo: (value: string) => boolean = () => false): void => {
        for (const name of names) {
            const value = String(exchange.getHeader(name) ?? '');
            // Only what is there. Node remembers that `Transfer-Encoding` was removed, and then a body whose
            // length a middleware takes away, to compress it, can only end with the connection.
            if (value !== '' && !isForErrorsToo(value)) exchange.removeHeader(name);
        }
    };
    drop(ABANDONED_HEADERS);
    drop(['content-range'], (range) => range.includes('*/')); // `bytes */1234` is what a 416 has to say
    drop(['expires'], (date) => !(Date.parse(date) > Date.now())); // `0`, or a day in the past, forbids
    drop(CACHE_POLICIES, isForbidding);
}

/** One JSON type with its parameters, well formed: of two, which `fetch` joins with a comma, a browser can take the other. */
const isJsonType = (value: unknown): boolean =>
    typeof value === 'string' && /^[\w.+-]+\/([\w.+-]+\+)?json( *; *[\w.-]+=([\w.+-]+|"[^"\\]*"))*$/i.test(value);

/**
 * What an error cannot say of its body, because we write it. The headers of an upstream, passed on, would make it unreadable
 * or, with the type of a page, run what a user has written in it.
 */
const isOfAnotherBody = (name: string, value: unknown): boolean =>
    /^(content-encoding|content-length|trailer|transfer-encoding)$/i.test(name) || (/^content-type$/i.test(name) && !isJsonType(value));

/**
 * The headers of an HTTP/1.1 connection (RFC 9113 §8.2.2). In HTTP/2 Node throws on them while it writes
 * the answer: no error handler sees that, and the process ends.
 */
const CONNECTION_HEADERS = /^(connection|http2-settings|keep-alive|proxy-connection|te|transfer-encoding|upgrade)$/i;

/** Whether node:http and Fetch accept the header: a token and a field value (RFC 9110 §5). HTTP/2 damages what is neither. */
function isSendable(name: string, value: unknown, isHttp2?: boolean): boolean {
    if (value === undefined || (isHttp2 && (value === null || CONNECTION_HEADERS.test(name)))) return false;
    try {
        return /^[\w!#$%&'*+.^`|~-]+$/.test(name) && /^[\t\x20-\x7e\x80-\xff]*$/.test(value as string);
    } catch {
        return false; // what no text can be made of, such as the `request.query` of Fastify, which has no prototype
    }
}

/** The values of a header. Of a list, such as that of the cookies, each one is a header of its own. */
function valuesOf(value: unknown): unknown[] {
    try {
        return Array.isArray(value) ? value : [value];
    } catch {
        return [value]; // a revoked Proxy
    }
}

/** For a kit without `onHookError`. Only the stack: an HTTP client's error also shows the request, token included. */
const toConsole = (hook: string, cause: unknown): void =>
    console.error(`[http-response-kit] ${hook}:`, (cause as Error | undefined)?.stack ?? cause);

/**
 * The error log of a framework that has only the console: the stack, then the causes. Not the
 * object, because an SDK's error also shows the request it made, API key included.
 */
export function logToConsole(error: HttpError): void {
    // A wrapped error has the stack of its first cause, which is then already there.
    const causes = error.getCauseChain().slice(error.stack === error.cause?.stack ? 1 : 0);
    console.error([error.stack, ...causes].join('\n  caused by '));
}

/** Run a logging hook. One that throws, or rejects later, never affects the answer or the process. */
function notify(hook: () => unknown, onFailure: (cause: unknown) => void): void {
    try {
        Promise.resolve(hook()).catch(onFailure);
    } catch (cause) {
        onFailure(cause);
    }
}

/**
 * Convert any thrown value into a normalized, ready-to-send error payload, after telling
 * the log and removing from our response what described another answer. Never throws: an
 * error handler that fails loses both the answer and the error.
 * @internal
 */
export function buildErrorPayload(err: unknown, exchange: Exchange, options: AdapterOptions = {}): ErrorPayload {
    const kit = options.kit ?? fallbackKit;
    const { format, onHookError = toConsole } = kit.getConfig();
    const report = (hook: string, cause: unknown): void =>
        notify(() => onHookError(hook, cause), () => { /* a reporter that fails is swallowed on purpose */ });

    const error = toHttpError(err, exchange);
    // The provider first: it names the success responses, so it must name the errors and the logs.
    // `?.` because the kit can come from an older copy of the package.
    const requestId = (kit as ResponseKit).resolveRequestId?.(undefined) || exchange.requestId;

    // Unexpected is a 5xx, and also the failure that comes after the handler has set a 4xx.
    const isUnexpected =
        error.isServerError() || (error !== err && claimedStatus(err) !== error.code && error.message !== CLIENT_LEFT);
    const log = (): void => {
        if (isUnexpected) notify(() => exchange.log(error), (cause) => report('onError', cause));
    };
    const { onError } = options;
    if (onError) {
        // A hook that fails is most often a log service that is down: the error must not go with it.
        notify(() => onError(error, requestId), (cause) => { report('onError', cause); log(); });
    } else {
        log();
    }

    const delay = delayOf(error, exchange);
    dropAbandonedHeaders(exchange);
    const own = { ...error.getHeaders(), ...(delay !== undefined && { 'Retry-After': formatRetryAfter(delay) }) };
    const reportDropped = (name: string, what = 'Header'): void =>
        report('headers', new TypeError(`${what} ${JSON.stringify(name)} cannot be sent and was dropped`));
    const keep = (name: string, value: unknown): any => {
        const values = valuesOf(value);
        const kept = values.filter((one) => isSendable(name, one, exchange.isHttp2));
        if (kept.length === values.length) return value;
        // A translated text is enough: Node would throw, and a 401 become its 500.
        reportDropped(name, kept.length > 0 ? 'A value of header' : 'Header');
        return kept.length > 0 ? kept : undefined;
    };
    const headers: [name: string, value: string][] = [];
    for (const [name, value] of Object.entries(own)) {
        const kept = keep(name, value);
        if (kept === undefined) continue;
        if (isOfAnotherBody(name, kept)) reportDropped(name);
        else headers.push([name, kept]);
    }
    for (const [name, value] of Object.entries(exchange.getHeaders?.() ?? {})) {
        if (name === ':status') continue; // in HTTP/2 Node puts it among them
        const kept = keep(name, value);
        if (kept === value) continue;
        exchange.removeHeader(name);
        if (kept !== undefined) exchange.setHeader?.(name, kept);
    }

    const isProblem = options.problem ?? format === 'problem';
    const output = {
        requestId,
        includeStack: options.includeStack,
        // An error with a limit of its own knows better than the settings of the whole application.
        maxValidationErrors: error.maxValidationErrors ?? options.maxValidationErrors,
    };
    return {
        status: error.code,
        headers: Object.fromEntries(headers),
        contentType: isProblem ? PROBLEM_CONTENT_TYPE : 'application/json; charset=utf-8',
        body: isProblem ? kit.problem(error, output) : kit.error(error, { ...output, retryAfter: delay }),
        keep,
        report: (cause) => report('headers', cause),
    };
}

/** A usable request id: a non-empty string, or the first one of a repeated header */
export function requestIdOf(value: unknown): string | undefined {
    const first: unknown = Array.isArray(value) ? value[0] : value;
    return typeof first === 'string' && first !== '' ? first : undefined;
}

/** Extract a request id from a headers bag (string | string[] tolerant) */
export function extractRequestId(
    headers: Record<string, unknown> | undefined,
    headerName = 'x-request-id'
): string | undefined {
    return requestIdOf(headers?.[headerName] ?? headers?.[headerName.toLowerCase()]);
}

/** The 404 of an unknown route. Without the query string: it can hold a token, and answers are logged. */
export function routeNotFound(method = '', url = ''): HttpError {
    return HttpError.notFound(`Route ${method} ${url.split('?')[0]} not found`);
}
