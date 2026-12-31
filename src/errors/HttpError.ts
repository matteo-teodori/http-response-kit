/**
 * HTTP Response Kit - HttpError Class
 * @module errors/HttpError
 */

import type { HttpErrorOptions, ProblemDetails, ProblemOptions, ValidationIssue } from '../types';
import { type HttpClientErrorCode, type HttpServerErrorCode } from '../constants/status-codes';
import { shownMembers } from '../clone';
import { getErrorDefinition } from '../constants/error-definitions';
import { adoptError, declaredStatus, type ForeignError } from './own-status';
import { mapSystemError } from './system-errors';
import { limitIssues } from './validation';

/**
 * Cross-realm brand used to recognize `HttpError` instances WITHOUT `instanceof`.
 *
 * `instanceof` compares class identity, which breaks whenever two copies of this
 * class coexist — e.g. an ESM app `require()`s the CJS build, or two versions of
 * the package end up in the dependency tree.
 * `Symbol.for()` returns the same symbol across every copy and realm, so a plain
 * property check works everywhere. See `isHttpError`.
 */
const HTTP_ERROR_BRAND: unique symbol = Symbol.for('http-response-kit.HttpError');

/** On an error that is made hidden: `true` if its maker wrote `expose: false`, `false` for a 5xx, hidden by default. */
const HIDDEN_ON_PURPOSE: unique symbol = Symbol.for('http-response-kit.hiddenOnPurpose');

/** Whether a kit's `exposeServerErrors` has to leave this error alone. @internal */
export function isHiddenOnPurpose(error: HttpError): boolean {
    return (error as { [HIDDEN_ON_PURPOSE]?: boolean })[HIDDEN_ON_PURPOSE] === true;
}

/**
 * Whether the text of the error may be sent. `createError(400, err)` of http-errors, which is Koa's
 * `ctx.throw(400, err)`, writes that status and `expose: true` on any error. One that is made hidden has no
 * `status` before that, and stays hidden.
 */
function isShown(error: HttpError): boolean {
    return error.expose && !(HIDDEN_ON_PURPOSE in error && error.status !== undefined);
}

/** RFC 9110 forbids CR/LF (and NUL) in header field names and values. */
function assertSafeHeaders(headers: Record<string, string>): void {
    for (const [name, value] of Object.entries(headers)) {
        if (/[\r\n\0]/.test(name) || /[\r\n\0]/.test(String(value))) {
            throw new TypeError(
                `Invalid HTTP header ${JSON.stringify(name)}: names and values must not contain CR, LF or NUL characters.`
            );
        }
    }
}

/**
 * Take a frozen, validated copy of caller-supplied headers.
 *
 * Each value is coerced to a primitive string EXACTLY ONCE while building the
 * copy, then validated, then frozen. Coercing to a primitive is what makes the
 * validated value identical to the stored value: it closes time-of-check /
 * time-of-use gaps where a property getter — or a value object with a mutating
 * `toString()` — could return `"safe"` during validation and a CRLF payload on
 * a later read. The frozen container also blocks post-construction mutation.
 */
function sanitizeHeaders(headers: Record<string, string> | undefined): Record<string, string> | undefined {
    if (headers === undefined) {
        return undefined;
    }
    const copy: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) {
        // String(value) invokes any getter/toString once and stores the result
        // as an immutable primitive — no reference to a mutable object survives.
        copy[name] = String(value);
    }
    assertSafeHeaders(copy);
    Object.freeze(copy);
    return copy;
}

/** RFC 9110 §10.2.3: Retry-After is a non-negative integer of seconds or an HTTP-date. */
function normalizeRetryAfter(retryAfter: number | Date | null | undefined): number | Date | undefined {
    if (retryAfter === undefined || retryAfter === null) {
        return undefined;
    }
    if (retryAfter instanceof Date) {
        // An HTTP-date has a four-digit year. The comparison also fails for an invalid Date (NaN).
        const year = retryAfter.getUTCFullYear();
        if (!(year >= 0 && year <= 9999)) {
            throw new RangeError('Invalid retryAfter: Date is not a valid time between the years 0 and 9999.');
        }
        return new Date(retryAfter); // a copy: the caller may change its own
    }
    // A fraction, what a limiter gets by dividing milliseconds, has one valid form: the next integer.
    const seconds = Math.ceil(retryAfter);
    if (typeof retryAfter !== 'number' || !(retryAfter >= 0) || !Number.isSafeInteger(seconds)) {
        throw new RangeError(
            `Invalid retryAfter: ${String(retryAfter)}. Must be a non-negative number of seconds or a Date.`
        );
    }
    return seconds;
}

