# Split: a public program repo and a private settings repo

Chosen by the user on 2026-12-19 ([`decision-split-repo.md`](decision-split-repo.md)). This plan waits for the user's
approval before any phase starts. Each phase's step plan (`plan-split-repo-<n>.md`) is written when it starts and ends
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

1. **S1: design and contract.** `docs/sync-contract.md` gains "Two repos": where the program finds the settings, the
   wording for "the repo" in every message (program repo or settings repo), the schema N/N-1 rule and
   `mksync config migrate`, and setup's new question ("new settings repo or an existing one?"). The `cli` and
   `wizard` skills design the question and any new command before the contract text. Settles the "Open" list below.
   Docs: contract, `design-layers.md`, this plan.
2. **S2: the program stands alone.** `leak-scan` and the review workflow are embedded or shipped for a settings
   repo; `bootstrap/linux.sh` takes the settings folder as an argument and ships as a release asset. The shared
   cases already run on settings-only repos; each new rule gets its case first. Docs: `docs/layout.md`,
   `docs/packages.md`.
3. **S3: setup makes or clones the settings repo.** The create and clone step, the starter (an example
   `sync-config.json`, `.gitignore`, the `leak-scan` workflow), and a `doctor` check that the settings repo is
   private and its starter files are current. ⚠ creates a GitHub repo: the shared cases run on a `gh` stub; nothing
   reaches the real account until S5. Docs: README, `docs/daily-workflow.md`.
4. **S4: installers from any terminal.** [`plan-install-any-terminal.md`](plan-install-any-terminal.md) folds in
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

## Open (settled in S1)

- The starter embedded in the program, or a small public template repo. Embedded keeps it versioned with the
  program; a template needs `gh repo create --template` and can drift.
- `bootstrap/linux.sh` as a release asset, or embedded in the program.
- The schema rule: the program reads `schemaVersion` N and N-1; `mksync config migrate` rewrites an older settings
  repo's config through a PR; a newer one already stops with exit 2 and "run mksync update".
- Where the starter's `leak-scan` workflow comes from, and how `doctor` tells it is out of date.
- The migration order for the work machines, work #2 last.

## Needs the user

- Approval of this plan before S1 starts.
- S5: the new private repo's name, and each machine's re-point in the final round.
