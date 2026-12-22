# SyncSettings

Keeps dotfiles and app settings the same on Linux, macOS and Windows machines. The files live in this git repo, every
change arrives as a pull request, and nothing reaches `master` until the PR is reviewed and merged.

## Install

The install goes through the [GitHub CLI](https://cli.github.com) (`gh`), signed in to your GitHub account: the repo
is private, and a signed-in `gh` is what fetches the installer, clones the repo and downloads the program.

Linux, in a terminal:

```bash
sudo apt-get install gh
gh auth login
gh api -H 'Accept: application/vnd.github.raw' repos/makubexD/SyncSettings/contents/install.sh | bash
```

macOS 13 or newer, in a terminal, with [Homebrew](https://brew.sh) installed (the installer then asks to run
`brew install bash jq`):

```bash
brew install gh
gh auth login
gh api -H 'Accept: application/vnd.github.raw' repos/makubexD/SyncSettings/contents/install.sh | bash
```

Windows, in PowerShell (the 5.1 that comes with Windows is enough). Open a new window after installing `gh`, so it is
on `PATH`:

```powershell
winget install --id GitHub.cli -e
# open a new PowerShell window, then:
gh auth login
gh api -H 'Accept: application/vnd.github.raw' repos/makubexD/SyncSettings/contents/install.ps1 | Out-String | iex
```

Each one asks before installing a missing tool (`git`, `jq` and `diffutils` on Linux, `bash` and `jq` on macOS, Git
and the GitHub CLI on Windows), clones the repo to `~/SyncSettings`
(`%USERPROFILE%\SyncSettings`), downloads the `mksync` program for your system from the latest
[release](https://github.com/makubexD/SyncSettings/releases), checks that it's the file the release published, puts it
on your `PATH`, and runs `mksync setup`. On Windows, open a new window afterwards so it finds `mksync`. With no terminal
to ask in (CI, a script), the install still succeeds and ends with `Setup needs a terminal. Run mksync setup when
ready.`

Setup asks a few questions, one at a time, each with a suggestion (Enter takes it) and a hint. Type `<` to go back.
Before anything is written it shows what it will do, with `Run`, `Back`, `Change an answer` and `Don't run`; Ctrl-C
before `Run` writes nothing. Run from a script or a pipe, it prints plain lines instead and takes its answers from
flags (`mksync setup --help`) and from any lines piped in; with neither a terminal nor an answer piped in, it stops at
its first question with `ERROR: setup needs a terminal or --yes.`, exit 2. The
[first run](docs/daily-workflow.md#the-first-run) shows both.

On a machine with no settings repo yet, setup first asks for one: make a new private repo from mksync's starter
(`--create-repo <name>`) or use one you already have (`--clone-repo <owner/name>`), and where it goes
(`--repo-folder <path>`). It answers the rest against a temporary copy, so nothing is made on GitHub or on this machine
before `Run`. `mksync doctor` then says whether the repo is private and whether its leak-scan check is current; `mksync
push` updates that check after you update mksync.

To update the program later, run `mksync update`. Your settings come with `mksync pull`. Running the install line again
also works: it updates the clone and the program.

If your machine won't run a downloaded program (a work policy, for example), install it to run from the clone instead.
That needs [Bun](https://bun.sh) or [Node](https://nodejs.org) 22.18 or newer:

```bash
gh api -H 'Accept: application/vnd.github.raw' repos/makubexD/SyncSettings/contents/install.sh | bash -s -- --runtime node
```

```powershell
$env:SYNCSETTINGS_RUNTIME = 'node'; gh api -H 'Accept: application/vnd.github.raw' repos/makubexD/SyncSettings/contents/install.ps1 | Out-String | iex
```

Use `bun` instead of `node` for Bun. Installed this way, `mksync update` says to use `git pull` in the clone instead.

**Two GitHub accounts on one machine** (a work account and your own): the installer sets the clone to sign in as the
repo's owner, and `mksync` runs `gh` with the owner's token, so your active `gh` account can stay the work one. Sign in
to both first (`gh auth login` for each). If the repo is private and your active account can't see it, the install
line itself fails: run `gh auth switch --user <you>` before it and switch back after. `mksync doctor` reads
`OK git login` when the clone is set.

`SYNCSETTINGS_REPO_URL`, `SYNCSETTINGS_DIR` and the other `SYNCSETTINGS_*` variables change the defaults, for example
for a fork; the [install section](docs/sync-contract.md#install) lists them all.

## Every day

| Command                                      | Does                                                                                                        |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `mksync`                                     | Shows where this machine stands: updates waiting, changes not sent, files that differ, and what to run next |
| `mksync pull`                                | Gets the latest repo, shows what changes here, and applies it after you say yes                             |
| `mksync push`                                | Copies this machine's changes into the repo, shows them, and opens a pull request after you say yes         |
| `mksync setup`                               | First run on a machine. On Ubuntu it also offers to restore your apps and packages                          |
| `mksync bootstrap`                           | On Ubuntu, installs the apps and packages in `packages/linux/`; your settings files stay with `mksync pull`  |
| `mksync doctor`                              | Checks the tools, the GitHub sign-in and the setup, and says how to fix what's missing                      |
| `mksync update`                              | Replaces the `mksync` program with the latest release, if it's newer                                        |
| `mksync pull <path>`, `mksync push <path>`   | Takes or sends only the files you name, such as `mksync pull ~/.bashrc`                                     |
| `mksync setting list`, `mksync setting move` | Shows what a profile or system sets above the shared settings, and moves one setting to another layer       |
| `mksync setting hold`, `mksync setting unhold` | Keeps one setting or file as it is on this machine: pull leaves it, push never sends it       |
| `mksync setting revert`                      | Takes the repo's value back for one setting or file on this machine, keeping a `.bak`                      |
| `mksync machine show`, `mksync profile show` | Shows this machine's record, or a profile: its modules, the names of its values and its layer files         |
| `mksync machine list`, `mksync profile list` | Lists the machine and profile names on this machine                                                         |
| `mksync profile set`, `mksync profile compare` | Changes a profile's reach (`--reach all\|profile`), or shows how two profiles' settings differ             |

The commands, their wording and their exit codes are the same on every system. `--yes` answers the questions for you,
and `mksync push` needs `gh auth login` once. `mksync --help` lists every command, and `--help` after any command or
verb (`mksync setting move --help`) explains it.

On a machine with no record yet, `mksync` says `Next: mksync setup`. `mksync setup` guesses every answer before it
asks: the profile (`personal` on a Linux machine with no domain, a new `work<n>` otherwise), the public name, and each
value it needs. A first run is mostly Enter at each guess. A typed answer it can't use (a profile name with capitals,
a value holding a tab) is asked again with the reason. Before it writes anything, the summary says what a yes does
under `This will:` and prints the choices as one `Same as: mksync setup …` command; nothing is asked after the
confirm. When the first run would replace files already on the machine, it lists them (each keeps a `.bak`) and the
confirm is `[y/N]`, so Enter keeps your files. A run that ends well names the next step:
`Done. Next: mksync status any time; mksync push after you change a setting.`

Every question has a flag, so a scripted setup needs no input. An unattended run needs `--profile` and a
`--value KEY=VALUE` for each value with no guess; `--linked-folder PATH=profile|machine|no` answers a linked folder's
question and `--value-layer KEY=profile|machine` a value's `kept on` question:

```bash
mksync setup --yes --profile work1 --linked-folder '~/work-tool-1-scripts=machine' --value-layer OTHER=machine
```

To set up another machine the same way, run its `Same as:` line there with `--yes`: it repeats every answer that
differs from its suggestion. Without `--yes`, a run with no terminal and nothing piped in (Claude Code's `!`, for
example) stops at its first question with `ERROR: setup needs a terminal or --yes.`, exit 2, and writes nothing.

What good looks like on Linux (`mksync`, then `mksync doctor`):

```text
  SyncSettings  linux (Ubuntu 26.04.1 LTS)
  Repo      : /home/you/SyncSettings
  Origin    : up to date
  Unsent    : none
  Machine   : matches the repo

  Next: nothing to do.

  OK       bash 5.3.9(1)-release
  OK       git
  OK       jq
  OK       cmp
  OK       gh (signed in)
  OK       repo clone with origin
  OK       mksync on PATH
  OK       values
  Ready.
```

In `doctor`, `WARN` is worth fixing and `MISSING` stops `setup`; each line says how to fix it.

## See before you change anything

| Command          | Shows                                                                                                                       | Direction      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `mksync`         | How many updates, unsent changes and differing files there are                                                              | both           |
| `mksync check`   | Every file the clone would change on this machine. It doesn't fetch: if `mksync` shows updates waiting, a pull changes more | repo → machine |
| `mksync preview` | Exactly what a push would send, as a diff                                                                                   | machine → repo |
| `mksync diff`    | What changed, file by file and line by line, which side changed it, and what you can run next, after a fetch                | both           |

All four write nothing. In the check, `CREATE` is a file this machine doesn't have yet, `UPDATE` one the pull would
overwrite (keeping a `.bak`), and `EXTRA` a local file the repo doesn't have, which is kept. In the preview, `ADDED`,
`MODIFIED` and `REMOVED` say what would change in the repo.

The check can't tell which side is newer; `mksync diff` can. It lists each changed file by its path on this machine
(`~/.gitconfig`) under `Changed in the repo` (pull takes it), `Changed on this machine` (push sends it) or `Changed on
both sides` (you decide), shows the changed lines, and ends with the commands that apply. Elsewhere these are the
labels `IN`, `OUT` and `BOTH`. `mksync pull` stops before it
overwrites an `OUT`, `BOTH` or `?` file unless you add `--force`. `mksync push` leaves `IN` files alone and stops on `BOTH`.
Both ask first: Enter is No at push's question and at `pull --force`'s, Yes at a plain pull's; [Pull and push modes](docs/pull-push-modes.md) has every case. Until this machine's first pull or push, the diff
compares with the repo's history: a file that equals an older repo version is `IN`, and one that equals none is `?`.

## Run from a clone

Without the installer:

```bash
gh repo clone makubexD/SyncSettings
cd SyncSettings
./mksync setup
```

`./mksync` runs the program from the clone with Bun or Node 22.18 or newer (`mksync.cmd` on Windows).

## Develop

The program is TypeScript, built and tested with [Bun](https://bun.sh):

```bash
bun install --frozen-lockfile   # once, and after bun.lock changes
./mksync <command>              # run the program from the clone
bun test src                    # unit tests
bun run lint                    # type check
bun run build                   # compile dist/mksync
tests/all.sh                    # everything, in order, before a PR
```

`tests/all.sh` runs lint, the unit tests, the config check, the build and the shared cases in `tests/parity/`, and the
Windows checks when the local VM is up ([Windows VM](tests/windows-vm/README.md)).

To make a release, bump `version` in `package.json`, add its entry to [CHANGELOG.md](CHANGELOG.md), merge that to
`master`, and tag the merge with an annotated tag `v<x.y.z>` whose message is that CHANGELOG section
(`git tag -a v<x.y.z> -F <file>`). The release workflow builds the four programs and `SHA256SUMS` and publishes them,
with the tag's message as the release notes.

## What gets synced

| What                                                                                                                                                | Systems      |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Git: `~/.gitconfig`, the global ignore, and `~/.gitconfig.local` for each system's credentials                                                      | all          |
| `~/.claude/RTK.md`                                                                                                                                  | Linux, macOS |
| The workflow guide page in `~/.claude/docs/`, `personal` only                                                                                       | Linux        |
| Git Bash: `~/.bashrc`, `~/.bash_profile`, and the folders `.bashrc` puts on `PATH`                                                                  | Windows      |
| Windows Terminal settings                                                                                                                           | Windows      |
| tmux, Starship, WezTerm, htop and GitHub CLI settings                                                                                               | Linux, macOS |
| VS Code's default profile: `settings.json` and `snippets/` (home path sanitized)                                                                    | Linux, macOS |
| `~/.claude/CLAUDE.md`                                                                                                                               | Linux, macOS |
| Zsh: `~/.zshrc`, `~/.zprofile`                                                                                                                      | macOS        |
| Bash: `~/.bashrc`, `~/.profile`, and the WezTerm XWayland launcher                                                                                  | Linux        |
| RTK settings, default apps, Files bookmarks and desktop launchers                                                                                   | Linux        |
| GNOME settings through dconf: theme, keyboard, shortcuts, dock, power, Ptyxis, Files ([which keys](docs/layout.md#which-dconf-settings-are-synced)) | Linux        |
| The rest of the Claude Code setup: settings, status line, skills, hooks, the `mk-exec` worker scripts and its config                                | Linux        |

Never synced: the DeepSeek key, `.credentials.json`, Claude history, transcripts, memory and plans, plugin install
state, caches, the GitHub CLI's `hosts.yml`, VS Code's named profiles, and GNOME location, window sizes and history.
Your name, email and paths are replaced with placeholders in the repo and filled back in on import.

`sync-config.json` lists every file. [Configuration](docs/configuration.md) says how to add one.

## Requirements

- **Linux:** bash 4.4+, `jq`, `git`, `cmp` (diffutils). `dconf-cli` for the GNOME settings; without it they're skipped
- **macOS:** 13 (Ventura) or newer, [Homebrew](https://brew.sh), and from it `bash` 4+ and `jq`
- **Windows:** Windows 10 or 11, PowerShell 5.1+, Git on `PATH`
- **To push:** the [GitHub CLI](https://cli.github.com/), signed in with `gh auth login`

## Read next

- [Daily workflow](docs/daily-workflow.md): push, review, merge, pull on the other machine, and troubleshooting
- [Pull and push modes](docs/pull-push-modes.md): what happens to each file, `--yes`, `--force`, paths and conflicts
- [Restore a machine](docs/restore.md): a new Ubuntu, Windows or Mac machine, and what's left to do by hand
- [Configuration](docs/configuration.md): every `sync-config.json` field, placeholders and linked folders
- [Repository layout](docs/layout.md): where a file goes under `dotfiles/`, and why
- [Packages](docs/packages.md): the Ubuntu package lists and the drift report
- [Review gate](docs/review-gate.md): the checks every PR must pass and the `reviewed` label
- [Sync contract](docs/sync-contract.md): the rules the program follows
- [Design](docs/design-layers.md): how modules, profiles and layers work
- [Performance](docs/performance.md): how fast each command is, the bench and the trace
- [Changelog](CHANGELOG.md): what each release changed

[`docs/archive/`](docs/archive/) keeps the finished plans and research.
