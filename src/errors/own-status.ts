/**
 * HTTP Response Kit - When an error's own status may be believed
 *
 * The `status` on an error is often somebody else's answer. The SDK of an upstream puts
 * there the status, and the headers, that the upstream gave to US: passing on its 401
 * would log our own user out because our key has expired. So a status is believed only
 * with proof that it was chosen for this client, and in doubt the answer is a 500.
 *
 * Proof is one of:
 *  1. `expose`, the contract of http-errors and of all that is built on it (body-parser,
 *     Koa's `ctx.throw()`, @fastify/sensible...). `HttpError.fromError()` checks this one;
 *  2. the framework itself made the error;
 *  3. our own response already says the same.
 * Only an adapter can know the last two: see `adapters/shared`.
 *
 * @module errors/own-status
 */

import { type HttpError, isError, parseRetryAfter, wrapError } from './HttpError';
import { findSystemErrorCode } from './system-errors';

/** What other libraries put on their errors: nothing here can be taken for granted. */
export type ForeignError = Readonly<Record<string, unknown>>;

/** The headers RFC 9110 ties to an error status. No other header is taken from a foreign error. */
const ERROR_HEADERS: ReadonlySet<string> = new Set([
    'www-authenticate', 'proxy-authenticate', 'allow', 'retry-after', 'content-range',
    'upgrade', 'connection', 'accept', 'accept-encoding', 'accept-patch', 'accept-post',
]);

/**
 * The 4xx or 5xx an error claims for itself. A claim, not a proof. A 500 is not even that when a system
 * error is behind it: http-errors and Fastify write one on whatever has no status. Unless it is public,
 * which nobody writes by default.
 */
export function claimedStatus(error: unknown): number | undefined {
    const { status, statusCode, expose } = Object(error) as ForeignError;
    const claimed = [status, statusCode].find(
        (code): code is number => Number.isInteger(code) && (code as number) >= 400 && (code as number) <= 599
    );
    return claimed === 500 && expose !== true && findSystemErrorCode(error) !== undefined ? undefined : claimed;
}

/** The status of an error that its maker declared client-facing with a boolean `expose` (proof 1). */
export function declaredStatus(error: unknown): number | undefined {
    const status = claimedStatus(error);
    const { expose } = Object(error) as ForeignError;
    // Only an Error: a plain object is often the JSON of another service, `expose` included.
    if (status === undefined || typeof expose !== 'boolean' || !isError(error)) {
        return undefined;
    }
    // `createError(502, sdkError)` of http-errors is not a 502. It marks the SDK's error in
    // place and keeps the status it finds there: the upstream's 401, now with `expose: true`.
    // The order of the members tells: http-errors adds `expose` first, then the status members
    // that are missing. One that is older than `expose` was there before.
    const members = Object.getOwnPropertyNames(error).filter((name) => /^(expose|status|statusCode)$/.test(name));
    if (members.length < 3) {
        return status;
    }
    // So was the status of a class that has no `expose`, as in restify-clients.
    const made = Object(Object.getPrototypeOf(error)) as ForeignError;
    const isBare = claimedStatus(made) !== undefined && typeof made.expose !== 'boolean';
    return members[0] !== 'expose' || isBare ? undefined : status;
}

/**
 * The HttpError for a foreign error whose status is believed: its text if it is a 4xx (or as
 * its `expose` says) and not that of a system call, and its error headers. No delay is made up
 * when it gives none.
 */
export function adoptError(error: ForeignError, status: number, headers: unknown = error.headers): HttpError {
    const { message, expose, syscall } = error;
    // When it only repeats the default of the status, as in every 5xx of http-errors, nobody chose it.
    const chosen = typeof expose === 'boolean' && expose !== (status < 500) ? expose : undefined;
    // A plain object in http-errors, a `Headers` in Hono.
    const source = Object(headers) as Iterable<[string, unknown]> | Record<string, unknown>;
    const own: Record<string, string> = {};
    for (const [name, value] of Symbol.iterator in source ? (source as Iterable<[string, unknown]>) : Object.entries(source)) {
        const key = name.toLowerCase();
        // Without CR, LF and NUL, which the constructor refuses. What else Node cannot send is dropped by
        // the adapter, which says so.
        if (ERROR_HEADERS.has(key) && !/[\r\n\0]/.test(String(value))) own[key] = String(value);
    }
    return wrapError(error, status, {
        message: typeof message === 'string' && message !== '' ? message : undefined,
        // What a system call says names our paths and addresses. http-errors declares it public all the same
        // when somebody makes a 4xx of it, as koa-send does with a missing file.
        expose: typeof syscall === 'string' ? false : chosen,
        headers: own,
        retryAfter: parseRetryAfter(own['retry-after']) ?? null,
    });
}
