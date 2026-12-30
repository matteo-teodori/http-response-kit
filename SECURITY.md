# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 2.x     | :white_check_mark: |
| 1.x     | :x:                |

## Reporting a Vulnerability

Please **do not** open a public issue for security vulnerabilities.

Report privately via [GitHub Security Advisories](https://github.com/matteo-teodori/http-response-kit/security/advisories/new).
You can expect an acknowledgement within 72 hours and a coordinated disclosure timeline.

## Security design of this library

- **5xx messages are never exposed to clients by default** (`expose: false`): internal error details (DB errors, connection strings, stack info) stay server-side.
- `metadata`, extensions and validation issues are omitted for non-exposable errors. The `metadataSanitizer` hook can also filter the first two, in both formats; it does not run on successes, nor on what a call adds to one response.
- `exposeServerErrors` lifts that for every 5xx, except errors with an explicit `expose: false` and system errors.
- **The status, text or headers of an upstream are never passed on.** An error that is not ours keeps its status only with proof that it was made for our client; in doubt it is a 500.
- Stack traces and cause chains, which contain the original message, are serialized **only** in development mode or on an explicit `includeStack: true`. The mode is read at run time, so a bundler cannot turn it on.
- Core response fields (`success`, `status_code`, ...) are protected from override via `additionalFields`, in both casings.
- A failing hook, header or value never replaces the answer, and never ends the process.

What it leaves to you:

- `errorCode`, `headers`, `instance` and what you add to a single response are always sent. So is the syscall code of a system error (`ECONNREFUSED`), unless you set `hideSystemErrorCodes: true`: do so where users choose the URLs that your server fetches.
- `HttpError.fromError(err, 4xx)` exposes the original text, and `JSON.stringify(err)` contains it, with the metadata.
- An error onto which your code copies the JSON of another service says what that service wrote, `expose` included. Wrap it: `new HttpError(502, { cause: err })`.
- On Fastify an `onSend` or `preSerialization` hook that always fails also fails on our answer: Fastify then writes the hook's own message.
