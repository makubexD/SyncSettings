# Friendly mksync, phase 3: a real wizard at the terminal

Phase 3 of `docs/plan-friendly.md` (WIZ-5, 10, 11, 12, 13, 16, 17 and 19 of the 2026-11-29 audit). Branch
`ux/friendly-3`. Release `v1.9.0` after the finish, with the user's OK. Built in the `wizard` skill's order: the engine
behind a plain adapter first (every `setup-*` case green and unchanged), then the plain words, then review and cancel,
and last the terminal adapter. Piped output stays byte-exact as the contract fixes it; the terminal rendering never
reaches a shared case.

## Decided (proposed 2026-11-29, for the user's review)

1. **One engine, one table, two adapters.** `src/wizard/engine.ts` runs a step table (pure: no I/O, no timers). It
   talks to a `Prompter` port; `src/wizard/prompter-plain.ts` prints today's bytes, `src/wizard/prompter-terminal.ts`
   (step 13) prints the same words with layout. `src/wizard/setup-steps.ts` holds setup's table; `runSetup` keeps its
   checks before the scan and its summary and confirm, and asks every question through the engine.
2. **A step row** has the roadmap's columns: `id`, `asks` (the plain prompt, exact bytes), `title` (the terminal's
   short name: `profile`, `label`, `Claude`, `mode`, `your files`, `apps`, `folder ~/x`, `where <KEY> lives`,
   `<KEY>`), `kind` (`choice`, `text`, `yesno`, `value`), `flag` (`--profile`, …), `default` (the suggestion, or none),
   `validator` (the `setup-checks.ts` export, never a copy), `hint` (one line, never empty) and `when` (the step is
   askable for the answers so far). A row also says what a flag, `--yes` or a replaced record answers without asking,
   and what end of input does (take the suggestion, or stop).
3. **The table is worked out again after every answer.** `steps(state)` returns the rows still askable, in order;
   linked folders give one row per folder and values one per key, computed from the answers so far (`input.values` is
   async, so the table function is). So a `when` turning false drops a row, and the counter's total follows.
4. **Back and Change an answer** (terminal only; the plain adapter never returns back). Back restores the state from
   before the previous asked step and asks it again with its last answer as the default; back from the first asked step
   asks it again. Change an answer picks one asked step from a list, restores the state from before it, asks it, then
   walks the later rows: a row still in the table with a remembered answer its validator still takes gets that answer
   without asking, a new row is asked, a dropped row's answer is forgotten (answer 4 `stop` drops the bootstrap row);
   then the review again. With nothing asked (every answer from flags), Back and Change an answer print
   `Every answer came from a flag; nothing to change here.` and return to the review.
5. **Hints are terminal-only.** The plain adapter prints `asks` only, so the shared cases change only where the words
   change (step 6). A test fails on an empty hint.
6. **The plain words** (step 6) are the roadmap's table, unchanged, plus the hint lines; the counters `1/4` … `4/4`
   stay in the plain prompts. Push's "Move a change?", removal and new-settings questions get their hint lines with
   the terminal adapter when those questions move onto it (Decided 10), not in this phase.
7. **Review and run** (contract "Confirm"): the plain adapter keeps `[Y/n]` / `[y/N]` and today's lines. At a terminal
   the confirm is a menu, `1) Run  2) Back  3) Change an answer  4) Don't run`, default `1`, or `4` after a guard block
   or the replace list. `Don't run` is today's no: `Stopped: nothing was written.`, exit 0.
8. **Cancel and interrupt, both adapters.** Ctrl-C at a question or the review: `Cancelled: nothing was written.` on
   stdout, exit 130, nothing written. After the review the run steps go in order: `profile`, `record`, `push` (keep's
   export, when it runs), `import`, `bootstrap`. Ctrl-C there lets the running step end (a program it started gets the
   Ctrl-C too and may stop at once), starts nothing after it, and prints
   `Interrupted during <step>; not started: <steps>.` (`not started: none` when it was the last), exit 130. A failing
   run step keeps its `ERROR:` line and exit code and adds `Done: <steps>. Not started: <steps>.` on stderr after it.
   (The roadmap's `Interrupted after <step>` is reworded: the step may have been stopped by its own program, so
   "after" would claim it finished.)
