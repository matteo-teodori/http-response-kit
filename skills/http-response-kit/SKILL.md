---
name: http-response-kit
description: Project conventions for the http-response-kit library (standardized API responses & errors in Node.js). Use this skill whenever you are writing or modifying code in a project that imports 'http-response-kit', or whenever the user asks to add endpoints, error handling, validation errors, domain error codes, RFC 9457 / problem+json output, or to standardize API responses in Express, Fastify, Koa or Hono - even if they don't name the library explicitly but it is present in package.json.
---

# http-response-kit - conventions for agents

This library standardizes every API response and error in the project. When it is
present, response shape is NOT a per-endpoint decision: everything goes through a
`ResponseKit` instance and `HttpError`. Hand-rolled `res.json({ error: ... })`
objects break the project contract.

## The six rules

1. **One kit per app.** Create it once, with the adapter of the framework bound to it, in a
   dedicated module and import it everywhere. Never create kits inside request handlers.

   ```typescript
   // src/lib/api.ts (or similar - look for an existing one before creating it!)
   import { createApi } from 'http-response-kit';
   export const { kit, express: expressErrors } = createApi({ /* format, casing, ... */ });
   ```

   Take `fastify`, `koa` or `hono` instead of `express` where that is the framework. Without
   one, `export const kit = createResponseKit();`.

   Do not set `isDevelopment` from `process.env.NODE_ENV`: the kit already reads it at
   run time, while a bundler can turn that expression into `true` in production.

2. **Never build response envelopes by hand.** Success = `kit.ok(data)`,
   `kit.created(data)`, `kit.success({...})`, `kit.paginated(...)`. Errors =
   `throw HttpError.*` and let the framework adapter (or a single error
   middleware) format the response with `kit.error(err)`. The kit shapes the body
   only: for a success other than 200 set the HTTP status too, e.g.
   `res.status(201).json(kit.created(data))`. 204, 205 and 304 have no body at all:
   `res.status(204).end()`, on Hono `c.body(null, 204)` (`c.json(...)` with a 204 is a 500 on
   Workers and Deno, and on Node behind some middleware).

3. **Never leak 5xx internals - and don't fight the sanitizer.** 5xx messages are
   hidden from clients by default (`expose: false`); the full message stays on the
   error instance for logging. Do NOT add `expose: true` to a 5xx unless the
   message is genuinely meant for end users (e.g. a maintenance notice). **On a 4xx
   everything is public**: the message, the validation issues and `metadata`, which is the
   second argument of the factories. What is only for the logs goes in `cause`.
   System/socket errors (ECONNREFUSED, TLS and fetch failures, `AbortSignal.timeout()`...)
   are mapped to 502/503/504 automatically by `HttpError.fromError` - do not write manual
   `if (err.code === 'ECONNREFUSED')` branches. `fromError(err, 400)` EXPOSES the
   original text: for an error whose text you do not know, throw your own with
   `cause: err`.

4. **Domain errors live in a catalog.** When the project needs stable
   machine-readable codes (USER_NOT_FOUND, PLAN_LIMIT_REACHED...), define them
   once with `createErrorCatalog` and throw the factories. Do not scatter
   `new HttpError(404, { errorCode: '...' })` around the codebase; look for an
   existing catalog module (often `errors.ts` / `catalog.ts`) and extend it.

   ```typescript
   export const Errors = createErrorCatalog({
     ORDER_NOT_FOUND: { status: 404, message: 'Order does not exist' },
     STOCK_INSUFFICIENT: { status: 409, message: 'Not enough stock' },
   });
   // usage: throw Errors.ORDER_NOT_FOUND();  or  Errors.ORDER_NOT_FOUND('Order 42 missing')
   ```

5. **Validation errors are structured.** Use
   `HttpError.validation([{ field, message, code? }])` (422, `error.code` is
   `VALIDATION_FAILED`). Never stuff field errors into a message string - clients rely on
   the `error.errors` array. Map the issues of a validator to that shape instead of passing
   them on, for Zod
   `issues.map(({ path, message, code }) => ({ field: path.join('.'), message, code }))`.

6. **Headers need the constructor.** The factories take `(message, metadata)`:
   `new HttpError(401, { message, headers: { 'WWW-Authenticate': 'Bearer' } })`. RFC 9110
   requires that header with 401, and `Allow` with 405.

## Wiring a framework (do this once, at app setup)

Each adapter handles: consistent body, error headers (Retry-After...), the
`x-request-id` of the request as `request_id` in the body, RFC 9457 mode, and a log entry
for unexpected errors when there is no `onError`.

`createApi()` binds the kit to the adapters, so success and error output can never diverge in
casing/format (a common bug when the kit is configured but not passed to the adapter):

