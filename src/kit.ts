/**
 * HTTP Response Kit - ResponseKit
 *
 * The single, definitive way to format responses: create an isolated kit
 * with `createResponseKit()`. Every kit owns its configuration - there is
 * no global mutable state anywhere in this library.
 *
 * @module kit
 */

import type {
    SuccessResponseConfig,
    ErrorResponseConfig,
    SuccessResponse,
    ErrorResponse,
    PaginationInput,
    CursorPaginationInput,
    KitConfig,
    ProblemDetails,
    ProblemOptions,
    ResponseCasing,
} from './types';
import { HttpError, isHiddenOnPurpose } from './errors/HttpError';
import { SystemErrorStatusMap } from './errors/system-errors';
import { limitIssues } from './errors/validation';
import { getSuccessDefinition } from './constants/success-definitions';
import { HttpSuccessCode, HttpRedirectCode } from './constants/status-codes';
import { clonePlain, shownMembers } from './clone';

/** Convert a snake_case key to camelCase */
function snakeToCamel(key: string): string {
    return key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

/**
 * Floor to an integer and clamp to a minimum; what is not a number falls back to `min`. A number
 * in another form keeps its value, whatever the types say: databases give a count as a string, a
 * BigInt, a Decimal or a Long, and `total: 0` would tell the client there is nothing.
 */
function clampInt(value: unknown, min: number): number {
    try {
        const n = Number(value);
        return Number.isFinite(n) ? Math.max(min, Math.floor(n)) : min;
    } catch {
        return min; // an object without a value: `?page[toString]=x` in Express 4
    }
}

/** Members of the error envelope that `additionalFields` can never replace (SPEC section 3), as each casing sends them. */
const CORE_MEMBERS = ['success', 'status_code', 'error', 'timestamp', 'metadata', 'retry_after', 'request_id'];
const PROTECTED: Record<ResponseCasing, ReadonlySet<string>> = {
    snake: new Set(CORE_MEMBERS),
    camel: new Set(CORE_MEMBERS.map(snakeToCamel)),
};

/** What JSON makes of a value, with BigInt as decimal strings. Throws for a cycle. */
function throughJson(value: unknown): unknown {
    const json = JSON.stringify(value, (_key, member: unknown) => (typeof member === 'bigint' ? String(member) : member));
    return json === undefined ? undefined : JSON.parse(json);
}

/**
 * The value itself if JSON can carry it, or else a copy with BigInt as decimal strings. Throws for a cycle,
 * and gives `undefined` for what has no JSON, such as a function.
 */
function carriedByJson(value: unknown): unknown {
    try {
        return JSON.stringify(value) === undefined ? undefined : value;
    } catch {
        return throughJson(value);
    }
}

/**
 * What a sanitizer may edit: a copy of what JSON shows. Data with a cycle has no JSON, and is most often
 * a whole `req`, of which a sanitizer keeps a header or two: only the plain objects in it are copied.
 */
function editable(value: unknown): unknown {
    try {
        return throughJson(value);
    } catch {
        return clonePlain(value);
    }
}

// What each hook may return, checked at run time: JavaScript and `any` get past the types.
const isPromise = (value: unknown): boolean => typeof (value as PromiseLike<unknown> | null | undefined)?.then === 'function';
const isOptionalText = (value: unknown): value is string | null | undefined =>
    value === undefined || value === null || typeof value === 'string';
const isOptionalId = (value: unknown): value is string | number | null | undefined =>
    isOptionalText(value) || typeof value === 'number';
const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !isPromise(value);
const isAnything = (_value: unknown): _value is unknown => true;
/** Anything but nothing: a transformer may unwrap the envelope and return an array or a string. */
const isResponse = (value: unknown): value is Record<string, unknown> => value !== undefined && !isPromise(value);

/** Shallow-convert response keys to camelCase (plus pagination metadata) */
function camelizeResponse<R extends Record<string, unknown>>(response: R): R {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(response)) {
        out[snakeToCamel(key)] = value;
    }
    const metadata = shownMembers(out.metadata as Record<string, unknown> | undefined);
    if (metadata.pagination && typeof metadata.pagination === 'object' && !Array.isArray(metadata.pagination)) {
        const pagination: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(shownMembers(metadata.pagination))) {
            pagination[snakeToCamel(key)] = value;
        }
        out.metadata = { ...metadata, pagination };
    }
    return out as R;
}

/** Type guard: is this a success response? */
export function isSuccessResponse(response: SuccessResponse | ErrorResponse): response is SuccessResponse {
    return response.success === true;
}

