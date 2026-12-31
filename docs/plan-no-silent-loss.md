# No silent loss: a sync never drops what only this machine has

Roadmap. Found 2026-12-10, when work #2's global git config was missing four `draft-*` aliases for a work project
(`work-tool-1`). Branch `docs/no-silent-loss` holds this plan; each phase gets its own branch and step plan
(`docs/plan-no-silent-loss-<n>.md`) when it starts. Nothing here changes the engine until phase 1's shared cases exist.

## What happened

Work #2 had settings added by hand before mksync adopted it. Its first syncs, 2026-11-26 on `v1.1.6`/`v1.1.7`, ran
with no sync point and replaced four local files with the repo's. Every one kept a `.bak` and a dated backup, but
nothing said which lines only this machine had, and the `.bak` is replaced by the next import of the same file.

| When (local time) | File                      | Merge             | Lost                                                                                                                  |
| ----------------- | ------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------- |
| 11-26 20:08       | `~/.gitconfig`            | `whole`           | five work aliases (the four `draft-*` and one more), `rerere.enabled`, a credential setting, a `url.*.insteadOf` rule |
| 11-26 22:48       | `~/.bashrc` (Windows)     | `whole`           | the nvm loader and a CLI's shell completion; nvm is still installed, so Git Bash no longer loads it                   |
| 11-26 22:48       | Windows Terminal settings | `whole`, every OS | six terminal profiles and the default profile, replaced by work #1's file (PR #95)                                    |
| 11-26 22:48       | `~/.claude/settings.json` | `json`            | `model` (`fable` became the base layer's `opus`)                                                                      |
| 11-26 22:48       | `~/.claude/RTK.md`        | `whole`           | the long text `rtk init` wrote, replaced by the repo's short one                                                      |

The machine's own copies are safe outside the repo (taken 2026-12-10, before any change). None of the lost text was
ever committed: `git log --all -S draft-` finds nothing, and no PR carried it.

## Why it happened

1. **No sync point, and replace by default.** Without `last-sync` the engine can't tell which side is newer, and the
   first run's question `Files that are already here?` still suggests `1) back up and replace`
   (`tests/parity/cases/setup-first-run-replaces`).
2. **`whole` on files that differ per machine.** `.gitconfig`, the Windows `.bashrc` and Windows Terminal's settings
   are `whole`, so the repo's bytes win, and a machine can keep a difference only as a whole private copy that stops
   taking the shared layers' changes. Windows Terminal's entry has no `os`, so each machine's push replaces every
   other machine's terminal profiles.
3. **A short-lived net.** `<file>.bak` is replaced by the next import, the dated backups keep the newest 20 runs, and
   pull prints `UPDATE <file>` without the lines it drops.
4. **Private layers live on one disk.** While the repo is public, a profile or machine layer is only in
   `<state>/profiles/` and `<state>/machines/`. A lost machine loses them, even once the sync keeps them.

## What already holds

- With a sync point, pull stops on an `OUT` or `BOTH` file (contract "Front door"); without one, interactive pull asks
  `[y/N]` and `--yes` refuses.
- Push's first-sync picker offers `p` (keep this machine's differences in its profile) for `json`, `gitconfig` and
  `whole` entries, suggested on a work profile.
- The `gitconfig` merge, its moves, narrowing and value checks are done (profile isolation phases 3 to 5). Its parser
  reads work #2's old `.gitconfig` and prints it back byte for byte, and decodes the aliases as git does (checked
  2026-12-10 against the copy, outside the repo).
- The switch of `.gitconfig` and the three `.gitconfig.local` entries to `merge: gitconfig` is planned
  (`docs/plan-profile-isolation-5.md`, "After the finish") and waits for every machine on `v1.13.0`; work #2 runs
  `v1.12.0`.
- The private switch is decided (`docs/decision-private-repo.md`); `docs/plan-private-prep.md` makes `profiles/` and
  `machines/` committed sync paths once the repo is private.

## Decided (the user, 2026-12-10)

1. **Work #2 gets back everything it had**, all in its profile layer: the git keys, the `.bashrc` lines, the terminal
   profiles, `model` and `RTK.md`. Which of them belong in a shared layer is a later question (6).
2. **The engine must tell, by content, whether a machine's files are its own changes**, and never overwrite them
   unasked, with or without a sync point.
3. **A machine can keep a change without promoting it**, and stop being asked about it; and it can undo one change
   safely, so it doesn't come back.
4. **Every phase is contract first**: a shared case per visible rule, `expect/` written from the contract, then code,
   then docs.
5. **Profile data stays out of the public repo** (CLAUDE.md rule 1) until the private switch, which follows this plan.
6. **Conciliation is its own command, run on demand, later**: it compares the profile layers and offers to move what
   every profile sets alike into a shared layer. Recorded in the design's Open list, not built here.

## Gaps

