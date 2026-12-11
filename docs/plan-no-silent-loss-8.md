# No silent loss, phase 8: day-to-day friction

Phase 8 of `docs/plan-no-silent-loss.md`, gaps N, O and P, plus Q found while planning it. Branch
`engine/no-silent-loss-8`. Found on work #1 on 2026-12-11: `mksync status` failed outside the clone, `mksync diff`
named a file but not its change, so a `git diff --no-index` and a hand script did what mksync should have, and
`mksync update` ran a long time without a word.

The yardstick for every decision below: mksync is an installed program that a junior developer uses from any folder.
Its output says in plain words what changed, where, and what each next command does.

## Decided (2026-12-11)

1. **mksync knows its clone (N).** The clone is mksync's own data, as chezmoi's source folder is. `pull`, `push` and
   `setup`, run inside a clone, write its absolute path to `<state>/clone` first (one place in `src/main.ts`, whatever
   the run's outcome). That file is never synced. A command looks for the repo in the working
   folder and its parents first, as today, so a developer inside another clone still uses that one. When none is found
   there, it uses the clone `<state>/clone` names, if that folder still holds a config. The error then names what to
   do: `ERROR: mksync doesn't know where your SyncSettings clone is yet. Run mksync from the clone once (cd <folder>),
   or install again.` and, for a recorded folder that is gone, `ERROR: the SyncSettings clone at <path> is gone. Run
   mksync from the clone's new folder once, or install again.` Both exit 1. `update` and `statusline` are unchanged.
   `status` shows `Repo : <path>  (this folder, not mksync's clone <recorded>)` when the two differ. A fixed default
   folder (`~/SyncSettings`) is left out: work #1's clone lives elsewhere.
2. **`mksync diff` is written for people (O).** Only the `mksync diff` command changes; the internal `export --diff`
   that pull, push, setup and status read keeps its form, so their output doesn't change. Each changed file prints
   under a plain heading by label (`Changed in the repo, not on this machine yet`, `Changed on this machine, not in
   the repo yet`, `Changed on both sides; you decide`, `Different from the repo; no sync recorded here yet`), named by
   its local path (`~/.gitconfig`), with its changed lines in the sanitized form (the conflict block's rules) and, for
   a layered file, the layer above each body. `What you can do` lists only the commands that apply, with the file's
   local path when one file is covered; a pull-only machine is never told to push. The wording is the contract's
   ([`mksync diff` for people](sync-contract.md#mksync-diff-for-people)). Showing a JSON change as `key: old → new`
   instead of lines is left for later: the unified diff of the sanitized file already names the key.
3. **Status reviews before it pushes (Q).** When this machine changed files (`OUT`), `Next:` reads `mksync diff to
   review, then mksync push.`; on a pull-only machine `mksync diff to review, then mksync pull --force to take the
   repo's version (each keeps a .bak).` Every other `Next:` is unchanged.
4. **`update` says what it is doing (P).** At a terminal, each step prints a line on stderr when it ends, with its
   time: `  Latest release: v1.14.0 (0.4s)`, `  Downloaded mksync-windows-x64.exe, 113.4 MB (12.1s)`, `  Checksum
   OK (0.3s)`, `  Replaced <program> (0.1s)`. Not at a terminal, nothing extra prints, so scripts and tests see
   today's output. After `mksync updated: <old> -> <new>.` a second stdout line names the release notes:
   `What's new: <release URL>/tag/<new>`. Making the download faster waits for these timings.

## Step 1: Contract and shared cases `[inline: contract wording and expectations]`

`docs/sync-contract.md`: "Front door" (the repo lookup, status's `Next:` and `Repo` lines, the `mksync diff` row),
"Diff" (the human form, beside the internal one), "Update" (the progress lines and `What's new:`). Shared cases,
`expect/` written from the contract:

- `front-clone-recorded`: a pull records `<state>/clone`; `status` from the home folder finds it (the runners'
  new `"cwd": "home"`).
- `front-clone-unknown` and `front-clone-gone`: the two errors.
- `front-diff-out` and `diff-front-in` in the new form, and the `mksync diff` run in `push-guard-in`,
  `push-guard-in-import`, `push-guard-in-layer` and `push-force-both`; new `front-diff-layers-both` and
  `front-diff-pull-only`.
- `status-differs-out` changed, `status-differs-out-pull-only` new.

## Step 2: mksync knows its clone (Decided 1)

`src/adapters/snapshot.ts` (or a new `src/adapters/clone.ts`): read and check `<state>/clone`. `src/main.ts`: work
out the OS, home and state before the repo; the lookup order and the two errors. `pull`, `push` and `setup` write `<state>/clone` first. `status`'s `Repo` note.
Unit tests, then the step 1 cases.

## Step 3: Status reviews before it pushes (Decided 3)

`src/core/front/status.ts`'s `differNext`. Unit tests, then the step 1 cases.

## Step 4: `update` says what it is doing (Decided 4)

`src/app/update.ts`: a progress callback timed by the caller, printed by `src/main.ts` only when stderr is a
terminal; the `What's new:` line. Unit tests only: a shared case would replace the case's own program, and no case
runs `update` today.

## Step 5: `mksync diff` for people (Decided 2)

`src/core/plan/diff-view.ts` (new, pure): groups, local paths, layer lines and the `What you can do` block from the
diff's labels and bodies. `src/app/diff.ts`: bodies for every label, both directions, reusing `conflictLines`'
rules. `src/main.ts`: `mksync diff` prints the view; `export --diff` is unchanged. Unit tests, then the step 1 cases.

## Step 6: Review and the full suite

`ts-code-reviewer` on the branch, `cli-auditor` on the new output; fixes; `tests/all.sh` here (Windows) and the
Windows parity runner.

## Step 7: Docs

`README.md`, `docs/daily-workflow.md`, `docs/pull-push-modes.md`, `docs/restore.md` (the new diff and running from
any folder), the design's Open item "The working folder after install" settled, `CHANGELOG.md` Unreleased, and
phase 8 marked **Done** in `docs/plan-no-silent-loss.md`.
