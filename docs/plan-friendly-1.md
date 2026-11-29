# Friendly mksync, phase 1: a safe, clear first run

Phase 1 of `docs/plan-friendly.md` (findings WIZ-1 to WIZ-4, WIZ-6, WIZ-7, WIZ-9, WIZ-14, WIZ-15 of the 2026-11-29
audit). Branch `ux/friendly-1`. Release `v1.7.0` after the finish, with the user's OK. Every change here is in text
the shared cases pin, so each rule gets its case first (contract first), then the code.

## Decided (proposed 2026-11-29, for the user's review)

1. **A machine with no record is told to run setup.** In the status table, right after the `not-git`/`no-origin`
   rule (which still says `run mksync doctor.`), a machine with no record gives `Next: mksync setup`. The status
   cases that test other rules get a record so they keep testing them.
2. **A first run never replaces files on a default.** With no sync point, answer 4 `backup`, and an import that would
   update or replace at least one existing local file, setup prints after `Same as:`:

   ```text
   These files on this machine will be replaced (each keeps a .bak):
     <local path>
     ...
   ```

   one path per line in the import check's order, `~/` form, and the confirm is `Write the record and apply? [y/N] `.
   `--yes` goes ahead as today (the user asked for it; the `.bak` stays). Files the import only creates aren't listed.

3. **The review says what will happen.** After the `Machine …` line, before the alias and values lines:

   ```text
   This will:
     - save this machine's record (profile <p>)
     - <files line>
     - install apps and packages from packages/linux (uses sudo)   (only when the bootstrap is on)
     - sync <path> on every <p> machine | only here                  (one per linked folder answered 1 or 2)
   ```

   `<files line>` by answer 4: `backup` → `copy <n> file(s) from the repo; files already here keep a .bak`;
   `keep` → `keep this machine's <n> changed file(s) and send them for review`; `stop` → `leave every file as it is`.
   `<n>` is the import check's count for `backup` and the diff's `OUT`+`BOTH` count for `keep`.

4. **Setup's own checks point back to setup.** When the doctor block runs inside setup, it leaves out the
   `WARN no machine record; run mksync setup` line, and a stop on a MISSING item ends with
   `  Fix the MISSING items, then run mksync setup again.` `mksync doctor` on its own is unchanged.
5. **Setup ends with the next step.** After a successful run, one blank line, then one line by mode and answer 4:
   push → `Done. Next: mksync status any time; mksync push after you change a setting.`; pull-only →
   `Done. Next: mksync status any time; mksync pull to take new settings.`; answer `stop` →
   `Done. Your files were left as they are; mksync diff shows what differs.`
6. **Typed answers are checked like flags.** A typed value goes through the same check as `--value` (control and
   format characters refused, with the parser's message) and is asked again; end of input still stops as today. A
   profile-name retry says `Pick 1 to <n>, or type a new name using a-z, 0-9 and -.`; the "kept on" question accepts
   only 1 or 2 (empty is 1), and anything else prints `Pick 1 or 2.` and asks again.
7. **Push and help say what they mean.** Inside `mksync push`, the export summary drops
   `Review the changes, then run  mksync push` (standalone `mksync export` keeps it); the removal stop line becomes
   `  Nothing sent: restore <path> on this machine, or remove it on a personal machine.`; the commit box's right
   border lines up with its top; top-level help says `Exit codes: 0 done, 1 failed, 2 usage error, 3 changes found`.

## Step 1: Contract and cases for status with no record `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` ("Front door", status table), `tests/parity/cases/status-no-record/` (new),
`tests/parity/cases/{status-differs,status-differs-out,status-nothing,status-origin-ahead,status-unsent,help-top}/`.

- Contract: Decided 1, as a row after the `no-origin` row.
- `status-no-record`: a clone with an origin, no `state/machine.json`, files matching → `  Next: mksync setup`, exit 0.
- The six listed cases get a `state/machine.json` record (profile `personal`, as `status-*` cases with a record have)
  so their `Next:` line stays what it is. `status-no-origin` stays as it is (its rule comes first).
- `expect/` written from the contract: `status-no-record` fails today (`Next: nothing to do.`); the six still pass.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync status-` and `help-top` (only `status-no-record`
fails).

## Step 2: Status suggests setup without a record `[worker]`

Files: `src/core/front/status.ts`, `src/core/front/status.test.ts`, `src/app/status.ts`.

- `StatusFacts` gets `readonly hasRecord: boolean`; `src/app/status.ts` fills it from the snapshot's record.
- `nextCommand`: after the `not-git`/`no-origin` rule, `!f.hasRecord` → `"mksync setup"`.
- Unit cases: no record with origin updates → `mksync setup`; no record and no origin → `run mksync doctor.`;
  record present → each existing rule unchanged.

Test: `bun test src/core/front && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync status-`
(all pass, step 1's case included).

## Step 3: Contract and cases for a safe first run `[inline: contract wording and expectations for the overwrite path]`

Files: `docs/sync-contract.md` (setup "Confirm" and "Guard block"), `tests/parity/cases/setup-first-run-replaces/`
(new), `tests/parity/cases/setup-first-run-creates-only/` (new), `tests/parity/cases/setup-no-sync-point-note/`.

- Contract: Decided 2.
- `setup-first-run-replaces`: no sync point, two local files differ from the repo, answers piped with an empty
  confirm → the list block with both paths, `[y/N]`, `Stopped: nothing was written.`, exit 0, files unchanged.
- `setup-first-run-creates-only`: no sync point, no local files yet → no list, `[Y/n]`, empty answer applies.
- `setup-no-sync-point-note`: its expect gains the list and `[y/N]`; its stdin answers `y` so it still applies.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setup-first-run` (both new cases fail for the list and
the default) and `setup-no-sync-point-note` (fails the same way).

## Step 4: Setup lists replaced files and defaults to no `[inline: the overwrite default is the safety rule of this phase]`

Files: `src/wizard/setup.ts`, `src/wizard/setup.test.ts`, `src/app/setup.ts`.

- `SetupInput` carries the import check's replaced local paths (`src/app/setup.ts` already runs the check before the
  questions; pass its `UPDATE` lines' local paths).
- `runSetup`: when there is no sync point, the action is `backup` and the list isn't empty, write the block and use
  `CONFIRM_GUARDED_QUESTION`; an empty answer or end of input is no. `--yes` unchanged.
- Unit cases: no sync point + 2 replaced → block and `[y/N]`, empty → declined; no sync point + none replaced →
  `[Y/n]`; with a sync point → today's guard path unchanged; `--yes` → applies.

Test: `bun test src/wizard && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-`
(step 3's cases pass, every other `setup-` case still does).

## Step 5: Contract and cases for "This will" `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` (setup "Summary"), `tests/parity/cases/setup-*/expect/output.txt` (every case that
prints a summary), `tests/parity/cases/setup-summary-keep/` (new).

- Contract: Decided 3.
- Each `setup-*` case that prints `Machine …` gains the block for its answers; `setup-summary-keep` covers `keep` with
  one `OUT` file (`keep this machine's 1 changed file(s) and send them for review`).
- Mechanical part: the expected lines follow from each case's answers; write them by the rule, not from engine output.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setup-` (every case with a summary fails for the
missing block, and only for it).

