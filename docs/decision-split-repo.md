# Decision: a public program repo and a private settings repo per person

Date: 2026-12-19. Status: proposed (the design in [`plan-split-repo.md`](plan-split-repo.md) waits for the user's
approval). Supersedes [`decision-private-repo.md`](decision-private-repo.md).

## Decision

mksync is split in two:

- **The program repo** (this one) stays public: the code, tests, installers, docs and a starter set of settings. It
  holds no real person's settings. Anyone installs the program with a plain `curl … | bash` or `irm … | iex`.
- **A settings repo**, private, one per person: `sync-config.json`, `dotfiles/`, `packages/`, `profiles/`,
  `machines/` and the committed values. `mksync setup` creates it from the starter (or clones an existing one) and
  records where it is, as it records the clone today.

The repo is not made private. Phase 10's part C (the visibility switch) is replaced by moving the user's own
settings into a new private settings repo (S5).

## Why

The earlier decision kept one repo and made it private, for one user. Weighed again on 2026-12-18:

| | Split (chosen) | One private repo |
| --- | --- | --- |
| Install | Public program: plain `curl` / `irm`, no sign-in for the program | Every install needs `gh` signed in first |
| Other people | Each gets a private settings repo of their own | They would need a copy of everything, settings included |
| Review gate and CI | The program repo keeps enforced branch protection and free macOS and Windows runners | GitHub Free has no branch protection on a private repo, and macOS and Windows minutes count against a quota |
| Leaks | Real values live only in a private repo; the public one never sees them | Fine while private; publishing it later publishes the whole history |
| Work | About 1.5 to 2 times what is left of phase 10, mostly installers and setup, which the install-from-any-terminal plan changes anyway | Smaller now, undone the day anyone else uses it |

The code is already close to it: the repo is found by `sync-config.json` and `<state>/clone`, the public-repo guard
reads the origin the settings live in, and the shared cases already run on settings-only temp repos.

## What stays

- `leak-scan` and the `sanitize` rules: real secrets belong in no repo, and placeholders exist because machines
  differ. The settings repo gets its own `leak-scan` job.
- Rule 1 of `CLAUDE.md` holds until S5: no real values in this repo, and profiles, records and values stay in local
  state, where the guard keeps them.
- The program never writes `master` of either repo: push opens a PR, pull has its guard.

## Open (to settle in S1, in the design's "Open" list)

- The starter is embedded in the program (versioned with it), or a small public template repo.
- `bootstrap/linux.sh` ships as a release asset, or embedded.
- The schema rule: the program reads `schemaVersion` N and N-1, and `mksync config migrate` rewrites a settings
  repo's config through a PR.
- The migration order for the work machines, work #2 last (its rescue copy, no forced pull).
