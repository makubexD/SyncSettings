---
paths:
  - "**/*.ts"
  - "**/*.tsx"
---

# Async (TypeScript)

## Async

- Independent operations run under `Promise.all`, not sequential `await`s or an `await` inside a `for` loop.
  `Promise.all` cancels nothing when one fails: share an `AbortSignal`.
- A long-running or I/O function accepts an `AbortSignal`. Deadlines use `AbortSignal.timeout(ms)`
  (`AbortSignal.any([...])` to combine).
