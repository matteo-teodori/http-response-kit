# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.2.0] - Unreleased

**Update now if one of the points under Security is yours.**

Everybody will notice two other things. A request that your framework refuses (malformed JSON, body too large, no token, too many requests) keeps its own status, where it was answered with a generic 500. And an unexpected error is in your log even without `onError`, where it vanished.

No export is removed or renamed. What else changes in answers, logs and types was wrong before, and all of it is listed here: look for what you use.

### Security

- **A `responseTransformer` no longer cancels `toJSON()`.** In 2.1.0 any transformer, even `(r) => r`, made plain objects of class instances: the fields that an ORM entity hides, such as a password hash, were sent to clients, and ObjectIds and Buffers changed shape. The hook gets your own instances again, as in 2.0.0: do not edit them in place.
- **What a `metadataSanitizer` deletes from an entity is no longer sent.** Mongoose and Sequelize keep the values behind accessors: `delete m.user.passwordHash` did nothing, and the hash left with the answer.
- **No stack traces from production bundles.** esbuild and Rolldown, on their default platform, replace `process.env.NODE_ENV` with `"development"`, and that turned development mode on. It is now read at run time. If you wrote `isDevelopment: process.env.NODE_ENV === 'development'`, as our documentation said, delete that line: it brings the leak back.
- **`asyncHandler()` no longer lets a request through** when the handler rejects without a reason (`Promise.reject()`). Express read that as "carry on" and ran the protected route.
- **A failing hook no longer ends the process or replaces the answer.** An `onError` that throws or rejects did. It is reported to `onHookError`, which may be async too, or without one to `console.error`.
- **On Fastify a failing hook no longer gives its text and its headers to the client, nor ends the process.** An `onSend` or `preSerialization` hook that always fails, such as that of a session whose store is down, failed on our answer too. Fastify then sent its message, with the address of the store, and the `headers` of its error. When the hook failed with something that is not an `Error`, such as the plain object of a database client, the process ended. A hook that fails on purpose does not replace an error either: the request that opens the circuit of `@fastify/circuit-breaker` keeps its own, where it got the 503.
- **Behind nginx or lighttpd a refused request no longer delivers the file.** They send the file that `X-Accel-Redirect` or `X-Sendfile` names whatever the status is, so a handler that named it and then refused gave it away. An error no longer carries these headers.
- **An error cannot give our JSON the type of a page.** One that passed on the headers of an upstream, `Content-Type: text/html` included, was shown as a page by a browser, and ran what a user had written in its text. A type that is not JSON is left out. `application/vnd.api+json` and the like stay.
- **A header of an error no longer ends the process in HTTP/2.** The `Upgrade` that a 426 needs did, at each request: HTTP/2 has no such header. It is now dropped, and reported to `onHookError`.
- **The validation issues of a hidden error are hidden too**, like its message and metadata. Hidden means `expose: false`, the default of every 5xx.
- **A hidden error stays hidden after `ctx.throw(400, err)`**, which is `createError(400, err)` of http-errors. That declares public whatever it is given with a 4xx, so the original text was sent. A 5xx made public with `expose: true` is now hidden there as well, as it always was after `ctx.throw(err)`: `throw` it as it is.
- **Each error has its own copy of the `metadata` in its catalog entry.** It was one object for all requests: what one wrote into `err.metadata` was sent to the following ones.

### Statuses that change

