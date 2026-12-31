# http-response-kit - API quick reference

## createResponseKit(config) / KitConfig

| Option | Default | Purpose |
|---|---|---|
| `isDevelopment` | `NODE_ENV === 'development'` | stack traces + cause chains in error bodies |
| `includeTimestamp` | `true` | ISO timestamp on every response |
| `format` | `'standard'` | what the adapters emit: `'problem'` = RFC 9457 bodies |
| `casing` | `'snake'` | `'camel'` converts envelope keys (statusCode, retryAfter...). The TypeScript types stay snake_case |
| `problemTypeBase` | - | base URI for problem `type` (`<base>/<error.type>`) |
| `exposeServerErrors` | `false` | expose 5xx messages (avoid in production); not those with an explicit `expose: false`, nor system errors |
| `hideSystemErrorCodes` | `false` | keep `ECONNREFUSED` & co. out of the answers |
| `maxValidationErrors` | `1000` | validation issues sent for one error; the last one counts the rest |
| `customMessages` | `{}` | per-status default messages, applied at serialization |
| `messageResolver` | - | `(err) => string \| undefined` - i18n/override hook. Sent as it is: check `err.expose` before using `err.message` |
| `metadataSanitizer` | - | strip PII/secrets from the metadata and extensions of errors, in both formats (not of successes). It gets a copy of what JSON shows: an ORM entity is a plain object, a date a string |
| `responseTransformer` | - | last-mile shape transformer. Return new objects: class instances (ORM entities, dates) are the application's own, not copies |
| `requestIdProvider` | - | `() => string \| undefined` fallback request id (e.g. AsyncLocalStorage) |
| `onHookError` | - | `(hook, err) => void` told when a hook or an adapter's `onError` fails, and when a header or a member had to be left out of an answer. Without it, what comes from an adapter goes to `console.error` |

