# Speed: overlap the waits, fewer serial child steps (`v1.5.1`)

Branch `engine/speed`. Contract: `docs/sync-contract.md` ("Diff", "Front door", "Public-repo guard (program only)",
"Package drift"). No command, flag, exit code, status line or file changes: every shared case passes unchanged, and
that is this plan's main test.

## Why

The user noticed delays. A preliminary benchmark on 2026-11-28, before this plan, in a throwaway `HOME` and a fresh
clone of the GitHub repo (median of 5 runs; Windows is the local VM, `tests/windows-vm/`):

| Command                         | Linux    | Windows VM | Where the time goes                                              |
| ------------------------------- | -------- | ---------- | ---------------------------------------------------------------- |
| `--version`                     | 50 ms    | 87 ms      | Bun's start-up; 18 ms / 47 ms with `--bytecode` (decision 5)     |
| `check`                         | 117 ms   | 246 ms     | local only                                                       |
| `status`                        | 700 ms   | 2,350 ms   | `git fetch` (550 ms / 1,000 ms) first, then the local check      |
| `diff`                          | 670 ms   | 1,375 ms   | `git fetch`, then the diff                                       |
| `preview`                       | 1,960 ms | 1,860 ms   | about 700 ms visibility request, then apt, pipx, code one by one |
| `statusline`                    | 210 ms   | 850 ms     | six `git` calls one after another                                |
| `doctor`                        | 1,200 ms | 200 ms     | `apt-mark` (280), `pipx` (280), `code` (130) one after another   |
| first run of a new `mksync.exe` | –        | 3.3 s      | Windows reading a new 110 MB file; once per update               |

Not the language: the program's own work is about 50–150 ms of each command. A rewrite in Rust would save about the
start-up (40–80 ms) and shrink the file, for 34,700 lines and every shared case re-proved (decision 6). The waits are
the network and child steps run one after another. On Windows `status` also has about 700 ms the visible child steps
don't explain; step 3 finds it.

## Decided (proposed, for review)

1. **Overlap, never reorder what's seen.** Work runs at the same time only when neither side reads what the other
   writes or fetches. Output is assembled in today's order. `pull` keeps fetch, then fast-forward, then the compare:
   the compare needs the merged tree.
2. **`status`: the fetch runs alongside the machine check.** The import check (`buildSnapshot`, `planCheck`) reads the
   working tree and the machine, never `origin/master`, so it runs while the fetch is in flight. The diff split reads
   `origin/master` (contract "Diff", `theirs`), so it starts only after the fetch has finished, as today.
3. **`mksync diff` is unchanged in this plan.** Its `theirs` is `origin/master`, so the fetch must finish first.
   Overlapping the machine side of the diff needs the diff split into two parts; it goes in the design's "Open".
4. **The public-repo guard overlaps read-only work only.** `exportGuard` starts as early as today's checks allow and
   is awaited before the first write and before the first output line that depends on it. Nothing is cached: a cached
   "private" answer could let a public repo take values (alternative: cache the answer for a day; rejected for that
   reason).
5. **Bytecode build:** `bun build --compile --minify --bytecode --format=esm`, locally and in CI's four targets. The
   file grows about 2.5%; start-up drops about 40 ms on every command. Touching `.github/workflows/ci.yml` means this
   plan's PR waits for the user's `reviewed` label (CLAUDE.md, auto-approval rule 3).
6. **Stay on TypeScript and Bun.** No rewrite. Revisit only if step 10's (After) numbers leave a command over 1 s that isn't
   the network.
7. **A trace for slow runs, outside the contract.** `MKSYNC_TRACE=<file>` appends one line per child step to that
   file: start time since launch, duration, exit code, the command's name and its first argument only (never later
   arguments, which can hold values or paths). Unset, nothing changes. It writes no stdout or stderr, so it is a debug
   aid documented in `docs/performance.md`, not the contract, and has no shared case.