/** Type guard: is this an error response? */
export function isErrorResponse(response: SuccessResponse | ErrorResponse): response is ErrorResponse {
    return response.success === false;
}

/**
 * An isolated response formatter with its own configuration.
 * Create one with {@link createResponseKit}.
 */
export class ResponseKit {
    private readonly config: KitConfig = {
        includeTimestamp: true,
        format: 'standard',
        casing: 'snake',
        exposeServerErrors: false,
    };

    constructor(config: KitConfig = {}) {
        this.configure(config);
    }

    /**
     * Merge partial configuration into this instance. A member that is `undefined`, or NaN, which is what
     * `Number()` makes of a missing environment variable, leaves the setting as it is.
     */
    configure(config: Partial<KitConfig>): void {
        const given = Object.entries(config).filter(([, value]) => value !== undefined && !Number.isNaN(value));
        Object.assign(this.config, Object.fromEntries(given), {
            customMessages: { ...this.config.customMessages, ...config.customMessages },
        });
    }

    /** Snapshot of the current configuration: changing it does not change the kit */
    getConfig(): Readonly<KitConfig> {
        return { ...this.config, customMessages: { ...this.config.customMessages } };
    }

    /** Whether dev mode is active (stack traces, cause chains) */
    isDevelopment(): boolean {
        // Through `globalThis` on purpose. Bundlers replace the text `process.env.NODE_ENV`, some
        // with "development" by default, some runtimes have no `process`, and Deno throws without
        // --allow-env: none may turn stack traces on in production, or make every error answer fail.
        try {
            return this.config.isDevelopment ?? globalThis.process?.env?.NODE_ENV === 'development';
        } catch {
            return false;
        }
    }

    private finalize<R extends Record<string, unknown>>(response: R): R {
        const pristine: R = this.config.casing === 'camel' ? camelizeResponse(response) : response;
        const transformer = this.config.responseTransformer;
        if (!transformer) {
            return pristine;
        }
        // Hand it a DEEP clone, so that an in-place mutation followed by a failure cannot delete
        // core fields or overwrite a sanitized 5xx message: the fallback is still pristine.
        const transformed = this.callHook('responseTransformer', () => {
            const result: unknown = transformer(clonePlain(pristine));
            // What JSON cannot carry would cost an error its answer. The data of a success is the application's
            // own, and its serializer may know what to do with it.
            return response.success === false ? carriedByJson(result) : result;
        }, isResponse);
        return (transformed === undefined ? pristine : transformed) as R;
    }

    /**
     * Run code of the user's, such as a hook. If it throws, or returns what `isValid` refuses,
     * `onHookError` is told and the result is `undefined`: the caller falls back to its default.
     * Hooks are synchronous, so a promise is refused, and observed: its rejection would end the
     * process.
     */
    private callHook<T>(hook: string, run: () => unknown, isValid: (value: unknown) => value is T): T | undefined {
        try {
            const value = run();
            if (isValid(value)) return value;
            Promise.resolve(value).catch((err: unknown) => this.reportHookError(hook, err));
            throw new TypeError(`${hook} returned ${isPromise(value) ? 'a promise' : value === null ? 'null' : typeof value}`);
        } catch (err) {
            this.reportHookError(hook, err);
            return undefined;
        }
    }

    /** Report a user-hook failure without ever propagating it. */
    private reportHookError(hook: string, err: unknown): void {
        try {
            // An async reporter type-checks too: its rejection would end the process.
            Promise.resolve(this.config.onHookError?.(hook, err)).catch(() => {});
        } catch {
            /* a throwing error reporter is swallowed on purpose */
        }
    }

    /**
     * The correlation id to use: explicit value first, then the configured provider.
     * @internal also used by the adapters, so that answers and logs carry the same id
     */
    resolveRequestId(explicit: string | undefined): string | undefined {
        const provider = this.config.requestIdProvider;
        if (explicit !== undefined || !provider) return explicit;
        const id = this.callHook('requestIdProvider', provider, isOptionalId);
        return id === undefined || id === null ? undefined : String(id);
    }

    /**
     * Whether the error's own text and data may be sent. The call decides first, then the error;
     * `exposeServerErrors` only lifts the default of a 5xx, never an explicit `expose: false`,
     * which system errors have too.
     */
    private isExposed(error: HttpError, override: boolean | undefined): boolean {
        const isLifted = this.config.exposeServerErrors === true && error.isServerError() && !isHiddenOnPurpose(error);
        return override ?? (error.expose || isLifted);
    }

    /** Limit on the validation issues to send: this call's, then the error's own, then the kit's. */
    private maxIssues(error: HttpError, override: number | undefined): number | undefined {
        return override ?? error.maxValidationErrors ?? this.config.maxValidationErrors;
    }

