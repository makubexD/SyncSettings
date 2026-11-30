# Friendly mksync, phase 2: every answer has a flag

Phase 2 of `docs/plan-friendly.md` (P1, P2, P3's choice lists and WIZ-8 of the 2026-11-29 audit). Branch
`ux/friendly-2`. Release `v1.8.0` after the finish, with the user's OK. It adds two setup flags so that every setup
question has one (the `wizard` rule "nothing wizard-only", and phase 3's engine needs a flag per step), and makes
`Same as:` repeat those answers. No existing output changes except `Same as:` and the setup help; every rule gets its
shared case first (contract first), then the code.

## Decided (proposed 2026-11-29, for the user's review)

1. **One home for setup's choices.** `src/cli/setup-checks.ts` exports `CLAUDE_CHOICES`, `MODE_CHOICES`,
   `EXISTING_CHOICES`, `LINKED_FOLDER_CHOICES` (`profile`, `machine`, `no`) and `VALUE_LAYER_CHOICES` (`profile`,
   `machine`), each `as const`. `parse.ts` and `src/wizard/setup.ts` import them and keep no copy. A numbered answer
   maps to the list by position (`1` → `profile`, `2` → `machine`, `3` → `no`).
2. **`--linked-folder <path>=profile|machine|no`** answers one linked-folder question: `profile` is today's `1`,
   `machine` is `2`, `no` is `3`. Repeatable. The value is split at its **last** `=`, so a path holding `=` still
   works. Parser refusals, before the scan, exit 2, empty stdout: no `=` or an empty path →
   `ERROR: --linked-folder needs PATH=profile|machine|no.`; another choice →
   `ERROR: --linked-folder must be one of profile, machine, no.`
3. **A path matches a folder however it is spelled.** The flag's path is read the way a linked file is read (the
   `linkedFolders` parser of `src/core/machine/linked.ts`: `~/`, `$HOME/`, `%USERPROFILE%\`, a drive folder, `\` or
   `/`, a trailing separator dropped), then put in `~/` form (`homeForm`). It matches the found folder with the same
   `~/` form. One new export, `linkedFolderKey(path, home)`, does this; a path the parser reads no folder from (a home
   path written out, `/home/<user>/x`) is taken as it is, trailing separators dropped, and then put in `~/` form. Two flags for the same folder (in any spelling): the last wins.
4. **A flag for a folder that isn't here stops.** "Here" means a folder a `linked` entry's file names, that exists and
   is offerable on this machine, whether or not this profile already answered or syncs it. The check runs after the
   checks block, before the scan (where `--value`'s rule check runs), so nothing is asked or written:
   `ERROR: --linked-folder <path>: no linked folder here` on stderr, exit 2, `<path>` as given, control characters
   escaped. A flag for a folder that is here but that this run doesn't ask about (synced already, or answered `no`
   earlier) answers nothing and changes nothing; `Same as:` leaves it out.
5. **`--value-layer <KEY>=profile|machine`** answers one `<KEY>: kept on` question: `profile` is `1`, `machine` is
   `2`. Repeatable, last wins per key, `KEY` with or without its `<` `>` as `--value` takes it. Parser refusals,
   before the scan, exit 2, empty stdout: no `=` or an empty key → `ERROR: --value-layer needs KEY=profile|machine.`;
   another choice → `ERROR: --value-layer must be one of profile, machine.` Refused after the checks block, before the
   scan (where `--value`'s rule check runs), exit 2: a key no config rule uses →
   `ERROR: --value-layer <KEY>: no rule uses this placeholder` (the same rule list and shortcut as `--value`); a key
   the value table places → `ERROR: --value-layer <KEY>: the value table keeps it on profile` (or `machine`). A key
   this run doesn't ask about (the profile or record already holds it, or `.user-values.json` doesn't have it)
   answers nothing; `Same as:` leaves it out.
6. **`--yes` without these flags takes the suggestion**, as today: the linked folder's suggestion, `1` for "kept on".
7. **`Same as:` repeats an answer that differs from its suggestion**, so the line run with `--yes` writes the same
   record: after `--bootstrap`/`--no-bootstrap`, before `--value`, first one ` --linked-folder <~/path>=<choice>` per
   asked folder whose answer isn't its suggestion (question order), then one ` --value-layer <KEY>=machine` per
   "kept on" answered `2` (question order, `KEY` bare as `--value` prints it). Each token is quoted whole by the
   existing `quoteToken` rule, so `~/x=profile` prints as `'~/x=profile'` (the `~` is outside the plain set; quoted, a
   shell doesn't expand it, and the program reads `~/` itself). A flag answer that equals the suggestion isn't
   repeated, as a value guess isn't.
8. **The "This will" contract sentence "Until phase 2, `Same as:` still leaves out …" goes**, and the design's Open
   item on the `kept on` flag (`--keep-on-machine`) is closed by `--value-layer`.
9. **Help.** `mksync setup --help`'s usage gains `[--linked-folder PATH=WHERE]... [--value-layer KEY=WHERE]...` and
   two `Options:` lines, each within 80 columns:

   ```text
     --linked-folder PATH=WHERE
                          a linked folder: profile, machine or no (default: the
                          suggestion); repeat for each
     --value-layer KEY=WHERE
                          where <KEY> is kept: profile or machine (default:
                          profile); repeat for each
   ```

   The contract's rule "a repeated flag is exit 2" names `--value`, `--linked-folder` and `--value-layer` as the
   repeatable exceptions.

## Step 1: Setup's choice lists in one place `[worker:low]`

Files: `src/cli/setup-checks.ts`, `src/cli/setup-checks.test.ts`, `src/cli/parse.ts`, `src/wizard/setup.ts`.

- Decided 1: move `SETUP_CLAUDE_CHOICES`, `SETUP_MODE_CHOICES`, `SETUP_EXISTING_CHOICES` (`parse.ts` 361-373) and the
  wizard's `CLAUDE_CHOICES`, `MODE_CHOICES`, `EXISTING_CHOICES` (`setup.ts` 248-266) into one `as const` export each
  in `setup-checks.ts` (`import type` the unions from `src/wizard/setup.ts`), and add `LINKED_FOLDER_CHOICES` and
  `VALUE_LAYER_CHOICES`. Both callers import them; no copy stays. Labels (`Claude only`, `pull only`) stay in
  `setup.ts`. The wizard's numbered linked-folder answer (`LINKED_CHOICES`, `1 | 2 | 3`) stays a number for now.
- Unit cases: each list's members and order; `LINKED_FOLDER_CHOICES` is `profile, machine, no`.
- No output changes.

Test: `bun test src/cli src/wizard && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-`
(all pass).

## Step 2: Contract and cases for `--linked-folder` `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` (`#### mksync setup`: usage, a `--linked-folder` bullet, flag errors; "Linked folders";
the repeated-flag rule near line 1521), `tests/parity/run.sh`, `tests/parity/run.ps1`,
`tests/parity/cases/setup-linked-flag-*/` (new).

- Contract: Decided 2, 3, 4 and 6 (and the repeated-flag exception of Decided 9).
- Runners: `options.linkedFolder` and `options.valueLayer`, arrays of strings, become `--linked-folder <s>` and
  `--value-layer <s>` in order, after `--value`, with the same type checks as `options.value` (both runners; the
  PowerShell one is checked in the VM at the finish, as before).
- Cases, all on `setup-linked-yes`'s fixture (one shell entry with `linked: true`, the folder under the test home):
  - `setup-linked-flag-machine`: `--yes --linked-folder '~/<folder>=machine'` → no question; the `dir` entry in the
    machine record's `entries` under `machines/<m>/linked/<name>/`; `This will:` says `sync ~/<folder> only here`;
    exit 0.
  - `setup-linked-flag-home-var`: the folder spelled `$HOME/<folder>/` (literal, the runner passes it unexpanded)
    with `=no` → `"linked: ~/<folder>": "no"` in the profile's `destinations`; exit 0.
  - `setup-linked-flag-last-wins`: `~/<folder>=machine` then `$HOME/<folder>=no` → stored as `no`.
  - `setup-linked-flag-asked-skipped`: no `--yes`, `--linked-folder '~/<folder>=profile'` and stdin answering the
    four questions and the confirm only → the linked question isn't printed; the profile gets the `dir` entry.
  - `setup-linked-flag-bad-choice`: `~/<folder>=yes` → stderr
    `ERROR: --linked-folder must be one of profile, machine, no.`, exit 2, empty stdout.
  - `setup-linked-flag-no-equals`: `~/<folder>` → stderr `ERROR: --linked-folder needs PATH=profile|machine|no.`,
    exit 2, empty stdout.
  - `setup-linked-flag-not-here`: `~/nope=profile` → the checks block on stdout, then stderr
    `ERROR: --linked-folder ~/nope: no linked folder here`, exit 2, no scan, no question; home and repo unchanged
    (the runner can't check a state file's absence; step 5's unit case does).
- `expect/` written from the contract: all seven fail today (the option is unknown).

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setup-linked` (the seven new cases fail, the two
existing `setup-linked-*` pass).

## Step 3: Parse `--linked-folder` `[worker]`

Files: `src/cli/parse.ts`, `src/cli/parse.test.ts`, `src/wizard/setup.ts` (the `SetupFlags` type only).

- `SetupFlags` gets `readonly linkedFolder?: readonly LinkedFolderFlag[]`, where
  `LinkedFolderFlag = { readonly path: string; readonly choice: LinkedFolderChoice }` (the union from
  `LINKED_FOLDER_CHOICES`).
- `--linked-folder` joins `SETUP_VALUE_FLAGS`; it may repeat. Split at the last `=`; an empty path or no `=` →
  `--linked-folder needs PATH=profile|machine|no.` through `setupError`; a choice outside the list → `notAChoice`. The
  same raw path given twice: the later choice wins, in the first one's place (as `--value` does).
- Unit cases: one flag; two folders in order; same path twice → one entry, the last choice; `a=b=machine` → path
  `a=b`; `=machine` and `~/x` → the needs error; `~/x=yes` → the choices error; the flag last → `needs a value`.

Test: `bun test src/cli/parse.test.ts && bun run lint` (all pass).

## Step 4: Found linked folders and their key `[worker]`

Files: `src/core/machine/linked.ts`, `src/core/machine/linked.test.ts`, `src/adapters/store.ts`,
`src/adapters/store.test.ts`.

- `linkedFolderKey(path: string, home: string): string` (Decided 3): the first folder
  `linkedFolders(path, home)` reads from the text, else the path without trailing separators, in `homeForm`.
- `readFoundLinkedPaths(home, os, config): readonly string[]`: the `~`-form paths `readLinkedFolders` starts from
  (each `linked` entry for this OS, its file read, `isOfferableFolder`, existing), before the `unaskedFolders` filter,
  each once, config order. `readLinkedFolders` reuses the same loop; its output doesn't change.
- Unit cases: `~/x`, `~/x/`, `$HOME/x`, `<home>/x` and (Windows form) `%USERPROFILE%\x` all give `~/x`; `/c/Tools/`
  gives `/c/Tools`; `plain words` gives itself. Found paths include a folder the profile already answered and
  one a `dir` entry syncs; they leave out a missing folder and the home itself.

Test: `bun test src/core/machine src/adapters && bun run lint` (all pass).

## Step 5: Setup takes `--linked-folder` `[worker]`

Files: `src/wizard/setup.ts`, `src/wizard/setup.test.ts`, `src/app/setup.ts`.

- `SetupInput` gets `readonly foundLinked: readonly string[]`, filled by `src/app/setup.ts` from
  `readFoundLinkedPaths`.
- After the `--value` rule check (setup.ts near line 775), each `--linked-folder` flag whose `linkedFolderKey` is
  not in `foundLinked` stops with `ERROR: --linked-folder <path>: no linked folder here`, exit 2,
  `<path>` through `escapeControl`.
- `linkedAnswer`: a flag whose key is this folder's path answers it (last flag wins), before `--yes` and before
  asking: `profile` → 1, `machine` → 2, `no` → 3, by position in `LINKED_FOLDER_CHOICES`. A flag for a folder not
  asked is ignored.
- Unit cases: flag answers a folder without asking; `$HOME/` spelling matches; last of two spellings wins; unknown
  path → the stop, nothing asked; a flag for an answered folder → no question, no change.

Test: `bun test src/wizard && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-linked`
(all pass, step 2's cases included).

## Step 6: Contract and cases for `--value-layer` `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` (`#### mksync setup`: usage, a `--value-layer` bullet; "Values on a machine"),
`tests/parity/cases/setup-value-layer-*/` (new).

- Contract: Decided 5 and 6; "Values on a machine" says `--value-layer` answers the `kept on` question.
- Cases, on `setup-kept-on-retry`'s fixture (a `.user-values.json` placeholder outside the table, here `<OTHER>`):
  - `setup-value-layer-machine`: `--yes --value-layer OTHER=machine` → no question; the value in the record's
    `values`, not the profile's; exit 0.
  - `setup-value-layer-brackets`: the same with `'<OTHER>=machine'` → the same result.
  - `setup-value-layer-asked-skipped`: no `--yes`, the flag given, stdin without a "kept on" answer → the question
    isn't printed.
  - `setup-value-layer-last-wins`: `OTHER=machine` then `OTHER=profile` → on the profile.
  - `setup-value-layer-bad-choice`: `OTHER=here` → stderr `ERROR: --value-layer must be one of profile, machine.`,
    exit 2, empty stdout.
  - `setup-value-layer-no-equals`: `OTHER` → stderr `ERROR: --value-layer needs KEY=profile|machine.`, exit 2,
    empty stdout.
  - `setup-value-layer-unknown`: `NOPE=machine` → stderr `ERROR: --value-layer <NOPE>: no rule uses this
placeholder`, exit 2, nothing written.
  - `setup-value-layer-fixed`: `HOME=profile` → stderr
    `ERROR: --value-layer <HOME>: the value table keeps it on machine`, exit 2, nothing written.
- `expect/` written from the contract: all eight fail today.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setup-value-layer` (all eight fail).

## Step 7: Parse `--value-layer` `[worker]`

Files: `src/cli/parse.ts`, `src/cli/parse.test.ts`, `src/wizard/setup.ts` (the `SetupFlags` type only).

- `SetupFlags` gets `readonly valueLayer?: readonly ValueLayerFlag[]`
  (`{ readonly placeholder: string; readonly layer: ValuePlace }`, the placeholder with its `<` `>`).
- `--value-layer` joins `SETUP_VALUE_FLAGS` and may repeat. Split at the first `=`; the key gets `<` `>` as
  `parseValueFlag` gives them (share that one line, don't copy it); no `=` or an empty key →
  `--value-layer needs KEY=profile|machine.`; a layer outside `VALUE_LAYER_CHOICES` → `notAChoice`. A key given twice:
  the later wins, in the first one's place.
- Unit cases: `OTHER=machine` and `<OTHER>=machine` give the same flag; two keys in order; the same key twice → one
  entry, the last layer; `=machine`, `OTHER` → the needs error; `OTHER=here` → the choices error.

Test: `bun test src/cli/parse.test.ts && bun run lint` (all pass).

## Step 8: Setup takes `--value-layer` `[worker]`

Files: `src/wizard/setup.ts`, `src/wizard/setup.test.ts`.

- Next to the `--value` rule check: a `--value-layer` placeholder not in `rulePlaceholders(input.config)` stops with
  `ERROR: --value-layer <KEY>: no rule uses this placeholder`, exit 2; one where `placeValue` isn't `ask` stops with
  `ERROR: --value-layer <KEY>: the value table keeps it on <layer>`, exit 2. Both escaped like `--value`'s.
- `askValues`: a placeholder in `values.places` with a flag takes the flag's layer and isn't asked (also under
  `--yes`); without one it is asked (or takes `profile` under `--yes`) as today. A flag for a placeholder not in
  `values.places` is ignored.
- Unit cases: flag answers without asking; `--yes` with the flag → its layer; unknown key → the stop; `<HOME>` → the
  table stop naming `machine`; a flag for a placeholder already on the profile → no question, no change.

Test: `bun test src/wizard && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-value-layer`
(all pass, step 6's cases included).

## Step 9: Contract and cases for `Same as:` with the new flags `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` (`#### mksync setup`: the `Same as:` bullet and the "This will" sentence),
`docs/design-layers.md` ("Open": the `kept on` item), `tests/parity/cases/setup-same-as-*/` (new),
`tests/parity/cases/setup-linked-no/`, `tests/parity/cases/setup-kept-on-retry/` (expect only).

- Contract: Decided 7 and 8. Design: the `kept on` Open item moves to its "Decided" with a pointer to this plan.
- `setup-linked-no` (answers `3` to a folder whose suggestion is `1`): its `Same as:` line gains
  ` --linked-folder '~/<folder>=no'` right after the bootstrap token.
- `setup-linked-flag-machine`, `-home-var` and `-last-wins` (step 2: answers other than the suggestion): their
  `Same as:` gains the folder's token, `'~/.config/parity/scripts=machine'` or `=no`.
- `setup-kept-on-retry` (answers `2`): `Same as:` gains ` --value-layer OTHER=machine` before any `--value`.
- `setup-same-as-replay`: `setup-linked-no`'s fixture, run with the flags of that case's new `Same as:` line plus
  `--yes` and no stdin → its `expect/state` and profile files are byte-identical to `setup-linked-no`'s (the test
  command diffs them).
- `setup-linked-yes` keeps its line: a suggestion taken isn't repeated.
- `expect/` written from the contract: `setup-linked-no` and `setup-kept-on-retry` fail today; the replay case and
  `setup-linked-yes` pass once step 5 and 8 are in (the flags exist; only the line is new).

Test: `bun run build && tests/parity/run.sh --engine dist/mksync 'setup-(same-as|linked|kept-on)'` (only
`setup-linked-no` and `setup-kept-on-retry` fail) and
`diff -r tests/parity/cases/setup-linked-no/expect/state tests/parity/cases/setup-same-as-replay/expect/state` (no
output).

## Step 10: `Same as:` repeats the new answers `[worker]`

Files: `src/wizard/setup-review.ts`, `src/wizard/setup-review.test.ts`, `src/wizard/setup.ts`.

- `LinkedAnswer` gets `readonly suggested: 1 | 3`; `SetupAnswers` gets
  `readonly layers: readonly { readonly placeholder: string; readonly layer: ValuePlace }[]` (the "kept on" answers,
  question order). `runSetup` fills both.
- `sameAsLine`: after the bootstrap token, ` --linked-folder <token>` per linked answer whose `choice` isn't
  `suggested` (`<token>` is `quoteToken(\`${path}=${LINKED_FOLDER_CHOICES[choice - 1]}\`, os)`), then
` --value-layer <token>`per layer answer`machine` (`quoteToken(\`${bareKey(placeholder)}=machine\`, os)`), then
the `--value` tokens as today.
- Unit cases: no new token when every answer is the suggestion; a `no` to a suggested folder → `'~/x=no'`; a
  `profile` to a folder suggested `no` → `'~/x=profile'`; a path with a space or `'` quoted per OS; a `machine`
  layer → ` --value-layer OTHER=machine` before `--value`; Windows quoting of the same tokens.

Test: `bun test src/wizard && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync 'setup-'`
(all pass).

## Step 11: Contract and help case `[inline: contract wording]`

Files: `docs/sync-contract.md` ("Help": the `mksync setup --help` block), `src/cli/help.test.ts`.

- Contract: Decided 9, the usage and two `Options:` lines, every line within 80 columns.
- `help.test.ts`: the setup help equals the contract block (as its other help cases do), and no line is over 80
  columns. Fails today.

Test: `bun test src/cli/help.test.ts` (the setup case fails).

## Step 12: Setup help lists both flags `[worker:low]`

Files: `src/cli/help.ts`.

- The usage lines and the two `Options:` lines of Decided 9, as the contract block has them, after `--value`.

Test: `bun test src/cli && bun run lint` (all pass).

## Step 13: Docs `[inline: user-facing docs]`

Files: `README.md`, `docs/daily-workflow.md`, `docs/configuration.md` ("Linked folders" pointer), `CHANGELOG.md`
(Unreleased).

- README and daily workflow: a scripted setup names every answer as a flag, with an example line using
  `--linked-folder` and `--value-layer` (redacted names: `work-tool-1-scripts`, `<OTHER>`), and `Same as:` as the way
  to repeat a setup on another machine.
- Configuration: a linked folder can be answered with `--linked-folder`.
- CHANGELOG: the two flags, `Same as:` repeating them, the choice lists' one home.

Test: `bunx prettier --check README.md docs/daily-workflow.md docs/configuration.md CHANGELOG.md docs/plan-friendly-2.md`
(clean) and `leak-scan` (green).