/**
 * What a `Retry-After` header says, or `undefined` when that is nothing valid. Strict about
 * dates, which all start with the name of a day: `new Date('7.5')` is the 5th of July 2001.
 * @internal
 */
export function parseRetryAfter(value: unknown): number | Date | undefined {
    const text = String(value ?? '').trim();
    if (/^\d{1,15}(\.\d+)?$/.test(text)) return Math.ceil(Number(text));
    const date = new Date(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/.test(text) ? text : NaN);
    return date.getUTCFullYear() <= 9999 ? date : undefined; // false for an invalid date as well
}

/** A delay as the header carries it. @internal */
export function formatRetryAfter(delay: number | Date): string {
    return delay instanceof Date ? delay.toUTCString() : String(delay);
}

const isRetryAfter = ([name]: [string, string]): boolean => name.toLowerCase() === 'retry-after';

/** `instanceof` misses the errors of another realm, and Jest runs each test file in one. @internal */
export function isError(value: unknown): value is Error {
    return value instanceof Error || Object.prototype.toString.call(value) === '[object Error]';
}

/** The text of any thrown value, for the logs. `String()` alone throws for an object without a prototype. */
function messageOf(value: unknown): string {
    try {
        const { message, errors } = Object(value) as { message?: unknown; errors?: unknown };
        // A refused connection to `localhost` is an AggregateError without a message: the facts are in `errors`.
        if (message === '' && Array.isArray(errors)) return errors.slice(0, 5).map(String).join('; ');
        return typeof message === 'string' ? message : String(value);
    } catch {
        return Object.prototype.toString.call(value);
    }
}

/**
 * The HttpError that stands for a foreign error: same text for the logs, the error itself
 * as `cause`, and its stack. A stack taken here would lead to the error handler, not to
 * the line that failed.
 * @internal
 */
export function wrapError(error: unknown, status: number, options: HttpErrorOptions = {}): HttpError {
    const isObject = typeof error === 'object' && error !== null;
    const wrapped = new HttpError(status, { message: messageOf(error), cause: isObject ? error : undefined, ...options });
    if (isError(error) && typeof error.stack === 'string') {
        wrapped.stack = error.stack;
    }
    return wrapped;
}

/** RFC 9457 `type`: a URI as it is, a name joined to the base. Without a base a name identifies nothing. */
function problemTypeUri(type: string, base: string | undefined): string {
    if (/^([a-z][a-z\d+.-]*:|\/)/i.test(type)) return type;
    return base ? `${base.replace(/\/$/, '')}/${type}` : 'about:blank';
}

/**
 * Custom HTTP Error class that extends the native Error class.
 * Provides structured error information for HTTP responses.
 *
 * Security model: `expose` controls whether `message` may be sent to clients.
 * It defaults to `true` for 4xx and `false` for 5xx, so internal server error
 * messages are never leaked unless explicitly allowed. The full message is
 * always available on the instance for logging.
 *
 * @example
 * ```ts
 * // Basic usage with status code
 * throw new HttpError(404);
 * throw new HttpError(HttpErrorCode.NOT_FOUND);
 *
 * // With custom message
 * throw new HttpError(404, { message: 'User not found' });
 *
 * // With data for the client + stable application code
 * throw new HttpError(409, {
 *   message: 'That name is taken',
 *   errorCode: 'NAME_TAKEN',
 *   metadata: { suggestion: 'anna2' }
 * });
 *
 * // Using factory methods
 * throw HttpError.notFound('Resource not found');
 * throw HttpError.conflict('That name is taken', { suggestion: 'anna2' }); // metadata: sent
 * throw HttpError.validation([{ field: 'email', message: 'Invalid email' }]);
 *
 * // With a problem type and members of its own (RFC 9457)
 * throw new HttpError(403, {
 *   message: 'Your balance is 30, but that costs 50.',
 *   type: 'out-of-credit',
 *   extensions: { balance: 30 },
 * });
 * ```
 */
export class HttpError extends Error {
    /**
     * Bundlers rename the class to `_HttpError`, and loggers print the name of the constructor. A getter, because
     * a compiler can make an assignment of a field, and the name of a class is read-only.
     * @internal
     */
    static get name(): string {
        return 'HttpError';
    }

