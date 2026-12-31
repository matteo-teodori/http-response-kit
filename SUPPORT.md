# Support & API stability policy

`http-response-kit` is meant to be adopted as a long-lived standard. This
document states what stability you can rely on.

The library is complete. It gets a release when a new version of Node or of a framework
needs one, and for security. A long silence means that nothing was needed.

## Semantic Versioning

The package follows [Semantic Versioning 2.0.0](https://semver.org/). Given a
version `MAJOR.MINOR.PATCH`:

- **PATCH** — bug fixes only; no observable contract change. The one exception is
  a security fix, which may hide what a response was leaking.
- **MINOR** — new functionality, and corrections. Code that follows the documentation
  keeps working, but an answer that was wrong may become right: the changelog names
  every status, member and header that changes.
- **MAJOR** — any other breaking change to the public API or the wire format.

The **public API** is everything exported from `http-response-kit` and its
documented subpaths (`/express`, `/fastify`, `/koa`, `/hono`, `/schemas`,
`/context`). Internal modules and anything marked `@internal` are not part of
the contract.

The **wire format** (the JSON shapes of success/error/problem responses) is
additionally governed by the language-agnostic [specification](spec/SPEC.md),
which carries its own version and names each requirement that a version changes.

## Stability commitments

- **No unnecessary breaking changes.** Breaking changes are a last resort, not a
  convenience.
- **Deprecation before removal.** A feature is deprecated (in code via JSDoc
  `@deprecated`, in the CHANGELOG, and in a minor release) for **at least one
  minor release and 6 months** before it can be removed in a major.
- **Migration guides.** Every major ships with a migration guide in the CHANGELOG.
- **Security fixes** go into the latest minor of the current major, and only there: an
  application held on an older one (`~2.1.0`) does not get them.

## Supported runtimes

- **Node.js:** the versions listed in `engines` (currently `>= 20`). CI runs every LTS
  line from the oldest supported one to the active one, and the newest version. Dropping
  a Node major is a breaking change. **Node 20** reached end-of-life on 2026-04-30 and is
  deprecated as of 2.2.0: every 2.x runs on it, and is tested on it for as long as that
  is possible. Our tools no longer run there, so what is tested is the package that a
  newer Node has built: every conformance vector, and a real server for each framework
  that still supports it.
- **Frameworks:** the adapters are tested against Express 4 and 5, Fastify 5, Koa 2
  and 3, Hono 4 (from 4.8) and 5.
- **TypeScript:** 5.0 and later read the published declarations, in every module
  resolution mode. CI compiles an application with 5.0 and with the current version.
  Before 5.4, one that writes declarations of its own has to name the types that it
  exports, as in `export const kit: ResponseKit = createResponseKit()`.

## What a 3.0 would change

No 3.0 is planned. If a reason for one ever comes, these changes wait for it:

- The syscall code of a hidden error is not sent (`hideSystemErrorCodes` becomes `true`).
- 429 and 503 send no `Retry-After` unless you give one. Today they say 60 seconds.
- `HttpError.fromError(err, 4xx)` hides the text of an unknown error.
- `err.toJSON()` gives the view that is safe for clients.
- 413 and 422 take their RFC 9110 names, Content Too Large and Unprocessable Content.
- `success()` refuses statuses that are not successes.
- Node 20 and `ErrorResponseConfig.instance` are removed.

## Reporting issues

- **Bugs:** open a GitHub issue.
- **Security vulnerabilities:** follow [SECURITY.md](SECURITY.md), and do not open a
  public issue.