## Step 6: Setup prints "This will" `[worker]`

Files: `src/wizard/setup.ts`, `src/wizard/setup.test.ts`.

- A pure `willLines(answers, counts)` returns the block of Decided 3; `runSetup` writes it after the `Machine …` line.
- Unit cases: each answer 4 action, bootstrap on and off, one linked folder answered 1 and one answered 2, none.

Test: `bun test src/wizard && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-` (all
pass).

## Step 7: Contract and cases for setup's checks and its last line `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` (setup "Checks" and "After the run"), `tests/parity/cases/sync-setup-doctor-fails/`,
the other case pinning the MISSING stop line, and every `setup-*` case that runs to the end.

- Contract: Decided 4 and 5.
- The stop cases: no `WARN no machine record` line, `then run mksync setup again`.
- The cases that finish: one blank line and the `Done.` line for their mode and answer 4.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setup` (the changed cases fail for those lines only).

## Step 8: Setup's checks and last line `[worker]`

Files: `src/core/front/doctor.ts`, `src/core/front/doctor.test.ts`, `src/app/setup.ts`, `src/app/setup.test.ts`.

- `doctor.ts`: an option `insideSetup` that leaves out the no-record WARN and uses the setup stop line; `mksync
doctor` passes nothing and is unchanged.
- `src/app/setup.ts`: passes `insideSetup: true`; after a successful run writes `\n` and the `Done.` line of
  Decided 5.
- Unit cases: doctor with and without the option; each `Done.` line.

Test: `bun test src/core/front src/app/setup.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine
dist/mksync setup` and `doctor-` (all pass).

## Step 9: Typed answers checked like flags `[worker]`

Files: `src/wizard/setup.ts`, `src/wizard/setup.test.ts`, `src/cli/parse.ts`, `tests/parity/cases/setup-value-control/`
(new).

- `parse.ts`: export the `--value` check it runs on a value (control and format characters) as one function.
- `setup.ts`: a typed value that fails it prints the parser's message and asks again; the profile retry and the
  "kept on" validation of Decided 6.
- `setup-value-control`: piped answers type a value with a tab, then a clean value → the message once, the clean
  value used, exit 0.
- Unit cases: value with ESC re-asked; profile retry text; "kept on" with `x` then `2`.

Test: `bun test src/wizard src/cli && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-`
(all pass, the new case included).

## Step 10: Push and help wording `[worker]`

Files: `src/core/plan/run.ts`, `src/app/push.ts`, `src/app/commit.ts`, `src/cli/help.ts`.

- Decided 7: the export summary takes a flag to leave out the "run mksync push" line, and push sets it; the removal
  stop line; the commit box border; the top-level help's exit-code line.
- Update the expected output of every shared case that pins one of these lines (`push-*`, `commit-*`, `help-top`)
  and the unit tests that assert them, by the rule.

Test: `bun test src && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync push-` then
`commit-` and `help-` (all pass).

## Step 11: Docs `[inline: user-facing docs]`

Files: `docs/daily-workflow.md`, `README.md`, `CHANGELOG.md`, `docs/plan-friendly.md`.

- `docs/daily-workflow.md` and `README.md`: the first run as it now reads (the list, `[y/N]`, "This will", the `Done.`
  line, `Next: mksync setup` on a new machine).
- `CHANGELOG.md`: an Unreleased section with each change of Decided 1 to 7.
- `docs/plan-friendly.md`: phase 1 marked **Done**.

Test: `npx prettier --check docs README.md CHANGELOG.md && tests/all.sh`.
