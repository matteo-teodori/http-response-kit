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

## Maintenance

Once a month Dependabot opens one pull request for the npm packages and one for the actions.
Merge it when the checks are green. It needs no release: nothing of it is in the package.
Do not leave one open for 90 days, or Dependabot stops, security updates included.

## Releasing

1. Choose the version with [SUPPORT.md](SUPPORT.md) at hand: a changed status, member
   or type is not a patch.
2. Date the entry in `CHANGELOG.md`. It becomes the text of the GitHub release, where every
   line break shows and relative links do not work: one line for each paragraph, whole URLs.
3. Run `npm version --no-git-tag-version X.Y.Z`, push to `main` and wait for every workflow
   to be green.
4. Tag that commit and push only the tag: `git tag -a vX.Y.Z -m vX.Y.Z && git push origin vX.Y.Z`.
   Never `git push --tags`: every version tag it sends is published.

`release.yml` does the rest: it tests and packs, publishes that tarball to npm with
provenance, and creates the GitHub release. If it stops halfway, "Re-run failed jobs"
finishes it. If the code is wrong and npm does not have the version yet, delete the tag
(`git push origin :refs/tags/vX.Y.Z`), correct, and tag again.

To see beforehand what the package will contain: `npm run build && npm pack --dry-run`.
