# Friendly mksync: a wizard a beginner can trust

Started 2026-11-29. The user asked for the next work to make `mksync` "more fancy and for dummies, a stronger
wizard", before anything else, with the switch to a private repo last. A wizard audit (2026-11-29, `wizard-auditor`,
findings WIZ-1 to WIZ-20 below, distinct from the 2026-11-22 audit's ids in `docs/plan-setup-wizard.md`) found one
unsafe default, a review that doesn't say what will happen, jargon in every question, no back or "change an answer",
and no visual hierarchy. Its phase 2 ("a friendlier setup") was never planned; this roadmap takes it over.

The plan was then validated against the project's two skills: `wizard` (WZ-P1 to WZ-P15: build order, engine-ready
code in phase 1, Ctrl-C and review semantics, the test list) and `cli` (CLI-P1 to CLI-P13: the exit-code line, `--yes`
on a first run, retry wording, colour order, the new flags' names and rules). Their changes are in this file and in
`docs/plan-friendly-1.md`.

## Decided (proposed 2026-11-29, for the user's review)

1. **Safety and clarity first, looks second.** Phase 1 fixes what can hurt or confuse (the first-run default, the
   review, the next step) in the text every run prints. The terminal UI comes after, on top of fixed wording.
2. **One wording, two renderings.** Piped runs (the shared cases, scripts, CI) keep plain lines, byte-exact as the
   contract fixes them. A run where stdin and stdout are both a terminal gets the same words with layout, colour,
   hints, a true step counter and back. One exported `isTerminal(io)` in `src/wizard/` makes that choice (tests inject
   it; `TERM=dumb` picks plain). The terminal rendering never reaches a shared case, so it isn't contract output; the
   words are.
3. **Prompts stay on stdout.** The project contract ("Layout") wins over the skills' stderr rule, as the 2026-11-22
   audit already recorded (its WIZ-5, "Not planned"). `ERROR:` lines stay on stderr.
4. **No dependency for phase 3.** The terminal rendering is line-based (bold, colour, one choice per line, `<` for
   back, a review menu), so it works through pipes, in PowerShell 5.1 and under `TERM=dumb`. Arrow-key menus are
   phase 4, and only after a Windows VM check and `ts-add-package`.
5. **Colour rules**, per stream, first match wins: `FORCE_COLOR` set (`0` or `false` → none, anything else → on);
   `NO_COLOR` set and non-empty → none; `TERM=dumb` → none; else on only when that stream is a terminal. Meaning is
   never carried by colour alone: every coloured word also reads on its own. Phase 3's unit tests cover each row, both
   variables set, and `FORCE_COLOR=0`.
6. **Boxes and symbols stay ASCII** unless the terminal is known to show UTF-8 (Windows Terminal, a UTF-8 locale on
   Linux and macOS). PowerShell 5.1's conhost gets ASCII.
7. **New flags are spelled right the first time** (phase 2), so nothing needs a rename later: `--linked-folder` and
   `--value-layer`, not `--linked` and `--value-place` (`linked` names the entry field, `layer` is the CLI's word for
   profile/machine as in `setting move --to`, and `keep` already means `--existing keep`).

## Phase 1: a safe, clear first run

**Done 2026-11-29** (`docs/plan-friendly-1.md`, branch `ux/friendly-1`); the `v1.7.0` release follows the merge.

The final review (commit 1611532) added GNOME settings to the replace list, a fetch deadline before the scan and
four shared cases; three leftovers (diverged clone message, doctor after a fast-forward, the retry's reason) are in
the design's Open list.

Plan: `docs/plan-friendly-1.md`. Release `v1.7.0`. Changes contract output (the user's review of that plan is the
yes for WIZ-1, 2, 3, 4, 6 and 7 and CLI-P1, P2, P3 and P10).

- **WIZ-3:** `mksync status` on a machine with no record says `Next: mksync setup`.
- **WIZ-1:** a first run (no sync point) that would replace files lists them and asks `[y/N]`; `--yes` still prints
  the list.
- **WIZ-2:** setup's review says what will happen: record, files, apps, folders.
- **WIZ-4:** the checks inside setup don't tell the user to run something else.
- **WIZ-15:** setup ends with what to do next; a piped stop names `--yes`.
- **WIZ-9, WIZ-14, P3 (validators):** one `src/cli/setup-checks.ts` for the parser and the wizard; a typed value is
  checked like `--value`, with its own retry line; retries say what is allowed; "kept on" accepts 1 or 2 only.
- **WIZ-6, WIZ-7:** push no longer says "run mksync push" in the middle of a push; the removal stop line is plain;
  the commit box closes; top-level help says what a "no" exits, command by command.
- New logic lands in pure functions (`src/wizard/setup-review.ts`) the phase 3 engine will call, not in `runSetup`.

## Phase 2: every answer has a flag

**Done 2026-11-29** (`docs/plan-friendly-2.md`, branch `ux/friendly-2`); the `v1.8.0` release follows the merge.

The final review fixed last-wins for a folder spelled two ways (the parser now keeps every `--linked-folder`), a
flag path must read whole as one folder, and a home with a one-letter user reads as the home. Windows spellings of a
linked folder (drive-letter case, the MSYS form) are under "Confirm on Windows" in the design.

Plan: `docs/plan-friendly-2.md` (13 steps, drafted 2026-11-29, for the user's review). Release `v1.8.0`. Adds to the contract; changes no
existing output except `Same as:`.

- **P3 (choices):** setup's choice lists (`--claude`, `--mode`, `--existing`) move into `src/cli/setup-checks.ts`,
  used by the parser and the wizard.
- **P1:** `--linked-folder <path>=profile|machine|no`, repeatable, last wins per folder. Split at the **last** `=`;
  `<path>` matches a found folder in the `~/` form, the absolute form or the form the `.bashrc` line names, after the
  separator rules of "Linked folders"; `Same as:` prints the `~/` form, quoted as other tokens are. Refusals:
  `ERROR: --linked-folder must be one of profile, machine, no.` (exit 2); `ERROR: --linked-folder <path>: no linked
folder here` (after the scan; the plan pins exit 1 or 2).
- **P2:** `--value-layer <KEY>=profile|machine`, repeatable, last wins, the KEY with or without `<>` as `--value`
  takes it. Refusals: `ERROR: --value-layer needs KEY=profile|machine.`, `ERROR: --value-layer <KEY>: no rule uses
this placeholder`, `ERROR: --value-layer <KEY>: the value table keeps it on <layer>` for the fixed keys,
  `ERROR: --value-layer must be one of profile, machine.`
- **WIZ-8:** `Same as:` repeats every answer: the two new flags after `--bootstrap`, before `--value`, whenever the
  answer differs from the suggestion.
- For each new flag: the usage lines in the contract's `#### mksync setup` and in `mksync setup --help` (within 80
  columns), one `Options:` line with its choices, default (the suggestion) and "repeat for each"; both added beside
  `--value` as the repeatable exceptions to "a repeated flag is exit 2"; `--yes` without it takes the suggestion, as
  today; shared cases for each refusal (exit 2, stderr, empty stdout) and for a `Same as:` line run again with
  `--yes` writing the same record. Closes the design "Open" item on `--keep-on-machine`.

## Phase 3: a real wizard at the terminal

**Done 2026-11-30** (`docs/plan-friendly-3.md`, branch `ux/friendly-3`); the `v1.9.0` release follows the merge.

Plan: `docs/plan-friendly-3.md` (19 steps, drafted 2026-11-29, for the user's review). Release `v1.9.0`. Built in the `wizard` skill's order, each slice test-first.

1. **Engine (WIZ-19):** setup's questions as a step table run by a small engine, behind a Prompter port with a plain
   adapter that prints today's bytes (every `setup-*` case green, unchanged). The table's columns are
   `step | asks | kind | flag | default | validator | hint | when`; every row has a hint (a test fails on an empty
   one). Rows: profile, label, name/replace, claude, mode, existing, bootstrap, linked (per folder), value-layer (per
   key), value (per key). The tree: record match → profile → (new profile? label) → claude → mode → existing →
   (not stop? bootstrap) → linked → value-layer → values → review.
2. **Plain words (WIZ-5, WIZ-16):** the table's `asks` and `hint` cells reworded, and the cases by the rule (contract
   output). Proposed, for the user to change:

   | Today                                                        | Proposed                                                                                  |
   | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
   | `What is this machine for?`                                  | `Which settings group should this machine use?`                                           |
   | `Push with a preview, or pull only?`                         | `Can this machine send changes back? 1) yes, I review each one first 2) no, only receive` |
   | `3) stop` (question 4)                                       | `3) don't touch my files now`                                                             |
   | `Write the record and apply?`                                | `Save these choices and copy the settings?`                                               |
   | `Sync it as a folder? 1) this profile 2) this machine 3) no` | `Sync this folder too? 1) on every <profile> machine 2) only here 3) no`                  |
   | `<KEY>: kept on 1) this profile 2) this machine`             | `Where should <prompt> be remembered? 1) every <profile> machine 2) only here`            |
   | `Enter values to fill the placeholders in the config files:` | `A few settings need a value for this machine:`                                           |

   Push's "Move a change?", removal and new-settings questions get one hint line each.

3. **Review and run (WIZ-11):** the review offers Run, Back, Change an answer and Don't run. `Don't run` is today's
   decline (`Stopped: nothing was written.`, exit 0 as the contract keeps it); Ctrl-C at a question or the review is a
   cancel: `Cancelled: nothing was written.`, exit 130. After the review, the run steps (record, values, import,
   bootstrap, linked folders) go in order; Ctrl-C finishes the current step, runs nothing after it, prints
   `Interrupted after <step>; not done: <steps>` and exits 130; a failing step prints what ran and what remains. Both
   adapters handle Ctrl-C, since it reaches a piped run too.
4. **Terminal adapter (WIZ-13, WIZ-12, WIZ-10), last:** sections with bold titles ("Checking this machine", "Your
   answers", "Review"), one choice per line with its hint, colour per Decided 5, and a counter of the steps still
   askable (`Step 5 of 7: values`), worked out again after each answer so a flag or a `when` turning false shrinks the
   total. `<` goes back on choice, name and label questions; on a value question only when the value's check would
   refuse `<`, else back is at the review; each hint that accepts `<` says `(< goes back)`. An empty required value is
   asked again instead of stopping.
5. **Windows (WIZ-17):** `install.ps1` runs setup on the console instead of through `| Out-Host`, and sets UTF-8
   output, so Windows' first run gets the terminal rendering.
6. **Push and pull's questions on the same adapter**, each only after it has a flag (readiness R2); one without a flag
   gets it first, as P1 and P2 did, or stays on today's code.
7. **Help:** `mksync setup --help` gains: "Asks only what no flag gives. At a terminal, `<` goes back and the review
   lets you change an answer. Scripts: pass every answer as a flag, with `--yes`."

Tests the phase 3 plan lists, each case with its result: parity (for each path through the tree, `plan(answers)`
equals the `Same as:` line and `parse.ts` accepts it); given flags skip their steps and still show in `Same as:`;
back (previous answer as the default; back from step 1 asks it again; review → Back goes to the last asked step);
with every value from flags, Back and Change an answer show a note and return to the review; a changed answer prunes
stale ones (answer 4 `stop` turns the bootstrap off); each step's validator is the `setup-checks.ts` export (identity);
cancel at every step → 130 and the temp HOME and clone unchanged; a failing run step reports what ran and what
remains; a spawned run with piped stdin gets the plain adapter and today's bytes. Manual, in a real terminal: Linux
(`HOME=$(mktemp -d) ./mksync setup` in a throwaway clone: `<`, Change an answer, Ctrl-C at a question and during the
run, `TERM=dumb`), and the Windows VM in PowerShell 5.1 conhost and Windows Terminal (ASCII and UTF-8 boxes, colour,
Ctrl-C 130, `install.ps1` without `| Out-Host`).

## Phase 4: arrow keys (optional)

Plan written only if a Windows VM check (the first step of its `TODO.md` item) shows raw mode works in the compiled
Windows program. Select menus with the
arrow keys, through `@clack/prompts` (vetted with `ts-add-package`) or a small raw-mode reader of our own, behind the
same adapter. Falls back to phase 3's lines wherever raw mode isn't available. Tracked in `TODO.md` (2026-12-17), so
it isn't lost again.

## After this roadmap, in order

1. `docs/plan-profile-isolation.md` phases 2 and 3 (modules choose their profiles; checks and finer merges).
2. The phase 1 leftovers in `docs/design-layers.md` "Open" (block keys unescaped, `dir` removals not asked, `import`
   side files kept in a profile not read by the diff).
3. **Last:** the switch to a private repo (`docs/plan-work-machines.md` step 13), when the user says so.

## Open, for later plans

- Whether any sanitize placeholder holds a secret (a token or password). If one does, it needs a hidden prompt and
  must never appear as `--value` in `Same as:`.
- `mksync status --format json` (and `check`, `diff`) if a script ever reads them.
- `mksync help <command>` and "did you mean" suggestions (already in the design's "Open").

## Not planned

- Prompts on stderr, and refusing to read piped answers (Decided 3).
- Changing a declined setup's exit code from 0 to 1 (phase 1 rewords the help instead).
- The other interactive entry points (`setting move`, the commit questions, `machine`/`profile retire`) until phase
  3's adapter exists; they move onto it in phase 3 if they have flags (item 6), else in a later plan.
