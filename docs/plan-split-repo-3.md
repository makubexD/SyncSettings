# Split S3: setup makes or clones the settings repo

Phase S3 of [`plan-split-repo.md`](plan-split-repo.md); the rules are the contract's
["Settings repo"](sync-contract.md#settings-repo) section, designed with the `cli` and `wizard` skills and approved in S1.
Branch `feat/split-s3`. Started 2026-12-22. **Done** 2026-12-22: steps 1 to 8 below, each with a "Built" note. Nothing here reaches a real machine or the real GitHub account: every run
uses a temp home and the shared cases' `gh` stub, which makes and clones repos in the case's temp folder. Nothing is
made for real until S5.

## Decided at the start (the user, 2026-12-22)

- **The leak-scan check refreshes through `mksync push`** (settles the plan's "Open" item). When the settings repo has
  `.github/workflows/leak-scan.yml` and it differs from the built-in one, push writes the built-in copy, lists it with
  its other changes and sends it in the same pull request. A repo with no such file (the program repo today) is left
  alone: push never adds a workflow. Doctor's WARN line ends `; mksync push updates it` (no period since step 8, CLI-5).
- **The starter's check fetches the scan, pinned.** `leak-scan.yml` downloads `scripts/ci/leak-scan.sh` from the
  program repo at this mksync's release tag and checks its SHA-256, both written into the workflow when mksync makes
  it. A new mksync version gives a new workflow, which doctor's `leak-scan check is current` line reports.
- **Setup asks against a temp copy, with one review.** With no repo, the repo steps run first; then the starter
  (written and committed in a temp folder) or a read-only clone of the existing repo (in a temp folder) serves every
  later question, and setup's one review shows the repo line first. Only a yes moves the copy into the chosen folder
  and, for a new repo, makes it on GitHub. A no or Ctrl-C deletes the temp copy. The repo answers are asked before the
  rest and aren't in the review's "change an answer" list: changing them means a new copy.

## Step 1: The lookup lines and the help description `[inline: CLI-10 of the S1 audit, approved]`

- Shared cases first: `front-clone-unknown`, `front-clone-gone` and `help-top` take the contract's new lines
  (`ERROR: mksync can't find your settings repo. Run mksync setup to make or clone one.`, `ERROR: your settings repo
  is no longer at <path>. …`, `Keeps this machine's settings in step with your settings repo.`). `front-clone-unknown-setup`
  stays as it is until step 3, where setup stops using the lookup error.
- Code: `src/adapters/clone.ts` (one unknown line for every command; the setup advice goes), `src/cli/help.ts`.
- Docs: contract (Front door, help block), `docs/daily-workflow.md`.

## Step 2: The starter is built in `[worker]`

- Sources in this repo: `starter/sync-config.json` (`schemaVersion` 2, one example entry), `starter/gitignore` (served
  as `.gitignore`), `starter/leak-scan.yml` (a template with the release tag and the script's SHA-256 to fill in).
  They sit outside `.github/`, so this repo's CI never runs the template.
- `src/adapters/starter.ts`: text imports as `leakscan.ts` does (`src/text-imports.d.ts` gains the extensions it
  needs; checked under `bun build --compile` for the three targets first), and `starterFiles(version)` returning the
  three paths and their bytes, the workflow filled in.
- Unit tests: each built-in text equals its source; the filled workflow names `v<version>` and the SHA-256 of the
  built-in `leak-scan.sh`; the example config passes `loadConfig`.
- Docs: `docs/layout.md` (`starter/` among the built-in sources).

## Step 3: Setup's repo flags and the stops before any question `[inline: cli skill]`

- Shared cases first (no network needed, so no new stub): `--create-repo`, `--clone-repo`, `--repo-folder` usage
  errors (both repo flags, a bad name, not `owner/name`, a missing value, a folder that isn't empty); a machine with
  a repo given a repo flag (exit 1 and the hint); `--repo-folder` alone ignored there; `--yes` with no repo and no
  repo flag (exit 2); no terminal and no repo (the new no-terminal line, exit 2); the moved-folder stop for setup.
  `front-clone-unknown-setup` changes here: setup with no repo no longer stops at the lookup.
- Code: `src/cli/parse.ts` (`SETUP_VALUE_FLAGS`, the clash), `src/cli/setup-checks.ts` (name and `owner/name`
  checks), `src/main.ts` (setup goes on with no repo found), `src/cli/help.ts` (setup's usage and options).
- Docs: contract (setup's help block), `docs/sync-contract.md` "mksync setup".

## Step 4: The `gh` stub makes and clones repos `[inline: runner changes, both runners]`

- `tests/parity/run.sh` and `run.ps1`: a case's `ghRepos` (`owner/name` to `{ "visibility", "from" }`, where `from`
  is `empty`, missing, or a folder of the case holding a settings repo) answers `gh repo view <repo>
  [--json visibility]`, and `gh api` for its `sync-config.json`; `gh repo create <name> --private --source <folder>
  --push` makes a bare repo in the case's temp folder and pushes to it; `gh repo clone <repo> <folder>` clones from
  it. `ghAuth` (`signed-in`, `signed-out`, `missing`) answers `gh auth status`. Every call stays in `gh.log`.
- `tests/parity/README.md` documents the keys. No case's behaviour changes in this step.

## Step 5: The repo steps of the wizard `[inline: wizard skill]`

- Shared cases first: the `gh` checks (missing, signed out) after the doctor lines; the name step's refusal of a
  repo that exists and isn't empty, asked again, and exit 1 from a flag; the which step's refusal of a repo it can't
  read as a settings repo; back from name or which to the repo step; the folder default following the name; the
  review's first line and `Same as:` (`--create-repo`, `--clone-repo`, `--repo-folder` when it isn't the default);
  the review's `[y/N]` when a repo will be made.
- Code: `src/wizard/setup-steps.ts` (four rows before the profile row, on the engine), `src/wizard/setup.ts`,
  `src/wizard/setup-review.ts`. The rows run only when no config was found; the rest of setup then reads the chosen
  folder's config.
- Unit tests: the rows on the scripted prompter (given flags skip, back, switching drops the other answer).
- Docs: contract (statuses), `docs/daily-workflow.md` (a new machine with no repo).
- Built (2026-12-22): cases `setup-repo-gh-missing` (linux: Windows' gh line names winget), `setup-repo-gh-signed-out`,
  `setup-repo-name-taken-flag`, `setup-repo-clone-unreadable-flag`, `setup-repo-clone-review` (windows) and
  `setup-repo-create-review` (linux). Back is the terminal adapter's (`<`); the plain prompts have none, so back and
  switching are unit tests (`src/wizard/repo-steps.test.ts`). The temp copy and its move (`src/adapters/settings-repo.ts`,
  `src/app/setup-new-repo.ts`) came into this step with the decision; step 6 keeps the run step's failure line, the
  rerun and Ctrl-C. Under the runner, git's `insteadOf` rewrites the clone's origin to a local path, so setup reads no
  visibility for a cloned copy there; with real GitHub it does.

## Step 6: The repo run step `[inline]`

- Shared cases first, on the stub: a new repo (the starter in the folder, one commit `Start from mksync's starter`,
  `gh repo create … --push`, `<state>/clone` recorded, then the record and the first sync as today); an existing
  one (`gh repo clone`); a failed create (`Done:` line and `Run mksync setup again; it will use <folder>.`); the
  rerun that finishes a half-done create (the starter commit accepted; an empty remote gets the push); a clone of the
  same repo used as it is; Ctrl-C lists `repo` (spawned runs, as `setup.signal.test.ts` does).
- Code: `src/app/setup.ts` (`repo` first in `RunStepName`), a `src/adapters/gh.ts` `repoCreate` and `repoClone`.
- Docs: contract, `docs/restore.md` (a new machine starts with `mksync setup`).
- Built (2026-12-22): cases `setup-repo-create-run` (windows) and `setup-repo-clone-run` (linux), each followed by
  `doctor` from home, which finds the folder through `<state>/clone`. The runners gained `unchecked` (the user's
  choice: the starter's `leak-scan.yml` must exist but its bytes, which change per release, are pinned by
  `starter.test.ts`). A failed create, the rerun of a half-done one and Ctrl-C can't be staged on the stub (a case's
  `home/` holds no nested `.git`, and the stub's create can't fail after the name check), so they are unit tests:
  `reusableFolder` and `pushStarter` on temp repos, the folder step's rerun, `withRerunLine`, and `runRunSteps` with
  `repo`. An existing empty `<you>/<name>` gets `git push` instead of `gh repo create`, which refuses a name that exists.

## Step 7: Doctor's two lines and push's refresh `[inline: cli skill]`

- Shared cases first: `settings repo is private` (OK, WARN when `PUBLIC`, no line when `gh` can't tell) and
  `leak-scan check is current` (OK, WARN when it differs, no line when the repo has none) in the `doctor-*` cases,
  and inside setup's doctor block, where setup's own visibility read is reused so its cases' `gh.log` gains nothing;
  a push whose repo has an old `leak-scan.yml` sends the new one in its pull request; one with none adds nothing.
- Code: `src/core/front/doctor.ts`, `src/app/doctor.ts`, `src/app/push.ts` (and its status paths).
- Docs: contract (doctor, push), `docs/daily-workflow.md`.
- Built: doctor reads the visibility through `gh repo view <owner/name> --json visibility` on the configured origin,
  after the git-login check, so `gh.log` keeps one order; the four `doctor-git-login-*` cases gained `repo view`.
  Setup's doctor block skips the read (rather than reusing setup's), so setup's cases gain nothing. Push refreshes
  after its export, so a stopped export writes nothing and a decline puts the file back; commit counts the workflow
  as a sync path. The clone's `master` keeps the old copy until the PR is merged, so doctor warns until then. Cases:
  `doctor-leak-scan-old`, `push-leak-scan-refresh`; the setup run cases gained the doctor lines. The runner key is
  now `unchecked`, with paths under `home/` or `repo/`.

## Step 8: Docs, audits and the PR `[inline: user-facing docs]`

- `README.md` (a new machine: `mksync setup` makes or clones your settings repo), `CHANGELOG.md` Unreleased, this
  plan **Done** with the cases as built, `plan-split-repo.md` (S3 **Done**, "Open" item settled).
- `cli-auditor` and `wizard-auditor` passes; their findings shown before any change.
- Full local run, leak-scan, then the PR. It touches no workflow file (the template lives in `starter/`).

Built: the audits found 9 gaps, all approved by the user on 2026-12-22 and fixed contract first. WIZ-1: setup
records the folder once the repo step succeeds (not when the folder is filled: a create that failed on GitHub must
still rerun through the folder step). WIZ-2: `Same as:` quotes the repo flags. WIZ-3: a default taken by `--yes` or
end of input is checked as a typed one (`setup-repo-default-folder-full`). CLI-1: preview lists the leak-scan update
(`preview-leak-scan-old`). CLI-2/3: `doctor-repo-public`, `doctor-repo-internal` (only `PRIVATE` says private; the
runners accept `INTERNAL`). CLI-4: help says `(asked with no flag: mksync-settings)`. CLI-5: no period on the
leak-scan WARN. CLI-6: contract wording and the troubleshooting rows in `daily-workflow.md`.
The re-audits found the fixes correct and 3 follow-ups, also approved and done: CLI-7, the case
`setup-repo-default-name-taken`; CLI-8, this plan's WARN quote; CLI-9, a doc comment put back above `heldText`.
- Found after the merge (2026-12-22, fix approved by the user as option A): a rerun started from inside the folder a
  failed `gh repo create` left took the starter as a settings repo, so it skipped the repo step (or, with a repo
  flag, stopped with `already uses`). Setup now finishes it there: a never-pushed starter that `<state>/clone`
  doesn't name is a half-done setup, and the folder step suggests it. Case `setup-repo-rerun-inside` (windows), with
  the runners' new `ghCreateFails` key and `"cwd": "home/<folder>"`. The audits of the fix found 8 more gaps, all
  approved and done:
  - WIZ-1: a pull run inside the starter records it, and setup still finishes it (`setup-repo-rerun-after-pull`).
  - CLI-1: with another live settings repo recorded, setup inside the starter stops with that repo's `already uses`
    line (`setup-repo-rerun-recorded-elsewhere`).
  - WIZ-2: the folder step suggests the starter only when setup can finish it for the repo chosen.
  - CLI-2: the rerun line names the folder by its full path.
  - WIZ-3, CLI-3: `--yes` alone, the pushed and recorded boundary (`setup-repo-rerun-inside`) and piped answers from a
    folder under the starter (`setup-repo-rerun-piped`).
  - CLI-4: the contract's repo-step table names the half-done variants.
  - CLI-5: both runners check `cwd` the same way.

  The re-audits found 8 more, all approved (2026-12-22, the stop as option A) and done:
  - WIZ-4, CLI-7: a recorded folder that is itself a half-done starter doesn't count as a settings repo elsewhere
    (unit test only: the runner's `ghCreateFails` fails one create, and this needs two).
  - WIZ-5, CLI-6: that stop now names both folders: `<folder> holds a setup that didn't finish; run mksync setup
    from another folder to use <repo>, or delete <folder>.` (troubleshooting row added).
  - WIZ-6: the folder step works out the reuse check once per folder and repo.
  - WIZ-7: the unit tests' reuse stub reads a starter as `reusableFolder` does (no origin: any new name).
  - WIZ-8: plain `setup` with no terminal inside the starter, exit 2 (`setup-repo-rerun-inside`).
  - CLI-8: `setup-repo-rerun-recorded-elsewhere` runs on Linux, so `run.sh`'s new keys run in CI.
  - CLI-9: the contract's `Same as:` and the steps' When column cover the half-done case.
  - CLI-10: pull and push inside a half-done setup don't point to setup: left in the design's Open list.
  - Final audits: CLI-11, the `Same as:` default names the Windows form too. Wizard: none.

## Risks

- A workflow made by a build that isn't a release names a tag whose script may differ, so its check fails on the
  settings repo. Settings repos are made from releases only (S5); the unit test pins the tag to the build's version.
- About 190 cases stub `gh`; a new `gh` call in setup or doctor changes their `gh.log`. Steps 5 and 7 add calls only
  where no config was found, or reuse a read setup already makes.
