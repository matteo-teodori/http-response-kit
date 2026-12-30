# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.2.0] - Unreleased

The adapters now run against the real frameworks, and what that showed is fixed. No
export is removed or renamed and no member changes its meaning, but **existing answers
change status, headers and members**. They are all listed here.

### Statuses that change

| What happens | 2.1 | 2.2 |
|---|---|---|
| An error made by the framework, by its parsers and plugins, by `@fastify/error` or by `http-errors`: malformed or empty body (on Hono in `validator()`, not in `c.req.json()`), body too large, media type, undecodable URL, missing token, rate limit, `ctx.throw()`, `HTTPException` | 500 | its own |
| Express, Fastify: the handler had set a 4xx or 5xx on the response, then failed | 500 | the one it had set, with the generic text |
| `AbortSignal.timeout()`, a TLS handshake or an agent's connection that takes too long | 500 | 504 |
| An invalid certificate, a failed TLS handshake, a proxy that fails, a host that is down, an answer that is not HTTP, too long or cut, an HTTP/2 reset, any of these or a refused connection inside `Promise.any()` | 500 | 502 |
| No local port left (`EADDRNOTAVAIL`) | 500 | 503 |
| The client hangs up while its body is read or its upstream call is waiting | 502 or 500 | 400 |
| A header of the error that Node cannot send; `metadata` or validation issues that JSON cannot carry, with a BigInt or a cycle | 500, or the framework's own page | the status of the error |
| A 429 or 503 with a fractional `retryAfter` | 500 (the constructor threw) | 429 or 503 |
| Fastify: a request refused by a schema with `$async` or by a validator wired by hand (Zod, Valibot, Joi, Yup, Superstruct) | 500 | 422 |
| Koa: a bare 404 or 405, with the new not-found handler | plain text | the same, in the contract |

The text of an error that declares itself a 4xx, or that the framework made, is sent too:
`createError(404, 'No row in users')` was a generic 500. A `status` that proves nothing is
still answered with a 500, because it can be the answer that an upstream gave to you: see
"Which statuses reach the client" in the README.

### Members that change
- **`error.code`** (`code` in Problem Details) names the cause of the new 502, 503 and 504:
  `CERT_HAS_EXPIRED`, `ETIMEDOUT` for `AbortSignal.timeout()`. `hideSystemErrorCodes` keeps it out.
- **Validation issues** are at most 1,000, the last of which has the code
  `issues_truncated` and says how many were left out (`maxValidationErrors`).
- **Fastify validation**: `field` names the property that is missing or should not be there
  (it was `(body)`), decodes `~1`, and says `(querystring)`, `(params)` or `(headers)` when
  that is the part that failed. With several issues `message` is always `Validation failed`.
- **`request_id`** of an error is now the one that success responses have: the kit's
  `requestIdProvider` comes before the header. The Fastify 404 has one too, Hono's
  `requestId()` is recognized, an empty header is not an id, a numeric id is a string.
- **`retry_after`** of a 429 or a 503 is the delay found in the error's `Retry-After` header or on
  the response, where a limiter wrote it, instead of 60. A ban (403) has one too.
- **Not-found messages** no longer repeat the query string.
- **`exposeServerErrors: true`** also applies to `kit.problem()`. In both formats it no longer
  exposes an error with an explicit `expose: false`, nor a system error.
- **`kit.problem()` in development mode** has `stack` and `causes`, like `kit.error()`.
- **BigInt** in `metadata` and in validation issues is sent as a decimal string where it made the
  answer fail. A member that contains a cycle is left out.
- **`casing: 'camel'`**: `additionalFields` can no longer replace `statusCode`, `requestId` or
  `retryAfter`.
- **`paginatedCursor()`** clamps `limit` (≥ 1) and `total` (≥ 0), and an empty `nextCursor`
  gives `has_next: false`.
- **A hook that returns something unusable** is ignored, where it put `"message": null` or an
  empty object in the answer. A thrown plain object shows the generic text on a 4xx, where it
  showed `[object Object]`.
