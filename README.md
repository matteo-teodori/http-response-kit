<p align="center">
  <img src="https://raw.githubusercontent.com/matteo-teodori/http-response-kit/main/logo.png" alt="http-response-kit logo" width="300" />
</p>

> 🚀 One JSON shape for every answer of a Node.js API, errors included — secure by default, RFC 9457 ready.

[![CI](https://github.com/matteo-teodori/http-response-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/matteo-teodori/http-response-kit/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/http-response-kit.svg)](https://www.npmjs.com/package/http-response-kit)
[![Node.js](https://img.shields.io/node/v/http-response-kit.svg)](SUPPORT.md)
[![License: MIT](https://img.shields.io/npm/l/http-response-kit.svg)](LICENSE)

You throw `HttpError.notFound('User not found')` anywhere in your code. The client gets the
status, the headers and this body, the same from every route:

```json
{
  "success": false,
  "status_code": 404,
  "error": {
    "type": "not_found",
    "title": "Not Found",
    "message": "User not found",
    "details": "The requested resource could not be found."
  },
  "timestamp": "2026-12-31T12:00:00.000Z"
}
```

With one setting it is an RFC 9457 problem instead. An error that you did not expect is a 500
that tells the client nothing, and goes to the log of your framework. For APIs on Express,
Fastify, Koa or Hono; on anything else [you call the same functions](#without-an-adapter).

## Features

- ✅ **Secure by default** — 5xx error messages are never sent to clients unless you say so (`expose`)
- ✅ **RFC 9457 Problem Details** — first-class `application/problem+json` support (`toProblemDetails()`, `format: 'problem'`)
- ✅ **Domain error catalogs** — stable machine-readable codes (`USER_NOT_FOUND`) decoupled from HTTP status
- ✅ **Structured validation errors** — standard `errors: [{ field, message, code }]` shape
- ✅ **Framework adapters** — Express 4/5, Fastify 5, Koa 2/3, Hono 4/5 via subpath exports, tested on the real frameworks (still zero dependencies)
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

Requires Node.js >= 20. Node 20 itself reached end-of-life in April 2026 and is deprecated
here: see [SUPPORT.md](SUPPORT.md).

## Quick Start

A complete Express application, `app.mjs` (the other frameworks are [below](#framework-adapters)):

```typescript
import express from 'express';
import { createApi, HttpError } from 'http-response-kit';

const { kit, express: expressErrors } = createApi();
const app = express();

app.get('/users/:id', (req, res) => {
  if (req.params.id !== '1') throw HttpError.notFound('User not found');
  res.json(kit.ok({ id: 1, name: 'John' }));
});

// After all the routes, in this order
app.use(expressErrors.notFoundHandler());
app.use(expressErrors.errorHandler());

app.listen(3000);
```

`/users/1` answers `{ "success": true, "status_code": 200, "timestamp": "...", "data": { ... } }`.
`/users/2` and `/nope` answer with a 404 in the shape above.

Other errors, thrown in the same way:

```typescript
throw HttpError.badRequest('Invalid email format');
throw HttpError.conflict('That name is taken', { suggestion: 'anna2' }); // sent as `metadata`
throw new HttpError(429, { message: 'Slow down!', retryAfter: 60 });     // every other option
throw HttpError.validation([
  { field: 'email', message: 'Invalid email format', code: 'invalid_format' },
]);
```

`createApi()` makes a kit, which formats the answers, and binds the adapters to it. A kit alone
is `createResponseKit()`. Each owns its configuration: the library has **no global mutable state**.

## Security model (important)

`HttpError` carries an `expose` flag: `true` for 4xx, **`false` for 5xx by default**.
When an error is not exposable, serialization replaces the message with the generic
status description and omits `metadata`, `extensions` and validation issues — so internal
details (DB errors, connection strings, stack info) never reach clients. The original
message stays on the instance for logging.

```typescript
const err = HttpError.fromError(new Error('ECONNREFUSED db:5432'));
err.message;                     // 'ECONNREFUSED db:5432'  → for your logs
kit.error(err).error.message;    // 'An unexpected error occurred on the server.'

// Explicit opt-in when a 5xx message IS meant for clients:
throw new HttpError(503, { message: 'Maintenance until 17:00 UTC', expose: true });
```

Stack traces and cause chains, which contain the original message, are only serialized
in development mode (`NODE_ENV` is `development` at run time, or `isDevelopment: true`)
or when you pass `includeStack: true`. Leave `isDevelopment` out rather than writing
`isDevelopment: process.env.NODE_ENV === 'development'`: some bundlers replace that
expression with `true`, in production too.

**What you write on a 4xx is public**: the message, the validation issues and the `metadata`,
which is also the second argument of the factories named after a status (the third of
`tooManyRequests()` and `serviceUnavailable()`). What is only for your logs goes in `cause`,
or in a log of your own. Headers and all the rest need the constructor:
`HttpError.unauthorized('No token', { headers })` sends no header, and shows it in the body.

`expose` is about the text and the data of an error. What you write for the client is sent
anyway: `errorCode`, `headers`, `instance`, the `type` of a problem with its `title`, and the
`extensions` or `additionalFields` of a single response. Three places need your attention:

- **`HttpError.fromError(err, 400)` exposes the original text**, because the status is a
  4xx. Use it only for errors whose text you know; otherwise throw your own error, with
  `cause: err`.
- **`JSON.stringify(err)` contains the original message and the metadata**: never put an
  `HttpError` in `data` or `metadata`. It leaves out the extensions, the headers, the stack
  and the cause: for the logs, give `err` itself to the logger.
- **`messageResolver` has the last word**, for 5xx too. Without a translation it must return
  `undefined`, never `err.message`.

## RFC 9457 Problem Details

Emit standards-compliant `application/problem+json` bodies:

```typescript
import { PROBLEM_CONTENT_TYPE } from 'http-response-kit';

const problem = kit.problem(HttpError.notFound('User not found'), {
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

With `format: 'problem'` the framework adapters emit `application/problem+json`. The option
selects what they send, and nothing else: `kit.error()` always returns the envelope and
`kit.problem()` always returns Problem Details.

```typescript
const { kit, express: expressErrors } = createApi({ format: 'problem', problemTypeBase: 'https://errors.example.com' });
app.use(expressErrors.errorHandler());               // → application/problem+json
kit.problem(HttpError.notFound('User not found'));   // → RFC 9457 Problem Details object
```

### A type and data of its own

RFC 9457 wants clients to branch on `type`, and lets a problem carry members of its
own; `metadata` is not part of it. Give both to the error, or to its
[catalog](#domain-error-catalog) entry, and they reach clients through the adapters too:

```typescript
throw new HttpError(403, {
  message: 'Your balance is 30, but that costs 50.',
  type: 'out-of-credit',                    // a URI, or a name: that needs `problemTypeBase`, or it is not sent
  title: 'You do not have enough credit.',  // what the type means, the same every time
  extensions: { balance: 30 },              // members of the problem
});
// { type: 'https://errors.example.com/out-of-credit', title: 'You do not have enough credit.',
//   status: 403, detail: 'Your balance is 30, but that costs 50.', balance: 30 }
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
| `EAI_AGAIN`, `ESERVFAIL`, `EMFILE`, `ENOBUFS`, `EADDRNOTAVAIL` | 503 Service Unavailable |

A client that hangs up is a 400, not a 502. Any other `AbortError` stays a 500: only your
code knows why it cancelled the call.

```typescript
try {
  await fetch('http://upstream.internal/api');
} catch (err) {
  throw HttpError.fromError(err);
  // -> 502, error.code: 'ECONNREFUSED', and the generic message. "connect ECONNREFUSED
  //    10.0.0.5:80" is in the `cause`: log the error itself, not only its message.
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

// One call → a kit + adapters that always agree on casing/format. Take the one of your framework.
// (`express` and `fastify` get another name: in your application those are the framework.)
export const { kit, express: expressErrors, fastify: fastifyErrors, koa, hono } = createApi({
  format: 'problem',
  problemTypeBase: 'https://errors.example.com',
});

// Express — register AFTER all routes
app.use(expressErrors.notFoundHandler());
app.use(expressErrors.errorHandler());

// Fastify — see also the section below
fastifyApp.setErrorHandler(fastifyErrors.errorHandler());
fastifyApp.setNotFoundHandler(fastifyErrors.notFoundHandler());

// Koa — register both FIRST, in this order. Only a request context goes before them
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
app.use(errorHandler({
  kit,
  onError: (err, requestId) => logger[err.isServerError() ? 'error' : 'info']({ err, requestId }),
}));
```

Every adapter answers with the headers of the error (`Retry-After`, ...), echoes the
request id as `request_id`, and emits Problem Details when `format: 'problem'` is
configured. The id comes from the `x-request-id` header; `requestIdHeader` names another.

Unexpected errors go to the framework's own log: `console.error` on Express and Hono, the
`error` event on Koa, `request.log` on Fastify, **which is silent until you pass `logger`**.
With `onError` the log is yours: it is called with every error that reaches the handler, 404s
included, also when it is too late for an answer. It may be async. If it fails, the
framework's log is used.

On Fastify and Hono an unknown route does not reach the error handler: give
`notFoundHandler()` the same options. On Koa a monitoring agent such as Sentry listens to the
`error` event, and needs it from your hook too: `onError: (err) => koaApp.emit('error', err)`.

To recognize an `HttpError` use `HttpError.isHttpError(err)`, not `instanceof`: an application
can hold two copies of the class, one loaded with `import` and one with `require()`.

### Express 4 async routes

Express 4 does not await handlers, so a rejected promise escapes the error pipeline
and crashes the process. Wrap async routes with `asyncHandler()` (Express 5 handles
this natively):

```typescript
import { asyncHandler } from 'http-response-kit/express';

app.get('/users/:id', asyncHandler(async (req, res) => {
  const user = await findUser(req.params.id);
  if (!user) throw HttpError.notFound('User not found');
  res.json(kit.ok(user));
}));
```

### Fastify

```typescript
import Fastify from 'fastify';

const onError = fastifyErrors.errorHandler();
const server = Fastify({
  logger: true,                     // without it nobody sees an unexpected error
  frameworkErrors: onError,         // malformed or too long URLs, refused before any route
  requestIdHeader: 'x-request-id',  // request.id, your log and `request_id` are then the same
});
server.setErrorHandler(onError);
server.setNotFoundHandler(fastifyErrors.notFoundHandler());
```

**Throw an `HttpError` where Fastify's documentation sets `err.statusCode`**: `new HttpError(418)`.
A `statusCode` on a plain error is not used, because [an upstream's looks the
same](#which-statuses-reach-the-client): the answer is a 500.

A limiter of your own must write `Retry-After` only when it refuses, or together with
`X-RateLimit-Remaining`: on a bare 403 or 429 that header tells the adapter that the status
is yours.

Requests that do not match their schema get structured `errors` and the same **422** as
`HttpError.validation()`; `validationStatus: 400` gives the traditional Bad Request, and an
`HttpError` returned by `schemaErrorFormatter` is sent as it is. A validator wired by hand is
understood when its error comes from Zod, Valibot, Joi, Yup or Superstruct. Whatever else it
gives or throws can be a bug, and is a 500: from another library, make an
`HttpError.validation()`. A handler that validates by itself can do the same, or attach the
issues, as `validation`, to an error with a 4xx status.

A route may document its errors in its response schema: the adapter's answers do not pass
through it, so they arrive complete. The Zod type provider does not accept JSON Schema, but
`z.fromJSONSchema(errorResponseSchema)` gives it the one of this library.

### Which statuses reach the client

An error that is not an `HttpError` often has the `status` of somebody else's answer:
the SDK of an upstream puts there what *you* got. A 401 from Stripe means that your key
was refused, not your user's session. So the status of an error is used only when

1. the error says that it is meant for the client, with a boolean `expose`: `http-errors`
   and all that is built on it (`express.json()`, `ctx.throw()`, `@fastify/sensible`...). The
   text of a failed system call stays hidden, because it names your paths;
2. your framework made it: Fastify's errors and those of `@fastify/error`, Hono's
   `HTTPException`, a body or a URL that does not parse. (An `HTTPException` with a redirect
   is an answer, and is sent as it is);
3. on Express and Fastify, your own response already says it: you set the status before
   failing or, on Fastify, `@fastify/rate-limit` or `@fastify/basic-auth` (with its option
   `authenticate`) wrote the header that goes with it. Only the status is used then, not
   the text.

Anything else is a 500, except a [socket error](#socket--system-errors), which is a 502, 503
or 504: also after `ctx.throw(err)`, which writes a 500 on whatever has no status.

On Hono a malformed body is a 500 in `await c.req.json()`, as without this library: that
throws a plain `SyntaxError`, the same that an upstream's answer gives. `validator('json', ...)`
answers with the 400.

Some middleware puts a bare `status` on its errors, exactly like an SDK (`express-jwt`,
`express-oauth2-jwt-bearer`, `express-openapi-validator`; on Fastify `@fastify/http-proxy` and
`@fastify/express`, for a URL that they refuse), or none (`multer`). One line before the error
handler, or in the function that you give to `setErrorHandler()`, tells them apart:

```typescript
import type { NextFunction, Request, Response } from 'express';
import { UnauthorizedError } from 'express-jwt';

app.use((err: unknown, _req: Request, _res: Response, next: NextFunction) => {
  const headers = { 'WWW-Authenticate': 'Bearer' };
  next(err instanceof UnauthorizedError ? new HttpError(401, { headers }) : err);
});
app.use(expressErrors.errorHandler());
```

To report an upstream failure, wrap it: `new HttpError(502, { cause: err })`. Not
`createError(502, err)`: `http-errors` keeps the status it finds on `err`. Nor
`Object.assign(new Error(), await res.json())`: what the other service wrote, an `expose`
included, looks like yours then. (The AWS SDK does this with the answers of its endpoint.)
And let the error classes of your application extend `HttpError`.

### Middleware that answers by itself

A limiter or a validator often sends its own answer, in its own shape, and no error handler
ever sees it. Most of them can be told to fail instead:

```typescript
// express-rate-limit. The delay is read from the header that it has written
rateLimit({ handler: (_req, _res, next) => next(HttpError.tooManyRequests()) });

// passport
passport.authenticate('jwt', { session: false, failWithError: true });

// koa-ratelimit
ratelimit({ driver: 'memory', db: new Map(), throw: true });

// @hono/zod-validator, and in the same way the other validators of Hono
zValidator('json', schema, (result) => {
  if (result.success) return;
  throw HttpError.validation(
    result.error.issues.map(({ path, message }) => ({ field: path.join('.'), message }))
  );
});
```

`defineHandler()` of Hono 5 answers with a bare 400: give it a function that throws the same,
in place of the schema.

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
// → 422, error.code: 'VALIDATION_FAILED', error.errors: [{ field, message, code }]
//   In Problem Details: code, errors
```

At most 1,000 issues are sent, the last of which says how many were left out: a request
of 1 MB can be wrong in half a million places. `maxValidationErrors` changes the limit,
on the kit, on the adapters, or for one error that has a reason to say more:
`HttpError.validation(rows, undefined, 422, { maxValidationErrors: 5000 })`. The library
that validates still checks everything, so bound your arrays as well
(`z.array(item).max(50)`).

Issues are sent as they are. Map them, do not pass on those of your validator: Zod, for
one, can put the rejected value in `input`. For Zod:
`issues.map(({ path, message, code }) => ({ field: path.join('.'), message, code }))`.

## HTTP headers

```typescript
const err = new HttpError(401, {
  headers: { 'WWW-Authenticate': 'Bearer realm="api"' },
});
err.getHeaders(); // { 'WWW-Authenticate': 'Bearer realm="api"' }

HttpError.tooManyRequests('Slow down', 30).getHeaders(); // { 'Retry-After': '30' }
```

Adapters set these headers automatically. One that cannot be sent as it is, because a
translated text has a character such as `’` or `€`, is dropped and reported to
`onHookError`: the status and the other headers survive. So is one that you had already given
to Fastify, which does not look at them, and so are `Upgrade` and `Connection` in HTTP/2, which
does not have them. An error that passes on the headers of another service also loses its
`Content-Encoding`, `Content-Length`, `Transfer-Encoding` and `Trailer`, and a `Content-Type`
that is not JSON, because the body is ours. (CR, LF and NUL are refused when the error is
created.)

The headers that described the answer your handler did not finish, such as
`Content-Encoding`, `ETag`, `X-Accel-Redirect` or a public `Cache-Control`, are removed. The
others stay, cookies included. On Koa too, whose own handler removes them all: set the cookie
of a session after the last check that can refuse it.

RFC 9110 requires a header with some statuses, and only you know its value: give
`WWW-Authenticate` with 401, `Allow` with 405, `Proxy-Authenticate` with 407, `Upgrade` and
`Connection: Upgrade` with 426.

429 and 503 say `Retry-After: 60` when you give no delay. If you do not know it, pass
`retryAfter: null` (`HttpError.tooManyRequests('Slow down', null)`) and none is sent.

## Pagination

```typescript
// Offset-based
kit.paginated(users, { page: 2, limit: 20, total: 105 });
// metadata.pagination: { page, limit, total, total_pages, has_next, has_prev }

// Cursor-based
kit.paginatedCursor(users, { nextCursor: 'eyJpZCI6NDJ9', limit: 20 });
// metadata.pagination: { next_cursor, limit, has_next, has_prev }
```

## The HTTP status is yours to set

The kit shapes the body, and only the error adapters touch the response. `created()` writes
`status_code: 201` in the body, not on the wire:

```typescript
res.status(201).json(kit.created(user));                // Express
reply.code(201).send(kit.created(user));                // Fastify
ctx.status = 201; ctx.body = kit.created(user);         // Koa
c.json(kit.created(user), 201);                         // Hono
```

On Hono, and in an `async` handler of Fastify, `return` that call. Without it Fastify sends a
second, empty answer, and with some `onSend` hooks, such as that of a session, this ends the
process.

204, 205 and 304 carry **no HTTP body at all**, not even `kit.noContent()`:

```typescript
res.status(204).end();     // Express
reply.code(204).send();    // Fastify
ctx.status = 204;          // Koa
c.body(null, 204);         // Hono
```

Node drops the body of a 204 or a 304. The `Response` of Fetch refuses it: with Hono
`c.json(kit.noContent(), 204)` ends as a 500 on Workers and Deno, and on Node behind a
middleware that sets a cookie or a header afterwards.

## Request correlation

```typescript
kit.success({ data: user, requestId: req.get('x-request-id') });
kit.error(err, { requestId: req.get('x-request-id') });
// → responses include request_id; adapters do this automatically
```

To stop threading the id through every call, use the opt-in `AsyncLocalStorage`
context and wire it via `requestIdProvider` — the id then flows into **both**
success and error responses automatically:

```typescript
import { randomUUID } from 'node:crypto';
import { createRequestContext } from 'http-response-kit/context';
import { createResponseKit } from 'http-response-kit';

export const ctx = createRequestContext();
export const kit = createResponseKit({ requestIdProvider: () => ctx.getRequestId() });

// once, as the outermost middleware. The library makes no id: without a header, make one here
app.use((req, res, next) => ctx.run({ requestId: req.get('x-request-id') ?? randomUUID() }, next));

// anywhere downstream — no requestId argument needed:
kit.ok(user);                       // includes request_id
kit.error(HttpError.notFound());    // includes request_id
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

The schemas are draft 2020-12, which is not the default of Ajv: use the `Ajv2020` class of
`ajv/dist/2020.js`, with `ajv-formats`.

The ready-made OpenAPI responses (`NotFound`, `TooManyRequests`, ...) describe the
envelope. With `format: 'problem'`, reference `#/components/responses/Problem` instead.
Every call of `schemas()` returns new objects with the same `$id`: compile each schema once
per Ajv instance.

## Configuration

Each kit owns its configuration: two packages or tenants in the same process do not touch each
other. `createApi()` takes the same options.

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
  metadataSanitizer: (m) => m,            // strip PII/secrets from the metadata and extensions of errors
  responseTransformer: (r) => r,          // last-mile shape transformer
  requestIdProvider: () => undefined,     // e.g. () => ctx.getRequestId() (AsyncLocalStorage)
  onHookError: (hook, err) => {},         // told when a hook fails (kit falls back safely)
});
```

A translation replaces the text of the error, so give one only where you have it, by the code
of your [catalog](#domain-error-catalog). With i18next:

```typescript
createResponseKit({
  messageResolver: ({ errorCode }) => (errorCode && i18n.exists(errorCode) ? i18n.t(errorCode) : undefined),
});
```

Hooks are synchronous and resilient: if `messageResolver`, `metadataSanitizer`,
`responseTransformer` or `requestIdProvider` throws or returns something unusable, such as a
promise or an error with a cycle in it, the kit falls back to safe defaults (a failing hook
never turns a 404 into a 500) and reports via `onHookError`. The same goes for an adapter's
`onError` that throws or rejects. `onHookError` is also told when something had to be left
out of an error's answer: a header that cannot be sent, or data that JSON cannot carry. (A
BigInt in its `metadata` is sent as a decimal string; a member with a cycle in it is dropped.)
Without it, a failing `onError` and a dropped header go to `console.error`.

`responseTransformer` receives a copy of the plain objects and arrays in the
response. Class instances (dates, ORM entities) are your own objects, not copies:
return new ones instead of editing them in place. `metadataSanitizer` receives a copy of what
JSON shows, which it may edit: an entity is what its `toJSON()` gives, and a date is a string.

`kit.configure(partial)` merges further settings into that instance only. Members that are
`undefined` or `NaN` leave the setting as it is.

**Note on `casing`:** it converts the *envelope* keys only (top-level members and
`metadata.pagination` keys). Your `data` payload and custom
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

const kit = createResponseKit({
  casing: 'camel',
  responseTransformer: (r) => (r.data !== undefined ? { ...r, data: deepCamel(r.data) } : r),
});
```

## Without an adapter

Status, headers and body come from the error, whatever sends them. A handler for Next.js,
Workers, Bun or Deno:

```typescript
import { createResponseKit, HttpError } from 'http-response-kit';

const kit = createResponseKit();

export async function GET(request: Request) {
  try {
    const user = await findUser(new URL(request.url).searchParams.get('id') ?? '');
    if (!user) throw HttpError.notFound('User not found');
    return Response.json(kit.ok(user));
  } catch (err) {
    const error = HttpError.fromError(err);
    if (error.isServerError()) console.error(err); // the client is told nothing: somebody must be
    return Response.json(kit.error(error), { status: error.code, headers: error.getHeaders() });
  }
}
```

`getHeaders()` matters: without it a 401 leaves without `WWW-Authenticate` and a 429
without `Retry-After`.

## Choosing a response profile

`casing` × `format` yield four possible shapes. To keep an ecosystem coherent,
pick one profile per API and stick to it:

| Profile | Config | Use it when |
|---|---|---|
| **Standard (default)** | `casing: 'snake'`, `format: 'standard'` | You control both server and clients and want one envelope for successes and errors (`success`, `metadata`, `retry_after`). |
| **RFC 9457 / Problem Details** | `format: 'problem'` | Others call your API: errors follow a standard they may already know (`application/problem+json`), successes keep the envelope. |
| **camelCase envelope** | `casing: 'camel'` | Your clients are JS/TS-first and expect camelCase keys. Generate matching schemas with `schemas({ casing: 'camel' })`. |

The same error does not carry the same things in the two formats:

| | `error()` | `problem()` |
|---|---|---|
| `metadata`, `timestamp`, `retry_after` in the body | yes | no (the delay is in the `Retry-After` header) |
| `extensions` | inside `metadata` | as members of the problem |
| `type` and `title` given to the error, `instance` | no | yes |
| `code`, validation issues, stack in development mode | yes | yes |
| `responseTransformer` | runs | does not run |
| `casing: 'camel'` | `requestId` | `request_id`: casing does not apply |

**Types:** `SuccessResponse` and `ErrorResponse` describe the snake_case envelope. On a
`casing: 'camel'` kit `body.status_code` compiles and is `undefined`: take the HTTP status
from the error (`err.code`) or from what you passed in.

Both formats are here to stay. For the errors of a public API we recommend RFC 9457. Do not
send errors in both formats from one API: a client should only have to understand one.

## Stability & versioning

The library follows SemVer and ships a published
[API stability policy](SUPPORT.md): no unnecessary breaking changes, deprecation
before removal (≥ 1 minor and 6 months), and a migration guide with every major.
The wire format is additionally pinned by a versioned, language-agnostic
[specification](spec/SPEC.md) and golden conformance vectors.

## Updating

**From 2.0 or 2.1 to 2.2.** Code that follows this page needs no change, but answers change:
an error made by the framework or by its parsers keeps its status, where it was a 500, and
`Retry-After` says the real delay. The [changelog](CHANGELOG.md) lists every one: read it first
if clients, tests or alerts depend on them. Then

- delete `isDevelopment: process.env.NODE_ENV === 'development'`, which this page used to show;
- on Koa and Hono, register the new not-found handler;
- check that a `responseTransformer` returns new objects and does not edit class instances,
  and that a `metadataSanitizer` does not expect them: a date is a string there;
- if `deepCamel` (under [Configuration](#configuration)) has to rename the keys of ORM entities
  too, as it did in 2.1, give it `JSON.parse(JSON.stringify(r.data))`.

**From 1.x.** The changelog has the guide, under 2.0.0.

## API Reference

Full status-code tables (1xx–5xx), enums (`HttpErrorCode`, `HttpSuccessCode`, ...),
and definitions are exported and documented via TSDoc — your editor's IntelliSense
shows the complete reference. Key entry points:

| Export | Purpose |
|--------|---------|
| `createApi()` | A kit and every framework adapter, bound together |
| `createResponseKit()` | A kit alone: `ok`, `error`, `problem`, `paginated`, ... |
| `HttpError` | Error class + a factory method per 4xx/5xx status + `validation()`, `fromError()`, `getHeaders()`, `toProblemDetails()` |
| `createErrorCatalog()` | Typed domain error factories with stable codes |
| `isSuccessResponse()` / `isErrorResponse()` | Response type guards |
| `PROBLEM_CONTENT_TYPE`, `toProblem()`, `isProblemDetails()` | RFC 9457 helpers |
| `http-response-kit/{express,fastify,koa,hono}` | Framework adapters (Express also exports `asyncHandler()`) |
| `http-response-kit/schemas` | JSON Schema / OpenAPI 3.1 components + `schemas({ casing })` |
| `http-response-kit/context` | Opt-in `AsyncLocalStorage` request-context (`createRequestContext()`) |

## Specification & conformance (multi-language)

The wire format and semantics are defined in a language-agnostic, versioned
specification: [`spec/SPEC.md`](spec/SPEC.md) (spec v1.2). An implementation in any
language conforms when it does what the specification says and passes its
[test vectors](spec/vectors/vectors.json): 106 cases and the registry of statuses,
covering the envelopes, exposure/sanitization rules, RFC 9457 output, system-error
mapping, pagination and casing. This TypeScript library is the reference implementation
and replays the vectors in its own test suite (`tests/conformance.test.ts`).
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

It is also inside the npm package, so `npx skills sync` installs the one written for the
version you have.

## Contributing & Security

See [CONTRIBUTING.md](CONTRIBUTING.md) to contribute and [SECURITY.md](SECURITY.md)
to report a vulnerability privately.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for detailed release notes.

## License

MIT © [Matteo Teodori](https://github.com/matteo-teodori)