    /** Whether the code stays on the server: that of a hidden system error, when the kit says so. */
    private hidesCode(error: HttpError, exposed: boolean): boolean {
        const isSystemCode = Object.hasOwn(SystemErrorStatusMap, error.errorCode ?? '');
        return this.config.hideSystemErrorCodes === true && !exposed && isSystemCode;
    }

    /**
     * Resolve the outgoing client-facing message for an error.
     *
     * Priority: messageResolver > explicit message (if exposed)
     * > customMessages[code] > generic status description.
     */
    private resolveMessage(error: HttpError, exposed: boolean): string {
        const resolver = this.config.messageResolver;
        const resolved = resolver && this.callHook('messageResolver', () => resolver(error), isOptionalText);
        if (typeof resolved === 'string') return resolved;

        const customDefault = this.config.customMessages?.[error.code];
        const hasExplicitMessage = error.message !== error.details;

        if (exposed && hasExplicitMessage) return error.message;
        return customDefault ?? error.details;
    }

    // ========================================================================
    // Success
    // ========================================================================

    /** Format the body of a success. The HTTP status is yours to set, also for the methods below. */
    success<T = unknown>(config: SuccessResponseConfig<T> = {}): SuccessResponse<T> {
        const { data, message, statusCode = HttpSuccessCode.OK, requestId } = config;
        const metadata = config.metadata ?? {}; // a `null` from a database is "none" too

        const { code } = getSuccessDefinition(statusCode);
        // NaN would be serialized as `null`, and no HTTP status is outside this range.
        if (!Number.isInteger(code) || code < 100 || code > 599) {
            throw new RangeError(`Invalid HTTP status code: ${String(code)}. Must be an integer between 100 and 599.`);
        }

        const response: SuccessResponse<T> = {
            success: true,
            status_code: code,
        };

        if (this.config.includeTimestamp ?? true) {
            response.timestamp = new Date().toISOString();
        }

        const resolvedRequestId = this.resolveRequestId(requestId);
        if (resolvedRequestId) {
            response.request_id = resolvedRequestId;
        }

        // Don't include data for 204 No Content, 205 Reset Content, and 304 Not Modified
        if (
            code !== HttpSuccessCode.NO_CONTENT &&
            code !== HttpSuccessCode.RESET_CONTENT &&
            code !== HttpRedirectCode.NOT_MODIFIED
        ) {
            if (data !== null && data !== undefined) {
                response.data = data;
            }
        }

        if (message) {
            response.message = message;
        }

        if (Object.keys(metadata).length > 0) {
            response.metadata = metadata;
        }

        return this.finalize(response);
    }

    // ========================================================================
    // Error
    // ========================================================================

    /**
     * Format an error response as the standard envelope.
     *
     * `error()` always produces the proprietary envelope (typed `ErrorResponse`);
     * `problem()` always produces RFC 9457 Problem Details. The kit's `format`
     * option selects which one the framework adapters emit — it deliberately does
     * NOT change `error()`'s shape, so the return type is stable and sound (a
     * runtime-computed format cannot silently make `.error` undefined). For RFC
     * 9457 output call `problem()`, or let an adapter honor `format: 'problem'`.
     *
     * Security: when the error is not exposable (5xx by default), the outgoing
     * message falls back to the generic status description (or the configured
     * custom message for that code); `metadata` and validation issues are
     * omitted. The original message stays available on the error instance for
     * logging.
     */
    error(err: unknown, config: ErrorResponseConfig = {}): ErrorResponse {
        const error = HttpError.fromError(err, config.fallbackCode);
        const { includeStack, additionalFields, requestId } = config;
        const cfg = this.config;
        const resolvedRequestId = this.resolveRequestId(requestId);

        const exposed = this.isExposed(error, config.expose);

        const response: ErrorResponse = {
            success: false,
            status_code: error.code,
            error: {
                type: error.type,
                title: error.title,
                message: this.resolveMessage(error, exposed),
            },
        };

        if (cfg.includeTimestamp ?? true) {
            response.timestamp = new Date().toISOString();
        }

        if (resolvedRequestId) {
            response.request_id = resolvedRequestId;
        }

        // Stable application-level error code
        if (error.errorCode && !this.hidesCode(error, exposed)) {
            response.error.code = error.errorCode;
        }

        // Include generic error details (always safe: comes from definitions)
        if (error.details) {
            response.error.details = error.details;
        }

        // Structured validation issues: field names and values, so they follow the message
        if (exposed && error.validationErrors?.length) {
            const errors = limitIssues(error.validationErrors, this.maxIssues(error, config.maxValidationErrors));
            Object.assign(response.error, this.serializable('validationErrors', { errors }));
        }

        // Stack trace + cause chain in development mode only (separate fields)
        if (includeStack ?? this.isDevelopment()) {
            const causes = error.getCauseChain();
            if (error.stack) response.error.stack = error.stack;
            if (causes.length > 0) response.error.causes = causes;
        }

        // Include retry-after (seconds) in the body. A `Date` retryAfter is
        // carried by the `Retry-After` header only (see HttpError.getHeaders).
        const retryAfter = config.retryAfter ?? error.retryAfter;
        if (typeof retryAfter === 'number') {
            response.retry_after = retryAfter;
        }

        // Include metadata only when the error is exposable (may contain internals)
        const metadata = exposed ? this.publicMetadata(error) : {};
        if (Object.keys(metadata).length > 0) {
            response.metadata = metadata;
        }

        // Add any additional fields (protecting core structure). Compared under the name that goes
        // on the wire: with camel casing `statusCode` would take the place of `status_code`.
        const casing = cfg.casing ?? 'snake';
        const extra = Object.entries(shownMembers(additionalFields)).filter(
            ([key]) => !PROTECTED[casing].has(casing === 'camel' ? snakeToCamel(key) : key)
        );
        return this.finalize({ ...response, ...this.serializable('additionalFields', Object.fromEntries(extra)) });
    }

