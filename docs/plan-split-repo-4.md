# Split, S4: installers from any terminal

Steps for S4 of [`plan-split-repo.md`](plan-split-repo.md), started 2026-12-22. It folds in
[`plan-install-any-terminal.md`](plan-install-any-terminal.md). ⚠ installers: everything runs on stubs and temp
folders; nothing reaches a real machine before the final machine round.

## Decided (the user, 2026-12-22)

1. **No clone.** The installers download the program and run `mksync setup`; only `--runtime bun|node` still clones
   the program repo. An existing `~/SyncSettings` is left as it is.
2. **HTTPS only.** The program repo is public, so the `gh release` path goes, with the installers' clone login.
3. **Git Bash hands off.** `install.sh` in Git Bash, MSYS or Cygwin runs `install.ps1`; `--yes`, `--no-setup` and
   `--runtime` become its environment variables.
4. **SHA256 only.** The public releases stay unattested; the design's Open item closes as "kept".
5. **Setup takes over the owner's GitHub login** (two accounts on one machine): setup's which-step checks and clone
   run as the repo's owner, and a `login` run step writes the clone helper the installers wrote. Doctor's hint
   becomes `run mksync setup again`.

Also decided while writing the contract (shown to the user): the installers run setup in the folder they were started
from, and setup's second no-terminal line (no settings repo) is the installers' no-terminal stop too.

## Step 1: Contract `[inline]`

`docs/sync-contract.md`: "Install" (no clone, HTTPS only, the Git Bash handoff, setup in the current folder, both
no-terminal lines), "Settings repo" (the owner's GitHub login), "Cancel and interrupt" (`login` after `record`),
doctor's hint, and `mksync update`'s note on the installers.

## Step 2: Setup's owner login `[inline]`

Shared cases first (gh stub with `ghAccounts`): the clone runs with the owner's `GH_TOKEN`; the `login` step writes the
two values and prints its line; a rerun keeps two values; no token, a bad owner or a non-GitHub origin write nothing
and have no `login` step; doctor's new hint. Then the program: the token for the which step's checks and the clone,
the `login` run step, doctor's line. Unit tests for the owner and the helper text. `cli-auditor` and `wizard-auditor`.

## Step 3: `install.sh` `[inline]`

`tests/linux/install.sh` first: a fresh install clones nothing and runs setup in the current folder; `--runtime`
clones; the Git Bash handoff (stubs for `uname`, `powershell.exe` and `cygpath`) passes the flags and its exit code;
both no-terminal lines get the hint; the `gh` cases go. Then the script.

## Step 4: `install.ps1` `[inline]`

The same for Windows: no clone without `SYNCSETTINGS_RUNTIME`, no `gh` path or clone login, setup in the current
folder, both no-terminal lines. `tests/windows-vm/install-check.ps1` follows. Confirm on Windows (final round): the
line in cmd, PowerShell 7 and Git Bash, and `install.sh`'s handoff in Git Bash, each through setup's first question.

## Step 5: macOS checks `[inline]`

`tests/macos/manual-checks.sh`: M1 clones the branch's repo into `$SYNCSETTINGS_DIR` itself and runs the install line
from there, so setup finds that settings repo as it does on a machine after S5.

## Step 6: Docs

README's install lines and "Two GitHub accounts on one machine", `docs/daily-workflow.md` (install lines and the
troubleshooting rows), `docs/design-layers.md` (the attestation Open item closed), `plan-install-any-terminal.md`
(done), `plan-split-repo.md` (S4 **Done**), `CHANGELOG.md` (Unreleased).

## Step 7: Audits and CI

Built (2026-12-22): the cli and wizard audits found no breaking item; the user approved all but CLI-13 (the
`Stopped: … no file was changed.` wording stays, the new summary line covers it). Fixed contract first:

- WIZ-9 / CLI-12: the owner is worked out before the summary, and `This will:` lists
  `make git sign in to github.com as <owner> for the settings repo` when the run has a `login` step.
- CLI-16: only a repo git reaches over HTTPS gets the login step; doctor's git login check skips an SSH origin too
  (case `setup-owner-login-ssh`).
- CLI-17: the login warning names the `.git/config` file with the OS's separators and git's reason.
- WIZ-10 / CLI-18: one owner-token reader and one cache (`gh.ts`), for the which step and the login step.
- WIZ-11: unit tests for `login` in the `Done:` and `Interrupted during` lines.
- CLI-14 / CLI-15: restore, daily-workflow and README wording; CHANGELOG `Removed`.

The re-audit found WIZ-12 (a repo `gh repo create` made took gh's `git_protocol`, so an SSH preference broke the
summary's promise; the user chose A: setup sets the new repo's `origin` to HTTPS after creating it), WIZ-13 / CLI-19
(case `setup-repo-create-owner-login`) and CLI-20 (CHANGELOG wording); all fixed. Left: a unit test for the unset after
a failed second write, which git gives no simple way to force.

`ci.yml` runs `tests/linux/install.sh` in `program-build` (it was only shellchecked), and `tests/all.sh` runs it after
the shared cases. A PR that changes `ci.yml` waits for the user's `reviewed` label.