`kit.configure(partial)` merges into the instance. `kit.getConfig()` returns a snapshot.
User hooks are synchronous and resilient: if one throws or returns something unusable, the kit falls back to defaults (never a 500) and calls `onHookError`.
`kit.error()` always returns the standard envelope; `kit.problem()` always returns RFC 9457. `format: 'problem'` only selects which one the adapters emit (it does not change `error()`'s shape).

## createApi(config)

`createApi(config)` returns `{ kit, express, fastify, koa, hono }` with every adapter
pre-bound to `kit` (impossible to misconfigure casing/format). Prefer it over importing
adapters separately. `BoundApi`/`BoundAdapterOptions` are exported types.

## Kit methods

- `success<T>({ data?, message?, statusCode?, metadata?, requestId? })`
- `ok / created / accepted / partialContent (data?, message?)`, `noContent()`, `notModified()`
- `error(unknown, { includeStack?, additionalFields?, requestId?, expose?, fallbackCode?, maxValidationErrors? })`
  (`fromError` is the same)
- `problem(unknown, { typeBase?, instance?, requestId?, extensions?, expose?, includeStack?, maxValidationErrors? })` -> RFC 9457 object
  (no `metadata`, `timestamp` or `retry_after`; `responseTransformer` does not run on it)
- `paginated(data[], { page, limit, total, totalPages? }, message?)`
- `paginatedCursor(data[], { nextCursor?, prevCursor?, limit?, total? }, message?)` - a null, absent or empty `nextCursor` is the last page
- Type guards (standalone exports): `isSuccessResponse(r)`, `isErrorResponse(r)`

## HttpError

Constructor: `new HttpError(status, options)` with options:
`message, metadata, cause, retryAfter, expose, errorCode, validationErrors, maxValidationErrors,
headers, instance, type, title, extensions`. The status is in `err.code`. `err.status` and `err.statusCode`
are for other libraries, and only there when the text may be sent.

- `retryAfter`: seconds (rounded up) or a `Date`; 429 and 503 default to 60, `null` sends no hint.
- `type` + `title` + `extensions`: RFC 9457 type (a URI, or a name joined to `problemTypeBase`), what it means
  in a few words, and members.
  `error()` shows `extensions` inside `metadata`.

- Factories for every 4xx/5xx, `(message?, metadata?)`: `HttpError.badRequest/unauthorized/forbidden/notFound/conflict/unprocessableEntity/internalServerError/badGateway/gatewayTimeout/...`.
  `tooManyRequests` and `serviceUnavailable` take `(message?, retryAfter?, metadata?)`. For any other option use the constructor.
- `metadata` is data for the client, sent when the error is exposed (every 4xx by default), and not part of a problem
- `HttpError.validation(issues[], message?, status = 422, options?)` - issues: `{ field, message, code? }`
- `HttpError.fromError(unknown, fallbackCode = 500)` - passthrough for HttpError; keeps the status
  of errors with a boolean `expose` (http-errors); maps system/socket errors (see below);
  otherwise wraps with `expose: fallback < 500`. A bare `status` is ignored: it can be an upstream's
- `HttpError.isHttpError(x)` (not `instanceof`: the ESM and the CommonJS build have a class each), `err.isClientError()`, `err.isServerError()`
- `err.expose` (4xx true / 5xx false by default), `err.safeMessage`
- `err.getHeaders()` -> `{ 'Retry-After': ... , ...custom headers }`
- `err.toProblemDetails({ typeBase?, instance?, requestId?, extensions?, expose?, includeStack?, maxValidationErrors? })`
- `err.getCauseChain()` -> `string[]` for logging
- `err.toJSON()` - for LOGGING ONLY: unsanitized message; no extensions, headers, `stack` or `cause` (log `err` itself for those)

## createErrorCatalog

```typescript
export const Errors = createErrorCatalog({
  // `status` is required; `message`, `expose`, `metadata`, `type`, `title` and `extensions` are optional
  OUT_OF_CREDIT: { status: 403, message: 'Not enough credit', type: 'out-of-credit', title: 'Out of credit' },
});
Errors.OUT_OF_CREDIT();                    // default message
Errors.OUT_OF_CREDIT('That costs 50.');    // custom message
Errors.OUT_OF_CREDIT(undefined, { extensions: { balance: 30 }, retryAfter: 30 });
```
The key becomes `errorCode` -> serialized as `error.code` / problem `code`. An impossible
status throws when the catalog is created.

## System error mapping (automatic in fromError)

`SystemErrorStatusMap` (exported, frozen): refused, reset or unreachable upstream, invalid
certificate -> 502; timeouts -> 504; EAI_AGAIN/ESERVFAIL/EMFILE/ENOBUFS/EADDRNOTAVAIL -> 503. Codes are
found through the `cause` chain (handles Node 18+ `fetch failed`). `AbortSignal.timeout()` is
reported as ETIMEDOUT, a failed TLS handshake or a malformed answer as EPROTO.
`mapSystemError(err)` is exported standalone.

## Adapters (subpath exports, zero deps)

Common options (`AdapterOptions`, exported from each): `{ kit?, requestIdHeader? ('x-request-id'),
onError?(err, requestId), includeStack?, problem?, validationStatus?, maxValidationErrors? }`
(`validationStatus`: `400 | 422`, default `422`, for framework schema-validation errors.)
Without `onError`, unexpected errors go to the framework's own log.

- `http-response-kit/express`: `errorHandler(opts)` (register last), `notFoundHandler(message?)`, `asyncHandler(fn)` (Express 4 async safety)
- `http-response-kit/fastify`: `fastifyErrorHandler(opts)` (for `setErrorHandler` and the `frameworkErrors` option), `fastifyNotFoundHandler(opts)`
- `http-response-kit/koa`: `koaErrorHandler(opts)` (register first), `koaNotFoundHandler()` (right after)
- `http-response-kit/hono`: `honoErrorHandler(opts)` (for `app.onError`), `honoNotFoundHandler(opts)` (for `app.notFound`)

## Schemas

`http-response-kit/schemas`: `successResponseSchema`, `errorResponseSchema`,
`problemDetailsSchema` (JSON Schema 2020-12, snake_case), `openApiComponents` (OpenAPI 3.1
`components` fragment). `schemas({ casing })` generates the set matching a kit's casing
(use `{ casing: 'camel' }` when the kit is camelCase: its output violates the snake_case schemas).
With Ajv: the `Ajv2020` class of `ajv/dist/2020.js` and `ajv-formats`; plain `Ajv` refuses them.
With the Zod type provider of Fastify: `z.fromJSONSchema(errorResponseSchema)`.

## Context

`http-response-kit/context`: `createRequestContext()` → `{ run(ctx, fn), get(), getRequestId() }`
(AsyncLocalStorage). Wire `getRequestId` into a kit's `requestIdProvider` for automatic
`request_id` on every success/error response:

```typescript
import { randomUUID } from 'node:crypto';
import { createRequestContext } from 'http-response-kit/context';

const ctx = createRequestContext();
export const { kit } = createApi({ requestIdProvider: () => ctx.getRequestId() });
// Express, before the routes. The library makes no id: without a header and a fallback there is none.
app.use((req, res, next) => ctx.run({ requestId: req.get('x-request-id') ?? randomUUID() }, next));
```
