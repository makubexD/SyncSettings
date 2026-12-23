# Split: a public program repo and a private settings repo

Chosen by the user on 2026-12-19 ([`decision-split-repo.md`](decision-split-repo.md)); plan approved on 2026-12-21. Each phase's step plan (`plan-split-repo-<n>.md`) is written when it starts and ends
with a docs step. Development comes first: nothing here runs on the real machines until S5 and the final machine
round.

## The two repos

| | Program repo (public, this one) | Settings repo (private, one per person) |
| --- | --- | --- |
| Holds | `src/`, `tests/` (fixtures only), installers, `bootstrap/`, `scripts/ci/`, `tools/`, docs, workflows, the starter | `sync-config.json`, `dotfiles/`, `packages/`, `profiles/`, `machines/`, committed values, one `leak-scan` workflow |
| Made by | — | `mksync setup`: a new one from the starter (`gh repo create --private`), or a clone of an existing one |
| Found by | the program's own install folder | `<state>/clone`, as today; `sync-config.json` in the current folder still wins |
| PRs | code changes, through `review-gate` (enforced) | `mksync push`, as today; the gate is a habit on GitHub Free, and push never writes `master` |

The real `dotfiles/`, `packages/linux/` and `sync-config.json` leave this repo's tip in S5. They stay in its history,
which was sanitized, so nothing new is exposed.

## Phases

1. **S1: design and contract.** **Done** 2026-12-21: [contract, "Settings repo"](sync-contract.md#settings-repo),
   designed with the `cli` and `wizard` skills and approved by the user. As planned: `docs/sync-contract.md` gains "Two repos": where the program finds the settings, the
   wording for "the repo" in every message (program repo or settings repo), the schema N/N-1 rule and
   `mksync config migrate`, and setup's new question ("new settings repo or an existing one?"). The `cli` and
   `wizard` skills design the question and any new command before the contract text. Settles the "Open" list below.
   Docs: contract, `design-layers.md`, this plan.
2. **S2: the program stands alone.** **Done** 2026-12-21 ([steps](plan-split-repo-2.md)): the leak scan and the
   bootstrap are built into the program, and `mksync bootstrap` installs the packages alone. As planned: `leak-scan` and the review workflow are embedded or shipped for a settings
   repo; `bootstrap/linux.sh` takes the settings folder as an argument and ships as a release asset. The shared
   cases already run on settings-only repos; each new rule gets its case first. Docs: `docs/layout.md`,
   `docs/packages.md`.
3. **S3: setup makes or clones the settings repo.** **Done** 2026-12-22 ([steps](plan-split-repo-3.md)): setup's
   repo step against a temp copy, the built-in starter, doctor's private and leak-scan lines, and push's refresh of
   the leak-scan check. As planned: the create and clone step, the starter (an example
   `sync-config.json`, `.gitignore`, the `leak-scan` workflow), and a `doctor` check that the settings repo is
   private and its starter files are current. ⚠ creates a GitHub repo: the shared cases run on a `gh` stub; nothing
   reaches the real account until S5. Docs: README, `docs/daily-workflow.md`.
4. **S4: installers from any terminal.** **Done** 2026-12-22 ([steps](plan-split-repo-4.md)): the installers clone
   nothing without `--runtime`, download over HTTPS only and run setup in the current folder; Git Bash hands off to
   `install.ps1`; setup writes the owner's GitHub login. As planned:
   [`plan-install-any-terminal.md`](plan-install-any-terminal.md) folds in
   here: the program downloads from the public release with plain `curl … | bash` and
   `powershell -NoProfile -ExecutionPolicy Bypass -c "irm … | iex"` (the Windows line works in PowerShell, cmd and Git
   Bash), and `install.sh` in Git Bash hands off to `install.ps1`. Then setup. `tests/linux/install.sh` and the
   Windows VM layer cover both. ⚠ installers. Docs: README's install lines, `docs/daily-workflow.md`.
5. **S5: move the user's own settings.** ⚠ deletions and the real account. A new private settings repo gets this
   repo's `sync-config.json`, `dotfiles/`, `packages/`, and the local `profiles/`, `machines/` and values; each
   machine re-points its clone with `mksync setup`; then this repo drops its settings and its CI stops running them.
   Work #2 goes last and is never pulled with `--force` before no-silent-loss phase 5. Runs in the final machine
   round. Docs: `CLAUDE.md` rule 1 (below), README.
6. **S6: docs.** `CLAUDE.md` rule 1 becomes "the program repo is public for good and never holds real values; each
   person's settings repo is private". `docs/configuration.md`, `docs/sync-contract.md` and the README describe two
   repos; finished plans move to `docs/archive/`.

## What it changes in other plans

- **Phase 10, part C** (the visibility switch, `plan-single-engine-10.md` step 13) is replaced by S5. Part D's step
  14 (the guard opens) runs against the settings repo; step 15's wording becomes S6. Step 16 (rolling back Claude's
  auto-approval) is unchanged and applies to this repo.
- **Install from any terminal** becomes S4. Its reason to download through `gh api` (a private repo) is gone.
- **No-silent-loss phase 7** ends with "move to the settings repo" instead of "make the repo private"; its interim
  copy of `<state>` after a push that wrote a private layer stays until S5.
- **Phase 10, part B's attestation removal** can be reversed for the public program releases; decided in S1.
- **No-silent-loss phase 4** (finer merges) is independent and can run before or after.

## Decided in S1 (2026-12-21)

- The starter, the leak scan and the Ubuntu bootstrap are built into the program (the user's choice A for both):
  versioned with it, one checksum, checkable offline by `doctor`.
- Setup asks "make a new private one or use one I already have" only when no settings repo is found; flags
  `--create-repo <name>`, `--clone-repo <owner/name>`, `--repo-folder <path>`; defaults `mksync-settings` and
  `~/<name>`. Nothing is created before the review; a rerun finishes a half-done step. After the
  `cli-auditor` and `wizard-auditor` passes (13 fixes, approved 2026-12-21): `--yes` never makes or clones a repo,
  names are checked with GitHub before the review, the review defaults to no when a repo will be made, and
  `bootstrap` ends with the script's exit code as `setup --bootstrap` does.
- `mksync bootstrap [--dry-run]` runs the built-in bootstrap; `setup --bootstrap` runs the same.
- `mksync config migrate` waits for the first config version above 2; the N and N-1 rule starts then.
- "The repo" in messages means the settings repo.

## Decided at the start of S3 (2026-12-22)

- `mksync push` refreshes an out-of-date leak-scan workflow in the settings repo, in the same pull request; the
  starter's workflow fetches `leak-scan.sh` pinned to mksync's release tag and SHA-256
  ([steps](plan-split-repo-3.md)).

## Open

- ~~Phase 10 part B's attestation removal, reversed or kept for the public program's releases (S4).~~ Kept, SHA256
  only ([S4 steps](plan-split-repo-4.md)).
- The migration order for the work machines, work #2 last (S5).

## Needs the user

- S5: the new private repo's name, and each machine's re-point in the final round.