- **Fastify and the published schemas**: `metadata`, pagination and extensions are no longer
  dropped. The adapter's answers no longer pass through the response schema of the route, nor
  through a custom `setReplySerializer`.

### Headers that change
- `WWW-Authenticate`, `Allow`, `Retry-After`, `Content-Range` and the others that RFC 9110 ties
  to an error leave with the errors that now keep their status.
- `Retry-After: 60` no longer replaces the value of a limiter, or one given in `headers`.
- The headers of the answer that was not given are removed: `Content-Encoding`,
  `Transfer-Encoding`, `Trailer`, `Content-Disposition`, `Content-Range` (not that of a 416,
  `bytes */1234`), `ETag`, `Last-Modified`, the digests of the body, `Expires`, the
  `*-Cache-Control` of CDNs, and `Cache-Control` unless it only forbids caching.
- On Koa 2 the problem format has its media type, `application/problem+json`. On Fastify it no
  longer has a `charset`, which JSON does not define.

### Logs that change
- **Without `onError`, unexpected errors are logged** through the framework's own channel. Until
  now they vanished. The same happens when the hook fails.
- A wrapped error has the stack of the line that failed. pino and `console.error` print it twice,
  because it is also in the cause.
- The class is called `HttpError` in log entries, no longer `_HttpError`.
- Without `onHookError`, a header that was dropped is reported to `console.error`.

### Types and calls that change
- `cause` in `HttpErrorOptions` is `unknown`: code that reads `options.cause.message` must narrow
  it first.
- The entries of `HttpErrorDefinitions` and of the other tables are frozen. Assigning to one does
  not compile, and throws a `TypeError`: use `retryAfter: null` to send no hint.
- `HttpError` has new members (`status`, `statusCode`, `problemType`, `extensions`,
  `maxValidationErrors`): a subclass that uses one of these names for something else, or for a
  getter, no longer compiles. A `get statusCode() { return this.code; }` can be deleted.
- `success()` throws a `RangeError` for a status that is not an integer between 100 and 599.
- `createErrorCatalog()` throws a `RangeError` for an impossible status, instead of the factory
  inside a request.
- `mapSystemError()` gives `undefined` for an `HttpError`.
- `configure()` ignores members that are `undefined`; they used to reset the setting.
- `metadataSanitizer` gets a copy of what JSON would show, after `toJSON()`, and not your own
  object: what it deletes stays in the logs.

### Added
- **`type` and `extensions` on `HttpError` and on catalog entries** (RFC 9457): a problem type of
  its own, and data for the client that also reaches it through an adapter. `kit.error()` shows
  the extensions inside `metadata`. The `metadataSanitizer` runs on them in both formats.
- **`status` and `statusCode` on `HttpError`**, for the frameworks, `http-errors` and error
  trackers: on Express, Fastify and Koa a 404 is no longer a 500 where our handler is not in
  charge, nor an incident anywhere.
- **`koaNotFoundHandler()` and `honoNotFoundHandler()`**, also through `createApi()`.
- **`retryAfter: null`**: no hint, also in `tooManyRequests()` and `serviceUnavailable()`.
- **`hideSystemErrorCodes`** keeps `ECONNREFUSED` and the like out of the answers. The default is
  `false`.
- **`maxValidationErrors`** on the kit, the adapters, `HttpError` and single calls.
  `HttpError.validation()` accepts the other error options too.
- `includeStack` for `kit.problem()`, `toProblemDetails()` and `toProblem()`; `kit.error()` accepts
  any error; `expose` in the argument of `messageResolver`; `null` cursors; `AdapterOptions` from
  every adapter.
- The agent skill is in the npm package.

### Fixed
- The documented code compiles: `app.onError(honoErrorHandler())`, `asyncHandler()` with
  `req.params` or Express's own types, `Fastify({ frameworkErrors: handler })`, `cause: err` in a
  catch, a request context described by an interface, `exactOptionalPropertyTypes`, an error or a
  kit of the CommonJS copy in ESM code, the subpaths under `module: commonjs`.
