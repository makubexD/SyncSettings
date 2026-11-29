# Friendly mksync, phase 1: a safe, clear first run

Phase 1 of `docs/plan-friendly.md` (findings WIZ-1 to WIZ-4, WIZ-6, WIZ-7, WIZ-9, WIZ-14, WIZ-15 of the 2026-11-29
audit, and P3's validators). Branch `ux/friendly-1`. Release `v1.7.0` after the finish, with the user's OK. Every
change here is in text the shared cases pin, so each rule gets its case first (contract first), then the code.

Validated 2026-11-29 against the `wizard` skill (findings WZ-P1 to WZ-P15) and the `cli` skill (CLI-P1 to CLI-P13);
their changes are folded into the Decided list and the steps below.

## Decided (proposed 2026-11-29, for the user's review)

1. **A machine with no record is told to run setup.** In the status table, right after the `not-git`/`no-origin`
   rule (which still says `run mksync doctor.`), a machine with no record gives `Next: mksync setup`. The rule sits
   above "origin has updates", "exported changes not sent" and "differs", so setup must run in each of those states:
   it fast-forwards the clone itself (steps 3 and 4: today it only warns and imports the old files). On `master`
   with an origin, after its checks and before the scan, setup fetches and fast-forwards as `pull` does: behind by
   `n` prints `  Pulled <n> commit(s).` and reads the config again; a failed fetch goes on with the clone as it is and
   prints nothing (the import's check prints its NOTE once); a failed
   fast-forward stops with `ERROR: pull failed; resolve it and rerun.`, exit 1, nothing written. A pulled config that
   needs a newer mksync stops as pull does, exit 2. A clone with changes not sent yet
   (an earlier setup's `keep`) is not fetched: setup goes on as today, so it can run again before a push.
   Record-less machines that run on
   `.user-values.json` lose their push/pull hint, as `mksync doctor`'s `WARN no machine record` already tells them. The
   status cases that test other rules get a record so they keep testing them.
2. **A first run never replaces files on a default.** With no sync point, answer 4 `backup`, and an import that would
   update or replace at least one existing local file, setup prints after `Same as:` (and its `leaves out` line on
   Windows) one blank line, then:

   ```text
   These files on this machine will be replaced (each keeps a .bak):
     <local path>
     ...
   ```

   one path per line in the import check's order, `~/` form, and the confirm is `Write the record and apply? [y/N] `.
   Files the import only creates aren't listed. The list isn't a guard block: it prints with `--yes` too, and `--yes`
   then applies. That differs from `pull --yes`, which refuses with no sync point, because setup is the first run the
   user asked for and every replaced file keeps its `.bak`. Contract, "Front door": "Setup's `--yes` answers its
   confirm, also after the replace list, except after a guard block."

3. **The review says what will happen.** After the `Machine …` line, before the alias and values lines:

   ```text
   This will:
     - save this machine's record (profile <p>)
     - <files line>
     - install apps and packages from packages/linux (uses sudo)   (only when the bootstrap is on)
     - sync <path> on every <p> machine | only here                  (one per linked folder answered 1 or 2)
   ```

   `<files line>` by answer 4: `backup` → `copy <n> file(s) from the repo; files already here keep a .bak`;
   `keep` → `copy this machine's <n> changed file(s) into the repo folder; mksync push sends them for review` (setup's
   keep only exports into the clone: nothing is sent during setup); `stop` → `leave every file as it is`. `<n>` is the
   import check's count for `backup` and the diff's `OUT`+`BOTH` count for `keep`. Answered 2026-11-29: `backup` with a
   count of 0 → `leave every file as it is: this machine matches the repo`. `keep` with a sync point lists both sides:
   the export line when `OUT`+`BOTH` > 0, then the `backup` line with the diff's `IN` count when `IN` > 0 (keep's import
   takes those), and the match line when both are 0. `keep` with no sync point (no diff, so the whole export runs) →
   `copy this machine's changed files into the repo folder; mksync push sends them for review`, no count. Until phase 2, `Same as:` still
   leaves out the linked-folder and "kept on" answers (design "Open").

4. **Setup's own checks point back to setup.** When the doctor block runs inside setup, it leaves out the
   `WARN no machine record; run mksync setup` line, and a stop on a MISSING item ends with
   `  Fix the MISSING items, then run mksync setup again.` `mksync doctor` on its own is unchanged.
5. **Setup ends with the next step.** Only after a run that exits 0, one blank line, then one line by mode and answer 4:
   push → `Done. Next: mksync status any time; mksync push after you change a setting.`; pull-only →
   `Done. Next: mksync status any time; mksync pull to take new settings.`; answer `stop` →
   `Done. Your files were left as they are; mksync diff shows what differs.` Never after a failed import or export.
6. **Typed answers are checked like flags, in their own words.** One module, `src/cli/setup-checks.ts`, exports the
   checks the parser and the wizard share: `checkValue(v)`, `checkProfileName(v)` and `checkPlace(v)`. Each returns a
   short reason or `undefined`; neither `parse.ts` nor `setup.ts` keeps a copy. The parser wraps a reason in its
   `ERROR: --value …` line as today. The wizard prints a retry line and asks again: `  That value holds a control
character; type it again.` (or `holds placeholder text`). End of input still stops as today. A profile-name retry
   says `Pick 1 to <n>, or type a new name using a-z, 0-9 and -.`; the "kept on" question accepts only 1 or 2 (empty
   is 1), and anything else prints `Pick 1 or 2.` and asks again.
7. **Push and help say what they mean.** Inside `mksync push`, the export summary drops
   `Review the changes, then run  mksync push` (standalone `mksync export` keeps it); the removal stop line becomes
   `  Nothing sent: restore <path> on this machine, or remove it on a personal machine.`; the commit box's right
   border lines up with its top. Top-level help's exit-code line becomes two lines, each within 80 columns:

   ```text
   Exit codes: 0 done, 1 failed, 2 usage error, 3 changes found (check, diff).
   Saying no exits 0 for pull, push and setup, 1 for retire and setting move.
   ```

8. **A piped stop says how to go ahead.** When end of input answers setup's confirm (Claude Code's `!`, a closed pipe),
   the line becomes `Stopped: nothing was written. Run it again with --yes to apply without asking.` Exit 0 as today.
   A typed no keeps `Stopped: nothing was written.`, and so does end of input after a guard block, where `--yes`
   refuses (step 5).
9. **New logic goes where the phase 3 engine will want it.** Steps 6, 8 and 11 add pure functions to
   `src/wizard/setup-review.ts`, each taking one `SetupAnswers` object (`profile`, `claude`, `mode`, `existing`,
   `bootstrap`, `linked`, `values`: the future step ids) and the counts: `replacedBlock(paths)`,
   `confirmKind(answers, facts)` (`"Y/n" | "y/N"`), `willLines(answers, counts)`, and `sameAsLine(answers, os)` (moved
   out of today's inline string). Re-asking goes through one helper, `askChecked(io, question, check)`, which becomes
   the engine's validate-and-ask-again loop. `runSetup` only calls them and writes what they return.

## Step 1: Contract and cases for status with no record `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` ("Front door", status table), `tests/parity/cases/status-no-record/` (new),
`tests/parity/cases/status-no-record-ahead/` (new),
`tests/parity/cases/{status-differs,status-differs-out,status-nothing,status-origin-ahead,status-unsent}/`.

- Contract: Decided 1, as a row after the `no-origin` row.
- `status-no-record`: a clone with an origin, no `state/machine.json`, files matching → `  Next: mksync setup`, exit 0.
- `status-no-record-ahead`: the same with origin one commit ahead → still `Next: mksync setup`.
- The five listed cases get a `state/machine.json` record (profile `personal`, as `status-*` cases with a record
  have) so their `Next:` line stays what it is. `status-no-origin` stays as it is (its rule comes first).
- `expect/` written from the contract: the two `status-no-record` cases fail today; the five still pass.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync status-` (only the two `status-no-record` cases
fail).

## Step 2: Status suggests setup without a record `[worker]`

Files: `src/core/front/status.ts`, `src/core/front/status.test.ts`, `src/app/status.ts`.

- `StatusFacts` gets `readonly hasRecord: boolean`; `src/app/status.ts` fills it from the snapshot's record.
- `nextCommand`: after the `not-git`/`no-origin` rule, `!f.hasRecord` → `"mksync setup"`.
- Unit cases: no record with origin updates → `mksync setup`; no record and no origin → `run mksync doctor.`;
  record present → each existing rule unchanged.

Test: `bun test src/core/front && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync status-`
(all pass, step 1's cases included).

## Step 3: Contract and case for setup on a clone behind origin `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` (`mksync setup`), `tests/parity/cases/setup-origin-ahead/` (new).

- Contract: the fast-forward of Decided 1, in the setup section.
- `setup-origin-ahead`: a clone with an origin one commit ahead (it changes the one entry's repo file), setup with every
  flag and `--yes` → after the checks block, `  Pulled 1 commit(s).`, then the scan; the import creates the local file
  with origin's content; no `WARNING: repo is … behind` line; the repo at origin's commit; exit 0.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setup-origin-ahead` (fails today: the warning and the
old file).

## Step 4: Setup fast-forwards the clone `[worker]`

Files: `src/app/setup.ts`, `src/app/setup.test.ts`, `src/main.ts`.

- `src/main.ts` passes setup the `cloneReady` and `fetchAndFastForward` it already gives pull, and a way to read the
  config again.
- `src/app/setup.ts`: after the doctor block, before the scan, when `cloneReady()`: `fetchAndFastForward()`. Pulled
  `n` > 0 → print `  Pulled <n> commit(s).`, read the config again (a config that needs a newer mksync stops with
  pull's error, exit 2); the fetch failed → go on, printing nothing (the import's NOTE follows); the fast-forward
  failed → `ERROR: pull failed; resolve it and rerun.` on stderr, exit 1, nothing written. Not
  ready (no origin, not on `master`) → no fetch. Unsent changes in the clone → no fetch (a fast-forward refuses over
  them).
- Unit cases: pulled 1 → the line, then the scan, the config read twice; pulled 0 → no line; fetch failed → no line
  and setup goes on; fast-forward failed → exit 1, no record written; not ready → no fetch.

Test: `bun test src/app/setup.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync
setup-` (all pass, `setup-origin-ahead` included).

## Step 5: Contract and cases for a safe first run `[inline: contract wording and expectations for the overwrite path]`

Files: `docs/sync-contract.md` (setup "Confirm" and "Guard block", "Front door" `--yes` sentence),
`tests/parity/cases/setup-first-run-replaces/` (new), `tests/parity/cases/setup-first-run-replaces-yes/` (new),
`tests/parity/cases/setup-first-run-creates-only/` (new), `tests/parity/cases/setup-no-sync-point-note/`.

- Contract: Decided 2 and 8.
- `setup-first-run-replaces`: no sync point, two local files differ from the repo, answers piped and the confirm left
  at end of input → the list block with both paths, `[y/N]`, the Decided 8 stop line, exit 0, files unchanged.
- `setup-first-run-replaces-yes`: the same with `--yes` → the list printed, no question, both files replaced, both
  `.bak` files present, exit 0.
- `setup-first-run-creates-only`: no sync point, no local files yet → no list, `[Y/n]`, empty answer applies.
- `setup-no-sync-point-note`: its expect gains the list and `[y/N]`; its stdin answers `y` so it still applies.
- Every other case whose confirm meets end of input gets the Decided 8 line.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setup-` (the new and changed cases fail for the list,
the default and the stop line, and only for them).

## Step 6: Setup lists replaced files and defaults to no `[inline: the overwrite default is the safety rule of this phase]`

Files: `src/wizard/setup-review.ts` (new), `src/wizard/setup.ts`, `src/wizard/setup.test.ts`, `src/app/setup.ts`.

- `SetupInput` carries the import check's replaced local paths (`src/app/setup.ts` already runs the check before the
  questions; pass its `UPDATE` lines' local paths).
- `setup-review.ts` (Decided 9): `replacedBlock(paths)` and `confirmKind(answers, facts)`; `runSetup` writes the block,
  asks the question `confirmKind` names, prints it under `--yes` too, and uses the Decided 8 line on end of input.
- Unit cases: no sync point + 2 replaced → block and `[y/N]`, empty → declined; end of input → the `--yes` hint line;
  no sync point + none replaced → `[Y/n]`; with a sync point → today's guard path unchanged; `--yes` → block printed,
  applies.

Test: `bun test src/wizard && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-`
(step 5's cases pass, every other `setup-` case still does).

## Step 7: Contract and cases for "This will" `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` (setup "Summary"), `tests/parity/cases/setup-*/expect/output.txt` (every case that
prints a summary), `tests/parity/cases/setup-summary-keep/` (new).

- Contract: Decided 3.
- Each `setup-*` case that prints `Machine …` gains the block for its answers; `setup-summary-keep` covers `keep` with
  one `OUT` file (`copy this machine's 1 changed file(s) into the repo folder; mksync push sends them for review`).
- The expected lines follow from each case's answers; write them by the rule, not from engine output.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setup-` (every case with a summary fails for the
missing block, and only for it).

## Step 8: Setup prints "This will" `[worker]`

Files: `src/wizard/setup-review.ts`, `src/wizard/setup-review.test.ts` (new), `src/wizard/setup.ts`.

- `willLines(answers, counts)` returns the block of Decided 3; `sameAsLine(answers, os)` takes over today's inline
  `Same as:` string, byte-identical; `runSetup` writes both.
- Unit cases: each answer 4 action, bootstrap on and off, one linked folder answered 1 and one answered 2, none;
  `sameAsLine` for a Linux and a Windows quoting case equals today's output.

Test: `bun test src/wizard && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-` (all
pass).

## Step 9: Contract and cases for setup's checks and its last line `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` (setup "Checks" and "After the run"), `tests/parity/cases/sync-setup-doctor-fails/`,
the other case pinning the MISSING stop line, and every `setup-*` case that runs to the end.

- Contract: Decided 4 and 5.
- The stop cases: no `WARN no machine record` line, `then run mksync setup again`.
- The cases that finish with exit 0: one blank line and the `Done.` line for their mode and answer 4; the cases that
  fail after the confirm: no `Done.` line.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setup` (the changed cases fail for those lines only).

## Step 10: Setup's checks and last line `[worker]`

Files: `src/core/front/doctor.ts`, `src/core/front/doctor.test.ts`, `src/app/setup.ts`, `src/app/setup.test.ts`.

- `doctor.ts`: an option `insideSetup` that leaves out the no-record WARN and uses the setup stop line; `mksync
doctor` passes nothing and is unchanged.
- `src/app/setup.ts`: passes `insideSetup: true`; after a run that exits 0 writes `\n` and the `Done.` line of
  Decided 5.
- Unit cases: doctor with and without the option; each `Done.` line; no `Done.` after a failed import.

Test: `bun test src/core/front src/app/setup.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine
dist/mksync setup` and `doctor-` (all pass).

## Step 11: Typed answers checked like flags `[worker]`

Files: `src/cli/setup-checks.ts` (new), `src/cli/parse.ts`, `src/wizard/setup.ts`, `src/wizard/setup.test.ts`.

- `setup-checks.ts` (Decided 6): `checkValue`, `checkProfileName`, `checkPlace`, each returning a reason or
  `undefined`; `parse.ts` imports `checkValue` and `checkProfileName` and drops its own copies, its `ERROR:` lines
  byte-identical.
- `setup.ts`: `askChecked(io, question, check)` (Decided 9) for typed values, the profile name and "kept on", with the
  retry lines of Decided 6; the wizard-private `isName` and the copied label message go.
- Shared case `tests/parity/cases/setup-value-control/` (new, contract wording in this step's commit): piped answers
  type a value with a tab, then a clean value → the retry line once, the clean value used, exit 0.
- Unit cases: value with ESC re-asked; profile retry text; "kept on" with `x` then `2`; each check's reasons;
  `parse.ts` errors unchanged.

Test: `bun test src/wizard src/cli && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-`
and `values-` (all pass, the new case included).

## Step 12: Contract and cases for push and help wording `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` (Help block, push and commit sections), `tests/parity/cases/help-top/`, and the
`push-*` and `commit-*` cases that pin a changed line.

- Contract: Decided 7, word for word.
- Each pinned line rewritten by the rule; `help-top` gets the two exit-code lines.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync push-` then `commit-` and `help-` (the changed cases
fail for those lines only).

## Step 13: Push and help wording `[worker]`

Files: `src/core/plan/run.ts`, `src/app/push.ts`, `src/app/commit.ts`, `src/cli/help.ts`.

- Decided 7: the export summary takes a flag to leave out the "run mksync push" line, and push sets it; the removal
  stop line; the commit box border; the top-level help's two exit-code lines.
- The unit tests that assert these lines, by the rule.

Test: `bun test src && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync push-` then
`commit-` and `help-` (all pass).

## Step 14: Docs `[inline: user-facing docs]`

Files: `docs/daily-workflow.md`, `README.md`, `CHANGELOG.md`, `docs/plan-friendly.md`.

- `docs/daily-workflow.md` and `README.md`: the first run as it now reads (the list, `[y/N]`, "This will", the `Done.`
  line, the `--yes` hint, `Next: mksync setup` on a new machine).
- `CHANGELOG.md`: an Unreleased section with each change of Decided 1 to 8.
- `docs/plan-friendly.md`: phase 1 marked **Done**.

Test: `npx prettier --check docs README.md CHANGELOG.md && tests/all.sh`.
