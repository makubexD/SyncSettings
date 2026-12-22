# Repository layout

Every synced file lives under `dotfiles/<os>/<tool>/` or `dotfiles/common/<tool>/`. This page says where a new file goes and why the
exceptions exist. For the fields of an entry, see [configuration.md](configuration.md).

```text
dotfiles/
├── common/    The base layer: the file for every system the entry's os names
│   ├── claude/
│   └── git/
├── linux/     Linux only
│   ├── claude/
│   ├── claude-worker/
│   ├── gh/
│   ├── git/
│   ├── gnome/
│   │   └── dconf/
│   ├── htop/
│   ├── rtk/
│   ├── shell/
│   ├── starship/
│   ├── tmux/
│   ├── vscode/
│   └── wezterm/
├── macos/     macOS only
└── windows/   Windows only
    ├── git/
    ├── shell/
    └── windows-terminal/

packages/
└── linux/     What to install, not files to copy
    ├── apt-sources/
    │   └── keyrings/
    └── *.txt

bootstrap/
└── linux.sh   Installs from packages/, then runs import (built into mksync; see below)
```

Lists in `packages/` aren't under `dotfiles/`, so no entry owns them and `ORPHAN` doesn't apply. You edit them by hand; see
[packages.md](packages.md). To restore a machine from all of this, see [restore.md](restore.md).

## The program

The compiled `mksync` program is built from these; the installers download it from a release
([design](design-layers.md)).

```text
src/                 TypeScript engine (Bun)
├── core/            pure: config, layers, values, plans; no file or process access
├── adapters/        the I/O: files, paths, git, processes
├── cli/             command parsing
└── main.ts          wires cli, adapters and core
tools/               dev-only scripts, never compiled in: check-config.ts, claude-layout.ts
tests/all.sh         every local test layer, in order (lint, unit, config, build, shared cases, Windows VM)
tests/windows-vm/    the local Windows 11 VM for the Windows layer; see its README.md
package.json         Bun 1.4.4 and the scripts: lint, test, build
bun.lock             the lockfile; install with bun install --frozen-lockfile
dist/                build output, gitignored
```

Three scripts are sources of the program, not of your settings: `bootstrap/linux.sh`, its package check
`scripts/ci/check-packages.sh`, and `scripts/ci/leak-scan.sh` are compiled into `mksync` as text. `mksync commit` and
`push` write the leak scan to a temp folder and run it there; `mksync setup --bootstrap` and `mksync bootstrap` do the
same with the bootstrap and its check, on the settings folder. So a settings repo needs none of them, and the copies in
this repo are where they're edited.

`starter/` holds the files a new settings repo starts from, also compiled into `mksync`: `sync-config.json` (one
example entry), `gitignore.txt` (written as `.gitignore`) and `leak-scan.yml`, a template `mksync` fills with its
version and the SHA-256 of its leak scan and writes as `.github/workflows/leak-scan.yml`. That workflow fetches the
scan from this repo at the release's tag, checks the hash and runs it on each pull request. The template sits outside
`.github/`, so this repo's own CI never runs it.

One `sync-config.json` (`schemaVersion` 2) holds the config; see [configuration.md](configuration.md).

### Profiles and machines in the state folder

