---
paths:
  - "**/tsconfig*.json"
  - "**/package.json"
  - "**/eslint.config.*"
  - "**/*.code-workspace"
---

# Project Layout (TypeScript)

## One Concern Per File

Each file exports one primary type, class, or logical unit. The filename reflects the primary export.
When a file starts serving two unrelated purposes, split it.

## `tsconfig` as the Strictness Control Plane

Every project should have a `tsconfig.json` (or extend a root `tsconfig.base.json`) with at minimum:

```json
{
  "compilerOptions": {
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "exactOptionalPropertyTypes": true,
    "verbatimModuleSyntax": true,
    "isolatedModules": true,
    "moduleResolution": "bundler",
    "target": "ES2022",
    "module": "ESNext",
    "outDir": "dist",
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true
  }
}
```

In a monorepo, put shared compiler options in a root `tsconfig.base.json` and extend it in each
package. Never silently disable a strict check without a documented reason in a comment.

## ESM / CJS and the `exports` Map

Set `"type": "module"` in `package.json` for new projects (ESM-first). For dual ESM/CJS packages, add
a `"require"` condition alongside `"import"` in the `exports` map. Validate resolution correctness
with `publint` and `@arethetypesright/cli` before publishing.

## Path Aliases

Keep the ESLint `import/resolver` settings in step with the `paths` in `tsconfig.json`. Inconsistency
between them causes builds that pass while linting or editor resolution fails.

## Workspaces and Project References

Enable TypeScript project references for incremental builds — each package's `tsconfig.json`
declares `references` to its workspace dependencies:

```json
{
  "references": [{ "path": "../core" }]
}
```

Use `tsc --build` (or `tsc -b`) for incremental compilation; it respects the reference graph and
only rebuilds changed packages.

## Build Tooling

- Bundlers: `tsup`, `esbuild` or `rollup` for libraries; `vite` for browser applications. Watch mode:
  `tsc --watch` or the bundler's.
- Never commit `dist/` or `build/` to version control — add them to `.gitignore`.
