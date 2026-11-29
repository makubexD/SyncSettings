# Private prep: the store in the push, pull's Enter, echoed arguments

Three gaps to close before the private switch (`docs/plan-work-machines.md`, step 13). Branch `engine/private-prep`.
The user chose, 2026-11-28: "commit the record with the push", and asked for every improvement that needs no input
from them. No release step: a release needs the user.

## The gaps

1. **A private push refuses the store.** Once the guard reads private, export writes the first backup
   (`machines/<name>.json`, `profiles/<profile>.json` and their layer folders) into the clone, and every later state
   write goes there too (contract "The repo store"). Commit's sync paths are `dotfiles/`, `sync-config.json` and
   `packages/` only, so the push stops with `Changes outside sync paths: ?? profiles/` (checked 2026-11-28 with a
   throwaway shared case on `dist/mksync`). The first push's public name (`alias`) is written into the repo record
   after the status read, so even with the folders allowed it would be left out of the commit and stop the next push
   (design "Push names its branch", "Decide before the private switch").
2. **Enter at pull's `[Y/n]` without a terminal** (design Open, phase 4 security review): a piped blank line applies.
3. **Echoed arguments keep control characters** (design Open, phase 4 security review): `Unknown option: <arg>`,
   `ERROR: unknown command <word>`, `ERROR: unknown <group> command <verb>` and the profile not-found lines print an
   escape sequence as typed.

## Decided

1. **The store is a sync path while private.** When the guard reads private, commit's sync paths also hold
   `machines/` and `profiles/`, each only when the folder exists (as `packages/`): the outside-paths check lets them
   through, the status list and commit message name them, and `git add` stages them. While public (or unknown) they
   stay outside, as today, and the guard's refusals are unchanged. Commit reads the guard once, before the
   outside-paths check, and keeps the contract's order of messages: an outside line still prints before a guard
   refusal.
2. **The checks skip the store's own JSON.** A record and a profile hold values by design once private, so the leak
   scan and the cached-value check run on `dotfiles/`, `sync-config.json`, `packages/` and the layer folders
   (`machines/<name>/…`, `profiles/<profile>/…`), not on `machines/*.json` and `profiles/*.json`.
3. **The public name goes in the same commit.** With a repo store, the record write that saves `alias` happens before
   the status list is read, so `machines/<name>.json` is in the list and the commit. With a state store nothing
   changes (the state folder isn't in the clone).
4. **Enter applies only at a terminal.** At pull's `[Y/n]` an empty answer is yes when stdin and stdout are a terminal;
   piped, an empty answer is no (`Nothing applied.`, exit 0), as end of input already is. `--yes` is unchanged.
   Draining typed-ahead input stays open: Bun has no `tcflush`.
5. **One escaper for echoed arguments.** An argument echoed in an error line shows each control or format character
   (the `CONTROL_CHARACTER` class in `src/core/answer.ts`) as `\u{<hex>}`, lowercase, no padding (ESC is `\u{1b}`).
   Everything else prints as typed. The profile-key shape check stays open (it changes what a profile may hold).

## Step 1: Contract and shared cases for the store in a private commit `[inline: contract wording and expectations, DeepSeek balance out]`

Files: `docs/sync-contract.md` ("Changes outside the sync paths", "Leak scan", "Cached values", "The repo store"),
`tests/parity/cases/commit-private-store/`, `tests/parity/cases/commit-public-store-outside/`,
`tests/parity/cases/commit-private-alias/` (new).

Contract first (Decided 1 to 3). Cases from `commit-gh-owner-active`'s shape (`"git": "remote"`, `stubs: ["gh"]`, no
`originUrl`), env `MKSYNC_VISIBILITY` as named, a pointer record in `state/machine.json` and the record in `unsent/`
or `repo/`, redacted values only.

- `commit-private-store`: private; `unsent/` holds `machines/wk1-laptop.json` (with `alias`), `profiles/work-1.json`
  (a `<YOUR_EMAIL>` value `jane@work1.example.com`) and `profiles/work-1/parity/a.conf`, plus a changed dotfile. One
  `commit` → exit 0, `Changed files:` lists the dotfile, `?? machines/` and `?? profiles/`; `gh.log` has the
  `pr create` call. The value in the profile JSON is not a leak-scan or cached-value hit.
- `commit-public-store-outside`: the same files, no `MKSYNC_VISIBILITY` → exit 1, `Changes outside sync paths:` with
  `?? machines/` and `?? profiles/`, as today.
- `commit-private-alias`: private, the record in the repo (committed) without `alias`, one `commit --yes` with a
  dotfile change → exit 0, `Saved public name: <suggestion>` and ` M machines/wk1-laptop.json` in `Changed files:`;
  `expect/repo/machines/wk1-laptop.json` holds the alias.