- `HttpError.fromError()` no longer throws for an object without a prototype or an error whose code
  is `constructor`, and keeps thrown plain objects as `cause`.
- `getConfig()` is a snapshot, as documented: changing its `customMessages` changed the kit.
- A failing hook of the kit, async ones included, never ends the process.
- Koa: an error after the first bytes cuts the answer instead of being appended to it, and an error
  after `ctx.respond = false` is answered, as Koa itself does.
- A catalog factory honours `options.message`. An extension called `constructor` is sent.

### Deprecated
- **Node 20**, which reached end-of-life in April 2026. Every 2.x still runs on it.
- `CatalogEntry.title` and `ErrorResponseConfig.instance`: they never had an effect.

[SUPPORT.md](SUPPORT.md) lists what 3.0 will change.

### Specification 1.2
New or changed requirements (MUST), each with a conformance vector; there are 82 now.
- Security: validation issues and extension members of a hidden error are omitted; exposing all 5xx
  by configuration excludes explicitly hidden and system errors; core members are protected under
  their camelCase names.
- `retry_after` is an integer, rounded up, and absent for an absolute date or "no hint".
- `error.code` is sent whatever `expose` says. A status outside the registry keeps its number,
  with fixed texts.
- Exposing all 5xx by configuration applies to both formats.
- A list of issues that was cut ends with `issues_truncated`, with a fixed field and message.
- The `type` of an error does not change `error.type`; extension members do not override reserved
  ones.
- More codes are mapped, at least four causes down; failures without one are reported with the
  closest; a status declared for the client wins.
- Cursor pagination is normalized, and a null cursor is sent as null; numeric strings keep their
  value.

Section 12 now allows a security fix to tighten required output in a minor version.

## [2.1.1] - Unreleased

Only the defects that leaked data, let a request through, ended the process or
came with 2.1.0. No option, export or type changes.

### Security
- **`responseTransformer` no longer cancels `toJSON()`.** Since 2.1.0 any
  transformer, even `(r) => r`, turned class instances into plain objects: the
  fields an ORM entity hides, such as a password hash, were sent to clients, and
  Decimals and Buffers changed shape. Class instances now reach the hook by
  reference, as in 2.0.0: do not edit them in place.
- **No stack traces in production bundles.** esbuild and Rolldown, on their default
  platform, replace `process.env.NODE_ENV` with `"development"`, which turned
  development mode on. It is now read at run time. If you followed our own
  documentation and wrote `isDevelopment: process.env.NODE_ENV === 'development'`,
  delete that line: it repeats the default and brings the leak back.
- **Validation issues of a hidden error are no longer sent.** An error with
  `expose: false`, which is every 5xx by default, now omits `error.errors` (`errors`
  in Problem Details) like its message and metadata.
- **Metadata of a catalog entry is copied for each error.** It was one object for all
  requests: what one wrote into `err.metadata` was sent to the following ones.
- **`asyncHandler()` no longer lets a request through** when the wrapped handler
  rejects without a reason (`Promise.reject()`): Express read it as "carry on" and
  ran the protected route.
- **A failing `onError` hook no longer ends the process or replaces the answer.** One
  that throws or rejects is reported to `onHookError`, which may itself be async, or to
  `console.error` when there is none.

### Fixed
- `paginated()` keeps the value of numeric strings, as node-postgres returns
  `COUNT(*)`, and of BigInt, and computes the pages when `totalPages` is `null`. Since
  2.1.0 they became `total: 0`, `page: 1`, `limit: 1` and `total_pages: 0`.
- `kit.error()` works on runtimes without a global `process`; it threw a
  `ReferenceError`.
- The README was cut off in the middle of its last section since 2.0.0. Its examples now
  compile with the types of the frameworks, and its manual Express handler sends the
  headers of the error (`WWW-Authenticate`, `Retry-After`).