9. **Cancel is an `AbortSignal`.** `SetupIo` gets an optional `signal`; `src/app/terminal.ts` aborts it on SIGINT (one
   `process.once("SIGINT")` per setup run, removed at close), and a pending `readLine` then resolves `undefined`. The
   engine reads end of input with an aborted signal as cancel; the run list checks the signal between steps. The shared
   runners can't send a signal, so Ctrl-C is covered by spawned tests (`src/app/setup.signal.test.ts`), not a shared
   case; the contract says so. Ctrl-C in the compiled Windows program goes under "Confirm on Windows".
10. **Push and pull's questions stay on today's code** this phase (roadmap item 6's "or stays on today's code"): they
    have no flag per question yet, and adding them would take this plan past 20 steps. They go in the design's "Open"
    list as the next adapter work.
11. **Terminal choice.** `isTerminal(io)` (exported from `src/wizard/style.ts`) is true when stdin and stdout are both
    terminals and `TERM` isn't `dumb`; tests inject it. Colour per the roadmap's Decided 5, per stream; UTF-8 boxes and
    symbols only on Windows Terminal (`WT_SESSION` set) or a UTF-8 locale (`LC_ALL`, `LC_CTYPE`, `LANG`, first set
    wins, holding `UTF-8` or `utf8`, any case) on Linux and macOS; else ASCII.
12. **`install.ps1` runs setup on the console** with `Start-Process -NoNewWindow -Wait -PassThru` and its `ExitCode`
    (no pipe, so the program sees a console and picks the terminal adapter, and nothing joins the function's return
    value), after `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)`. Arguments are passed as an array.

## Step 1: The step engine `[worker]`

Files: `src/wizard/engine.ts`, `src/wizard/engine.test.ts`.

- Types (Decided 1-4): `StepKind` (`choice | text | yesno | value`); `Question` (`asks`, `title`, `hint`,
  `choices?: readonly { label: string; hint?: string }[]`, `suggestion?: string`, `group: string`);
  `Step<S>` (`id`, `kind`, `flag`, `question(state)`, `given(state): S | StepStop | undefined` for an answer without
  asking, `read(text, state): { ok: true; state: S } | { ok: false; retry: string }`, `atEnd(state): S | StepStop`);
  `Table<S> = (state: S) => Promise<readonly Step<S>[]>`; `Reply` (`answer` with text, `back`, `end`); `Prompter`
  (`ask(question, place: { index: number; total: number; canGoBack: boolean; previous?: string })`, `retry(line)`,
  `endGroup(group)`, `note(line)`).
- `runSteps(table, initial, prompter, signal?)` → `{ kind: "done"; state; asked: readonly AskedStep[] }`,
  `{ kind: "stop"; stop }` or `{ kind: "cancel" }`. It keeps a history of `{ id, before, text }`. A group ends (the
  prompter's `endGroup`) when the next row's group differs or the table ends, only if a row in it was asked; a stop
  ends the open group first. `end` with an aborted signal is `cancel`.
- `changeAnswer(table, done, id, prompter, signal?)`: Decided 4's walk, same results.
- Unit cases (a three-row table of numbers): all asked in order; a `given` row isn't asked and isn't in `asked`;
  a retry calls `prompter.retry` and asks again; `end` takes `atEnd`; `back` at row 2 asks row 1 with `previous` set;
  `back` at row 1 asks row 1 again; a row whose `when` turns false is dropped and `total` shrinks; `changeAnswer` on
  row 1 re-applies row 3's remembered answer without asking, asks a new row, forgets a dropped one; a stop after an
  asked row calls `endGroup` before returning; an aborted signal at `end` → `cancel`.

Test: `bun test src/wizard/engine.test.ts && bun run lint` (all pass).

## Step 2: The plain prompter `[worker:low]`

Files: `src/wizard/prompter-plain.ts`, `src/wizard/prompter-plain.test.ts`.

- `plainPrompter(io: SetupIo): Prompter`: `ask` writes `question.asks`, reads one line, `trimAnswer`s it, returns
  `answer` (an empty line is `answer` with `""`), `end` at end of input; it never returns `back`, so `<` is an answer
  like any other. `retry(line)` writes `line` and a newline; `endGroup` writes one `\n`; `note` writes the line and a
  newline. No hint, no counter, no colour.
- Unit cases: the exact bytes of one asked question, a retry, an end of input, a group end; `<` comes back as an
  answer; a hint is never written.

Test: `bun test src/wizard/prompter-plain.test.ts && bun run lint` (all pass).

## Step 3: Setup's first rows on the engine `[worker:high: reasoning: 92 setup cases must stay byte-identical while the flow's control moves into the engine; the blank-line and stop-ordering rules live in runSetup's branches, not in a spec]`

Files: `src/wizard/setup-steps.ts` (new), `src/wizard/setup.ts`, `src/wizard/setup-steps.test.ts` (new).

- The rows `profile`, `label`, `claude`, `mode`, `existing`, `bootstrap` (Decided 2), their state type and their
  `given` (flags, `--yes`, a replaced record), moved from `runSetup` lines 877-1036. The `What differs` line is
  `existing`'s `before` text, printed also when a flag answers it. The retired-profile and shared-name stops, the
  `KEEP_PULL_ONLY` stops and the label refusal stay where they stop today, as `StepStop`s. Prompts keep today's
  constants. `runSetup` runs these rows through `runSteps` with `plainPrompter(io)`; linked folders and values stay on
  today's code.
- Unit cases: each row's `hint` is non-empty; `validator` is the `setup-checks.ts` export (`toBe` identity); the
  `bootstrap` row is absent after `existing` `stop` and when not offered; every existing `setup.test.ts` case passes
  unchanged.

Test: `bun test src/wizard && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-` (all
pass, no `expect/` changed).

## Step 4: Linked folders and values on the engine `[worker]`

Files: `src/wizard/setup-steps.ts`, `src/wizard/setup.ts`, `src/wizard/setup-steps.test.ts`.

- One `linked:<~/path>` row per folder `input.linkedFolders` returns, one `value-layer:<KEY>` row per `places`
  placeholder, one `value:<KEY>` row per value question, in today's order; `--linked-folder`, `--value-layer`,
  `--value` and `--yes` are their `given`. `ASK_HEADER` is the first `fill` row's `before`. `linkedAnswer`, `ask`,
  `answer` and `askValues`' asking loop go; `askValues`' `--yes` and `unasked` rules stay as pure helpers the rows call.
  `askChecked` stays exported only if another module imports it.
- Unit cases: a folder flag drops its row; `value-layer` rows come before `value` rows; an end of input at a value row
  stops with `ERROR: missing value for <KEY>`, exit 1, after the group's `\n`.

Test: `bun test src/wizard && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-` (all
pass, no `expect/` changed).

## Step 5: Parity, skip and validator tests `[worker:low]`

Files: `src/wizard/setup-steps.test.ts`.

- A scripted prompter (answers by step id). Cases, each with its result:
  - for each path through the tree (match → profile; new profile → label; existing `backup`, `keep`, `stop`; bootstrap
    offered and not; one linked folder `profile`, `machine`, `no`; one value-layer `machine`; one value typed), the
    outcome's `Same as:` line parsed by `parseCommand` gives flags that, run with `--yes`, produce the same record and
    profile (`toEqual`);
  - every row's flag given → no row asked, the same `Same as:` line;
  - a retry on each `choice` row says `Pick 1 to <n>.`; on a `value` row, `checkValue`'s reason;
  - the profile row's validator refuses a digit-only new name.

Test: `bun test src/wizard/setup-steps.test.ts` (all pass).

## Step 6: Contract and cases for the plain words `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` (`#### mksync setup`, "Values on a machine", "Linked folders"),
`tests/parity/cases/setup-*/expect/`, `tests/parity/cases/front-*setup*/expect/`.

- Contract: Decided 5 and 6, with the roadmap's wording table; each question's hint line listed beside it as
  "at a terminal".
- Every `expect/` that prints a changed prompt, rewritten by the rule (old prompt → new prompt, nothing else); the list
  of touched cases goes in the commit message.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setup-` (the rewritten cases fail on the old words
only, the others pass).

## Step 7: Reword the rows `[worker:low]`

Files: `src/wizard/setup.ts`, `src/wizard/setup-steps.ts`, `src/wizard/setup.test.ts`.

- The prompt constants and each row's `asks` and `hint` take step 6's contract words; unit expectations follow.

Test: `bun test src/wizard && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-` (all
pass).

## Step 8: Contract for cancel, interrupt and the review menu `[inline: contract wording]`

Files: `docs/sync-contract.md` (`#### mksync setup` "Confirm", "Then", a new "At a terminal"; "Front door" exit
codes), `tests/parity/cases/setup-*/expect/` (failing-run cases only).

- Contract: Decided 4, 7 and 8; exit 130 in the exit-code list ("cancelled"); a note that Ctrl-C is tested by spawned
  runs (Decided 9).
- Cases whose run step fails today (`grep -l "ERROR" tests/parity/cases/setup-*/expect/stderr` after a yes) get the
  `Done: …. Not started: ….` line by the rule.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setup-` (only the failing-run cases fail, on the new
line).

## Step 9: Ctrl-C at a question `[worker]`

Files: `src/app/terminal.ts`, `src/wizard/setup.ts`, `src/app/setup.ts`.

- Decided 9: `SetupIo.signal?`; `setupTerminal()` aborts it on SIGINT and resolves a waiting `readLine` with
  `undefined`; `close()` removes the listener. `runSetup` returns `{ ok: false; cancelled: true }` on the engine's
  `cancel` (and on an aborted signal at the confirm); the app prints `Cancelled: nothing was written.`, exit 130, and
  writes nothing.
- Unit cases (in `src/wizard/setup.test.ts`, a fake io with an aborted signal): cancel at question 1, at a value, at
  the confirm → the cancelled outcome.

Test: `bun test src/wizard src/app && bun run lint` (all pass).

## Step 10: Run steps in order, interrupt and failure lines `[worker]`

Files: `src/app/setup.ts`, `src/app/setup.test.ts`.

- After a yes, the writes of `runSetupCommand` (lines 787-866) become a list of named steps (`profile`, `record`,
  `push`, `import`, `bootstrap`, each present only when it runs) walked in order. Between steps an aborted signal
  stops with Decided 8's `Interrupted during …` line, exit 130. A step that fails returns its result with
  `Done: <steps>. Not started: <steps>.` added to stderr. Output order and the done line are otherwise unchanged.
- Unit cases: a signal aborted during `record` → `Interrupted during record; not started: import.`; aborted during the
  last step → `not started: none`; a failing `import` → its `ERROR:` and `Done: profile, record. Not started: none.`

Test: `bun test src/app/setup.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-`
(all pass, step 8's cases included).

## Step 11: Spawned Ctrl-C tests `[worker:low]`

Files: `src/app/setup.signal.test.ts` (new).

- Spawn `dist/mksync setup` with `HOME` a temp folder and a throwaway clone (as the shared cases build one), stdin a
  pipe. Cases: SIGINT while question 1 waits → stdout ends `Cancelled: nothing was written.\n`, exit 130, the temp HOME
  and the clone unchanged (a file list and `git status --porcelain` before and after); SIGINT at the confirm → the
  same; piped stdin with no SIGINT → today's bytes (plain adapter).

Test: `bun run build && bun test src/app/setup.signal.test.ts` (all pass).

## Step 12: Colour, UTF-8 and terminal choice `[worker:low]`

Files: `src/wizard/style.ts` (new), `src/wizard/style.test.ts` (new).

- `isTerminal({ stdinTty, stdoutTty, env })`, `colourOn(env, streamTty)`, `unicodeOn(env, platform)`, and
  `paint(on, style, text)` for `bold`, `dim`, `green`, `yellow`, `red` (ANSI SGR, reset after); Decided 11 and the
  roadmap's Decided 5.
- Unit cases: each colour row (`FORCE_COLOR=1` on a pipe → on; `FORCE_COLOR=0` and `false` → off; `NO_COLOR=1` → off;
  `NO_COLOR=` empty → by tty; `TERM=dumb` → off; both `FORCE_COLOR=1` and `NO_COLOR=1` → on); unicode for `WT_SESSION`,
  `LANG=en_US.UTF-8`, `LC_ALL=C` before `LANG=…UTF-8` → off, Windows without `WT_SESSION` → off; `isTerminal` false
  for either stream piped and for `TERM=dumb`.

Test: `bun test src/wizard/style.test.ts && bun run lint` (all pass).

## Step 13: The terminal prompter `[worker]`

Files: `src/wizard/prompter-terminal.ts` (new), `src/wizard/prompter-terminal.test.ts` (new).

- `terminalPrompter(io, style)`: a bold section title when the group changes (`Checking this machine`, `Your answers`,
  `Review`); `Step <index> of <total>: <title>`; the question's text without the plain choice list, then one choice
  per line (`  1) label   hint`), the suggestion marked; the hint dimmed, ending `(< goes back)` when `canGoBack`;
  `<` → `back` when `canGoBack` (on a `value` row only when `checkValue("<")` refuses it), else an answer; an empty
  `value` answer with no suggestion is asked again with `A value is needed here.`; the review menu (Decided 7) and the
  Change-an-answer list (`  <n>) <title>: <answer>`). ASCII or UTF-8 boxes per `style.unicode`.
- Unit cases (`style` all off, so plain text): the counter; one choice per line; the back hint present and absent; `<`
  on a choice, on a value `checkValue` takes, on a value it refuses; the review menu's default after a guard; the
  change list.

Test: `bun test src/wizard/prompter-terminal.test.ts && bun run lint` (all pass).

## Step 14: Setup picks its adapter `[worker]`

Files: `src/wizard/setup.ts`, `src/app/setup.ts`, `src/wizard/setup.test.ts`.

- `SetupInput.prompter?: "plain" | "terminal"`; the app sets it from `isTerminal` (Decided 11). With `terminal`,
  `runSetup` uses `terminalPrompter`, the review menu (Back, Change an answer through `changeAnswer`, Don't run) and
  Decided 4's note. Piped runs are untouched.
- Unit cases: Back from the review asks the last asked step; Change an answer on `existing` to `stop` drops the
  bootstrap and returns to the review; every answer from flags → the note, then the review; `Don't run` → the
  declined outcome.