Before step 2 the private cases fail (the outside line) and the public one passes.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync commit-`.

## Step 2: Commit stages the store while private `[inline: DeepSeek balance out, user asked for Claude models]`

Files: `src/app/commit.ts`, `src/core/plan/commit.ts`, `src/core/plan/commit.test.ts`, `src/app/commit.test.ts`.

- `outsidePaths(porcelain, hasPackages)` takes the set of sync roots instead (`readonly string[]`), so `machines` and
  `profiles` can join it; `isSyncPath` checks against it.
- `executeCommit`: run `exportGuard` first; `syncPaths` adds `machines` and `profiles` (existing folders only) when
  its visibility is private; report outside lines, then the guard's `undefined` and refusals, in today's order.
- Leak scan and `changedSyncPaths` for the cached-value check get the scan paths: the sync paths with the two store
  roots replaced by their layer folders that exist (`machines/<name>/`, `profiles/<profile>/` for every folder there).
- Move `resolveMachineAlias` before the second `statusPorcelain` (the one that lists the changes), so a repo-store
  alias write is listed and staged. The "nothing to commit" exit still comes before any alias question: check the
  list first, ask, then read the list again only when the alias was written to a repo store.
- Unit cases: `outsidePaths` with roots `dotfiles, sync-config.json, machines, profiles` passes `?? machines/` and
  refuses `?? notes.txt`; without the store roots it refuses `?? profiles/`.

Test: `bun test src/core/plan/commit.test.ts src/app/commit.test.ts && bun run lint && bun run build &&
tests/parity/run.sh --engine dist/mksync commit-`; the step 1 cases pass, every other `commit-` and `push-` case
still does.

## Step 3: Pull's Enter at a terminal only `[inline: DeepSeek balance out, user asked for Claude models]`

Files: `docs/sync-contract.md` (pull's question), `src/app/pull.ts`, `src/app/pull.test.ts`,
`tests/parity/cases/pull-default-yes/` (expectation changes), `src/main.ts` if the terminal flag is wired there.

- Contract: the `[Y/n]` paragraph gets Decided 4.
- `PullDeps` (or the pull input) gains `terminal: boolean`, set from `process.stdin.isTTY && process.stdout.isTTY`
  where pull is wired; `APPLY_ANSWERS.empty` is `terminal`.
- `pull-default-yes`: piped `"\n"` → `Nothing applied.`, exit 0, home unchanged; its description says why.
  `pull-force-enter-no`, `pull-no-sync-point-enter` and `pull-eof-no` still pass unchanged.
- Unit cases: terminal and an empty answer → applied; no terminal and an empty answer → `Nothing applied.`; no
  terminal and `y` → applied.

Test: `bun test src/app/pull.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync pull`.

## Step 4: Escape echoed arguments `[inline: DeepSeek balance out, user asked for Claude models]`

Files: `src/core/answer.ts`, `src/core/answer.test.ts`, `src/cli/parse.ts`, `src/app/setting.ts`, `src/app/retire.ts`,
`docs/sync-contract.md` ("Front door" errors), `tests/parity/cases/unknown-option-escaped/` (new).

- `answer.ts` exports `escapeControl(text)`: each `CONTROL_CHARACTER` match becomes `\u{<hex>}` (Decided 5).
- `parse.ts`: `Unknown option: `, `unknown command`, `unknown <group> command` lines echo `escapeControl(arg)`.
  The profile not-found lines (`setting.ts`, `retire.ts`) escape the name in the message and the path.
- Unit cases: `"a\u001b[31mb"` → `"a\\u{1b}[31mb"`; `"plain-name"` unchanged; `"‮"` → `"\\u{202e}"`.
- Shared case `unknown-option-escaped`: `args` `["status", "--x\u001b[2J"]`, `stderr: true` → exit 2,
  `Unknown option: --x\u{1b}[2J`.

Test: `bun test src/core/answer.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync
unknown`.

## Step 5: Docs `[inline: contract and design wording]`

Files: `docs/design-layers.md`, `CHANGELOG.md`, `docs/sync-contract.md`.

- Design: "Push names its branch" records Decided 1 to 3 as done; "Enter at pull's `[Y/n]`" and "Echoed arguments"
  move out of Open as decided (date, this plan), each leaving its open half (draining input; the profile-key check).
- `CHANGELOG.md` `Unreleased`: a private push commits the record, its profile and their layers; pull's Enter applies
  only at a terminal; echoed arguments show control characters escaped.
- Contract: read the changed sections once more against the code.

Test: `tests/all.sh` (the full suite, once, after review fixes).