## [2.1.0] - 2026-07-24

Maturity release addressing an external technical audit end to end. No breaking
changes: every fix is backward compatible.

> **Correction, added with 2.1.1.** The sentence above is wrong. This is what an
> application on 2.0.0 could notice:
> - Fastify schema-validation failures answer 422, not 400 (`validationStatus: 400`
>   restores it).
> - A `retryAfter` that is a fraction, a negative number or a string throws a
>   `RangeError`. A limiter that divides milliseconds by 1000 turned its 429 into a 500.
> - `retryAfter: 0` appears in the body as `retry_after: 0`; it was left out.
> - `paginated()` clamps: a zero-based `page: 0` is sent as 1, a fractional `limit` is
>   rounded down, strings and BigInt lost their value (fixed in 2.1.1).
> - `responseTransformer` received class instances without their methods (fixed in 2.1.1).
> - `err.headers` is a frozen copy: adding a header to a caught error throws a
>   `TypeError`. Its values are strings: an array, which TypeScript refused but Node
>   accepted, is joined with commas, so two cookies become one broken cookie.
> - `err.retryAfter` is typed `number | Date | undefined`: code that reads it as a number
>   no longer compiles.

### Fixed
- **CRITICAL — CommonJS error detection.** `HttpError` is now branded with a
  `Symbol.for()` and `isHttpError()` checks that brand instead of `instanceof`.
  In CJS the class is inlined into every entry point, so `instanceof` across
  entries failed and **every error handled by an adapter became a 500**. It now
  resolves correctly in CJS, ESM, mixed (ESM app `require`-ing the CJS build),
  and multi-version dependency trees (fixes the dual-package hazard).
- **CRITICAL — `NaN` / non-integer status codes.** Status-code validation now
  uses `Number.isInteger`, rejecting `NaN`, `Infinity`, `-Infinity` and floats
  that previously slipped through (`NaN < 400` and `NaN > 599` are both false)
  and could crash the process via `res.status(NaN)` inside the error handler.
- **`retryAfter` validation.** Rejected unless a non-negative integer of seconds
  or a `Date` (serialized as an HTTP-date in the `Retry-After` header). Prevents
  malformed `Retry-After: -5 | NaN | 1e+21` headers (RFC 9110 §10.2.3).
- **CRLF header injection defense.** `HttpError` rejects header names/values
  containing CR, LF or NUL at construction (defense in depth for edge/serverless
  code that builds a `Response` from `getHeaders()`).
- **Pagination inputs normalized uniformly.** `page` clamps to ≥ 1, `total` to
  ≥ 0, `limit` to ≥ 1, non-integers floored — a negative `page` can no longer
  reach the client contract.
- **Resilient hooks.** A throwing `messageResolver`, `metadataSanitizer`,
  `responseTransformer` or `requestIdProvider` no longer turns a 4xx into a 500;
  the kit falls back to safe defaults and reports via the new `onHookError`.
- **Consistent, documented `format` model (H2).** `kit.error()` always returns
  the standard envelope and `kit.problem()` always returns RFC 9457 Problem
  Details — two stable, soundly-typed shapes. The `format` option selects which
  one the framework adapters emit; it no longer silently diverges between methods,
  and it deliberately does not change `kit.error()`'s return type (a runtime-decided
  format cannot make `.error` unexpectedly undefined). Use `kit.problem()` or an
  adapter for RFC 9457 output.
- **Types resolution (packaging).** The `exports` map now declares per-condition
  `types` (`.d.mts` for `import`, `.d.ts` for `require`) for every entry point,
  fixing the “masquerading as CJS” diagnostic under `node16`/`nodenext`.
  `@arethetypeswrong/cli` and `publint --strict` are green and blocking in CI.
- **Schemas cover `casing: 'camel'`.** Previously the published schemas described
  only snake_case, so camelCase output violated them at a validating gateway.