    /**
     * Brand marking this object as an `HttpError` across realms and duplicate
     * copies of the class. Prefer {@link HttpError.isHttpError} over `instanceof`.
     * @internal left out of the declarations: a `unique symbol` is another type in each copy
     * of them, so TypeScript alone would refuse a CommonJS error where an ESM one is expected.
     * A getter, so that it stays on the prototype: `{ ...err }` has none of the methods, and must not
     * pass for an HttpError.
     */
    get [HTTP_ERROR_BRAND](): true {
        return true;
    }

    /** HTTP status code */
    readonly code: number;

    /**
     * Same as `code`, under the two names that frameworks, `http-errors` and error trackers
     * read. An error with a hidden text has neither, because many of them send the text of what has a
     * status. Plain properties rather than getters: Koa assigns `err.status`.
     */
    readonly status?: number;
    readonly statusCode?: number;

    /** Lowercase error type identifier */
    readonly type: string;

    /** Human-readable error title */
    readonly title: string;

    /** Default error description from definition */
    readonly details: string;

    /** Data for the client, sent when the error is exposed */
    readonly metadata: Record<string, unknown> | undefined;

    /** Original error cause (also available as native `Error.cause`) */
    readonly cause: Error | undefined;

    /** Retry-after time: non-negative integer of seconds, or an HTTP-date (if applicable) */
    readonly retryAfter: number | Date | undefined;

    /** Whether `message` is safe to send to clients (4xx: true, 5xx: false by default) */
    readonly expose: boolean;

    /** Stable application-level error code (e.g. "USER_NOT_FOUND") */
    readonly errorCode: string | undefined;

    /** Structured validation issues: all of them, whatever the limit on what is sent */
    readonly validationErrors: ValidationIssue[] | undefined;

    /** Limit on the issues sent for this error, when it has its own */
    readonly maxValidationErrors: number | undefined;

    /** Extra HTTP headers associated with this error */
    readonly headers: Record<string, string> | undefined;

    /** RFC 9457 `instance` URI for this specific occurrence */
    readonly instance: string | undefined;

    /** RFC 9457 `type` given to this error (the `type` option), as opposed to `type`, that of its status */
    readonly problemType: string | undefined;

    /** RFC 9457 `title` of that type (the `title` option), as opposed to `title`, that of the status */
    readonly problemTitle: string | undefined;

    /** RFC 9457 extension members */
    readonly extensions: Record<string, unknown> | undefined;

    /**
     * Creates a new HttpError instance
     *
     * @param code - HTTP status code (e.g., 404, 500)
     * @param options - Optional configuration
     */
    constructor(code: HttpClientErrorCode | HttpServerErrorCode | number, options: HttpErrorOptions = {}) {
        const errorInfo = getErrorDefinition(code);
        const finalMessage = options.message ?? errorInfo.details;

        super(finalMessage);

        // Frozen, validated copy (see sanitizeHeaders): closes CRLF injection via
        // post-construction mutation and via time-of-check/time-of-use getters.
        const headers = sanitizeHeaders(options.headers);

        // The default of the status is for who says nothing: not for a `null` (no hint), nor for
        // a delay written in `headers`.
        const retryAfter =
            options.retryAfter === undefined
                ? parseRetryAfter(Object.entries(headers ?? {}).find(isRetryAfter)?.[1]) ?? errorInfo.retryAfter
                : options.retryAfter;

        this.name = 'HttpError';
        this.code = errorInfo.code;
        this.status = errorInfo.code;
        this.statusCode = errorInfo.code;
        this.type = errorInfo.type;
        this.title = errorInfo.title;
        this.details = errorInfo.details;
        this.metadata = options.metadata;
        this.retryAfter = normalizeRetryAfter(retryAfter);
        this.expose = options.expose ?? errorInfo.code < 500;
        if (!this.expose) {
            delete (this as { status?: number }).status;
            delete (this as { statusCode?: number }).statusCode;
            // Not enumerable: it is not for the logs.
            Object.defineProperty(this, HIDDEN_ON_PURPOSE, { value: options.expose === false });
        }
        this.errorCode = options.errorCode;
        this.validationErrors = options.validationErrors;
        this.maxValidationErrors = options.maxValidationErrors;
        this.headers = headers;
        this.instance = options.instance;
        this.problemType = options.type;
        this.problemTitle = options.title;
        this.extensions = options.extensions;

        // Native ES2022 error cause + typed accessor. The accessor promises an Error,
        // and a `catch` can give anything: wrap the rest, so that the logs lose nothing.
        if (options.cause !== undefined) {
            this.cause = isError(options.cause)
                ? options.cause
                : new Error(messageOf(options.cause), { cause: options.cause });
        }

        // Maintains proper stack trace for where error was thrown
        if (typeof (Error as any).captureStackTrace === 'function') {
            (Error as any).captureStackTrace(this, HttpError);
        }
    }

