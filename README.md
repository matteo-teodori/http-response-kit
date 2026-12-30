<p align="center">
  <img src="https://raw.githubusercontent.com/matteo-teodori/http-response-kit/main/logo.png" alt="http-response-kit logo" width="300" />
</p>

> 🚀 Framework-agnostic HTTP error & response standardization for Node.js — secure by default, RFC 9457 ready.

[![CI](https://github.com/matteo-teodori/http-response-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/matteo-teodori/http-response-kit/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/http-response-kit.svg)](https://www.npmjs.com/package/http-response-kit)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-blue.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-20+-green.svg)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

## Features

- ✅ **Secure by default** — 5xx error messages are never leaked to clients unless explicitly exposed (`expose` flag, à la industry best practice)
- ✅ **RFC 9457 Problem Details** — first-class `application/problem+json` support (`toProblemDetails()`, `format: 'problem'`)
- ✅ **Domain error catalogs** — stable machine-readable codes (`USER_NOT_FOUND`) decoupled from HTTP status
- ✅ **Structured validation errors** — standard `errors: [{ field, message, code }]` shape
- ✅ **Zero global state** — every `createResponseKit()` is an isolated instance; safe for multi-tenant / multi-package setups
- ✅ **Framework adapters** — Express, Fastify, Koa, Hono via subpath exports (still zero dependencies)
- ✅ **Socket/system error mapping** — ECONNREFUSED, ETIMEDOUT, DNS and undici/fetch failures automatically become the correct 502/503/504
- ✅ **Correlation IDs** — `request_id` support end-to-end, header extraction in adapters
- ✅ **HTTP header helpers** — `Retry-After`, `WWW-Authenticate`, custom headers via `getHeaders()`
- ✅ **Offset & cursor pagination**, i18n message resolver, metadata sanitizer hook
- ✅ **JSON Schema / OpenAPI 3.1 components** — `http-response-kit/schemas` for contract testing
- ✅ **Complete HTTP status codes**, TypeScript-first, ESM & CommonJS, zero dependencies
- ✅ **Agent-ready** — ships an installable Agent Skill (`npx skills add matteo-teodori/http-response-kit`) so AI coding agents follow the project conventions

## Installation

```bash
npm install http-response-kit
```

Requires Node.js >= 20 (Node 18 reached end-of-life in April 2025).

## Quick Start

One entry point: `createResponseKit()`. Every kit is an isolated formatter that
owns its configuration — the library has **no global mutable state**.

```typescript
import { createResponseKit, HttpError } from 'http-response-kit';

const api = createResponseKit(); // sane defaults, configure only what you need

// Throw HTTP errors anywhere in your code
throw HttpError.notFound('User not found');
throw HttpError.badRequest('Invalid email format');
throw new HttpError(429, { message: 'Slow down!', retryAfter: 60 });

// Structured validation errors
throw HttpError.validation([
  { field: 'email', message: 'Invalid email format', code: 'invalid_format' },
]);

// Format success responses (typed with generics)
interface User { id: number; name: string }
const response = api.ok<User>({ id: 1, name: 'John' }, 'User retrieved');
// { success: true, status_code: 200, data: User, message: '...' }

// Format error responses
const errorResponse = api.error(HttpError.notFound('User not found'));
// { success: false, status_code: 404, error: { type: 'not_found', message: '...', ... } }
```

## Security model (important)

`HttpError` carries an `expose` flag: `true` for 4xx, **`false` for 5xx by default**.
When an error is not exposable, serialization replaces the message with the generic
status description and omits `metadata` and validation issues — so internal details
(DB errors, connection strings, stack info) never reach clients. The original message
stays on the instance for logging.

```typescript
const err = HttpError.fromError(new Error('ECONNREFUSED db:5432'));
err.message;                     // 'ECONNREFUSED db:5432'  → for your logs
api.error(err).error.message;    // 'An unexpected error occurred on the server.'

// Explicit opt-in when a 5xx message IS meant for clients:
throw new HttpError(503, { message: 'Maintenance until 17:00 UTC', expose: true });
```

Stack traces and cause chains, which contain the original message, are only serialized
in development mode (`NODE_ENV` is `development` at run time, or `isDevelopment: true`)
or when you pass `includeStack: true`. Leave `isDevelopment` out rather than writing
`isDevelopment: process.env.NODE_ENV === 'development'`: some bundlers replace that
expression with `true`, in production too.

## RFC 9457 Problem Details

Emit standards-compliant `application/problem+json` bodies:

```typescript
import { PROBLEM_CONTENT_TYPE } from 'http-response-kit';

const problem = api.problem(HttpError.notFound('User not found'), {
  typeBase: 'https://errors.example.com',
  instance: '/users/42',
  requestId: 'req-123',
});
// {
//   type: 'https://errors.example.com/not_found',
//   title: 'Not Found',
//   status: 404,
//   detail: 'User not found',
//   instance: '/users/42',
//   request_id: 'req-123'
// }

res.status(problem.status).set('Content-Type', PROBLEM_CONTENT_TYPE).json(problem);
```

Switch error output to Problem Details with `format: 'problem'`: the framework
adapters then emit `application/problem+json` automatically.

Two methods, two stable shapes: **`kit.error()` always returns the standard
envelope** (typed `ErrorResponse`) and **`kit.problem()` always returns RFC 9457
Problem Details** (typed `ProblemDetails`). The `format` option selects which one
the adapters use — it deliberately does **not** change `kit.error()`'s shape, so
its return type is stable and sound (a runtime-decided format can never make
`.error` unexpectedly undefined). For a one-off Problem Details body, call
`kit.problem()`:

```typescript
const { kit, express } = createApi({ format: 'problem', problemTypeBase: 'https://errors.example.com' });
app.use(express.errorHandler());                     // → application/problem+json
kit.problem(HttpError.notFound('User not found'));   // → RFC 9457 Problem Details object
```

### A type and data of its own

RFC 9457 wants clients to branch on `type`, and lets a problem carry members of its
own. Give both to the error, or to its [catalog](#domain-error-catalog) entry, and they
reach clients through the adapters too:

```typescript
throw new HttpError(403, {
  message: 'Your balance is 30, but that costs 50.',
  type: 'out-of-credit',         // a URI, or a name joined to `problemTypeBase`
  extensions: { balance: 30 },   // members of the problem
});
// { type: 'https://errors.example.com/out-of-credit', title: 'Forbidden', status: 403,
//   detail: 'Your balance is 30, but that costs 50.', balance: 30 }
```

`kit.error()` shows `extensions` inside `metadata`, so the same error carries the same
data in both formats.

## Socket & system errors

`HttpError.fromError()` (and therefore every adapter) recognizes Node.js
system errors — including the undici codes thrown by Node 18+ `fetch`, even
when buried in the `cause` chain — and maps them to the semantically correct
status instead of a generic 500:

| Cause | Status |
|-------|--------|
| `ECONNREFUSED`, `ECONNRESET`, `EPIPE`, `ENOTFOUND`, `EHOSTUNREACH`, a TLS handshake or certificate that fails, a malformed or reset HTTP/1 or HTTP/2 answer | 502 Bad Gateway |
| `ETIMEDOUT`, `UND_ERR_CONNECT_TIMEOUT`, `UND_ERR_HEADERS_TIMEOUT`, `AbortSignal.timeout()` | 504 Gateway Timeout |
| `EAI_AGAIN`, `EMFILE`, `ENOBUFS`, `EADDRNOTAVAIL` | 503 Service Unavailable |

A client that hangs up is a 400, not a 502. Any other `AbortError` stays a 500: only your
code knows why it cancelled the call.

```typescript
try {
  await fetch('http://upstream.internal/api');
} catch (err) {
  throw HttpError.fromError(err);
  // -> 502, error.code: 'ECONNREFUSED', client sees only the generic message,
  //    full "connect ECONNREFUSED 10.0.0.5:80" stays on the instance for logs
}
```

The code itself (`error.code: 'ECONNREFUSED'`) is sent. If your server fetches URLs that
users choose, it tells them which internal hosts and ports exist: set
`hideSystemErrorCodes: true` and it stays in your logs.

The mapping (`SystemErrorStatusMap`) and the standalone `mapSystemError()` are
exported if you need custom logic.

## Framework adapters

Zero-dependency adapters via subpath exports. **Always give the adapter the same
kit you format successes with** — otherwise successes and errors can end up with
different casing/format. The safest way is `createApi()`, which binds the kit and
every adapter together so they can't diverge:

```typescript
import { createApi } from 'http-response-kit';
import type { ErrorHandler } from 'hono';

// One call → a kit + adapters that always agree on casing/format
export const { kit, express, fastify, koa, hono } = createApi({
  format: 'problem',
  problemTypeBase: 'https://errors.example.com',
});

// Express — register AFTER all routes
app.use(express.notFoundHandler());
app.use(express.errorHandler({ onError: (err, requestId) => logger.error({ err, requestId }) }));

// Fastify (maps AJV validation errors to structured issues automatically)
fastifyApp.setErrorHandler(fastify.errorHandler());
fastifyApp.setNotFoundHandler(fastify.notFoundHandler());

// Koa — register both FIRST, in this order
koaApp.use(koa.errorHandler());
koaApp.use(koa.notFoundHandler());

// Hono
honoApp.onError(hono.errorHandler());
honoApp.notFound(hono.notFoundHandler());
```

Prefer the individual subpaths? Import them directly, but pass `{ kit }` explicitly:

```typescript
import { errorHandler, notFoundHandler } from 'http-response-kit/express';

app.use(notFoundHandler());
app.use(errorHandler({ kit, onError: (err, id) => logger.error({ err, requestId: id }) }));
```

**Express 4 async routes:** Express 4 does not await handlers, so a rejected
promise escapes the error pipeline and crashes the process. Wrap async routes
with `asyncHandler()` (Express 5 handles this natively). In TypeScript its parameters
need a type:

```typescript
import { asyncHandler } from 'http-response-kit/express';

app.get('/users/:id', asyncHandler(async (req: any, res: any) => {
  const user = await findUser(req.params.id);
  if (!user) throw HttpError.notFound('User not found');
  res.json(kit.ok(user));
}));
```

Every adapter: sets error headers (`Retry-After`, ...), extracts `x-request-id`
(configurable) and echoes it as `request_id`, and emits Problem Details when
`format: 'problem'` is configured. `onError` is called with every error. Without it, or
if it fails, unexpected errors go to the framework's own log: `request.log` on Fastify,
the `error` event on Koa, `console.error` on Express and Hono. The Fastify
adapter maps schema-validation errors to **422** by default (aligned with
`HttpError.validation()`); pass `validationStatus: 400` to restore Bad Request.

**Fastify:** a `statusCode` that you put on a plain error is not used, because an
upstream's would look the same. The `err.statusCode = 418; throw err` of Fastify's
documentation is therefore answered with a 500: throw
`new HttpError(418, { message: '...' })` instead.

### Which statuses reach the client

An error that is not an `HttpError` often has the `status` of somebody else's answer:
the SDK of an upstream puts there what *you* got. A 401 from Stripe means that your key
was refused, not your user's session. So the status of an error is used only when

1. the error says that it is meant for the client, with a boolean `expose`: `http-errors`
   and all that is built on it (`express.json()`, `ctx.throw()`, `@fastify/sensible`...);
2. your framework made it: Fastify's errors and those of `@fastify/error`, Hono's
   `HTTPException`, a body or a URL that does not parse;
3. on Express and Fastify, your own response already says it: you set the status before
   failing or, on Fastify, `@fastify/rate-limit` or `@fastify/basic-auth` (with its option
   `authenticate`) wrote the header that goes with it. Only the status is used then, not
   the text.

Anything else is a 500, or a 502/503/504 for a [socket error](#socket--system-errors).
On Hono that includes `await c.req.json()` with a malformed body, as without this library:
it throws a plain `SyntaxError`, the same that an upstream's answer gives.
`validator('json', ...)` answers with the 400.

Some middleware puts a bare `status` on its errors, exactly like an SDK (`express-jwt`,
`express-oauth2-jwt-bearer`, `express-openapi-validator`), or none (`multer`). Tell them
apart in one line before the error handler:

```typescript
app.use((err: unknown, _req: Request, _res: Response, next: NextFunction) => {
  const headers = { 'WWW-Authenticate': 'Bearer' };
  next(err instanceof UnauthorizedError ? new HttpError(401, { headers }) : err);
});
app.use(express.errorHandler());
```

To report an upstream failure, wrap it: `new HttpError(502, { cause: err })`. Not
`createError(502, err)`: `http-errors` keeps the status it finds on `err`. Nor
`Object.assign(new Error(), await res.json())`: what the other service wrote, an `expose`
included, looks like yours then. (The AWS SDK does this with the answers of its endpoint.)
And let the error classes of your application extend `HttpError`.

## Configuration

Each kit owns its configuration — two packages or tenants in the same process can
never step on each other:

```typescript
import { createResponseKit } from 'http-response-kit';

const kit = createResponseKit({
  casing: 'camel',                 // statusCode / retryAfter instead of snake_case
  format: 'problem',
  problemTypeBase: 'https://errors.example.com',
  messageResolver: (err) => i18n.t(`errors.${err.type}`),   // i18n hook
  metadataSanitizer: (m) => omit(m, ['password', 'token']), // PII/secrets filter
});

kit.ok(user);
kit.error(HttpError.notFound(), { requestId: req.id });
```

## Domain error catalog

Stable application-level error codes, independent from HTTP status:

```typescript
import { createErrorCatalog } from 'http-response-kit';

export const Errors = createErrorCatalog({
  USER_NOT_FOUND:     { status: 404, message: 'User does not exist' },
  PLAN_LIMIT_REACHED: { status: 402, message: 'Upgrade your plan' },
  GATEWAY_DOWN:       { status: 502 }, // 5xx → not exposed by default
});

throw Errors.USER_NOT_FOUND();
// response: { error: { type: 'not_found', code: 'USER_NOT_FOUND', ... } }
// problem:  { code: 'USER_NOT_FOUND', ... }
```

## Validation errors

```typescript
throw HttpError.validation([
  { field: 'email', message: 'Invalid email format', code: 'invalid_format' },
  { field: 'age', message: 'Must be >= 18', code: 'too_small' },
]);
// → 422 with error.errors: [{ field, message, code }] (also in Problem Details)
```

At most 1,000 issues are sent, the last of which says how many were left out: a request
of 1 MB can be wrong in half a million places. `maxValidationErrors` changes the limit,
on the kit, on the adapters, or for one error that has a reason to say more:
`HttpError.validation(rows, undefined, 422, { maxValidationErrors: 5000 })`. The library
that validates still checks everything, so bound your arrays as well
(`z.array(item).max(50)`).

Issues are sent as they are. Map them, do not pass on those of your validator: Zod, for
one, can put the rejected value in `input`.

## HTTP headers

```typescript
const err = new HttpError(401, {
  headers: { 'WWW-Authenticate': 'Bearer realm="api"' },
});
err.getHeaders(); // { 'WWW-Authenticate': 'Bearer realm="api"' }

HttpError.tooManyRequests('Slow down', 30).getHeaders(); // { 'Retry-After': '30' }
```

Adapters set these headers automatically. One that Node cannot send, because a
translated text has a character such as `’` or `€`, is dropped and reported to
`onHookError`: the status and the other headers survive. (CR, LF and NUL are refused when
the error is created.) The headers that described the answer your handler did not finish,
such as `Content-Encoding`, `ETag` or a public `Cache-Control`, are removed.

RFC 9110 requires a header with some statuses, and only you know its value: give
`WWW-Authenticate` with 401, `Allow` with 405, `Proxy-Authenticate` with 407 and `Upgrade`
with 426.

429 and 503 say `Retry-After: 60` when you give no delay. If you do not know it, pass
`retryAfter: null` (`HttpError.tooManyRequests('Slow down', null)`) and none is sent.

## Pagination

```typescript
// Offset-based
api.paginated(users, { page: 2, limit: 20, total: 105 });
// metadata.pagination: { page, limit, total, total_pages, has_next, has_prev }

// Cursor-based
api.paginatedCursor(users, { nextCursor: 'eyJpZCI6NDJ9', limit: 20 });
// metadata.pagination: { next_cursor, limit, has_next, has_prev }
```

## No-content responses (204 / 304)

`kit.noContent()` (204) and `kit.notModified()` (304) omit `data` — but 204/205/304
carry **no HTTP body at all**. The kit only shapes the body; whether one is sent is
the transport's job, so end these responses without a body:

```typescript
res.status(204).end();   // not res.status(204).json(api.noContent())
```

Mainstream frameworks (Express, Fastify, Koa, Hono, raw Node) strip a 204/304 body
automatically, but making it explicit keeps you correct on any transport.

## Request correlation

```typescript
api.success({ data: user, requestId: req.get('x-request-id') });
api.error(err, { requestId: req.get('x-request-id') });
// → responses include request_id; adapters do this automatically
```

To stop threading the id through every call, use the opt-in `AsyncLocalStorage`
context and wire it via `requestIdProvider` — the id then flows into **both**
success and error responses automatically:

```typescript
import { createRequestContext } from 'http-response-kit/context';
import { createResponseKit } from 'http-response-kit';

export const ctx = createRequestContext();
export const api = createResponseKit({ requestIdProvider: () => ctx.getRequestId() });

// once, as the outermost middleware:
app.use((req, res, next) => ctx.run({ requestId: req.get('x-request-id') }, next));

// anywhere downstream — no requestId argument needed:
api.ok(user);                       // includes request_id
api.error(HttpError.notFound());    // includes request_id
```

An explicit `requestId` passed to a call always wins over the provider. In the adapters the
provider comes first, then the id of Hono's `requestId()`, then the `x-request-id` header,
then `request.id` on Fastify, so that the client and `onError` always get the same one.

## JSON Schema & OpenAPI

```typescript
import {
  successResponseSchema,
  errorResponseSchema,
  problemDetailsSchema,
  openApiComponents,
  schemas,
} from 'http-response-kit/schemas';

// contract testing, gateway validation, or:
const spec = { openapi: '3.1.0', /* ... */ components: openApiComponents };
```

The named exports describe the default **snake_case** envelope. If your kit uses
`casing: 'camel'`, generate the matching schema so your gateway/contract tests
validate the real output:

```typescript
const { successResponseSchema, errorResponseSchema } = schemas({ casing: 'camel' });
```

## Configuration reference

```typescript
createResponseKit({
  isDevelopment: false,                   // stack traces + cause chains (default: NODE_ENV is "development")
  includeTimestamp: true,                 // ISO timestamp on every response
  format: 'standard',                     // 'standard' | 'problem' (RFC 9457)
  casing: 'snake',                        // 'snake' | 'camel' ENVELOPE keys (see note below)
  problemTypeBase: undefined,             // base URI for problem `type`
  exposeServerErrors: false,              // never enable in production
  hideSystemErrorCodes: false,            // true: ECONNREFUSED & co. stay in the logs
  maxValidationErrors: 1000,              // validation issues sent for one error, at most
  customMessages: { 404: 'Not here' },    // default messages per status code
  messageResolver: (err) => undefined,    // i18n hook
  metadataSanitizer: (m) => m,            // strip PII/secrets
  responseTransformer: (r) => r,          // last-mile shape transformer
  requestIdProvider: () => undefined,     // e.g. () => ctx.getRequestId() (AsyncLocalStorage)
  onHookError: (hook, err) => {},         // notified if a user hook throws (kit falls back safely)
});
```

Hooks are synchronous and resilient: if `messageResolver`, `metadataSanitizer`,
`responseTransformer` or `requestIdProvider` throws or returns something unusable, a
promise included, the kit falls back to safe defaults (a failing hook never turns a
404 into a 500) and reports via `onHookError`. The same goes for an adapter's
`onError` that throws or rejects: without `onHookError` it goes to `console.error`.

`responseTransformer` receives a copy of the plain objects and arrays in the
response. Class instances (dates, ORM entities) are your own objects, not copies:
return new ones instead of editing them in place.

`kit.configure(partial)` merges further settings into that instance only.

**Note on `casing`:** it converts the *envelope* keys only (top-level members,
`error` members, `metadata.pagination` keys). Your `data` payload and custom
`metadata` are never touched, at any depth: the envelope belongs to the
library, the payload belongs to you — a recursive conversion could corrupt
map keys, pass-through payloads, or semantic identifiers. If you do want deep
camelCase on `data`, use the `responseTransformer` hook:

```typescript
const deepCamel = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(deepCamel);
  if (v && typeof v === 'object' && v.constructor === Object) {
    return Object.fromEntries(
      Object.entries(v).map(([k, val]) => [k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), deepCamel(val)])
    );
  }
  return v; // Dates, Buffers, class instances stay untouched
};

const api = createResponseKit({
  casing: 'camel',
  responseTransformer: (r) => (r.data !== undefined ? { ...r, data: deepCamel(r.data) } : r),
});
```

## Usage with Express (manual, without adapter)

```typescript
import type { NextFunction, Request, Response } from 'express';

const api = createResponseKit();

app.get('/users/:id', async (req, res, next) => {
  try {
    const user = await findUser(req.params.id);
    if (!user) throw HttpError.notFound('User not found');
    res.json(api.ok(user));
  } catch (err) {
    next(err);
  }
});

app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  const error = HttpError.fromError(err);
  res.status(error.code).set(error.getHeaders()).json(api.error(error));
});
```

`getHeaders()` matters: without it a 401 leaves without `WWW-Authenticate` and a 429
without `Retry-After`.

## Choosing a response profile

`casing` × `format` yield four possible shapes. To keep an ecosystem coherent,
pick one profile per API and stick to it:

| Profile | Config | Use it when |
|---|---|---|
| **Standard (default, recommended)** | `casing: 'snake'`, `format: 'standard'` | You control both server and clients and want the rich envelope (`success`, `metadata`, pagination, `retry_after`). |
| **RFC 9457 / Problem Details** | `format: 'problem'` | You want a standards-first, interoperable error contract (`application/problem+json`). Recommended for public APIs. |
| **camelCase envelope** | `casing: 'camel'` | Your clients are JS/TS-first and expect camelCase keys. Generate matching schemas with `schemas({ casing: 'camel' })`. |

**Direction:** the standard envelope and RFC 9457 are both first-class today. The
project's recommended contract for **error** responses is **RFC 9457**, because
it is an interoperable standard a client can rely on without bespoke knowledge.
The proprietary envelope remains fully supported; any change to the default would
be a major release with a migration guide (see below). Don't mix the two on one
API — a client should only ever need to understand one.

## Stability & versioning

The library follows SemVer and ships a published
[API stability policy](SUPPORT.md): no unnecessary breaking changes, deprecation
before removal (≥ 1 minor and 6 months), and a migration guide with every major.
The wire format is additionally pinned by a versioned, language-agnostic
[specification](spec/SPEC.md) and golden conformance vectors.

## Migrating from 1.x

2.0.0 is a clean break with a definitive API. What changed:

1. **`HttpResponse` and `configure()` are gone.** Create a kit once and use it everywhere: `const api = createResponseKit(config)`. All `HttpResponse.x()` statics exist as `api.x()` with identical signatures; `isSuccess`/`isError` are now the standalone `isSuccessResponse`/`isErrorResponse`.
2. **5xx messages are sanitized by default.** If a server-error message must reach clients, set `expose: true` on that error.
3. **`metadata` is omitted for non-exposable errors.**
4. **`customMessages` moved to the kit** and act as per-status default messages at serialization time.
5. `HttpError.fromStatus()` removed — use `new HttpError(code, options)`.
6. `engines.node` is now `>= 20` (Node 16/18 are end-of-life); `cause` is the native ES2022 `Error.cause`.

## API Reference

Full status-code tables (1xx–5xx), enums (`HttpErrorCode`, `HttpSuccessCode`, ...),
and definitions are exported and documented via TSDoc — your editor's IntelliSense
shows the complete reference. Key entry points:

| Export | Purpose |
|--------|---------|
| `createResponseKit()` | THE entry point: isolated formatter instances (`ok`, `error`, `problem`, `paginated`, ...) |
| `createApi()` | Kit + all framework adapters bound together (impossible to misconfigure) |
| `HttpError` | Error class + 40 factory methods + `validation()`, `fromError()`, `getHeaders()`, `toProblemDetails()` |
| `createErrorCatalog()` | Typed domain error factories with stable codes |
| `isSuccessResponse()` / `isErrorResponse()` | Response type guards |
| `PROBLEM_CONTENT_TYPE`, `toProblem()`, `isProblemDetails()` | RFC 9457 helpers |
| `http-response-kit/{express,fastify,koa,hono}` | Framework adapters (Express also exports `asyncHandler()`) |
| `http-response-kit/schemas` | JSON Schema / OpenAPI 3.1 components + `schemas({ casing })` |
| `http-response-kit/context` | Opt-in `AsyncLocalStorage` request-context (`createRequestContext()`) |

## Specification & conformance (multi-language)

The wire format and semantics are defined in a language-agnostic, versioned
specification: [`spec/SPEC.md`](spec/SPEC.md) (spec v1.2). Implementations in
any language can claim conformance by replaying the golden
[test vectors](spec/vectors/vectors.json) — 82 cases and the registry of statuses,
covering the envelopes, exposure/sanitization rules, RFC 9457 output, system-error
mapping, pagination and casing. This TypeScript library is the reference implementation and
replays the vectors in its own test suite (`tests/conformance.test.ts`).
Ports (Go, Rust, PHP, Java...) are welcome as separate, idiomatic projects
validated against the same vectors.

## Using with AI agents

The repo ships an [Agent Skill](skills/http-response-kit/SKILL.md) that teaches
coding agents (Claude Code, Cursor, and any SKILL.md-compatible tool) the
project conventions: kit-only API, `expose` security semantics, error catalogs,
structured validation, RFC 9457 mode and the framework adapters.

Install it in your project:

```bash
npx skills add matteo-teodori/http-response-kit
```

Benchmarked effect: on refactoring/integration tasks, agents *without* the
skill tend to hallucinate the library API (invented error classes, removed
v1 statics, hand-rolled problem+json); with the skill they follow the v2
conventions correctly. In our eval suite the assertion pass rate went from
15% to 100%.

Machine-readable response contracts are also available for validation and
OpenAPI tooling via `http-response-kit/schemas`.

## Contributing & Security

See [CONTRIBUTING.md](CONTRIBUTING.md) to contribute and [SECURITY.md](SECURITY.md)
to report a vulnerability privately.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for detailed release notes.

## License

MIT © [Matteo Teodori](https://github.com/matteo-teodori)
