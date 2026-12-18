# CLI-wizard phase 4: CLI-2, the no-terminal rule

**Done 2026-12-18** (PR #180). The rule lives in `docs/sync-contract.md` ("No terminal"); what changed after the
audits (the line drops `or --yes` where it wouldn't help; the installers match setup's own line) is in
`docs/design-layers.md` ("Decided in the CLI and wizard audits").

Steps for phase 4 of `docs/plan-cli-wizard.md`. Task 4.1, the inventory, follows (2026-12-18, read-only research on
`master` at f74ee200). Decisions taken from it are recorded in "Decided" at the end once the user answers.


Read-only research on `master` at f74ee200. All paths are relative to `C:\WorkspaceMaku\SyncSettings`. "EOF" means
end of input before any answer, with stdin not a terminal. "Not verified" marks an inference that the code or a case
does not show directly.

## 1. Every question the program asks

The questions are grouped by command, in the order a run reaches them. "Reader" names the function that supplies the
line (section 2). "--yes skips" says whether `--yes` asks nothing at that site.

### setup (`src/app/setup.ts` wires; `src/wizard/` asks)

The prompter is plain unless stdin and stdout are both terminals and `TERM` is not `dumb` (`src/app/setup.ts:217-231`).
So with stdin not a terminal, every setup question below goes through `plainPrompter` (`src/wizard/prompter-plain.ts:10-18`).
That prompter reads `setupTerminal({cancelOnInterrupt:true})` (`src/app/setup.ts:814`). EOF gives `{kind:"end"}`, and
the engine then calls the row's `atEnd` (`src/wizard/engine.ts:245-249`). Ctrl-C also ends `readLine` with `undefined`,
but `cancelled()` is checked first (`engine.ts:246`, `src/wizard/setup.ts:987`).

Before the first question, setup has already run the doctor (`src/app/setup.ts:758`), fetched and fast-forwarded the
clone (`:771`), scanned (`:799`), read the differ (`:800`) and run the value suggestion sources.

| Question (text / constant) | file:line | EOF today | Piped `n` / no today | `--yes` skips |
|---|---|---|---|---|
| Q1 `1/4 Which settings group should this machine use? [<s>]` (`Q1`) | `src/wizard/setup-steps.ts:54`, row `:386-433` | Takes the suggestion (`atEnd: suggested`, `:432`). With no suggestion: `ERROR: missing --profile`, exit 2 (`:381-384`, `:396`) | `n` is a profile-name answer (a new profile `n`) | yes; with no match/guess it stops `ERROR: missing --profile`, exit 2 (`:413-420`) |
| Label ` Label for <p>, to find it in lists (optional): ` | `setup-steps.ts:441-461` | No label (`:461`) | `n` becomes the label (not verified) | yes |
| Reach ` Should changes made on this machine go to all your machines by default? [Y/n]/[y/N]` | `setup-steps.ts:476-502` | Takes the suggestion (`:502`) | `n` saves reach `profile` (contract `:2757`) | yes |
| Q2 Claude, Q3 mode, Q4 existing (`choiceRow`) `… [<n>] ` | `setup-steps.ts:528-566`, `:569-623` | Takes the suggestion (`:565`). Q4 `keep` in pull-only stops with `KEEP_PULL_ONLY`, exit 1 (`:615-618`) | `n` is not a number: `Pick 1 to <n>.`, asks again (`:560-562`) | yes |
| Bootstrap `  Also restore apps and packages from packages/linux (uses sudo)? [y/N] ` (`BOOTSTRAP_QUESTION`) | `setup-steps.ts:63-64`, `:628-655` | No (`:654`) | No | yes (`:649-651`) |
| Linked folder `… [<n>] ` | `setup-steps.ts:660-704` | Takes the suggestion (`:704`) | `n` gets a retry (not verified) | yes |
| Value-layer `Where should <P> be remembered? 1) … 2) only here [1]` | `setup-steps.ts:748-782` (`PLACE_RETRY` `:738`) | `profile` (`:782`) | `Pick 1 or 2.`, asks again | yes |
| Value `<prompt> (<files>): ` | `setup-steps.ts:823-906` | `ERROR: missing value for <KEY>`, exit 1 (`:824-826`, `:905`) | `n` is taken as the value | yes, takes the guess; with no guess, exit 2 (`:866-876`) |
| Confirm `Save these choices and copy the settings? [Y/n] ` / `Save these choices? [Y/n] ` / `… [y/N] ` (`CONFIRM_QUESTION`, `CONFIRM_STOP_QUESTION`, `CONFIRM_GUARDED_QUESTION`) | `src/wizard/setup.ts:329-338`, `plainConfirm` `:964-1001` | `Stopped: nothing was written. Run it again with --yes to apply without asking.` (`STOPPED_EOF_LINE` `:344-345`), or `Stopped: nothing was written.` after a guard block (`:990-995`); exit 0 (`src/app/setup.ts:845-846`) | `Stopped: nothing was written.`, exit 0 (`:998-999`) | yes; after a guard block, `--yes` refuses with exit 1 (`:974-978`) |
| Terminal-only: review menu, change list, terminal prompter | `src/wizard/prompter-terminal.ts:154-156`, `:221-223`, `:263-265`; `setup.ts:1034-1053` | `end` gives the EOF stop line, exit 0 | n/a | n/a. These only run when stdin is a TTY, so CLI-2 never reaches them |

### pull (`src/app/pull.ts`, wired in `src/main.ts:448-494`, one `setupTerminal()` at `:453`)

Before the first question, the clone is fetched and fast-forwarded (`pull.ts:189-196`).

| Question | file:line | Reader | EOF today | Piped `n` today | `--yes` skips |
|---|---|---|---|---|---|
| Value questions (header `ASK_HEADER` `src/core/values/hydrate.ts:387-388`, then `<prompt> (<files>): `) through `askPushValues(…, unansweredGoesOn=true)` | `pull.ts:201-210` → `main.ts:458-465` → `src/app/export.ts:1384-1427`, `:1290-1324` | `setupTerminal` | Saves nothing, writes `\n` and goes on (`export.ts:1397-1404`). The later guard decides; case `pull-guard-value-eof` gives the could-not-tell line, exit 1 | `n` is saved as the value | yes (`pull.ts:201`) |
| `  Apply these changes? [Y/n] ` (`APPLY_QUESTION`) | `pull.ts:104`, `:263` | `askTerminalQuestion` `main.ts:278-285` with `yesNoAnswer` `src/core/answer.ts:60-72`, defaults `{empty: terminal, end:false}` (`pull.ts:106-108`) | `  Nothing applied.`, exit 0 (`pull.ts:264-265`) | Same, exit 0 | yes |
| `  Apply these changes? [y/N] ` (`FORCE_QUESTION`, `--force`) | `pull.ts:112`, `:262` | same, `DEFAULT_NO` | `  Nothing applied.`, exit 0 | Same | yes |
| Children: the import (`runImport`, `pullImportCommand(false, true, …)`, so `--force` and no overwrite question) may ask value questions again | `main.ts:468-472`, `src/app/guard.ts:130-146` | the same `setupTerminal` | As import, below | | `--yes` runs no source (`src/app/import.ts:201-209`) |

### push (`src/app/push.ts`, wired in `src/main.ts:495-600`, one `setupTerminal()` at `:499`)

Order of a run: fetch, and fast-forward when it is safe (`push.ts:918-924`); value questions; picker; export questions
(new settings, moves, removals, first backup); the export writes the repo folder; PR question; commit.

| Question | file:line | Reader | EOF today | Piped `n` today | `--yes` skips |
|---|---|---|---|---|---|
| Value questions (`askPushValues`, `unansweredGoesOn=false`) | `push.ts:934`, `main.ts:521-527`, `export.ts:1290-1324` | `setupTerminal` | `missing value for <P>: run mksync push or pull in a terminal to enter it`, exit 1 (`export.ts:1317-1318`, `:1397-1400`; `hydrate.ts:25-27`) | `n` becomes the value | yes; an unknown value stops (`export.ts:1405-1408`) |
| Picker (no sync point) `  Send this machine's version (s), take the repo's (r) or skip (k)? [s/r/k] ` (`CHOICE_QUESTION`) / keep variant | `push.ts:189-198`, `:215-217`, `askOneChoice` `:511-530`, `pickFirstSync` `:558-614` | `askChoice` `main.ts:564-567` | `k` for that file and every one after; with every file skipped, `  Nothing to send.`, exit 0 (`push.ts:590-613`, `:971-977`) | `  Pick s, r or k.`, asks again (`:528`) | yes (`yesFirstSync` `:637-678`) |
| New settings `Where does it go? 1) … [<s>] ` / `Where do 2 and 3 go?` | `src/cli/ask.ts:30-42`, `askOne` `:69-94`; `export.ts:454` | `setupTerminal` | Takes the suggestion (`ask.ts:77-80`) | `Pick 1 to 4.`, asks again (`:81-84`) | yes (`export.ts:1695-1696`) |
| Wider confirm `That's wider than the suggestion (…). Send it to …? [y/N] ` | `ask.ts:46-51`, `:89-92` | same | Asks the question again, then EOF takes the suggestion | Asks again | yes |
| `Move a change? Type its number, or press Enter to go on: ` (`MOVE_QUESTION`) and `Move it to? … [<n>] ` | `push.ts:268-269`, `askMoves` `:332-374`, `export.ts:764-855` | `setupTerminal` | Goes on, writes `\n` (`push.ts:345-351`, `:361-364`) | `Pick 1 to <n>.`, asks again (`:320`) | yes (`export.ts:1603`) |
| `  Change <n> removes <path> on this machine. Remove it from <group> too? [y/N] ` | `push.ts:439`, `askRemovals` `:412-459`, `export.ts:915-967` | same | No: kept for the profile, or for a whole file the stop line `  Nothing sent: restore <path> …`, exit 1 (`push.ts:445-451`, `export.ts:941-949`) | Same as EOF | yes (`push.ts:418-436`) |
| First backup `Keep which? 1) the repo's  2) this machine's [1] ` (`KEEP_WHICH`) | `export.ts:1068`, `askBackupQuestions` `:1082-1106` | same | Repo's (`:1093-1096`) | `Pick 1 to 2.`, asks again | yes (`:1115-1117`) |
| `  Open a PR with these changes? [y/N] ` (`PR_QUESTION`) | `push.ts:262`, `:1030-1044` | `askTerminalQuestion`, `DEFAULT_NO` | Declined: the repo folder is put back, `  Nothing sent; the repo folder is as it was.`, exit 0, or `  Kept in the repo. …`, exit 0 (`push.ts:776-787`) | Same | yes (`:1025-1026`) |
| Commit's public name `  Public name for this machine's push branches [<s>]: ` | `src/app/commit.ts:248-251`, `:299-307` | `askOnTerminal` (`commit.ts:260-273`) | Never read without a TTY stdin. It returns `undefined`, then `ERROR: machine <name> has no public name yet; run mksync push in a terminal to set one.`, exit 1 (`:242-244`, `:305-306`, `:591`) | n/a without a TTY | yes, takes the suggestion (`:302-304`) |
| Commit's legacy alias, no record: `  Machine alias for branch names (e.g. laptop, desktop): ` | `commit.ts:108-109`, `:336-348` | inline `readline/promises` | Without a TTY: `NO_ALIAS` `ERROR: no machine alias set. Run: git config syncsettings.machine <alias>`, exit 1 (`:105-106`, `:336-337`) | n/a | no (not verified) |

### export (hidden command; `push` runs it; `executeExport` `src/app/export.ts:1537`, own `setupTerminal()` at `:1549` unless shared)

| Question | file:line | EOF today | Piped `n` | `--yes` |
|---|---|---|---|---|
| Value questions | `export.ts:1551-1559` → `:1290-1324` | Missing-value line, exit 1 | `n` becomes the value | skips |
| New settings and wider confirm | `export.ts:1773-1780` → `:420-478` → `ask.ts` | Suggestion | `Pick 1 to 4.` | skips |
| First backup | `export.ts:1665-1677`, `:1736-1746` | Repo's side | `Pick 1 to 2.` | skips |
| Moves and removals (only when push runs it, `moves`) | `export.ts:1603-1634`, `:1794-1816` | As push | As push | As push |
| Up-to-date `  Repo is <n> commit(s) behind origin/master. Pull now (git pull --ff-only)? [Y/n] ` | `src/core/plan/uptodate.ts:22-24`; asked only when stdin and stdout are TTYs (`:76-78`; `src/app/run.ts:46-69`) | Never asked without a terminal: a WARNING line and the run goes on | n/a | n/a |

### import (hidden command; `pull` runs it; `runImport` `src/app/import.ts:187-213`)

| Question | file:line | Reader | EOF today | Piped `n` | `--yes` / `--force` |
|---|---|---|---|---|---|
| Value questions | `import.ts:150-165` | `ImportIo.readLine`: `defaultImportIo` (`stdinLines`) standalone, the pull/push `setupTerminal` as a child (`main.ts:806`) | Answer `""`. With no default this stops with the missing-value plan, exit 1 (cases `values-record-missing`, `pull-suggest-eof`) | `n` becomes the value | `--force` does not skip value questions; pull `--yes` runs no source |
| `  Overwrite <file>? [Y/n] ` | `import.ts:123-125`, `:175-178` | same | **Yes**: overwrites, `.bak` kept (contract `:280-284`, `:3687`). The planned answers are passed to `importPlan` (`:179`) | No: the file is left | `--force` skips it |
| Up-to-date | as export | | Never asked without a terminal | | |

### Other commands

| Command | Question | file:line | Reader | EOF today | Piped `n` | `--yes` |
|---|---|---|---|---|---|---|
| `machine retire` / `profile retire` | `Retire machine <n>? It can't push after this. [y/N] ` / `Retire profile <n>? A first run won't offer it after this. [y/N] ` | `src/core/machine/retire.ts:23-30`; `src/app/retire.ts:45-55` | `setupTerminal` + `isYes` (`retire.ts:14-20`) | `Nothing retired.`, exit 1 | Same, exit 1 | skips |
| `setting move` | `Move it? [y/N] ` (`MOVE_QUESTION`) | `src/app/setting.ts:383`, `:712-721` | `SETTING_MOVE_DEPS.ask` → `setupTerminal` (`:411-421`) | **Refused before asking** whenever stdin or stdout is not a TTY: `ERROR: setting move needs a terminal or --yes` (no period), exit 2 (`:388`, `:713-715`). The refusal comes after the plan, dirty, refusal and leak-scan checks and the preview build (`:665-707`), so it is not literally up front | Same refusal; piped answers are never read | skips; `--dry-run` never asks |
| `statusline` | none: it reads the JSON payload | `src/main.ts:341-348`, `readAllStdin` `src/adapters/process.ts:678-693` | EOF gives an empty payload, prints the unavailable line, exit 0 | n/a | n/a |
| `status`, `doctor`, `diff`, `check`, `preview`, `update`, `machine list/show`, `profile list/show/set/compare`, `setting list` | none (no `readLine` in `update.ts`, `doctor.ts`, `profile-set.ts`; grep-verified) | | | | | |

## 2. The readers

| Reader | file:line | How it reports EOF | Callers |
|---|---|---|---|
| `setupTerminal(options)` → `io.readLine()` | `src/app/terminal.ts:36-108` (`readLine` `:82-98`; `node:readline` on `process.stdin` `:84`; `end()` on `close` `:56-61`) | `undefined`. A first-SIGINT with `cancelOnInterrupt` also resolves `undefined` (`:64-72`), so the signal must be checked to tell them apart | `main.ts:453` (pull), `:499` (push), `export.ts:1549` (export), `retire.ts:46`, `setting.ts:414`, `run.ts:58` (up-to-date), `setup.ts:814` (setup). Consumers: `askTerminalQuestion` `main.ts:278-285`, `askChoice` `main.ts:564-567`, `askExportValues` `export.ts:1310`, `askBackupQuestions` `:1093`, `askMoves` via `:845`, `askRemovals` via `:937`, `askOne` `cli/ask.ts:77,90`, import as a child (`main.ts:806`), `plainPrompter` `wizard/prompter-plain.ts:14`, terminal prompter `prompter-terminal.ts:154,221,263`, `plainConfirm` `wizard/setup.ts:986` |
| `defaultImportIo()` over `stdinLines()` | `src/app/import.ts:108-120`; `src/adapters/process.ts:702-718` | Iterator `done`, which gives `undefined` | Standalone `mksync import` only (`runImport` default arg `import.ts:190`) |
| `askOnTerminal(prompt)` and the inline legacy-alias reader (`readline/promises` `question`) | `src/app/commit.ts:260-273`, `:336-348` | Without a TTY stdin it never reads and returns `undefined` or `NO_ALIAS`. EOF at a real TTY: not verified (`question()` on a closed interface) | `executeCommit` (`commit.ts:486`), so `mksync commit` and push's commit child |
| `readAllStdin()` | `src/adapters/process.ts:678-693` | Resolves with all the text | `statusline` only; not a question |
| Answer interpreters (pure) | `yesNoAnswer`/`AnswerDefaults`/`DEFAULT_NO` `src/core/answer.ts:47-72`; `isYes` `src/core/machine/retire.ts:14-20` (a second `isYes` in `wizard/setup-steps.ts:90`) | `undefined` maps to `defaults.end`, or to false | pull, push, retire, setting move, wizard |
| TTY gates (not readers) | `setting.ts:412`, `run.ts:47-48`, `main.ts:487-488`, `app/setup.ts:220-221`, `commit.ts:261,336` | | |

### Could one shared helper carry the rule?

Yes, at the reader, with a pure rule in core.

- **Core** (`src/core/answer.ts`, next to `AnswerDefaults`): the pure pieces. One is the line
  `needsTerminalLine(command)` → `ERROR: <command> needs a terminal or --yes.` with exit 2. The other is a predicate,
  for example `endsBeforeAnyAnswer({stdinTty, linesRead, ended})`.
- **Adapter/app** (`src/app/terminal.ts`, `setupTerminal`): count the lines handed to a question, and know whether
  `process.stdin.isTTY`. The rule is per process: pull and push already share one terminal across children
  (`main.ts:449-453`, `:496-499`), and export shares the push one (`export.ts:1545-1549`). So a "first answer" seen by
  the PR question counts the value answers read before it.
  - `readLine` could return a typed `{kind:"needs-terminal"}`, or `SetupIo` could expose `endedBeforeAnyAnswer()`, for
    callers to map.
  - Throwing a typed error caught in `main.ts`'s execute boundary is simpler, but it skips each flow's cleanup. Push
    must still put the repo folder back (`push.ts:1030-1044`, `:776-787`), because its export has already written by
    the PR question. That argues for a result the flow maps, not an exception.
- **Merge `defaultImportIo` into `setupTerminal`** (`import.ts:108`), so standalone import follows the same rule. The
  wizard's `plainPrompter` returns `{kind:"end"}` today. It needs a third reply kind, or the engine needs to ask the io,
  so that `walk` (`engine.ts:245`) and `plainConfirm` (`wizard/setup.ts:990`) can return a stop with code 2. The
  `stop(message, 1|2)` helper already exists (`setup-steps.ts:85`).
- **`setting move`'s gate** (`setting.ts:713-715`) checks stdout too and refuses piped answers. Under one rule it would
  become the same reader check (open point 4).

## 3. Shared cases

The runner feeds `/dev/null` when a command has no `stdin` (`tests/parity/run.sh:1085-1090`, `:1122`, `:1129`), and the
file's text otherwise.

`run.ps1` pipes `$stdinText` with a default of `''` (`tests/parity/run.ps1:1562-1566`, `:1654-1660`). Windows
PowerShell sends that as **one empty line, not EOF**. The text of case `pull-suggest-eof` confirms it: "the Windows
runner pipes an empty stdin as one empty line, which is Enter". This is why the EOF cases are marked `linux`.

The README says "stdin empty unless the command has `stdin`" (`tests/parity/README.md:130-131`).

### 3a. Cases that end input before the first answer and reach a question

These were found from `expect/output.txt`, `expect/lines.txt` and the descriptions. All are single-command cases.

| Case | Command (stdin) | OS | Today's expected output / exit | CLI-2 changes it? |
|---|---|---|---|---|
| `pull-eof-no` | pull (`""`) | linux | `UPDATE …b.conf`; lines `Nothing applied.`; exit 0 | **Yes**: exit 2 with the ERROR line |
| `pull-guard-value-eof` | pull (`""`) | linux | Value header and `Full name (~/.config/parity/a.conf):`, then `SKIPPED`, `UPDATE`, `  ERROR: could not tell which side is newer; …`; exit 1 | **Yes**: exit 2 at the value question |
| `push-end-of-input` | push (none) | linux | `MODIFIED …a.conf`; `Nothing sent; the repo folder is as it was.`; exit 0 | **Yes**: the PR question is the first question. The repo folder still has to be restored (open point 2) |
| `push-first-sync-eof` | push (none) | linux | Header, `dotfiles/common/parity/a.conf  1 line(s) changed`, picker question, `Nothing to send.`; exit 0 | **Yes** |
| `push-paths-unknown-value` | push `<path>` (none) | linux | `missing value for <YOUR_GH_ORG>: run mksync push or pull in a terminal to enter it`; exit 1 | **Yes** |
| `retire-declined` | machine-retire (`""`) | linux | `Retire machine wk1-laptop? It can't push after this. [y/N] Nothing retired.`; exit 1 | **Yes** |
| `backup-empty-stdin` | export (`""`) | linux | New-setting question takes `[3]`, `Keep which?` takes the repo's; exit 0, files written | **Yes**, if hidden `export` counts as an asking command |
| `export-infer-ambiguous` | export (none) | all | Header, `Value (~/.config/parity/a.conf): `, missing-value line; exit 1 | **Yes** on Linux and macOS. On Windows the runner sends an empty line, so it stays exit 1 unless `run.ps1` learns real EOF or an `expect.windows/` is added |
| `export-infer-disagree` | export (none) | all | Same, `<YOUR_NAME>`; exit 1 | Same as above |
| `values-record-missing` | import `--force` (none) | linux | Header, `Full name (…): `, missing-value line; exit 1 | **Yes** |
| `pull-suggest-eof` | import `--force` (none) | linux | Missing value, exit 1 | **Yes** |
| `import-eof-no-force` | import (none) | linux, macos | `UPDATED dotfiles/common/parity/a.conf`; exit 0 (EOF at Overwrite is yes) | **Yes**: it reverses the cut-over rule at contract `:280-284` and `:3687` |
| `import-eof-backup-note` | import (none) | linux, macos | `UPDATED … backup saved as plain.txt.bak`; exit 0 | **Yes** |
| `dconf-import-eof` | import (none) | linux | `UPDATED dotfiles/linux/dconf/app.ini`; exit 0 | **Yes** |

That is 14 cases, close to the plan's "~20" risk estimate.

Possible extra cases, not verified:

- `hydrate-value-holds-placeholder` (import `--force`, all OS, exit 1): no question header is expected, so it probably
  stops without asking.
- Export cases with no stdin whose state has a record could ask new-setting questions that EOF answers silently with
  the suggestion. These are `json-new-setting-destination`, `newsetting-stored`, `export-infers-value-record`,
  `profilevalue-profile-ok`, `profilevalue-sanitized` and `profile-value-token`. Their descriptions say they take a
  stored destination or ask nothing, but only a run would prove it.

### 3b. Asking commands with no stdin that never reach a question (unchanged)

All ten setup rows with no stdin stop on a flag or refusal before any question. Setup's output is recorded whole, and
none of them shows question text: `front-clone-unknown-setup`, `front-macos-bootstrap-flag`, `setup-bootstrap-both`,
`setup-flag-errors`, `setup-label-flag` #2, `setup-name-is-profile`, `setup-name-replace`, `setup-replace-bad-record`,
`setup-replace-public`, `setup-windows-bootstrap-flag`.

The rest:

- push: `push-front-nothing`, `push-front-pull-only`, `push-no-origin`.
- import: `dconf-config-valid` #2, `dconf-import-creates`, `json-merge-reordered` #2, `layer-name-collision`,
  `machine-bad-record`.
- `setting-move-gitconfig-no-key` (usage error).
- All 70 `args` rows (usage errors, help, or `--yes`).
- `push-record-no-alias` #2 (commit): no question is read without a TTY. It gives the public-name error, exit 1, and
  stays unless CLI-2 is widened (open point 5).

No shared case covers `setting move`'s `needs a terminal` refusal; only `src/app/setting.test.ts:305` does.

### 3c. Piped answers that must stay unchanged

There are **112 command rows in 111 cases** with a non-empty `stdin` on setup (40), push (30), export (23), import (12)
and pull (7). Three of those rows also pass `--yes`: `pull-yes-no-suggest`, `push-yes-no-ask` and
`sync-setup-offers-bootstrap`.

**20 rows pipe only newlines.** An empty line is an answer, so these must keep today's behaviour:

- pull: `pull-default-yes`, `pull-force-enter-no`, `pull-no-sync-point-enter` (`Nothing applied.`, exit 0)
- push: `push-declined-clean`, `push-declined-first-backup`, `push-first-sync-default-work`, `push-first-sync-profile`
- export: `push-asks-value-empty`, `push-ref-ok`, `push-ref-new-setting-suggests-os`,
  `push-ref-new-setting-suggests-profile`, `push-ref-unsynced-file`, `push-suggest-enter`, `push-suggest-gh-hosts`
- import: `pull-suggest-enter`, `pull-suggest-origin-owner`
- setup: `setup-first-run-creates-only`, `setup-first-run-replaces`, `setup-value-layer-asked-skipped`,
  `sync-setup-offers-bootstrap`

**Cases where EOF comes after some answers.** These stay as they are, but they are the edge cases to pin:

- `setup-confirm-eof` (`1\n\n1\n1\n1\n`, EOF at the confirm, the `--yes` hint, exit 0)
- `setup-first-run-replaces` (`\n\n`, EOF at `[y/N]`)
- `setup-existing-suggests-keep` (`\n\ny\n`)
- `newsetting-wider-declined` (`1\n\n\n`)

**Sample with a piped `n`** (keeps each command's decline code): `import-answer-no`, `dir-import-answer-no`,
`dconf-import-update-no`, `dconf-import-prompt-reads-stdin`, `check-no-prompt`.

## 4. Installers and bootstrap

- **`install.sh`.** The answers source is resolved by `resolve_tty` (`install.sh:25-38`). The order is
  `SYNCSETTINGS_TTY`, then `/dev/stdin` when it is a terminal, then `/dev/tty` when readable, else `/dev/null`. Setup
  runs as `(cd "$dir" && "$bin/mksync" setup --yes < "$tty")` or `(cd "$dir" && "$bin/mksync" setup < "$tty")`
  (`:492`, `:494`), and `exit "$rc"` on non-zero (`:496-498`).
  - Under `curl | bash` with a controlling terminal, setup reads `/dev/tty`. That is a terminal, so CLI-2 does not apply.
  - With no terminal and no `--yes` (CI, cron), `tty=/dev/null`. Today the run reaches the confirm, prints the `--yes`
    hint, exits 0, and the install goes on to `  Installed.`. **Under CLI-2 it exits 2 and `install.sh` exits 2.** This
    is a visible change; the contract should state it.
  - `tests/linux/install.sh:270-279` passes `SYNCSETTINGS_TTY="$tty"`. Its setup is a stub (`setup ran in` log,
    `:542`), so it is probably unaffected (not verified).
  - The macOS CI feeds an answers file (`.github/workflows/ci.yml:102`, `:105`), which is piped answers and unaffected.
- **`install.ps1`.** `Start-Process -FilePath $program -ArgumentList $setupArgs -WorkingDirectory $dir -NoNewWindow
  -PassThru` (`install.ps1:580`), commented "Setup runs on this console, with no pipe: it sees a terminal"
  (`:565-566`). Under `irm | iex` the console is inherited. If the PowerShell host's own stdin is redirected (CI),
  setup would see a non-TTY stdin and hit CLI-2, which `throw 'setup failed; run mksync setup to see why.'` reports
  (`:601-602`). Not verified.
- **`bootstrap/linux.sh`.**
  - `"$MKSYNC" export || return 1` (`:684`) runs only for `keep` with an older mksync.
  - `"$MKSYNC" import "${import_args[@]}" | tee "$WORK/import.out"` (`:700`) is commented "Stdin stays the terminal, so
    import's prompts work" (`:698`).
  - `"$MKSYNC" preview </dev/null` (`:876`) never asks.
  - Under `mksync setup`, setup closes its reader and the script inherits stdin (`src/app/setup.ts:511-516`), and
    `MKSYNC_SETUP_EXISTING` gives `--force` (`bootstrap/linux.sh:677-687`). So only value questions remain, already
    answered by setup.
  - **Run standalone with stdin not a terminal** (`bash bootstrap/linux.sh < /dev/null`), `MKSYNC_SETUP_EXISTING` is
    empty. The import gets no `--force`, so its Overwrite question hit EOF and overwrote. Under CLI-2 it would stop with
    exit 2. Whether `tests/linux/bootstrap.sh` exercises this with a real program is not verified.

## 5. Contract and help spots that state today's EOF behaviour

| Where | Line(s) | Text (short) |
|---|---|---|
| `docs/sync-contract.md` Import, Overwrite | 280-284 | "End of input (for example `< /dev/null`) also counts as an empty answer … so a non-interactive run without `--force` overwrites." |
| Sanitize and hydrate, asking | 342-347 | "end of input never takes a suggestion … An empty answer or end of input leaves the value missing, so the run stops" |
| Push asks | 355-356 | "An empty answer or end of input stops the run at once with the missing-value line" |
| Suggested answers | 365 | "a prompt that shows one stops the run at end of input" |
| Public name | 636-637 | "Without a terminal and without `--yes`, push stops before any commit with `ERROR: machine <name> has no public name yet; …`, exit 1." |
| Up-to-date check | 724-725 | Asks only "with a terminal"; "without a terminal: `WARNING: …`" |
| Front door, general rule | 1082-1084 | "Every `[Y/n]` prompt takes an empty answer or end of input as yes, every `[y/N]` prompt as no, except `mksync setup`'s confirm … and pull's `Apply these changes? [Y/n]`, where end of input is no" |
| Front door, pull | 1131 | "any other answer, an empty one piped in, and end of input print `  Nothing applied.`, exit 0" |
| Front door, picker | 1255 | "end of input is `k` for that file and every one after it" |
| Pull/push shared lines | 1347-1357 | PR question `[y/N]`; "pull's `Apply these changes? [Y/n]` … end of input as no. Piped, an empty answer is no too (`Nothing applied.`, exit 0)" |
| `mksync setting` | 1554-1556 | "An empty answer, `n` or end of input prints `Nothing moved.`, exit 1 … No terminal and no `--yes`: `ERROR: setting move needs a terminal or --yes.`, exit 2." The code has no final period (`setting.ts:388`, `setting.test.ts:305`) |
| install.sh | 1620, 1634, 1643 | apt question "end of input at this question is no"; "Answers come from the terminal (`/dev/tty`) when stdin is the piped script"; the `SYNCSETTINGS_TTY` default |
| Help mirror | 1877 | "Saying no exits 0 for pull, push and setup, 1 for retire and setting move." |
| Values kept-on (setup) | 2588 | "An empty answer, end of input or `--yes` takes `1`" |
| `mksync setup` Answers | 2715-2717, 2722, 2744-2745, 2748, 2757 | "End of input takes it too, except at the confirm … and at a value question, which stops with `ERROR: missing value for <KEY>.`, exit 1"; "End of input on a question with no suggestion … `ERROR: missing --<flag>.`, exit 2"; label and reach defaults at EOF |
| Confirm | 2910-2913 | "End of input is no at either, since with no terminal, as under Claude Code's `!`, nobody answered: it prints `Stopped: … --yes …` and exits 0" (hotfix decision 3, `docs/plan-setup-hotfix.md:30`) |
| Bootstrap question | 2945 | "an empty answer or end of input skips it" |
| Retire | 3222-3223 | "No, an empty answer or end of input prints `Nothing retired.`, exit 1" |
| First backup | 3310-3311 | "answers are read as `setup` reads them" (EOF takes `[1]`) |
| New settings | 3434, 3442 | "an empty answer or end of input takes the suggestion"; wider confirm "Enter or end of input asks the question again" |
| Move a change | 3489, 3518-3519 | Removal "No, or end of input, keeps it"; moves "an empty answer or end of input to the first one goes on" |
| macOS install.sh | 3658-3659 | "End of input is no, as at the apt question" |
| Cut-over rules | 3687 | "end of input at the overwrite prompt counts as yes" |

The help text in `src/cli/help.ts` comes next. The plan's "help line 62" is `help.ts:65`, which the contract mirrors at
1877 (not verified that this is the line the plan meant).

| Where | Line(s) | Text |
|---|---|---|
| Top help | 65 | `Saying no exits 0 for pull, push and setup, 1 for retire and setting move.` |
| Top help, exit codes | 63-64 | The exit-code list, with no "2 = no terminal" note |
| pull | 90-91, 97 | `--yes apply without asking; refuses a pull with no sync point`; `Exits 0 when done or declined, 1 on an error, 2 on a usage error.` |
| push | 109, 118 | `--yes answer every question with its suggestion`; `Exits 0 when done or declined …` |
| setup | 187-190, 196-197 | `Scripts: pass every answer as a flag, with --yes.`; `Exits 0 when done or stopped, …` |
| machine retire / profile retire | 263, 269 / 322, 328 | `Exits 0 when retired, 1 when declined or on an error, 2 on a usage error.` |
| setting move | 354, 360 | `--yes move without asking`; `Exits 0 when moved, 1 when refused or declined, 2 on a usage error.` |
| export / import | 371, 375 / 385, 389 | No word on EOF |

Other docs that will need the reversal: `docs/plan-setup-hotfix.md:30` (decision 3) and
`docs/design-layers.md:1550-1553` (Open → CLI migrations).

## 6. Open points (ambiguous for the rule)

1. **What counts as the first question in a multi-question command, and do children count?** Pull's first question
   is a value question (`unansweredGoesOn`, EOF goes on today) or the apply question. Push's may be a value question,
   the picker, a new setting, a move, a removal, a backup or the PR question.
   - The rule needs "first read in the process", tracked on the shared terminal (`main.ts:453`, `:499`).
   - Standalone `export` and `import` each make their own reader (`export.ts:1549`, `import.ts:190`).
   - Decide whether the hidden `export`/`import`/`commit` commands are in scope. `<command>` in the line would then be
     `export` or `import`, not `push`/`pull`, when run as children, unless the parent's name is passed down.
2. **Work done before the first question.** Pull fetches and fast-forwards first (`pull.ts:189-196`). Push fetches,
   may fast-forward (`push.ts:918-924`), runs suggestion sources, and has already exported into the repo folder by the
   PR question (`push.ts:982-1029`). Setup runs the doctor, a fast-forward and the scan (`app/setup.ts:758-800`).
   "Stops at that first question" therefore still leaves the clone fast-forwarded, and push must still run its decline
   cleanup (`push.ts:1034-1043`) before exit 2. The contract's "writes nothing" needs care.
3. **Does a piped empty line count as an answer?** The 20 newline-only cases above say yes, and must keep their
   behaviour (for example `pull-default-yes`, which stays `Nothing applied.`, exit 0).
4. **`setting move`'s gate is different.** It refuses when stdin or stdout is not a TTY, even with answers piped, and
   before reading (`setting.ts:412`, `:713`). CLI-2 says "piped answers keep working". Is setting move aligned, kept as
   the exception, or is the plan's "the same rule already" accepted as close enough? Its message also lacks the
   contract's final period (`setting.ts:388` vs contract `:1556`). CLI-3 says every `ERROR:` line ends with a period.
5. **Commit's public-name and alias questions** never read without a TTY. They exit 1 with their own lines
   (`commit.ts:242-244`, `:105-106`). Should they become `ERROR: push needs a terminal or --yes.`, exit 2, or stay as
   they are? (Push `--yes` takes the suggestion; the legacy alias has no `--yes` path.)
6. **Advice that may not help.** Pull `--yes` "refuses a pull with no sync point" (`help.ts:90`), so for a first pull
   the line `pull needs a terminal or --yes.` names a flag that also refuses. Setup `--yes` stops at exit 2 on a value
   with no guess (`setup-steps.ts:869-875`). Retire and setting move `--yes` act without asking, which is destructive.
7. **Import Overwrite at EOF.** Today EOF means yes and overwrites (contract `:280-284`, `:3687`; three cases). CLI-2
   makes a non-interactive `import` without `--force` exit 2. That touches `bootstrap/linux.sh:700` run standalone
   without a terminal. Confirm the reversal is intended there too.
8. **Windows parity runner.** `run.ps1` pipes `''` as one empty line, not EOF. `export-infer-ambiguous` and
   `export-infer-disagree` (os all) would diverge: exit 2 on Linux and macOS, exit 1 on Windows. Either `run.ps1`
   learns real EOF (for example `Start-Process -RedirectStandardInput` on an empty file, or closing stdin), or these
   cases get `expect.windows/`. The plan's 4.3 Windows VM run should cover it ("Confirm on Windows").
9. **Setup's two prompters.** The plain prompter is also used when stdin is a TTY but stdout is not, or `TERM=dumb`
   (`app/setup.ts:217-231`). CLI-2 is about stdin not a terminal, so the check must use `process.stdin.isTTY`, not the
   prompter kind. Ctrl-C also resolves `readLine` with `undefined` (`terminal.ts:64-72`); the rule must check
   `io.signal.aborted` first, as `engine.ts:246` and `wizard/setup.ts:987` already do, to keep 130.
10. **Setup's first question may be the confirm.** With every flag given and no `--yes`, `plainConfirm`
    (`wizard/setup.ts:986`) is the first read. Its EOF line `STOPPED_EOF_LINE` (`:344-345`) would be replaced by the
    ERROR line, exit 2. Also, EOF at Q1 with no suggestion already exits 2 with `ERROR: missing --profile`
    (`setup-steps.ts:381-384`); decide which line wins.
11. **Questions asked only after network work.** Setup's value suggestion sources (`app/setup.ts:812`) and push's
    `suggestions` (`export.ts:1304`) run, possibly calling `gh`, before the first value question. An up-front check
    (as `setting move` does) would avoid that, but it cannot tell piped answers from `/dev/null` without reading.
12. **`statusline`** reads stdin but asks nothing. It stays out of scope; worth one sentence in the contract.
13. **The up-to-date question** (`run.ts:46-69`) is asked only at a terminal, so CLI-2 never applies to it. But at a
    terminal, Ctrl-D means "pull" (`run.ts:66-67`), unlike the other `[Y/n]` questions. That is unchanged by CLI-2;
    noted only.
14. **Two `isYes` functions** (`core/machine/retire.ts:14`, `wizard/setup-steps.ts:90`) and `yesNoAnswer`
    (`core/answer.ts:60`). A shared helper is a chance to give "EOF before any answer" one home.

## Decided (2026-12-18)

The user's answers:

1. **Installers finish, with a hint.** When setup stops with the no-terminal line (exit 2), `install.sh` and
   `install.ps1` print `  Setup needs a terminal. Run mksync setup when ready.` and exit 0: the program is installed.
   Same pattern as the 130 line from phase 1.
2. **Import's Overwrite question follows the rule.** End of input there stops with exit 2 instead of overwriting;
   `--force` still overwrites. `bootstrap/linux.sh` under setup already passes `--force`.
3. **Two exceptions stay.** `setting move` keeps its up-front refusal (`ERROR: setting move needs a terminal or
   --yes.`, exit 2, also with piped answers), and push's public-name question keeps its own exit-1 line naming the flag.

Technical defaults (no user decision needed; each follows the approved CLI-2 text):

4. **"Before any answer" is per run.** The shared reader counts answers; only the first read can trigger the rule, so a
   run that answered once and then hits end of input keeps today's behaviour at the later question.
5. **The line names the command typed.** A hidden step (`export` inside push, `import` inside pull) reports the parent:
   `ERROR: push needs a terminal or --yes.` Run directly, the hidden commands name themselves.
6. **Work before the first question stays.** Fetch, fast-forward, doctor and scans run first, as today; the rule
   promises no file of the user's is written, and push still puts the repo folder back before exit 2.
7. **A piped empty line is an answer**, as today (the 20 newline-only cases keep their output).
8. **Ctrl-C keeps 130**: the rule checks for an interrupt before end of input.
9. **The Windows parity runner sends real end of input** for a case with no stdin, so `export-infer-ambiguous` and
   `export-infer-disagree` match on every OS.