| What happens | 2.1 | 2.2 |
|---|---|---|
| The framework, a parser, `@fastify/error`, which most plugins of Fastify use, or `http-errors` refuses the request: malformed or empty body (on Hono in `validator()`, not in `c.req.json()`), body too large, media type, undecodable URL, missing token, rate limit, `ctx.throw()`, `HTTPException` | 500, or 502 to 504 if it has a system code, like that of `connect-timeout` | its own |
| Express, Fastify: the handler sets a 4xx or 5xx other than 500 on the response, then fails | 500, or 502 to 504 for a socket error | the one it set, with the generic text |
| An upstream takes too long: `AbortSignal.timeout()`, a TLS handshake, an agent's connection | 500 | 504 |
| An upstream fails: its certificate, a TLS handshake, a proxy, a host that is down, an answer that is not HTTP, too long or cut, an HTTP/2 reset, any of these or a refused connection inside `Promise.any()` | 500 | 502 |
| A DNS query fails, as for a `mongodb+srv` address | 500 (502 when there is no such host) | 502, 503 or 504 |
| No local port is left (`EADDRNOTAVAIL`) | 500 | 503 |
| The client hangs up while you read its body or wait for an upstream | 502 or 500 | 400 |
| The error has a header that Node cannot send, or JSON cannot carry its `metadata`, its validation issues or what a `responseTransformer` makes of it: a BigInt, a cycle | 500, or the framework's own page | its own |
| `retryAfter` is a fraction, as when a limiter divides milliseconds | 500 | its own, and the delay is rounded up |
| Fastify: a schema with `$async`, or a validator wired by hand (Zod, Valibot, Joi, Yup, Superstruct), refuses the request | 500 | 422 |
| Fastify: `@fastify/response-validation` refuses an answer of yours, or you attach the issues, as `validation`, to an error that has no 4xx status | 422 | 500 |
| Hono: a redirect that is thrown, `new HTTPException(302, { res: c.redirect('/login') })` | 500 | the redirect |
| Koa: a bare 404 or 405, with the new not-found handler | plain text | the same, in the contract |
| Koa 2: a `responseTransformer` returns `null` for an error | 204 | its own |