### Added
- **`createApi(config)`** — creates a kit and binds every framework adapter to
  it, so success and error responses can never diverge in casing/format. Returns
  `{ kit, express, fastify, koa, hono }`.
- **`schemas({ casing })`** — generate the JSON Schema set matching a kit's
  casing. The existing named exports remain the snake_case variant.
- **`asyncHandler()`** (from `http-response-kit/express`) — forwards rejected
  promises to `next()` so Express 4 async routes don't crash the process.
- **`http-response-kit/context`** — an opt-in `AsyncLocalStorage` request-context
  helper, plus a `requestIdProvider` kit option, to propagate the correlation id
  into **both** success and error responses automatically.
- **`validationStatus` adapter option** — the Fastify adapter now maps AJV
  validation errors to **422 by default** (aligned with `HttpError.validation()`
  so the same condition never yields two statuses); set `validationStatus: 400`
  for the traditional Bad Request.
- **`retryAfter` accepts a `Date`**, and `onHookError` kit option.
- Regression suites: compiled-artifact tests (CJS/ESM/interop) run against
  `dist/` via `node --test`, a schema-conformance suite validating real output
  against the shipped schemas for every casing × format, and an input-robustness
  table. Coverage thresholds are now blocking.

### Changed
- **Fastify AJV validation status default 400 → 422** (see `validationStatus`
  above to restore 400).
- Build: `tsup` targets `node20` (matches `engines`), and sourcemaps are omitted
  from the published artifact to keep it lean (output stays unminified).
- Stricter TypeScript (`noUnusedLocals`, `noUnusedParameters`,
  `noUncheckedIndexedAccess`).
