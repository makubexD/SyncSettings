# Performance

How fast `mksync`'s commands are, where the time goes, and how to measure it. The plan behind this file is
`docs/plan-speed.md`. Nothing here is contract: the bench and the trace are debug aids, and no shared case reads them.

## Measuring

### The bench

`tools/bench.sh` (Linux, macOS) and `tools/bench.ps1` (Windows PowerShell 5.1) make a throwaway home and a fresh
clone of this repo's `origin` in a temp folder, time each command there, and delete the folder at the end. The real
home is never touched.

```bash
bun run build
tools/bench.sh [--engine dist/mksync] [--runs 5]
```

```powershell
tools\bench.ps1 [-Engine dist\mksync.exe] [-Runs 5] [-Origin <url>]
```

Each line is one command: the median in milliseconds, then every run. The commands are `--version`, `check`,
`status`, `diff`, `preview`, `statusline` (stdin empty) and `doctor`; the last line times `git fetch -q origin master`
alone, the network part of `status` and `diff`. In the local Windows VM (`tests/windows-vm/`) the repo copy has no
`.git`, so pass the URL:

```bash
bun build --compile --minify --bytecode --format=esm --target=bun-windows-x64 src/main.ts --outfile dist/mksync.exe
tests/windows-vm/vm.sh run "powershell -NoProfile -ExecutionPolicy Bypass -File tools/bench.ps1 -Origin $(git remote get-url origin)"
```

The first run of a new `mksync.exe` is slow (Windows reads the whole file once); the median leaves it out.

### The trace

`MKSYNC_TRACE=<file>` makes the program append one line per child step to that file, tab-separated:

| Field     | Meaning                                                                     |
| --------- | --------------------------------------------------------------------------- |
| start     | milliseconds since the program started                                      |
| duration  | milliseconds the child step took                                            |
| outcome   | the exit code, `timeout`, or `notStarted` (missing command or spawn error)  |
| command   | the command's base name (`git`, `powershell.exe`)                           |
| first arg | its first argument only; later ones can hold values or paths, so never them |

Unset or empty, nothing is written. A trace file that can't be written is skipped: the run is never changed, and
nothing goes to stdout or stderr. Run it in a throwaway clone, as the bench does:

```bash
MKSYNC_TRACE=/tmp/trace.tsv dist/mksync status </dev/null
sort -t$'\t' -k2,2nr /tmp/trace.tsv | head
```

Lines with close start times ran at the same time. Time with no child step running is the program's own work.

## Baseline

2026-11-28, `v1.5.0` plus the trace (`engine/speed` at step 3), median of 5 runs. Linux is this machine; Windows is
the local VM. The network was slower than in the plan's preliminary run (`git fetch` 800 ms against 550 ms on Linux),
so compare a later run with `git fetch`'s own line.

| Command      | Linux    | Windows VM |
| ------------ | -------- | ---------- |
| `--version`  | 68 ms    | 87 ms      |
| `check`      | 165 ms   | 267 ms     |
| `status`     | 1,286 ms | 3,046 ms   |
| `diff`       | 956 ms   | 1,731 ms   |
| `preview`    | 2,307 ms | 1,931 ms   |
| `statusline` | 251 ms   | 1,616 ms   |
| `doctor`     | 1,463 ms | 236 ms     |
| `git fetch`  | 800 ms   | 735 ms     |

The VM has no `gh`, so its `preview` makes no visibility request (`notStarted` in the trace), and its `doctor` finds
fewer tools to ask.

### Top child steps

One traced run of `status` and `preview` per OS, in a fresh clone.

**Linux, `status`** (1,191 ms):

| Child step                | Time   | Note                                                      |
| ------------------------- | ------ | --------------------------------------------------------- |
| `git fetch`               | 819 ms | starts at 90 ms; the import check waits for it            |
| `git status` (first)      | 166 ms | a fresh clone's first index refresh; about 15 ms after    |
| `dconf dump` (10 at once) | 19 ms  | the ten run at the same time, about 25 ms for all of them |
| `git status` (second)     | 13 ms  |                                                           |
| `git rev-parse`           | 9 ms   |                                                           |

**Linux, `preview`** (2,943 ms):

| Child step               | Time     | Note                                  |
| ------------------------ | -------- | ------------------------------------- |
| `code --list-extensions` | 1,059 ms | the four package lists run one by one |
| `gh repo` (visibility)   | 646 ms   | the public-repo guard                 |
| `apt-mark showmanual`    | 321 ms   |                                       |
| `pipx list`              | 270 ms   |                                       |
| `snap list`              | 201 ms   |                                       |

**Windows VM, `status`** (4,550–4,703 ms, two runs):

| Child step            | Time           | Note                                          |
| --------------------- | -------------- | --------------------------------------------- |
| `powershell.exe`      | 2,318–2,418 ms | the OS caption, first and alone (see below)   |
| `git fetch`           | 1,155–1,457 ms | starts only when the caption is read          |
| `git status`          | 171–335 ms     |                                               |
| `git rev-parse`       | 69–246 ms      | each `git` start costs about 70 ms on Windows |
| `git status` (second) | 95–119 ms      |                                               |

