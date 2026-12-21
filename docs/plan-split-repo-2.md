# Split S2: the program stands alone

**Done** 2026-12-21 ([PR #185](https://github.com/makubexD/SyncSettings/pull/185)). As built: the leak scan, the bootstrap
and its package check are text imports in the program, run from a temp folder; `mksync bootstrap [--dry-run]` runs
the bootstrap with `--packages-only`. The shared cases are `front-bootstrap`, `front-bootstrap-windows`,
`front-bootstrap-ubuntu`, `front-bootstrap-ubuntu-fails`, `front-bootstrap-ubuntu-no-repo` and `help-top`, with the
runner's bootstrap stub named by `SYNC_BOOTSTRAP_SCRIPT`; `tests/linux/bootstrap.sh` adds `folder-*`,
`restore-no-mksync` and `packages-only*`. The `cli-auditor` pass found CLI-1..4 (UX and tests), all applied.

Phase S2 of [`plan-split-repo.md`](plan-split-repo.md); the rules are the contract's
["Settings repo"](sync-contract.md#settings-repo) section. Branch `feat/split-s2`. Started 2026-12-21. Nothing here
touches a real machine or GitHub: every run uses a temp home and a throwaway clone.

Checked before writing this plan: `bun build --compile` takes a `.sh` file as a text import
(`import s from "./s.sh" with { type: "text" }`), for the host, `bun-linux-x64` and `bun-darwin-arm64` targets, and
`.gitattributes` keeps every `*.sh` LF, so the built-in copy is byte-for-byte the source on every OS.

## Step 1: The leak scan runs from the program `[inline: contract wording and runner changes]`

- Shared cases first: both runners stop copying `scripts/ci` into each case's clone (`tests/parity/run.sh:824-826`,
  `run.ps1`'s list at :956 and its cleanup at :968). The `commit-*leak*` and `preview-leak-*` cases then fail with
  `ERROR: leak scan could not run; nothing was committed.` That failure is this step's red.
- Code: `src/adapters/leakscan.ts` imports `scripts/ci/leak-scan.sh` as text, writes it to a temp file (mode 600,
  removed in `finally`) and runs `bash <temp file> <paths>` in the repo root. The scan's rules and output stay as they
  are. A missing bash is still could-not-run; a missing script can no longer happen.
- `doctor`'s scan-bash line (`hasScanBash`) is unchanged.
- Unit test: the built-in text equals `scripts/ci/leak-scan.sh` on disk.
- Docs: contract ("Checks before pushing" says the scan is built in), `tests/parity/README.md`.

## Step 2: The bootstrap takes the settings folder `[worker]`

- `bootstrap/linux.sh` reads its settings folder from its first argument, defaulting to the folder above the script
  (today's behaviour), and its `PACKAGES_DIR` becomes `<settings>/packages/linux`.
- The two links back to the program repo go:
  - `scripts/ci/check-packages.sh` becomes a function in the script. The CI script stays as a thin wrapper that runs
    the same function, so CI keeps one rule set.
  - the `./mksync` fallback is dropped. The program is `MKSYNC_PROGRAM` or `mksync` on `PATH`, and otherwise the
    script stops with `ERROR: mksync not found; install it first.`
- Tests first, in `tests/linux/bootstrap.sh`: a case running the script from outside the settings folder, with the
  folder as its argument; a case with no `mksync` and no `MKSYNC_PROGRAM`. `scripts/ci/bootstrap-check.sh` passes the
  folder explicitly.
- Docs: the script's header comment, `docs/packages.md`, `docs/restore.md`.

## Step 3: The bootstrap is built into the program `[worker]`

- `src/adapters/bootstrap.ts` imports `bootstrap/linux.sh` as text and runs it the way `leakscan.ts` runs the scan:
  a temp file and `bash <file> <settings folder>`, with the terminal inherited.
- `setup --bootstrap` runs the built-in copy. `bootstrapScript()` no longer looks for an executable file in the
  clone; it offers the step on Ubuntu as today. The environment (`MKSYNC_PROGRAM`, `MKSYNC_SETUP_EXISTING`,
  `MKSYNC_SETUP_EXPORTED`) is unchanged.
- Unit test: the built-in text equals `bootstrap/linux.sh`. The setup unit tests that stub the script keep working
  through the adapter.
- Docs: contract ("mksync setup": the script is built in).

## Step 4: `mksync bootstrap [--dry-run]` `[inline: a new command; cli skill, then cli-auditor]`

- Contract and shared cases first:
  - `bootstrap --help`;
  - top-level help's new line and `130 cancelled (setup, bootstrap)`;
  - off Ubuntu, `ERROR: bootstrap is Ubuntu only.`, exit 1;
  - a bad option, exit 2.

  As built: step 3's `SYNC_OS_RELEASE` and `SYNC_BOOTSTRAP_SCRIPT` let a shared case fake Ubuntu, so
  `front-bootstrap-ubuntu` covers the run (the stub logs `<REPO> --packages-only [--dry-run]`); the script's own
  `--packages-only` is covered by `tests/linux/bootstrap.sh`.
- The script gains `--packages-only`, used by `mksync bootstrap`: it runs the package steps and skips import, links,
  plugins and preview. `--dry-run` is passed on. The exit code is the script's own, 130 on Ctrl-C.
- Parser, help and dispatch in `src/cli/` and `src/main.ts`.
- Finished with a `cli-auditor` pass.
- Docs: README's command table, `docs/restore.md`, `docs/daily-workflow.md`.

## Step 5: Docs and PR `[inline: user-facing docs]`

- `docs/layout.md`: `bootstrap/` and `scripts/ci/leak-scan.sh` are sources built into the program.
- `CHANGELOG.md` Unreleased: `mksync bootstrap`, and the leak scan and bootstrap built in.
- This plan marked **Done**, with the shared cases as built.
- Full local run (lint, `bun test src`, build, `run.ps1`), leak-scan, then the PR. The PR touches `ci.yml` only if
  `bootstrap-check` needs its new argument there. If it does, the PR waits for the user's label.
