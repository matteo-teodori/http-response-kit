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
 * const handler = fastifyErrorHandler();
 * // A URL that is malformed, or whose parameter is too long, is refused before any
 * // route is chosen: only `frameworkErrors` sees that.
 * const app = Fastify({ frameworkErrors: handler });
 * app.setErrorHandler(handler);
 * app.setNotFoundHandler(fastifyNotFoundHandler());
 * ```
 *
 * @module adapters/fastify
 */

import { HttpError, isError } from '../errors/HttpError';
import { claimedStatus, type ForeignError } from '../errors/own-status';
import { limitIssues, MAX_VALIDATION_ERRORS } from '../errors/validation';
import { ABANDONED_HEADERS, buildErrorPayload, extractRequestId, routeNotFound, type AdapterOptions, type ErrorPayload } from './shared';

export type { AdapterOptions };

/** Minimal structural view of a Fastify request */
export interface FastifyLikeRequest {
    headers?: Record<string, unknown>;
    method?: string;
    url?: string;
    /** Fastify's own request id */
    id?: string | number;
    raw?: { aborted?: boolean; socket?: { destroyed?: boolean }; httpVersionMajor?: number };
    log?: { error(details: object, message: string): void };
}

/** Minimal structural view of a Fastify reply */
export interface FastifyLikeReply {
    statusCode?: number;
    status(code: number): FastifyLikeReply;
    getHeader?(name: string): unknown;
    header(name: string, value: string): FastifyLikeReply;
    removeHeader?(name: string): unknown;
    serializer?(serialize: (body: any) => string): unknown;
    send(body: any): unknown;
    getHeaders?(): Record<string, any>;
    raw?: {
        headersSent?: boolean;
        statusCode?: number;
        statusMessage?: string;
        getHeader?(name: string): unknown;
        setHeader?(name: string, value: any): unknown;
        removeHeader(name: string): unknown;
        writeHead?(status: number, headers?: Record<string, any>): unknown;
        write?(chunk: any): unknown;
        end?(body: string): unknown;
        once?(event: string, listener: () => void): unknown;
        writableEnded?: boolean;
        destroy?(error?: Error): unknown;
    };
}

/** One issue of a failed validation, as AJV and TypeBox describe it or as Zod and Standard Schema do */
interface SchemaIssue {
    instancePath?: string;
    path?: string | ReadonlyArray<PropertyKey | { key: PropertyKey }>;
    params?: { missingProperty?: unknown; additionalProperty?: unknown };
    message?: string;
    keyword?: string;
    code?: string;
}

/** Where the issue is: `items.0.qty`, or `(body)` when it is about the whole of that part of the request */
function fieldOf({ instancePath = '', path = instancePath, params }: SchemaIssue, part: string): string {
    const steps = typeof path === 'string'
        ? path.split('/').map((step) => step.replaceAll('~1', '/').replaceAll('~0', '~')) // a JSON pointer
        : path.map((step) => String(typeof step === 'object' ? step.key : step));
    // AJV points at the object, not at the property that is missing or that should not be there.
    steps.push(String(params?.missingProperty ?? params?.additionalProperty ?? ''));
    return steps.filter((step) => step !== '').join('.') || `(${part})`;
}

/**
 * The issues of a request that does not match its schema, or `undefined` for any other error.
 * AJV and the type providers list them in `validation`. A validator wired by hand gives an
 * error of its own, on which Fastify only marks the part of the request (`validationContext`).
 * It marks whatever comes out of a validator, a bug or a database that is down included: that
 * error must also say what it is.
 */
function issuesOf(error: ForeignError): SchemaIssue[] | undefined {
    const { name, message, validation, validationContext, issues, errors } = error;
    const isMarked = typeof validationContext === 'string';
    // Without that mark a handler has validated by itself, and must say with a 4xx that the request is wrong:
    // what is wrong with OUR answer is listed in the same place, with a 500 or with no status at all, by
    // @fastify/response-validation for one.
    if (Array.isArray(validation) && (isMarked || (claimedStatus(error) ?? 500) < 500)) return validation;
    if (!isMarked) return undefined;
    if (Array.isArray(issues)) return issues; // Zod, Valibot
    if (validation === true && Array.isArray(errors)) return errors; // AJV, for a schema with `$async`
    // Joi, Yup, Superstruct
    return /^(Validation|Struct)Error$/.test(String(name)) ? [{ message: String(message) }] : undefined;
}

/** The structured error for a request that does not match its schema, or `undefined` for any other error */
function validationError(error: unknown, options: AdapterOptions): HttpError | undefined {
    // An HttpError is a choice of the application, made in `schemaErrorFormatter` for instance.
    const found = HttpError.isHttpError(error) ? undefined : issuesOf(Object(error) as ForeignError);
    if (found === undefined) {
        return undefined;
    }

    const { message, validation, validationContext } = error as ForeignError;
    const part = typeof validationContext === 'string' ? validationContext : 'body';
    // Cut before converting: there can be half a million of them.
    const max = options.maxValidationErrors ?? options.kit?.getConfig().maxValidationErrors ?? MAX_VALIDATION_ERRORS;
    const errors = found.slice(0, max).map((issue) => ({
        field: fieldOf(issue, part),
        message: issue.message ?? 'Invalid value',
        code: issue.keyword ?? issue.code,
    }));
    // Of several issues Fastify glues the texts together, which the specification forbids
    // (section 6) and which can weigh megabytes. Of one, its sentence says more than ours.
    const sentence = Array.isArray(validation) && found.length === 1 && typeof message === 'string' ? message : undefined;
    return HttpError.validation(limitIssues(errors, max, found.length), sentence, options.validationStatus ?? 422);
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

/** Node's response */
type NodeResponse = NonNullable<FastifyLikeReply['raw']>;

/** The headers of the reply as they are now. Without a prototype: one can be called `constructor`. */
function headersOf(reply: FastifyLikeReply): Record<string, any> {
    const headers: Record<string, any> = { __proto__: null, ...reply.getHeaders?.() };
    delete headers[':status']; // in HTTP/2 Node puts it among them
    return headers;
}

/**
 * What Fastify is told when a hook has failed. An Error, because it takes anything else for a payload, and ends the
 * process when that fails too. Without the text of the failure, which a hook could put into a header.
 */
const hookFailed = (cause: unknown): Error => new Error('A hook failed', { cause });

const isHttp2 = (request: FastifyLikeRequest): boolean => request.raw?.httpVersionMajor === 2;

/** The replies that have an answer of ours on its way */
const onTheWay = new WeakSet<FastifyLikeReply>();

/** An error added to what has left would make a corrupt body that looks complete: cuts the answer that has begun. */
function cutAnswer(error: unknown, request: FastifyLikeRequest, reply: FastifyLikeReply, raw: NodeResponse): void {
    const cut = (): void => {
        // In HTTP/2 that takes an error. A HEAD has no body to cut, and there Node tells nobody that its answer is over
        // before it is ended.
        if (isHttp2(request) && request.method === 'HEAD') raw.end?.('');
        else raw.destroy?.(isHttp2(request) ? new Error('The answer was cut') : undefined);
    };
    if (!/HEADERS_SENT$/.test(String(Object(error).code))) {
        cut();
        return;
    }
    // Fastify fails with this one too, when it tries to send a second answer, and the first one is fine: that has the
    // time of the hooks to end. Then Fastify would throw again, also where nobody catches.
    const { send } = reply;
    const stop = raw.writeHead = () => {
        if (!raw.writableEnded) cut();
        // It is over, and what Fastify still writes goes nowhere.
        return Object.assign(raw, { write: () => true, end: () => raw });
    };
    reply.send = (body) => {
        stop();
        return send.call(reply, hookFailed(body));
    };
    send.call(reply, undefined);
}

/**
 * Before Node refuses a header it has already noted that a 204 or a 304 has no body, or that the body goes in chunks. It would
 * do the same with our answer, which has a body and its length. The `statusMessage`, which it sets first, tells whether it has
 * tried. After any other status only a HEAD has no body, and that stays: it can have been renamed to GET before Fastify.
 */
function forgetHead(request: FastifyLikeRequest, raw: NodeResponse): void {
    if (isHttp2(request) || !raw.statusMessage) return;
    const wasEmpty = raw.statusCode === 204 || raw.statusCode === 304 || /^(No Content|Not Modified)$/.test(raw.statusMessage);
    Object.assign(raw, { chunkedEncoding: false }, wasEmpty && request.method !== 'HEAD' && { _hasBody: true });
}

/**
 * Whatever is written on `raw` from here on, the client gets what `write` writes. It works as any middleware that wraps a
 * response, and puts back what it found before it writes: so those that have wrapped it too, before or after, go on
 * working. One is express-session, which ends an answer only when its store has saved. (Not one that takes its wrapper off
 * in an `onSend` hook: it takes ours off too.)
 */
function replaceAnswer(raw: NodeResponse, write: () => void): void {
    const found = { writeHead: raw.writeHead, write: raw.write, end: raw.end };
    // A hook that writes by itself can give a callback, and wait for it, or give back there what it has taken.
    const isCallback = (arg: unknown): arg is () => void => typeof arg === 'function';
    const end = (...args: unknown[]): unknown => {
        Object.assign(raw, found);
        args.filter(isCallback).forEach((done) => raw.once?.('finish', done));
        try {
            write();
        } catch (err) {
            // Nobody catches it here, and it would end the process: cut what cannot be written, as Fastify does.
            raw.destroy?.(err as Error);
        }
        // A second answer can follow. When the head has left Node would throw, also where nobody catches: it goes nowhere.
        const { writeHead } = raw;
        raw.writeHead = (...args) => {
            if (!raw.headersSent) return writeHead?.apply(raw, args);
            replaceAnswer(raw, () => undefined);
            return raw;
        };
        return raw;
    };
    const swallow = (...args: unknown[]): true => {
        args.filter(isCallback).forEach((done) => queueMicrotask(done));
        return true;
    };
    Object.assign(raw, { writeHead: () => raw, write: swallow, end });
}

/** A hook can fail with the answer of another service, and Fastify copies its `headers` onto the reply: takes them back. */
function takeBack(reply: FastifyLikeReply, headers: unknown, before: Record<string, any>): void {
    for (const [key, value] of Object.entries(Object(headers) as object)) {
        const name = key.toLowerCase();
        let rest = before[name]; // it took the place of what was there
        if (name === 'set-cookie') {
            // A cookie went next to the others, or, where Fastify had none, in front of those that only `raw` has.
            rest = [reply.getHeader?.(name) ?? []].flat().filter((cookie) => ![value].flat().includes(cookie));
            if (rest.length === 0) rest = reply.raw?.getHeader?.(name);
        }
        reply.removeHeader?.(name);
        if (rest !== undefined) reply.header(name, rest);
    }
}

/**
 * Sends our answer, and keeps it when a hook fails on it. An `onSend` hook that fails on every answer, such as that of a
 * session whose store is down, fails on ours too, and Fastify then writes the text of that failure. It starts with
 * `send(error)`: what it writes from there on is ours. It is not written at once, because Fastify has to reach its last
 * step: a handler that does not return its `reply.send()` has two answers on the way, and the second one to fail would end
 * the process.
 */
function sendAnswer(request: FastifyLikeRequest, reply: FastifyLikeReply, raw: NodeResponse, payload: ErrorPayload, text: string): void {
    const { send } = reply;
    const before = headersOf(reply);
    let said: Record<string, any> | undefined; // the headers when a hook has failed

    // As in any answer of Fastify, what `raw` does not have is on the reply, and goes with the status. A middleware that keeps
    // the answer, to give it again to a client that tries again, reads it there.
    const writeHead = (headers: Record<string, any>): void => {
        const head: Record<string, any> = {};
        for (const [name, value] of Object.entries(headers)) {
            const isOnRaw = value === raw.getHeader?.(name);
            reply.removeHeader?.(name);
            raw.removeHeader(name); // before 5.12 Fastify leaves it there
            // The failure can be this header of a hook, which Node refuses. The others stay.
            const kept = value === undefined ? undefined : payload.keep(name, value);
            if (kept === undefined) continue;
            if (isOnRaw) {
                raw.setHeader?.(name, kept);
            } else {
                reply.header(name, kept);
                head[name] = kept;
            }
        }
        forgetHead(request, raw);
        raw.writeHead?.(payload.status, head);
    };

    const write = (): void => {
        // With what the hooks have added, such as a cookie. They run once more, on the text that Fastify makes of the
        // failure: what describes a body is then about that one, and what they said of ours counts more.
        const headers = headersOf(reply);
        for (const name of Object.keys(headers)) {
            if (name === 'set-cookie') continue; // the hooks add to these
            headers[name] = ABANDONED_HEADERS.includes(name) ? before[name] : said?.[name] ?? headers[name];
        }
        const ours = { 'content-type': before['content-type'], 'content-length': String(new TextEncoder().encode(text).length) };
        try {
            writeHead({ ...headers, ...ours });
        } catch (err) {
            if (raw.headersSent) throw err;
            // Node has a reason of its own to refuse one, such as two values where HTTP/2 allows one. The error then leaves
            // without them, as Fastify does.
            payload.report(err);
            for (const name of Object.keys(headers)) headers[name] = undefined;
            writeHead({ ...headers, ...ours });
        }
        raw.end?.(text);
    };

    reply.send = (body) => {
        // A hook can fail with any value, such as the plain object of a database client. That is what comes without a
        // content type, because Fastify has taken ours away, or with headers of its own.
        const isFailure = isError(body) || Object(body).headers !== undefined || reply.getHeader?.('content-type') === undefined;
        if (isFailure && !raw.headersSent) {
            reply.status(payload.status);
            takeBack(reply, Object(body).headers, before);
            // Once: after a 404 of ours Fastify comes here again.
            if (!said) {
                said = headersOf(reply);
                replaceAnswer(raw, write);
            }
        }
        return send.call(reply, isFailure ? hookFailed(body) : body);
    };
    onTheWay.add(reply);
    send.call(reply, payload.body);
}

/** Answers with the error, whoever found it */
function answer(error: unknown, request: FastifyLikeRequest, reply: FastifyLikeReply, options: AdapterOptions): void {
    const { raw } = reply;
    // As Node says it. @fastify/express gives the response a `headersSent` of its own, which tells whether Express has
    // answered: it is false when Fastify has, and already true while the hooks of `res.json()` run.
    const hasBegun: unknown = Reflect.get(Object(Object.getPrototypeOf(Object(raw))), 'headersSent', raw);
    if (hasBegun === false) Reflect.deleteProperty(Object(raw), 'headersSent');
    // The headers are then those of an answer that has left, or is on its way.
    const isAnswered = hasBegun === true || onTheWay.has(reply);
    const payload = buildErrorPayload(error, {
        requestId:
            extractRequestId(request.headers, options.requestIdHeader) ??
            (request.id !== undefined ? String(request.id) : undefined),
        // `aborted` alone is not enough: a request whose body has been read is complete, and stays so.
        aborted: request.raw?.aborted || request.raw?.socket?.destroyed,
        isHttp2: isHttp2(request),
        status: (foreign) => statusOf(reply, foreign),
        getHeader: (name) => reply.getHeader?.(name),
        // Fastify takes any header. Node looks at them when the answer leaves, and would throw.
        getHeaders: () => (isAnswered ? {} : headersOf(reply)),
        setHeader: (name, value) => reply.header(name, value),
        removeHeader: (name) => {
            if (isAnswered) return;
            reply.removeHeader?.(name);
            // For a stream that fails before its first byte Fastify has already moved them there, and
            // before 5.12 it does not remove them from there.
            if (!raw?.headersSent) raw?.removeHeader(name);
        },
        // Named by @fastify/error, which Fastify, its plugins and applications use, or by a plugin itself
        // (`FastifyCompressError`). Not the code: the JSON error of another Fastify service, copied onto an
        // Error, has it. The rest is how Fastify's documentation tells a content type parser to report a
        // bad body, unless a validator threw it.
        isNative: ({ name, status, statusCode, validationContext }) =>
            /^Fastify/.test(String(name)) ||
            (name === 'SyntaxError' && statusCode === 400 && status === undefined && validationContext === undefined),
        // With the request, as Fastify does: where only errors are logged, nothing else names the route.
        log: (err) => request.log?.error({ req: request, err }, err.message),
    }, options);

    // A hook has failed on an answer of ours, and Fastify asks us again: after a 404 of ours, or where a plugin and the
    // root both have our handler. That answer stays.
    if (onTheWay.has(reply)) {
        reply.send(error);
        return;
    }
    if (raw && hasBegun === true && !raw.writableEnded) {
        cutAnswer(error, request, reply, raw);
        return;
    }

    if (raw?.writeHead && hasBegun === false) {
        // The one that a stream, or Express, has left there with the answer that was not given. It would pass for ours.
        raw.removeHeader('content-type');
        forgetHead(request, raw);
    }
    reply.status(payload.status);
    reply.header('content-type', payload.contentType);
    for (const [name, value] of Object.entries(payload.headers)) {
        reply.header(name, value);
    }
    // Otherwise Fastify applies the ROUTE's response schema to our answer: where a 404 is
    // documented as `{ message }` it would leave as `{}`, and with Zod as Fastify's own 500.
    const serialize = (body: unknown): string => (typeof body === 'string' ? body : JSON.stringify(body));
    reply.serializer?.(serialize);

    if (!raw?.writeHead) { // the mock of a unit test, which looks at its own `send`
        reply.send(payload.body);
        return;
    }
    // The text as it is now: a `preSerialization` hook can add to the body what JSON cannot carry.
    sendAnswer(request, reply, raw, payload, serialize(payload.body));
}

/**
 * Fastify error handler. Converts every error into a consistent JSON (or RFC 9457)
 * body. Requests that do not match their schema get structured `error.errors`, with
 * the same 422 as `HttpError.validation()`; `validationStatus: 400` gives the
 * traditional Bad Request. The errors of Fastify and of @fastify/error, which most of
 * its plugins use, keep their status.
 */
export function fastifyErrorHandler(options: AdapterOptions = {}) {
    return (error: unknown, request: FastifyLikeRequest, reply: FastifyLikeReply): void => {
        let known: unknown = error;
        try {
            known = validationError(error, options) ?? error;
        } catch {
            // An error that cannot be read: `answer` copes with it.
        }
        answer(known, request, reply, options);
    };
}

/** Fastify not-found handler producing a consistent 404 body */
export function fastifyNotFoundHandler(options: AdapterOptions = {}) {
    return (request: FastifyLikeRequest, reply: FastifyLikeReply): void => {
        answer(routeNotFound(request.method, request.url), request, reply, options);
    };
}