    /**
     * The message that is safe to send to clients.
     * Falls back to the generic definition message when `expose` is false.
     */
    get safeMessage(): string {
        return isShown(this) ? this.message : this.details;
    }

    /**
     * HTTP headers that should accompany this error response
     * (e.g. `Retry-After` for 429/503, plus any custom headers).
     */
    getHeaders(): Record<string, string> {
        if (this.retryAfter === undefined) {
            return { ...this.headers };
        }
        // One Retry-After, whatever the case it was given in: Node would send the last, Fetch both.
        const others = Object.entries(this.headers ?? {}).filter((header) => !isRetryAfter(header));
        return {
            ...Object.fromEntries(others),
            'Retry-After': formatRetryAfter(this.retryAfter),
        };
    }

    /**
     * Convert error to plain object for JSON serialization.
     * Note: contains the full (non-sanitized) message - intended for logging.
     * Use `kit.error()` / `toProblemDetails()` for client output.
     */
    toJSON(): Record<string, unknown> {
        return {
            name: this.name,
            code: this.code,
            type: this.type,
            title: this.title,
            message: this.message,
            details: this.details,
            errorCode: this.errorCode,
            metadata: this.metadata,
            retryAfter: this.retryAfter,
            expose: this.expose,
            validationErrors: this.validationErrors,
        };
    }

    /**
     * Build an RFC 9457 Problem Details object for this error.
     * Serve it with `Content-Type: application/problem+json`. Prefer `kit.problem()`: it applies
     * your configuration, and sends what JSON cannot carry as text or leaves it out.
     *
     * @example
     * ```ts
     * const problem = HttpError.notFound('User not found').toProblemDetails({
     *   typeBase: 'https://errors.example.com',
     *   instance: '/users/42',
     * });
     * // { type: 'https://errors.example.com/not_found', title: 'Not Found',
     * //   status: 404, detail: 'User not found', instance: '/users/42' }
     * ```
     */
    toProblemDetails(options: ProblemOptions = {}): ProblemDetails {
        const exposed = options.expose ?? isShown(this);
        const type = problemTypeUri(this.problemType ?? this.type, options.typeBase);
        // A title belongs to a type. That of `about:blank`, and of a status, is the name of the status.
        const hasOwnType = this.problemType !== undefined && type !== 'about:blank';
        const problem: ProblemDetails = {
            type,
            title: (hasOwnType ? this.problemTitle : undefined) ?? this.title,
            status: this.code,
            detail: exposed ? this.message : this.details,
        };

        const instance = options.instance ?? this.instance;
        if (instance) {
            problem.instance = instance;
        }
        if (this.errorCode) {
            problem.code = this.errorCode;
        }
        if (exposed && this.validationErrors?.length) {
            problem.errors = limitIssues(this.validationErrors, options.maxValidationErrors ?? this.maxValidationErrors);
        }
        if (options.requestId) {
            problem.request_id = options.requestId;
        }
        if (options.includeStack) {
            const causes = this.getCauseChain();
            if (this.stack) problem.stack = this.stack;
            if (causes.length > 0) problem.causes = causes;
        }
        const { readExtensions = shownMembers } = options;
        const own = exposed && this.extensions ? readExtensions(this.extensions) : undefined;
        // The reserved members come first, and win. By spread: assigning to `__proto__`, a name that JSON
        // can have, would give the answer a prototype.
        return { ...problem, ...own, ...shownMembers(options.extensions), ...problem };
    }

    // ========================================================================
    // Factory Methods - 4xx Client Errors
    // ========================================================================

    /** 400 Bad Request */
    static badRequest(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(400, { message, metadata });
    }

    /** 401 Unauthorized */
    static unauthorized(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(401, { message, metadata });
    }