**Windows VM, `preview`** (2,971 ms):

| Child step             | Time   | Note                            |
| ---------------------- | ------ | ------------------------------- |
| `bash.exe` (leak scan) | 514 ms | Git Bash starting is most of it |
| `git read-tree`        | 161 ms |                                 |
| `git hash-object`      | 127 ms |                                 |
| `git cat-file`         | 116 ms |                                 |
| `git ls-tree`          | 114 ms |                                 |

### What the traces found

- **The Windows `status` gap is the OS name.** The plan's "about 700 ms the child steps don't explain" is a child
  step after all: `readOsName` (`src/adapters/osname.ts`) runs
  `powershell.exe -NoProfile -NonInteractive -Command "(Get-CimInstance Win32_OperatingSystem).Caption"` with
  `runSync`, before anything else. Starting PowerShell and loading CIM takes 2.3–2.4 s in the VM, and the fetch waits
  for it. Plan step 4 starts it alongside the fetch; the output is the same.
- **Windows `preview` has about 900 ms with no child step**, between the visibility check (157 ms) and
  `git ls-files` (1,053 ms). That is the program's own work or a lookup that isn't a child step; step 10 looks at it
  again with the new build.
- **Each child step on Windows costs about 70 ms just to start** (`git rev-parse` and `git remote` take 70 ms there,
  3–9 ms on Linux), so on Windows the number of serial `git` calls matters more than what they do. `statusline`'s six
  calls one after another (plan step 8) are the clearest case: 1,616 ms in the VM.
- **On Linux the waits are the network and the package lists**: `status` and `diff` are mostly `git fetch`, and
  `preview` spends about 1.9 s on `code`, `apt-mark`, `pipx` and `snap` run one after another (plan step 7).

## After

2026-11-28, `engine/speed` at step 9 (overlapped fetch, parallel package lists and statusline git calls, bytecode
build), median of 5 runs, same machines as the baseline. `git fetch` alone took 839 ms on Linux and 970 ms in the VM,
close to the baseline's, so the rows compare directly.

| Command      | Linux before | Linux after | Windows VM before | Windows VM after |
| ------------ | ------------ | ----------- | ----------------- | ---------------- |
| `--version`  | 68 ms        | 18 ms       | 87 ms             | 38 ms            |
| `check`      | 165 ms       | 68 ms       | 267 ms            | 166 ms           |
| `status`     | 1,286 ms     | 869 ms      | 3,046 ms          | 1,421 ms         |
| `diff`       | 956 ms       | 894 ms      | 1,731 ms          | 1,315 ms         |
| `preview`    | 2,307 ms     | 949 ms      | 1,931 ms          | 1,492 ms         |
| `statusline` | 251 ms       | 144 ms      | 1,616 ms          | 492 ms           |
| `doctor`     | 1,463 ms     | 530 ms      | 236 ms            | 146 ms           |
| `git fetch`  | 800 ms       | 839 ms      | 735 ms            | 970 ms           |

- **Over 1 s for the network:** Windows `status` and `diff` are now mostly `git fetch` (decisions 3
  and 8 in the design's "Open").
- **Over 1 s for another reason:** Windows `preview`. The baseline's 900 ms with no child step is gone; what is left
  is the leak scan's Git Bash start (about 470 ms) and about a dozen `git` calls one after another at 70–110 ms each.
  Named in the design's "Open" ("Speed leftovers").

## The repo's history (no sync point)

2026-12-10, `engine/no-silent-loss-1` step 3 (`docs/plan-no-silent-loss-1.md`), on work #2 (Windows 11, not the VM),
median of 5 runs of `mksync diff`. A throwaway clone of this repo (local origin, so the fetch is near free), a temp
home and state folder, no sync point and no machine record. The old engine is `HEAD` before the step, built with
the same flags. Only a diff with no sync point and a `?` file reads the history; with a sync point nothing changes.

| Home files                                                | Labels (new engine)  | Before   | After    |
| --------------------------------------------------------- | -------------------- | -------- | -------- |
| four `whole` files, each the repo's with a line added     | 4 `?` (no match)     | 813 ms   | 956 ms   |
| two of them an older repo version (over 1,100 commits ago) | 2 `IN`, 2 `?`        | 1,023 ms | 1,243 ms |

The walk read at most 9 commits (the files' whole history; `HISTORY_LIMIT` is 50) with two git calls, and planned
the export once per commit until every file was settled: 143 to 220 ms more in all, roughly 15 to 25 ms per commit
read. How that splits between git and the planning wasn't traced.

## Next

The design's "Open" ("Speed leftovers") holds what this plan left:

- **Overlap `mksync diff`'s machine side with its fetch** (plan decision 3): reading and sanitizing the local files
  could run during the fetch, once the diff is split into a machine part and a repo part with the same output.
- **Skip a recent fetch in `status`** (plan decision 8): it would remove the network from most runs, but
  `Origin: up to date` would then mean "as of the last fetch". It needs the user's yes, and a way for the origin line
  to say so.
