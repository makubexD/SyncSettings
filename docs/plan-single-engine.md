# One engine for every OS

Phase 5 of `docs/archive/plan-easy-install.md`. Today every behavior is written twice: bash (Linux, macOS) and PowerShell
(Windows), about 3,800 and 4,000 lines, with 485 bash cases and 240 Pester cases that test the same contract separately.

Phases 1 and 2 researched a single engine and added shared cases. Since 2026-11-10 the roadmap builds one TypeScript
engine, compiled to one program per OS, with modules, profiles and layered settings. It's made for one personal Linux
machine and several Windows work machines, one for each job.

## Rules

- No Node on the target machine: the engine ships as a compiled program (Bun or Deno `compile`), and the one-line
  installers download it. A fresh machine restore must keep working with `curl … | bash` and `irm … | iex`.
- `docs/sync-contract.md` stays the spec. The new engine is done when it passes the same cases as both old engines.
- Each "Known differences" row is kept only if the OS forces it (dconf, elevation, file modes); the others pick one
  behavior and the contract records which.
- `bootstrap/linux.sh` stays bash: it runs before anything is installed.
- The docs rule in `docs/archive/plan-easy-install.md` applies to every phase.
- **Old engines frozen from phase 4 to cut-over.** The bash and PowerShell engines only get bug fixes. Each fix comes
  with a shared case, so the new engine inherits it. No new features go into them.
- **Old engines are deleted only when** every one of their cases that has no shared twin has been ported to the new
  engine's tests (the list from phase 3), and the shadow runs (phase 4) show no unexplained difference.
- **Rollback:** the last commit that still has both old engines gets the tag `two-engines-final` before they're deleted.

## Phases

### Phase 1: research `docs/archive/plan-single-engine-1.md`

Inventory, a compiled probe on four runners, a draft of engine-neutral test cases, and a recommendation. Changes no
engine code. Ends with the user's decision: go (and which runtime), shared cases only, or stop.

**Done 2026-11-09.** Evidence in [single-engine-research.md](archive/single-engine-research.md). Decision: **B, shared cases
only.** Phase 2 goes ahead; both engines stay. Phases 3-5 wait: after phase 2, count the steps that repeat a behavior in
the second engine in the plans that follow, and start phase 3 only if they are still about a quarter of the steps
(section 5 of the research). The probe (`probe/single-engine/`, workflow `single-engine-probe`, run on `workflow_dispatch` or a push to `research/single-engine`) stays for
that decision.

### Phase 2: shared cases

Engine-neutral cases in `tests/parity/` that drive any engine as a black box (files in, command, output and files
out), run against both current engines in CI. Worth doing even with no new engine: it replaces two hand-kept suites
for the same contract.

