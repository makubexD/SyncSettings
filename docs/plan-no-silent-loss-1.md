# No silent loss, phase 1: never overwrite unseen local changes

Phase 1 of `docs/plan-no-silent-loss.md`, gaps A to E. Branch `engine/no-silent-loss-1`. It settles the design's
"The repo's history as a sync point" (Open, "Found by work #2's lost settings"). The release and the work-machine
runs come after the finish ("After the finish").

The DeepSeek balance is out, so the code steps run inline with Claude. Steps 2 to 9 need Bun 1.4.4: work #2 has
1.3.14, which refuses the frozen lockfile, so they run on the personal Linux machine (as `CLAUDE.md` says) or after
the user updates Bun here.

## Decided (2026-12-10)

1. **The repo's history stands in for a missing sync point.** With no usable `last-sync`, the diff no longer labels
   every differing file `?`. For each file it would label `?`, it reads the commits on `theirs` that touched that
   entry's layer files, newest first, at most `HISTORY_LIMIT` (50) of them, and plans the diff once more with each
   commit as `base`, as a sync point would. The first commit where `mine` equals `base` decides the file's label:
   `IN` when `theirs` differs from that commit, none when it doesn't. A file that equals no commit keeps `?`: it holds
   changes no repo version has. The commits are read with today's `sync-config.json`; a version stored under an older
   path matches nothing, which errs toward keeping the file. The private layers are added to each commit as they are
   to a sync point's tree.
2. **A `?` file blocks a pull as an `OUT` file does.** With no sync point, pull runs the diff (with the history of
   Decided 1) instead of asking `Apply these changes? [y/N]`. `IN` lines never block, so a pull whose files all
   match a past version asks the normal `[Y/n]`, and `--yes` applies it. Any `?` line prints, then a
   [conflict block](sync-contract.md#conflict-block) per `?` file (repo side `theirs`, this machine's side `mine`),
   then `ERROR: <n> file(s) hold changes no repo version has, and a pull would overwrite them.` and
   `Run mksync push first, or mksync pull --force to overwrite them (each keeps a .bak).`, exit 1. `--force` is
   unchanged: no diff, `[y/N]`.
3. **Push asks only about `?` files.** With no sync point, push's first-sync picker runs on the files the history
   leaves `?`. A file the history labels `IN` is left alone, as with a sync point; a file it labels none needs nothing.
   `--yes` follows the same rule (step 1): it sends the `?` files only, and its warning reads `… so this sends every
   file no repo version matches.`
4. **No sync point is recorded from the history.** The pull or push that follows records one as today. (YAGNI: one
   rule for writing `last-sync`.)
5. **Setup never suggests replacing this machine's changes.** Setup's diff runs without a sync point too, with the
   history. When a file is `OUT`, `BOTH` or `?`, question 4 suggests `2) keep mine, push them first` in push mode and
   `3) don't touch my files now` in pull-only mode; `1) back up and replace` is suggested only when no file holds
   this machine's changes. The guard before setup's confirm covers `?` files as it covers `OUT` and `BOTH`: with
   `--existing backup` it shows them and asks `[y/N]`, and `--yes` stops with exit 1.
6. **An overwrite of this machine's changes says what it drops.** When an import overwrites a file the diff labels
   `OUT`, `BOTH` or `?` (only `pull --force`, setup's `backup` after its `[y/N]`, or the picker's `r` can), its
   `UPDATED` line is followed by `  dropped <n> line(s) only this machine had; <file>.bak keeps them`. The count is
   the lines of the old local file not in the new one (the `changedLines` LCS). The lines themselves aren't printed:
   they can hold values, and the conflict block already showed them where the guard stopped.
7. **Such a run's dated backups are kept.** A run that overwrote a file of Decided 6 puts its dated copies in
   `backups/kept-<run>/` instead of `backups/<run>/`. Pruning keeps the newest 20 `<run>` folders and never removes
   a `kept-` folder. The summary's `Backups : <folder>` names it as usual.
8. **The incident replays as a shared case.** A machine with a `.gitconfig` holding two aliases the repo never had,
   no sync point: setup's question 4 suggests `2`, `setup --yes --existing backup` stops, pull stops with the alias
   lines in the conflict block, and `pull --force` overwrites with the `dropped` line and a `kept-` folder.

## Open (for `docs/design-layers.md`)

- `mksync status` with no sync point keeps its plain machine line; the history could give it the diff summary too.
- `HISTORY_LIMIT` (50) is a guess: step 3 measured this repo's real walk (at most 9 commits, +143 to 220 ms on
  Windows, `docs/performance.md`), not a 50-commit one. A repo with a longer history per file costs about 15 to 25 ms
  more per commit read.