- Dependencies updated to their latest ecosystem-compatible versions. **Note:**
  TypeScript stays on the 6.0.x line because the 7.0 native-port compiler is not
  yet supported by `typescript-eslint` (tracking issue #10940, expected TS ≥ 7.1)
  nor by the declaration-bundling toolchain (`rollup-plugin-dts`); pinning to 7.0
  breaks both lint and the `.d.ts` build. We'll move to 7.x once those support it.
- CI now runs the compiled-artifact tests and the packaging gates
  (`attw --pack`, `publint`); added CodeQL, OpenSSF Scorecard and Dependabot.
- Documented the recommended configuration profile, the RFC 9457 direction, and
  a published **API stability policy** (see README / SUPPORT.md).
- **Spec bumped to v1.1**: the pagination-normalization rule now covers `page`
  and `total` (not just `limit`); added a conformance vector (25 total).

## [2.0.0] - 2026-07-06

### Added
- **RFC 9457 Problem Details**: `HttpError.toProblemDetails()`, `kit.problem()`, `toProblem()`, `isProblemDetails()`, `PROBLEM_CONTENT_TYPE`, and a `format: 'problem'` config that switches adapters to `application/problem+json` output. Configurable `problemTypeBase` for `type` URIs.
- **`expose` security flag** on `HttpError` (default: `true` for 4xx, `false` for 5xx) with `safeMessage` getter. Per-response override via `ErrorResponseConfig.expose` and global `exposeServerErrors` (discouraged).
- **Isolated instances**: `createResponseKit()` / `ResponseKit` class — per-instance configuration with zero shared state, for multi-tenant and multi-package setups.
- **Domain error catalog**: `createErrorCatalog()` produces typed factories with stable `errorCode`s (serialized as `error.code` and Problem Details `code`).
- **Structured validation errors**: `HttpError.validation()` factory and `ValidationIssue` type; serialized as `error.errors` and RFC 9457 `errors` extension.
- **Framework adapters** (zero-dependency subpath exports): `http-response-kit/express` (`errorHandler`, `notFoundHandler`), `/fastify` (`fastifyErrorHandler` with automatic AJV validation mapping, `fastifyNotFoundHandler`), `/koa` (`koaErrorHandler`), `/hono` (`honoErrorHandler`). All support `onError` logging hook, request-id extraction, error headers, and Problem Details mode.
- **HTTP header support**: `HttpError.getHeaders()` (auto `Retry-After`) and `headers` option (e.g. `WWW-Authenticate`, `Allow`).
- **Correlation IDs**: `requestId` option on success/error responses, serialized as `request_id`; automatic header extraction in adapters (`x-request-id`, configurable).
- **Cursor pagination**: `kit.paginatedCursor()`.
- **Socket/system error mapping**: `mapSystemError()` + `SystemErrorStatusMap`, integrated in `HttpError.fromError()` — Node system errors (ECONNREFUSED, ETIMEDOUT, EAI_AGAIN, undici/fetch codes, also via `cause` chain) map to 502/503/504 with the syscall code as `errorCode`; never exposed to clients.
- **i18n hook**: `messageResolver` config for message localization/override.
- **Metadata sanitizer**: `metadataSanitizer` config hook to strip PII/secrets before serialization.
- **Output casing**: `casing: 'snake' | 'camel'` config for response keys.
- **Cause chains**: `HttpError.getCauseChain()`; serialized as `error.causes` in development mode only. `cause` is now also the native ES2022 `Error.cause`.
- **JSON Schemas / OpenAPI**: `http-response-kit/schemas` subpath with JSON Schema (2020-12) for all response shapes and ready-to-merge OpenAPI 3.1 `components`.
- **Language-agnostic specification**: `spec/SPEC.md` + conformance test vectors (`spec/vectors/vectors.json`) replayed by `tests/conformance.test.ts`. Ports in other languages can validate against the same golden files.
- **Agent Skill**: `skills/http-response-kit/` (SKILL.md + API reference) teaches AI coding agents the library conventions; installable via `npx skills add matteo-teodori/http-response-kit`. Eval-validated (assertion pass rate 15% -> 100% vs no skill).
- **Repository infrastructure**: GitHub Actions CI (Node 20/22/24 matrix + Windows), npm-provenance release workflow, ESLint (typescript-eslint flat config), coverage via V8, issue/PR templates, SECURITY.md, CONTRIBUTING.md, CODE_OF_CONDUCT.md, type-level tests.

### Removed
- **BREAKING — `HttpResponse` static facade and global `configure()`/`getConfig()`/`resetConfig()`/`isDevelopment()`.** The library is now kit-only: `createResponseKit(config)` is the single entry point and every instance owns its configuration (zero global state). All former statics exist on the kit with identical signatures; `HttpResponse.isSuccess`/`isError` became the standalone `isSuccessResponse`/`isErrorResponse` type guards.
- **BREAKING — `HttpError.fromStatus()`** removed (redundant alias of `new HttpError(code, options)`).
- **BREAKING — `LibraryConfig`** type renamed to `KitConfig`.

### Changed
- **BREAKING — `customMessages`** moved from global config to the kit and now act as per-status *default* messages applied at serialization time (explicit messages still win on exposable errors; for sanitized 5xx they replace the generic description).
- **BREAKING — 5xx sanitization**: error messages of non-exposable errors (all 5xx by default, including `fromError()` wraps) are replaced with the generic status description in serialized responses, and `metadata` is omitted. Opt out per error with `expose: true`.
- **BREAKING — Node >= 20** (`engines` bumped from >= 16; Node 16 and 18 are EOL. The build output still targets `node18` syntax, but only >= 20 is supported and tested).
- `tsup` build now emits six entry points (core + 4 adapters + schemas) with sourcemaps and treeshaking; `sideEffects: false` added for bundlers.
- `package.json` exports map extended with subpaths; `publishConfig.provenance` enabled.

## [1.1.0] - 2026-02-28

### Added
- **`HttpError.details` Property**: Error instances now expose the original definition description via `error.details`, accessible even when a custom message overrides the default.
- **`ErrorResponse.error.stack` Field**: Stack traces are now stored in a dedicated `error.stack` field, separate from `error.details`, so semantic descriptions and debug info coexist.
- **`ErrorResponse.retry_after` Type**: The `retry_after` field is now explicitly declared in the `ErrorResponse` interface for full TypeScript autocompletion.
- **`HttpError.fromStatus()` Method**: Semantic alias for `new HttpError(code)` — creates an error directly from a status code with optional options.
- **`PaginationInput` & `PaginationMeta` Types**: Exported named interfaces for paginated response input and metadata, improving consumer-side type safety.
- **Input Validation**: `HttpError` constructor now throws a `RangeError` for status codes outside the 400–599 range, preventing silent misuse.
- **`fromError` Validation**: `HttpError.fromError()` now validates `fallbackCode` is within 400–599, throwing a clear `RangeError` if not.
- **Division-by-Zero Guard**: `HttpResponse.paginated()` safely handles `limit: 0` by clamping to `1`, avoiding `Infinity` in `total_pages`.
- **Test Suite**: Comprehensive `vitest` suite with 44 tests covering core classes, edge cases, configuration integration, and definition consistency.

### Changed
- **Status Code Fidelity**: `getErrorDefinition` and `getSuccessDefinition` rigorously preserve custom, unmapped status codes (e.g., `499`, `299`) and dynamically build definitions.
- **Structural Integrity Protection**: `HttpResponse.error()` now protects `retry_after` in addition to `success`, `error`, `status_code`, `timestamp`, and `metadata` from `additionalFields` override.
- **Constructor Typing**: `HttpError` constructor now accepts `HttpClientErrorCode | HttpServerErrorCode | number` for better IntelliSense.
- **Deep Merge for `customMessages`**: `configure()` now incrementally merges `customMessages` instead of replacing the entire object, so multiple calls preserve previous entries.
- **Lazy `isDevelopment` Detection**: `process.env.NODE_ENV` is now evaluated at call time instead of at module import, ensuring consistency across environments and test runners.
- **No-Body Status Codes**: `HttpResponse.success()` now excludes `data` for `304 Not Modified` alongside `204` and `205`, in compliance with HTTP specifications.
- **`toJSON()` Includes `details`**: `HttpError.toJSON()` now serializes the `details` property for complete error representation.
- **`getConfig()` Returns `Readonly`**: `getConfig()` now returns `Readonly<LibraryConfig>` to signal immutability of the returned snapshot.
- **Immutable Definitions**: All definition tables (`HttpErrorDefinitions`, `HttpSuccessDefinitions`, etc.) are now frozen with `Object.freeze` and typed with `as const`.


## [1.0.0] - 2026-02-06
### Added

- **HttpError class** with 35+ factory methods for all HTTP error codes (400-511)
  - Client errors (4xx): `badRequest()`, `unauthorized()`, `forbidden()`, `notFound()`, `conflict()`, `tooManyRequests()`, and more
  - Server errors (5xx): `internalServerError()`, `badGateway()`, `serviceUnavailable()`, and more
  - Utility methods: `fromError()`, `isHttpError()`, `isClientError()`, `isServerError()`
  - Support for custom messages, metadata, and retry-after headers

- **HttpResponse class** for consistent response formatting
  - Success methods: `success()`, `ok()`, `created()`, `accepted()`, `noContent()`, `partialContent()`
  - Error method: `error()`, `fromError()`
  - Pagination helper: `paginated()`
  - Type guards: `isSuccess()`, `isError()`

- **Complete HTTP status code enums**
  - `HttpSuccessCode` (2xx)
  - `HttpClientErrorCode` (4xx)
  - `HttpServerErrorCode` (5xx)
  - `HttpRedirectCode` (3xx)
  - `HttpInfoCode` (1xx)

- **Global configuration system**
  - `configure()` for library-wide settings
  - Development mode with stack traces
  - Timestamp toggle
  - Custom default messages per status code
  - Response transformer for custom formatting

- **Full TypeScript support**
  - Complete type definitions
  - Exported interfaces for all structures
  - Dual ESM/CommonJS builds

- **Documentation**
  - Comprehensive README with examples
  - Example usage file
  - Express.js integration patterns
