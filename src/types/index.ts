/**
 * HTTP Response Kit - Type Definitions
 * @module types
 */

// ============================================================================
// Error Types
// ============================================================================

/**
 * Information structure for HTTP errors
 */
export interface HttpErrorInfo {
    /** Lowercase identifier for the error type */
    type: string;
    /** Human-readable title */
    title: string;
    /** HTTP status code */
    code: number;
    /** Default error description */
    details: string;
    /** Optional retry-after time in seconds */
    retryAfter?: number;
    /** Optional resolution suggestion */
    resolution?: string;
}

/**
 * A single validation issue, used for structured 422/400 responses.
 * Mirrors the common `errors[]` extension of RFC 9457.
 */
export interface ValidationIssue {
    /** The field/path that failed validation (e.g. "email", "items.0.qty") */
    field: string;
    /** Human-readable description of the issue */
    message: string;
    /** Optional stable machine-readable code (e.g. "too_short") */
    code?: string | undefined;
}

/**
 * Configuration options for HttpError
 */
export interface HttpErrorOptions {
    /** Custom error message */
    message?: string | undefined;
    /**
     * Data for the client: sent when the error is exposed, as every 4xx is by default. What is
     * only for your logs goes in `cause`. Problem Details leave it out: use `extensions` there.
     */
    metadata?: Record<string, unknown> | undefined;
    /**
     * Original error cause (also set as the native ES2022 `Error.cause`). As there, it can
     * be anything a `catch` gives; what is not an Error is wrapped in one.
     */
    cause?: unknown;
    /**
     * Retry-after hint: a non-negative number of seconds, rounded up to an integer,
     * or an absolute `Date` (serialized as an HTTP-date in the `Retry-After` header).
     * Validated at construction — RFC 9110 §10.2.3. Without it 429 and 503 say 60
     * seconds; `null` says nothing, for when you do not know.
     */
    retryAfter?: number | Date | null | undefined;
    /**
     * Whether the error message is safe to expose to clients.
     * Defaults to `true` for 4xx and `false` for 5xx (security best practice:
     * internal server error messages are never leaked unless explicitly allowed).
     */
    expose?: boolean | undefined;
    /**
     * Stable application-level error code, independent from the HTTP status
     * (e.g. "USER_NOT_FOUND", "ERR-1042"). Serialized as `error.code`.
     */
    errorCode?: string | undefined;
    /** Structured validation issues (serialized as `error.errors` when the error is exposed) */
    validationErrors?: ValidationIssue[] | undefined;
    /** Limit on the issues sent for this error (default: that of the kit, 1,000) */
    maxValidationErrors?: number | undefined;
    /**
     * Extra HTTP headers to send with the error (merged into `getHeaders()`). CR, LF and NUL
     * are refused here. The adapters drop a header that Node would not send for another
     * character, such as a typographic apostrophe, and report it to `onHookError`.
     */
    headers?: Record<string, string> | undefined;
    /** RFC 9457 `instance`: URI identifying this specific occurrence */
    instance?: string | undefined;
    /**
     * RFC 9457 `type`, what tells two errors with the same status apart: a URI, or a
     * name that is joined to the kit's `problemTypeBase` (without a base it is not
     * sent). The standard envelope does not show it: its `error.type` is that of the
     * status, and `errorCode` does this job there.
     */
    type?: string | undefined;
    /**
     * RFC 9457 `title` of that `type`: what it means in a few words, the same at every
     * occurrence. Only sent together with it. Without a type, and in the standard envelope,
     * the title is that of the status.
     */
    title?: string | undefined;
    /**
     * RFC 9457 extension members: data for the client, such as `{ balance: 30 }`. Sent
     * when the error is exposed, as members of the problem in Problem Details and as
     * part of `metadata` in the standard envelope.
     */
    extensions?: Record<string, unknown> | undefined;
}

// ============================================================================
// Success Types
// ============================================================================