Profile and machine layers never go in the repo while it's public. They live in the state folder (the folder of the
[sync point](sync-contract.md#sync-point), `${XDG_STATE_HOME:-~/.local/state}/sync-settings/` on Linux and macOS),
and only the program reads them:

```text
<state>/
├── machine.json               this machine's record, written by mksync setup
├── profiles/
│   ├── work-1.json            the profile: modules, values, destinations, retired
│   └── work-1/                the profile layer, laid out like dotfiles/common/
│       └── claude/CLAUDE.md
└── machines/
    └── wk1-laptop/            the machine layer, same layout
        └── vscode/settings.json
```

A layer file has the entry's `file` path under its layer folder, as in `dotfiles/<os>/`. Status lines label it
`profiles/<name>/<file>` or `machines/<name>/<file>`, and export writes its changes back here, never to `dotfiles/`.
`machine.json` names the machine and its profile, so it chooses which of these layers apply
([configuration.md](configuration.md#profiles-and-machines)); no record, no extra layers. The record and profile files
are readable by the current user only. Once the repo is private, the first push moves them to the repo's `machines/`
and `profiles/`, and `machine.json` keeps only a pointer, `{"name": "<name>", "home": "repo"}`.

### Where `mksync setting move` writes

| `--to`    | While the repo is public              | Once it's private                        |
| --------- | ------------------------------------- | ---------------------------------------- |
| `base`    | `dotfiles/common/<file>` in the clone | the same                                 |
| `os`      | `dotfiles/<os>/<file>` in the clone   | the same                                 |
| `profile` | `<state>/profiles/<profile>/<file>`   | `profiles/<profile>/<file>` in the clone |
| `machine` | `<state>/machines/<machine>/<file>`   | `machines/<machine>/<file>` in the clone |

A move to a wider layer also takes the key (or the file) out of the layer it came from, so the same folders can show a
`MODIFIED` or `REMOVED` line there. Clone writes wait in the working tree for `mksync push`; state writes keep a `.bak`
and take effect at once ([contract](sync-contract.md#mksync-setting-move)).

## Where a file goes

| The file                                                                     | Where                                                                         | Example                 |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------- |
| Is the same on every system                                                  | `dotfiles/common/<tool>/`, no `os`                                            | `git/.gitconfig`        |
| Is the same on two systems only                                              | `dotfiles/common/<tool>/`, `"os": ["linux", "macos"]`                         | `tmux/.tmux.conf`       |
| Is the same but lives in another folder on one system                        | as above, plus `localPaths` ([configuration.md](configuration.md#localpaths)) | `vscode/settings.json`  |
| Exists on one system, or differs throughout                                  | `dotfiles/<linux, macos or windows>/<tool>/`, one OS in `os`                  | `windows/shell/.bashrc` |
| Is mostly shared, with a few lines per system, and its tool has an include   | Split it: the shared part in `common`, one local part per system              | `git/.gitconfig`        |
| Is a folder where every file should be synced and none holds a private value | One `"merge": "dir"` entry                                                    | `linux/claude/hooks`    |
| Is a folder with private values, or with files to leave out                  | One file entry per file                                                       | `linux/claude/bin/`     |

An entry's `os` (or its module's) says which systems get it; with none, every system does. A new file is written to
`dotfiles/<os>/` when one system gets it, else to `dotfiles/common/`, and a file in `dotfiles/<os>/` overrides the
`common/` one on that system. `bun run tools/check-config.ts` (CI) fails an entry with no file in its folder and a file
no entry owns. An entry for more than one system must use the `~/` form of `localPath`, because the other form only
works on Windows.

## Naming

- Name the folder after the tool, in lowercase with dashes: `windows-terminal`, `claude-worker`.
- Keep the file's real name, leading dot included: `.gitconfig`, `settings.json`.
- Below the tool folder, mirror the local folders: `~/.claude/bin/mk-exec` is `linux/claude/bin/mk-exec`.
- A launcher stays with its tool, wherever it lives locally: `~/.local/bin/wezterm-xwayland` is
  `linux/wezterm/wezterm-xwayland`. That's why `wezterm.lua` has a file entry, not a `dir` entry for the folder.

## Line endings

`.gitattributes` forces LF on everything under `dotfiles/common/`, `dotfiles/linux/` and `packages/`, so a Windows checkout
with `core.autocrlf=true` doesn't add CR bytes to them. `*.gpg` files under `packages/` are binary, so they're left alone.
`dotfiles/windows/` is `-text`: git stores and checks out those files byte for byte, CRLF lines included, so
`mksync diff` can match them with the machine.

## Why `.gitconfig` has a local part

Identity, core settings, diff and merge tools, aliases and `init.defaultBranch` are the same everywhere. Credentials are
not: Windows uses `manager` and `gh.exe`, Linux uses `/usr/bin/gh`. So there are three entries:

| Entry                          | Local path           | Holds                                                              |
| ------------------------------ | -------------------- | ------------------------------------------------------------------ |
| `common/git/.gitconfig`        | `~/.gitconfig`       | Everything shared, ending in `[include] path = ~/.gitconfig.local` |
| `windows/git/.gitconfig.local` | `~\.gitconfig.local` | Windows credentials                                                |
| `linux/git/.gitconfig.local`   | `~/.gitconfig.local` | Linux credentials                                                  |

To check the merged result, include the local file: `git config --global --includes --get-all
credential.https://github.com.helper`. Without `--includes`, the command reads only `~/.gitconfig` and finds nothing.

## One `dir` entry per skill

`~/.claude/skills` is not a `dir` entry, because Claude Code keeps `synced/` there, 4.6 MB it manages itself. Each skill
has its own entry instead, so **a new skill needs a new entry** or it isn't synced.

`~/.claude/bin` is not a `dir` entry either. `bin/tests/` holds home paths, and a `dir` entry can't have `sanitizeRules`,
so each script has a file entry and `bin/tests/` stays out of the repo.

An entry can't sit inside a `dir` entry, not even another `dir`. Export makes a `dir` entry's repo folder match its local
folder, so it would delete the inner entry's files from the repo unless they also exist in that local folder. CI lint
fails on it.

## Why plugin state isn't synced

`linux/claude/settings.json` declares what Claude Code should have: `extraKnownMarketplaces` and `enabledPlugins`.
`~/.claude/plugins/installed_plugins.json` and `known_marketplaces.json` record what it installed: versions, commit SHAs,
timestamps and paths into a cache of about 200 MB that the repo doesn't hold.

Claude Code rewrites those two files on its own, so they would show up as changes nobody made. Restoring them without
the cache doesn't work either: every plugin fails to load. To get plugins back, add each marketplace with
`claude plugin marketplace add` and install each plugin with `claude plugin install`. You get the latest versions, not
the ones last exported.

## VS Code and Settings Sync

The repo holds the default profile only: `settings.json` and `snippets/`. Named profiles stay with VS Code's Settings
Sync, so a full restore needs a Settings Sync sign-in.

Import can overwrite `settings.json`, and Settings Sync then spreads that to your other machine. Before you accept that
file at the import prompt, check that the repo copy is the one you want everywhere.

The local `settings.json` uses CRLF and the repo copy uses LF. The file is left that way on purpose, because Settings
Sync could carry a conversion to the other machine or bring CRLF back. Its `sanitizeRules` make the comparison ignore
line endings, so CRLF doesn't count as a change. Those rules cover the home path and a work marketplace URL. A new
machine prompts for the URL, which has no default.

## Which dconf settings are synced

Each folder has one `type: dconf` entry and one file under `dotfiles/linux/gnome/dconf/`. The repo is public, so a filtered
entry names its `keys`, and a setting nobody named stays out.

| `path`                                      | File                 | `keys`                                                                        | Holds                                   |
| ------------------------------------------- | -------------------- | ----------------------------------------------------------------------------- | --------------------------------------- |
| `/org/gnome/desktop/interface/`             | `interface.ini`      | none                                                                          | Accent, dark scheme, GTK and icon theme |
| `/org/gnome/desktop/input-sources/`         | `input-sources.ini`  | `sources`, `xkb-options`, `per-window`                                        | Keyboard layouts                        |
| `/org/gnome/desktop/wm/keybindings/`        | `wm-keybindings.ini` | none                                                                          | Workspace shortcuts                     |
| `/org/gnome/desktop/privacy/`               | `privacy.ini`        | none                                                                          | Problem reporting off                   |
| `/org/gnome/desktop/session/`               | `session.ini`        | none                                                                          | Screen blank delay                      |
| `/org/gnome/settings-daemon/plugins/power/` | `power.ini`          | none                                                                          | Dimming, no sleep on AC                 |
| `/org/gnome/shell/`                         | `shell.ini`          | `favorite-apps`, `enabled-extensions`, `disabled-extensions`, `keybindings/*` | Dock, extensions, shell shortcuts       |
| `/org/gnome/Ptyxis/`                        | `ptyxis.ini`         | Every preference except `window-size`, and the named `Profiles/*/` keys       | Font, profile                           |
| `/org/gnome/nautilus/preferences/`          | `nautilus.ini`       | none                                                                          | Default view                            |
| `/org/gtk/gtk4/settings/file-chooser/`      | `file-chooser.ini`   | `show-*`, `sort-directories-first`                                            | Hidden files, folders first             |

Left out on purpose:

| Path or key                                                                                                                                                                                    | Why                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `Profiles/*/custom-command`, `use-custom-command`, `custom-links`, `default-container`, `preserve-container`                                                                                   | Can hold commands, paths and URLs, and the repo is public                                                |
| `settings-daemon/plugins/color/`                                                                                                                                                               | Holds coordinates. Night Light isn't configured, so nothing is lost                                      |
| `portal/filechooser/`, `control-center/`, `nautilus/window-state/`, `app-picker-layout`, `window-size`                                                                                         | Window state and history                                                                                 |
| `apps/update-manager/`, `com/ubuntu/update-notifier/`, `net/nokyan/Resources/`, `evolution-data-server/`, `shell/world-clocks/`, `shell/extensions/ding/`, `welcome-dialog-last-shown-version` | Generated state, nothing set by hand                                                                     |
| `shell/extensions/tiling-assistant/`, `mutter/`, `mutter/keybindings/`                                                                                                                         | Written by the extension when it starts                                                                  |
| `desktop/notifications/`, `desktop/app-folders/`, `desktop/peripherals/keyboard/`                                                                                                              | Generated lists, stock folders, and the live Num Lock state                                              |
| `system/location/`                                                                                                                                                                             | Restoring it would turn location on without the question a fresh install asks                            |
| `settings-daemon/plugins/media-keys/`                                                                                                                                                          | Empty here. [configuration.md](configuration.md#adding-a-dconf-folder) shows how to add a folder like it |

## Linked folders

A folder that a synced file points at, such as `C:/MakuCustomAlias` named in the Windows `.bashrc`, is its own
`"merge": "dir"` entry in the same tool folder: `windows/shell/MakuCustomAlias/`. `mksync setup` offers one for each
folder it finds in a `"linked": true` file ([contract](sync-contract.md#linked-folders)).
