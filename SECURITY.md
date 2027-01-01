# Security Policy

## Supported Versions

Fixes are released in the newest 2.x. Older versions do not get them.

## Reporting a Vulnerability

Please **do not** open a public issue for security vulnerabilities.

Report privately via [GitHub Security Advisories](https://github.com/matteo-teodori/http-response-kit/security/advisories/new).
You can expect an acknowledgement within 72 hours and a coordinated disclosure timeline.

## Security design of this library

- **5xx messages are never exposed to clients by default** (`expose: false`): internal error details (DB errors, connection strings, stack info) stay server-side.
- `metadata`, extensions and validation issues are omitted for non-exposable errors. The `metadataSanitizer` hook can also filter the first two, in both formats; it does not run on successes, nor on what a call adds to one response.
- `exposeServerErrors` lifts that for every 5xx, except errors with an explicit `expose: false` and system errors.
- **The status, text or headers of an upstream are not passed on.** An error that is not ours keeps its status only with proof that it was made for our client; in doubt it is a 500. The text of a failed system call stays hidden even then: it names paths and addresses.
- Stack traces and cause chains, which contain the original message, are serialized **only** in development mode or on an explicit `includeStack: true`. The mode is read at run time, so a bundler cannot turn it on.
- Core response fields (`success`, `status_code`, ...) are protected from override via `additionalFields`, in both casings.
- A failing hook, header or value does not replace the answer of the error handler, and does not end the process. What an error handler cannot reach is in the next list.

What it leaves to you:

- `errorCode`, `headers`, `instance`, the `type` of a problem with its `title`, and what you add to a single response are sent also when the text is hidden. So is the syscall code of a system error (`ECONNREFUSED`), unless you set `hideSystemErrorCodes: true`: do so where users choose the URLs that your server fetches.
- `HttpError.fromError(err, 4xx)` exposes the original text, and `JSON.stringify(err)` contains it, with the metadata.
- What you write on a 4xx is public, its `metadata` included.
- A header that Node refuses in an answer that is not an error, or that a hook or a middleware adds after the error handler: one with a `Ł`, or in HTTP/2 the `Keep-Alive` of another service. It costs the answer, and can end the process, for instance on Hono in HTTP/2, on Koa there when the body is a stream, and on Fastify where an `onSend` or `preSerialization` hook calls back later, such as that of a session, or, before 5.11, is `async`. So can a trailer. On Koa in HTTP/2 two values for a header that may be there once, such as `Content-Language`, also cost the answer of the error handler. Check what you write there.
- On Fastify, a method of `reply.raw` that you have wrapped, such as `end()`. Leave your wrapper there, and let it call through: if a hook takes it off in `onSend`, our answer is lost when another hook fails, and the client can get the text of that failure.
- An error onto which your code, or an SDK such as that of AWS, copies the JSON of another service says what that service wrote, `expose` included. Wrap it: `new HttpError(502, { cause: err })`.