8. **Not in this plan (needs the user's yes, goes in "Open"):** skipping `status`'s fetch when one ran a few minutes
   ago. It would remove the last network second on Windows but changes what `Origin: up to date` promises.

## Step 1: Design and contract notes `[inline: contract wording]`

Files: `docs/design-layers.md`, `docs/sync-contract.md`.

- Design "Open": decision 3 (overlap `mksync diff`'s machine side with its fetch), decision 8 (skip a recent fetch),
  and push's own guard call in `src/app/commit.ts` (left serial in this plan).
- Contract "Front door", the `status` row: add "The fetch runs alongside the import check; the diff split waits for
  it." No other contract text changes.

Test: `npx prettier --check docs/sync-contract.md docs/design-layers.md`; `grep -n "alongside the import check"
docs/sync-contract.md` prints one line.

## Step 2: Benchmark and trace `[worker]`

Files: `tools/bench.sh`, `tools/bench.ps1`, `src/adapters/process.ts`, `src/adapters/process.test.ts`.

- `tools/bench.sh [--engine <path>] [--runs <n>]` (dev-only, bash): makes a throwaway `HOME` and a clone of this
  repo's `origin` URL under `mktemp -d`, then times `--version`, `check`, `status`, `diff`, `preview`, `statusline`
  (stdin `/dev/null`) and `doctor`, `n` runs each (default 5), and prints one line per command: median ms, then every
  run. It also times `git fetch -q origin master` alone. It never touches the real `HOME` and deletes its folder on
  exit (`trap`). Default engine `dist/mksync`.
- `tools/bench.ps1 [-Engine <path>] [-Runs <n>]`: the same for Windows PowerShell 5.1 (no `??`, no ternary), with
  `USERPROFILE` and `HOME` pointed at the throwaway folder. It never enables `core.fsmonitor`: its daemon outlives the
  run and hangs the VM's job runner.
- `process.ts`: when `MKSYNC_TRACE` is set and not empty, `run` and `runSync` append
  `<startMs>\t<durationMs>\t<exit|timeout|notStarted>\t<command>\t<firstArg>\n` to that file (`appendFileSync`,
  `<command>` is the base name only; `<firstArg>` is empty when there is none). A failing append is ignored after its
  first failure: the trace never changes a run (a `shortcut:` comment says so). Start times are milliseconds since
  the process started (`performance.now()`), whole numbers.
- `process.test.ts` cases: with `MKSYNC_TRACE` unset, `run(["git","--version"])` writes no file; set to a temp file,
  one `run` and one `runSync` write two lines with five tab-separated fields, the 4th `git`, the 5th `--version`; a
  run with arguments `["git","commit","-m","secret"]` writes neither `-m` nor `secret`; an unwritable path still
  returns the command's real result.

Test: `bun test src/adapters/process.test.ts`; `bash -n tools/bench.sh`; `tools/bench.sh --runs 1` prints 8 lines.

## Step 3: Baseline `[inline: measuring on this machine and in the Windows VM]`

Files: `docs/performance.md`.

- Run `bun run build`, `tools/bench.sh` on Linux and `tools/bench.ps1` in the VM, then one `status` and one `preview`
  with `MKSYNC_TRACE` on each OS. Write `docs/performance.md`: how to run the bench and the trace, the baseline table,
  and the top five child steps by time per OS. If the Windows `status` gap (about 700 ms) isn't a child step, say what
  it is, and add any step it calls for to this plan before step 4 (committed as `docs: plan speed edits`).

Test: `npx prettier --check docs/performance.md`; the file has a "Baseline" table with both OSes.

## Step 4: The Windows OS name alongside the fetch `[worker]`

Files: `src/adapters/osname.ts`, `src/adapters/osname.test.ts`, `src/app/status.ts`.

Step 3 found the Windows `status` gap: `readOsName` runs `powershell.exe … Get-CimInstance` with `runSync` before
anything else, 2.3–2.4 s in the VM, then the fetch waits for it (`docs/performance.md`).

- `osname.ts`: `readOsName` becomes `async` and returns `Promise<string>`; `commandLine` uses `run` instead of
  `runSync`, with the same argv, `stdout: "pipe"` and `stderr: "ignore"`. Every answer stays as it is (`SYNC_OS_NAME`
  first, `unknown` on a failed or empty caption, `PRETTY_NAME` on Linux). `readOsId` is unchanged.
- `status.ts`, `executeStatus`: call `readOsName` first and keep its promise, not awaited (the child is spawned by the
  call); await it only when building `facts`. Nothing else in `status` changes.
- `osname.test.ts`: the existing cases `await readOsName(…)`; `readMacosName`'s child script awaits it. No new cases:
  the answers don't change.

Test: `bun test src/adapters/osname.test.ts`; `bun run lint`; `bun run build && tests/parity/run.sh --engine
dist/mksync "status"`; in the VM a `MKSYNC_TRACE` run of `status` shows `git fetch` starting before `powershell.exe`
ends.

## Step 5: `status` fetches alongside the machine check `[worker]`

Files: `src/app/status.ts`.

- `gitFacts` splits in two: the probes (`rev-parse --is-inside-work-tree`, `remote get-url origin`,
  `rev-parse --abbrev-ref HEAD`), awaited first as today, and the rest. When the probes say a fetch is due (on
  `master` with an origin), `fetchOrigin` is called and its promise kept, not awaited: the child process is spawned
  by that call, before the check starts. Then the import check (snapshot and `planCheck`) runs, then the fetch is
  awaited, then `rev-list --count` and the unsent count, then `diffSplit` (which reads `origin/master`) only when the
  check found a difference, as today. `statusLines` and every printed line stay as they are; the non-`master`,
  no-origin and not-a-clone paths run no fetch, as today.
- No unit test file exists for `status.ts`; the shared `status` cases are its test.

Test: `bun run lint`; `bun run build && tests/parity/run.sh --engine dist/mksync "status"`; a `MKSYNC_TRACE` run of
`status` in a clone of the GitHub repo shows `git fetch` starting before the first `dconf` line.

## Step 6: The public-repo guard overlaps the export's read-only work `[worker:high: reasoning: the guard must still decide before any write while its network call overlaps the snapshot]`

Files: `src/app/export.ts`, `src/app/export.test.ts`.

- In the run that calls `exportGuard` (around `src/app/export.ts:1540`), start `exportGuard(...)` right after
  `startRun` succeeds, without awaiting it, then do the read-only work that comes before the first write or the first
  guard-dependent line (building the snapshot and the plan). Await the guard before the first file write, the first
  backup, and the first printed line that today comes after the guard. If any of that work writes (a backup, a
  record, a temp file outside the OS temp folder), it moves after the await instead.
- A rejected guard promise is still awaited (no floating promise) and fails the run exactly as today.
- `export.test.ts` cases: a fake visibility answer that resolves after the snapshot is built still refuses a refused
  path with today's text and writes nothing; a private answer still reads both backup sides; a public repo whose
  tracked files can't be listed still stops with `CANNOT_LIST_TRACKED`.

Test: `bun test src/app/export.test.ts`; `bun run build && tests/parity/run.sh --engine dist/mksync
"guard|preview|export|push"`. Reviewed by `ts-security-auditor` as well as `ts-code-reviewer`.

## Step 7: Package lists run at the same time `[worker]`

Files: `src/adapters/packages.ts`, `src/adapters/packages.test.ts`, `src/adapters/snapshot.ts`, `src/app/doctor.ts`.

- A `RunAsync` type next to `Run`, backed by `run` in `process.ts`. `readInstalled` becomes async: the apt chain
  (`dpkg-query`, then `apt-mark`, in today's order), `snap`, `pipx` and `vscode` start together (`Promise.all`); the
  result object keeps the contract's order. `readDriftReport` becomes async and keeps its rule that a read that
  throws is no report. `snapshot.ts:297` and `doctor.ts:213` await it.
- `packages.test.ts`: the existing cases move to the async fake; one new case has a fake whose `pipx` resolves before
  `apt-mark` and checks the drift lines are byte-identical to the serial order.

Test: `bun test src/adapters/packages.test.ts src/app/doctor`; `bun run build && tests/parity/run.sh --engine
dist/mksync "drift|doctor|preview"`.

## Step 8: `statusline`'s git calls at the same time `[worker]`

Files: `src/adapters/statusline.ts`, `src/adapters/statusline.test.ts`, `src/main.ts`.

- The branch, porcelain, ahead/behind, age and the two `diff --numstat` calls start together through the async `run`
  (`--no-optional-locks` kept); the line is built from their results as today. A call that fails gives today's
  fallback for its part. `main.ts` awaits the statusline; its catch-all still prints `STATUSLINE_UNAVAILABLE`.
- `statusline.test.ts`: existing cases pass on the async fake; one case where the age call fails still prints the
  rest.

Test: `bun test src/adapters/statusline.test.ts`; `bun run build && tools/statusline-parity.sh`.

## Step 9: Bytecode build `[worker:low]`

Files: `package.json`, `.github/workflows/ci.yml`.

- `package.json` `build`: `bun build --compile --minify --bytecode --format=esm src/main.ts --outfile dist/mksync`.
- `ci.yml`: the same three flags on its five `bun build --compile` lines (lines 87, 130, 132, 134, 136), nothing else.

Test: `bun run build && dist/mksync --version`; `tests/parity/run.sh --engine dist/mksync` passes in full.

## Step 10: After `[inline: measuring on this machine and in the Windows VM]`

Files: `docs/performance.md`.

- Rerun step 3's bench on both OSes with the new build; add an "After" table next to "Baseline". If a command is
  still over 1 s for reasons other than the network, name the cause in the design's "Open".

Test: `npx prettier --check docs/performance.md`; the file has an "After" table with both OSes.

## Step 11: Docs and version `[worker:low]`

Files: `CHANGELOG.md`, `package.json`, `docs/performance.md`, `README.md`.

- `package.json` version `1.5.1`. `CHANGELOG.md` `## v1.5.1 (<date>)`, `### Changed`: faster `status`, `preview`,
  `push`, `doctor` and `statusline`, with step 10's before/after numbers; output unchanged. `docs/performance.md` ends
  with "Next" (design "Open" items 3 and 8). `README.md` links `docs/performance.md` from its docs list. The tag and
  release wait for the user.

Test: `npx prettier --check CHANGELOG.md docs/performance.md README.md`; `grep -n '"version": "1.5.1"'
package.json` prints one line.
