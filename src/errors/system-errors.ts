/**
 * HTTP Response Kit - System/socket error mapping
 *
 * Maps Node.js system errors (socket, DNS, timeout - including the undici
 * codes thrown by Node 18+ global `fetch`) to the semantically correct
 * 5xx HTTP status:
 *
 * - upstream refused / reset / unreachable,
 *   certificate or answer not valid        -> 502 Bad Gateway
 * - upstream timed out                     -> 504 Gateway Timeout
 * - temporary local exhaustion / DNS retry -> 503 Service Unavailable
 *
 * These are NOT new HTTP statuses: socket errors are causes, and this module
 * translates them into the right response. Mapped errors are always
 * `expose: false` (the raw message stays on the instance for logging) and
 * carry the syscall code as `errorCode` for telemetry.
 *
 * @module errors/system-errors
 */

import { HttpError, wrapError } from './HttpError';

/**
 * Mapping from Node.js / undici error codes to HTTP status codes.
 * Exported so consumers can inspect or extend their own logic on top.
 */
export const SystemErrorStatusMap: Readonly<Record<string, number>> = Object.freeze({
    // Connection-level failures -> 502 Bad Gateway
    ECONNREFUSED: 502,
    ECONNRESET: 502,
    ECONNABORTED: 502,
    EPIPE: 502,
    EHOSTUNREACH: 502,
    EHOSTDOWN: 502,
    ENETUNREACH: 502,
    ENETDOWN: 502,
    ENOTFOUND: 502,        // DNS: host does not resolve
    EPROTO: 502,           // TLS handshake or HTTP protocol failure

    // The upstream's certificate does not verify -> 502 Bad Gateway
    ERR_TLS_CERT_ALTNAME_INVALID: 502,
    HOSTNAME_MISMATCH: 502,
    CERT_HAS_EXPIRED: 502,
    CERT_NOT_YET_VALID: 502,
    CERT_REVOKED: 502,
    CERT_SIGNATURE_FAILURE: 502,
    CERT_UNTRUSTED: 502,
    DEPTH_ZERO_SELF_SIGNED_CERT: 502,
    SELF_SIGNED_CERT_IN_CHAIN: 502,
    UNABLE_TO_GET_ISSUER_CERT: 502,
    UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 502,
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 502,
    INVALID_PURPOSE: 502,  // only for clients, or signed by what is not a CA
    INVALID_CA: 502,
    PATH_LENGTH_EXCEEDED: 502,
    CERT_CHAIN_TOO_LONG: 502,
    CERT_REJECTED: 502,

    // Timeouts -> 504 Gateway Timeout
    ETIMEDOUT: 504,
    ESOCKETTIMEDOUT: 504,
    ERR_SOCKET_CONNECTION_TIMEOUT: 504,
    ERR_TLS_HANDSHAKE_TIMEOUT: 504,

    // Temporary conditions -> 503 Service Unavailable
    EAI_AGAIN: 503,        // DNS: temporary resolution failure
    EMFILE: 503,           // too many open files (fd exhaustion)
    ENFILE: 503,
    ENOBUFS: 503,
    EADDRNOTAVAIL: 503,    // no local port left for outgoing connections

    // The names that a DNS query has for what a lookup calls ENOTFOUND, EAI_AGAIN or a timeout:
    // `dns.resolveSrv()`, for a `mongodb+srv` address
    ENODATA: 502,
    ESERVFAIL: 503,
    EREFUSED: 503,
    ETIMEOUT: 504,

    // undici / Node 18+ global fetch
    UND_ERR_CONNECT_TIMEOUT: 504,
    UND_ERR_HEADERS_TIMEOUT: 504,
    UND_ERR_BODY_TIMEOUT: 504,
    UND_ERR_SOCKET: 502,
    UND_ERR_DESTROYED: 502,
    UND_ERR_INFO: 502,     // HTTP/2: the upstream closed the stream before its answer
    UND_ERR_CLOSED: 502,
    UND_ERR_HEADERS_OVERFLOW: 502,
    UND_ERR_RES_CONTENT_LENGTH_MISMATCH: 502,
    UND_ERR_RES_EXCEEDED_MAX_SIZE: 502,
    UND_ERR_PRX_CONN: 502,
    UND_ERR_PRX_TLS: 502,
    ERR_HTTP2_STREAM_ERROR: 502, // HTTP/2, which the `fetch` of Node 26 negotiates by default
    ERR_HTTP2_SESSION_ERROR: 502,
});

/** The code of the map that says the same as a failure which carries none of them. */
function closestCode(name: unknown, code: unknown): string | undefined {
    // `AbortSignal.timeout()` rejects with a DOMException, whose code is a number. The number
    // counts: a local pool that is busy throws a TimeoutError too, and that is not a gateway.
    if (name === 'TimeoutError' && code === 23) return 'ETIMEDOUT';
    // A TLS handshake or an HTTP answer that makes no sense. The parser error of undici 8 has no code.
    if (name === 'HTTPParserError' || (typeof code === 'string' && /^(ERR_SSL|HPE)_/.test(code))) return 'EPROTO';
    // What Node calls every objection of OpenSSL to a certificate for which it has no name.
    if (code === 'UNSPECIFIED') return 'CERT_UNTRUSTED';
    return undefined;
}

/** Max depth when searching the `cause` chain for a system error code */
const MAX_CAUSE_DEPTH = 5;

/**
 * Extract a known system error code from an error, walking the `cause`
 * chain (Node's `fetch failed` TypeError carries the real code in `cause`,
 * the AggregateError of `Promise.any` in `errors`).
 * @internal
 */
export function findSystemErrorCode(error: unknown): string | undefined {
    let current: unknown = error;
    let depth = 0;
    while (current !== null && typeof current === 'object' && depth < MAX_CAUSE_DEPTH) {
        const { name, code, cause, errors } = current as Record<string, unknown>;
        // Not `in`: a code can come from an upstream's JSON, and "constructor" is in every object.
        const known = typeof code === 'string' && Object.hasOwn(SystemErrorStatusMap, code) ? code : closestCode(name, code);
        if (known !== undefined) {
            return known;
        }
        current = cause ?? (Array.isArray(errors) ? errors[0] : undefined);
        depth++;
    }
    return undefined;
}

/**
 * Map a Node.js system/socket error to the appropriate HttpError
 * (502/503/504), or return `undefined` when the error is not a
 * recognized system error.
 *
 * The resulting error is never exposable: clients get the generic status
 * description, while the original message and cause stay available for
 * logging. The syscall code is set as `errorCode` for telemetry.
 *
 * @example
 * ```ts
 * try {
 *   await fetch('http://upstream.internal/api');
 * } catch (err) {
 *   throw mapSystemError(err) ?? HttpError.fromError(err);
 * }
 * // ECONNREFUSED -> 502 { error: { code: 'ECONNREFUSED', message: <generic> } }
 * ```
 */
export function mapSystemError(error: unknown): HttpError | undefined {
    // An HttpError is already a decision, even when a socket error caused it.
    const code = HttpError.isHttpError(error) ? undefined : findSystemErrorCode(error);
    if (code === undefined) {
        return undefined;
    }
    return wrapError(error, SystemErrorStatusMap[code] as number, { expose: false, errorCode: code });
}