Test: `bun test src/wizard && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-` (all
pass).

## Step 15: `install.ps1` runs setup on the console `[worker:low]`

Files: `install.ps1`, `docs/sync-contract.md` (the installer's setup line only).

- Decided 12, replacing lines 559-571's `& $program @setupArgs | Out-Host` and `$LASTEXITCODE`; PowerShell 5.1 rules
  (no `??`, no ternary). The `throw` on a non-zero code stays.

Test: `pwsh -NoProfile -Command '$null = [ScriptBlock]::Create((Get-Content -Raw install.ps1))'` (parses) and
`grep -c 'Out-Host' install.ps1` prints `0`. The VM run is step 19.

## Step 16: Contract and case for setup's help `[inline: contract wording]`

Files: `docs/sync-contract.md` (`#### mksync setup` help), `tests/parity/cases/help-setup/` (new: no case covers
`mksync setup --help` yet).

- The roadmap's item 7 sentence, wrapped within 80 columns, after `Options:`.
- `help-setup`: `mksync setup --help` → stdout the whole help text from the contract, exit 0, empty stderr.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync help-setup` (fails on the new lines only).

## Step 17: Setup help gains the terminal line `[worker:low]`

Files: `src/cli/help.ts`, `src/cli/help.test.ts`, `src/wizard/setup.ts` (only if its help text copy is the one
printed).

- Step 16's lines, byte for byte.

Test: `bun test src/cli && bun run build && tests/parity/run.sh --engine dist/mksync help-` (all pass).

## Step 18: Manual checks `[inline: needs a real terminal and the Windows VM]`

- Linux, in a throwaway clone with `HOME=$(mktemp -d)`: `./mksync setup` at a terminal: counter, `<` back, Change an
  answer, Don't run, Ctrl-C at a question and during the run, `TERM=dumb` (plain), `NO_COLOR=1`.
- Windows VM (`tests/windows-vm/vm.sh`): PowerShell 5.1 conhost and Windows Terminal: ASCII and UTF-8 boxes, colour,
  Ctrl-C → 130, `install.ps1` setup on the console. Results, and anything unconfirmed, under "Confirm on Windows" in
  `docs/design-layers.md`.

Test: the notes written in `docs/design-layers.md`.

## Step 19: Docs `[inline: user-facing docs]`

Files: `README.md`, `docs/daily-workflow.md`, `docs/design-layers.md` ("Open": push and pull's questions on the
adapter, Decided 10), `CHANGELOG.md` (Unreleased).

- README and daily workflow: what a first run looks like at a terminal (`<` back, Change an answer, Ctrl-C safe
  before the review), and that scripts and pipes get the plain lines.
- CHANGELOG: the engine, the plain words, the review menu, cancel and interrupt (exit 130), colour rules, the installer
  on the console.

Test: `bunx prettier --check README.md docs/daily-workflow.md docs/design-layers.md CHANGELOG.md docs/plan-friendly-3.md`
(clean) and `leak-scan` (green).