/**
 * Information structure for HTTP success responses
 */
export interface HttpSuccessInfo {
    /** HTTP status code */
    code: number;
    /** Description of the status */
    description: string;
}

/**
 * Configuration for success responses
 */
export interface SuccessResponseConfig<T = unknown> {
    /** Response data payload */
    data?: T | undefined;
    /** Custom success message */
    message?: string | undefined;
    /** HTTP status code (default: 200). An integer between 100 and 599, or `success()` throws. */
    statusCode?: number | undefined;
    /** Additional metadata */
    metadata?: Record<string, unknown> | undefined;
    /** Correlation/request id echoed as `request_id` */
    requestId?: string | undefined;
}

/**
 * Configuration for error responses
 */
export interface ErrorResponseConfig {
    /** Include stack trace in response (overrides dev-mode default) */
    includeStack?: boolean | undefined;
    /** Additional fields to include */
    additionalFields?: Record<string, unknown> | undefined;
    /** Fallback status code for unknown errors. A 4xx exposes their original text. */
    fallbackCode?: number | undefined;
    /** Correlation/request id echoed as `request_id` */
    requestId?: string | undefined;
    /**
     * @deprecated It never had an effect: the standard envelope has no `instance`. Give it to
     * `kit.problem()` or to the error.
     */
    instance?: string | undefined;
    /** Force-expose (or hide) the error message regardless of `error.expose` */
    expose?: boolean | undefined;
    /** Limit on the validation issues to send, regardless of the error's own and the kit's */
    maxValidationErrors?: number | undefined;
    /** The delay that a limiter wrote on the response, in place of the error's own. @internal */
    retryAfter?: number | Date | undefined;
}

// ============================================================================
// Library Configuration
// ============================================================================

/** Output key casing for generated responses */
export type ResponseCasing = 'snake' | 'camel';

/** Output format: proprietary envelope or RFC 9457 Problem Details */
export type ResponseFormat = 'standard' | 'problem';

/**
 * Per-instance kit configuration (there is no global configuration:
 * every `createResponseKit()` call owns an isolated copy of this).
 */
