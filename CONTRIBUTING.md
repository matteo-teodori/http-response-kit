# Contributing to http-response-kit

Thanks for your interest in contributing!

## Development setup

```bash
git clone https://github.com/matteo-teodori/http-response-kit.git
cd http-response-kit
npm install
```

Requires Node.js >= 20.19, the minimum of the tools (the library itself runs on any Node 20).

## Workflow

```bash
npm run typecheck   # TypeScript type checking
npm run lint        # ESLint
npm test            # Vitest suite
npm run build       # tsup build (all entry points)
npm run ci          # everything, same as CI
```

## Guidelines

- **Zero runtime dependencies** is a hard constraint of this project. Framework adapters must use structural typing only.
- Public API changes require tests and a CHANGELOG entry, and must respect [SemVer](https://semver.org/).
- Security-sensitive behavior (message exposure, stack traces, metadata) must be **safe by default**; anything that widens exposure must be opt-in.
- Keep the standard envelope and the RFC 9457 output consistent with the documented schemas in `src/schemas`.

## Commit / PR conventions

- One logical change per PR.
- Describe **why**, not only what.
- CI (typecheck, lint, tests, build, compiled-artifact tests on Node 20/22/24/26) must be green.

## Releasing (maintainers)

1. Choose the version with [SUPPORT.md](SUPPORT.md) at hand: a changed status, member
   or type is not a patch.
2. GitHub switches scheduled workflows off after 60 days without activity. If CodeQL or
   Scorecard are off, `gh workflow enable codeql.yml` (and `scorecard.yml`): the next push
   starts them.
3. Date the entry in `CHANGELOG.md`, run `npm version --no-git-tag-version X.Y.Z`, push
   to `main` and wait for every workflow to be green.
4. Tag that commit and push only the tag: `git tag -a vX.Y.Z -m vX.Y.Z && git push origin vX.Y.Z`.
   Never `git push --tags`: every version tag it sends is published.
5. `release.yml` tests, packs and publishes that tarball to npm with provenance. To see
   beforehand what it will contain: `npm run build && npm pack --dry-run`.