- A file that moved between layer paths (config v1 to v2) matches no past version and stays `?`.
- A `dir` entry's folder has no history: `readTreesAt` leaves a folder out, so a `dir` entry stays `?`.
- Found in step 5: setup's diff runs before the value questions, so a file with a placeholder nothing fills yet
  (`.gitconfig`'s `<YOUR_NAME>`) makes the diff fail on a fresh machine. The failed-diff rule still keeps `1` from
  being suggested and guards `backup`, but the differ line can't say which files are `?`. Asking values before the
  diff would fix it.
- Found in step 7: `mksync import --force` run on its own overwrites without a diff, so it prints no `dropped` line and
  keeps plain run folders. Pull, setup and the picker cover the daily paths; running the diff in `import` too would
  close it, at the diff's cost on every import.
- Found in step 8: a dconf overwrite prints no `dropped` line; a count of the keys the load replaces would give one.
- Found in step 8: setup's bootstrap (`--bootstrap`, Ubuntu) runs question 4's import inside `bootstrap/linux.sh`,
  which doesn't get setup's `machineChanges`, so that import prints no `dropped` line and keeps plain run folders.
- Found in step 9 (review), left for later:
  - After a failed diff every `UPDATED` file gets the `dropped` line ("only this machine had"), also files the repo
    changed and this machine never touched; a wording for "can't tell" would say what is known.
  - A machine whose diff keeps failing makes a `kept-` folder on every forced pull, never removed; a cap for the
    "can't tell" folders, or a `mksync` command that clears them, would bound it.
  - `HISTORY_LIMIT` counts the commits of every `?` file together, so a file that changes often can use up the 50 and
    leave a rarely changed one `?` (safe: pull refuses it). One walk per file would fix it.
  - The first-match rule of the history walk is split: `labelFromHistory` (core) picks the first matching candidate,
    but `withHistory` (app) feeds it one commit at a time and keeps its own `settled` map. One owner, either side.
  - The guard reads the labels back out of the printed diff with patterns (`guard.ts`, from before this phase), though
    `Result.diff` carries them as data.
  - A `localPath` with control characters reaches the terminal unescaped in `UPDATED … backup saved as <name>` (from
    before this phase) and now in the `dropped` line too; `conflict.ts`'s escaping would cover both.
  - The history read's git calls have no timeout.
  - The `dropped` count is an LCS, O(n·m) per forced overwrite, like `changedLines`.
  - A run names its folder `kept-` when it plans such an overwrite, even if that write then fails.
  - Test gaps: a dconf `pull --force` case with its `kept-` folder; `withHistory` with two `?` groups where one
    settles; a match on a commit that deleted the path.
- For step 10: `docs/restore.md` (line 51) still says a setup without a sync point can't tell the newer side. Fixed
  in step 10.
- Found in step 4 (2026-12-10): on Windows a stale `.git/index.lock` kept appearing in the clone. The status line
  script's `git status` (no `--no-optional-locks`) was one source and is fixed on work #2 (outside the repo); a lock
  still appeared after a full `bun test src` run, so a test may run git in the clone itself, like the fixture leak
  below.
- Found in step 2 (2026-12-10): on Windows, `bun test src` leaves `machines/` and `profiles/` fixtures in the clone
  (`{"machine":1}`, `work-1/x.json`; from the store, snapshot, scan, fs or commit tests), so a test writes relative
  to the working directory there instead of its temp folder. Removed by hand; not caught by `.gitignore`.

Whatever the review leaves goes under "Left by no-silent-loss phase 1".

## Step 1: Contract and shared cases for the history labels `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` ("Diff", "Front door" pull and push rows and the paragraphs below them), and under
`tests/parity/cases/` (all new unless marked):

- `diff-history-in/`: the initial commit holds `a.conf` v1, `origin/` changes it to v2, the local file is v1, no
  sync point: `IN dotfiles/common/parity/a.conf`, exit 3.
- `diff-history-unknown/`: the local file matches neither commit: `?`, exit 3, the summary of Decided 2's wording.
- `diff-history-mixed/`: one file of each, one line each, sorted.
- `pull-history-applies/`: `diff-history-in`'s files with `--yes` (a case has no terminal for Enter): applies,
  records the sync point, exit 0.
- `pull-history-blocks/`: a `?` file: the `?` line, the conflict block, the two error lines, exit 1, nothing written.
- `push-history-skips-picker/`: one `IN` file and one `?` file: the picker asks about the `?` file only.
- Changed expectations (contract change): `pull-no-sync-point-enter`, `pull-no-sync-point-yes`,
  `pull-no-sync-point-force` (`--force` unchanged, kept as a check), and any `push-first-sync-*` case whose files the
  history now labels `IN`. Each change is listed in the PR body.

Contract: "Diff" gets the history (Decided 1) beside the `?` row and the no-sync-point summary; "Front door" pull row
and the guard paragraph get Decided 2; push's row and "No sync point, interactive" get Decided 3; "Sync point" gets
Decided 4's one sentence.

The runners (done in this step): a case had at most one commit on `master`, so a past version needs a new `past/`
folder (both runners and `tests/parity/README.md`): the commit before the case's, with `repo/`'s files swapped for
`past/`'s. `run.ps1` also set `GIT_CONFIG_GLOBAL=NUL`, which Git for Windows 2.56 refuses (`unable to access 'NUL'`);
it now uses `/dev/null`. On Windows the runner runs under Windows PowerShell 5.1, as its usage line says: under
PowerShell 7 its shards can't load `Get-FileHash` and `Get-Acl`.

Done 2026-12-10 on work #2 (Windows). Before the step, the Windows runner passed all 192 cases. After it, the new and
changed cases that run on Windows fail on behaviour only (labels, lines, exit codes); `diff-history-unknown`
already passes its label check, so `past/` builds a real history. The Linux-only cases (`push-history-skips-picker`,
the `push-first-sync-*` wording) run on Linux and in CI.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync "history|no-sync-point|push-first-sync"` (Linux), or
`powershell -NoProfile -ExecutionPolicy Bypass -File tests/parity/run.ps1 -Engine dist/mksync.exe "history|no-sync-point|push-first-sync"`
(Windows). They fail until step 4.

## Step 2: Read the commits that touched a path `[inline: deepseek balance out]`

Files: `src/adapters/git.ts`, `src/adapters/git.test.ts`.

- `commitsTouching(repoRoot, ref, paths, limit): Promise<readonly string[] | undefined>`: `git rev-list
  --max-count=<limit> <ref> -- <paths>`, newest first; no commit gives `[]`, and an unknown ref `undefined` (git
  can't tell), as the module's other readers do.
- `readTreesAt(repoRoot, refs, paths)`: one `cat-file --batch` over every `<sha>:<path>` (reusing `parseBatchOutput`),
  so a 50-commit walk is two git calls per file group, not fifty. A path a commit lacks, or that is a folder, is left
  out of that commit's files. `parseBatchOutput` now skips a tree object's body and reads a `missing` header whole, so a
  folder or a spaced path can't shift the files after it (today's callers ask for blobs only).
- Move `"last-sync"` to one exported constant in `git.ts`; `commit.ts:139` and `import.ts:79` import it (duplicated
  knowledge, found by the code map).
- Unit tests on a temp repo: order, limit, a path no commit touched, a missing path in one commit.

Test: `bun test src/adapters/git.test.ts && bun run lint`.

Done 2026-12-10 on work #2 (Windows): 9 new tests pass. On Windows the unit suite has 107 failures before and after
the step, the same tests (symlinks, the `dconf` and `getent` stubs, POSIX modes, and three `git archive` tests whose
`tar -xO` reads `C:` as a host); the full suite belongs on Linux.

## Step 3: The diff labels from the history `[inline: deepseek balance out]`

Files: `src/app/diff.ts`, `src/core/plan/diff.ts`, `src/app/export.ts` (`DiffReport`), and their `*.test.ts`.

- `src/core/plan/diff.ts`: `labelFor` takes an optional `historyBase` per path; with it the rows of the table apply
  as with a sync point. A pure `labelFromHistory(mine, theirs, versions)` returns `IN`, none or `?`, unit-tested on
  each outcome.
- `src/app/diff.ts` (`diffExport`): without a sync point, for the group of `?` paths, read the commits (step 2),
  build each commit's tree with `withPrivateLayers`, plan `mine` against it (`appliedTree`), stop at the first match.
  The groups fold as before (`foldLabels`).
- The diff text: Decided 2's summary for `?` lines; `IN` lines print as usual.
- Measure: a 50-commit walk over this repo's `.gitconfig` history in `tools/bench.sh`; record it in
  `docs/performance.md`.

Test: `bun test src/core/plan/diff.test.ts src/app/diff.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync diff`.

Done 2026-12-10 on work #2 (Windows). `labelFromHistory` is pure and gets 6 unit tests; `diffExport`'s planning of
`mine` became `planMine`, used for the sync point's `base` and for each past commit, so the history plans exactly as a
sync point would. A `?` entry's own private layer files are part of its match, so a change kept only in a private
layer can't hide behind a matching git file. When git can't tell (no commits, a failed read) every label stays `?`.
`diff-bad-record` printed the old summary and was missed in step 1; its `lines.txt` now has the new one. The Windows
runner: 194 cases pass; the three pull cases wait for step 4. Measured on this repo's real history
(`docs/performance.md`): older `.bashrc` and Windows Terminal versions in a temp home now read `IN`.

## Step 4: Pull and push use the history `[inline: deepseek balance out]`

Files: `src/app/pull.ts`, `src/app/push.ts`, `src/app/guard.ts`, `src/main.ts`, and their `*.test.ts`.

- `pull.ts` (`executePull`, the no-sync-point branch at `:214-226`): run the diff as the sync-point branch does;
  `blockedLines` takes `?` lines too; the new error (Decided 2) replaces `NO_SYNC_QUESTION` and `NO_SYNC_ERROR`,
  which go away. `--force` keeps its path.
- `push.ts` (`guardPush`, `pickFirstSync`): the picker's list is the diff's `?` files; `IN` files join the
  left-alone set.
- The step-1 cases pass.

Test: `bun test src/app && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync pull && tests/parity/run.sh --engine dist/mksync push`.

Done 2026-12-10 on work #2 (Windows). Pull runs the diff whenever `--force` isn't given; `blockedLines` takes `?`
lines, `conflictLines` makes blocks for `?` labels too, and the error names the reason by whether a sync point exists.
`NO_SYNC_QUESTION` and `NO_SYNC_ERROR` are gone. Push: `--yes` with no sync point always runs the diff now (not only
on a work record), leaves `IN` files alone and sends the rest; the interactive picker prints the `IN` lines and the
left-alone sentence first and adds them to `skip`. The sync-point branch shares the same two helpers. Unit tests: the
8 that pinned the old rule were rewritten, 4 added (pull `?` stop, pull all-`IN` asks `[Y/n]` and `--yes` applies,
picker with an `IN` file). `docs/daily-workflow.md` gives the new pull error and push warning. Windows runner: 197 of
197 cases pass; `bun test src` keeps its 107 known Windows failures, none in these files. `push-history-skips-picker`
is Linux-only and wasn't run here.

## Step 5: Contract and shared cases for setup and the incident `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` ("mksync setup", question 4 and its guard), and under `tests/parity/cases/` (new):

- `setup-history-suggests-keep/`: a `?` file, push mode: question 4 ends `[2]`.
- `setup-history-pull-only-suggests-stop/`: the same in pull-only mode: `[3]`.
- `setup-history-stale-suggests-replace/`: every file matches a past version: `[1]`.
- `setup-history-guard-yes-refused/`: `--yes --existing backup` with a `?` file: the guard's refusal, exit 1.
- `incident-local-aliases/`: Decided 8, with a `.gitconfig` (`whole`) holding two extra aliases; one command per
  stage (setup's suggestion, the refused `--yes`, the blocked pull).
- Changed expectations: `setup-first-run-replaces` and `setup-first-run-replaces-yes` if their files are `?`.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setup-history && tests/parity/run.sh --engine dist/mksync incident`
(they fail until step 6).

Done 2026-12-10 on work #2 (Windows). The contract's "mksync setup" now has a "Question 4's suggestion" item, and
"What differs", "Guard block", "Replace list", "Confirm", "This will" and "Then" read the history. Three points the
Decided list left open, settled here from Decided 3 and 5:

- **A failed diff** suggests `2` or `3` and makes the "Could not tell" guard block only when the check has an `UPDATE`
  line. Without that limit, every first setup on a repo folder that isn't a git repo, or that only creates files,
  would stop suggesting `1`. Without a sync point the line after a failed diff is the failed-diff line.
- **`keep` without a sync point** exports only the `?` files (`--only`), as push leaves `IN` files alone (Decided 3);
  it used to export everything. The `This will` line counts the `?` files with `OUT` and `BOTH`.
- **The replace list and a guard block** can both print now: the list first, then the guard block; `--yes` refuses.

Cases: `setup-history-suggests-keep`, `setup-history-pull-only-suggests-stop`, `setup-history-stale-suggests-replace`
(`--yes` without `--existing` takes `1`) and `setup-history-guard-yes-refused`, all new. `incident-local-aliases`
replays Decided 8 in three commands: setup suggests `2` (typed `n`), `setup --yes --existing backup` refuses, pull
stops with the alias lines in its conflict block. `pull --force` joins it in step 7. Changed:
`setup-first-run-replaces`, `setup-first-run-replaces-yes` and `setup-no-sync-point-note` get a `past/` with this
machine's files, so they are `IN` and keep testing the replace list and `[1]`; `setup-existing-stop` (no git repo)
now prints the failed-diff line. Every setup case is Linux-only (the scan block), so these run in CI or on the Linux
machine, not here; the Windows runner skips them.

## Step 6: Setup's suggestion and guard without a sync point `[inline: deepseek balance out]`

Files: `src/app/setup.ts` (`readDiffer`, `:147-177`), `src/wizard/setup-steps.ts` (`existingSuggestion`, `:144`),
`src/wizard/setup.ts` (`guardOf`, `:375`), and their `*.test.ts`.

- `readDiffer` runs the diff whenever the check exits 3, sync point or not; `diffCounts` counts `?` lines.
- `differLine`: the history line without a sync point (`<i> in, <u> unknown`), the failed-diff line otherwise.
- `existingSuggestion`: Decided 5's table, unit-tested on each mode and outcome, with step 5's failed-diff rule.
- `guardOf` guards `backup` with `?` files as well, with its own count and `--yes` lines; the failed-diff guard needs an
  `UPDATE`; the replace list prints before a guard block.
- `keep` exports `--only` the `OUT`, `BOTH` and `?` files with or without a sync point, and `This will` counts them.

Test: `bun test src/wizard src/app/setup.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup`.

Done 2026-12-10 on work #2 (Windows). `SetupDiff` gains `unknownCount` and its `blocked` holds `?` lines (step 4's
`blockedLines`); `readDiffer` runs the diff on any check exit 3. `differLine` prints the history line, and
`existingSuggestion` follows step 5's table through one `holdsMachineChanges` rule. `guardOf` takes `?` lines with
their own wording, and needs an `UPDATE` for the failed-diff guard. The replace list now prints before the guard
block. Keep's export already followed `blocked`, so it exports only `?` files without a sync point, and `This will`
counts them. Unit tests: 7 added (history line, keep suggested for `?`, don't touch in pull-only for `?` and `OUT`,
a failed diff with and without an `UPDATE`, the replace list then the `?` guard under `--yes`, keep exporting only
`?`), and the fixtures gained `unknownCount`. `bun test src/wizard src/app`: the setup, wizard and guard files pass.
The full suite keeps its known Windows failures; one extra `(unnamed)` entry is `setup.signal.test.ts`'s cleanup
hitting `EBUSY` on a temp folder, and it doesn't come back on a rerun. Windows runner: 197 of 197. The setup and
incident cases are Linux-only and weren't run here: CI runs them.