    /** What `metadata` shows of an error: its extensions and its metadata. */
    private publicMetadata(error: HttpError): Record<string, unknown> {
        return this.serializable('metadata', this.sanitized('metadata', () => {
            const metadata = shownMembers(error.metadata);
            return error.extensions ? { ...shownMembers(error.extensions), ...metadata } : metadata;
        }));
    }

    /** The data of an error that `read` gives, after the user's sanitizer. */
    private sanitized(source: string, read: () => Record<string, unknown>): Record<string, unknown> {
        const data = (this.callHook(source, read, isAnything) ?? {}) as Record<string, unknown>;
        const sanitizer = this.config.metadataSanitizer;
        if (!sanitizer || Object.keys(data).length === 0) return data;
        // It gets what JSON shows, in a copy: what an entity hides stays hidden, and what the hook
        // deletes in place stays in the logs and in the caller's own objects. One that fails must fail
        // closed: nothing, rather than unsanitized data.
        return this.callHook('metadataSanitizer', () => {
            for (const key of Object.keys(data)) data[key] = editable(data[key]);
            return sanitizer(data);
        }, isObject) ?? {};
    }

    /**
     * `record` as JSON can carry it. A BigInt or a cycle would make the framework's serializer
     * throw later, and its own error page replace the whole answer. A BigInt becomes a decimal
     * string. A member with a cycle in it is dropped whole: without the cycle, the rest of a
     * `req` would go to the client.
     */
    private serializable<T extends Record<string, unknown>>(source: string, record: T): T {
        try {
            JSON.stringify(record);
            return record;
        } catch {
            const members = Object.entries(record)
                .map(([key, value]) => [key, this.callHook(source, () => throughJson(value), isAnything)] as const)
                .filter(([, value]) => value !== undefined);
            return Object.fromEntries(members) as T;
        }
    }

    /** Format a response from any error (converts to HttpError first, as `error()` does) */
    fromError(error: unknown, config: ErrorResponseConfig = {}): ErrorResponse {
        return this.error(error, config);
    }

    /**
     * Build an RFC 9457 Problem Details body from any error.
     * Serve it with `Content-Type: application/problem+json`
     * (see `PROBLEM_CONTENT_TYPE`).
     */
    problem(error: unknown, options: ProblemOptions = {}): ProblemDetails {
        const httpError = HttpError.fromError(error);
        const exposed = this.isExposed(httpError, options.expose);
        const problem = httpError.toProblemDetails({
            ...options,
            expose: exposed,
            typeBase: options.typeBase ?? this.config.problemTypeBase,
            requestId: this.resolveRequestId(options.requestId),
            includeStack: options.includeStack ?? this.isDevelopment(),
            maxValidationErrors: this.maxIssues(httpError, options.maxValidationErrors),
            readExtensions: (extensions) => this.sanitized('extensions', () => shownMembers(extensions)),
        });
        problem.detail = this.resolveMessage(httpError, exposed);
        // That method is the error's own, and in an older copy of the package it sends them.
        if (!exposed && problem.errors === httpError.validationErrors) {
            delete problem.errors;
        }
        if (this.hidesCode(httpError, exposed)) {
            delete problem.code;
        }
        return this.serializable('extensions', problem);
    }