export interface KitConfig {
    /**
     * Enable development mode (includes stack traces). Default: `NODE_ENV` is
     * "development", read at run time. Do not pass `process.env.NODE_ENV === ...`
     * here: a bundler can rewrite it to `true`.
     */
    isDevelopment?: boolean | undefined;
    /** Include timestamp in responses (default: true) */
    includeTimestamp?: boolean | undefined;
    /** Custom default messages per error code */
    customMessages?: Partial<Record<number, string>> | undefined;
    /**
     * Custom response transformer (applied last). Prefer returning a new object
     * over mutating the argument in place: it is given a clone, so if it throws, or
     * makes of an error something with a cycle in it, the kit safely falls back to the
     * un-transformed response. Class instances in it (dates, ORM entities), and what
     * has a `toJSON()`, are your own objects, not copies: never edit those.
     */
    responseTransformer?: ((response: Record<string, unknown>) => Record<string, unknown>) | undefined;
    /**
     * Error output format for the framework adapters (default: 'standard').
     * 'problem' makes the adapters emit RFC 9457 `application/problem+json`.
     * It does not change `kit.error()` (always the envelope); use `kit.problem()`
     * for a Problem Details body directly.
     */
    format?: ResponseFormat | undefined;
    /**
     * Key casing of generated responses (default: 'snake'). The response types describe
     * the snake_case members: with 'camel', `body.status_code` compiles and is undefined.
     */
    casing?: ResponseCasing | undefined;
    /**
     * Base URI used to build RFC 9457 `type` URIs
     * (e.g. "https://errors.example.com" -> "https://errors.example.com/not_found").
     * Defaults to "about:blank" semantics when unset.
     */
    problemTypeBase?: string | undefined;
    /**
     * Message resolver hook (i18n / localization).
     * Return a string to override the outgoing message, or undefined to keep it.
     *
     * What you return is sent as it is, for 5xx too, while `error.message` is the
     * original text: never fall back to it unless `error.expose` is true.
     */
    messageResolver?: ((error: HttpErrorLike) => string | undefined) | undefined;
    /**
     * Sanitizer applied to the `metadata` and the `extensions` of ERRORS before
     * serialization, in both formats (strip PII, secrets, internal fields...). It gets a
     * copy of what JSON shows, which it may edit in place: an entity is the plain object
     * that its `toJSON()` gives, a date is a string. Only a member with a cycle in it,
     * such as a whole `req`, has no JSON and holds your own class instances. The
     * metadata of `success()`, what a call adds to one response (`additionalFields`,
     * `extensions`) and validation issues do not pass through it.
     */
    metadataSanitizer?: ((metadata: Record<string, unknown>) => Record<string, unknown>) | undefined;
    /**
     * Expose the message, metadata and validation issues of 5xx errors to clients,
     * in both formats (default: false). An explicit `expose: false` still hides them,
     * and so does a system error. Strongly discouraged in production.
     */
    exposeServerErrors?: boolean | undefined;
    /**
     * Keep the syscall code of a hidden system error (`ECONNREFUSED`, `ENOTFOUND`...)
     * out of the answer, in both formats. To whoever can choose a URL that your server
     * fetches, that code tells which internal hosts and ports exist. It stays on the
     * error for the logs. Default: false.
     */
    hideSystemErrorCodes?: boolean | undefined;
    /**
     * Validation issues sent for one error, at most (default: 1,000). When there are
     * more, the last one says how many were left out. `Infinity` sends them all.
     */
    maxValidationErrors?: number | undefined;
    /**
     * Fallback source for the correlation id when a `requestId` is not passed
     * explicitly to `success()` / `error()` / `problem()`. Wire it to an
     * `AsyncLocalStorage` store (see `http-response-kit/context`) to propagate
     * the id automatically across every response — success and error alike.
     */
    requestIdProvider?: (() => string | undefined) | undefined;
    /**
     * Notified when a user hook (`messageResolver`, `metadataSanitizer`,
     * `responseTransformer`, `requestIdProvider`) throws or returns something
     * unusable, a promise included (hooks are synchronous), and when an adapter's
     * `onError` throws or rejects. Also when something had to be left out of an answer:
     * `metadata`, `extensions`, `validationErrors` or `additionalFields` that JSON cannot
     * carry, one of the `headers` that Node cannot send. The kit always falls back to
     * safe default behavior; this hook only surfaces the failure for logging. Its own
     * failures are swallowed. Without it, what an adapter has to tell (`onError`,
     * `headers`) goes to `console.error`.
     */
    onHookError?: ((hook: string, error: unknown) => void) | undefined;
}

/**
 * Minimal structural view of HttpError used in config hooks
 * (avoids circular type imports).
 */
export interface HttpErrorLike {
    code: number;
    type: string;
    title: string;
    message: string;
    errorCode?: string | undefined;
    metadata?: Record<string, unknown> | undefined;
    /** Whether `message` may be sent to clients */
    expose?: boolean;
}

// ============================================================================
// Response Types
// ============================================================================

/**
 * Standard success response structure.
 * The index signature `[key: string]: unknown` is for the members that a
 * `responseTransformer` adds.
 */
export interface SuccessResponse<T = unknown> {
    success: true;
    status_code: number;
    timestamp?: string;
    request_id?: string;
    data?: T;
    message?: string;
    metadata?: Record<string, unknown>;
    [key: string]: unknown;
}

/**
 * Standard error response structure.
 * The index signature `[key: string]: unknown` allows additional fields via
 * `additionalFields`, but extra properties will be typed as `unknown` at compile time.
 */