    /** 402 Payment Required */
    static paymentRequired(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(402, { message, metadata });
    }

    /** 403 Forbidden */
    static forbidden(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(403, { message, metadata });
    }

    /** 404 Not Found */
    static notFound(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(404, { message, metadata });
    }

    /** 405 Method Not Allowed */
    static methodNotAllowed(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(405, { message, metadata });
    }

    /** 406 Not Acceptable */
    static notAcceptable(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(406, { message, metadata });
    }

    /** 407 Proxy Authentication Required */
    static proxyAuthenticationRequired(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(407, { message, metadata });
    }

    /** 408 Request Timeout */
    static requestTimeout(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(408, { message, metadata });
    }

    /** 409 Conflict */
    static conflict(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(409, { message, metadata });
    }

    /** 410 Gone */
    static gone(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(410, { message, metadata });
    }

    /** 411 Length Required */
    static lengthRequired(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(411, { message, metadata });
    }

    /** 412 Precondition Failed */
    static preconditionFailed(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(412, { message, metadata });
    }

    /** 413 Payload Too Large */
    static payloadTooLarge(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(413, { message, metadata });
    }

    /** 414 URI Too Long */
    static uriTooLong(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(414, { message, metadata });
    }

    /** 415 Unsupported Media Type */
    static unsupportedMediaType(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(415, { message, metadata });
    }

    /** 416 Range Not Satisfiable */
    static rangeNotSatisfiable(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(416, { message, metadata });
    }

    /** 417 Expectation Failed */
    static expectationFailed(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(417, { message, metadata });
    }

    /** 418 I'm a Teapot */
    static imATeapot(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(418, { message, metadata });
    }

    /** 421 Misdirected Request */
    static misdirectedRequest(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(421, { message, metadata });
    }

    /** 422 Unprocessable Entity */
    static unprocessableEntity(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(422, { message, metadata });
    }

    /**
     * 422 Unprocessable Entity with structured validation issues.
     *
     * @example
     * ```ts
     * throw HttpError.validation([
     *   { field: 'email', message: 'Invalid email format', code: 'invalid_format' },
     *   { field: 'age', message: 'Must be >= 18', code: 'too_small' },
     * ]);
     *
     * // An import that reports every bad row, not just the first 1,000
     * throw HttpError.validation(rows, undefined, 422, { maxValidationErrors: 5000 });
     * ```
     */
    static validation(
        errors: ValidationIssue[],
        message = 'Validation failed',
        code: number = 422,
        options: Omit<HttpErrorOptions, 'message' | 'validationErrors'> = {}
    ): HttpError {
        return new HttpError(code, { errorCode: 'VALIDATION_FAILED', ...options, message, validationErrors: errors });
    }

    /** 423 Locked */
    static locked(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(423, { message, metadata });
    }

    /** 424 Failed Dependency */
    static failedDependency(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(424, { message, metadata });
    }

    /** 425 Too Early */
    static tooEarly(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(425, { message, metadata });
    }

    /** 426 Upgrade Required */
    static upgradeRequired(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(426, { message, metadata });
    }

    /** 428 Precondition Required */
    static preconditionRequired(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(428, { message, metadata });
    }

    /** 429 Too Many Requests */
    static tooManyRequests(message?: string, retryAfter?: number | Date | null, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(429, { message, metadata, retryAfter });
    }

    /** 431 Request Header Fields Too Large */
    static requestHeaderFieldsTooLarge(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(431, { message, metadata });
    }

    /** 451 Unavailable For Legal Reasons */
    static unavailableForLegalReasons(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(451, { message, metadata });
    }

    // ========================================================================
    // Factory Methods - 5xx Server Errors
    // ========================================================================

    /** 500 Internal Server Error */
    static internalServerError(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(500, { message, metadata });
    }

    /** 501 Not Implemented */
    static notImplemented(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(501, { message, metadata });
    }

    /** 502 Bad Gateway */
    static badGateway(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(502, { message, metadata });
    }

    /** 503 Service Unavailable */
    static serviceUnavailable(message?: string, retryAfter?: number | Date | null, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(503, { message, metadata, retryAfter });
    }

    /** 504 Gateway Timeout */
    static gatewayTimeout(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(504, { message, metadata });
    }

    /** 505 HTTP Version Not Supported */
    static httpVersionNotSupported(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(505, { message, metadata });
    }