**Done 2026-11-10** ([plan-single-engine-2.md](archive/plan-single-engine-2.md), PR #65, green run
[42841540002](https://github.com/makubexD/SyncSettings/actions/runs/42841540002)). 37 shared cases; `run.sh` (Linux, macOS)
and `run.ps1` (Windows) run them in the three engine jobs. No old case was removed: each bash or Pester twin checks
text the shared runner doesn't read (notes, `ERROR:` messages, summaries) or takes other inputs; the list is in
`tests/parity/README.md`, "Moved from". So the two engine suites stay, and the shared cases sit on top of them.

**Superseded 2026-11-10:** the user chose option A (one TypeScript engine) without waiting for the count, to gain
modules, profiles and layered settings that two engines would each have to build. The count below no longer gates
phase 3. Former rule: **before phase 3, count twin steps.** In the plans written after phase 2, a twin step is a step that adds a behavior
to the second engine that a step of the same plan already added to the first (the Windows half of a Linux step, or
the other way round); a step that only adds a shared case doesn't count. Over the next three engine plans, divide twin
steps by all steps. Start phase 3 only if that is still about a quarter or more (section 5 of the research); below
that, the shared cases are enough and phases 3-5 stay parked.

### Phase 3: design `docs/archive/plan-single-engine-3.md`

**Done 2026-11-10** ([design-layers.md](design-layers.md), PR #73). Decided: `mksync statusline`, Bun, config v2 as a
separate file checked against v1, and every rule below with an example; the rest is in the design's "Open". Phase 4 is
written only after the user's go on the design.

A design doc, `docs/design-layers.md`, with no engine code. It ends with the user's go. It holds every decision below as
a rule with an example, the merge-and-split rules, the catalog, config v2, the runtime choice, and an "Open" list.

Decisions made 2026-11-10, to be written into the design:

**Machines and profiles**

- **Profiles are separate from the OS.** A machine picks its profile on its first run, and nothing ties Linux to
  `personal` or Windows to `work`.
- **A profile per job, plus `personal`,** built from modules. The rules every job shares are a `work-base` module that
  each work profile lists. There's no parent profile.
- **Values sit where they vary:**
  - an account or email belongs to the profile;
  - a path such as `<HOME>` or `<GH_CLI_PATH>` belongs to the machine.

  Today's `.user-values.json` moves into those two places.

- **The repo becomes the backup, once it's private.** Job profiles, machine records and values (never passwords or
  tokens) are committed then. Until the user says development is done and the repo goes private, the engine keeps them
  in the machine's local state and refuses to commit them. The first push after the switch commits them.
- **A job ends:** the profile stays in the repo as the last backup and gets `retired: true`. Retired profiles aren't
  suggested.

**First run**

- It scans the machine: tools, existing config files, hostname, Windows domain and git email. It shows what it found
  and lists the profiles.
- It suggests "this replaces `<machine>`" only when the hostname matches a record exactly. There's no scoring.
- It asks four questions:
  - What is this machine for?
  - Claude here: none, Claude only, or Claude plus DeepSeek?
  - Push with a preview, or pull only?
  - What happens to files that are already here?
- The answers go to the machine record (profile, Claude mode, pull-only), and `mksync machine show` prints it.
- **Replacing a broken machine:** the new one takes over the old one's record.

**Push and pull**

- **Every push shows a preview** grouped by who receives each change: all machines, machines on this OS, this
  profile, or this machine only. A setting that exists on one OS never reaches another.
- **A new setting with no rule:** the preview asks where it goes, suggesting "this profile" on work and "all machines"
  on personal. The answer is stored on the profile, so every machine with that profile knows it.
- **Values that never go beyond their profile:** a literal match on that profile's own values (its emails, domains,
  usernames). Anything else is the leak scan's job, so this rule isn't presented as a guarantee.
- `--yes` skips the question, not the preview or the rules.

**Cuts and fallbacks**

- **Linked folders:** the scan finds folders that the shell files point to and asks; a yes becomes a `dir` entry.
  Today's `.linked/` trees are converted into `dir` entries at cut-over.
- **`-User`:** dropped at cut-over. A small elevation wrapper (`RunAs`, `sudo`) is designed in the "Open" list and
  built only on a real need.
- **If a work machine blocks the unsigned program:** run the tool from a clone, with the runtime installed on that
  machine. The real-Windows checklist covers it.
- **The statusline is written once.** Either one shared script, or a `mksync statusline` subcommand. Phase 3 picks one
  after checking how Claude Code runs commands on Windows.

**Testing**

- Everything Linux can do is done on Linux. One local command runs:
  - the unit tests, with Windows paths and line endings simulated;
  - the shared cases;
  - the Windows cases in a local VM (KVM and podman).

  macOS runs in CI only.

- A case the VM can't run goes on the real-Windows checklist the user runs before cut-over.

### Phase 4: core engine and test bench

- **Step 1** proves the local Windows VM: a capped spike, with a pinned 90-day evaluation image. If it fails, Windows
  falls back to CI and the checklist.
- The local test command, plus a CI workflow that builds the programs as artifacts on every push, for dogfooding.
- **The pure core:** config, platforms, picking files, sanitize and hydrate (JSON-escaped where the file is JSON),
  compare, statuses, export, import, check and backups. It reads the old config through the v2 loader from phase 3.
- It passes the shared cases on Linux and in the VM, and in CI on all three OSes.
- **Shadow mode:** on the user's real machines, the new program's `check` and `preview` run next to the old engine's,
  and their output is diffed. Every difference is explained or fixed.

**Done 2026-11-12** ([plan-single-engine-4.md](archive/plan-single-engine-4.md), PR #74). The program passes the 44 shared
cases with bash; shadow on personal Linux explained every difference; the work machines run shadow from the
real-Windows checklist. The finish review's fixes are steps 32 to 40; what it left is in the design's "Open".

### Phase 5: layers

- The merge-and-split core from the design: JSON (objects, arrays, key order, byte-exact output, CRLF) and `@import`
  for `CLAUDE.md`.
- Config v2 with modules and profiles, living beside v1 as the design decides.
- Unit tests for every worked example in the design.

**Done 2026-11-12** ([plan-single-engine-5.md](archive/plan-single-engine-5.md), PR #75). The program merges `json` and
`import` entries on import and check and splits them back on export, reads profiles and the profile and machine layers
from the state folder (`SYNC_PROFILE`, `SYNC_MACHINE`), and passes the 51 shared cases. What's left is in the design's
"Open" ("Boundaries review, phase 4", "Layers, phase 5" and "Finish review, phase 5").

### Phase 6: machines

- Machine records, the first-run scan and its four questions, `mksync machine show`, replacing a machine, retired
  profiles, and per-machine and per-profile values.
- The public-repo guard: values stay local and are committed after the repo goes private.

**Done 2026-11-13** ([plan-single-engine-6.md](archive/plan-single-engine-6.md), PR #76). `dist/mksync setup` scans the machine, asks
four questions and writes the record and profile to local state; `machine show`, `machine retire` and `profile retire`
work on them, and the record picks the profile and machine layers (`SYNC_PROFILE` and `SYNC_MACHINE` are gone). The
guard reads the push URL's visibility and holds or refuses `profiles/` and `machines/` while public. The finish review's
fixes (steps 29 to 37) landed before the PR: with a record, values are read from and saved on the record and profile,
never `.user-values.json`; a machine can't share its profile's name; an unreadable record or profile stops with exit 2;
the guard stops an export when it can't list the clone; `gh` gets a 5-second limit. The program passes the 94 shared
cases. Merging two copies of a profile is built but wired in phase 7; what's left is in the design's
"Open" ("Machines, phase 6" and "Left by the phase 6 audits").

### Phase 7: push, pull and Claude

**Done 2026-11-14** ([plan-single-engine-7.md](archive/plan-single-engine-7.md)). Push shows its changes grouped by who
receives them, asks where a new setting goes (once per path, stored as `<module> <file>: <path>`) and refuses a
profile's value in a shared layer; pull's check prints the same groups, sanitized. The first backup moves the record
and profile into a private clone and leaves a pointer; from then on every state write goes to the clone.
`mksync statusline` replaces `statusline.sh`. The program passes the 140 shared cases. The Windows survey and the
Claude layout tool moved to phase 8; what's left is in the design's "Open" ("Left by the phase 7 audits", "Left by
the phase 7 finish review").

- **It starts with the only Windows sitting before cut-over.** On work machine #1 the user runs one prompt that
  reports names and structure, never values:
  - the `~/.claude` layout and the `settings.json` keys;
  - the statusline;
  - the shell Claude Code uses;
  - whether Git Bash and `jq` are installed;
  - whether the probe program starts.

  The result is redacted, and it settles the design's "Confirm on Windows" list. Everything else in phases 3-8 runs
  on Linux (and the local VM). Moved to phase 8: the survey hadn't run when phase 7 closed.

- The preview grouped by who receives each change, the new-setting question, and the profile-value rule.
- The Claude layers: `settings.json` merged from base and modules, `CLAUDE.md` imports, and the statusline written
  once. The Windows `~/.claude` comes into the sync: moved to phase 8 (the layout tool) and phase 9 (the cut-over).

### Phase 8: the rest

**Done** 2026-11-17. [plan-single-engine-8.md](archive/plan-single-engine-8.md) and its review fixes
([plan-single-engine-8-fixes.md](archive/plan-single-engine-8-fixes.md)) on `engine/front-door`: the Claude layout tool, linked
folders, move a change, `mksync check`, `preview` and `diff`, and the 14 Required fixes. Then the case port,
[plan-single-engine-8-port.md](archive/plan-single-engine-8-port.md) on `engine/case-port`: every old case has a final verdict
in [port-inventory.tsv](archive/port-inventory.tsv) (133 ported, 383 twins, 20 dropped, 4 for phase 9), the program's six
gaps against the contract are fixed, and the program passes 292 shared cases. The finish review fixed the preview's
Windows leak-hit paths and run.ps1's stderr lines; nine `dir` and `--only` cases carry `oldEngines: ["bash"]`, since
the frozen PowerShell engine differs there and is deleted at cut-over.

- **First, carried from phase 7: the Windows survey and the Claude layout tool.** Phase 7 closed (2026-11-14) before
  the survey ran on work machine #1 (`docs/archive/windows-survey.md`). When the redacted answer is in, it settles the
  design's "Confirm on Windows" list and the Windows overlay's keys; then `tools/claude-layout.ts` writes the base,
  Linux and Windows `settings.json` layers and the v2 entries widened to Windows (`--cutover` drops the v1 Claude
  rows), tested on a temp copy against `dotfiles/linux/claude/settings.json` with `statusLine` as
  `mksync statusline`. The specs were phase 7's steps 32 and 33, removed from `docs/archive/plan-single-engine-7.md` by the
  commit "docs: plan single-engine 7, Windows steps to phase 8". Steps that don't need the answer go first; the plan
  stops at the survey step if it isn't in.
- Diff and the sync point, commit and the PR per profile, dconf and package drift, linked-folder suggestions, the
  `mksync` front door.
- The cases of the old engines that have no shared twin, ported (the phase 3 list). Their own plan,
  `docs/archive/plan-single-engine-8-port.md`, written when `docs/archive/plan-single-engine-8.md` finishes: about 370 shared cases
  and 150 unit and adapter tests would more than double the phase. Phase 8 ports only the dconf and drift groups, with
  their rules.
- The phase 8 review's fixes: `docs/archive/plan-single-engine-8-fixes.md` (the 14 Required findings of the finish review and
  the cheap Optional ones; the rest is in the design's "Open" under "Left by the phase 8 review").

### Phase 9: cut-over

Two plans: [plan-single-engine-9.md](archive/plan-single-engine-9.md) builds and tests on Linux everything below that needs no
real machine (Node and Bun from the clone, release workflow, `mksync update`, installers, setup with doctor and the
bootstrap question, the "before cut-over" fixes); `docs/archive/plan-single-engine-9-cutover.md`, written when it finishes,
tags the release, runs the real-Windows checklist and the Claude layout, and deletes the old engines.

**First plan done 2026-11-17** ([plan-single-engine-9.md](archive/plan-single-engine-9.md), branch `engine/cutover-prep`):
process adapter on `node:child_process`, clone launchers for Bun and Node, usage errors exit 2, atomic state and repo
writes that refuse symlinks, release workflow with `SHA256SUMS` and attestation, `mksync update`, installers that
download the checked program, and setup with doctor first and the Ubuntu bootstrap. Its PR also carries
[plan-single-engine-9-values.md](archive/plan-single-engine-9-values.md) (done 2026-11-18): on a fresh machine the program asks for a value
nothing else fills, during setup and pull, from the same input as their own questions.

**Done** 2026-11-20 ([plan-single-engine-9-cutover.md](archive/plan-single-engine-9-cutover.md)): part 1 on
`engine/cutover-config` (config picked by `schemaVersion`, the layout tool's personal keys, `v0.9.0` and the
real-machine checks), part 2 on `engine/cutover` (layout, tag `two-engines-final`, the bash and PowerShell engines
deleted, v1 configs refused, one `sync-config.json`). The finish review made the bootstrap run the program setup ran
from (`MKSYNC_PROGRAM`), so a fresh Ubuntu restores before the bin folder is on `PATH`. The research probe and its
workflow stay (they run only on demand). `v1.0.0` is tagged by Claude after the user's GO.

**Follow-up done** 2026-11-20 ([plan-single-engine-9-private-prep.md](archive/plan-single-engine-9-private-prep.md), branch
`engine/private-prep`, `v1.0.1`): everything a private repo needs works while it is still public. The install lines go
through a signed-in `gh` (`gh api … contents/install.sh | bash`, `… install.ps1 | Out-String | iex`); with `gh` signed
in, both installers clone with its credential helper (for that one command) and download the release through
`gh release download`, and so does `mksync update`. The lines that named the deleted scripts name `mksync check`,
`mksync setup` and `mksync commit`; `setup --bootstrap` on Windows stops as on macOS. The run sheet holds the five
"Confirm on Windows" checks for work #2 and #3.

- A release workflow builds the programs with checksums and `gh attestation`.
- The Claude layout goes live: `bun tools/claude-layout.ts <repo>` lists its writes, then `--cutover` writes the
  layers and drops the v1 Claude rows (a second run is refused), the synced
  `statusLine` runs `mksync statusline`, and `statusline.sh` is retired.
- `install.sh` and `install.ps1` download the program. The tool updates itself with `mksync update`, checking the
  config's `schemaVersion`.
- `mksync setup` gains doctor first, the Ubuntu bootstrap question and `--bootstrap`, with the four old cases the port
  left for them: `sync-setup-offers-bootstrap`, `sync-setup-doctor-fails`, `front-macos-setup-no-bootstrap`,
  `front-macos-bootstrap-flag`.
- The `.linked/` trees are converted. Tag `two-engines-final`, then delete the bash and PowerShell engines and their
  suites. `bootstrap/linux.sh` stays bash.
- The user runs the real-Windows checklist: what the VM couldn't run, plus a smoke run (install, first run, pull,
  push, and the run-from-clone fallback). Failures are fixed before the deletion is merged.

### Phase 10: private repo and review

Started 2026-11-20 (the user said development is done; GitHub Free): `docs/plan-single-engine-10.md`. On Free a
private repo loses enforced branch protection and attestations, so the plan first ships `v1.0.2` without the
attestation check while the repo is public, moves CI to the minutes rule, and cleans the docs before the switch.

Installs and updates already work on a private repo (phase 9's private-prep follow-up, `v1.0.1`).

**Part A done 2026-11-20** (PR #85, `v1.0.2`): no attestation check in the installers or `mksync update`, history
moved to `docs/archive/`, README and `CHANGELOG.md`. The `v1.0.2` release checked out (SHA256, `--version`, attestation
still made), and a real `v1.0.1` updated to `1.0.2` with and without `gh`.

**Part B done 2026-11-20**: CI minutes rule (macOS and Windows only when engine or installer files change) and the
review-gate comment listing a PR's new settings.

**Part E** (added 2026-12-15, before the switch): `mksync profile compare`, a read-only report of what the profiles
could share. Every feature lands before the switch; the switch and the steps after it come last.

- Make the repo private and rewrite `docs/decision-private-repo.md` to say what may be committed now. Lift the guard,
  so profiles, records and values are committed on the next push.
- CI minutes rule: Linux on every PR; macOS and Windows when engine or installer files change, on `master`, or on
  demand.
- The review-gate label check grows: a sync PR that brings a new setting (an entry, a file, a JSON key or a profile)
  gets a red check and a comment listing the new settings until the user adds `reviewed`.
- Roll back Claude's auto-approval (`TODO.md`).
