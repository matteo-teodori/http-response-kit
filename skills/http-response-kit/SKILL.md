---
name: http-response-kit
description: Project conventions for the http-response-kit library (standardized API responses & errors in Node.js). Use this skill whenever you are writing or modifying code in a project that imports 'http-response-kit', or whenever the user asks to add endpoints, error handling, validation errors, domain error codes, RFC 9457 / problem+json output, or to standardize API responses in Express, Fastify, Koa or Hono - even if they don't name the library explicitly but it is present in package.json.
---

# http-response-kit - conventions for agents

This library standardizes every API response and error in the project. When it is
present, response shape is NOT a per-endpoint decision: everything goes through a
`ResponseKit` instance and `HttpError`. Hand-rolled `res.json({ error: ... })`
objects break the project contract.

## The five rules

1. **One kit per app.** Create the kit once in a dedicated module and import it
   everywhere. Never create kits inside request handlers.

   ```typescript
   // src/lib/api.ts (or similar - look for an existing one before creating it!)
   import { createResponseKit } from 'http-response-kit';
   export const api = createResponseKit();
   ```

   Do not set `isDevelopment` from `process.env.NODE_ENV`: the kit already reads it at
   run time, while a bundler can turn that expression into `true` in production.

2. **Never build response envelopes by hand.** Success = `api.ok(data)`,
   `api.created(data)`, `api.success({...})`, `api.paginated(...)`. Errors =
   `throw HttpError.*` and let the framework adapter (or a single error
   middleware) format the response with `api.error(err)`. The kit shapes the body
   only: for a success other than 200 set the HTTP status too, e.g.
   `res.status(201).json(api.created(data))`.

3. **Never leak 5xx internals - and don't fight the sanitizer.** 5xx messages are
   hidden from clients by default (`expose: false`); the full message stays on the
   error instance for logging. Do NOT add `expose: true` to a 5xx unless the
   message is genuinely meant for end users (e.g. a maintenance notice). Do NOT
   copy internal error text into `metadata` (metadata is also hidden on 5xx, but
   it signals confusion). System/socket errors (ECONNREFUSED, TLS and fetch
   failures, `AbortSignal.timeout()`...) are mapped to 502/503/504 automatically
   by `HttpError.fromError` - do not write manual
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
   `HttpError.validation([{ field, message, code? }])` (422). Never stuff field
   errors into a message string - clients rely on the `error.errors` array. Map the
   issues of a validator to that shape instead of passing them on.

## Wiring a framework (do this once, at app setup)

Each adapter handles: consistent body, error headers (Retry-After...),
`x-request-id` echo, RFC 9457 mode, and a log entry for unexpected errors when there
is no `onError`.

**Preferred: `createApi()`** — it binds the kit to every adapter, so success and
error output can never diverge in casing/format (a common bug when the kit is
configured but not passed to the adapter):

```typescript
// src/lib/api.ts
import { createApi } from 'http-response-kit';
export const { kit, express, fastify, koa, hono } = createApi({ /* format, casing, ... */ });

// Express - register AFTER all routes
app.use(express.notFoundHandler());
app.use(express.errorHandler({ onError: (err, id) => logger.error({ err, requestId: id }) }));

// Fastify (schema-validation failures -> 422 with structured issues; validationStatus: 400 to override)
// Give the same handler to the constructor too: Fastify({ frameworkErrors: onError })
const onError = fastify.errorHandler();
fastifyApp.setErrorHandler(onError);
fastifyApp.setNotFoundHandler(fastify.notFoundHandler());

// Koa - register both FIRST, in this order
koaApp.use(koa.errorHandler());
koaApp.use(koa.notFoundHandler());

// Hono
honoApp.onError(hono.errorHandler());
honoApp.notFound(hono.notFoundHandler());
```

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
the JSON of another service onto an Error.

For automatic `request_id` propagation without threading it through every call,
wire `requestIdProvider` to the `http-response-kit/context` AsyncLocalStorage
store (see README).

## RFC 9457 (application/problem+json)

If the user wants standards-compliant problem bodies, configure the kit - do not
build problem objects manually:

```typescript
export const api = createResponseKit({
  format: 'problem',
  problemTypeBase: 'https://errors.<company-domain>',
});
```

Adapters then emit `application/problem+json` automatically. `metadata` is not part of
that format: give data for the client as `extensions`, and a type of its own as `type` with its `title`,
on the error or in its catalog entry. For one-off problem bodies use
`api.problem(err, { instance, requestId })` and set the content type to
`PROBLEM_CONTENT_TYPE`.

## Response shape (for reading/parsing code)

Success: `{ success: true, status_code, timestamp?, request_id?, data?, message?, metadata? }`
Error:   `{ success: false, status_code, error: { type, title, message, code?, details?, errors? }, retry_after?, ... }`
Keys are snake_case by default; a kit configured with `casing: 'camel'` emits
camelCase. Check the kit config before asserting key names in tests.
JSON Schemas / OpenAPI 3.1 components: `import { openApiComponents } from 'http-response-kit/schemas'`.

## Anti-patterns to fix on sight

| Found in code | Replace with |
|---|---|
| `res.status(500).json({ error: err.message })` | `throw`/`next(err)` + adapter, or `api.error(err)` |
| `res.json({ success: true, data })` built by hand | `res.json(api.ok(data))` |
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
