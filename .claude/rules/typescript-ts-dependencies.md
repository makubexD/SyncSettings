---
paths:
  - "**/package.json"
---

# Dependencies (TypeScript)

## Lockfile

Commit `package-lock.json` (or the project's lock file) and use `npm ci` in CI. Never hand-edit the
lockfile. To pin a transitive dependency, use `overrides` in `package.json`:

```json
{
  "overrides": {
    "vulnerable-transitive-dep": ">=2.1.0"
  }
}
```

See `ts-npm` for the full lockfile + security workflow. Optional peer deps go in `peerDependencies` or
`optionalDependencies`.

## Prefer Node Built-Ins

For files, paths, streams, URLs and assertions use the built-ins (`node:fs`, `node:path`,
`node:stream`, `URL`, `node:assert`) rather than a package. If a built-in covers ≥ 80% of the use
case, prefer it.

## Vet Before Adding

After adding a package, run `npm audit` and check the advisory database. Confirm the `exports` map
supports your module system, and preview what else it pulls in with `npm install <pkg> --dry-run`.
See `/ts-add-package` to run the vet-and-wire flow interactively.

## Dependency Updates

Automated update PRs (Dependabot, Renovate) that run the full test suite are the lowest-friction path.
Never merge a dependency update without running the project's full quality gate — discover it from
`package.json` scripts (`check`/`validate`/`ci`), or fall back to type-check + lint + `scripts.test`
(whatever runner that resolves to; never assume Vitest specifically). A major-version bump is a
code-change opportunity, not just a version bump — read the migration guide before merging.