    // ========================================================================
    // Convenience Methods
    // ========================================================================

    /** 200 OK */
    ok<T = unknown>(data?: T, message?: string): SuccessResponse<T> {
        return this.success<T>({ data, message, statusCode: HttpSuccessCode.OK });
    }

    /** 201 Created. Only the body: send it with that status, `res.status(201).json(...)`. */
    created<T = unknown>(data?: T, message?: string): SuccessResponse<T> {
        return this.success<T>({ data, message, statusCode: HttpSuccessCode.CREATED });
    }

    /** 202 Accepted. Only the body: send it with that status. */
    accepted<T = unknown>(data?: T, message?: string): SuccessResponse<T> {
        return this.success<T>({ data, message, statusCode: HttpSuccessCode.ACCEPTED });
    }

    /** 204 No Content. HTTP gives this status no body: end the response with `res.status(204).end()`. */
    noContent(): SuccessResponse<never> {
        return this.success<never>({ statusCode: HttpSuccessCode.NO_CONTENT });
    }

    /** 206 Partial Content. Only the body: send it with that status. */
    partialContent<T = unknown>(data?: T, message?: string): SuccessResponse<T> {
        return this.success<T>({ data, message, statusCode: HttpSuccessCode.PARTIAL_CONTENT });
    }

    /** 304 Not Modified. HTTP gives this status no body: end the response without one. */
    notModified(): SuccessResponse<never> {
        return this.success<never>({ statusCode: HttpRedirectCode.NOT_MODIFIED });
    }

    // ========================================================================
    // Pagination
    // ========================================================================

    /**
     * Create an offset-based paginated success response.
     *
     * Inputs are normalized uniformly so a hostile or malformed value can never
     * reach the client contract: `page` clamps to a positive integer (≥ 1),
     * `limit` to ≥ 1 (avoids division by zero), `total` to a non-negative
     * integer. Non-integers are floored. This mirrors the spec's clamping policy.
     */
    paginated<T = unknown>(data: T[], pagination: PaginationInput, message?: string): SuccessResponse<T[]> {
        const effectiveLimit = clampInt(pagination.limit, 1);
        const effectivePage = clampInt(pagination.page, 1);
        const effectiveTotal = clampInt(pagination.total, 0);
        const totalPages = clampInt(pagination.totalPages ?? Math.ceil(effectiveTotal / effectiveLimit), 0);
        return this.success<T[]>({
            data,
            message,
            metadata: {
                pagination: {
                    page: effectivePage,
                    limit: effectiveLimit,
                    total: effectiveTotal,
                    total_pages: totalPages,
                    has_next: effectivePage < totalPages,
                    has_prev: effectivePage > 1,
                },
            },
        });
    }

    /**
     * Create a cursor-based paginated success response.
     *
     * @example
     * ```ts
     * kit.paginatedCursor(items, { nextCursor: 'eyJpZCI6NDJ9', limit: 20 });
     * // metadata.pagination: { next_cursor, limit, has_next: true, has_prev: false }
     * ```
     */
    paginatedCursor<T = unknown>(data: T[], cursor: CursorPaginationInput, message?: string): SuccessResponse<T[]> {
        const { nextCursor, prevCursor, limit, total } = cursor;
        const pagination: Record<string, unknown> = {
            // An empty next cursor is how protobuf APIs say "that was the last page" (AIP-158): told
            // otherwise, a client sends it back and starts again. An empty previous one is page one.
            has_next: nextCursor !== undefined && nextCursor !== null && nextCursor !== '',
            has_prev: prevCursor !== undefined && prevCursor !== null,
        };
        if (nextCursor !== undefined) pagination.next_cursor = nextCursor;
        if (prevCursor !== undefined) pagination.prev_cursor = prevCursor;
        // A `null` is "not known" here too: `total: 0` would say that there is nothing.
        if (limit !== undefined && limit !== null) pagination.limit = clampInt(limit, 1);
        if (total !== undefined && total !== null) pagination.total = clampInt(total, 0);

        return this.success<T[]>({ data, message, metadata: { pagination } });
    }
}

/**
 * Create an isolated ResponseKit instance with its own configuration.
 * This is the entry point of the library.
 *
 * @example
 * ```ts
 * const api = createResponseKit({
 *   format: 'problem',
 *   problemTypeBase: 'https://errors.example.com',
 * });
 *
 * api.ok(user);
 * api.error(HttpError.notFound('No such user'), { requestId: req.id });
 * ```
 */
export function createResponseKit(config: KitConfig = {}): ResponseKit {
    return new ResponseKit(config);
}
