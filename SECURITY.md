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
- A failing hook, header or value never replaces the answer, and never ends the process. Two cases are left, both on Fastify:
  - Where an `onSend` or `preSerialization` hook calls back later, such as that of a session, an answer that cannot be sent, for a header that Node refuses for instance, ends the process. So does a trailer that Node refuses. That is Fastify's own, and no error handler sees it.
  - A hook that puts back in `onSend` a method of `reply.raw` that it had wrapped before, such as `end()`, takes our answer away when another hook fails, and the client can get the text of that failure. Leave the wrapper there, and let it call through.

What it leaves to you:

- `errorCode`, `headers`, `instance`, the `type` of a problem with its `title`, and what you add to a single response are always sent. So is the syscall code of a system error (`ECONNREFUSED`), unless you set `hideSystemErrorCodes: true`: do so where users choose the URLs that your server fetches.
- `HttpError.fromError(err, 4xx)` exposes the original text, and `JSON.stringify(err)` contains it, with the metadata.
- What you write on a 4xx is public, its `metadata` included.
- An error onto which your code, or an SDK such as that of AWS, copies the JSON of another service says what that service wrote, `expose` included. Wrap it: `new HttpError(502, { cause: err })`.
