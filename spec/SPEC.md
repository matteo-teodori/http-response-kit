# http-response-kit Specification

**Spec version: 1.2** (independent from any implementation's package version).
What each version changed is in [section 13](#13-history).

This document defines the language-agnostic contract implemented by
http-response-kit. Any implementation, in any language, that produces the
outputs defined here and passes the [conformance vectors](vectors/vectors.json)
may claim conformance with this version of it: "http-response-kit spec 1.2".

The key words MUST, MUST NOT, SHOULD and MAY are to be interpreted as
described in RFC 2119.

## 1. Scope

The spec covers the wire format of API responses (success and error), the
security semantics of error exposure, stable error codes, structured
validation errors, RFC 9457 output, system/socket error mapping, pagination
metadata, and key casing. It does not prescribe language API shape
(classes vs functions), logging, or framework integration.

## 2. Success envelope

```json
{
  "success": true,
  "status_code": 200,
  "timestamp": "2026-01-01T00:00:00.000Z",
  "request_id": "req-1",
  "data": {},
  "message": "optional",
  "metadata": {}
}
```

- `success` MUST be the boolean `true`; `status_code` MUST be the integer HTTP status.
- `timestamp` (ISO 8601 UTC) MUST be included by default and MUST be omittable via configuration.
- `data`, `message`, `metadata`, `request_id` MUST be omitted when absent (never `null`).
  An empty `message`, `metadata` or `request_id` counts as absent; an empty `data` does not.
- For statuses 204, 205 and 304 the `data` member MUST be omitted even if provided.
  These statuses carry no HTTP message body: the transport layer MUST send them
  without a body (e.g. `res.status(204).end()`), regardless of what the formatter
  returns. The formatter is body-shape only; whether a body is transmitted is the
  caller's/adapter's responsibility.

## 3. Error envelope

```json
{
  "success": false,
  "status_code": 404,
  "timestamp": "2026-01-01T00:00:00.000Z",
  "error": {
    "type": "not_found",
    "title": "Not Found",
    "message": "client-safe message",
    "code": "USER_NOT_FOUND",
    "details": "generic status description",
    "errors": [{ "field": "email", "message": "...", "code": "..." }]
  },
  "retry_after": 30,
  "metadata": {},
  "request_id": "req-1"
}
```

- `error.type` MUST be the lowercase snake_case identifier of the HTTP status
  (e.g. `not_found`, `internal_server_error`); `error.title` its reason phrase.
  The registry of `type`/`title`/`details` per status is normative: it is the
  `statuses` array of [`vectors/vectors.json`](vectors/vectors.json). (413 and 422
  keep the phrases that preceded RFC 9110.) Any other 4xx or 5xx MUST keep its
  number, with `unknown_client_error`, `Unknown Client Error` and `An unknown client
  error occurred.`, or the same three with "server".
- `timestamp`: as in section 2. `code`, `errors`, `metadata` and `request_id` MUST be omitted
  when absent or empty.
- `error.code` (optional) is a stable, application-defined machine-readable
  code. Implementations MUST NOT place it anywhere else (e.g. metadata).
- `retry_after` (integer seconds, ≥ 0; a fraction is rounded up) MUST be present when
  the error carries a delay in seconds, and implementations SHOULD also emit the
  `Retry-After` HTTP header. An error of a status with a `retry_after` in the
  registry (429 and 503) carries that delay unless it says otherwise, "no hint"
  included. A delay given as an absolute date MUST be sent in the header only.
- Core members (`success`, `status_code`, `error`, `timestamp`, `metadata`,
  `retry_after`, `request_id`) MUST be protected from override by
  user-supplied additional fields, under the name that they have in the output
  (`statusCode`, ... when section 10 applies).

## 4. Exposure and sanitization (security)

Every error has an `expose` property: default `true` for 4xx, `false` for 5xx.

- When `expose` is false, the outgoing `error.message` MUST be replaced by the
  generic status description (or a configured per-status custom message), and
  `metadata`, validation issues (section 6) and the extension members of the error
  (section 7) MUST be omitted. The original message MUST remain available to the
  server for logging.
- `error.code`, and the type and the title given to an error (section 7), are written for
  the client: they MUST be sent whatever `expose` says. The one exception is in section 8.
- Stack traces and cause chains MUST only be serialized in development mode or when
  the caller asks for them on one response, in dedicated members (`error.stack`,
  `error.causes`; `stack`, `causes` in RFC 9457 output). They contain the original
  message.
- Wrapping an unknown error into a 5xx MUST default to `expose: false`.
- `expose: true` on a 5xx MUST be an explicit opt-in. A configuration MAY opt in for
  every 5xx. It then MUST apply to both output formats, and MUST NOT expose an error
  that was explicitly created with `expose: false`, nor a system error (section 8).

## 5. Custom default messages

A configuration MAY define per-status default messages. They apply at
serialization time: they replace the message when the error carries the
default description, and replace the generic text for sanitized 5xx. An
explicit message on an exposable error always wins. A message-resolver hook
(i18n), when configured, has the highest priority.

## 6. Validation errors

Structured validation issues use the shape
`{ "field": string, "message": string, "code"?: string }` serialized as
`error.errors` (and top-level `errors` in RFC 9457 output). Default status 422,
`error.code` `VALIDATION_FAILED`, message `Validation failed`.
Implementations MUST NOT concatenate field errors into a message string. An issue
may have other members.

Implementations SHOULD send a bounded number of issues. When some are left out, the
last issue sent MUST say how many: its `field` is `(body)`, its `message` `<n> more
issues not shown`, its `code` `issues_truncated`. It counts towards the bound.

## 7. RFC 9457 Problem Details output

Implementations MUST be able to emit RFC 9457 bodies with
`Content-Type: application/problem+json`:

- `type`: the type given to the error when that is a URI or a path that starts with `/`;
  otherwise `<configured base URI>/<name>`, where the name is the one given to the error
  or its `error.type`, and a slash that ends the base is not doubled; without a base URI,
  `about:blank`;
- `title`: the one given to the error for its type, when that type is sent; otherwise that
  of section 3. `status`: as in section 3. `detail`: the exposure-checked message;
- `instance`: the one given to the response, or to the error;
- extensions: `code`, `errors`, `request_id`, plus arbitrary members, of the error or of
  the single response. The arbitrary ones MUST NOT replace a member that the problem
  has without them; one of the response replaces that of the error;
- `instance`, `code`, `errors` and `request_id` are omitted when absent or empty;
- `metadata`, `timestamp` and `retry_after` are not part of this output: the delay
  travels in the `Retry-After` header. Section 10 (casing) does not apply to it.

A type and a title given to an error MUST NOT change those of the standard envelope.
There the extension members of the error are part of `metadata`; on a conflict
`metadata` wins.

## 8. System / socket error mapping

Recognized platform error codes MUST map to gateway-semantics statuses, with
the code preserved as `error.code` and exposure forced to false:

| Codes | Status |
|---|---|
| ECONNREFUSED, ECONNRESET, ECONNABORTED, EPIPE, EHOSTUNREACH, EHOSTDOWN, ENETUNREACH, ENETDOWN, ENOTFOUND, EPROTO | 502 |
| UND_ERR_SOCKET, _DESTROYED, _CLOSED, _INFO, _HEADERS_OVERFLOW, _RES_CONTENT_LENGTH_MISMATCH, _RES_EXCEEDED_MAX_SIZE, _PRX_CONN, _PRX_TLS; ERR_HTTP2_STREAM_ERROR, ERR_HTTP2_SESSION_ERROR | 502 |
| Certificates: ERR_TLS_CERT_ALTNAME_INVALID, HOSTNAME_MISMATCH, CERT_HAS_EXPIRED, CERT_NOT_YET_VALID, CERT_REVOKED, CERT_SIGNATURE_FAILURE, CERT_UNTRUSTED, DEPTH_ZERO_SELF_SIGNED_CERT, SELF_SIGNED_CERT_IN_CHAIN, UNABLE_TO_GET_ISSUER_CERT, UNABLE_TO_GET_ISSUER_CERT_LOCALLY, UNABLE_TO_VERIFY_LEAF_SIGNATURE, INVALID_PURPOSE, INVALID_CA, PATH_LENGTH_EXCEEDED, CERT_CHAIN_TOO_LONG, CERT_REJECTED | 502 |
| DNS queries: ENODATA | 502 |
| DNS queries: ESERVFAIL, EREFUSED | 503 |
| DNS queries: ETIMEOUT | 504 |
| ETIMEDOUT, ESOCKETTIMEDOUT, ERR_SOCKET_CONNECTION_TIMEOUT, ERR_TLS_HANDSHAKE_TIMEOUT, UND_ERR_CONNECT_TIMEOUT, UND_ERR_HEADERS_TIMEOUT, UND_ERR_BODY_TIMEOUT | 504 |
| EAI_AGAIN, EMFILE, ENFILE, ENOBUFS, EADDRNOTAVAIL | 503 |

A failure that carries none of these codes MUST be reported with the one that says the
same: ETIMEDOUT for the timeout of a cancelled call (`AbortSignal.timeout()`), EPROTO
for a TLS handshake (`ERR_SSL_*`) or an HTTP answer (`HPE_*`) that is not valid,
CERT_UNTRUSTED for a certificate refused for a reason without a name (`UNSPECIFIED`).

An error that declares an HTTP status for the client MUST keep it, whatever its code: a
request aborted by our own client is a 400 even when it carries ECONNABORTED. It shows
its text as section 4 says, no platform code, and no delay but its own. The text of a
failed system call, which names paths and addresses, SHOULD stay hidden here too. A 500
that is not exposed declares nothing, because libraries write it on whatever has no
status: there the code wins. Any other error is by default a 500.

The lookup MUST traverse nested error causes (the error and at least four levels of
`cause`, with a bound) so wrapped failures (e.g. `fetch failed`) are recognized.

The code tells which internal hosts and ports exist. An implementation MAY offer a
setting that omits the code of a system error that is not exposed, in both formats.

## 9. Pagination

Offset: `metadata.pagination = { page, limit, total, total_pages, has_next, has_prev }`.
Inputs MUST be normalized uniformly before serialization so a hostile or
malformed value can never reach the client contract: `page` clamped to an
integer ≥ 1, `limit` to an integer ≥ 1 (avoids division by zero), `total` to an
integer ≥ 0; non-integer values are floored. A number in another form that the
language offers, such as a numeric string from a database, MUST keep its value.
`total_pages` is `total / limit` rounded up, unless given; `has_next` is
`page < total_pages`, `has_prev` is `page > 1`.
Cursor: `metadata.pagination = { next_cursor?, prev_cursor?, limit?, total?, has_next, has_prev }`
where `has_next`/`has_prev` reflect cursor presence, and `limit`/`total` MUST be
normalized like the offset ones, or omitted when null. An absent or null cursor means that
there is no such page. So does an empty next cursor, the end-of-collection signal of
protobuf APIs; an empty previous cursor asks for the first page and is present. A cursor
given as null or empty is sent as it is; an absent one is omitted.

## 10. Key casing

Default output casing is snake_case. Implementations MAY offer camelCase
output; when enabled it MUST apply to top-level members, additional fields included,
and pagination keys of the envelopes consistently.

## 11. Conformance

An implementation conforms to this version if it does what the sections above require.
The vectors are necessary, not sufficient: for every case in
[`vectors/vectors.json`](vectors/vectors.json), given the case `config` and
`input` it MUST produce exactly the `expected` JSON (deep equality; member
order irrelevant), and an error made from each row of `statuses`, with no
options, MUST give that row. Vectors run with timestamps and development mode off;
timestamp behavior is covered by section 2 prose. The reference implementation
(TypeScript) replays these vectors in its own test suite.

`method` names the operation. `config` may hold `casing`, `customMessages`,
`problemTypeBase`, `exposeServerErrors`, `hideSystemErrorCodes` and
`maxValidationErrors`. `input` says what to build:

| Method | Input |
|---|---|
| `error`, `problem` | An error, from `status` and `options` (`message`, `expose`, `errorCode`, `retryAfter`, where null is "no hint" and a string is an HTTP-date, `metadata`, `validationErrors`, `type`, `title`, `extensions`), or from `validation` (a list of issues), or from `catalog` (its only entry). With it `requestId` and `additionalFields` for `error`, or `problemOptions` (`instance`, `requestId`, `extensions`) for `problem`. |
| `fromError`, `problem` | A native error with the message `errorMessage` and the platform code `systemCode`; with `declaredStatus`, one that declares this status for the client; with `causeMessage` and `causeSystemCode`, one that has another native error as its cause, or `causeDepth` levels down. With `timeout`, the error that the platform gives when a timeout cancels a call. |
| `success` | `data`, `message`, `statusCode`, `metadata`, `requestId` |
| `paginated` | `data`, `page`, `limit`, `total` |
| `paginatedCursor` | `data`, `nextCursor`, `prevCursor`, `limit`, `total` |

## 12. Versioning

The spec follows its own semantic versioning. A minor MAY add optional members, statuses
to the registry when IANA registers them, and codes to section 8. It MAY correct a
requirement that was unsafe or wrong. Any other change to required output is a new major.
Each change is named in the history below.

So a client MUST ignore members that it does not know, and SHOULD branch on types and
codes, never on texts. In a later minor an `unknown_*` type can have a name, and a 500 a
more precise status.

## 13. History

**1.2**

*Security: tightens required output.*
- Section 4: validation issues and extension members of an error that is not exposed MUST
  be omitted. 1.1 did not say.
- Section 4: exposing every 5xx by configuration MUST NOT expose an error that is
  explicitly hidden, nor a system error.
- Section 3: core members MUST be protected under their camelCase names too. 1.1 said
  "core members"; the reference implementation compared the snake_case names.

*Changed or added.*
- Section 3: `retry_after` MUST be an integer, with fractions rounded up. A delay given as
  a date MUST be in the header only. "No hint" exists.
- Section 3: a 4xx or 5xx that is not in the registry MUST keep its number, with the texts
  given there.
- Section 4: exposing every 5xx by configuration MUST apply to both formats. `error.code`,
  and the type of a problem with its title, MUST be sent whatever `expose` says. Stack
  traces may also be asked for on one response, and have a place in RFC 9457 output.
- Section 6: a list of issues that was cut MUST end with an `issues_truncated` issue, whose
  field and message are fixed. An issue may have other members. The code and the message of
  a validation error were only in the vectors.
- Section 7: an error can have a `type` and its `title`, which MUST NOT change those of the
  envelope, and extension members, which are part of `metadata` there. 1.1 did not say that
  `metadata`, `timestamp`, `retry_after` and casing have no place in RFC 9457 output.
- Section 8: more codes MUST be mapped, those of certificates (1.1 said "TLS cert errors")
  and of DNS queries among them. Failures without a code MUST be reported with the closest
  one. A status declared for the client MUST win over the code, except a 500 that is not
  exposed; the text of a failed system call SHOULD stay hidden even then. The lookup MUST
  reach at least the fourth nested cause. Hiding the code is allowed.
- Section 9: cursor `limit` and `total` MUST be normalized, or omitted when null; an empty
  or null next cursor means that there is no next page, and is sent as it is; numeric
  strings MUST keep their value.
- What a port could only learn from the source is now in the text or in the vectors: the
  registry of statuses, the format of the inputs, the `timestamp` of an error, the empty
  members that are omitted, the casing of additional fields, how pages are counted, what an
  extension cannot replace.
- Section 11: the vectors are necessary, not sufficient.
- Section 12: what a minor may change, and what a client can rely on. Until 1.1 any change
  to required output was a new major.

**1.1**: section 9, `page` and `total` MUST be clamped too, not only `limit`.

**1.0**: first version.