## Step 7: Contract and shared cases for dropped lines and kept backups `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` ("Backups", "Import"), and under `tests/parity/cases/` (new):

- `pull-force-dropped-lines/`: `pull --force --yes` over a `?` file: the `dropped` line, a `backups/kept-<run>/` folder.
- `pull-force-in-no-dropped/`: `pull --force --yes` over an `IN` file: no `dropped` line, a plain `<run>` folder.
- `backups-kept-not-pruned/`: a `state/backups/` with 20 `<run>` folders and one `kept-` folder; a run that makes a
  backup leaves 20 `<run>` folders and the `kept-` folder.
- `incident-local-aliases/` gains its `pull --force` stage.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync dropped && tests/parity/run.sh --engine dist/mksync kept`.

Done 2026-12-10 on work #2 (Windows). The contract's "Import" gets the `dropped` line after its table, "Backups" the
`kept-<run>` folder and the pruning rule, and the pull guard paragraph says `--force` still runs the diff, only to name
what it drops. Settled here from Decided 6 and 7:

- **The count** is the old file's lines minus the longest run both files share in order. `changedLines` gives the
  larger side, so step 8 counts from `commonLines`. A count of 0 prints no line, but the run still keeps its backups.
- **A failed diff** under `--force` treats every overwritten file as covered: the line and the `kept-` folder.
- **`pull --force`** prints none of the diff's lines and never stops on it.
- **`mksync import` alone** runs no diff and keeps today's output (Open).

The runners: a seeded `state/backups/` folder keeps its name, the one folder the commands made is read as `RUN` or
`kept-RUN`, and an `expect/state/backups/` is the exact folder list, so a pruned folder must be gone (both runners and
`tests/parity/README.md`). Cases: `pull-force-dropped-lines`, `pull-force-in-no-dropped` and `backups-kept-not-pruned`
are new; `incident-local-aliases` gains its `pull --force --yes` stage. Changed: `pull-force` (an `OUT` file, so
`kept-RUN` and the line), `pull-no-sync-point-force` and `push-first-sync-pick` (the line, for `?` and the picker's
`r`), `setup-guard-confirmed` (the line and `backups/kept-RUN` in its summary). Windows runner: 197 of 200 pass; the 3
failures are `pull-force`, `pull-force-dropped-lines` and `backups-kept-not-pruned`, on behaviour only, and
`pull-force-in-no-dropped` already passes. The Linux-only ones (`incident-local-aliases`, `setup-guard-confirmed`,
`pull-no-sync-point-force`, `push-first-sync-pick`) run in CI.

## Step 8: Say what an overwrite drops, and keep its backups `[inline: deepseek balance out]`

Files: `src/core/plan/import.ts` (the `UPDATED` line, `~:200-220`), `src/adapters/fs.ts` (`datedBackup` `:715`,
`pruneBackups` `:809`, `runFolderName` `:702`), `src/app/pull.ts`, `src/app/push.ts` (the picker's `r`),
`src/app/setup.ts`, and their `*.test.ts`.

- The import takes the set of paths the guard passed with changes (`OUT`, `BOTH`, `?`); for each it overwrites, the
  `dropped` line follows `UPDATED`, counted with `changedLines` (`changes.ts:429`).
- `datedBackup` writes to `kept-<run>` when the run overwrote such a file; `pruneBackups` counts and removes only
  `<run>` folders.
- The step-7 cases pass.

Test: `bun test src/core/plan/import.test.ts src/adapters/fs.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync pull && tests/parity/run.sh --engine dist/mksync incident`.

Done 2026-12-10 on work #2 (Windows). The guard's labels reach the import as `machineChanges` (a program-only field of
the import command, like `skip`), through the snapshot into the plan: `machineChangesOf` reads them from the diff
(`OUT`, `BOTH` and `?` paths, or `all` after a failed diff), pull's `--force` runs the diff silently to get them,
push passes the picker's `r` files, and setup passes its differ's. `writeUpdated` puts the `dropped` line in the step's
new `after` field, which `renderRun` prints only when the step worked, so a failed write prints no `dropped` line;
`droppedLines` counts from `commonLines`. A covered overwrite sets the plan's `keepBackups`, and `runPlan` names the
run folder `kept-<run>`; `pruneBackups` skips `kept-` folders. A dconf overwrite keeps its backups but prints no line
(contract sentence added; Open). Unit tests: 13 added (`droppedLines` ×5, the plan's line and `keepBackups` ×3,
`renderRun`'s `after` ×2, `machineChangesOf` ×3), 2 in `fs.test.ts` (the `kept-` folder, pruning) that fail on Windows
like the pruning test beside them (a Linux context on a Windows temp path), and pull's `--force` test rewritten with
one added for a failed diff. Full suite: the 108 known Windows failures plus those 2. Windows runner: 200 of 200.

## Step 9: Review and the full suite `[inline: review and suite are the main session's]`

- Reviewers before the suite:
  - `ts-code-reviewer` on the branch diff;
  - `ts-architecture-reviewer` on the history walk's place (adapter reads, pure labels, app wiring);
  - `ts-security-auditor` on the `dropped` line and the conflict block of a `?` file (values printed).
    Fix what they find, then run `tests/all.sh` under `umask 002` (the cases check file modes).

Test: `umask 002 && tests/all.sh`.

Done 2026-12-10 on work #2 (Windows); the three reviews found no Critical. Fixed:

- (code, High) The `dropped` line and the `kept-` folder missed a layered entry: the diff names an entry by its last
  layer, the import labels a file by the layer it writes, so `CLAUDE.md` with a `linux` layer never matched. The
  import now matches every repo path of the entry (`entryRepoPaths`, `dropsMachineChanges` in `changes.ts`), a `dir`
  entry still per file; an import entry's side files count with it. New case `pull-force-dropped-layered-import`.
- (security, Medium) Backup run folders are created with mode 700: their copies hold hydrated values, and `kept-`
  ones stay. The contract's "Backups" says so, and the bash runner wants 700 for the run folder.
- (security, Medium) The contract's "Conflict block" says a `?` file the repo lacks prints its whole sanitized form.
- (architecture) The "diff can't tell" rule has one home (`diffCanTell` in `guard.ts`) for pull, setup and the
  dropped line; `machineChanges` moved from the parsed command to the program-only `ExecuteOptions`, so the snapshot
  adapters no longer carry it; `dropsMachineChanges` moved from `types.ts` to `changes.ts`.
- (code, Low) The history read passes `--literal-pathspecs`, so `*` or `[` in a path is literal.

The rest is in Open under "Found in step 9". `tests/all.sh` is Linux-only; here: lint, `bun test src` (the known
Windows failures only) and `run.ps1` on every Windows case (200 of 200; one earlier run failed one case, unnamed by
its summary, and two reruns passed it). The Linux-only cases run in CI.

## Step 10: Docs `[inline: docs wording]`

Files: `docs/design-layers.md`, `docs/plan-no-silent-loss.md`, `docs/configuration.md`, `docs/daily-workflow.md`,
`CHANGELOG.md`.

- `design-layers.md` "Open": mark "The repo's history as a sync point" settled by this phase, with a link; add this
  plan's Open items under "Left by no-silent-loss phase 1".
- `plan-no-silent-loss.md`: phase 1 **Done** with the date.
- `daily-workflow.md`: a first pull or push on an adopted machine compares with the repo's history; `kept-` backups.
- Changelog (Unreleased): a missing sync point no longer means "unknown" for files that match a past repo version; a
  pull never overwrites changes no repo version has without `--force`; setup suggests keeping them; an overwrite says
  what it drops and keeps its backups.

Test: `npx prettier --check docs CHANGELOG.md && bun run tools/check-config.ts`.

Done 2026-12-10. Besides the files above, `pull-push-modes.md`, `restore.md` and `README.md` lost the old first-pull
rule (`[y/N]`, `--yes` refuses), and `configuration.md` says a `dir` entry and a moved `file` have no history to match.
This plan's Open items are in the design's "Left by no-silent-loss phase 1". `check-config` passes, and so does
`prettier --check` on the docs this step rewrote. Today's `npx prettier` (3.10.2) fails 28 other files under `docs/`,
30 before this step, this plan among them: its `--write` pulls a wrapped code span out of its list item. CI doesn't
run prettier.

CI on PR #141 (the first run of the Linux-only cases) found two more, fixed on the branch: shellcheck flagged a
`runs` variable step 9 left unused in `run.sh`, and `setup-keep-layers` got a `dropped` line after `--existing keep`.
Keep's export sends every `OUT`, `BOTH` and `?` file before the import (a failed diff or export stops setup first), so
that import drops nothing: `setupImportOptions` passes no `machineChanges` after keep, as Decided 6 says (only
`pull --force`, `backup` and `r`). Step 9's layered fix exposed it: before, the layer label never matched.

## After the finish (needs the user)

1. Release `v1.14.0`. Every machine runs `mksync update` and `mksync status`.
2. Phase 3 of `docs/plan-no-silent-loss.md` (the `gitconfig` switch) can run before or after this release.