The text of an error that declares itself a 4xx, or public with `expose: true`, or that the framework made, is sent as well: `createError(404, 'No row in users')` was a generic 500. That of a failed system call is not, because it names your paths: for a missing file `koa-send` throws a 404 with such a text. An error that has only a `status` is still a 500, because it can be the answer that an upstream gave to you. `@fastify/http-proxy`, `@fastify/reply-from` and `@fastify/express` give such an error for a URL that they refuse: see [which statuses reach the client](https://github.com/matteo-teodori/http-response-kit#which-statuses-reach-the-client).

### Bodies that change

- **`error.code`** (`code` in Problem Details) names the cause of the new 502, 503 and 504, such as `CERT_HAS_EXPIRED` or `ETIMEDOUT`. An error that now keeps its own status no longer shows such a code: the timeout of `@fastify/http-proxy` is still a 504, but without `UND_ERR_HEADERS_TIMEOUT`.
- **Validation issues**: at most 1,000 are sent. The last one then has the code `issues_truncated` and says how many were left out. `maxValidationErrors: Infinity` sends them all.
- **Validation on Fastify**: `field` names the property that is missing or should not be there (it was `(body)`), decodes `~1`, and says `(querystring)`, `(params)` or `(headers)` when that is the part that failed. With several issues `message` is always `Validation failed`.
- **`request_id`** is the same in errors as in successes: the kit's `requestIdProvider` comes before the header. The Fastify 404 has one too, Hono's `requestId()` is recognized, an empty header is not an id, a number becomes a string.
- **`retry_after`** and the `Retry-After` header of a 429 or a 503 carry the delay that the error or your limiter gives, where they said 60. A ban (403) has one too, and so has every error with a `Retry-After` in its `headers`.
- **`paginated()`** keeps the value of numbers in another form: a BigInt, a string, as node-postgres returns `COUNT(*)`, a Decimal, a Long. It computes the pages when `totalPages` is `null`. In 2.1.0 they became `total: 0`, `page: 1`, `limit: 1` and `total_pages: 0`.
- **`paginatedCursor()`** clamps `limit` (≥ 1) and `total` (≥ 0), leaves them out when they are `null`, and gives `has_next: false` for an empty `nextCursor`.
- **`exposeServerErrors: true`** also applies to `kit.problem()`. In both formats it no longer exposes an error with an explicit `expose: false`, nor a system error.
- **`kit.problem()` in development mode** has `stack` and `causes`, like `kit.error()`.
- **BigInt** in an error is sent as a decimal string: in `metadata`, in validation issues, in what a `responseTransformer` adds. A member of `metadata` that contains a cycle is left out.
- **Not-found messages** no longer repeat the query string.
- **`casing: 'camel'`**: `additionalFields` can no longer replace `statusCode`, `requestId` or `retryAfter`.
- **A hook that returns something unusable** is ignored, where it put `"message": null` or an empty object in the answer. So is a `responseTransformer` that puts a cycle into an error.
- **A thrown plain object** shows the generic text on a 4xx, where it showed `[object Object]`.
- **A 4xx of the kit after `ctx.throw(err)`**, which is `createError(err)` of http-errors, keeps its text and its `metadata`. It had no `status`, so http-errors took it for a 500, and both were hidden.
- **A `responseTransformer` that renames keys**, such as `deepCamel` in the README, no longer reaches into class instances. With entities like those of TypeORM, clients get `first_name` again, as in 2.0.0, where 2.1.0 sent `firstName`. To rename those too, give it what JSON shows: `deepCamel(JSON.parse(JSON.stringify(r.data)))`.
- **Fastify with the published schemas** no longer drops `metadata`, pagination, extensions and the members that you add to a validation issue. The adapter's answers do not pass through the response schema of the route, nor through a custom `setReplySerializer`.

### Headers that change

- `WWW-Authenticate`, `Allow`, `Content-Range` and the others that RFC 9110 ties to an error leave with the errors that now keep their status.
- The headers of the answer that was not given are removed: `Content-Encoding`, `Transfer-Encoding`, `Trailer`, `Content-Disposition`, `Content-Range` (not that of a 416, `bytes */1234`), `ETag`, `Last-Modified`, the digests of the body, `X-Accel-Redirect`, `X-Sendfile` and `X-LiteSpeed-Location`.
- So is what says for how long that answer may be kept, unless it only forbids that: `Cache-Control`, `Expires`, the `*-Cache-Control` of CDNs and of LiteSpeed, `Surrogate-Control`, `Edge-Control` and `X-Accel-Expires`.
- On Hono a header of the error takes the place of the one set before, cookies included, also behind a middleware such as `cors()`, where the old one stayed.
- On Fastify a header of yours that cannot be sent is left out of the error that follows, and no longer takes the cookies and the CORS headers with it: a `Location` with a `Ł` or, in HTTP/2, an `Upgrade`, which ended the process. In HTTP/2 the same holds on Koa and Hono.
- An error that itself has a `Content-Encoding`, `Content-Length`, `Transfer-Encoding` or `Trailer`, or a `Content-Type` that is not JSON, as when it passes on the headers of an upstream, is sent without: they describe another body, and the client could not read ours. They are reported like a header that cannot be sent.
- On Koa 2 the problem format has its media type, `application/problem+json`. On Fastify it no longer has a `charset`, which JSON does not define.

### Logs that change

- **Without `onError`, or when it fails, an unexpected error goes to the framework's own log**: `request.log` on Fastify, the `error` event on Koa, `console.error` on Express and Hono. On Fastify the entry has the request too, like those of Fastify itself.
- On Express `onError` also hears of an error that comes after the first bytes of the answer, as on Koa.
- A wrapped error has the stack of the line that failed. pino and `console.error` print it twice, because it is also in the cause.
- `getCauseChain()` names the last cause also when it is not an `Error`, such as the plain object that a database client gives.
- The class is called `HttpError` in log entries, no longer `_HttpError`.
- A header that Node cannot send is reported to `onHookError`, or without one to `console.error`.

### Types and calls that change

- `cause` in `HttpErrorOptions` is `unknown`, and `retryAfter` can be `null`, as can the cursors in `CursorPaginationInput`: code that reads them must narrow them first.
- `err.cause` is always an `Error`. What you give that is not one, such as the plain object of a database client, is now in `err.cause.cause`: code that reads `err.cause.code` must look there.
- The entries of `HttpErrorDefinitions` and of the other tables are frozen. Assigning to one does not compile, and throws a `TypeError`. To send no hint, use `retryAfter: null`.
- `HttpError` has the new members `status`, `statusCode`, `problemType`, `problemTitle`, `extensions` and `maxValidationErrors`. A subclass that uses one of these names for something else, or for a getter, does not compile. In place of a `get statusCode() { return this.code; }` use `code`: every error has it.
- An impossible status throws a `RangeError`: in `success()` when it is not an integer between 100 and 599, and in `createErrorCatalog()` instead of inside a request.
- `mapSystemError()` gives `undefined` for an `HttpError`. `configure()` ignores members that are `undefined`; they used to reset the setting.
- `metadataSanitizer` gets a copy of what JSON shows, not your own objects: an entity is what its `toJSON()` gives, a date is a string, and what the hook deletes stays in the logs. Only a member with a cycle in it, such as a whole `req`, still holds your instances.

### Added

- **`type`, its `title`, and `extensions` on `HttpError` and on catalog entries** (RFC 9457): a problem type of its own, and data for the client, that also pass through an adapter. The `title` of a catalog entry, ignored until now, is sent when the entry has a `type`. `kit.error()` shows the extensions inside `metadata`. The `metadataSanitizer` runs on them in both formats.
- **`status` and `statusCode` on `HttpError`**, which frameworks, `http-errors` and error trackers read: where our handler is not in charge, a 404 is no longer a 500, nor an incident. An error whose text is hidden does not have them: some, such as older versions of NestJS, send the text of whatever has a status.
- **`koaNotFoundHandler()` and `honoNotFoundHandler()`**, also through `createApi()`.
- **`retryAfter: null`**: no hint, also in `tooManyRequests()` and `serviceUnavailable()`.
- **`hideSystemErrorCodes`** keeps `ECONNREFUSED` and the like out of the answers. The default is `false`.
- **`maxValidationErrors`** on the kit, the adapters, `HttpError` and single calls. `HttpError.validation()` accepts the other error options too.
- `includeStack` for `kit.problem()`, `toProblemDetails()` and `toProblem()`; `kit.error()` accepts any error; `expose` in the argument of `messageResolver`; `null` cursors; `AdapterOptions` from every adapter.
- The agent skill is in the npm package.

### Fixed

- The types accept what the documentation shows: `app.onError(honoErrorHandler())`, `asyncHandler()` with `req.params` or Express's own types, `Fastify({ frameworkErrors: handler })`, `cause: err` in a catch, a request context described by an interface. They also accept `exactOptionalPropertyTypes`, the subpaths under `module: commonjs`, and an error or a kit of the CommonJS copy in ESM code.
- The README is whole: since 2.0.0 it was cut off at the end. Its examples can be pasted into an application, and the one without an adapter sends the headers of the error.
- `HttpError.fromError()` no longer throws for an object without a prototype or an error whose code is `constructor`, and keeps a thrown plain object, in `err.cause.cause`: it was lost.
- `kit.error()` works where there is no global `process`, and on Deno without `--allow-env`: it threw.
- In CommonJS the entries of the package share one core, where each had a copy of its own: the `HttpError` that an adapter makes is an `instanceof` the one that you import.
- `getConfig()` is a snapshot, as documented: changing its `customMessages` changed the kit.
- Koa: an error after the first bytes cuts the answer instead of being appended to it, and an error after `ctx.respond = false` is answered, as Koa itself does.
- Fastify: an error after the first bytes cuts the answer. With a hook that waits, such as that of a session, it ended the process, and so did a status or a header that comes too late (`ERR_HTTP_HEADERS_SENT`).
- A copy of an `HttpError`, as in `throw { ...err, requestId }`, is an unknown error: a 500 that is logged. The error handler itself failed on it.
- An entity given to `additionalFields`, or as `pagination` on a camelCase kit, shows only what its `toJSON()` gives.
- A catalog factory honours `options.message`. An extension called `constructor` is sent.

### Deprecated

- **Node 20**, which reached end-of-life in April 2026. Every 2.x still runs on it.
- `ErrorResponseConfig.instance`: it never had an effect.

### Specification 1.2

New and changed requirements are named in [its history](https://github.com/matteo-teodori/http-response-kit/blob/main/spec/SPEC.md#13-history). The conformance vectors are 106, where they were 25, and passing them is necessary, not sufficient. A minor version may now correct a requirement that was unsafe or wrong.

## [2.1.0] - 2026-07-24

Maturity release addressing an external technical audit end to end. No breaking
changes: every fix is backward compatible.

> **Correction, added with 2.2.0.** The sentence above is wrong. This is what an
> application on 2.0.0 could notice:
> - Fastify schema-validation failures answer 422, not 400 (`validationStatus: 400`
>   restores it).
> - A `retryAfter` that is a fraction (rounded up since 2.2.0), a negative number or a
>   string throws a `RangeError`. A limiter that divides milliseconds by 1000 turned its
>   429 into a 500.
> - `retryAfter: 0` appears in the body as `retry_after: 0`; it was left out.
> - `paginated()` clamps: a zero-based `page: 0` is sent as 1, a fractional `limit` is
>   rounded down, strings and BigInt lost their value (fixed in 2.2.0).
> - `responseTransformer` received class instances without their methods (fixed in 2.2.0).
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
