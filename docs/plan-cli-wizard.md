# CLI and setup wizard, after the 2026-12-18 audits — spec V1

Started 2026-12-18. Spec-driven (`/feature`): this file is the spec and, once approved, the roadmap; each phase gets
its steps in `docs/plan-cli-wizard-<n>.md`. Status: **Done 2026-12-18**, released as `v1.17.0`. What stays true lives in
`docs/sync-contract.md` and `docs/design-layers.md` ("Decided in the CLI and wizard audits"); deferred items are in
that file's "Open" and in `TODO.md`.

Two audits ran on 2026-12-18, the first after sigil 0.11.0 made the `cli` and `wizard` skills load reliably:
`cli-auditor` on the whole `mksync` CLI (CLI-1 to CLI-8) and `wizard-auditor` on `mksync setup` (WIZ-1 to WIZ-6, ids
distinct from the 2026-11-22 and 2026-11-29 audits'). The user approved every finding, the four BREAKING ones
included (CLI-1 to CLI-4), and kept the arrow-key menus (clack) after phase 10 as `TODO.md` has them.

## Objective

A junior developer restoring settings on a fresh machine, or a script running `mksync`, can predict the next command
from help alone, can't pick the wrong profile by typing the obvious number, and gets one rule for "no terminal".

- **Users:** juniors at a terminal (Windows PowerShell 5.1 or Windows Terminal after `irm … | iex`, Linux bash), and
  scripts or Claude Code's `!` (no terminal).
- **Done when:** every success criterion below holds, `tests/all.sh` is green with the Windows VM layer, and a fresh
  `cli-auditor` and `wizard-auditor` pass on the result finds nothing new at UX severity or above.

## What changes

### Wizard (no BREAKING item)

| Id | Change |
|---|---|
| WIZ-2 | At a terminal, the profile question lists the suggested new profile as a marked last choice (`› new: work1`), so Enter and its number both pick it; `1` no longer silently means `personal` when the suggestion is new. Piped bytes unchanged. |
| WIZ-1 | A value question whose check accepts `<` doesn't show `(< goes back)`; back stays at the review. |
| WIZ-3 | `install.ps1` reports setup's exit 130 as `Setup was cancelled. Run mksync setup when ready.` and exits 130, not `setup failed`. It doesn't say nothing was written: Ctrl-C while setup writes leaves what its own `Interrupted during…` line names. `install.sh` already passes the code through. |
| WIZ-4 | The contract's setup usage block names `--reach`; a unit test fails when a setup value flag the parser accepts is missing from setup's help. |
| WIZ-5 | `--existing` help names the real default: `(default: backup; keep, or stop in pull-only, when this machine has changes)`. |
| WIZ-6 | Terminal step titles in plain words: `sharing` for reach, `sending changes back` for mode, the value's prompt for a value row. |

### CLI, additive

| Id | Change |
|---|---|
| CLI-5 | `push --message <msg>` as the long form of `-m`; every value option also accepts `--opt=value`; `--` ends options for the commands that take paths (`pull`, `push`, `diff`, `check`). |
| CLI-6 | `mksync profile list` and `mksync machine list`: one name per line on stdout, live ones only (retired left out), sorted; exit 0, 1 on a store error as `profile show`, 2 on a usage error. While the repo is public, `machine list` knows only this machine's record and says so on stderr, as `profile compare` does. |
| CLI-7 | Help topics that take arguments end with an `Examples:` block (`setting move`, `setup`, `pull`, `push`, `profile set`, `retire`); the top help's exit-code line names 130. |
| CLI-8 | setup help: `--claude <claude-mode>` and `--mode <push-mode>` instead of `<mode>` for both. |

### CLI, BREAKING (each in `docs/design-layers.md` "Open" as a migration before its code)

| Id | Change | Old form |
|---|---|---|
| CLI-1 | `mksync profile set <name> --reach all\|profile`. | `profile set <name> reach <v>` keeps working and prints `warning: 'mksync profile set <name> reach <v>' is deprecated and will be removed. Use 'mksync profile set <name> --reach <v>'.` on stderr. |
| CLI-3 | A stray positional is `ERROR: unexpected argument <arg>.`; an unknown option stays `Unknown option: <arg>` (the contract's wording); push's missing `-m` value is `ERROR: -m needs a value.` as commit's; every `ERROR:` line ends with a period. | none (message text) |
| CLI-4 | `--version` with anything after it is a usage error (exit 2); `--version` is accepted after a command as `--help` is; a repeated boolean flag (`--yes --yes`) is accepted by every command. Repeated value options keep today's rule. | none |
| CLI-2 | One no-terminal rule: a command that asks a question, run with stdin not a terminal, that reaches end of input **before reading any answer**, stops with `ERROR: <command> needs a terminal or --yes.`, exit 2, at that first question. Piped answers keep working; a piped `n` keeps each command's documented decline code. `setting move`'s up-front refusal is the same rule already. | Reverses `docs/plan-setup-hotfix.md` decision 3 (end of input at setup's `[Y/n]` is a no, exit 0) and the pull/push "end of input … exit 0". Why: a run with no terminal still writes nothing, but now says so with exit 2 and names `--yes`, instead of exiting 0 as if done. |

## Tech stack, commands, structure

Unchanged from `CLAUDE.md`: Bun 1.4.4, TypeScript, no new dependency. `bun run lint`, `bun test src`, `bun run build`,
`tests/parity/run.sh` (Linux) and `tests/parity/run.ps1 -Engine dist/mksync.exe` (Windows), `tests/all.sh` for
everything. Parsing and help in `src/cli/`, commands in `src/app/`, the wizard in `src/wizard/`, installers at the repo
root.

## Testing strategy

- **Contract first** (CLAUDE.md rule 2): the contract text and a shared case in `tests/parity/cases/` change before the
  code, `expect/` written from the contract. Help topics are held byte for byte by `src/cli/help.test.ts`.
- Unit tests (`bun test src`) for the parser (`src/cli/parse.test.ts`), the terminal prompter
  (`src/wizard/prompter-terminal.test.ts`) and the steps; terminal rendering never reaches a shared case.
- Each phase ends with a fresh `cli-auditor` or `wizard-auditor` pass on its delta, then a PR through `review-gate`.
- Manual (Not verified until run): the terminal rendering and Ctrl-C in the Windows VM (PowerShell 5.1 conhost and
  Windows Terminal) and on Linux.

## Boundaries

- **Always:** contract and shared case before code; old syntax keeps working with the deprecation warning; `leak-scan`
  before each commit; never test on the real machine (`HOME=$(mktemp -d)`, throwaway clone).
- **Ask first:** removing a deprecated form; any new dependency (`ts-add-package`); a change to `install.ps1` beyond
  WIZ-3; anything in `.github/workflows/` (outside auto-approval).
- **Never:** change an exit code or wording not listed above; prompts to stderr or `--no-input` (decided by the
  contract, `docs/plan-friendly.md` decision 3); real names, hosts or paths in a case.

## Success criteria

1. Every row above is in the contract, has a shared case or a unit test that failed first, and passes on Linux and in
   the Windows VM.
2. `mksync profile set work --reach all` works; the old form works and prints the warning; `profile-set-reach` holds
   both.
3. `mksync pull`, `push`, `setup`, `machine retire x` and `profile retire x` with stdin from an empty pipe exit 2 with
   `ERROR: <command> needs a terminal or --yes.` and write nothing; the same with a piped `n` keeps today's code.
4. On a fresh work machine at a terminal, pressing Enter or the marked choice's number at the profile question picks
   the suggested new profile.
5. `mksync --help` names 130; `profile list` and `machine list` exist and are in help.
6. `CHANGELOG.md` lists each change; a release follows the last phase.

## Phases (one PR each; order by risk)

1. **Wizard:** WIZ-1 to WIZ-6.
2. **CLI, additive:** CLI-5 to CLI-8.
3. **CLI, BREAKING wording and syntax:** CLI-1, CLI-3, CLI-4.
4. **CLI-2, the no-terminal rule:** alone, since it changes about 20 shared cases (`*-eof*`, `*-declined*`,
   `backup-empty-stdin`, `retire-declined`) and two installers' expectations.
5. **Release** and docs: `docs/daily-workflow.md`, README, design "Open" entries moved to decided.

Phase 1's validation pass (2026-12-18, `wizard-auditor`) found WIZ-7 and WIZ-8. WIZ-8, this table's WIZ-3 wording, is
fixed. **WIZ-7 kept as is (decided):** at a terminal the profile retry still says `Pick 1 to N` though the list shows
the `new:` line as N+1; the line is contract output for piped runs, where it is exact, and at a terminal Enter picks
the marked suggestion.

Phase 2's validation pass (2026-12-18, `cli-auditor`, ids local to that pass) found four low items: help after a `--`
that is a value option's value (fixed), the contract's wording for a value starting with `-` (fixed to the behaviour:
only `-m`/`--message` take one), and the top help's group lines (now both plural). **Kept as is (decided):** an `=`
form of an option another command takes is reported under the split name (`pull --profile=x` is
`Unknown option: --profile`), since the split doesn't know the command; and push's options keep their wider column
for `-m, --message <msg>`.

Phase 3's validation pass (2026-12-18, `cli-auditor`, ids local to that pass): `--version` after an unknown command
or as an option's value no longer prints the version (fixed); a repeated `--version` counts once; with the user's yes,
an `ERROR:` line that ends in a path or a command gets no period, since it would be copied with it. Not added: a shared
case for `--version` after a command, since the runner doesn't mask the version (unit tests cover it).

## Plan (tasks; the live checklist)

Each task is test-first: the contract line or test, run red, the code, the whole suite, the docs, one commit. Each
phase is one PR: `leak-scan`, `tests/all.sh` with the Windows VM layer, a fresh auditor pass on its delta, then
`review-gate`. A phase's detailed steps go in `docs/plan-cli-wizard-<n>.md` when it starts. ⚠ marks an installer or
a change `git revert` alone can't undo on a machine.

**Phase 1, wizard** (`docs/plan-cli-wizard-1.md`; files: `src/wizard/`, `src/cli/help.ts`, `install.ps1`, contract)

- [x] 1.1 WIZ-4: `--reach` in the contract's setup usage; a test that every setup value flag is in setup help. Docs:
      contract.
- [x] 1.2 WIZ-5 and CLI-8: setup help's `--existing` default and the `<claude-mode>`/`<push-mode>` placeholders. Docs:
      contract help block, help text.
- [x] 1.3 WIZ-1: no `(< goes back)` on a value row that takes `<` (`prompter-terminal.ts`). Docs: none (terminal
      rendering, not contract output; `docs/plan-friendly.md` already says only hints that accept `<` name it).
- [x] 1.4 WIZ-6: plain step titles (`setup-steps.ts`). Docs: none (terminal rendering).
- [x] 1.5 WIZ-2: the suggested new profile as a marked choice at a terminal (`setup-steps.ts`, `prompter-terminal.ts`,
      the profile step's tests). Docs: contract "mksync setup" terminal note.
- [x] ⚠ 1.6 WIZ-3: `install.ps1` reports a cancel (130) as a cancel; contract line. Docs: contract, CHANGELOG.
- [x] 1.7 `wizard-auditor` on the phase; `docs/plan-friendly.md` line 150 wording; CHANGELOG. Docs: CHANGELOG, plan.

**Phase 2, CLI additive** (files: `src/cli/parse.ts`, `src/cli/help.ts`, `src/app/`, `src/main.ts`, contract, cases)

- [x] 2.1 CLI-5a: `push --message`. Docs: contract, help.
- [x] 2.2 CLI-5b: `--opt=value` for every value option. Docs: contract "Front door"; design "Open" `=` entry closed.
- [x] 2.3 CLI-5c: `--` ends options for pull, push, diff, check. Docs: contract.
- [x] 2.4 CLI-6a: `mksync profile list` (case, parser, store read, help). Docs: contract, help, daily-workflow.
- [x] 2.5 CLI-6b: `mksync machine list`. Docs: contract, help, daily-workflow.
- [x] 2.6 CLI-7: `Examples:` blocks and 130 in the top help. Docs: contract help blocks, help.
- [x] 2.7 `cli-auditor` on the phase; CHANGELOG. Docs: CHANGELOG.

**Phase 3, CLI BREAKING wording and syntax** (first: the three "Open" migration entries in `docs/design-layers.md`)

- [x] 3.1 CLI-1: `profile set <name> --reach`, the old form with its warning (case `profile-set-reach` both ways).
      Docs: contract, help, daily-workflow, design "Open".
- [x] 3.2 CLI-3a: `ERROR: unexpected argument <arg>.` for stray positionals, every parser. Docs: contract, cases.
- [x] 3.3 CLI-3b: push's `ERROR: -m needs a value.`; every `ERROR:` line ends with a period. Docs: contract, cases.
- [x] 3.4 CLI-4: `--version` strictness and position; repeated booleans accepted everywhere. Docs: contract.
- [x] 3.5 `cli-auditor` on the phase; CHANGELOG (BREAKING section). Docs: CHANGELOG.

**Phase 4, CLI-2 the no-terminal rule**

- [x] 4.1 Inventory: every question the program asks, its reader, and every shared case that ends input before the
      first answer; written into `docs/plan-cli-wizard-4.md`. Docs: plan.
- [x] 4.2 Contract: the rule in "Front door", each command's section, design "Open" → decided (reverses
      `docs/plan-setup-hotfix.md` decision 3, noted there). Docs: contract, design, hotfix plan.
- [x] ⚠ 4.3 One reader rule in the code (shared helper), with the cases' `expect/` rewritten from the contract. Check
      `install.sh`, `install.ps1` and `bootstrap/linux.sh` never run an asking command without a terminal. Docs: help
      line 62, CHANGELOG.
- [x] 4.4 `cli-auditor` and `wizard-auditor` on the phase. Docs: none.

**Phase 5, release**

- [x] 5.1 Docs sweep (README, `docs/daily-workflow.md`, `CLAUDE.md` if a rule changed), the docs-drift check, and the
      `/feature` close-out: this file's still-true facts move to the contract and design, this file is marked Done.
- [x] 5.2 `v1.17.0`: package.json, CHANGELOG (CLI-2 first), tag, release run checked.

### Risks

| Risk | Impact | Mitigation |
|---|---|---|
| CLI-2 changes ~20 shared cases at once | High | Its own phase and PR, inventory first, `expect/` from the contract, Windows VM run |
| WIZ-2 changes what Enter picks at a terminal | Medium | Piped bytes unchanged; a unit test for Enter and for the number; manual VM check |
| Error-wording changes (CLI-3) break expect files across many cases | Medium | One task per wording; the parity runner on Linux and Windows after each |
| A help topic drifts from the contract | Low | `help.test.ts` holds every block byte for byte |

## Out of scope (deferred)

- Arrow-key menus (clack): `TODO.md`, after phase 10.
- `mksync help <cmd>`, "did you mean": already in `docs/design-layers.md` "Open".
- `machine show [<name>]`: CLI-6 covers finding names; showing another machine's record waits for a need.
- `--format json`: no command has asked for it.
- A shared declaration table for parser and help (readiness R1 "part"): WIZ-4's test covers the drift it causes.
- Removing the deprecated `profile set … reach` form: needs its own yes.

## Decided (approved 2026-12-18)

1. **Version:** `v1.17.0`, with CLI-2 called out first in the CHANGELOG (the repo has no outside users yet).
2. **The deprecated `profile set … reach` form** goes no sooner than phase 10 is done and every machine runs the new
   version, and only with its own yes.