export interface ErrorResponse {
    success: false;
    status_code: number;
    timestamp?: string;
    request_id?: string;
    retry_after?: number;
    error: {
        type: string;
        title: string;
        message: string;
        code?: string;
        details?: string;
        errors?: ValidationIssue[];
        stack?: string;
        causes?: string[];
    };
    metadata?: Record<string, unknown>;
    [key: string]: unknown;
}

// ============================================================================
// RFC 9457 Problem Details
// ============================================================================

/**
 * RFC 9457 (obsoletes RFC 7807) Problem Details object.
 * Serve with `Content-Type: application/problem+json`.
 */
export interface ProblemDetails {
    /** URI reference identifying the problem type (default "about:blank") */
    type: string;
    /** Short human-readable summary of the problem type */
    title: string;
    /** HTTP status code */
    status: number;
    /** Human-readable explanation specific to this occurrence */
    detail?: string;
    /** URI reference identifying this specific occurrence */
    instance?: string;
    /** Extension: stable application error code */
    code?: string;
    /** Extension: validation issues */
    errors?: ValidationIssue[];
    /** Extension: correlation/request id */
    request_id?: string;
    /** Extensions of development mode: stack trace and messages of the causes */
    stack?: string;
    causes?: string[];
    /** Extension members */
    [key: string]: unknown;
}

/** Options for building a Problem Details object */
export interface ProblemOptions {
    /** Base URI for the `type` member (overrides config) */
    typeBase?: string | undefined;
    /** `instance` member */
    instance?: string | undefined;
    /** Correlation/request id */
    requestId?: string | undefined;
    /** Extension members of this response, added to those of the error. Always sent. */
    extensions?: Record<string, unknown> | undefined;
    /** Include stack trace and causes (`kit.problem()` overrides its dev-mode default with it) */
    includeStack?: boolean | undefined;
    /** Force-expose (or hide) the error message */
    expose?: boolean | undefined;
    /** Limit on the validation issues to send, regardless of the error's own and the kit's */
    maxValidationErrors?: number | undefined;
    /** What to show of the error's own `extensions`: a kit passes them through its sanitizer. @internal */
    readExtensions?: ((extensions: Record<string, unknown>) => Record<string, unknown>) | undefined;
}

// ============================================================================
// Pagination Types
// ============================================================================

/**
 * Input parameters for offset-based paginated responses
 */
export interface PaginationInput {
    /** Current page number */
    page: number;
    /** Items per page */
    limit: number;
    /** Total number of items */
    total: number;
    /** Optional pre-computed total pages (overrides auto-calculation) */
    totalPages?: number | undefined;
}

/**
 * Pagination metadata included in paginated responses
 */
export interface PaginationMeta {
    page: number;
    limit: number;
    total: number;
    total_pages: number;
    has_next: boolean;
    has_prev: boolean;
}

/**
 * Input parameters for cursor-based paginated responses
 */
export interface CursorPaginationInput {
    /** Cursor pointing to the next page (absent, `null` or empty = no next page) */
    nextCursor?: string | null | undefined;
    /** Cursor pointing to the previous page (absent or `null` = no previous page) */
    prevCursor?: string | null | undefined;
    /** Items per page */
    limit?: number | undefined;
    /** Optional total count, when known */
    total?: number | undefined;
}

// ============================================================================
// Error Catalog Types
// ============================================================================

/** Definition of a single domain error in a catalog */
export interface CatalogEntry {
    /** HTTP status code (e.g. 404) */
    status: number;
    /** Default client-facing message */
    message?: string | undefined;
    /** RFC 9457 `title` of the `type` below. Problem Details only, and only together with it */
    title?: string | undefined;
    /** Whether the message is exposable (defaults to status < 500) */
    expose?: boolean | undefined;
    /** Default metadata */
    metadata?: Record<string, unknown> | undefined;
    /** Default RFC 9457 `type`: a URI, or a name joined to the kit's `problemTypeBase` */
    type?: string | undefined;
    /** Default RFC 9457 extension members */
    extensions?: Record<string, unknown> | undefined;
}