| #   | Gap                                                                                                                                                                                                                         | Phase |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| A   | No sync point means "unknown": a lost or invalid `last-sync` makes a used machine look new. The repo's history can tell instead: a local file equal to a past repo version is stale, one equal to none holds local changes. | 1     |
| B   | Setup's first-run question suggests replace even when local files hold changes.                                                                                                                                             | 1     |
| C   | A forced overwrite (`pull --force`, setup's replace, the picker's `r`) doesn't print the lines it drops.                                                                                                                    | 1     |
| D   | The first sync's dated backups rotate out after 20 runs.                                                                                                                                                                    | 1     |
| E   | No shared case reproduces this incident: local-only keys, no sync point, setup then pull.                                                                                                                                   | 1     |
| F   | The picker's `k` lasts one run: a change a machine keeps but won't promote is asked about on every push. `localOnlyKeys` is `json` only and per entry, for every machine.                                                   | 2     |
| G   | No per-key undo: only a whole file goes back to the repo's version (`pull --force <path>`, the picker's `r`).                                                                                                               | 2     |
| H   | `.gitconfig` and `.gitconfig.local` are `whole`.                                                                                                                                                                            | 3     |
| I   | Windows Terminal's settings are `whole` for every OS; the Windows `.bashrc` is `whole`, and a shell rc has no layered merge.                                                                                                | 4     |
| J   | Nothing warns when an entry uses `whole` for a file type that has a finer merge.                                                                                                                                            | 4     |
| K   | Work #2's lost settings are still missing.                                                                                                                                                                                  | 5     |
| L   | Work #1 and the personal machine were adopted the same way and were never checked.                                                                                                                                          | 6     |
| M   | Private layers have one copy until the private switch.                                                                                                                                                                      | 7     |
| N   | Every command but `update` needs to run inside the clone; elsewhere it stops with "no sync-config.json".                                                                                                                    | 8     |
| O   | `diff` lists only the changed files; seeing the changed keys or lines takes `preview` or `git diff --no-index`.                                                                                                             | 8     |
| P   | `update` prints nothing while it downloads the program (about 120 MB on Windows) and says nothing of where the time went.                                                                                                   | 8     |

## Phases

1. **Never overwrite unseen local changes** (A to E). Contract and shared cases first: with no usable sync point,
   pull, setup and push compare each file's export with the repo's past versions of it and label it as the diff
   would (`IN` when it matches one, local changes when it matches none), and can record the sync point found that
   way; setup suggests keeping, not replacing, when local changes exist; every forced overwrite prints the lines it
   drops; the first sync's backup folder is kept out of rotation; and a case replays this incident. **Done**
   2026-12-10 ([`plan-no-silent-loss-1.md`](plan-no-silent-loss-1.md)). As built, the commit found is never recorded
   as the sync point, and an overwrite prints how many lines it drops, not the lines (they can hold values).
2. **Hold and revert** (F, G). A per-machine hold list: a held key or file is never sent, never overwritten, and shows
   only as a count. A per-key revert that takes the repo's value back, keeping a `.bak`. New commands: their names,
   flags and exit codes go through the `cli` skill and the contract's "Front door" before any code. **Done**
   2026-12-18 ([`plan-no-silent-loss-2.md`](plan-no-silent-loss-2.md)): `mksync setting hold`, `unhold` and `revert`,
   and the picker's `h`.
3. **The `gitconfig` switch** (H): the PR already planned in `docs/plan-profile-isolation-5.md`, once every machine
   runs `v1.13.0`, plus a shared case where a work-only alias survives a later pull.
4. **Finer merges** (I, J): Windows Terminal's settings to `json`, so each profile layer adds its terminal profiles;
   a layered merge for shell rc files (decided in the design first); and a `check-config` warning for `whole` on a
   file type with a finer merge. Each a design decision before its cases
   ([`plan-no-silent-loss-4.md`](plan-no-silent-loss-4.md); part 1, Windows Terminal, **Done** 2026-12-28;
   part 2, shell rc files, **Done** 2026-12-29; part 3, `keepWhole`, **Done** 2026-12-29).
5. **Restore work #2** (K): put every lost setting back from the copy, `mksync push` with `p`, then check that
   `mksync setting list` shows them in profile `work2` and that a pull keeps them.
6. **Audit the other machines** (L): a read-only comparison of each `.bak` and dated backup with the live file, on
   work #1 and the personal machine; what they lost gets phase 5's treatment.
7. **Docs, the project rule, then the move to a settings repo** (M; the private switch was replaced on 2026-12-19
   by the split's S5, [`plan-split-repo.md`](plan-split-repo.md)): `whole` only for files every machine shares byte for
   byte, in `CLAUDE.md` and `docs/configuration.md`; until the switch, copy `<state>` somewhere safe after a push
   that wrote a private layer (`docs/daily-workflow.md`); then `docs/plan-work-machines.md` step 13. The docs part
   is **Done** 2026-12-30 ("Keep a copy of the state folder"; `check-config` enforces the rule for `.json` and git
   config files since phase 4 part 3); the move waits for S5.
8. **Day-to-day friction** (N, O, P), found on work #1 on 2026-12-11: setup records the clone's path and every
   command uses it outside the clone; `diff` shows the changed keys or lines as `preview` does; `update` prints each
   step and its time. Each goes through the `cli` skill and the contract first. **Done** 2026-12-11
   ([`plan-no-silent-loss-8.md`](plan-no-silent-loss-8.md)); status also suggests `mksync diff` before a push (Q).

Each phase's step plan is written when it starts, and ends with a docs step.

## Needs the user

- Phase 3: `mksync update` on the personal machine (work #1 and work #2 run `v1.14.0`). Until it ships, work #1 keeps
  its 6 `includeIf` lines in `~/.gitconfig` and isn't pushed.
- Phases 5 and 6: runs on the work machines; work details shown before any commit.
- Phase 7: the private switch.