```typescript
export const { kit, express: expressErrors, fastify: fastifyErrors, koa, hono } = createApi();

// Express - register AFTER all routes. `onError` gets every error, each 404 included
app.use(expressErrors.notFoundHandler());
app.use(expressErrors.errorHandler({
  onError: (err, requestId) => logger[err.isServerError() ? 'error' : 'info']({ err, requestId }),
}));

// Fastify (schema-validation failures -> 422 with structured issues; validationStatus: 400 to override)
// Give the same handler to the constructor, and a logger, or unexpected errors are silent:
// Fastify({ logger: true, frameworkErrors: onError })
const onError = fastifyErrors.errorHandler();
fastifyApp.setErrorHandler(onError);
fastifyApp.setNotFoundHandler(fastifyErrors.notFoundHandler());

// Koa - register both FIRST, in this order
koaApp.use(koa.errorHandler());
koaApp.use(koa.notFoundHandler());

// Hono
honoApp.onError(hono.errorHandler());
honoApp.notFound(hono.notFoundHandler());
```

On Fastify and Hono an unknown route does not reach the error handler: give
`notFoundHandler()` the same options.

If you import an adapter from its subpath instead, **always pass `{ kit }`**:
`errorHandler({ kit, onError })`. Never call `errorHandler()` with no kit when a
configured kit exists.

**Express 4 async routes:** wrap them with `asyncHandler` from
`http-response-kit/express` (a rejected promise otherwise crashes the process;
Express 5 doesn't need it):

```typescript
import { asyncHandler } from 'http-response-kit/express';
app.get('/x', asyncHandler(async (req, res) => { /* throw HttpError.* freely */ }));
```

Inside handlers, after wiring: just `throw` (or `next(err)` in Express) - never
format error responses inline.

**Always throw an `HttpError` to choose a status.** `err.statusCode = 404; throw err`,
as Fastify's docs show, is answered with a 500: a bare `status`/`statusCode` can be an
upstream's answer to us. The errors of the framework itself, of its parsers and of
`http-errors` keep their status. (On Hono use `validator('json', ...)`: a malformed body in
`c.req.json()` is a 500.) To report an upstream failure:
`throw new HttpError(502, { cause: err })`, never `createError(502, err)`, and never copy
the JSON of another service onto an Error. Middleware whose errors have a bare status
(`express-jwt`, `express-openapi-validator`) or none (`multer`) needs an error middleware
before the adapter that turns them into an `HttpError`.

**A limiter or a validator that answers by itself** never reaches the adapter, and answers in
its own shape. Make it fail instead: express-rate-limit with
`handler: (_req, _res, next) => next(HttpError.tooManyRequests())`, passport with
`failWithError: true`, `zValidator('json', schema, hook)` with a hook that throws an
`HttpError.validation()` when `result.success` is false.

For automatic `request_id` propagation without threading it through every call,
wire `requestIdProvider` to the `http-response-kit/context` AsyncLocalStorage
store (see `references/api.md`).

## RFC 9457 (application/problem+json)

If the user wants standards-compliant problem bodies, configure the kit - do not
build problem objects manually:

```typescript
export const { kit, express: expressErrors } = createApi({
  format: 'problem',
  problemTypeBase: 'https://errors.<company-domain>',
});
```

Its adapters then emit `application/problem+json` for every error; successes keep the
envelope. `metadata` is not part of that format: give data for the client as `extensions`,
and a type of its own as `type` with its `title`, on the error or in its catalog entry. For
one-off problem bodies use `kit.problem(err, { instance, requestId })` and set the content
type to `PROBLEM_CONTENT_TYPE`.

## Response shape (for reading/parsing code)

Success: `{ success: true, status_code, timestamp?, request_id?, data?, message?, metadata? }`
Error:   `{ success: false, status_code, error: { type, title, message, code?, details?, errors? }, retry_after?, ... }`
Problem: `{ type, title, status, detail, instance?, code?, errors?, request_id?, ...extensions }`
Keys are snake_case by default; a kit configured with `casing: 'camel'` emits
camelCase, except in a problem. Check the kit config before asserting key names in tests.
JSON Schemas / OpenAPI 3.1 components: `import { openApiComponents } from 'http-response-kit/schemas'`.

## Anti-patterns to fix on sight

| Found in code | Replace with |
|---|---|
| `res.status(500).json({ error: err.message })` | `throw`/`next(err)` + adapter, or `kit.error(err)` |
| `res.json({ success: true, data })` built by hand | `res.json(kit.ok(data))` |
| `HttpError.unauthorized('...', { headers })` | `new HttpError(401, { message, headers })`: the second argument is `metadata` |
| `expose: true` on a 5xx without a clear user-facing reason | remove it; log the error instead |
| `catch (e) { throw HttpError.internalServerError(e.message) }` | `throw HttpError.fromError(e)` |
| `err.statusCode = 404; throw err` | `throw HttpError.notFound(...)` |
| `HttpError` inside `data` or `metadata` | its `errorCode` or a message: `JSON.stringify(err)` shows the original text |
| Field errors concatenated into a message string | `HttpError.validation([...])` |
| `if (err.code === 'ECONNREFUSED') return 502...` | delete - `fromError` already maps system errors |
| `createResponseKit()` inside a handler | import the shared kit module |

## Going deeper

For the full API surface (all kit methods, HttpError options and factories,
KitConfig fields, pagination shapes), read `references/api.md` in this skill.
