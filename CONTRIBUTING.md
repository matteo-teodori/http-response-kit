# Contributing to http-response-kit

Thanks for your interest in contributing!

## Development setup

```bash
git clone https://github.com/matteo-teodori/http-response-kit.git
cd http-response-kit
npm ci
npm run ci   # types, lint, tests, build, and the tests of the built package
```

Use the active LTS of Node, or a newer one: the tools need it. The library itself runs on
every version in `engines`.

## Guidelines

- **Zero runtime dependencies** is a hard constraint of this project. Framework adapters must use structural typing only.
- `express4`, `koa2` and `hono4` are the older majors that the adapters support, `typescript5` the oldest TypeScript that [SUPPORT.md](SUPPORT.md) promises. Dependabot does not update such aliases: a job of CI tries the newest version of the first three. `typescript5` never moves.
- Public API changes require tests and a CHANGELOG entry, and must respect [SemVer](https://semver.org/).
- Security-sensitive behavior (message exposure, stack traces, metadata) must be **safe by default**; anything that widens exposure must be opt-in.
- Keep the standard envelope and the RFC 9457 output consistent with the documented schemas in `src/schemas`, the specification and its vectors.
- The README, the skill and the TSDoc say the same things. Their TypeScript blocks are compiled by the tests.
- One logical change per pull request. Describe **why**, not only what. CI must be green.

## Maintenance

Once a month Dependabot opens one pull request for the npm packages and one for the actions.
Merge it when the checks are green. It needs no release: nothing of it is in the package.
If only "Latest Node, Express 4, Koa 2 and Hono 4" is red, the cause is not in the pull request:
one of those four has a new version that the library, or its tests, do not get along with.
Do not leave one open for 90 days, or Dependabot stops, security updates included.

## Releasing

1. Choose the version with [SUPPORT.md](SUPPORT.md) at hand: a changed status, member
   or type is not a patch.
2. Date the entry in `CHANGELOG.md`. It becomes the text of the GitHub release, where every
   line break shows and relative links do not work: one line for each paragraph, whole URLs.
3. Run `npm version --no-git-tag-version X.Y.Z`, commit, push to `main` and wait for every
   workflow to be green.
4. Tag that commit and push only the tag: `git tag -a vX.Y.Z -m vX.Y.Z && git push origin vX.Y.Z`.
   Never `git push --tags`: every version tag it sends is published.

`release.yml` does the rest: it tests and packs, publishes that tarball to npm with
provenance, and creates the GitHub release. If it stops halfway, "Re-run failed jobs"
finishes it. If the code is wrong and npm does not have the version yet, delete the tag, there
and here (`git push origin :refs/tags/vX.Y.Z && git tag -d vX.Y.Z`), correct, push to `main`,
and tag again when it is green.

To see beforehand what the package will contain: `npm run build && npm pack --dry-run`.