    /** 506 Variant Also Negotiates */
    static variantAlsoNegotiates(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(506, { message, metadata });
    }

    /** 507 Insufficient Storage */
    static insufficientStorage(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(507, { message, metadata });
    }

    /** 508 Loop Detected */
    static loopDetected(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(508, { message, metadata });
    }

    /** 509 Bandwidth Limit Exceeded */
    static bandwidthLimitExceeded(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(509, { message, metadata });
    }

    /** 510 Not Extended */
    static notExtended(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(510, { message, metadata });
    }

    /** 511 Network Authentication Required */
    static networkAuthenticationRequired(message?: string, metadata?: Record<string, unknown>): HttpError {
        return new HttpError(511, { message, metadata });
    }

    // ========================================================================
    // Utility Methods
    // ========================================================================

    /**
     * Create an HttpError from an unknown error.
     *
     * Security: wrapped errors are marked `expose: false` when the resulting
     * status is 5xx, so unexpected internal messages (DB errors, stack info,
     * connection strings...) are never sent to clients. The original message
     * and cause are preserved on the instance for logging.
     *
     * An error's own status is believed when its maker declared it client-facing
     * with a boolean `expose`, as http-errors does. A bare `status` proves nothing:
     * the SDK of an upstream puts there the answer that WE got.
     *
     * System/socket errors (ECONNREFUSED, ETIMEDOUT, undici fetch codes...)
     * are automatically mapped to the semantically correct 502/503/504 -
     * including codes buried in the `cause` chain (e.g. Node's
     * `fetch failed` TypeError) - with the syscall code as `errorCode`.
     */
    static fromError(error: unknown, fallbackCode = 500): HttpError {
        if (HttpError.isHttpError(error)) {
            // For whoever reads it from here on: the logs, a `messageResolver`.
            if (error.expose && !isShown(error)) Object.assign(error, { expose: false });
            return error;
        }

        if (fallbackCode < 400 || fallbackCode > 599) {
            throw new RangeError(
                `fallbackCode must be between 400 and 599, got ${fallbackCode}`
            );
        }

        // An error that declares itself client-facing keeps its status, even when it also has a
        // socket code: raw-body's 400 `ECONNABORTED` is our client hanging up, not an upstream.
        // Recognized system/socket errors come next and win over the generic fallback:
        // they carry more precise gateway semantics (502/503/504).
        const status = declaredStatus(error);
        const known = status !== undefined ? adoptError(error as ForeignError, status) : mapSystemError(error);
        if (known !== undefined) {
            return known;
        }

        // A plain object thrown by an SDK is not a message written for our client, even on a 4xx.
        const isPlainObject = typeof error === 'object' && error !== null && !isError(error);
        return wrapError(error, fallbackCode, { expose: fallbackCode < 500 ? !isPlainObject : undefined });
    }

    /**
     * Check if a value is an `HttpError`.
     *
     * Uses a `Symbol.for()` brand instead of `instanceof`, so it stays correct
     * across module realms and duplicate copies of the class: ESM↔CJS interop
     * and multiple package versions in the dependency tree both resolve correctly.
     */
    static isHttpError(error: unknown): error is HttpError {
        return (
            typeof error === 'object' &&
            error !== null &&
            (error as Record<PropertyKey, unknown>)[HTTP_ERROR_BRAND] === true
        );
    }

    /**
     * Check if error is a client error (4xx)
     */
    isClientError(): boolean {
        return this.code >= 400 && this.code < 500;
    }

    /**
     * Check if error is a server error (5xx)
     */
    isServerError(): boolean {
        return this.code >= 500 && this.code < 600;
    }

    /**
     * Flattened chain of cause messages (most recent first).
     * Useful for structured logging; never serialized to clients in production.
     */
    getCauseChain(): string[] {
        const chain: string[] = [];
        let current: unknown = this.cause;
        let depth = 0;
        while (isError(current) && depth < 10) {
            chain.push(`${current.name}: ${messageOf(current)}`);
            current = (current as { cause?: unknown }).cause;
            depth++;
        }
        // The last cause can be anything, such as the plain object that an SDK gave. An Error made for it
        // has the same text.
        if (current !== undefined && current !== null && !isError(current)) {
            const text = messageOf(current);
            if (!chain.at(-1)?.endsWith(text)) chain.push(text);
        }
        return chain;
    }
}
