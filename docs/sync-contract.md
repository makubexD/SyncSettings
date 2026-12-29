# Sync engine contract

SyncSettings has one engine: `mksync`, a TypeScript program compiled per OS ([The program](#the-program)), with
modules, profiles and layered settings ([design-layers.md](design-layers.md)). It reads `sync-config.json`, the
`.user-values.json` values and the machine records, and follows the rules on this page on Linux, macOS and Windows.
The bash and PowerShell engines it replaced were deleted at the cut-over; their last state is the git tag
`two-engines-final`.

This page is for contributors. If you change how `mksync` behaves, change this page in the same PR, and add a case that
proves the rule. The shared cases in [`tests/parity/`](../tests/parity/README.md) are this page in executable form, so
a rule that shows in exit codes, status lines and files gets a shared case first, with `expect/` written from this
page. Text the shared runner doesn't read (notes, messages) and internal functions go in the unit tests
(`bun test src`). A rule that differs between operating systems is listed under
[Known differences](#known-differences). Every other rule applies on all three.

A file's label below is its repo path, such as `dotfiles/linux/shell/.bashrc`: the entry's `file` under the layer
folder it comes from (`repoPath` in the older wording). To add or change an entry in `sync-config.json`, see
[configuration.md](configuration.md).

## Flow

```mermaid
flowchart LR
    L[Local files] -->|export: compare, sanitize, copy changed| R[dotfiles/ in repo]
    R -->|commit: branch + PR| G[GitHub master]
    G -->|git pull| R
    R -->|import: compare, prompt, .bak, hydrate| L
```

- **Export** reads every selected entry's local file. It compares the file with the repo copy by content (never by
  date), sanitizes it, and writes only the files that changed. It ends with the [orphan report](#orphan-report) and, on
  Linux, the [drift report](#package-drift).
- **Commit** runs the [checks before pushing](#checks-before-pushing), stages `dotfiles/`, `sync-config.json` and
  `packages/` (if it exists), commits on a `sync/<os>-<machine>-…` branch (`sync/linux-…` on Linux, `sync/macos-…` on a
  Mac) and opens a PR. It never pushes to `master`. See [review-gate.md](review-gate.md).
- **Import** reads every selected entry's repo file and hydrates its placeholders. If the local file differs, import
  asks before overwriting it (unless forced) and keeps a `.bak` copy of the old file.

A [dconf entry](#dconf-entries-merge-dconf) follows the same flow with a dconf folder in place of the local file.

## Config

`mksync` looks for its config in the current folder, then each parent, and reads the first it finds, in this order
([cut-over decision 8](archive/plan-single-engine-9-cutover.md)):

1. `sync-config.v2.json`, which only a clone from before v1.0.0 still has, so a machine that ran `mksync update` before
   its first pull past v1.0.0 still loads its old clone's config and can pull;
2. else `sync-config.json`.

Either file is read as config v2 ([configuration.md](configuration.md)). Every `ERROR:` line about the config names
the file it read. A `sync-config.json` whose JSON object has no `schemaVersion` is an old v1 config, and every command
stops before it reads another field ([cut-over decision 7](archive/plan-single-engine-9-cutover.md)):

```text
ERROR: sync-config.json: needs schemaVersion 2; this is an old config.
```

exit 2. A `schemaVersion` above 2 means the program is too old for the config
([design, "Decided in phase 9"](design-layers.md#decided-in-phase-9), decision 6). Any other value (below 2, not a
number) gets the unsupported line. Both exit 2:

```text
ERROR: <config file>: this config needs a newer mksync: run mksync update.
ERROR: <config file>: unsupported config schemaVersion <n>.
```

A config that isn't a JSON object stops with `ERROR: <config file>: invalid JSON.`, exit 1. No config in the folder
or its parents stops with `ERROR: no sync-config.json or sync-config.v2.json in this folder or
its parents.`, and a config file that can't be read with `ERROR: cannot read <file>.`, both exit 1.

Shared cases: `config-v2-in-sync-config` (a v2 `sync-config.json` is read), `config-v2-old-clone` (both files: the
`sync-config.v2.json` wins), `config-v1-refused` (decision 7's line), `config-v2-in-sync-config-newer` and
`config-v2-newer-schema` (schema 3).

## Entry selection

An entry runs on the systems in its effective `os`: the entry's `os` list when it has one, else its module's `os`,
else all three ([configuration.md, "`os`"](configuration.md#os)). With a machine record, an entry whose module the
profile doesn't turn on is skipped too ([Layers](#layers)). After the config's entries come the linked folders the
profile and the machine record hold ([Linked folders](#linked-folders)); they run on this machine whatever its system.

Entries run in the order they appear in `sync-config.json`. The config is checked as a whole before any file is
touched, so a bad entry for one system stops every system ([Path safety](#path-safety)).

### Which system

`mksync` runs for its host's system: `linux`, `macos` or `windows`. `SYNC_OS` overrides it, but only with a value for
the same host: `linux` or `macos` off Windows, `windows` on Windows. Tests set `SYNC_OS=macos` on Linux to cover macOS
behavior. Any other value, or another host, stops the run with exit code 1:

```text
ERROR: SyncSettings runs on Linux, macOS and Windows; this is <value>.
```

The profile and machine come from the machine record ([Machines](#machines)). `SYNC_HOSTNAME`, `SYNC_DOMAIN` and
`SYNC_TOOLS` stand in for the scan, as `SYNC_OS` does for the system ([The scan](#the-scan)).

## Picking files

Every command that walks entries takes a repeatable `--only <path>` (`mksync pull`, `push`, `diff` and `check` take
the paths as arguments and pass them on as `--only`). A path is either a repo path or a local path:

- A path starting with `dotfiles/` is a repo path. It is accepted when an entry selected for this OS owns it: the path
  equals its label, or starts with `<label>/` for a `dir` entry. A `json` entry whose label is a profile or machine
  layer also accepts the label the [diff](#diff) prints for it. A trailing `/` is dropped. A path with a `..`
  segment is refused.
- Any other path is a local path. A leading `~/` becomes `$HOME/` (a lone `~` becomes `$HOME`), a path that doesn't
  start with `/` is joined to the current folder, and `.` and `..`
  segments are folded lexically, without following links.

A local path resolves to a repo path by comparing it with each selected entry's resolved `localPath`, folded
the same way: equal to a file entry gives its label; equal to a `dir` entry's folder gives its label, and
inside that folder gives `<label>/<rest>`. A `dconf` entry has no local path and is matched by its label only.

A path that matches no entry for this OS stops the run before it touches any file:

```text
ERROR: <path> is not synced on this machine.
```

Then a repo file is selected when there is no `--only`, or its repo path equals a selected path, or starts with
`<selected>/`. An entry is walked when that rule selects one of its files, or when a pick lies under the entry's own
path, so the picked file inside it is still reached.

`mksync import --only` handles only the selected files: every other entry and file gets no status line and no count,
and `--check --only` lists only the selected files. With `--only` only the picked entries' values are requested, so a
missing value that only an unpicked entry needs does not stop the run. A run with `--only` never records the sync
point, because the machine agrees with only part of the repo. `--only` with no path after it is a usage error, exit 2.

`mksync export --only` writes only the selected files. It removes a repo file gone from a `dir` entry's folder only
when that file is selected, and skips the orphan and package drift reports: a partial run doesn't see the whole repo.
`--diff --only` labels only the selected paths, and its counts and hints cover only them. When `--only` is given and no
file gets a status line or a diff label, the run prints `  WARNING: --only matched no file.` before the summary; the
exit code and counts don't change. `--preview` with `--only` is an error, exit 1.

## Path safety

When it reads the config, `mksync` checks every entry, for any system, and stops with exit code 1 before it touches a
file. Each line names the entry's `file`:

```text
ERROR: <config file>: entry <file> has an unsafe path.
ERROR: <config file>: entry <file> has a backslash in localPath.
ERROR: <config file>: entry <file> has an unknown localPaths key <key>.
ERROR: <config file>: entry <file> has an invalid defaultEnv.
ERROR: <config file>: entry <file> has an invalid suggest.
ERROR: <config file>: entry <file> needs a dconfPath like /org/gnome/shell/.
```

- `file` is unsafe when it is empty, starts with `/` or a drive letter (`C:`), holds a `..` segment, or holds a `\`
  ([design, "Config v2"](design-layers.md#config-v2), decision 11). A symlink anywhere under `dotfiles/` gets the
  same line, with the symlink's repo path in place of `<file>`.
- `localPath` and every [`localPaths`](#localpath) value use forward slashes; its keys are `linux`, `macos` or
  `windows`.
- A `sanitize` rule's `defaultEnv` matches `^[A-Za-z_][A-Za-z0-9_]*$`, because it names an environment variable.
- A `sanitize` rule's `suggest`, when present, is one source or a non-empty list of distinct sources, each
  `gh-login`, `gh-hosts-login`, `origin-owner`, `git-user-name`, `git-user-email`, `passwd-name` or `gh-path`
  ([Sanitize and hydrate](#sanitize-and-hydrate)). An empty list, a repeated source or any other value is invalid.
  A name outside that list, alone or in a list of names, is the one exit-2 line here, since a newer config may name
  a source a newer `mksync` has; it names the first such name:
  `ERROR: <config file>: entry <file> has an unknown suggest source <name>; if the config is newer, run mksync update.`
- A `dconf` entry has no `localPath`. Its `dconfPath` must start and end with `/`, hold at least one segment of
  letters, digits, `.`, `_` or `-`, and have no `..` segment. So `/` alone is refused, and nobody dumps the whole
  database by accident.

The other shape checks stop the same way, exit 1, with these endings after `entry <file>`: `needs file and localPath
as strings`, `names unknown module <m>`, `has an unknown merge <m>`, `can not use <field> with merge <merge>`,
`can not use escapeBackslashes with merge json`, `has elevate other than false`, `has linked other than true`,
`needs keepWhole as a non-empty reason`, `needs {layer} in importName`, `needs importStyle markdown or shell`, `needs localPath and localPaths under ~/ for importStyle shell`,
`` needs localPath, localPaths and importName without ", $, ` or \ for importStyle shell ``, `has an os that is not a list of linux, macos or windows`, `lists os <os> outside module
<m>`, `has a trailing / in file`, `needs keys as a non-empty list of strings`, `needs arrayKeys as an object of non-empty field names`, `has arrayKeys
path <p> inside keyed path <q>` and `is inside dir entry <dir>`; a module
gets `module <m> has an os that is not a list of linux, macos or windows`, then `module <m> needs profiles as a non-empty
list of profile names` when its `profiles` isn't a non-empty list of profile names (lowercase letters, digits and `-`,
not a layer's name). The fields are in
[configuration.md](configuration.md). CI lint (`tools/check-config.ts`) runs the same parser on the repo's config.

## `localPath`

| Form                   | Example                | Works on     |
| ---------------------- | ---------------------- | ------------ |
| `~/` + forward slashes | `~/.config/git/ignore` | every system |
| an absolute path       | `C:/MakuCustomAlias`   | its system   |

`~` is the user's home: `$HOME` on Linux and macOS, `USERPROFILE` on Windows, where `/` becomes `\` after `~` is
expanded. An absolute path, such as `C:/MakuCustomAlias` ([cut-over decision 4](archive/plan-single-engine-9-cutover.md)),
belongs on an entry whose `os` names one system. With no home folder set the run stops with exit code 1 before
touching a file: `ERROR: the home folder is not set (HOME).` (`(USERPROFILE).` on Windows).

A symlink at a file entry's `localPath` is followed: export reads the target, and import writes through the link,
which stays a link. A link to a missing target counts as a missing local file. Inside a `dir` entry links are skipped
([Directory entries](#directory-entries-merge-dir)).

`localPaths` (optional) is an object keyed by system, for a file whose content is shared but whose folder differs, such
as VS Code's `~/.config/Code/User` on Linux and `~/Library/Application Support/Code/User` on macOS. On a system named in
it, its value replaces `localPath`; elsewhere `localPath` applies. A key for a system the entry doesn't run on is
allowed and never used. The swap happens when the entry is selected, so every later rule sees one `localPath`.

## Statuses

Each file gets one status line: the status word, its label (the repo path, or `<label>/<rel>` inside a
directory entry) and sometimes a note in parentheses. The line is `  WORD       label`, the word padded to 11
characters, on every system; on a terminal the word is colored. The word, the label and the notes listed below are the
contract, and tests match on them.

### Export

| Case                                              | Status      | Note                                                   |
| ------------------------------------------------- | ----------- | ------------------------------------------------------ |
| Local path matches an exclude pattern             | `SKIPPED`   | `matches exclude pattern`                              |
| Local file missing                                | `SKIPPED`   | `local file not found: <path>`                         |
| Repo file missing                                 | `ADDED`     | `sanitized` if the entry has rules                     |
| Same content                                      | `UNCHANGED` |                                                        |
| Different content                                 | `MODIFIED`  | `sanitized` if the entry has rules                     |
| `merge: dir`: repo file no longer present locally | `REMOVED`   | `no longer in source`                                  |
| `merge: dconf`: `dconf` isn't installed           | `SKIPPED`   | `dconf not installed`                                  |
| `merge: dconf`: nothing left after `keys`         | `SKIPPED`   | `no settings under <path>`; a repo file stays as it is |
| `merge: dconf`: `dconf dump` failed               | `ERROR`     | `dconf dump failed`                                    |
| Read, write or copy failed                        | `ERROR`     | the reason                                             |

An export that copies nothing but skipped missing local files ends its summary with
`Note: <n> file(s) skipped because they do not exist locally.` and
`If this is a new machine, run  mksync setup  first to apply the repo settings.`

An export that copies files ends its summary with `<n> file(s) copied to the repo.` and, run on its own as
`mksync export`, `Review the changes, then run  mksync push`. Inside `mksync push` that second line is left out, since
push goes on to send the changes itself. A profile or machine layer file written to this machine's state folder (the
layers are kept there, and no private repo's first backup moves them) is not counted there: after it, or alone,
`<n> file(s) saved on this machine only, in its private profile and machine layers.`, and the push line only when a
file was copied to the repo.

### Import

| Case                                                                      | Status      | Note                                                             |
| ------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------- |
| Local path matches an exclude pattern                                     | `SKIPPED`   | `matches exclude pattern`                                        |
| Repo file missing                                                         | `SKIPPED`   | `not found in repo`                                              |
| Local file missing                                                        | `CREATED`   |                                                                  |
| Same content                                                              | `UNCHANGED` |                                                                  |
| Different content, overwrite accepted                                     | `UPDATED`   | `backup saved as <name>.bak`                                     |
| Different content, user answered no                                       | `SKIPPED`   | `user skipped`                                                   |
| `merge: dir`: local file not in the repo                                  | `EXTRA`     | `not in repo; kept`                                              |
| `merge: dconf`: `dconf` isn't installed                                   | `SKIPPED`   | `dconf not installed`                                            |
| `merge: dconf`: `HOME` isn't the login home                               | `SKIPPED`   | `HOME is not the login home; dconf left alone`                   |
| `merge: dconf`: `${XDG_CONFIG_HOME:-$HOME/.config}` isn't `$HOME/.config` | `SKIPPED`   | `XDG_CONFIG_HOME is not ~/.config; dconf left alone`             |
| `merge: dconf`: nothing set under `dconfPath` yet                         | `CREATED`   | no prompt, no backup                                             |
| `merge: dconf`: every repo key already has that value                     | `UNCHANGED` | nothing is loaded                                                |
| `merge: dconf`: dump, backup or load failed                               | `ERROR`     | `dconf dump failed`, `cannot create backup`, `dconf load failed` |
| Read, write or copy failed                                                | `ERROR`     | the reason                                                       |

Three paths can overwrite a file that holds this machine's changes: `mksync pull --force`, `mksync setup`'s `backup`
after its guard, and push's first-sync `r`. Each has the [diff](#diff)'s labels (with no sync point it reads the
repo's history). When one of them overwrites a file the diff labels `OUT`, `BOTH` or `?`, or any file when the diff
failed, its `UPDATED` line is followed by:

```text
  dropped <n> line(s) only this machine had; <name>.bak keeps them
```

The diff prints one line per entry, so its label covers every file the import writes for that entry: each layer's
file, and an `import` entry's side files. A `dir` entry's files have their own lines.

`<n>` counts the lines of the old local file that are not in the new one: its line count minus the longest run of
lines both share in order. `<name>.bak` is the `UPDATED` note's. A count of 0 prints no line. The lines themselves are
not printed: they can hold values, and the conflict block showed them where the guard stopped. `mksync import` on its
own runs no diff, so it never prints this line. Such a run keeps its dated copies ([Backups](#backups)). A dconf
entry's overwrite keeps them too but prints no `dropped` line: a load only adds or replaces keys, so a count of the
dump's lines would overstate what it drops.

### Both

| Case                                                   | Status   | Note                                                                 |
| ------------------------------------------------------ | -------- | -------------------------------------------------------------------- |
| File under `dotfiles/` that no entry owns              | `ORPHAN` | `no entry in sync-config.json; git rm it or add an entry`            |
| Linux, export: a package list and the machine disagree | `DRIFT`  | see [Package drift](#package-drift); the label is `<manager>/<name>` |

An `ERROR` affects only its own file. `mksync` moves on to the next entry, and the run still exits 0. Exit code 1
is reserved for problems that stop the whole run: invalid config, a missing placeholder value, a failed `git pull`, or a
failed [check before pushing](#checks-before-pushing).

## Overwrite prompt

Unless `--force` is given, import asks `Overwrite <file>? [Y/n]` before it replaces a local file whose content
differs. An empty answer means yes. End of input there before any answer (for example `< /dev/null`) follows the
[no-terminal rule](#no-terminal), so a non-interactive run without `--force` overwrites nothing and exits 2; after an answer it counts as
an empty one. The `.bak` copy is still written. Force skips only the
prompt, never the `.bak`. For a dconf entry, `<file>` is the entry's `dconfPath`.

## Sanitize and hydrate

An entry's `sanitize` rules hold the placeholders for its file. On export, sanitizing replaces real values with
placeholders. On import, hydrating puts the values back.

**Where values come from**, in this order:

1. The cached value: the machine record's or its profile's ([Values on a machine](#values-on-a-machine)), or without a
   record `.user-values.json` next to `sync-config.json` (gitignored, keys are placeholders). A value that isn't a
   string is read as its JSON text (`8080` is `"8080"`, `null` is `"null"`) and saved back as that string.
2. Values inferred from the existing local file (below), on import and export alike. They are never used for a placeholder that
   already has a cached value.
3. The rule's `default`, then the environment variable named by `defaultEnv`, taken without a prompt.
   `defaultEnv: "HOME"` is the program's home folder on every OS: `$HOME` on Linux and macOS, `%USERPROFILE%` with
   forward slashes on Windows (`C:/Users/user`), where `HOME` is usually unset; Git Bash and Claude Code's commands
   read that form. Any other name is read from the environment as it is.

A value that holds placeholder text (`<`, a capital letter, then capitals, digits or `_`, then `>`, such as `<HOME>`)
counts as no value, wherever it comes from, so hydrate never writes a placeholder and sanitize never keeps one as a
value. 4. A prompt, only for a placeholder none of these fills.

Before the first question it prints
`\n  Enter values to fill the placeholders in the config files:\n\n` (`mksync setup` prints its own header, see
[Values before the summary](#mksync-setup)), then ` <prompt> (<file>, …):` for each, and a
newline after the last answer. The files are the `localPath` of each entry being written (pull) or sent (push) that
has the rule, as `sync-config.json` writes it (`~/.claude/settings.json`), de-duplicated, in entry order. A value that
appears in none of those files is still asked: the program can't tell without the value, and skipping would fail open.

**Suggested answers.** A rule may name a `suggest` source, or a list of them ([configuration](configuration.md#sanitize)).
When push or pull is about to ask for that placeholder, it runs the sources in list order, each at most once, and
stops at the first that answers; that source's trimmed output is shown before the colon:
` <prompt> (<file>, …) [<value>]:`. An empty answer then takes the suggestion; a typed answer wins. Each source runs
its command directly, with no shell, under the same 5-second limit. The sources are:

- `gh-login`: `gh api user --jq .login` (asks GitHub over the network).
- `gh-hosts-login`: `gh config get -h github.com user`, the login `gh` saved for `github.com`; no network.
- `origin-owner`: the owner part of the clone's `origin`, read with `git remote get-url origin`, when that address is
  on `github.com` (`https://github.com/<owner>/<repo>`, `git@github.com:<owner>/<repo>`,
  `ssh://git@github.com/<owner>/<repo>`); nothing for another host.
- `git-user-name`: `git config --global user.name`.
- `git-user-email`: `git config --global user.email`.
- `passwd-name`: the current user's full name, up to its first comma: on Linux the full-name field of
  `getent passwd <user>`, on macOS `id -F`; nothing on Windows, or when the field is empty.
- `gh-path`: the path of `gh` found on `PATH`, the way `mksync doctor` finds it; nothing when it isn't found.

A source that fails, runs past 5 seconds, prints nothing, prints more than one line, prints a control character (or a Unicode format character, the class [the program](#the-program) escapes in echoed arguments) or
prints placeholder text doesn't answer, and the next source runs; when none answers, the prompt reads as without a
suggestion.

A rule with a `default` and `suggest` including `gh-path` is the one case where a source is used without a prompt, as
a default is, so it runs under `--yes` too: a cached value still wins, and otherwise, when `gh` is found, its path
takes the `default`'s place and is saved as an inferred value is ([Values on a machine](#values-on-a-machine), or
`.user-values.json` without a record), so export sanitizes it (the path can hold the user name). When `gh` isn't
found, the `default` is used and nothing is saved. Neither is asked. The other exception is `setup --yes`
([`mksync setup`](#mksync-setup)): it runs the sources and takes each value's suggestion, because its summary's
`Values:` block prints every one before anything is written and the values stay on this machine. Otherwise a
suggestion is never used without its prompt: `--yes` (push and pull), `preview`, `diff`, `check` and `status` run no
source, and end of input never takes a suggestion, so a suggestion can't fill a value unseen. With no input the source
still runs before the first prompt, and the run stops there as below. Each prompt is printed before its answer is read. An empty answer, or end of input after an earlier
answer, leaves the value missing, so the run stops as below, after the prompts printed so far; with no input at all
the first prompt follows the [no-terminal rule](#no-terminal). An answer that holds placeholder text stops the run at once with the missing-value line. Answers are read from
stdin after a leading byte order mark (`U+FEFF`, which Windows PowerShell puts before piped text) is dropped; input
that is only the mark, which PowerShell 5.1 sends when it pipes nothing, is end of input. `--check`, `preview`, `export --preview`, `status` and `diff` never ask.

**Push asks.** Export (push) without `--yes` asks for each value nothing above fills, on stdin, as import does:
the same header and ` <prompt> (<file>, …):` lines, in rule order, before the change list. It asks for every
placeholder of the entries this machine syncs (this OS's entries, with its profile's and machine's layers) that nothing
fills, not only those of the files it sends: skipped files and an entry whose local file is missing still count,
since a later push or pull needs the value for them, and the commit's [cached-value search](#checks-before-pushing)
must know each one. Picked paths don't narrow it: `mksync push <path>` asks every such value too. Each question names the files that need it, a missing one
too. Push asks these before its [diff guard](#front-door) runs, so the guard and the export find them saved. An empty answer, or end of input after an earlier answer,
stops the run at once with the missing-value line, and so does an answer that holds placeholder text; end of input
before any answer follows the [no-terminal rule](#no-terminal). The answers are saved as inferred values are:
on the record and the profile by [Values on a machine](#values-on-a-machine), else in `.user-values.json`. Then every
value it knows, inferred ones too, is saved where a full export saves it, before the guard. `--yes` asks nothing, and
a value still unknown stops the push with the missing-value line, exit 1, before anything is exported: the commit
pushes its branch to the public repo before anyone reviews the PR, so it never runs without every value. With no input
(`< /dev/null`) the header is printed and the run stops at the first question.

`mksync import --reset-values` prompts again for every placeholder and skips inference.
The cached value is only the prompt's default. With no cached value, a suggestion comes before the rule's `default`
and `defaultEnv`, and a prompt that shows one stops the run at end of input, as one with no default does. The program prints each prompt before reading its answer. With a machine record, an answer that differs from the record's or the
profile's value replaces it there; a new one is placed as in [Values on a machine](#values-on-a-machine). The program
takes the flag on `import` only so far.
New values are saved back to `.user-values.json`. Each save leaves the file readable by the current user only: mode 600
on Linux, also tightening an existing file, and no inherited access on Windows. The Windows save doesn't need a domain
controller, so it works on a domain laptop that's off the network.

**Inference.** Import and export (push, `preview`, `diff`) read values from this machine's files, each its own way. A
cached value still wins, and an inferred one comes before `default` and `defaultEnv`, except as below. Entries left out
by `--only` or skipped still count.

- _Import._ For each entry with rules whose local and repo files both exist, `mksync` compares the two files line by
  line, up to the shorter one, with `\r` stripped. Take a repo line that contains a placeholder, paired with a local
  line that doesn't. If the local line starts with the text before the placeholder and ends with the text after it,
  the text in between is the value. The first value found wins.
- _Export._ Export runs on files that have drifted, and a wrong value would leave the real one unsanitized in the
  repo, so it reads a value only from a line nothing else could be taken for. A repo line that contains a placeholder gives a value only
  when exactly one local line, anywhere in the file, fits the text before and after it. The placeholder is not
  inferred when a repo line fits two local lines with different values, when two repo lines or two entries give
  different values, or when its rule has a `defaultEnv` that is set (the environment's value is used). A value read
  from a `json` entry is JSON-unescaped. A placeholder left without a value stops the export as below.

Empty results are ignored. For a rule with `escapeBackslashes: true`, each `\\` in the inferred value becomes `\`,
because the file holds the doubled form.

**Sanitize (export).** Values are replaced longest first, so a value that contains a shorter one is replaced whole.
For each value that contains `\`, its backslash-doubled form (`C:\\Tools`) is replaced before the plain form
(`C:\Tools`), so files that escape backslashes sanitize too. A value that starts with a drive and a slash is also
replaced written with the other slash, after the forms above: `C:/Users/user` in its backslash forms
(`C:\\Users\\user`, `C:\Users\user`), and `C:\Users\user` as `C:/Users/user`, so a file that writes the home folder
either way sanitizes.

**Hydrate (import).** Each placeholder gets its value. If the rule has `escapeBackslashes: true` and the value
contains `\`, the placeholder gets the backslash-doubled value instead. A value that starts with a drive and a slash
takes the slash that follows its placeholder, as sanitize folds both: `<HOME>/x` gets `C:/Users/user/x` and `<HOME>\x`
gets `C:\Users\user\x`, whichever form the value was saved in. In a `json` file the backslash that counts is the
escaped `\\`, since a lone `\` starts an escape such as `\"`. Anything else after the placeholder gets the saved form,
so a file sanitized from either slash hydrates back to the same text.

**No rescan.** Neither side scans text it has already put in. A short value that also appears in another placeholder's
name (`SER` in `<USER_NAME>`) leaves that placeholder whole. A value that holds a placeholder (`x<B>y`) counts as no
value (above), so it is never written. `mksync` replaces in two passes, first with tokens made of the control bytes `\x01`-`\x03` and then with
the result, so a synced file holding that byte run is not supported.

**Missing value.** If a placeholder has no value after all of the above, with or without a terminal, `mksync` prints
`missing value for <PLACEHOLDER>: run mksync push or pull in a terminal to enter it` and exits 1 before writing any
file. The line is the same with or without a machine record. Output names the
placeholder, never its value. `preview` and `check` don't stop: they mark the files that need the value `SKIPPED`
and carry on ([Export preview](#export-preview), [Import check](#import-check)).

## Compare

- Files without rules: byte for byte, except shared files on Windows, below.
- Shared files on Windows: a file under `dotfiles/common/` without sanitize rules is compared with CRLF folded to LF,
  and export writes it with LF line endings; a file holding a NUL byte is compared and copied byte for byte. Import
  writes the repo's bytes, so a local CRLF copy with the same lines counts as `UNCHANGED`.
- Windows files on Windows: a text file (no NUL byte) under `dotfiles/windows/` is compared with CRLF folded to LF too,
  so a CRLF copy of an LF repo file (Git for Windows writes `.bash_profile` with CRLF) is `UNCHANGED`. Writes don't
  change: export writes the local bytes and import the repo's, and `.gitattributes`'s `-text` keeps them. A file with a
  NUL byte stays byte for byte.
- Files with rules: the sanitized local text (export) or the hydrated repo text (import) against the other side,
  after turning CRLF into LF and trimming whitespace at the end of the file. A file that differs only in line
  endings or trailing blank lines counts as `UNCHANGED`, and nothing is written. The compare is case-sensitive, so a
  change of case counts as `MODIFIED`.

Text is written byte for byte: no BOM, and trailing newlines are kept.

Git keeps the bytes too. `.gitattributes` marks `dotfiles/windows/**` as `-text`, so a Windows file with CRLF lines
comes back from git as export wrote it, and `mksync diff` agrees with the machine after a push. `dotfiles/common/**`
and `dotfiles/linux/**` stay LF.

## Backups

Import copies the old local file to `<file>.bak` before overwriting it, replacing any older `.bak`, in every entry type.
`*.bak` is in `excludePatterns`, so a `.bak` inside a synced directory is never exported.

A dconf entry has no local file to sit next to, so its backup is `~/.local/state/sync-settings/dconf/<file>.bak`, where
`<file>` is the name of the repo file. It holds the raw dump of `path`, written before each `UPDATED`. Loading it back
restores the old values, but a key that had no value before keeps the repo's value, because a load never removes a key.

Every import that overwrites a file also copies the old version into a folder for that run:

- Linux and macOS: `${XDG_STATE_HOME:-$HOME/.local/state}/sync-settings/backups/<run>/<label>`
- Windows: `%LOCALAPPDATA%\SyncSettings\backups\<run>\<label>`, with `\` separators

`<run>` is `YYYYMMDD-HHMMSS-<pid>` in local time. Its copies are the old files as they were, hydrated values included,
so on Linux and macOS the run folder is created with mode 700. The folder is created at the first backup of the run, so a run that
overwrites nothing makes none, and a `--check` run never makes one. A run that overwrote a file [Import](#import)'s
`dropped` rule covers (an `OUT`, `BOTH` or `?` file, or any file after a failed diff, with a count of 0 too) names its
folder `kept-<run>` instead, and every dated copy of that run goes there. After the run the newest 20 `<run>` folders are kept and older ones removed,
sorted by name; a `kept-` folder is never removed and stays until deleted by hand. When the run made a dated copy, the
summary adds `  Backups    : <folder>`. A
failed dated copy prints a `WARNING` line and doesn't change the exit code; the `.bak` stays the backup that must
succeed.

## Exclude patterns

`excludePatterns` are globs matched against the local path's file name, or the end of the path. A match is skipped
on export and import, and inside directory entries too.

## Directory entries (`merge: dir`)

An entry with `"merge": "dir"` syncs a whole folder, recursively.

- Only regular files are synced. Symlinks are `SKIPPED` with the note `symlink`. A symlink at the folder's own
  path is followed.
- A symlink is not a file of the folder, so on export a local file that is now a symlink is `SKIPPED` with the note
  `symlink`, then its repo copy is `REMOVED` with the note `no longer in source`, unless the empty-folder rule below
  keeps the repo files.
- `excludePatterns` apply to every file. `sanitize` is not allowed on a `dir` entry (the config check fails).
- No entry may have its `file` inside a `dir` entry's `file`, including another `dir` entry (the config check fails).
- If the local folder is missing on export, the entry is `SKIPPED` with the note `local folder not found: <path>`.
- If no local file passes the symlink and exclude checks (an empty folder, or one holding only symlinks or excluded
  files) while the repo folder still holds at least one file, the entry is `SKIPPED` with the note
  `local folder is empty; repo files kept` and no repo file is removed.
- Export deletes repo files that are gone locally or are now excluded (`REMOVED`; git keeps the history), then
  removes empty folders under the entry's folder in the repo.
- Import never deletes. A local file that the repo doesn't have is reported as `EXTRA` and kept, so a file you
  haven't exported yet survives an import.
- Each file inside follows the same compare, prompt and `.bak` rules as a plain entry.

## Linked folders

A file entry with `"linked": true` names folders, the way a `.bashrc` names a scripts folder. `mksync` doesn't copy
those folders; it offers each one as a `dir` entry. The file is read for folder paths: a drive folder (`/c/Tools`,
`C:\Tools`) and a home folder (`~/`, `$HOME/`, `%USERPROFILE%\`), a trailing `/*.<ext>` and slash dropped. Each
folder that exists, isn't synced by any entry and hasn't been answered is asked once, by `mksync setup` after its
four questions:

```text
.bashrc uses ~/work-tool-1-scripts (12 files, 40 KB). Sync this folder too? 1) on every work1 machine  2) only here  3) no [1]
```

`work1` is the profile chosen at question 1.

- The suggestion is `1` for a folder in the home with fewer than 1000 files and under 10 MB with no part of its path starting with `.` (a leading `~/.config` aside), else `3`: a folder in or under a hidden one (`~/.nvm`, `~/.cargo/bin`) is a tool's own install. `--yes` takes
  it. An answer other than `1` to `3` prints `Pick 1 to 3.` and asks again.
- `1` adds a `dir` entry to the profile's `entries` list, stored under `profiles/<p>/linked/<folder name>/`; `2` adds
  it to the machine record's `entries`, under `machines/<m>/linked/<folder name>/`. Both are state files, so the
  [public-repo guard](#public-repo-guard) holds them while the repo is public.
- `3` stores `"linked: <localPath>": "no"` in the profile's `destinations`, and the folder isn't asked again.
- `mksync status` asks nothing; it prints `Linked folder not synced: <path> (mksync setup asks)` for each folder not
  answered yet.
- `mksync setup --linked-folder PATH=profile|machine|no` gives the answer without asking ([mksync setup](#mksync-setup)).
- A found folder whose name is `.` or `..`, or the home folder itself, is never offered. A `dir` entry whose `file`
  has an empty, `.` or `..` part, or a `\`, is refused with `entry <file> is outside linked/`.

## dconf entries (`merge: dconf`)

Linux only. An entry with `"merge": "dconf"` syncs one dconf folder with one `.ini` file. On Windows and macOS the
config check still validates it, and the entry stays `SKIPPED`.

- **Repo file.** Export owns it, so it is byte for byte what `dconf dump` prints, filtered by `keys`.
- **`keys`.** An allowlist of shell globs matched against a key's name relative to `dconfPath`, such as `font-name` or
  `Profiles/abc/label`. `*` also matches `/`. Without `keys`, the whole subtree goes. A section left with no keys is
  dropped. A key nobody named stays out on purpose, because the repo is public and the leak scan can't recognize
  coordinates or shell history.
- **Export.** Compares bytes with the repo file. An empty result is `SKIPPED` and never touches the repo file. A failed
  repo write is an `ERROR` for that entry, and the run moves on.
- **Import merges; it never resets.** `dconf load` leaves keys the file doesn't name, so a key only the machine has
  doesn't count as a difference. A key reset to its default on one machine disappears from the repo file, and another
  machine keeps its old value.
- **Login-home guard.** Import won't load when `$HOME` isn't the home in `getent passwd`. dconf writes go over the session
  bus to a service that keeps the login session's `HOME`, so `HOME=$(mktemp -d) mksync import` would otherwise change the
  real desktop. Export needs no guard: `dconf dump` reads the file under `$XDG_CONFIG_HOME`.
- **Session bus.** Import needs the graphical session. From a text console, each entry that has to load reports `ERROR`
  with `dconf load failed`. Export works without a bus.
- **Bad repo file.** One invalid value fails the whole load, so no key of that entry is written.
- **No `sanitize` or `localPath`.** The config check fails on them. A home path in a dump stops at
  the leak scan.
- **Leak scan.** An extension UUID has the shape of an address, so the `enabled-extensions` and `disabled-extensions` lines
  of an `.ini` under `dotfiles/linux/gnome/dconf/` are exempt from the email rule. Every other line, file and suffix isn't.
- **Commands.** `mksync` runs `dconf` and `getent passwd` from `PATH`. The shared cases run against stubs of both, so
  no case touches a real session bus.

## Checks before pushing

Commit runs these after the check for changes outside the sync paths, and before it creates a branch or a commit. A
failure exits 1 and leaves no branch, no commit and no PR.

Commit first prints its banner, then runs the checks:

```text

  +==========================================+
  |        SyncSettings -- COMMIT            |
  +==========================================+

```

**Changes outside the sync paths.** Any `git status --porcelain` line for a path outside `dotfiles/`,
`sync-config.json` and `packages/` stops the commit, listing each line under a heading. While the
[guard](#public-repo-guard) reads private, `machines/` and `profiles/` are sync paths too (each when the folder
exists, as `packages/`): [the repo store](#retire) lives there, so the status list, the commit message and `git add`
take them. While public they stay outside, and the guard's refusals are unchanged. `.github/workflows/leak-scan.yml`
is a sync path when the repo has it, so the copy [push refreshes](#settings-repo) goes in the same commit. Commit reads the guard before this
check and reports in the order below:

```text
  Changes outside sync paths:
    ?? .config/
ERROR: commit or stash changes outside dotfiles/ first.
```

**Leak scan.** The leak scan (`scripts/ci/leak-scan.sh`, built into the program, so the repo needs no copy) runs
on the sync paths, with `machines/` and `profiles/` replaced by what
they hold but their records and profiles: the layer folders (`machines/<name>/`, `profiles/<profile>/`) and any other
file or link. A record and a profile hold values by design once the repo is private, so only the regular files
`machines/*.json` and `profiles/*.json` aren't scanned; a store folder that can't be listed is scanned whole. Skipping it is not an option: a scan that cannot run stops
the commit the same way a hit does. A rule that tests a file's path compares it with `/` as the separator, whatever the
OS: a Windows path given with `\` is folded to `/` first, so an allowance (such as the dconf extension lines below)
matches on Windows as on Linux. A hit's
file keeps its drive (`C:\…`): the drive's colon is part of the path, so the line number after it is still right.

| Scan result                                    | Message                                                              |
| ---------------------------------------------- | -------------------------------------------------------------------- |
| Exit 1                                         | `ERROR: the leak scan found the lines above; nothing was committed.` |
| Bash missing, or any other exit code           | `ERROR: leak scan could not run; nothing was committed.`             |

When a rule hits, the scan prints its hit lines, then a blank line, then one hint for each rule that hit, once per
rule and in the order the rules run. A hint never repeats the matched text.

| Rule                                     | Hint                                                                                                              |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `home-path`                              | `write $HOME or ~ instead of the full path, or add a <HOME> sanitize rule (defaultEnv HOME) to the file's entry.` |
| `windows-profile`                        | `write %USERPROFILE% or ~ instead of the full path, or add a sanitize rule to the file's entry.`                  |
| `email`                                  | `move it behind a sanitize rule placeholder, such as <YOUR_EMAIL>.`                                               |
| `private-key`, `github-token`, `api-key` | `remove it from the file; keep secrets in a file the repo doesn't sync.`                                          |

**Cached values.** The changed sync files (the leak scan's paths) are searched for every known value, whichever file's rule it belongs to:
each value in `.user-values.json` (with a record, the record's and its profile's values, below), ignoring case and
including the backslash-doubled form, and the machine's hostname (the record's `hostname`; without a record none), in its
full and short form, as a whole word, ignoring case. A placeholder on its own passes. The value never appears in
arguments or output. A hit prints one of the error lines, then the hint line, and stops the commit:

```text
ERROR: a cached value for <PLACEHOLDER> is in <file>; nothing was committed.
ERROR: this machine's hostname is in <file>; nothing was committed.
  Keep that line in a file the repo doesn't sync (~/.gitconfig.machine, ~/.bashrc.local), or add the placeholder's rule to the file's entry.
```

The same search runs in the [export preview](#export-preview).

A search that cannot finish stops the commit too, with `ERROR: could not search for cached values; nothing was committed.`

The checks run in this order: changes outside the sync paths, the [public-repo guard](#public-repo-guard), the leak
scan, the cached values. Besides:

- **Unpushed history.** Besides the tracked paths, the guard reads every commit in `origin/master..HEAD`
  (`git log -z --name-only`, so a path git would quote is read as it is). While the repo is public, a commit that adds or changes a path under `profiles/` or
  `machines/` is refused with the guard's `refused` line for that path, even when a later commit removed it from the
  index, because pushing the branch would publish it.
- **The leak scan stays bash.** `mksync` writes its built-in copy of `scripts/ci/leak-scan.sh` to a temp folder,
  runs it with `bash` in the repo root and removes the folder (split S2, [Settings repo](#settings-repo)). With no `bash` on `PATH` (a Windows
  machine without Git Bash) the scan can't run, and the commit stops with that line.
- **Cached values with a record.** The values searched are the record's and its profile's, where `.user-values.json`
  holds them without one.
- **On `master`.** After the checks, commit runs only from `master`: any other branch stops it with
  `ERROR: run mksync commit from master (current: <branch>).`, exit 1, before the fetch.
- **The PR.** Branch `sync/<os>-<alias>-<stamp>`, naming the record's `alias`. A record without one asks for it once,
  on the first push from a terminal: the prompt suggests `<profile>-<os>` from the record's profile and this OS, in
  alias form (lowercased, each run of other characters a `-`): `work2-windows`, `personal-linux`. It names no person
  or account, and the login is no longer read. The suggestion is checked as an answer is (below);
  one that fails the check (a profile name that makes it too long, or equal to the hostname) is not shown. An empty
  answer takes the suggestion; an answer equal to the machine's hostname or its short
  form, compared in alias form (`WORK_PC01` matches `work-pc01`), is refused with `ERROR: '<answer>' is this machine's hostname;
pick another public name.`, any other invalid answer with `ERROR: invalid machine alias '<answer>' (use a-z, 0-9, -).`,
  and a usable answer is saved in the record and followed by `Saved public name: <alias>` on stderr. A save that fails
  (a read-only state folder) stops with `ERROR: could not save the public name in <file>; nothing was committed.`,
  exit 1. With [the repo store](#retire) the record is the clone's `machines/<name>.json`, so the saved name is in the
  `Changed files:` list and the same commit. A stored `alias` is checked the same way on every push, so one edited by hand or carried to a machine with
  that hostname stops with the same errors. `push --yes` with a record that has no alias takes the suggestion without
  asking and prints `Saved public name: <alias>` as above; a suggestion the check refuses stops as without a
  terminal. Setup saves the guess at the first run ([`mksync setup`](#mksync-setup)), so most records have one.
  Without a terminal and without `--yes`, push stops before any commit with
  `ERROR: machine <name> has no public name yet; run mksync push in a terminal to set one.`, exit 1.
  Without a record, the `git config syncsettings.machine` alias is asked once and saved as before. The PR body adds
  `Profile: <p>` when there is a record.
- **Git failures.** A git step that fails (reading the branch, the fetch, the counts, creating the branch, reading the
  new commit, switching back) prints git's own error lines and exits 1. A commit that succeeded is never undone: when reading it back fails, the branch and its commit stay.

## Orphan report

At the end of an export, `mksync` lists every file under `dotfiles/` that no entry owns, as `ORPHAN`. A file is
owned if it is a file or dconf entry's `file` under `dotfiles/common/` or the folder of a system the entry runs on,
or lies under such a `dir` entry's folder. Entries for
all systems count, so every system prints the same list. The report
never deletes anything, and never changes the change count or the exit code.

## Package drift

Linux only: on Windows and macOS the report prints nothing. Right after the orphan report, in an export and in a
preview, `mksync` compares `packages/linux/` with the machine. With no such folder it prints nothing. An import never reports drift.
The managers are read once per export or preview, and only when it covers the whole repo: an export or a preview with `--only`,
and a `mksync push <path>…`, print no report, since a partial run doesn't see every package list
([Picking files](#picking-files)). A diff (`mksync diff`, and the guard diff of a push or a pull) never reads the
managers, so a push reads them once. `mksync doctor` reads the same report, so its count is the number of `DRIFT` lines a
preview of the whole repo prints.

The report never writes a file, never changes a count and never changes the exit code. It runs no install command. `DRIFT` isn't
counted, and neither are its `SKIPPED` lines, so the "file(s) skipped" note keeps counting files only.

| Manager      | Present: is a listed name installed?                                                                                | Chosen: is an installed name listed?                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `apt`        | `dpkg-query`, status `installed`, for `apt.txt` and `deb.txt`                                                       | `apt-mark showmanual`, against both lists                                        |
| `snap`       | `snap list`, without rows whose `Notes` has `base` or `snapd`                                                       | Same, without content providers (below)                                          |
| `npm`        | Folders in the newest `$HOME/.nvm/versions/node/*/lib/node_modules` by `sort -V`, with `@scope/name` as one package | Same                                                                             |
| `pipx`       | `pipx list --short`, first field                                                                                    | Same                                                                             |
| `vscode`     | `code --list-extensions`                                                                                            | Same                                                                             |
| `font`       | Folders in `$HOME/.local/share/fonts/NerdFonts/`                                                                    | Same                                                                             |
| `extension`  | Folders in `$HOME/.local/share/gnome-shell/extensions/`                                                             | Same                                                                             |
| `apt-source` | Files in `<root>/etc/apt/sources.list.d/`, compared by content                                                      | Same                                                                             |
| `apt-key`    | `<root>/usr/share/keyrings/<name>`, or else `<root>/etc/apt/keyrings/<name>`, compared by content                   | None: system keyrings hold plenty of stock keys, so only listed keys are checked |

- **Two sources for apt.** "Present" and "chosen" differ on purpose. A listed package marked auto, such as `dconf-cli`, stays
  quiet, and a dependency never counts as extra. `apt-mark` names lose any `:arch` suffix.
- **Snap content providers.** A snap that lends a `content` slot to another installed snap (`snap connections`: the
  interface is `content` or `content[<tag>]`, and the slot's snap isn't the plug's) is a shared runtime, such as GNOME or
  Mesa, that snap installed for the app. It still counts as present, but not as chosen, so it never prints
  `installed, not in packages/linux/snap.txt`. If `snap connections` fails, no snap is left out.
- **npm reads folders.** `npm` isn't called, because which `npm` runs depends on the shell, and the wrong one lists a
  different tree with no error.
- **`drift-ignore.txt`.** `<manager> <name>` lines. They take a name out of the "chosen" check for that manager only. Lint
  fails on a name that is both listed and ignored.
- **`DRIFT_ROOT`.** `<root>` is `${DRIFT_ROOT:-}`, a test-only variable that moves the `apt-source` and `apt-key` lookups, which
  are read-only.

| Case                          | Status    | Label                    | Note                                      |
| ----------------------------- | --------- | ------------------------ | ----------------------------------------- |
| Listed, not present           | `DRIFT`   | `<manager>/<name>`       | `in packages/linux/<file>, not installed` |
| Chosen, not listed or ignored | `DRIFT`   | `<manager>/<name>`       | `installed, not in packages/linux/<file>` |
| Source or key differs         | `DRIFT`   | `<manager>/<name>`       | `differs from packages/linux/apt-sources` |
| Tool missing                  | `SKIPPED` | The list                 | `<tool> not installed`                    |
| Tool fails                    | `SKIPPED` | The list                 | `<tool> failed`                           |
| nvm folder missing            | `SKIPPED` | `packages/linux/npm.txt` | `nvm not installed`                       |

When `dpkg-query` works and `apt-mark` is missing or fails, the `apt` block still prints its
`in packages/linux/<file>, not installed` lines, then `SKIPPED packages/linux/apt.txt (apt-mark …)` in place of the
extras.

For `apt-source` and `apt-key`, `<file>` is `apt-sources`, and a listed source or key that can't be read counts as not
installed. A failing tool never stops the rest of the report. A missing font or extension folder means nothing is present, so
it isn't `SKIPPED`.

Drift is never reported in an import, a check or a diff. `mksync doctor` adds one line on Linux when the report has any
`DRIFT`: `WARN drift: <n> package(s) differ; run mksync preview`.

**Leak scan.** An extension UUID has the shape of an address, so a whole well-formed line of
`packages/linux/gnome-extensions.txt` is exempt from the email rule, and so is a whole `extension <uuid>` line of
`packages/linux/drift-ignore.txt`. The UUID must use the characters `check-packages.sh` allows (letters, digits, `.`,
`_`, `-`), and one whose part after `@` is a mail provider's own domain (`gmail.com`, `outlook.com`, …, matched whole)
still fails, since that is an address. An address anywhere else in those files still fails, and so does the same line in
any other file. The `private-key` rule also catches an armored PGP private key (`-----BEGIN PGP PRIVATE KEY BLOCK-----`),
now that `apt-sources/keyrings/` takes `.asc` keys.

## Up-to-date check

Export and import start by checking whether the repo is behind `origin/master`:

- Not a git repo, no `origin` remote, or a branch other than `master`: no check, no message.
- `git fetch` fails: `NOTE: could not reach origin; skipping the up-to-date check.` and the run continues.
- Up to date: no message.
- Behind, with a terminal: `Repo is <n> commit(s) behind origin/master. Pull now (git pull --ff-only)? [Y/n]`. Yes
  pulls, prints `Pulled <n> commit(s); run the command again.` and exits 0, so the next run uses the
  pulled config and scripts. If the pull fails: `ERROR: pull failed; resolve it and rerun.` and exit 1.
  No continues without pulling.
- Behind, without a terminal: `WARNING: repo is <n> commit(s) behind origin/master; run git pull --ff-only.` and the
  run continues.

## Export preview

`mksync preview` (`mksync export --preview`) shows exactly what a commit would send, and writes nothing to the repo or
the machine.

- It plans a normal export in memory, writes the repo tree that export would leave (`dotfiles/` and
  `sync-config.json`) to a temp folder, and compares it with `HEAD`. Changes exported earlier but not yet committed
  therefore show too.
- The [drift report](#package-drift) runs as in an export. The diff and the leak scan cover `dotfiles/` and
  `sync-config.json` only, so a hand edit to `packages/` doesn't show.
- Status lines are the same as in a real export, followed by a `--stat` summary and the full diff. Text is sanitized,
  so the diff holds placeholders, not real values.
- The temp folder is removed at the end, also after a failure. A placeholder value answered during a preview is not
  saved.
- The leak scan runs on the result before any diff prints. A clean scan prints `Leak scan: clean.` A hit prints
  `WARNING: the leak scan found the lines above. Fix them before committing.`, leaves the diff out so the leaked text
  stays off the screen, and the preview exits 1. A scan that cannot run prints `ERROR: leak scan could not run; nothing
was committed.`, prints no diff and exits 1.
- After a clean scan, the files the preview would change are searched for every known value, as a commit searches
  them ([Cached values](#checks-before-pushing)). A hit prints the commit's error line ending in
  `; nothing was written.` (`ERROR: a cached value for <PLACEHOLDER> is in <file>; nothing was written.`, or
  `ERROR: this machine's hostname is in <file>; nothing was written.`) and the hint line, leaves the diff out, and
  the preview exits 1. The value is never printed.
- A file whose placeholder has no value (after the cached value, inference, `default` and `defaultEnv`; a preview
  never asks and runs no `suggest` source) prints `SKIPPED <file>  (needs <PLACEHOLDER>: mksync push asks for it)`,
  `<file>` its repo path, one line per file, naming the first such placeholder in rule order. These lines come first,
  in entry order, before the other status lines. The preview goes on with the other files: their status lines, the
  summary, the leak scan and the diff. A skipped file is left out of the export as a push's `IN` file is, so the temp
  tree holds its repo copy unchanged: it shows no diff and adds nothing new to scan. The guard's held block still
  follows. The summary counts them after the files that would change:
  `  3 file(s) would change; 1 more wait(s) for a value (mksync push asks for it).`, also when no other file would
  change (`  0 file(s) would change; 1 more …`, not `Repo is up to date.`). Without a waiting file the summary
  is unchanged. The preview then exits 1, after `Nothing was written. Run mksync push to send it.`, so a script still
  sees it.
- With no differences: `Nothing would be sent: the repo matches HEAD.` A file deleted from `dotfiles/` but still in
  `HEAD`, and an edit to `sync-config.json`, are differences.
- `--preview` with `--reset-values` is `Unknown option: --reset-values`, exit 2. A preview outside a git repo with a
  commit is an error, exit 1.
- The up-to-date check does not run.
- A preview ends with `Nothing was written. Run mksync push to send it.` on every system.

## Import check

`mksync check` (`mksync import --check`) reports what an import would change and writes nothing: no file, folder,
backup, mode, `.user-values.json` or dconf key, and no prompt.

- The header says `IMPORT CHECK`. The up-to-date check doesn't run.
- Values come from `.user-values.json` and inference from the local files, as in an import. A placeholder still
  without a value takes the rule's `default`, then its `defaultEnv` value, in memory only. An entry with a placeholder
  that still has no value is `SKIPPED` with `needs <PLACEHOLDER>: mksync push or pull asks for it`, naming the first
  such placeholder in rule order, and counts as a change.
- A file import would create is `CREATE`, one it would overwrite is `UPDATE`; both count as changes. A file in a
  missing folder is a `CREATE`. `UNCHANGED`, `SKIPPED` and `EXTRA` are as in an import.
- dconf runs the import's checks and `dconf dump`, which only reads. An empty dump is `CREATE`, keys the repo would
  change are `UPDATE`.
- A setting that names a file this machine doesn't get is warned about. A reference is a path in a settings file that
  names another entry's file. In a `json` entry, it is a substring of a string value that starts with `<HOME>/` or
  `~/` and runs to the next whitespace or quote, read as `~/…`. It counts only when it equals some entry's
  `localPath`, on any OS. In an `import` entry, it is a line `@<name>`, resolved against the folder of the entry's
  `localPath`. `whole`, `gitconfig`, `dconf` and `dir` entries aren't read, and a path no entry names isn't checked: the check
  reads the config, never the disk. After the status lines, the check prints one line for each reference in the
  merged content this machine would get when no entry in this machine's scope has that `localPath`, in entry order:

  ```text
  WARN <repo path of the latest layer holding it>: <reference> isn't on this machine (<off reason>).
  ```

  `<off reason>` is the module's reason from [`mksync machine show`](#mksync-machine-show)
  (`worker off, profile personal only`), or `<entry file> is <os> only` when the entry's `os` leaves this system
  out. When several entries have that `localPath`, the first in the config gives the reason. Warnings don't change
  the exit code or the summary line. Pull, push and status don't look for references.

- No changes: `This machine matches the repo.` and exit 0. Changes: `<n> file(s) would change. mksync pull
overwrites them (each keeps a .bak).` then `If you changed them on this machine, run mksync push first.` and
  exit 3. Any `ERROR` line ends with `<n> error(s); see the ERROR lines above.` and exit 1, so an entry that
  couldn't be checked never reads as a match.
- `--check` with `--reset-values` is a usage error, exit 2. `--force` is accepted and does nothing.
- When something would change, the [grouped block](#push-preview) follows the status lines
  and comes before the summary line, with the header `Changes from the repo:`. A line takes the group of the layer its
  new content comes from: a json key the latest layer that sets it, a whole file the latest layer that holds it, an
  `import` side file its own layer. `+` is a key or file the local copy lacks (a new file is `new file, <n> line(s)`),
  `M` one that differs, `-` a key the import would drop, listed under the entry's latest layer. A json change prints
  both sides sanitized, as the [push preview](#push-preview) does: the repo side the placeholder its layer
  holds, the local side the placeholder the value it replaces stands in for. A value nothing fills prints as its
  placeholder (`<YOUR_GH_OWNER>/sigil`), never as the program's internal marker. Nothing to change: no block. Pull asks
  once for all groups; skipping a group isn't offered.

## Sync point

A per-machine file remembers the repo commit the machine last agreed with: on Linux and macOS,
`${XDG_STATE_HOME:-$HOME/.local/state}/sync-settings/last-sync`; on Windows,
`%LOCALAPPDATA%\SyncSettings\last-sync`. It holds one line, the full SHA.
A file `clone` beside it names the clone mksync uses outside one ([Which clone](#front-door)).

It is read only when that line is 40 hex characters and the commit exists in the clone; anything else counts as no
sync point. With no sync point the diff compares with the repo's history instead ([Diff](#diff)); a commit found
that way is never written here.

A real import writes it, with `HEAD`, when the run had no `ERROR` line, no `SKIPPED` line noted `user skipped`, `HEAD`
resolves, and `git status --porcelain -- dotfiles sync-config.json` is empty (so `HEAD` is what was imported). The
summary then prints `Sync point : <first 7 of the SHA>` after the `file(s) applied` line. A check (`--check`) writes
nothing, and neither does an import that skipped a prompt, hit an error, or ran on a dirty tree. A run with `--only`
writes nothing either, because the machine agrees with only part of the repo.

`mksync commit` writes it after the PR opens and the clone is back on `master`, with the sync commit's parent (the
`master` commit the branch starts from), not the sync commit itself: until the PR merges, `origin/master` still has
the old files, and with the sync commit as the base they would read as `IN` and a pull would undo the push. A run
that failed before that (commit, push or PR) writes nothing. A PR that `gh` fails to open leaves the pushed branch and exits 1 with
`ERROR: PR creation failed; branch <branch> is pushed. Run: gh pr create --base master --head <branch>`. A partial commit (`mksync commit --partial`, which
`mksync push` uses when it is given paths, when it left an `IN` file alone, or when `--force` passed a failed diff)
writes nothing either, for the same reason as a partial import: the machine agrees with only part of the repo. After a
push that left an `IN` file, a recorded point would make that file read as `OUT`, and the next push would undo the
repo's change. A commit that fast-forwarded the clone first writes nothing either: no diff compared the commits it
brought with this machine.

A push that sends nothing and leaves this machine in agreement with the repo records it too: when the push ends with
`Nothing to send.` (every first-sync file answered `r` or `p`, or every change kept in a private layer), it writes
`HEAD` when no file was answered `k`, no path was picked, `git status --porcelain` over the push paths (`dotfiles`,
`packages`, `sync-config.json`, `profiles`, `machines`) is empty, and `HEAD` is `origin/master` after the push's
fetch. With a `k` file, picked paths, a dirty clone, a clone behind `origin/master` or a failed fetch, it writes
nothing, as before.

A write that fails prints `WARNING: could not record the sync point in <file>.` and never changes the exit code.

## Diff

`mksync diff` (`mksync export --diff`) says which side changed each file, without writing anything. It compares
three versions of `dotfiles/`, read from git objects, with no temp folder:

- `base`: the sync point's tree, plus the private layers below. With no sync point, `theirs` stands in for `base`.
- `theirs`: `origin/master` when that ref exists, else `HEAD`, plus the private layers below. `mksync export --diff`
  never fetches; `mksync diff` fetches first.
- `mine`: `base` with an export's writes applied in memory, the export planned with `base` as the repo side. Starting
  from `base` means any file export doesn't touch still equals `base`.
  The diff never asks: a [new setting](#new-settings) is planned for its suggested layer, as with `--yes`.

The private layers are the profile's and the machine's layer files of the `json`, `gitconfig` and `whole` entries
([Layers](#layers)); a `whole` entry's private copy folds into its `dotfiles/` line. No git tree holds them, so
the diff reads the stored ones and adds the same content to `base` and `theirs`, and so to `mine` before the export's
writes. They never give `IN`: a private layer the export would leave alone gives nothing, and a setting the export
would write into one gives `OUT`. They have no history, so what one holds and the local file lacks may never have been
applied here (a profile just chosen): it gives nothing, and a pull applies it. That is the case when the export would
only remove from the layer file, or when the local file is exactly what git's layers alone build. Only a `json` or
`gitconfig` layer can be removed from, compared on parsed values: the export only removes when every key of the text it
would write is in the stored text with the same value (for `gitconfig`, the same values in the same order).

Only paths this OS's entries own are compared: a `json` or `gitconfig` entry owns the file of each of its
[layers](#layers) (base, OS, profile and machine), an `import` entry its base and OS layer files, any other file or
dconf entry the layer file it reads in `base` and the one it reads in `theirs`, and a dir entry the `<label>/` prefix of
both. A path in the sync point's tree that no current entry or [linked folder](#linked-folders) owns (a file a later
`dir` entry replaced, one the config no longer lists, or one under a v1 `<file>.linked/` tree, which no entry owns) isn't listed or counted, the way another system's paths
aren't. Every file of one entry folds into one line at its label, except a dir entry's. With `--only`, only the selected entries' paths are labeled and counted. A missing file counts
as a version, and each owned path in the union of the three trees gets at most one verdict:

| `mine` vs `base`                 | `theirs` vs `base`         | Label                                             |
| -------------------------------- | -------------------------- | ------------------------------------------------- |
| same                             | same                       | none                                              |
| same                             | differs                    | `IN`: only the repo changed, a pull takes it      |
| differs                          | same                       | `OUT`: only this machine changed, a push sends it |
| differs                          | differs, `mine` = `theirs` | none: both made the same change                   |
| differs                          | differs, `mine` ≠ `theirs` | `BOTH`: merge by hand                             |
| no sync point, `mine` ≠ `theirs` |                            | `?`                                               |

**The repo's history.** With no sync point, a path the table would label `?` gets one more look first. The diff reads
the commits of `theirs` that touched the entry's layer files, newest first, at most 50, and plans `mine` again with
each one as `base` (its tree plus the private layers, as a sync point's tree). The first commit where `mine` equals
`base` gives the path the label it would have with that commit as the sync point: `IN` when `theirs` differs from it,
none when it doesn't. A path no commit matches keeps `?`: this machine's file holds changes no repo version has. The
commits are read with today's `sync-config.json`, so a version stored under an older path matches nothing. The
history is never recorded as a sync point ([Sync point](#sync-point)).

A `json` entry prints one line, however many of its layer files changed, so `--only` and the counts see the entry
once. Its label is always a `dotfiles/` path: the OS file if it exists, else the base file, else the file under
the entry's write root. A private layer's path is never printed. The verdicts of its layer files fold into that line:

| Verdicts of the entry's layer files | Label  |
| ----------------------------------- | ------ |
| any `BOTH`                          | `BOTH` |
| an `OUT` and an `IN`                | `BOTH` |
| `OUT`, no `IN`                      | `OUT`  |
| `IN`, no `OUT`                      | `IN`   |
| `?` (no sync point)                 | `?`    |
| none                                | none   |

A `BOTH` gives no label when an export planned with `theirs` as the repo side would change none of the entry's layer
files: the local file holds what `theirs` already builds, only with the same change in other layers.

A `BOTH` made of an `OUT` and an `IN` in two layers is still one entry: pulling it would drop this machine's change.

The lines print through the normal status formatter (`OUT        dotfiles/…`), sorted by code unit.
The header names the sync point (`Last sync  : <short> (<date>)`, or `none recorded on this machine`) and the ref
compared (`Repo       : origin/master <short>` or `Repo       : HEAD <short>`).

```text
  SyncSettings -- DIFF (linux)

  Last sync  : 1a2b3c4 (2026-11-01)
  Repo       : origin/master 5d6e7f8

  OUT        dotfiles/linux/shell/.bashrc
  IN         dotfiles/common/git/.gitconfig

  --------------------------------------------------

  2 file(s) differ: 1 in, 1 out, 0 both.
  IN: mksync pull takes them. OUT: mksync push sends them.
```

The hint line names only the labels present; `BOTH` adds `BOTH: changed on both sides; merge by hand.` With no sync
point the summary reads `N file(s) differ: I in, U unknown.`, the hint line names `IN: mksync pull takes them.` and
`?: no repo version has this machine's file; mksync push asks about each.` as present, and two lines follow:
`No sync is recorded on this machine, so these were compared with the repo's history.` and
`Run mksync pull or mksync push once to record one.` When nothing differs it prints `This machine and the repo agree.`

A file whose placeholder has no value (after the cached value, inference, `default` and `defaultEnv`; the diff never
asks) doesn't stop the diff. It prints
`SKIPPED <file>  (needs <PLACEHOLDER>: mksync push or pull asks for it)` among the labels, sorted with them, naming the
first such placeholder in rule order, and gets no label of its own. The summary then adds
`  <n> file(s) need a value first; mksync push or pull asks for it.`, and the "agree" line doesn't print. An interactive
push asks those values before its guard runs, so its guard never meets one; with `--yes` the push stops at the
missing-value line before its guard.

The exit code is 0 when nothing differs and no file was skipped, 3 when something does or a file was skipped, and 1 on
an error: a failed export plan prints its
lines and `ERROR: the export for the diff failed; see above.` (a plan that only fails for some files, such as invalid
JSON, an unreadable file or a new setting with no machine record, prints their `ERROR` lines; a failed dconf dump is not
one of them); a tree git can't read stops it with
`ERROR: cannot read <ref> from git.`, and a clone with no commit with `ERROR: --diff needs a git repo with a commit.`
`--diff` cannot be combined with `--preview` or `--yes` (usage error, exit 2). The diff writes no repo
file, no sync point and no `.user-values.json`.

### `mksync diff` for people

`mksync diff` prints the same verdicts as `mksync export --diff`, in a form a person reads without knowing the labels.
`export --diff`, which `pull`, `push`, `setup` and `status` read, keeps the form above. The title, the `Offline:` line,
the header lines, the `SKIPPED … needs` lines and the exit code are the same; the label lines and the summary lines
are replaced by groups and a list of next commands:

```text

  SyncSettings -- DIFF (windows)

  Last sync  : a410994 (2026-11-29)
  Repo       : origin/master 8eb91fe

  Changed on this machine, not in the repo yet (1)   (+ this machine, - the repo)

    ~/.gitconfig
      @@ -90,3 +90,5 @@
         path = ~/.gitconfig.machine
      +[includeIf "hasconfig:remote.*.url:https://github.com/<you>/**"]
      +	path = ~/.gitconfig-<you>

  --------------------------------------------------

  What you can do
    mksync push ~/.gitconfig          send this file to the repo (opens a PR)
    mksync pull --force ~/.gitconfig  put the repo's version back here (keeps a .bak)
```

- **Needs a value** comes first when the diff left a file out because a placeholder has no value:
  `Needs a value before it can sync (<n>)`, three spaces, `(mksync push or pull asks for it)`, a blank line, then each
  such file, sorted as the labels are, four spaces in, by its local path (as for a label) followed by two spaces and
  `(needs <PLACEHOLDER>)`, then a blank line. The view prints no `SKIPPED` line.
- **Groups**, in this order, each left out when it has no file. The count is the group's labels; the note after three
  spaces says which side each line sign stands for.

  | Label  | Heading                                                    | Note                           |
  | ------ | ---------------------------------------------------------- | ------------------------------ |
  | `IN`   | `Changed in the repo, not on this machine yet (<n>)`       | `(+ the repo, - this machine)` |
  | `OUT`  | `Changed on this machine, not in the repo yet (<n>)`       | `(+ this machine, - the repo)` |
  | `BOTH` | `Changed on both sides; you decide (<n>)`                  | `(+ this machine, - the repo)` |
  | `?`    | `Different from the repo; no sync recorded here yet (<n>)` | `(+ this machine, - the repo)` |

- **Files.** Each label, sorted as the labels are, prints its local path as the entry's `localPath` (or this OS's
  `localPaths`) spells it, four spaces in; a `dir` entry's label prints the folder's local path with the file's path
  under the entry after it. An entry with no local path (dconf) prints its `dotfiles/` path, which `pull` and `push`
  accept. Then a body for each of the label's `dotfiles/` files where the two sides differ, in path order. When the
  label's entry is layered (`json` or `gitconfig`), each body follows a line naming its layer, six spaces in: `all
  machines` for a `dotfiles/common/` file, `<OS> machines` for an OS one (as preview's group titles). A label with no
  such body (its change is only in a profile or machine layer) prints
  `      the change is in a profile or machine layer; not shown` instead.
- **Bodies** follow the [conflict block](#conflict-block)'s rules (git's unified diff of the sanitized forms without
  git's header, escapes, 200 characters, 40 lines, binary, a missing side) but print six spaces in, with no `---`/`+++`
  lines. An `IN` body runs from this machine's form to the repo's; every other body from the repo's form to this
  machine's. When one side ends a line in CRLF and the other has no CRLF at all, the body is followed, six spaces in,
  by `(some lines differ only in their line endings: Windows CRLF on one side, LF on the other)`: a line that reads the
  same on both sides can then still print as removed and added.
- **What you can do** follows the dashes: the rows that apply, in this order, the commands padded to the longest one
  plus two spaces, then the notes that apply. A plain pull refuses while an `OUT`, `BOTH` or `?` file is there
  ([Front door](#front-door)), so then the `IN` files get a pull of picked paths each.

  | When                                  | Command                                                       | Text                                                          |
  | ------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------- |
  | any `IN`, and no other label          | `mksync pull`                                                 | `take the repo's changes`                                     |
  | each `IN` file, with any other label  | `mksync pull <file>`                                          | `take this file from the repo`                                |
  | any `OUT` or `?`, not pull-only       | `mksync push <file>` with one such file, else `mksync push`   | `send this file to the repo (opens a PR)`, else `send this machine's changes to the repo (opens a PR)`; on a work machine `save this file's changes`, else `save this machine's changes` |
  | each `OUT`, `BOTH` or `?` file        | `mksync pull --force <file>`                                  | `put the repo's version back here (keeps a .bak)`             |
  | each `BOTH` file, not pull-only       | `mksync push --force <file>`                                  | `replace the repo's version with this machine's (opens a PR)`; on a work machine `keep this machine's version over the repo's` |

  `<file>` is the file's local path, in double quotes when it holds a space or a character a shell would act on (`"`,
  `\`, `$` and backquote escaped with `\`; mksync expands a quoted `~` itself). A row kind that would name more than
  five files prints one row with `PATH` instead. The notes, four spaces in: `(PATH is one of the files listed above)`
  when a row prints `PATH`; `To keep parts of both: edit the file by hand, then mksync push --force on it.` with a
  `BOTH` file, not pull-only; and on a pull-only machine with any file but `IN`,
  `(this machine only takes changes from the repo; changes made here are not sent)`. A pull-only machine is one whose
  record says so ([Machines](#machines)). A machine that keeps its changes (a record whose profile's [reach](#profile-reach) is `profile`, not pull-only) with
  any file but `IN` gets the note for where its push keeps changes to shared settings ([Move a change](#move-a-change)):
  `(push keeps changes to shared settings in profile <p>; while the repo is public, it stays on this machine and no PR
  opens)` when its layers are in local state, `(push keeps changes to shared settings in profile <p>; its PR changes only
  that profile)` when they are in the repo.
- **No sync point**: after the commands, a blank line and the two lines `export --diff` prints there (`No sync is
  recorded on this machine, so these were compared with the repo's history.` and `Run mksync pull or mksync push once
  to record one.`).
- **Nothing differs**: `This machine and the repo agree.`, with no groups and no commands; with picked paths, `The
  picked file(s) match the repo.` instead of that line and of `--only`'s warning. A diff with only files that need a value
  keeps their summary line, `<n> file(s) need a value first; mksync push or pull asks for it.`
- Picked paths narrow the groups and the commands as `--only` narrows the labels.

### Conflict block

When a `BOTH` file stops `mksync pull` or `mksync push`, or a `?` file stops `mksync pull`, they show the lines of both
sides. `mksync diff` prints its own bodies
([`mksync diff` for people](#mksync-diff-for-people)). One block per `BOTH` or `?` file, in the order of the label lines, after the last of them:

```text
  --- repo           dotfiles/common/parity/b.conf
  +++ this machine   ~/.config/parity/b.conf
  @@ -1 +1 @@
  -repo line
  +machine line
```

- The `repo` header names the file's path in the repo; the `this machine` header names its path on this machine, as
  `sync-config.json` spells it (a `dir` entry's file under its folder). A `json` layer file keeps the entry's local
  path on each block.
- The body is git's unified diff from `theirs` to `mine`, with git's own header dropped and two spaces in front of each
  line. Both sides are the sanitized repo form. The user's git diff settings (external diff, color) don't apply. A `?`
  file the repo doesn't have prints its whole sanitized form as added lines, so a value no `sanitize` rule covers shows
  there before any push.
- A control or text-direction character (tab excepted), in a line or a path, prints as `\u` and its four-digit hex
  code. A body line over 200 characters is cut there, ending in `…`.
- Over 40 body lines: the first 40, then `  … <n> more line(s)`.
- A binary file's body is `  binary files differ`.
- A side that doesn't have the file has ` (missing)` at the end of its header line.
- A `json` entry gets one block per `dotfiles/` layer file where `theirs` and `mine` differ. A private layer is never
  printed, and a file of any other merge type that has one gets no block: its local content is the private layer's.

## Front door

`mksync` on `PATH` is [the program](#the-program), which the installers download ([Install](#install)):
`~/.local/bin/mksync` on Linux and macOS, `%LOCALAPPDATA%\mksync\mksync.exe` on Windows. Every `[Y/n]` prompt takes an
empty answer as yes and every `[y/N]` prompt as no, except pull's `Apply these changes? [Y/n]`, where an empty answer is
yes only at a terminal. Commands, wording and exit codes are the same on every system, except where this section says
otherwise.

<a id="no-terminal"></a>**No terminal.** A command that asks a question, run with stdin not a terminal, that reaches end
of input before it has read any answer stops at that question with `ERROR: <command> needs a terminal or --yes.`, exit
2. `<command>` is the command typed: `pull`, `push`, `setup`, `machine retire`, `profile retire`, or `export` and
`import` run on their own (inside pull and push they name the parent). The line ends `needs a terminal.` instead when
`--yes` would not help: the command has no `--yes` (`import`) or it was given. When stdout is a terminal, a line break
goes before the line, after the unanswered question; piped stdout gets none. What the command did before the question stays
(the fetch, a fast-forward of the clone, the doctor, a scan); it has written none of your files, and push puts the repo
folder back first. Piped answers keep working: a piped empty line is an answer, and once one answer was read, end of
input at a later question does what that question's section says (wherever this contract says what end of input does
at a question, it means after an earlier answer). Ctrl-C at a question is still exit 130. Two commands
keep their own check: `setting move` refuses up front, also with piped answers
([`mksync setting`](#mksync-setting)), and push's public-name question stops with its own line, exit 1
([Checks before pushing](#checks-before-pushing)). `statusline` reads stdin but asks nothing.

**Which clone.** Every command but `update` and `statusline` works on a clone of the repo, found in this order:

1. The working folder or its parents, the first holding `sync-config.json` or `sync-config.v2.json`. A developer
   inside another clone works on that one.
2. The folder `<state>/clone` names ([Sync point](#sync-point)), when it still holds one of those files.

`pull` and `push`, run with a clone found in the working folder, write that clone's absolute path, one line, to
`<state>/clone` (beside the [sync point](#sync-point)) before anything else, when it doesn't already hold it; `setup`
writes it once it ends with exit 0, since a cancelled setup writes nothing. The
file is never synced, and writing it can't fail a run: a failed write is skipped without a word. When neither step finds a
clone the command stops, exit 1, before anything else:

```text
ERROR: mksync can't find your settings repo. Run mksync setup to make or clone one.
ERROR: your settings repo is no longer at <path>. Go to its new folder and run mksync pull once there; mksync remembers it.
```

The second line is for a `<state>/clone` whose folder no longer holds a config. Until S3 step 3, `mksync setup` with
nothing found prints `ERROR: mksync can't find your SyncSettings clone. Go to the clone's folder and run mksync setup
there; mksync remembers it.` The installers run setup inside the
clone ([Install](#install)), so a fresh install records it. `status` marks a working-folder clone
that isn't the recorded one: `Repo      : <path>  (using this folder's clone; your usual one is <recorded>)`.

| Command                                            | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Exit                                                                    |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `mksync`, `mksync status`                          | `mksync` with no command is `mksync status`: the same output and exit. Prints OS, repo, origin, unsent, machine, and the next command. When the check finds changes and a sync point exists, it runs the diff: the machine line gives its summary (`N file(s) differ: I in, O out, B both`) and the next command is `mksync pull` (in only), `mksync diff to review, then mksync push.` (out only), or `mksync diff to review; it lists the command for each file.` (both, or in and out). With origin updates waiting it is `mksync pull`, unless the diff counts an out or both file, which a pull refuses to overwrite: then `mksync diff to review; it lists the command for each file.` (on a pull-only machine, `mksync diff to review, then mksync pull --force …`). No sync point, a failed diff or a diff that agrees keeps the plain machine line and next command. Writes nothing in the repo or home; it fetches `origin master`. The fetch runs alongside the import check; the diff split waits for it.                                                                                                                                                                                                                                                                                                                                                         | 0                                                                       |
| `mksync doctor`                                    | One `OK`, `WARN` or `MISSING` line per check, below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 0, or 1 with a `MISSING` line                                           |
| `mksync pull [--yes] [--force] [path…]`            | Refuses with exported changes not sent. Fetches, fast-forwards, then (without `--yes`) asks for every value of this machine's entries that nothing fills, with push's questions, suggestions and saving (an empty answer or end of input goes on, and the guard stops as before), then the import check. Nothing to change: a pull without paths still runs the import to record the sync point. With `--force` it asks `Apply these changes? [y/N]`. Otherwise the diff, which reads the repo's history when there is no sync point, stops it on an `OUT`, `BOTH` or `?` file, then it asks `Apply these changes? [Y/n]`. A yes runs `mksync import --force`. Picked paths go to the check, the diff and the import as `--only`, so a partial pull records no sync point, unless it leaves the whole machine matching the repo                                                                                                                                                                                                                                     | 0, or 1 on an error                                                     |
| `mksync push [--yes] [--force] [-m <msg>] [path…]` | First runs `git fetch -q origin master`: any commit in `HEAD..origin/master` stops it with `ERROR: origin has updates; run mksync pull first.`, nothing exported (a failed fetch skips this check), unless those commits change none of the files it compares: it then runs `git merge --ff-only origin/master` and prints `  Took <n> commit(s) from origin first; none of them change a file this push sends.` before going on. A commit changes a compared file when it changes `sync-config.json`, a `profiles/<name>.json` or `machines/<name>.json`, or any layer of a file the push's diff labels or leaves out for a missing value; a failed diff or fast-forward stops it as before. Then asks for every value of this machine's entries that nothing fills, picked paths or not (with `--yes`, an unknown one stops it), then the diff guards it (with no sync point it reads the repo's history, and without `--yes` it asks about each `?` file instead): an `IN` file is left alone, a `BOTH` file stops it unless `--force`. Then runs the export without the `IN` files. Picked paths go to the diff and the export as `--only`. Any path, an `IN` file left alone, an `r` or `k` answer to the first-sync question, or a failed diff passed with `--force` makes `mksync commit` run with `--partial`, so that push records no sync point. Nothing changed: `Nothing to send`. Otherwise shows `git status --short` (over `dotfiles`, `packages`, `sync-config.json`, `profiles` and `machines`), asks `Open a PR with these changes? [y/N]`, then runs `mksync commit` | 0, or the failing step's code                                           |
| `mksync diff [path…]`                              | Fetches `origin master` with the status's 15-second timeout; offline prints `Offline: comparing with the last fetch.` and carries on. Then runs `mksync export --diff` ([Diff](#diff)) and prints it [for people](#mksync-diff-for-people): each changed file under a plain heading, with its changed lines and what to do next. Picked paths go through as `--only`, so only those are labeled and counted. Writes nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 0 when nothing differs, 3 when something does, or 1 on an error         |
| `mksync check`, `mksync preview`                   | The [import check](#import-check) and the [export preview](#export-preview); neither writes anything                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 0, 3 from a check that found changes, or 1 on an error                  |
| `mksync setup [--yes] [--bootstrap] …`             | Doctor first: a `MISSING` line stops setup with exit 1, before the import check or any question. Then the scan, the profiles, the machine record's questions with the import check's and diff's summary above question 4, and on Ubuntu `Also restore apps and packages … [y/N]` (`--bootstrap` chooses it). Then the summary, the guard block and `Save these choices and copy the settings?` ([`mksync setup`](#mksync-setup)); only a yes writes anything. The bootstrap runs question 4's choice as its import step; without it, setup acts on question 4. macOS and Windows never ask, and `--bootstrap` there is `ERROR: --bootstrap is Ubuntu only.`, exit 1, before the doctor. Ctrl-C at a question or the review cancels (exit 130); during the run it starts nothing more (exit 130).                                                                                                                                                                                                          | 0, 1 on an error, 2 on a usage error, 130 when cancelled or interrupted |
| `mksync update`                                    | Replaces the installed program with a newer release, checked as the installers check ([Update](#update))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 0, 1 on a failed download or check, 2 run from the clone                |
| `mksync machine …`, `mksync profile …`             | The machine record, a profile (`mksync profile show`, `mksync profile set`, `mksync profile compare`), the names (`mksync machine list`, `mksync profile list`) and retiring a machine or profile ([Machines](#machines))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | as there                                                                |
| `mksync setting list`, `mksync setting move …`     | Lists the settings the layers above the base set, and moves one setting into another layer ([`mksync setting`](#mksync-setting))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | as there                                                                |

`mksync pull` protects this machine's own changes: when the import check finds changes and `--force` isn't given, it
runs the diff ([Diff](#diff)) first, which reads the repo's history when there is no sync point. The files it stops on print
in the diff's form ([Guard lists](#guard-lists)), then a [conflict block](#conflict-block) per `BOTH` or `?` file, then `ERROR: <n> file(s) changed on
this machine since the last sync, and a pull would overwrite them.` (with a sync point) or `ERROR: <n> file(s) hold
changes no repo version has, and a pull would overwrite them.` (without one), and `Run mksync diff to review; it lists
the command for each file.`, and the pull stops with exit 1 before anything is applied. `IN`
lines never block.
A diff that fails (exit 1), or that leaves out a file whose value is missing (its `SKIPPED … needs` line: that file can
hold this machine's change), stops the pull with `ERROR: could not tell which side is newer; run mksync diff to see why,
or mksync pull --force.` `mksync push` asks the value and saves it, so the next pull can compare the file. When the diff lets the pull go on, it asks ` Apply these changes? [Y/n]`: an answer starting with `y` or `Y` applies, and so does an empty answer when stdin and stdout are a terminal; any other answer, an empty one piped in, and end of input after an earlier answer print `  Nothing applied.`,
exit 0 (nobody saw the question); end of input before any answer follows the [no-terminal rule](#no-terminal). `--force` never stops on the diff and prints none of its lines; it runs it only to name the files whose
overwrite drops this machine's lines ([Import](#import)), and asks ` Apply these changes? [y/N]` instead, where only an answer starting with `y` or `Y` applies; `--yes` answers either. The clone
fast-forwards before the question, so a declined pull leaves the clone updated and this machine as it was.

Without a sync point a file that matches a past repo version is `IN` or agrees, so only a `?` file blocks: a first
pull whose files all match a past version asks `[Y/n]` as any other, and `--yes` applies it.
When nothing differs, a pull without paths still runs the import, which records the sync point. A pull of picked paths
records none, unless after its import the whole machine matches the repo (a full import check finds nothing): then it
records the sync point as a full pull would, with no line of its own, as a push with nothing to send does. `mksync setup` guards the same way before
its confirm: with `--existing backup` and an `OUT`, `BOTH` or `?` file (or a failed diff), it shows them and asks
`[y/N]`, and `--yes` stops with exit 1 ([`mksync setup`](#mksync-setup)). The bootstrap it runs imports as setup's fourth
answer says (`MKSYNC_SETUP_EXISTING`), so only that answer changes files.

`mksync push` protects the repo's newer files the same way. Its order: the origin check, the value questions (unless
`--yes`), the diff guard or, with no sync point, the per-file questions, then the export. With a sync point it runs the
diff after the value questions and before the export; a failed fetch leaves it comparing with the last one. Picked paths narrow it.

- **`OUT`** files are sent.
- **`IN`** files are left alone: the export skips them, writing, removing and counting nothing for them. They print
  in the diff's form ([Guard lists](#guard-lists)), then a hint, on stdout, and the push goes on:

  ```text
    Changed in the repo, left alone (1)
      ~/.config/parity/b.conf
    Run mksync pull to take them.
  ```

- **`BOTH`**: the `BOTH` files ([Guard lists](#guard-lists)) and their [conflict blocks](#conflict-block) print on stdout, then the two lines below on
  stderr, and the push stops with exit 1 before the export writes anything. `IN` files get no line in that run.

  ```text
    ERROR: 1 file(s) changed on both sides since the last sync.
    Run mksync diff to review; it lists the command for each file.
  ```

- <a id="guard-lists"></a>**Guard lists.** Pull and push name the files they stop on or leave alone as `mksync diff`
  does: a heading per label with its count, two spaces in (`Changed in the repo, left alone (<n>)` for `IN`,
  `Changed on this machine (<n>)` for `OUT`, `Changed on both sides (<n>)` for `BOTH`,
  `Different from the repo; no sync recorded here yet (<n>)` for `?`), in that order, then each file by its local
  path ([`mksync diff` for people](#mksync-diff-for-people)), four spaces in, in the order the diff labels them. The
  import and export lines (`UPDATE`, `MODIFIED`, …) keep their repo paths: they name the repo files written.
- **`--force`** sends the `BOTH` files too, as this machine has them, through the PR, with no `BOTH` line or block. It
  still leaves `IN` files alone and still asks; `--yes` answers.
- **A failed diff** (exit 1) stops the push with this line on stderr, exit 1. With picked paths the diff's own stdout
  prints first, so a path that isn't synced is named. With `--force` the push goes on, exports every file and commits
  with `--partial`.

  ```text
    ERROR: could not tell which side is newer; run mksync diff to see why, or mksync push --force.
  ```

- **No sync point, `--yes`**: the diff runs with the repo's history ([Diff](#diff)). An `IN` file is left alone as
  above, and the push sends every `?` file, after this line on stdout. A failed diff stops it as above. `--yes` isn't
  refused: a PR is reviewed before it is merged, unlike a pull, and push has stopped already if a value this machine
  syncs is unknown.

  ```text
    WARNING: no sync is recorded on this machine, so this sends every file no repo version matches.
  ```

  With a machine record, `--yes` takes each file's suggestion from the question below instead: `p` where it is offered
  on a work profile, `s` otherwise. On a work profile that needs the diff: when it fails, the push stops with the
  could-not-tell line, exit 1, nothing exported, as the interactive push does (`--force` sends every file that
  differs). When at least one file takes `p`, the warning names the profile and the count:

  ```text
    WARNING: no sync is recorded on this machine; the differences of 1 file(s) stay in profile work2, the rest are sent.
  ```

- **No sync point, interactive**: after the value questions ([Push asks](#sanitize-and-hydrate)), the diff runs with
  the repo's history and push asks about each file it labels `?`, in path order, with its line count. A file the
  history labels `IN` is left alone, as with a sync point, and gets no question: its line and the left-alone sentence
  print before the first question:

  ```text
    No sync is recorded on this machine, so the newer side of each file is unknown. mksync preview shows each change.

    dotfiles/common/claude/RTK.md  28 line(s) changed
    Send this machine's version (s), take the repo's (r) or skip (k)? [s/r/k]
  ```

  With a machine record and a `json`, `whole` or `gitconfig` entry, the question also offers `p`, keep this machine's differences
  in its profile, and ends with a suggestion:

  ```text
    dotfiles/common/claude/settings.json  109 line(s) changed
    Send this machine's version (s), keep its differences in profile work2 (p), take the repo's (r), skip (k) or hold it here (h)? [p]
  ```

  The suggestion is `p` on a profile whose [reach](#profile-reach) is `profile`, `s` on one whose reach is `all`; an
  empty answer takes it. With a record, a
  file that offers no `p` (an `import`, `dconf` or `dir` entry) asks `[s/r/k/h]` and also ends with a suggestion: `s` on
  reach `all`, `k` on reach `profile`, so an Enter on a machine that keeps its changes never sends a file to the shared
  layers:

  ```text
    dotfiles/linux/dconf/desktop.ini  12 line(s) changed
    Send this machine's version (s), take the repo's (r), skip (k) or hold it here (h)? [s/r/k/h] [k]
  ```

  An empty answer takes it. Without a record the question stays `[s/r/k]` with no suggestion, and an empty answer
  asks again.

  With a record the question also offers `h`, hold it here (`[s/r/k/h]` when it offers no `p`): it holds the whole file
  as [`mksync setting hold <file>`](#mksync-setting-hold-and-mksync-setting-unhold) does and leaves both sides, so
  later pushes and pulls leave the file alone. The holds are saved together once the repo-folder check below has
  passed, before the `r` imports; each prints
  `  Held <module> <file> (whole file) on this machine (undo: mksync setting unhold <file>).` A push that stops
  before then saves no hold. An `h` file is left out of the push as a `k` file is; a hold that can't be saved prints
  its error on stderr and leaves the file as `k` does. A file inside a `dir` entry offers no `h` (a folder is held
  only whole): its question stays `[s/r/k]`, with the suggestion. Without a record `h` asks again, as any other
  answer the question doesn't take.

  `s` sends the file; `r` overwrites the local file with the repo's, as `mksync pull --force <path>` does (keeping a
  `.bak`); `k` leaves both sides. `p` keeps the file's differences in the profile layer and changes neither the base
  nor the OS layer:

  - `json`: every changed or new key and every new array item goes to the profile layer, as a
    [move](#move-a-change) to `profile <p>` would place it. A key or array item the base or OS layer has and the local
    file lacks is removed nowhere. After the export, the local file is written from its layers, as an import writes
    it (keeping a `.bak`), so it gains those settings; every value this machine already had stays as it was.
  - `gitconfig`: as `json`, key by key: every changed or new key goes to the profile layer as a
    [move](#move-a-change) to `profile <p>` would place it. A removal is undone by putting the key's lines back, as
    the repo holds them, into the layer that lost them, so the base and OS layers keep every key; a layer whose keys
    end up equal to the repo's keeps the repo's bytes. The local file is then written from its layers, as for `json`.
  - `whole`: the local file becomes the profile layer's copy; the base keeps its own.
  - Before the export's status lines for that entry it prints
    `  PROFILE    dotfiles/common/claude/settings.json  (9 change(s) kept in profile work2; 4 shared setting(s) added here)`.
  - A `p` file gets no [new-setting](#new-settings) question: its new settings already have the profile as their
    layer.
  - The profile layer is private: while the repo is public it stays in local state ("Held until the repo is
    private", [Public-repo guard](#public-repo-guard)), so `p` alone opens no PR.

  Any other answer prints `  Pick s, p, r, k or h.` when `p` is offered, else `  Pick s, r, k or h.` when `h` is and
  `  Pick s, r or k.` when neither is (`p` and `h` included), and asks again; end of input is `k` for that file and every one after it. The `r` files are imported first (a failed
  import stops the push with its code), then the export runs with the `r` and `k` files skipped and the `p` files
  kept in the profile, then the import of the `p` files (a failed one stops the push with its code), then the commit
  and PR as usual. With nothing left to send the push prints `  Nothing to send.`, records the
  [sync point](#sync-point) when it may, and exits 0, with no PR. `mksync setup`'s `keep` and `backup` answers are
  unchanged.

The export skips the `IN` files instead of picking the `OUT` ones, so any other file an earlier export left stale in the
repo folder is rewritten, and a [linked folder](#linked-folders)'s files, which `--only` refuses, are still sent.

The commit stages every push path, so a stale `IN` file would still be sent. A push that would leave an `IN` file alone, or
a file answered `r`, `k` or `h` at the first-sync question, while `dotfiles/`, `profiles/` or `machines/` has changes not committed, stops before the export with this line on
stderr after the `IN` lines, exit 1, `--force` included:

```text
  ERROR: the repo folder has changes not sent yet, and they can hold older versions of these files; run git stash -u, then push again.
```

A declined PR question first puts the record's profile file back as it was before the export, so the new settings'
answers stored in its `destinations` are asked again on the next push; a put-back that fails prints its `ERROR` line
and the `Kept in the repo.` line, exit 1. It then leaves no trace when the push paths had no changes before the export: the tracked files the
export changed are restored and the untracked files it added are removed, and no other file is touched. Moves made in
that run are lost with them. It prints `  Nothing sent; the repo folder is as it was.`, exit 0. If the push paths had
changes before the export, or the export still changed the record, a profile or a layer in local state once the
profile is back (the first backup, a move or an answer kept there), every file stays and the `Kept in the repo.` line prints, exit 0: what moved
out of local state is only in the repo folder. A
restore that fails, or that leaves a change behind (`ERROR: the repo folder still has changes.`), prints the error and the `Kept in the repo.` line, exit 1.

`pull` and `push` need the clone on `master` with an `origin` remote. The status fetch has a 15-second timeout. The
status's OS name is `PRETTY_NAME` from `/etc/os-release` (or the file `SYNC_OS_RELEASE` names) on Linux, the
version `sw_vers -productVersion` prints on macOS, and `SYNC_OS_NAME` or the Windows caption on Windows. `--yes` answers the `[Y/n]` questions, and pull's and push's
`[y/N]` ones. It never answers the bootstrap
question, because bootstrap uses `sudo`; `--bootstrap` does. Setup's `--yes` answers its confirm, also after the replace
list, except after a guard block. An unknown option (a remaining argument that starts with
`-`) prints `Unknown option: <arg>` on stderr and exits 2, before any fetch or child step.

Status lines and the next command, in this order of precedence:

| State                             | Next                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------- |
| Not a git clone, or no origin     | `run mksync doctor.`                                                             |
| No machine record                 | `mksync setup`                                                                   |
| Origin has updates                | `mksync pull`                                                                    |
| Exported changes not sent         | `mksync push`                                                                    |
| The machine differs from the repo | `mksync pull to take the repo's version, or mksync push to send this machine's.` |
| Otherwise                         | `nothing to do.`                                                                 |

More rules per command:

- **`status`** on a machine with no record says `mksync setup` whatever else differs, since setup writes the record
  and takes the repo's files. A machine that runs on `.user-values.json` without a record loses its push or pull hint
  here; `mksync doctor` tells it `WARN no machine record` too.
- **`status`** never suggests `mksync push` on a pull-only machine: it skips the unsent row, and a machine that differs
  gets `mksync pull`, or `mksync diff to review, then mksync pull --force to take the repo's version (each keeps a
  .bak).` when the diff finds an `OUT` or `BOTH` file. It adds the [linked folder](#linked-folders) lines after the machine line. When the import
  check itself fails, the machine line is `not checked: run mksync check to see why` and the next command is
  `the machine check failed; run mksync check to see why.`
- **`doctor`** checks what the program needs, in this order: `git`; on macOS `brew` (`MISSING brew: install from
https://brew.sh`); `gh` and its sign-in; `git login`, only when the clone's `origin` is over HTTPS (as configured,
  `git config --get remote.origin.url`, before any `insteadOf`, starting `https://github.com/`, a `user@` allowed; over
  SSH the keys decide) and `gh` holds a token for its owner: `OK` when the
  first effective `credential.https://github.com.helper` (read across all scopes with `git config --get-all`, in git's
  order; the effective ones are those after the last empty value) runs `gh auth token --hostname github.com --user
<owner>` with the owner as a whole name, or is `gh auth git-credential` and `gh`'s active token
  (`gh auth token --hostname github.com`, asked only then) equals the owner's, else
  `WARN git login: git signs in as another GitHub account; run mksync setup again` (tokens are compared in memory,
  never printed; the doctor writes nothing); `repo clone with origin` (`WARN repo has no origin remote`); `machine record`
  (`WARN no machine record; run mksync setup`); `values` (`WARN <n> value(s) not set; mksync setup asks for them` without a record, `WARN <n> value(s) not saved yet; mksync push or pull fills them from this machine's files or asks for them` with one); then git's own view of its config, up to four `WARN` lines in this order, none of which changes the exit code:
  `WARN git also reads ~/.config/git/config; mksync syncs ~/.gitconfig only` when that file exists;
  `WARN git includes <path>, which mksync doesn't sync` for each `include.path` or `includeIf.*.path` value in the
  global config (`git config --global`) other than `~/.gitconfig.local` and `~/.gitconfig.machine`, the home folder
  written as `~` with `/` after it; `WARN ~/.gitconfig.local is missing; mksync pull creates it from the repo` when this OS has a repo
  copy of it and the file is missing; and on Windows only,
  `WARN gh is <found path>, not <GH_CLI_PATH value>; mksync pull would point git at the wrong gh` when both are known
  and differ, compared without case and with `\` and `/` taken as one; `bash` (`WARN bash: needed by the leak scan; install with
<command>`; on Windows `install with winget install --id Git.Git -e`, or `install Git for Windows from
https://git-scm.com` without `winget`; on Windows the line is `OK` when Git's own `bash.exe` is found from `git`, as
  the leak scan ([Checks before pushing](#checks-before-pushing)) finds it, and a `bash` elsewhere on `PATH`, such as
  WSL's launcher, doesn't count); on Linux the `drift` line of [Package drift](#package-drift). A `MISSING` line
  names the install command (`sudo apt-get install …`, `brew install …`, `winget install --id …`) and is followed by
  `Fix the MISSING items, then run mksync doctor again.`
- **`pull`** fetches, then counts `HEAD..origin/master`: at 0 it runs no merge; at `n` it fast-forwards, prints
  `  Pulled <n> commit(s).`, reads the config again and goes on. A pulled config that needs a newer mksync stops the
  pull right after that line with `ERROR: sync-config.json: this config needs a newer mksync: run mksync update.`,
  exit 2, writing nothing ([design, "Decided in phase 9"](design-layers.md#decided-in-phase-9), decision 6). Its check
  prints the grouped block of the [import check](#import-check).
- **`push`** checks the clone first, before the export: a clone that isn't on `master` with an `origin` remote prints
  `ERROR: push needs the repo clone on master with an origin remote.` and exits 1, with nothing exported. A push whose
  [up-to-date check](#up-to-date-check) pulled stops there, exit 0, after `Pulled <n> commit(s); run the command
again.`, with no PR question.
- **`push`** on a pull-only machine prints `this machine is pull-only (see mksync machine show)` and exits 1, before the
  diff guard. Otherwise it runs the export with its grouped block and questions ([Push preview](#push-preview)), then
  a work profile's narrowing and [Move a change](#move-a-change), the profile-value rule and the guard, then
  `Open a PR with these changes? [y/N]` and `mksync commit`.
- **`pull`** and **`push`** share these lines: `ERROR: <command> needs the repo clone on master with an
origin remote.`, `ERROR: the repo has changes not sent yet; run mksync push first, or git restore them.`,
  `Nothing applied.` after a declined apply, `Nothing to send: the repo matches this machine.` (`Nothing to send.` when
  an `IN` file was left alone; `Nothing to send: the changes stay on this machine.` when the export saved files only in
  this machine's private layers), and after a declined PR question `Nothing sent; the repo folder is as it was.`, or
  `Kept in the repo. Run mksync push again, or git restore dotfiles to drop them.` when the repo folder already had
  changes or the export changed local state. `Open a PR with these changes? [y/N]`, and pull's
  `Apply these changes? [y/N]` (with `--force`, or with no sync point), take only an answer starting with `y` or `Y`
  as yes; pull's `Apply these changes? [Y/n]`, after the diff guard passed, also takes an empty answer as yes when
  stdin and stdout are a terminal. Piped, an empty answer is no (`Nothing applied.`, exit 0): a newline left in
  piped input can't apply files nobody saw. End of input is no after an earlier answer and follows the
  [no-terminal rule](#no-terminal) before one. `--yes` skips the question.
- **`diff`** stops on a clone with no commit with `ERROR: --diff needs a git repo with a commit.`, and on a tree git
  can't read with `ERROR: cannot read <ref> from git.`, exit 1.

### mksync setting

A work machine's first sync keeps its differences in its profile ([`p`](#front-door)). `mksync setting` shows what
the layers above the base set and moves one setting at a time into another [layer](#layers). It also keeps one
setting this machine's own without sending it anywhere (`hold`), and takes the repo's value back for one setting
(`revert`).

```text
mksync setting list [--profile <p>]
mksync setting move <file> [<key>] --to base|os|profile|machine [--dry-run | --yes]
mksync setting hold <file> [<key>]
mksync setting unhold <file> [<key>]
mksync setting revert <file> [<key>] [--dry-run | --yes]
```

`<file>` is the entry's `file` as `sync-config.json` writes it (`vscode/settings.json`), or for a `dir` entry
`<file>/<name inside>`. `<key>` is a `json` or `gitconfig` key path exactly as the change block prints it
(`editor.fontSize`, `permissions.allow[]`, `profiles.list[guid={61c54bbd-…}].font.size`, `alias.co`): required for a `json` or `gitconfig` entry in `move` and
`revert`, optional in `hold` and `unhold` (no key: the whole file), refused for every other kind. Usage errors, on
stderr, exit 2, before anything is read or written:

```text
ERROR: setting needs list, move, hold, unhold or revert.
Run mksync setting --help for its commands.
ERROR: unknown setting command <verb>.
Run mksync setting --help for its commands.
ERROR: missing --to.
ERROR: --to takes base, os, profile or machine.
ERROR: --dry-run and --yes can't be used together.
ERROR: no entry <file> in sync-config.json
ERROR: <file> is a json entry; name a key.
ERROR: <file> is a gitconfig entry; name a key.
ERROR: <file> is not a json entry; it moves as a whole file, with no key.
```

So are `ERROR: setting move needs a file.` (no `<file>`), `ERROR: --profile needs a value.` and
`ERROR: --to needs a value.` (the flag last, or followed by another option), and `ERROR: <flag> is repeated.` (`--profile` or
`--to` given twice; `--dry-run` and `--yes` may repeat). The flags go anywhere after the verb. The first two lines are each followed by the hint line, and
every group names itself the same way ([The program](#the-program)): `machine` and `profile` too. An option in the verb's place, or an option after `setting list` other than
`--profile <p>`, is `Unknown option: <arg>`, and a third positional argument, or a word after `setting list`, is
`ERROR: unexpected argument <arg>.`, both exit 2, as everywhere else.

`hold`, `unhold` and `revert` give the same errors in their own words: `ERROR: setting <verb> needs a file.`; for
`revert`, `ERROR: <file> is a json entry; name a key.` and the `gitconfig` twin; for all three, a key on any other
kind is `ERROR: <file> is not a json entry; it is held as a whole file, with no key.` (`unhold`: `released`,
`revert`: `reverted`). `--to` and `--profile` are `Unknown option: <arg>` there; `--dry-run` and `--yes` are
`revert`'s only, and `Unknown option: <arg>` after `hold` and `unhold`.
After `--`, every word is `<file>` or `<key>`, even one starting with `-`.

#### `mksync setting list`

For this machine's record, every setting a layer above the base sets, from the base up:

```text
Settings above the base on wk1-laptop (profile work1):

vscode  settings.json
  editor.fontSize                         all machines: 14  profile work1: 15
  window.zoomLevel                        Linux machines: 1
claude  settings.json
  permissions.allow[]                     all machines: 4 item(s)  profile work1: 2 item(s)
git     .gitconfig.local
  credential "https://github.com".helper  Windows machines: 2 value(s)  profile work1: manager

Other profiles: unknown while the repo is public.
```

- An entry is listed when its OS, profile or machine layer holds a file. A `json` line is a key path that one of
  those layers sets; its cells name each layer that sets it, base first, with the change block's group words
  (`all machines`, `<OS> machines`, `profile <p>`, `this machine`). A value is the sanitized compact JSON: every
  non-empty value of the profile and of the machine record replaced with its placeholder, longest value first, as
  export's sanitize replaces them, then up to 40 characters as it is, longer ones cut to their first 37 and `...`. An array path counts the items each layer holds
  (`<n> item(s)`); a keyed array lists each key inside each item instead, by its keyed path
  ([item keys](#json-item-keys)), as an object would, leaving out the key field itself, which the path names. A layer file that sets nothing (`{}`, as a wider move can leave it) adds no line.
- A `gitconfig` line is a key path (`<section>[ "<subsection>"].<name>`, as a change line names it) that one of those
  layers sets, with a cell per layer that sets it, base first, as for `json`. The value is:
  - one value: the value, sanitized and cut as a `json` value, without JSON quotes (`helper: manager`);
  - more than one: `<n> value(s)`;
  - a bare key: `true`;
  - a `#mksync:remove` marker: `removed`.

  The key path prints with the same values hidden as in a cell, and each control or format character as
  `\u{<hex>}`. `mksync setting move` takes the key as the listing prints it, or as the file writes it; for a git config key, the section and the name match without case (as git reads them), the quoted subsection with it.

  Hiding ignores case, as the [profile-value search](#profile-values) does: a subsection or a cell holding
  `https://GW.example.invalid/` prints `https://<WORK_HOST>/` for the profile value `gw.example.invalid`, the
  placeholder replacing the text as written. Rows are ordered and unique by what they print: two keys that print the
  same once hidden list once (one row, a cell per layer), and a key whose subsection is hidden sorts by its printed
  text, in code-unit order.

  A layer file that sets no key adds no line. A `gitconfig` layer file git can't read lists as one `(whole file)` line,
  as any other kind does, with its `<n> line(s)` cell.

- A `json` line prints its key path hidden and escaped the same way (a key path that holds a profile value prints the
  placeholder; a control character prints `\u{<hex>}`), and a [`"mksync:remove"`](#layers) item for a key prints the
  cell `removed`, as a `#mksync:remove` marker does for a `gitconfig` key. The `mksync:remove` key itself is not listed.

- Any other kind is one `(whole file)` line with a cell per layer that holds the file: `<n> line(s)`, or
  `same as <group>` when its bytes equal a wider layer's. An `import` side file prints under its resolved name.
- Layout: an entry line is the module, two spaces, the entry's `file` without its first folder, as the change block
  prints it. A setting line is two spaces, the key path (or `(whole file)`), two spaces, then its cells, two spaces
  apart, each `<group>: <value>`. Module and key are padded to the widest in the listing. A blank line follows the
  header and comes before the last line.
- Order: the config's entry order, then the printed key path in code-unit order. Nothing above the base: one line `(none)` in
  place of the entries, between the two blank lines.
- No record: header `Settings above the base on this machine:`, the OS layer only.
- `--profile <p>` lists that profile's layer and this machine's OS layer instead of the record's, under the header
  `Settings above the base in profile <p>:`, with no machine layer. A profile this machine doesn't hold is
  `ERROR: unknown profile <p>.`, exit 2.
- While the repo is public the last line is `Other profiles: unknown while the repo is public.`, never "none": this
  machine holds only its own profile ([Public-repo guard](#public-repo-guard)). Once private, `--profile` can name
  every profile in the repo and the line goes.
- Values are never printed, only their placeholders. `list` reads; it never writes or asks. Exit 0.

#### `mksync setting move`

**Source and target.** The source is the narrowest layer that sets the key (or holds the file) on this machine; the
target is `--to`'s layer (`base` is all machines, `os` this OS's machines, `profile` the record's profile, `machine`
this machine). The move follows [Move a change](#move-a-change) word for word, so this machine's merged result is the
same after it as before it:

- A narrower move writes the target and leaves the source as it is.
- A wider move writes the target and removes the key from the source, unless a layer between them sets it; then the
  source keeps it. A move that removes the last key of an object removes the emptied object too.
- A `gitconfig` key moves with every line the source holds for it, as [Move a change](#move-a-change) writes one.
- An array path moves every item the source holds that the target doesn't. A wider move also takes out of the
  source the items the target already holds, which leaves the merged result the same. A narrower move with no item
  to carry prints the "already" line below.
- A `dir` entry's files and `import` side files can't be named yet (design "Open").
- A whole file, or an `import` side file, moves as a whole, under the same rule.
- Because the source is the narrowest layer, no narrower one can override the moved value. Move a change's
  `a layer narrower than <layer> has the file` can't be reached from the command line; it stays in the program as a
  guard, exit 1. `moving <path> to <layer> would change the merged result`, exit 1, is reached for an array path
  when a layer between the source and the target holds items of it: arrays merge in layer order, so the items would
  land on the other side of that layer's.

Lines and codes:

| Case                                           | Prints                                                         | Exit |
| ---------------------------------------------- | -------------------------------------------------------------- | ---- |
| The target is already the source               | `<file> <key> is already in <group>; nothing to move.`         | 0    |
| No layer sets the key or holds the file        | `ERROR: no layer sets <key> in <file>`                         | 1    |
| `--to profile` or `--to machine` and no record | `ERROR: --to <layer> needs a machine record; run mksync setup` | 2    |
| A `gitconfig` layer git can't read             | `ERROR: not valid git config: <repo path>`                     | 1    |

A whole-file move leaves `<key>` out of the first line, and its second line is `ERROR: no layer holds <file>`.

A `gitconfig` `<key>` in the refusal lines and in the "already" line below is the key as the listing prints it (values
hidden, control characters escaped), never as typed: a typed `url "https://gw.example.invalid/".insteadOf` that a
check refuses prints `url "https://<WORK_HOST>/".insteadof`, and the line never holds the value.

**Checks.** Text bound for the base or an OS layer is checked after sanitize, before anything is written or asked:

- The [profile-value search](#profile-values), with its two lines naming the setting instead of a change number:

  ```text
  refused: <module> <file> <key> holds a value of profile <p> (<KEY>) and would reach <group>.
  Leave it in "profile <p>", or put <KEY> in the file instead.
  ```

  The same search runs over the machine record's non-empty values. A hit on one prints, in place of those two lines:

  ```text
  refused: <module> <file> <key> holds a value of this machine (<KEY>) and would reach <group>.
  Leave it in "this machine", or put <KEY> in the file instead.
  ```

  The profile's lines come first, then the machine's.

- A placeholder whose value lives only in this profile: one the [value table](#values-on-a-machine) doesn't name,
  held in `profiles/<p>.json`:
  `refused: <module> <file> <key> holds <KEY>, a value of profile <p>; machines outside it have no value for it.`
  A placeholder the table names (`<YOUR_NAME>`, `<HOME>`) has a value on every machine and passes.
- This machine's home folder as written in the text, raw, JSON-decoded or, for a `gitconfig` entry, as git decodes
  it (a path split by a quote pair, a continued line or a dropped backslash): as it is, with `\` doubled, and on Windows
  also with `/` for `\` and in Git Bash's form (`C:\Users\jdoe` as `/c/Users/jdoe`), ignoring case on Windows and
  macOS. A match counts only when the character after it is absent or not a letter, digit, `.`, `_` or `-`, so home
  `/home/ma` doesn't match `/home/mark/x`: `refused: <module> <file> <key> holds this machine's home folder.` The leak
  scan's `home-path` rule covers only Linux; this check covers every OS.
- The [leak scan](#export-preview) on a temporary copy of the clone with the move applied, as the preview runs it. A
  hit prints the scan's lines, then `refused: the leak scan found the lines above.`

`would reach` names the group in lower case, as the profile-value rule does. A whole-file move names
`<module> <file>`, with no key. The leak scan runs only when the first three checks refuse nothing, and only when the
move writes or removes a file under `dotfiles/`; a scan that can't run prints `ERROR: leak scan could not run; nothing was
committed.`, as the export preview's. Any refusal exits 1 and writes nothing.

**Preview and question.**

```text
Move vscode settings.json editor.fontSize: 15
  from profile work1 to all machines
MODIFIED dotfiles/common/vscode/settings.json
MODIFIED profiles/work1/vscode/settings.json
Move it? [y/N]
```

- The first line is the module, the file as the listing prints it, the key and its sanitized compact value, cut as
  the listing cuts it. A whole file prints `(whole file)` in place of the key and value:
  `Move git .gitconfig.local (whole file)`. The second line names the source and target groups. Under `--yes` the
  preview prints without the question.
- The status lines are the writes, in the export's words and order (`ADDED`, `MODIFIED`, `REMOVED`), with the paths
  the snapshot uses. State files are written with their `.bak`, as every state write is. A removed file takes the
  folders it empties with it, up to `dotfiles/` or the layer's `profiles/<p>` or `machines/<m>` folder, as the
  export's removals do.
- The question is `[y/N]`, as push's PR question, because a move changes what other machines receive. An empty
  answer, `n` or end of input prints `Nothing moved.`, exit 1, as `machine retire`'s decline. After a `y` the
  dirty check below runs again before the writes, since the clone may have changed while the question waited. No terminal and no
  `--yes`: `ERROR: setting move needs a terminal or --yes.`, exit 2.
- `--dry-run` runs the checks (a refusal still exits 1), prints the preview and `Nothing written (--dry-run).`, exit 0. `--yes` writes without asking.
- After the writes: `Moved. mksync push sends it to the other machines.` when a base or OS file changed, else
  `Moved.`: profile and machine layers take effect at once while the repo is public. Exit 0.

**Never a write to `master`.** `setting move` commits nothing and runs no git command beyond reading status. Base
and OS writes stay in the clone's working tree; the next `mksync push` exports (the live file already equals the
merge, so nothing else changes), commits them on its `sync/<os>-…` branch and opens its PR. A file the move would
write in `dotfiles/` that already differs from the clone's `HEAD` stops it before anything is written:
`refused: <path> has changes that aren't sent; run mksync push first.`, exit 1.

#### `mksync setting hold` and `mksync setting unhold`

A hold keeps one setting, or one whole file, this machine's own: it is never sent and never overwritten, and the
diff stops asking about it. It is for a change this machine keeps but won't promote to any layer. `unhold` ends it.

```text
$ mksync setting hold claude/settings.json model
Held claude settings.json model on this machine.
$ mksync setting unhold claude/settings.json model
No longer held: claude settings.json model.
```

- **The hold list** is the record's `held` field ([Machines](#machines)). `hold` and `unhold` write only the record,
  ask nothing and take no `--yes`: each undoes the other. A key is stored as the change block prints it with no value
  hidden (a `gitconfig` section and name in lower case); the subsection, a `json` key and an array path (`[]`, the
  whole array) as written. The key doesn't have to be set anywhere yet: a hold on a key no layer sets keeps this
  machine from getting it. When neither a layer nor the local file sets it, the `Held` line ends
  `on this machine; no layer or local file sets it yet.` instead, so a mistyped key shows.
- **Lines**, on stdout: `Held <module> <file> <key> on this machine.`, `Already held: <module> <file> <key>.`,
  `No longer held: <module> <file> <key>.` and `Not held: <module> <file> <key>.`, the module and file as the listing
  prints them and the key hidden and escaped as the listing hides it; a whole file prints `(whole file)` in place of
  the key. A key hold under a whole-file hold of the same file is `Already held: <module> <file> (whole file).`; a
  whole-file hold keeps the key holds of its file, which apply again after its `unhold`. `unhold` of a key that only
  a whole-file hold covers is `Not held: …`. Each exits 0.
- **A file inside a `dir` entry** (`<dir>/<name inside>`) is held, released and reverted only with its whole
  folder: `ERROR: <file> is inside the dir entry <dir>; name <dir> to hold the whole folder.` (`release`,
  `revert`), on stderr, exit 2.
- **No record**: `ERROR: no machine record here; run mksync setup.` on stderr, exit 1. A record or state file that
  can't be written: `ERROR: could not save the hold list in <file>; nothing was changed.`, exit 1.

**What a hold does.** Every command that reads the layers reads the hold list:

- `json`: as [`localOnlyKeys`](#layers) for this machine, at any depth. Pull, setup and import keep the local file's
  value at a held path, or leave it out when the local file lacks it; a local file that doesn't exist yet takes the
  layers' value. Push, export and preview never send it: every layer keeps what it holds at that path, and a held
  path is no new setting. A held array path keeps the local array whole.
- `gitconfig`: the same for a held key's lines.
- A held whole file, any kind: pull, setup and import never write it and print no status line for it; push, export
  and preview never send it. A held `dir` entry holds every file inside.
- Status, diff, check and preview don't count a held difference: a file whose only differences are held is
  `UNCHANGED`, and a held whole file isn't listed. When any held key or file differs between the local file (in
  its sanitized form) and the merged layers, `mksync status` (after the `Machine` line and any linked-folder lines)
  and `mksync diff` (after its last line, before the closing blank line) print one line, two spaces in, never with
  a value: `<n> setting(s) on hold here differ from the repo (mksync setting list shows the holds)`. A held whole file
  counts once, a held key once; `dir`, `dconf` and `import` holds aren't counted. It changes no exit code: a
  diff whose only differences are held exits 0.
- `mksync setting list` ends with a blank line and the group `Held on this machine:` (before the blank line and the
  `Other profiles` line), one row per hold in the list's order: two spaces, the module (`-` for a file no entry
  names), two spaces, the file as the listing prints it, two spaces, the key hidden and escaped as the listing hides
  it, or `(whole file)`; the module and the file are padded to the widest in the group. No hold: no group. With
  `--profile` the group isn't printed.
- The entry's `localOnlyKeys` still apply to every machine; a hold adds to them on this one.

#### `mksync setting revert`

`revert` takes the repo's value back for one key (or one whole file) on this machine and leaves the rest of the
local file as it is:

```text
$ mksync setting revert vscode/settings.json editor.fontSize
Revert vscode settings.json editor.fontSize: 15 -> 14
UPDATE dotfiles/common/vscode/settings.json
Revert it? [y/N] y
REVERTED vscode settings.json editor.fontSize (backup saved as settings.json.bak)
```

- The new value is the merged layers' for this machine at that key; when no layer sets it, the key is removed. The
  first line is the module, the file and the key as the listing prints them, then the local and the new sanitized
  compact values, cut as the listing cuts them, joined by ` -> ` (`(none)` for a side that doesn't set it). The
  status line is the one a pull's preview prints for the file (`UPDATE <path>` or `CREATE <path>`). A whole file prints `(whole file)` and no values, and
  reverts as `mksync pull --force <path>` does for that one file.
- The question is `[y/N]`; an empty answer, `n` or end of input prints `Nothing reverted.`, exit 1, as `setting
  move`'s. `--dry-run` prints the preview and `Nothing written (--dry-run).`, exit 0. `--yes` writes without asking.
  No terminal and no `--yes`: `ERROR: setting revert needs a terminal or --yes.`, exit 2.
- The write keeps `<file>.bak` first, as every import does (a created file has none, and its `REVERTED` line no
  `(backup saved as …)`), and hydrates placeholders as import does; a value that
  is missing stops it as import stops ([Sanitize and hydrate](#sanitize-and-hydrate)), exit 1.
- A held key, or a key of a held whole file: `ERROR: <module> <file> <key> is on hold here; run mksync setting
  unhold first.`, exit 1. Nothing to change (the local value already equals the new one):
  `Already the repo's: <module> <file> <key>.`, exit 0. A local file that doesn't exist is created whole, as a
  whole-file revert would create it, with every key the layers set: the status line is `CREATE <path>` and the last
  line `REVERTED <module> <file> <key>`. A local file its kind can't read (not valid JSON, or a `gitconfig` git can't
  read): `ERROR: can't read <local path> as <json|gitconfig>.` on stderr, exit 1, nothing written.
- A `json` or `gitconfig` entry named with no key is the usage error `ERROR: <file> is a json entry; name a key.`
  followed by the hint `To take the whole file back: mksync pull --force <local path>` (the entry's `localPath` as
  `sync-config.json` writes it; no period: it is copied).
- `revert` writes only the local file and its `.bak`: no repo file, no record, no git command.

### Settings repo

Planned in the split ([`plan-split-repo.md`](plan-split-repo.md)); designed with the `cli` and `wizard` skills and
approved by the user on 2026-12-21. Built in S2 to S4: until a rule here has its shared case and code, the sections
above describe what the program does. Each rule below gets its shared case before its code.

**Two repos.** The program repo (public) holds the program; it reads no settings from there. A **settings repo**
(private, one per person) holds `sync-config.json`, `dotfiles/`, `packages/`, `profiles/`, `machines/` and the
committed values. In every message, help line and doc for users, "the repo" means the settings repo. The program
finds it as today ([Front door](#front-door)): a config in the working folder or its parents, then `<state>/clone`.

**Built into the program** (decided 2026-12-21, the user's choice A for both):

- the **starter**: an example `sync-config.json` (`schemaVersion` 2, one example entry), a `.gitignore`, and a
  `.github/workflows/leak-scan.yml` that runs the built-in leak scan on each PR;
- the **leak scan** (`scripts/ci/leak-scan.sh` today), which `push` runs from the program rather than from the clone;
- the **Ubuntu bootstrap** (`bootstrap/linux.sh`, with `scripts/ci/check-packages.sh` beside it), which takes the
  settings repo's folder as its argument and reads `packages/linux/` there. Setup offers it on every Ubuntu machine and
  runs it as `bash <temp folder>/linux.sh <settings folder>`; `SYNC_BOOTSTRAP_SCRIPT`, when set, names a script to run
  in its place (the shared cases' stub, as `SYNC_OS_RELEASE` names their os-release). Built in S2 step 3. It stays bash, and its tests keep running it from the source file; one test checks
  the built-in copy equals the source.

Each is updated with the program by `mksync update`, and covered by the release's `SHA256SUMS`.

**Setup with no settings repo.** When neither lookup finds a config, `mksync setup` no longer stops: it asks for the
settings repo first, before its other questions. A machine that already has one is never asked. When `<state>/clone`
names a folder that no longer holds a config, setup stops with the moved-folder line below, exit 1, and never offers
to make a second repo.

| Step | Asks | Hint | Flag | Default | When |
| --- | --- | --- | --- | --- | --- |
| repo | `No settings repo found on this machine.` (or the half-done line, see Rerun) `Make a new private one (from mksync's starter)` or `Use one I already have (clone it)` | `Your settings live in a private GitHub repo that only you can read.` | `--create-repo` or `--clone-repo` | make a new one | no config found, or a half-done setup |
| name | `Name for the new repo` | `Letters, digits, . - and _; it is made private under your GitHub account.` | `--create-repo <name>` | `mksync-settings` | a new one |
| which | `Which repo? (owner/name)` | `The settings repo you made on another machine, e.g. you/mksync-settings.` | `--clone-repo <owner/name>` | none | an existing one |
| folder | `Folder for your settings repo on this machine` | `mksync remembers it; you can run mksync from any folder.` | `--repo-folder <path>` | `~/<name>` (`%USERPROFILE%\<name>` on Windows): the new repo's name, or the cloned repo's; or the half-done folder (see Rerun) | no config found, or a half-done setup |

- **Prompts** (the plain form; the terminal form shows the same choices as a menu). The repo step prints
  `No settings repo found on this machine.` on its own line (in a half-done setup, its line: see Rerun), then asks
  `Your settings repo? 1) make a new private one (from mksync's starter)  2) use one I already have (clone it) [1] `
  (a wrong answer: `Pick 1 or 2.`). Then `Name for the new repo [mksync-settings] `, `Which repo? (owner/name) `
  and `Folder for your settings repo on this machine [~/<name>] ` (`[%USERPROFILE%\<name>]` on Windows, which the
  folder step also takes as the home folder). A bad name is refused as the flag is, without `ERROR: --create-repo:`
  (`<name> isn't a valid repo name (letters, digits, . - and _).`), and the step asks again; an empty which answer gets
  `Type owner/name, e.g. you/mksync-settings.`; a folder that isn't empty gets `<folder> exists and isn't empty.`
  End of input takes the default; at the which step, which has none, it stops with the no-terminal line, exit 2.
  A default taken without asking (end of input, or `--yes` at the folder step) is checked as a typed answer is, and a
  refusal stops instead of asking again: `ERROR: <you>/<name> already exists; pick another name.` (exit 1, as from
  the flag) or `ERROR: <folder> exists and isn't empty; pass --repo-folder <path>.` (exit 2), `<folder>` as the
  prompt shows it. A folder a half-done setup left passes, as a typed one does.
- **Flags.** Each takes a required value: `--create-repo` with no value, or followed by another option, is a usage
  error. A flag answers only its own step: `--repo-folder` alone answers the folder step, and the repo step is still
  asked. `~` at the start of `--repo-folder` is the home folder; a relative path is taken from the working folder.
- **Usage errors, exit 2, before anything else:**
  `ERROR: --create-repo and --clone-repo can't be used together.`;
  `ERROR: --create-repo: <name> isn't a valid repo name (letters, digits, . - and _).`;
  `ERROR: --clone-repo: <value> isn't owner/name.`;
  `ERROR: --repo-folder: <path> exists and isn't empty.` (unless it is a clone of that same repo, or the starter a
  half-done create left: a rerun).
  The first three come from the parser, as a repeated flag (`ERROR: --create-repo is repeated.`) and a missing value
  (`ERROR: --create-repo needs a value.`) do. The folder check runs only when no settings repo is found, after the
  moved-folder stop, and names the folder as it was given. A repo name is 1 to 100 of those characters, and not `.` or
  `..`; `owner/name` is one `/` between an owner (letters, digits and `-`) and a valid name.
- **A machine that already has a settings repo**, given `--create-repo` or `--clone-repo`: exit 1,
  `ERROR: this machine already uses the settings repo at <path>.` (its absolute path), checked before the doctor, and the
  hint `mksync setup uses it; to start
  over with another, move that folder away first.` `--repo-folder` alone is ignored there, as an answer to a step
  that isn't asked. A half-done setup's starter isn't a settings repo (see Rerun).
- **`--yes` never answers the repo step.** It changes GitHub, so it needs its own flag: `mksync setup --yes` with no
  settings repo, and neither `--create-repo` nor `--clone-repo`, stops before anything else, exit 2:
  `ERROR: mksync setup --yes needs --create-repo <name> or --clone-repo <owner/name>; no settings repo was found.`
- **No terminal**, without `--yes`, and no settings repo: setup's no-terminal line names the repo flags first:
  `ERROR: mksync setup needs a terminal, or --create-repo <name> or --clone-repo <owner/name> with --yes.`, exit 2.
- **`gh`.** Only when no config was found, setup checks `gh` in its first section, after the doctor lines and before
  any question, and stops, exit 1:
  `ERROR: mksync needs gh to make or clone your settings repo; install it from https://cli.github.com, then run mksync setup again.`
  or `ERROR: mksync needs gh signed in to make or clone your settings repo; run gh auth login, then mksync setup again.`
  The usage errors and the `--yes` and no-terminal lines above come first: they need no network. With no settings
  repo the doctor prints only the lines that need none: git, brew on macOS, gh, and the leak scan's bash, then its
  verdict.
- **Checked before the review (read only).** At the name step, `gh repo view <you>/<name>`: a repo that exists and
  isn't empty is refused with `<you>/<name> already exists; pick another name.` and the step asks again (from a flag:
  exit 1). At the which step, `gh repo view <owner/name>` and its `sync-config.json`: a repo that can't be read, or
  holds no `sync-config.json`, is refused with `can't read <owner/name> as a settings repo.` (from a flag: exit 1).
- **Back and change.** Back from the name or which step returns to the repo step. Switching between a new and an
  existing repo drops the other's answer. The folder's default follows the name until the user types a folder.
- **Review.** Under `This will:`, a first line in plain words: `make a private GitHub repo <you>/<name> from mksync's
  starter, in <folder>` or `clone <owner/name> into <folder>`. `Same as:` starts with `--create-repo <name>` or
  `--clone-repo <owner/name>`, then `--repo-folder <path>` when it isn't the usual default (`~/<name>`,
  `%USERPROFILE%\<name>` on Windows; a half-done folder suggested at the folder step is shown), then setup's other
  flags. Each value follows the quoting rule of [`Same as:`](#mksync-setup) (`--repo-folder '~/my settings'`); mksync
  reads the quoted `~` itself.
  When the repo step will run, the review's answer defaults to no (`[y/N]`).
- **A temp copy answers the rest** (decided 2026-12-22). After the repo steps, and before any other question, setup
  makes its copy in a temp folder: a new repo's starter, written and committed there (one commit, `Start from
  mksync's starter`, signed as `<you> <<you>@users.noreply.github.com>` when git has no `user.email`), or
  `gh repo clone <owner/name>` of an existing one. Every later question, the diff and the review read that copy.
  Nothing outside the temp folder is written before the review's yes; a no, Ctrl-C or a stop deletes it. The repo
  answers are not in the review's "Change an answer" list, and Back from the profile question doesn't reach them.
- **Running.** `repo` is the first run step, in the `Done: … Not started: …` and `Interrupted during …` lists.
  It moves the temp copy into `<folder>` and prints nothing; for a new repo it then runs
  `gh repo create <name> --private --source <folder> --push` and sets `origin` to `https://github.com/<you>/<name>.git`
  (whatever gh's `git_protocol`; a failed set keeps gh's), or, when `<you>/<name>` exists and is empty, adds it as
  `origin` (`https://github.com/<you>/<name>.git`) and pushes `master` to it (`gh repo create` refuses a name that
  exists). Setup then goes on with that folder as its clone, and records it in `<state>/clone` as soon as this step
  succeeds (GitHub has the repo, or the clone is in its folder), so a rerun after a later failure finds it from any
  folder; a step that fails records nothing, and the rerun finds the folder through the folder step. A failed step prints its `ERROR:` line (`ERROR: gh couldn't make <name> on GitHub: <gh's first line>`, `ERROR:
  git couldn't push to <you>/<name>.`); when the repo step or a later one fails after the folder holds the repo,
  setup adds `Run mksync setup again; it will use <folder>.` (its absolute path) after its `Done:` line.
- **Rerun.** Setup with the same answers finishes a half-done one. The folder step (and `--repo-folder`) takes a
  folder that isn't empty when it holds the starter a half-done create left (a git repo whose only commit is `Start
  from mksync's starter`, with no `origin` or one at `https://github.com/<you>/<name>.git`) or a clone of the same
  repo (its `origin` is `https://github.com/<owner/name>.git`). Setup then asks against that folder, with no temp copy,
  and the repo step only makes the new repo on GitHub (or, for a clone, does nothing); a starter folder that already
  has its `origin` only gets the push. Setup finishes it too when the lookup finds such a starter, as the working
  folder (or one of its parents) or through `<state>/clone` (which a pull or push run there writes): a starter whose
  only commit is `Start from mksync's starter` and that was never pushed (no `origin/master`) is a half-done setup, not
  a settings repo. Setup then runs as with no settings repo, except that `No settings repo found on this machine.`
  becomes `Setup didn't finish in <folder>; answer as before to finish it.` (its absolute path), and the folder step
  suggests that folder (`--yes` takes it) when setup can finish it for the repo chosen; otherwise it suggests the
  usual default. When `<state>/clone` names another folder that still holds a settings repo (not a half-done
  starter itself), setup in the half-done one stops, exit 1, with or without a repo flag:
  `ERROR: this machine already uses the settings repo at <repo>.` then
  `<folder> holds a setup that didn't finish; run mksync setup from another folder to use <repo>, or delete <folder>.`
  (both absolute paths). A starter that was pushed is a settings repo.
- **The owner's GitHub login** (moved from the installers in S4, decided 2026-12-22). The owner is the `<owner>` of
  `--clone-repo <owner/name>` (or the which step), `<you>` for a new repo, and otherwise the owner in the settings
  repo's `origin` as configured (`git config --get remote.origin.url`, `https://github.com/`, `ssh://git@github.com/`
  or `git@github.com:`). It must match `^[A-Za-z0-9-]{1,39}$`, and `gh auth token --hostname github.com --user <owner>`
  must print a token (discarded, never printed; asked once per run). When both hold:
  - the which step's checks and the clone (`gh repo view`, `gh api`, `gh repo clone`) run with `GH_TOKEN` set to that
    token, in that child's environment only, so a machine whose active `gh` account is someone else's still reads
    the owner's private repo; otherwise they run as `gh`'s active account, as before;
  - when the settings repo's git reaches github.com over HTTPS, the summary's `This will:` lists
    `make git sign in to github.com as <owner> for the settings repo`, and after a yes the `login` run step, after
    `record`, writes into the settings repo's `.git/config` only
    `credential.https://github.com.helper` as the empty value and then
    `!f() { test $1 = get || return 0; t=$(gh auth token --hostname github.com --user <owner>) && test -n $t && echo username=<owner> && echo password=$t; }; f`
    (no double quotes, which PowerShell 5.1 strips), and prints `  Git signs in to github.com as <owner> in <folder>`.
    A rerun keeps exactly those two values. A failing write prints
    `WARNING: could not write the GitHub login to <file>: <reason>.` on stderr, where `<file>` is the folder's
    `.git/config` with the OS's separators and `<reason>` is git's first stderr line (`no answer` when it has none),
    unsets the key again when the second value failed after the empty one, and the step still succeeds.

  Over HTTPS means the `origin` the settings repo has before the summary (the temp clone's, for `--clone-repo`, as
  `gh repo clone` set it from gh's `git_protocol`) starts `https://github.com/` (a `user@` before the host allowed),
  or a new repo's, which has no origin yet and gets `https://github.com/<you>/<name>.git` either way (Running). An SSH origin has no `login`
  step: SSH keys decide who signs in. Any other case writes and prints nothing, and the run has no `login` step. So `pull` and `push` sign in as the owner
  while the active `gh` account stays the work one.
- **The lookup error** for every other command becomes, exit 1 as today:
  `ERROR: mksync can't find your settings repo. Run mksync setup to make or clone one.` The moved-folder line
  becomes `ERROR: your settings repo is no longer at <path>. Go to its new folder and run mksync pull once there;
  mksync remembers it.` Approved by the user on 2026-12-21 (CLI-10 of the S1 audit); its callers
  (`src/adapters/clone.ts`, the `front-clone-*` cases, `docs/daily-workflow.md`) change with the code in S3.
- Top-level help's description line becomes `Keeps this machine's settings in step with your settings repo.`

**`mksync bootstrap [--dry-run]`** (a new command, under "Set up and look after": `bootstrap     install the apps
and packages the repo lists (Ubuntu only)`): runs the built-in bootstrap's package steps on the settings repo's
`packages/linux/`. It installs packages only: the settings files stay with `mksync pull`, and the import, links and
preview steps run only under `setup --bootstrap`. It needs no machine record, so it can run before setup.
`--dry-run` runs every check and installs nothing, as the script's own `--dry-run` does. It asks nothing itself;
`sudo` asks for its password, and with no terminal `sudo` fails and the script stops with its `ERROR:` line. On any
other OS, or a Linux whose os-release `ID` isn't `ubuntu`: `ERROR: bootstrap is Ubuntu only.`, exit 1, before the repo
lookup (a usage error comes first, exit 2). Then the repo lookup, whose error is the usual one. It runs the script as
`bash <temp folder>/linux.sh <settings folder> --packages-only [--dry-run]`, with the terminal, and ends with the
script's exit code, as `setup --bootstrap` does: 130 on Ctrl-C, which reaches the script, not mksync. The script's
`--packages-only` runs the package steps (apt sources, apt, debs, snaps, fonts, extensions, node, npm, pipx, tools,
vscode) and skips import, links, plugins and preview. Top-level help's `130 cancelled (setup)` becomes
`130 cancelled (setup, bootstrap)`. Under `--packages-only` the script's summary (`<n> installed, <n> already there,
<n> skipped.` and its failed steps) has no `Next:` line. When the script exits 2, stdin isn't a terminal and
`--dry-run` wasn't given (sudo had no terminal to ask in), mksync adds
`Run mksync bootstrap from a terminal so sudo can ask for its password.` on stderr after the script's lines, still
exit 2; it never checks for a terminal before the script, since a cached sudo ticket needs none. Under
`setup --bootstrap`, a run with no desktop session ends with `Run mksync pull from a terminal on the desktop to
finish.`, since only the import and preview were skipped. Built in S2 step 4.

**`doctor`** gains two lines after `repo clone with origin`: `OK settings repo is
private` (`WARN the settings repo is public; anyone can read it` when `gh repo view <owner/name> --json visibility`
says `PUBLIC`; the OK line only when it says `PRIVATE`), read from `origin` as configured (before git's `insteadOf`);
no line when `origin` isn't a github.com repo, `gh` can't tell (missing, signed out, an error) or it says anything
else (an organization's `INTERNAL` repo). Then `OK leak-scan check is current` (`WARN the repo's
leak-scan check is older than this mksync's; mksync push updates it` when the settings repo's
`.github/workflows/leak-scan.yml` differs from the one this mksync makes); no line when the repo has no such file.
Neither changes the exit code. Setup's doctor block prints only the leak-scan line: setup reads the visibility for its
own guard, so the block adds no `gh` call. Built in S3 step 7.

**`push` refreshes the leak-scan check** (decided 2026-12-22). When the settings repo has
`.github/workflows/leak-scan.yml` and it differs from the one this mksync makes, push writes this mksync's copy after its export (a push of named
paths doesn't), prints `UPDATED .github/workflows/leak-scan.yml  (this mksync's leak-scan check)`, and commits and
sends it with the other changes in the same pull request; a declined push puts the old file back, as it does the
other files. Like them, the clone's `master` gets the new copy when the pull request is merged and pulled, so doctor
warns until then. A repo with no such file is left
alone: push never adds a workflow. `mksync preview` prints the same `UPDATED` line first and writes nothing; its diff
still covers `dotfiles/` and `sync-config.json` only. Built in S3 step 7.

**Config versions.** The program reads `schemaVersion` 2 today ([Config](#config)). From the first version above 2,
the program reads that version and the one before it, and `mksync config migrate` (designed with that version)
rewrites an older config through a pull request. Until then there is no `config` command.

### Install

The installers install the program from the latest GitHub release ([design, "Release and update"](design-layers.md#release-and-update)). A release holds four programs,
`mksync-linux-x64`, `mksync-linux-arm64`, `mksync-darwin-arm64` and `mksync-windows-x64.exe`, and `SHA256SUMS`. The
installer picks the one for this OS and CPU and checks its SHA256 against `SHA256SUMS`, the only check. Nothing is
written to the bin folder before it passes. Its errors, each exit 1:

```text
ERROR: no mksync program for <os> <arch>.
ERROR: could not find the latest release at <base>.
ERROR: could not download <url>.
ERROR: <asset>: checksum does not match SHA256SUMS.
```

A latest link that names no `v<x.y.z>` tag (GitHub's `/releases` page while no release exists) is `could not find the
latest release`.

They clone nothing, except with `--runtime` (below): setup makes or clones the settings repo
([Settings repo](#settings-repo)). The program repo is public, so the downloads are plain HTTPS and need no sign-in
(decided in S4, 2026-12-22); `SHA256SUMS` stays the only check.

**`gh` as the owner.** Every `gh` call the program makes (`pr create`, `release view`, `release download`, `repo view`)
runs with `GH_TOKEN` set, in that child's environment only, to `gh auth token --hostname github.com --user <owner>`'s answer for the clone's
origin owner (`makubexD` for the release), asked once per run. No valid owner name or no answer: `gh` runs as its
active account, as before. `gh pr create` also gets `--repo github.com/<owner>/<repo>` when the clone's configured
origin is a `github.com` repo. The active account is never switched.

The run-from-clone fallback, for a machine that blocks the program: `--runtime bun|node` (`SYNCSETTINGS_RUNTIME` on
Windows) clones the program repo (or fast-forwards an existing clone) and puts the clone's launcher on `PATH` instead
of the download ([The program](#the-program)).

Both installers run `mksync setup` in the folder they were started from, so a settings repo there (or found through
`<state>/clone`) is used and, anywhere else, setup asks for one ([Settings repo](#settings-repo)). Setup's two
no-terminal lines, `ERROR: setup needs a terminal or --yes.` and
`ERROR: mksync setup needs a terminal, or --create-repo <name> or --clone-repo <owner/name> with --yes.`, are both
the no-terminal stop below.

`install.sh`, run as `curl -fsSL https://raw.githubusercontent.com/makubexD/SyncSettings/master/install.sh | bash`
(flags after `bash -s --`):

- Linux and macOS ([macOS](#macos) has its own rules). In Git Bash, MSYS or Cygwin on Windows (`uname -s` is
  `MINGW*`, `MSYS*` or `CYGWIN*`) it hands off: it downloads `install.ps1` from the same place (with
  `SYNCSETTINGS_PS1_URL` as the override) into a temp file, prints `  Windows: running the PowerShell installer.`,
  and runs `powershell.exe -NoProfile -ExecutionPolicy Bypass -File <file>` (the path through `cygpath -w`) with
  answers from the terminal; `--yes`, `--no-setup` and `--runtime <r>` become `SYNCSETTINGS_YES=1`,
  `SYNCSETTINGS_NO_SETUP=1` and `SYNCSETTINGS_RUNTIME=<r>` in its environment, and the installer ends with its exit
  code. No `powershell.exe` stops it with `ERROR: on Windows, run the PowerShell installer from the README.`, and a
  failed download with `ERROR: could not download <url>.`, each exit 1. Other systems stop with a message, exit 1.
- Missing `git`, `jq` or `cmp`: offers `sudo apt-get install` where `apt-get` exists. Otherwise it names the packages
  and exits 1. Unlike the `[Y/n]` rule below, end of input at this question is no: nobody is there to answer, so it
  installs nothing and exits 1.
- With `--runtime`, clones the program repo, or fast-forwards an existing clone. A folder that isn't a clone, or a
  clone with no `mksync` launcher, stops it without touching it.
- Installs the program as `$SYNCSETTINGS_BIN/mksync` (a temp file and a rename, mode 0755), or with
  `--runtime bun|node` links the clone's `mksync` launcher there. An existing `mksync` that is neither a link into
  `$SYNCSETTINGS_DIR` nor the same bytes stops it with `ERROR: <bin>/mksync already exists; remove it and run this
  again.`, exit 1; the same bytes are left as they are. Prints the `PATH` line if needed, then runs `mksync setup`
  (`--yes` passed on) unless `--no-setup`, and ends with `  Installed. Run mksync any time.`
- Removes `~/.local/bin/sync` when it is a symlink into `$SYNCSETTINGS_DIR`, a left-over of installers from before
  v1.0.0, and prints `removed the old sync link`; anything else at that path is left alone
  ([cut-over decision 9](archive/plan-single-engine-9-cutover.md)).
- `usage: install.sh [--yes] [--no-setup] [--runtime bun|node]` on stderr, exit 1, for any other argument.
- The script is functions with `main "$@"` as its last line, so a cut-off download runs nothing.
- Answers come from the terminal (`/dev/tty`) when stdin is the piped script. With no terminal at all (CI, cron) and
  no `--yes`, setup stops at its first question with the [no-terminal rule](#no-terminal); the installer then prints
  `  Setup needs a terminal. Run mksync setup when ready.` and exits 0, since the program is installed. It tells that
  stop apart by setup's error: when the answers source is not a terminal, setup's stderr is kept and printed after it
  ends, and only exit 2 with one of setup's two no-terminal lines gets the hint. Any other failed setup (a bad
  machine name, `--yes` with no settings repo and no repo flag) ends the installer with setup's exit code.

| Variable                          | Default                                                                 |
| --------------------------------- | ----------------------------------------------------------------------- |
| `SYNCSETTINGS_REPO_URL` (`--runtime`) | `https://github.com/makubexD/SyncSettings.git`                      |
| `SYNCSETTINGS_DIR` (`--runtime`)  | `$HOME/SyncSettings`                                                    |
| `SYNCSETTINGS_REF` (`--runtime`)  | `master`                                                                |
| `SYNCSETTINGS_BIN`                | `$HOME/.local/bin`                                                      |
| `SYNCSETTINGS_RELEASE_URL`        | `https://github.com/makubexD/SyncSettings/releases`                     |
| `SYNCSETTINGS_PS1_URL` (Git Bash) | `https://raw.githubusercontent.com/makubexD/SyncSettings/master/install.ps1` |
| `SYNCSETTINGS_TTY`                | stdin if it's a terminal, else `/dev/tty` if readable, else `/dev/null` |
| `SYNC_ARCH`                       | `uname -m`                                                              |
| `SYNC_OS_RELEASE` (status, setup, bootstrap) | `/etc/os-release` |
| `SYNC_BOOTSTRAP_SCRIPT` (setup, bootstrap) | the program's built-in bootstrap; the shared cases name a stub here      |

`install.ps1`, run as
`powershell -NoProfile -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/makubexD/SyncSettings/master/install.ps1 | iex"`,
the same line in PowerShell 5.1 or 7, cmd and Git Bash (in PowerShell, `irm … | iex` alone works too):

- Windows only; elsewhere it points to the bash installer, exit 1. It needs PowerShell 5.1. Errors are thrown and caught
  at the top, so `iex` never closes the user's window.
- Missing `git` (required) or `gh` (for setup's settings repo and for push): offers `winget install --id Git.Git` /
  `GitHub.cli` where `winget` exists, then reloads `Path` for the session. Git still missing stops it; gh missing is a
  warning.
- With `SYNCSETTINGS_RUNTIME`, clones the program repo, or fast-forwards an existing clone. A folder that isn't a
  clone, or a clone with no `mksync.cmd`, stops it without touching it.
- Installs the program as `mksync.exe` in the bin folder (a temp file and a move). With `SYNCSETTINGS_RUNTIME=bun|node`
  it writes two launchers there instead: `mksync.cmd`, marked `rem SyncSettings launcher` on its second line, which
  calls the clone's `mksync.cmd`; and `mksync` (no extension, ASCII, LF), marked `# SyncSettings launcher` on its
  second line, which Git Bash runs as `exec "<clone>/mksync" "$@"` with the clone path in forward slashes. A
  `mksync.exe` with other bytes, or a `mksync.cmd` or `mksync` without its marker, stops it with
  `ERROR: <path> already exists; remove it and run this again.`; installing the program removes its own `mksync.cmd`
  and `mksync`. It also removes the old default launcher, `%LOCALAPPDATA%\SyncSettings\bin\mksync.cmd`, when it is
  ours.
- Adds the bin folder to the user `Path` if missing (new windows pick it up), then runs `mksync setup` in the current
  folder unless `SYNCSETTINGS_NO_SETUP=1`, on the console itself (`Start-Process -NoNewWindow -Wait`, no pipe, UTF-8
  output), so setup sees a terminal and asks with its terminal layout; a cancelled setup (exit 130) ends it with
  `  Setup was cancelled. Run mksync setup when ready.`, exit 130; a setup that stops with the
  [no-terminal rule](#no-terminal) (stdin redirected, so setup's stderr is kept and printed after it ends; exit 2 with
  one of setup's two no-terminal lines) ends it with `  Setup needs a terminal. Run mksync setup when ready.`, exit 0;
  and any other failed setup stops it with `ERROR: setup failed; run mksync setup to see why.`
- The script is one function called on its last line, so a cut-off download runs nothing. It takes no parameters, since
  `iex` can't pass any; settings come from the environment. Run as a file (`-File`, as `install.sh` hands off), it
  exits with the installer's code.

| Variable                   | Default                                             |
| -------------------------- | --------------------------------------------------- |
| `SYNCSETTINGS_REPO_URL` (runtime) | `https://github.com/makubexD/SyncSettings.git` |
| `SYNCSETTINGS_DIR` (runtime) | `%USERPROFILE%\SyncSettings`                      |
| `SYNCSETTINGS_REF` (runtime) | `master`                                          |
| `SYNCSETTINGS_BIN`         | `%LOCALAPPDATA%\mksync`                             |
| `SYNCSETTINGS_YES`         | unset; `1` answers the `[Y/n]` questions            |
| `SYNCSETTINGS_NO_SETUP`    | unset; `1` skips `mksync setup`                     |
| `SYNCSETTINGS_RELEASE_URL` | `https://github.com/makubexD/SyncSettings/releases` |
| `SYNCSETTINGS_RUNTIME`     | unset; `bun` or `node` installs the launcher        |
| `SYNC_ARCH`                | `PROCESSOR_ARCHITECTURE`                            |
| `SYNC_OS_NAME` (status)    | the Windows caption                                 |

### Update

`mksync update` replaces the installed program with the latest release
([design, "Decided in phase 9"](design-layers.md#decided-in-phase-9), decision 5). It reads the latest tag at
`MKSYNC_RELEASE_URL` (default `https://github.com/makubexD/SyncSettings/releases`) and compares it with its own
version (`mksync --version`). With `MKSYNC_RELEASE_URL` unset or empty and `gh auth status` succeeding, the tag and
the files come through `gh release view` and `gh release download` (the installers download over HTTPS only); a
failing `gh` call gives the same error line, with `gh`'s first stderr line as the reason:

- Not newer: `mksync <version> is up to date.`, exit 0, nothing downloaded but the tag.
- Newer: it downloads `SHA256SUMS` and the program for this OS and CPU, checks the SHA256, writes it next to itself
  as `<program>.new`, and renames it over itself: `mksync updated: <old> -> <new>.` and
  `What's new: <release page>/tag/<new>`, exit 0. The release page is `MKSYNC_RELEASE_URL` (or its default) without
  a trailing `/`. On Windows the running program first moves to
  `mksync.old.exe`, and every start of the program deletes a leftover `mksync.old.exe` next to it.
- Any failure changes nothing, exit 1:

  ```text
  ERROR: no mksync release for <platform>-<arch>.
  ERROR: cannot get the mksync release: <reason>.
  ERROR: SHA256SUMS: <reason>.
  ERROR: <asset>: checksum does not match SHA256SUMS; nothing changed.
  ERROR: cannot replace <program>: <reason>; nothing changed.
  ```

- **Progress.** When stderr is a terminal, each step prints one line on stderr as it ends, with its time in seconds
  to one decimal: `  Latest release: <tag> (<t>s)`, then, when newer, `  Downloading <asset>...` as the download
  starts and `  Downloaded <asset>, <MB> MB (<t>s)` (MB is
  bytes / 1,000,000 to one decimal), `  Checksum OK (<t>s)` and `  Replaced <program> (<t>s)`. A failing step prints no
  line of its own, only its error. Not at a terminal nothing extra prints.
- Run through the clone's launcher, or by any runtime running the source (a program not named `mksync` or
  `mksync.exe`, so `bun src/main.ts update` never overwrites `bun`), it refuses with
  `ERROR: mksync runs from the clone here; update it with git pull.`, exit 2.

## The program

`mksync` is one TypeScript engine compiled to one program per OS (`mksync.exe` on Windows)
([design](design-layers.md)). The installers put it on `PATH` ([Install](#install)).

On Windows the program starts only `.exe` and `.com` commands, never through cmd.exe, whose quoting can't carry free
text such as a PR body safely. A tool that is only a `.cmd` or `.bat` (a `gh.cmd` on `PATH`, or `GH` naming one) counts
as missing and gets that command's "not found" error.

Every command the program starts by name (`git`, `gh`, `bash`, …) is found on `PATH` only, never in the working folder
or the repo, so a `git.exe` committed to the repo never runs. Empty and relative `PATH` folders are skipped, on every
OS; on Windows one pair of double quotes around a folder (`"C:\Program Files\Git\cmd"`) is dropped first, as Windows
does, and an exact `PATH` key wins over another spelling such as `Path`. A command not on `PATH` gets its "not found"
error, as a missing one does, and so does every command when the environment has no `PATH` at all (exit 127, never the
working folder); a name holding a path separator (`GH` naming a file) runs as given.

The clone can also run the program from its source, with no build and no `npm install`: `mksync` (sh) and `mksync.cmd`
at the repo root run `bun src/main.ts` or `node src/main.ts` with the arguments
([design, "Decided in phase 9"](design-layers.md#decided-in-phase-9), decisions 1 and 2). `MKSYNC_RUNTIME=bun|node`
picks the runtime; unset, the first installed of Bun, then Node. Node must be 22.18 or newer, the first that runs
TypeScript without a flag. The launchers set `MKSYNC_LAUNCHER=1`, which is how `mksync update` knows to refuse. Their
errors, each exit 2:

```text
ERROR: MKSYNC_RUNTIME must be bun or node.
ERROR: mksync needs Bun or Node 22.18 or newer to run from the clone.
```

Besides the [front door](#front-door)'s commands, it has the lower-level verbs they run. The shared cases drive these
directly; they run and answer `--help`, but stay off the top-level help
([design, "Decided in phase 9"](design-layers.md#decided-in-phase-9), decision 12):

| Command                                                            | Does                                                                               |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `mksync export [--only <path>…] [--yes]`                           | the export ([Flow](#flow)); `--yes` answers [New settings](#new-settings)          |
| `mksync export --preview`, `mksync export --diff [--only <path>…]` | `mksync preview` ([Export preview](#export-preview)) and the [Diff](#diff)         |
| `mksync import [--force] [--reset-values] [--only <path>…]`        | the import ([Sanitize and hydrate](#sanitize-and-hydrate) for `--reset-values`)    |
| `mksync import --check [--only <path>…]`                           | `mksync check` ([Import check](#import-check))                                     |
| `mksync commit [-m <msg>] [--partial]`                             | [Checks before pushing](#checks-before-pushing), the branch and PR, the sync point |
| `mksync statusline`                                                | [Statusline](#statusline)                                                          |
| `mksync --version`                                                 | prints `mksync <version>`, exit 0                                                  |

- Exit codes, status words, labels, notes and `ERROR:` lines are this contract's. Where they differ between systems,
  [Known differences](#known-differences) says so.
- An unknown option prints `Unknown option: <arg>` on stderr and exits 2, as do clashing flags and a repeated option
  that takes a value (setup's `--value`, `--linked-folder` and `--value-layer` may repeat)
  ([design, "Decided in phase 9"](design-layers.md#decided-in-phase-9), decision 7). A flag that takes no value
  (`--yes`, `--force`, `--dry-run`, `--bootstrap`, …) may be given twice in any command and counts once. `Unknown option:` gets no hint
  line. `--version` prints `mksync <version>`, exit 0, also after a command (`mksync pull --version`) when the
  rest of the line is valid; otherwise the line's own error, so `mksync foo --version` is still an unknown command.
  `--help` wins when both are given. As an option's value (`-m --version`, `--reach --version`) it is that value, not
  the option; `mksync --version` with an argument after it is a usage error, exit 2,
  as that argument would be after a command that takes none. Every `ERROR:` line `mksync` prints ends with a period, except one that ends in something to copy, where the
  period would be copied too: a path or file name (a last word holding `/`, `\`, `.` or `=`), or a command (a last
  clause, after the final `: ` or `; `, starting with `run`, `mksync`, `git` or `gh`). A line ending in `:` introduces
  the lines below it and keeps it. A word a command doesn't take where an argument would go (a second name, a word after a command that takes
  none) is `ERROR: unexpected argument <arg>.` on stderr, exit 2, also with no hint line. Run with no command, it is `mksync status`:
  the same output and exit. `--help` and `-h` print help, exit 0 ([Help](#help)).
- An option that takes a value also takes it joined by `=`: `--profile=work-1` is `--profile work-1`, and
  `--message=` gives an empty message. Only those options split: `--yes=1` is `Unknown option: --yes=1`. `-m` takes
  its value as the next argument only. The argument after `-m` or `--message` is the message as typed, even one that
  starts with `-` or holds `=`; for any other value option a value starting with `-`, joined or not, counts as
  missing. A value option with nothing after it is `ERROR: <option> needs a value.`, exit 2 (the export's `--only` says
  `needs a path`, and push's `-m` has its own line below).
- `--` ends the options of `pull`, `push`, `diff` and `check`: every argument after it is a path, even one starting
  with `-`. Any other command takes `--` as `Unknown option: --`.
- An unknown command, a first word that is no command and doesn't start with `-`, prints on stderr, exit 2:

  ```text
  ERROR: unknown command <word>.
  Run mksync --help for the list of commands.
  ```

  A first word starting with `-` other than `--help`, `-h` and `--version` is `Unknown option: <arg>`, exit 2.

- A group verb that is missing or unknown names the group, on stderr, exit 2, each followed by
  `Run mksync <group> --help for its commands.`:

  ```text
  ERROR: machine needs list, show or retire.
  ERROR: unknown machine command <verb>.
  ERROR: profile needs list, show, set, compare or retire.
  ERROR: unknown profile command <verb>.
  ERROR: setting needs list, move, hold, unhold or revert.
  ERROR: unknown setting command <verb>.
  ```

  An option in the verb's place stays `Unknown option: <arg>`.

- Every error line that echoes a typed argument (`<arg>`, `<word>`, `<verb>`, a name, profile, path, key, placeholder
  or ref given on the command line, and the name and path in `ERROR: profile <name> not found: <path>`) shows each
  control or format character as `\u{<hex>}`, lowercase, no padding: C0 and C1 controls, the soft hyphen, the Arabic letter mark, bidi marks, overrides and isolates, zero-width and invisible characters, line and paragraph separators, the deprecated format controls (U+206A to U+206F), the BOM and the tag characters (U+E0000 to U+E007F). So `mksync status $'--x\e[2J'` prints
  `Unknown option: --x\u{1b}[2J` and `mksync setup --value $'K\e[2J='` prints `ERROR: --value <K\u{1b}[2J>: empty
value.`; neither can clear the screen. Everything else prints as typed. A value, a typed answer and a suggestion
  holding a character of the same class are refused, as their sections say.

- It reads the config as [Config](#config) says, `.user-values.json` next to it, and the state folder
  ([Sync point](#sync-point)).
- Flag errors, each a usage error, exit 2, before anything runs: `ERROR: --only needs a path.`,
  `ERROR: --diff cannot be combined with --preview or --yes.`, `ERROR: --check cannot be combined with
--reset-values.`, `ERROR: --preview and --yes can't be used together.`, and for a `-m` with nothing after it
  `ERROR: -m needs a value.` (`push` and `commit`); push's `--message` with nothing after it is
  `ERROR: --message needs a value.` `--preview` with `--reset-values` is
  `Unknown option: --reset-values`, exit 2. `--preview` with `--only` is the export's own refusal, exit 1
  ([Picking files](#picking-files)).

#### Help

`--help` and `-h` work at every level ([design, "Open"](design-layers.md#open) keeps a `mksync help <command>` verb
and "did you mean" suggestions for later):

- **When.** An argument that is exactly `--help` or `-h`, anywhere on the line, prints help on stdout and exits 0. It
  reads no repo, record, config or network and runs nothing, whatever else is on the line: `mksync push --yes --help`
  pushes nothing. Help wins over every other parse rule, including a flag that takes a value: `mksync push -m --help`
  prints push's help, since no message is exactly `--help` or `-h`.
- **Topic.** The command words before the first argument that isn't one: `mksync --help` (the top level),
  `mksync pull --help` and `mksync pull dotfiles/x --help` (pull), `mksync setting --help` (the group),
  `mksync setting move vscode/settings.json --help` (the verb). An unknown command or group verb with `--help` is
  still its error below, exit 2: there is no help to show for it. The lower-level verbs (`export`, `import`,
  `commit`) answer `--help` with their own text but stay off the top-level list.
- **Format.** Every text fits in 80 columns and ends with one newline; line endings follow every other stdout text.
  The program holds each text once (`src/cli/help.ts`), and a unit test holds it to the blocks below byte for byte. A
  command's text is its usage line (wrapped at a space, the next line indented under the first argument), one or two
  sentences, `Arguments:` and `Options:` with each default and allowed value, and its exit codes from the
  [front door](#front-door)'s table. A group's text lists its verbs.

The top level (`mksync --help`, `mksync -h`):

```text
usage: mksync <command> [<args>]

Keeps this machine's settings in step with your settings repo.

Every day:
  status        where this machine stands, and the next command
  pull          take the repo's changes onto this machine
  push          send this machine's changes as a pull request
  diff          which side changed each file since the last sync
  check         what a pull would change; writes nothing
  preview       what a push would send; writes nothing

Set up and look after:
  setup         first run: the machine record, its values, the first sync
  bootstrap     install the apps and packages the repo lists (Ubuntu only)
  doctor        check what mksync needs
  update        replace mksync with the newest release
  machine       list, show or retire machine records
  profile       list, show, change, compare or retire profiles
  setting       list, move, hold, unhold or revert settings
  statusline    print Claude Code's status line

Options:
  -h, --help    show this help; mksync <command> --help shows a command's
  --version     print mksync's version

Exit codes: 0 done, 1 failed, 2 usage error, 3 changes found (check, diff),
130 cancelled (setup, bootstrap).
Saying no exits 0 for pull, push and setup, 1 for retire, setting move and
setting revert.
A question with no terminal and no answer piped in exits 2; use --yes.
```

`mksync status --help`:

```text
usage: mksync status

Shows the OS, the repo, origin, what isn't sent, this machine's state and the
next command. mksync with no command runs it. Writes nothing.

Exits 0, or 2 on a usage error.
```

`mksync doctor --help`:

```text
usage: mksync doctor

Checks what mksync needs, one OK, WARN or MISSING line each, with the command
that installs what is missing. Writes nothing.

Exits 0, 1 with a MISSING line, or 2 on a usage error.
```

`mksync pull --help`:

```text
usage: mksync pull [--yes] [--force] [--] [<path>...]

Takes the repo's changes: fast-forwards the clone, shows what would change,
asks, then applies it (each changed file keeps a .bak).

Arguments:
  <path>...     only these repo paths; the pull then records no sync point

Options:
  --yes         apply without asking; refuses a pull with no sync point
  --force       skip the check for files changed here; asks [y/N]

Examples:
  mksync pull
  mksync pull dotfiles/common/git/.gitconfig

Exits 0 when done or declined, 1 on an error, 2 on a usage error.
```

`mksync push --help`:

```text
usage: mksync push [--yes] [--force] [-m <msg>] [--] [<path>...]

Sends this machine's changes: exports them into the clone, shows them, asks,
then opens a pull request from a sync/ branch. Never pushes to master.

Arguments:
  <path>...            only these repo paths; the push then records no sync
                       point

Options:
  --yes                answer every question with its suggestion
  --force              also send files that changed on both sides
  -m, --message <msg>  the commit message (default: one made from the
                       changes)

Examples:
  mksync push
  mksync push -m 'git aliases' dotfiles/common/git/.gitconfig

Exits 0 when done or declined, 1 on an error, 2 on a usage error.
```

`mksync diff --help`:

```text
usage: mksync diff [--] [<path>...]

Shows what differs between this machine and the repo, grouped by which side
changed it, with the changed lines and the commands that apply. Writes
nothing.

Arguments:
  <path>...     only these files: a path on this machine (~/.gitconfig) or a
                dotfiles/ path

Exits 0 when nothing differs, 3 when something does, 1 on an error, 2 on a
usage error.
```

`mksync check --help`:

```text
usage: mksync check [--] [<path>...]

Shows what a pull would change on this machine. Writes nothing.

Arguments:
  <path>...     only these repo paths

Exits 0 when nothing would change, 3 when something would, 1 on an error, 2 on
a usage error.
```

`mksync preview --help`:

```text
usage: mksync preview

Shows what a push would send, and runs the leak scan on it. Writes nothing.

Exits 0, 1 on an error, or 2 on a usage error.
```

`mksync setup --help`:

```text
usage: mksync setup [--create-repo <name> | --clone-repo <owner/name>]
                    [--repo-folder <path>]
                    [--name <machine>] [--profile <name>] [--replace <machine>]
                    [--label <text>] [--reach all|profile] [--alias <name>]
                    [--claude none|claude|claude-deepseek]
                    [--mode push|pull-only] [--existing backup|keep|stop]
                    [--bootstrap | --no-bootstrap]
                    [--linked-folder PATH=WHERE]... [--value-layer KEY=WHERE]...
                    [--value KEY=VALUE]... [--yes]

First run: scans this machine, asks what it is for, shows a summary, and only
after a yes writes the machine record and its values and takes the first sync.
With no settings repo on this machine, it first makes or clones one. Each flag
answers one question.

Options:
  --create-repo <name>
                       make a new private settings repo from mksync's starter
                       (asked with no flag: mksync-settings)
  --clone-repo <owner/name>
                       use a settings repo you already have
  --repo-folder <path>
                       where the settings repo goes on this machine (default:
                       ~/<name>)
  --name <machine>     this machine's name (default: the hostname up to its
                       first dot)
  --profile <name>     the profile: personal, or a work profile
  --replace <machine>  take over an old machine's record
  --label <text>       a new profile's label, to find it in lists
  --reach <where>      where a new profile's changes go by default: all, or
                       profile to keep them in it (default: all for
                       personal, else profile)
  --alias <name>       the public name push branches use
  --claude <claude-mode>
                       none, claude or claude-deepseek (default: claude when
                       it is installed, else none)
  --mode <push-mode>   push or pull-only (default: push)
  --existing <action>  files already here: backup, keep or stop (default:
                       backup; keep, or stop in pull-only, when this machine
                       has changes)
  --bootstrap          also restore apps and packages (Ubuntu only)
  --no-bootstrap       don't ask about apps and packages
  --linked-folder PATH=WHERE
                       a linked folder: profile, machine or no (default: the
                       suggestion); repeat for each
  --value-layer KEY=WHERE
                       where <KEY> is kept: profile or machine (default:
                       profile); repeat for each
  --value KEY=VALUE    a value for <KEY>; repeat for each
  --yes                answer every other question with its suggestion

Asks only what no flag gives. At a terminal, < goes back and the review lets
you change an answer. Scripts: pass every answer as a flag, with --yes; with no
settings repo, --yes also needs --create-repo or --clone-repo.

Examples:
  mksync setup
  mksync setup --clone-repo you/mksync-settings
  mksync setup --profile work1 --mode pull-only --yes

Exits 0 when done or stopped, 1 on an error, 2 on a usage error, 130 when
cancelled.
```

`mksync bootstrap --help`:

```text
usage: mksync bootstrap [--dry-run]

Installs the apps and packages the settings repo lists in packages/linux,
with the Ubuntu bootstrap built into mksync. Settings files stay with mksync
pull. sudo asks for its password. Ubuntu only.

Options:
  --dry-run     run every check and install nothing

Exits with the bootstrap's code: 0 done, 1 off Ubuntu, with no settings repo
found or when a step failed, 2 on a usage error or when this machine can't
run it (root, not x86_64, the package lists, sudo), 130 when cancelled.
```

`mksync update --help`:

```text
usage: mksync update

Replaces the installed mksync with the newest release, checked as the
installers check it.

Exits 0, 1 on a failed download or check, 2 when run from the clone or on a
usage error.
```

`mksync statusline --help`:

```text
usage: mksync statusline

Prints Claude Code's status line from the JSON on stdin. Claude Code runs it.

Exits 0, or 2 on a usage error.
```

`mksync machine --help`:

```text
usage: mksync machine <command>

Commands:
  list          the machine names, one per line
  show          print this machine's record
  retire        retire a machine record, so it can't push

Run mksync machine <command> --help for its options.
```

`mksync profile --help`:

```text
usage: mksync profile <command>

Commands:
  list          the profile names, one per line
  show          print a profile: label, modules, value keys, layer files
  set           change where a profile's changes go by default
  compare       what the profiles could share, as setting move commands
  retire        retire a profile, so a first run won't offer it

Run mksync profile <command> --help for its options.
```

`mksync setting --help`:

```text
usage: mksync setting <command>

Commands:
  list          the settings the layers above the base set
  move          move one setting, or one whole file, into another layer
  hold          keep one setting this machine's own: never sent, never
                overwritten
  unhold        end a hold
  revert        take the repo's value back for one setting

Run mksync setting <command> --help for its options.
```

`mksync machine list --help`:

```text
usage: mksync machine list

Prints every machine record that isn't retired, one name per line. Until the
repo is private and backed up, only this machine's record is known.

Exits 0, or 2 on a usage error.
```

`mksync machine show --help`:

```text
usage: mksync machine show

Prints this machine's record: name, profile, OS, Claude mode, push mode and
modules. Never a value.

Exits 0, 1 with no record, or 2 on a usage error.
```

`mksync machine retire --help`:

```text
usage: mksync machine retire <name> [--yes]

Marks a machine record retired, so it can't push. Nothing is deleted.

Arguments:
  <name>        the machine to retire

Options:
  --yes         retire without asking

Examples:
  mksync machine list
  mksync machine retire old-laptop

Exits 0 when retired, 1 when declined or on an error, 2 on a usage error.
```

`mksync profile list --help`:

```text
usage: mksync profile list

Prints every profile that isn't retired, one name per line. Until the repo is
private and backed up, only the profiles made on this machine are known.

Exits 0, or 2 on a usage error.
```

`mksync profile show --help`:

```text
usage: mksync profile show [<name>]

Prints a profile: its label, modules, value keys and the files its layer
holds. Never a value.

Arguments:
  <name>        the profile (default: this machine's)

Exits 0, 1 when there is no such profile, or 2 on a usage error.
```

`mksync profile set --help`:

```text
usage: mksync profile set <name> --reach all|profile

Changes where a profile's changes go by default: all sends a change to the
layer that holds it, profile keeps changes to shared settings in the profile
unless you move them.

Arguments:
  <name>               the profile

Options:
  --reach all|profile  its new default

Examples:
  mksync profile list
  mksync profile set work1 --reach all

Exits 0, 1 when there is no such profile, or 2 on a usage error.
```

`mksync profile compare --help`:

```text
usage: mksync profile compare

Compares the profiles this machine can see and suggests what they could
share: a setting the same in every profile, in every profile of one OS, or
the same as the layers below. Moves nothing.

Exits 0, or 2 on a usage error.
```

`mksync profile retire --help`:

```text
usage: mksync profile retire <name> [--yes]

Marks a profile retired, so a first run won't offer it. Nothing is deleted.

Arguments:
  <name>        the profile to retire

Options:
  --yes         retire without asking

Examples:
  mksync profile list
  mksync profile retire work2

Exits 0 when retired, 1 when declined or on an error, 2 on a usage error.
```

`mksync setting list --help`:

```text
usage: mksync setting list [--profile <p>]

Lists every setting the layers above the base set on this machine, layer by
layer. Never a value, only its placeholder.

Options:
  --profile <p>  that profile's layer instead of this machine's

Exits 0, or 2 on a usage error.
```

`mksync setting move --help`:

```text
usage: mksync setting move <file> [<key>] --to base|os|profile|machine
                           [--dry-run | --yes]

Moves one setting, or one whole file, into another layer, keeping this
machine's merged result. Shows the writes and asks first.

Arguments:
  <file>        the entry's file, as sync-config.json names it
  <key>         the key path as preview or setting list prints it
                (editor.fontSize, alias.co); none for other kinds;
                quote a keyed path: 'profiles.list[guid={id}].name'

Options:
  --to <layer>  base (all machines), os (this OS), profile or machine
  --dry-run     show the writes and write nothing
  --yes         move without asking

Examples:
  mksync setting list
  mksync setting move vscode/settings.json editor.fontSize --to base --dry-run

Exits 0 when moved, 1 when refused or declined, 2 on a usage error.
```

`mksync setting hold --help`:

```text
usage: mksync setting hold <file> [<key>]

Keeps one setting, or one whole file, this machine's own: pull never
overwrites it and push never sends it. mksync setting unhold ends it.

Arguments:
  <file>        the entry's file, as sync-config.json names it
  <key>         the key path as preview or setting list prints it
                (model, alias.co); none holds the whole file;
                quote a keyed path: 'profiles.list[guid={id}].name'

Examples:
  mksync setting hold claude/settings.json model
  mksync setting list

Exits 0 when held or already held, 1 with no machine record or when it
can't be saved, 2 on a usage error.
```

`mksync setting unhold --help`:

```text
usage: mksync setting unhold <file> [<key>]

Ends a hold: the setting syncs again from the next pull or push.

Arguments:
  <file>        the entry's file, as sync-config.json names it
  <key>         the key path the hold names; none for a whole-file
                hold; quote a keyed path: 'profiles.list[guid={id}].name'

Example:
  mksync setting unhold claude/settings.json model

Exits 0 when released or not held, 1 with no machine record or when it
can't be saved, 2 on a usage error.
```

`mksync setting revert --help`:

```text
usage: mksync setting revert <file> [<key>] [--dry-run | --yes]

Takes the repo's value back for one setting, or one whole file, on this
machine. Shows the change and asks first; keeps a .bak.

Arguments:
  <file>        the entry's file, as sync-config.json names it
  <key>         the key path as preview or setting list prints it
                (editor.fontSize, alias.co); none for other kinds;
                quote a keyed path: 'profiles.list[guid={id}].name'

Options:
  --dry-run     show the change and write nothing
  --yes         revert without asking

Example:
  mksync setting revert vscode/settings.json editor.fontSize --dry-run

Exits 0 when reverted or already the repo's, 1 when refused or declined,
2 on a usage error.
```

`mksync export --help`:

```text
usage: mksync export [--only <path>]... [--yes]
       mksync export --preview
       mksync export --diff [--only <path>]...

Copies this machine's files into the clone, values turned into placeholders.
mksync push runs it.

Options:
  --only <path>  only this repo path; repeat for more
  --yes          answer the new-setting questions with their defaults
  --preview      what an export would send; writes nothing (mksync preview)
  --diff         which side changed each file; writes nothing (mksync diff)

Exits 0, 1 on an error, 2 on a usage error, 3 when --diff finds changes.
```

`mksync import --help`:

```text
usage: mksync import [--force] [--reset-values] [--only <path>]...
       mksync import --check [--only <path>]...

Writes the repo's files onto this machine, placeholders filled with its
values; each changed file keeps a .bak. mksync pull runs it.

Options:
  --only <path>   only this repo path; repeat for more
  --force         overwrite without asking
  --reset-values  ask every value again instead of using the saved ones
  --check         what an import would change; writes nothing (mksync check)

Exits 0, 1 on an error, 2 on a usage error, 3 when --check finds changes.
```

`mksync commit --help`:

```text
usage: mksync commit [-m <msg>] [--partial]

Runs the checks before pushing, commits the exported files on a sync/ branch
and opens a pull request. mksync push runs it.

Options:
  -m <msg>      the commit message (default: one made from the changes)
  --partial     record no sync point (a push of some files only)

Exits 0, or 1 on an error or a failed check, 2 on a usage error.
```

### Layers

The program builds a file from up to four layers, in order: base (`dotfiles/common/`), OS (`dotfiles/<os>/`),
profile and machine ([design, "Layers"](design-layers.md#layers)).

**Profile and machine.** They come from the machine record ([Machines](#machines)): the profile
`<state>/profiles/<profile>.json` with its layer `<state>/profiles/<profile>/`, and the machine layer
`<state>/machines/<name>/`. `<state>` is the folder of the [sync point](#sync-point). With no record (every machine
before its first `mksync setup`): no profile or machine layer, and every module is on, as before. The program never
reads `profiles/` or `machines/` from the repo while it's public. The phase 5 variables that chose them by hand
(`SYNC_PROFILE`, `SYNC_MACHINE`) were removed in phase 6.

A name is lowercase letters, digits and `-`. A layer name can't name another layer: neither the profile nor the machine
may be `linux`, `macos`, `windows`, `common` or `base`, and the machine may not have its profile's name. Side files are
named after their layer (`CLAUDE.<name>.md`), so two layers with one name would overwrite each other's file, and the
next push would send one layer's text into the other.

```text
ERROR: profile <name> not found: <state>/profiles/<name>.json
ERROR: profile <name>: <reason>.
```

Each stops the run with exit code 2 before any file is touched, as the record's own errors do. `<reason>` is
`not valid JSON`, `unknown field <f>`, `<f> has the wrong type`, `unknown module <m>` or
`destination <key> is not a layer`, and for a linked folder's entry ([Linked folders](#linked-folders))
`entry <file> needs file and localPath as strings`, `entry <file> is outside linked/`,
`entry <file> names unknown module <m>` or `entry <file> is not a dir`.

A profile's `destinations` maps a key path (as in the `needs a destination` note below) to a layer slot: `base`,
`os`, `profile` or `machine`. Any other value is `destination <key> is not a layer`. (`base` is accepted since phase 7,
for an answer of "all machines", [New settings](#new-settings).)

#### Profile reach

A profile's `reach` says where its changes go by default, written after `destinations`:

- `all`: a change goes to the layer that holds it, and the first push suggests sending.
- `profile`: changes to shared settings stay in the profile ([Move a change](#move-a-change)), a removal of a shared
  setting is asked, and the first push suggests keeping them.

Any other value is `reach must be all or profile`, exit 2. A profile file without `reach` (written before it existed)
reads as `all` when the profile is named `personal` and `profile` otherwise; the next write of the profile adds the
field. The name is read nowhere else. Two copies of a profile that disagree merge to `profile`, so a merge never
widens. New settings suggest the profile whatever the reach ([New settings](#new-settings)).

**Writes to the state folder.** Before a run overwrites or removes a file under `<state>/profiles/` or
`<state>/machines/`, it copies the old file into the run's dated folder (`backups/<run>/profiles/…`,
[Backups](#backups)), as import does for local files. These writes are never committed, so the
[export preview](#export-preview) leaves them out. A path that would resolve outside `<state>` or the repo (`../` in a
`file`) fails that action with `ERROR`, and the run goes on.

With a record, an entry runs only when its module is on ([Modules on a machine](#modules-on-a-machine)). An entry
that is off gets no status line, as one for another system.

**Labels.** A status line for a layered file uses the repo path of the layer it reads or writes. A profile or machine
layer is labeled `profiles/<name>/<file>` or `machines/<name>/<file>`. Import labels the local file with the latest
layer that holds it, so an entry with one layer keeps its old label.

**`json` entries, import.** Each layer is hydrated first; a value goes in as a JSON string body (`\` as `\\`, `"` as
`\"`, control characters as `\uXXXX`). Then the layers are merged:

- Objects merge key by key, later layers winning; two objects under one key merge the same way.
- Arrays collect items: the base's items in order, then each later layer's items not there yet. Two items are the
  same when they are equal as JSON, key order ignored. An array the entry's `arrayKeys` names is keyed instead
  ([item keys](#json-item-keys)).
- Keys come in the base's order, then keys only later layers have, in the order those layers list them.
- Numbers are written as their layer writes them (`1.0` stays `1.0`).
- A layer other than the base may remove what earlier layers set, with a top-level key `"mksync:remove"`: an array of
  `{"key": [<segments>]}` (a key) and `{"key": [<segments>], "item": <value>}` (an array item, matched as above). At
  each layer the merge first takes its removals out of the result so far, then merges the layer's own keys, so a later
  layer can set the key again. A marker naming something the result doesn't hold changes nothing. `mksync:remove`
  never reaches the local file. A marker in the base, or one that isn't such an array, gets `ERROR` with the note
  `mksync:remove needs a list of {"key": [...]} items` and the local file is left alone.

The file is written with two-space indent, one key or item per line, `": "` after a key, `{}` and `[]` when empty,
non-ASCII characters as themselves, and a trailing newline: CRLF on Windows, LF elsewhere. It's compared with the local
file parsed, so whitespace, key order and line endings alone are `UNCHANGED`. Keys listed in the entry's
`localOnlyKeys` keep their local value and are never pushed. A key an existing local file doesn't hold stays out, as the
machine left it unset; only a missing local file, or one that isn't a JSON object, takes the merged layers' value.

Import makes the file equal to the merged layers, so a key or array item only this machine has is dropped; that is
how a removal made on another machine reaches this one. Such a file is `OUT` (or `BOTH`) in the [Diff](#diff), so
`mksync pull` and `mksync setup` stop before overwriting it; run `mksync push` first to keep it.

A layer that isn't JSON (comments and trailing commas included) gets `ERROR` with the note
`not valid JSON: <layer path>`, and the local file is left alone. A UTF-8 BOM at the start of any JSON file, layer or
local, is skipped on read and never written. JSON nested deeper than 512 levels counts as `not valid JSON`.

<a id="json-item-keys"></a>**`json` entries, item keys.** An entry's `arrayKeys` maps an array's key path (object keys
joined with `.`, as `profiles.list`) to the field that names its items (`guid`). In such an array two items with the
same value of that field are one item: import merges them key by key, a later layer winning, as objects merge, and the
order is the base's items, then each later layer's new items. Export treats each item as an object key: a changed field
goes to the latest layer that sets it, a removed item is removed from the layer that added it, and a new item is a new
key. A `mksync:remove` marker takes an item out by naming its key value as the last segment
(`{"key": ["profiles", "list", "{61c54bbd-…}"]}`); a marker with `item` doesn't match a keyed array. A keyed item's key
path is `<array>[<field>=<value>]`, and a key inside it follows with `.`: `profiles.list[guid={61c54bbd-…}].font.size`.
Every output that prints a key path prints this form, and every `<key>` argument reads it: `setting move`, `hold`,
`unhold` and `revert` also take a whole item by the path the change block prints for a new or removed one
(`profiles.list[guid={61c54bbd-…}]`), and a revert's or move's line shows it as its compact value, cut. Type a keyed
path in single quotes: PowerShell and zsh act on `{}` and `[]`. A `destinations` entry for `<array>[]` also answers each
new item of a keyed array. In any layer or the local file, a keyed path whose value isn't an array, or an item that
isn't an object, lacks the field, holds a non-string value there, or repeats another item's value, gives `ERROR` with
the note `<array>: needs an array of items, each with its own "<field>"`, and nothing of that file is written.

**`json` entries, export.** The local file is parsed and compared with what import would write now. Each change goes
to one layer, then that layer is sanitized and written in the layout above with LF:

- a changed key goes to the latest layer that sets it;
- a removed key is removed from every layer that sets it, so the next pull doesn't bring back an earlier layer's value;
  the layers up to the latest `mksync:remove` that takes the key (or an object holding it) out are left alone, since
  they don't reach this machine and other machines may still read them;
- a removed array item is removed from the layer that added it, with the same exception;
- a top-level `mksync:remove` key in the local file is never sent, as if it were in `localOnlyKeys`;
- a key or item a layer's `mksync:remove` takes out, and that the local file lacks, is no change; one the local file
  sets again goes to the marker's layer, and its marker item goes. A key whose value is an object or array keeps its
  marker item, so earlier layers' keys and items don't merge back in. An item goes into the marker's layer only when no
  earlier layer holds it; otherwise dropping the marker item brings it back;
- a new key or a new array item goes to the layer the profile's `destinations` names for it; when this machine has no
  record, an entry with one layer puts it there. With a record it is a [new setting](#new-settings), whatever the
  number of layers. The destination's file may not exist yet: export creates it (and its folders) with `ADDED` and its
  label.

Each layer written gets `MODIFIED` and its label; with no change the file gets one `UNCHANGED` line, labeled with the
latest layer. A new setting with no layer to go to gives `ERROR`, note `new setting <key path>: needs a destination`,
once per setting, and nothing of that file is written. `<key path>` joins keys with `.` and an array item as `[]`
(`permissions.allow[]`), a keyed item as `<array>[<field>=<value>]` ([item keys](#json-item-keys)). A local file that isn't JSON gives `ERROR`, note `not valid JSON`.

**`import` entries** (`CLAUDE.md`, shell rc files). Import writes the local file as the base text (the first layer
that holds the file), then, when the block names a layer, the marker line and one import line per such layer, in
layer order:

```markdown
<!-- mksync: layers below are written by mksync pull -->

@CLAUDE.linux.md
@CLAUDE.work-1.md
```

Each of those layers that holds a file is written next to the local file under its `importName` (`{layer}` is the OS,
profile or machine name), with its own status line. `importName` must hold `{layer}`; an `import` entry whose
`importName` is missing, isn't a string, or lacks it stops with exit 1 when the config is read:

```text
ERROR: sync-config.v2.json: entry <file> needs {layer} in importName.
```

**`importStyle`.** `markdown` (the default) writes the lines above and names only the layers that hold a file. `shell`
writes, for a file a shell sources (`.bashrc`):

```sh
# mksync: layers below are written by mksync pull
if [ -f "$HOME/.bashrc.work-1" ]; then . "$HOME/.bashrc.work-1"; fi
if [ -f "$HOME/.bashrc.wk1-laptop" ]; then . "$HOME/.bashrc.wk1-laptop"; fi
```

The path is the side file's under `~/`, so every local path of a `shell` entry (`localPath` and each `localPaths`
value) must start with `~/`, and neither they nor `importName` may hold `"`, `$`, `` ` `` or `\`, which the line's
double quotes would read. A backslash in a local path gets `has a backslash in localPath` first. A `shell` block names every layer after the base text's on this machine (the
OS, profile and machine slots after it), whether or not it holds a file: the `[ -f ]` test skips a missing one. To
start this machine's own layer, create its side file (`~/.bashrc.work-1`); it runs at once, and the next push adds it
to that layer (`ADDED profiles/work-1/<file>`). Pull writes a side file only for a layer that holds one. Each stops
with exit 1 when the config is read:

```text
ERROR: sync-config.v2.json: entry <file> needs importStyle markdown or shell.
ERROR: sync-config.v2.json: entry <file> needs localPath and localPaths under ~/ for importStyle shell.
ERROR: sync-config.v2.json: entry <file> needs localPath, localPaths and importName without ", $, ` or \ for importStyle shell.
```

`importStyle` on another merge is `can not use importStyle with merge <merge>`, exit 1.

**The block.** The marker that counts is the last marker line whose next non-blank line is an import line of the
entry's style, or the end of the file; a marker line quoted inside the base text stays base text. The block is that
marker with the import lines and blank lines after it. Lines after the block (an installer appends its loader there)
are base text too: export stores them after the text above the marker, and the next pull writes them above the block.
An edit to the block itself is not stored and prints the note `import block is written by mksync, edit not pushed` on
the base's status line. Export compares the base text with CRLF folded to LF. Each side file is exported to its layer
as a whole file, with CRLF folded to LF before it is sanitized and compared, on every OS. Text is written with CRLF on
Windows and LF elsewhere.

Import calls the local file `UNCHANGED` when its base text and block are what pull would write, so lines below the
block that the base layer already holds, blank lines after the block and a missing final newline aren't a change.

Side files are local files like any other: import compares each one, asks before overwriting it and backs it up as
`<file>.bak`. On export, a side file that isn't there locally leaves its layer as it is (`UNCHANGED`); one for a layer
that holds no file prints no line.

**A work profile's push** ([Profile reach](#profile-reach) `profile`). When the base text only gains lines (every line
of the base layer still there, in order), export keeps the new lines, blank ones included, in the profile's side
file, after its own text (the local side file's, else the layer's), and leaves the base layer as it is: its line reads
`UNCHANGED <base layer path>  (added lines kept in profile <p>)`, followed by `; import block is written by mksync,
edit not pushed` when the block was edited too. When the side file already ends with exactly those
lines (a second push before the pull), nothing is added again. After the next pull the kept lines run from the side
file, after the OS layer's text, not where they were typed. A base text that lost or changed a line stops that file,
and nothing of it is written:

```text
ERROR      <base layer path>  (a work profile keeps only added lines; undo the shared change or push it from personal)
```

Push's diff can't read that file either, so push stops before it sends anything, exit 1, with the reason instead
of the usual `could not tell which side is newer` (which suggests `--force`; the file is refused with it too):

```text
ERROR: <base layer path>: a work profile keeps only added lines; undo the shared change or push it from personal.
```

**`gitconfig` entries** (`.gitconfig`, `.gitconfig.local`) merge git config files key by key. A key is (section,
subsection, name). Section and name compare without case and the subsection with case, as git does. A key's value is
the ordered list of its lines, so a later layer that sets `helper` replaces every `helper` line of that section (this
keeps the empty `helper =` reset working). Merge starts from the earliest layer's text. It replaces a key in place (at
its first line), adds a new key at the end of its section and a new section, with its comments, at the end of the file.
Other comments of later layers are dropped. A repeated section header counts as one section. Lines are written as their
layer writes them, with CRLF on Windows and LF elsewhere. A line is a section header (`[core]`, `[credential "<url>"]`),
a comment (`#` or `;`), a blank line, or a key: `name = value`, a bare `name` (true), with a `\` at the end of a line
going on to the next.

Status, check, pull and split compare parsed keys, as `json` does: a local file that differs only in comments, blank
lines or spacing is `UNCHANGED` and pull leaves it alone. A changed or new key goes where a `json` key goes, with path
`<section>[ "<subsection>"].<name>` (`core.editor`, `credential "https://github.com".helper`), each control or format
character shown as `\u{<hex>}`. `sanitize` and `escapeBackslashes` work as in `whole`. The merged file ends with a line
ending when the base layer's does. A byte order mark stays at the start of its own file: a header or comment copied
into another file goes without it. A file that isn't valid UTF-8 gets `ERROR` with the note
`not valid git config <layer path>: not valid UTF-8` (no path for the local file), and the local file is left alone.

A layer other than the base removes a key with a comment: `#mksync:remove <name>` inside a section removes that key of
the earlier layers. git reads it as a comment, so a layer file stays valid git config. Push writes it as for `json`
([Move a change](#move-a-change)): No to a work machine's removal adds the line at the end of that section of the
profile layer, after any marker already there, with the section header when the layer lacks it. A key removed from the
local file leaves the layers after the latest marker that removes it, as for `json`.

As every `ERROR` ([Both](#both)), these affect only their own file, and the run still exits 0.

**Shared cases for layers** give `configV2` like every case, and may set files
in the state folder (`state/machine.json` and `state/profiles/` for the record) and, in `env`, `SYNC_HOSTNAME`,
`SYNC_DOMAIN`, `SYNC_TOOLS` and `MKSYNC_VISIBILITY` (the phase 5 `SYNC_PROFILE` and `SYNC_MACHINE` were removed).
They run on every OS.

### Machines

Each machine has one record, written by `mksync setup` ([design, "Machine records"](design-layers.md#machine-records)).

**The record** is `<state>/machine.json`:

```json
{
  "name": "wk1-laptop",
  "alias": "work-user",
  "profile": "work-1",
  "os": "windows",
  "hostname": "wk1-laptop",
  "domain": "corp.example.com",
  "claude": "claude",
  "pullOnly": false,
  "modules": { "add": [], "remove": ["windows-terminal"] },
  "values": { "<HOME>": "C:\\Users\\user" },
  "replaced": [],
  "retired": false
}
```

Every field is required except `alias` and `held`, and no other is allowed. `alias` is a machine alias (lowercase letters, digits
and `-`, at most 24 characters), the public name push branches use, written only when set. `held` is this machine's
[hold list](#mksync-setting-hold-and-mksync-setting-unhold): a list of `{"file": "<file>"}` (a whole file) and
`{"file": "<file>", "key": "<key>"}`, sorted by `file`, then whole file first, then `key`, in code-unit order, with no
duplicate; written last (after `entries`) only when it isn't empty. A `file` the config doesn't name stays in the list and
holds nothing; an item with another field, or a `file` or `key` that isn't a non-empty string, is
`held has the wrong type`. A program older than `held` refuses a record that has it (`unknown field held`). `name` and `profile` are
names (lowercase letters, digits and `-`, not a layer's name, `name` not equal to `profile`); `os` is `linux`, `macos` or `windows`; `hostname` a string;
`domain` a string or `null`; `claude` is `none`, `claude` or `claude-deepseek`; `pullOnly` and `retired` booleans;
`modules.add` and `modules.remove` lists of the config's module names; `values` maps placeholders to strings;
`replaced` lists `{"hostname": <string>, "domain": <string or null>, "date": "<YYYY-MM-DD>"}`, oldest first. The program
writes it in this key order in the layout of `json` entries ([Layers](#layers)): two-space indent, one key or
item per line (the example's one-line `modules` and `values` are input the program reads, not what it writes), `{}` and
`[]` when empty, LF and a trailing newline, readable by the current
user only (as `.user-values.json`, [Sanitize and hydrate](#sanitize-and-hydrate)); the profile file the same way. A
state file is written atomically — a temp file in the same folder and a rename — and a state path that is a symlink
stops the run with `ERROR: <path> is a symlink.`, exit 1. A repo file is written the same way, keeping the mode of
the file it replaces (a new one gets the umask's), and a repo path that is a symlink stops the run with the same
error. The sync point and dconf backups hold no secrets and keep
their mode (a new one gets the umask's); values, records and profiles are mode 600. A
bad record stops every command with exit 2 before any file is touched, on stderr:

```text
ERROR: machine record (machine.json in the state folder): <reason>.
```

`<reason>` is `not valid JSON`, `unknown field <f>`, `missing field <f>`, `<f> has the wrong type`,
`<f> must be lowercase letters, digits and -; this is <value>`, `<f> can't be <value>: it names another layer`,
`<f> can't be <value>` (an `os` or `claude` outside its list), `unknown module <m>` or `can't be read`. A bad profile
file stops the same way as `ERROR: profile <name> (profiles/<name>.json in the state folder): <reason>.`

Only a missing file means "no record yet" (or no such profile). A record or profile file that is there but can't be
read (a folder in its place, no read permission) is `can't be read`, never treated as missing.

The one exception is `setup --replace`: it reads past a bad local record and goes on as if this machine had none, so a
record nothing else can read can be replaced. A bad profile file still stops it.

**Where records are kept.** While the repo is public, only in local state: the record in `<state>/machine.json`, its
profile and any other profile made on this machine in `<state>/profiles/<name>.json`. Once the repo is private, the
first push moves them to the repo (phase 7 and 8) and rewrites the local record as `{"name": "<name>", "home": "repo"}`;
from then on the record is `machines/<name>.json` and the profiles `profiles/<name>.json` in the clone. Reading a record
never needs the network. A `home` record whose file isn't in the clone stops with
`ERROR: machine <name> not found: machines/<name>.json`, exit 2.

#### Modules on a machine

A module is on when the profile's `modules` or the record's `modules.add` lists it, the record's `modules.remove`
doesn't, the Claude mode keeps it (`none` turns off `claude` and `claude-worker`; `claude` turns off `claude-worker`),
and its `os` includes this system. The order is the profile's, then `add`'s.

A module with `profiles` is on only when the list names the machine's profile. This covers a profile that lists the
module and a record's `modules.add` alike. A profile file that lists such a module still parses: a config change in the
repo must never stop the machines whose profile lists the module. The module is just off, and
[`mksync machine show`](#mksync-machine-show) says why. The rules are checked in this order: `remove`, the module's
`os`, `profiles`, the Claude mode; the first that turns a module off gives its reason. With no record there is no
profile, so `profiles` doesn't apply.

Shared cases: `machine-show-module-profiles`, `machine-show-module-profiles-personal`, `import-module-profiles-off`,
`import-module-profiles-no-record` and `config-v2-module-profiles-bad`.

#### Values on a machine

With a record, on `import`, `export` and `setup` alike, a placeholder's value comes from the record's `values`, then
the profile's `values`; `.user-values.json` is neither read nor written. Inference and the prompt
([Sanitize and hydrate](#sanitize-and-hydrate)) follow as before, and a value inferred or asked during the run is saved
where it belongs, in the state folder — or, with a pointer record, in the clone's `machines/<name>.json` and
`profiles/<name>.json`, a write that prints no status line — the way `setup` writes the record and the profile
(profile first):

| Placeholder                                                                                                        | Kept on |
| ------------------------------------------------------------------------------------------------------------------ | ------- |
| `<YOUR_NAME>`, `<YOUR_EMAIL>`, `<YOUR_GH_USERNAME>`, `<YOUR_GH_OWNER>`, `<YOUR_GH_ORG>`, `<YOUR_WORK_MARKETPLACE>` | profile |
| `<HOME>`, `<GH_CLI_PATH>`                                                                                          | machine |

On `import` and `export`, any other placeholder goes on the profile. `setup` asks about it once (the kept-on
question), and saves the answer with it. `<prompt>` is the `prompt` of the first `sanitize` rule that uses the
placeholder, else the placeholder itself; `<profile>` is the profile chosen at question 1:

```text
Where should <OTHER> be remembered? 1) every work1 machine 2) only here [1]
```

An empty answer, end of input or `--yes` takes `1`; any answer but `1` or `2` prints `Pick 1 or 2.` and asks again.
`mksync setup --value-layer <KEY>=profile|machine` gives the answer without asking ([mksync setup](#mksync-setup)).
With no value after all of this, the run prints
`missing value for <PLACEHOLDER>: run mksync push or pull in a terminal to enter it` and exits 1 before writing any file. A
preview saves nothing ([Export preview](#export-preview)). Without a record, values work as in
[Sanitize and hydrate](#sanitize-and-hydrate), `.user-values.json` included.

#### The scan

`setup` reads the machine first: the OS (as [Which system](#which-system)), the hostname (lowercase), the domain
(`USERDNSDOMAIN` on Windows, lowercase; `null` elsewhere), the global git email (shown, never stored), which of
`git`, `gh`, `jq`, `code`, `claude`, `tmux`, `starship`, `wezterm`, `htop` and `rtk` are on `PATH`, and how many of this
system's config entries already exist locally. `SYNC_HOSTNAME`, `SYNC_DOMAIN` (empty means `null`) and `SYNC_TOOLS` (a
comma list of the tools found) replace what the scan reads; tests set them.

```text
Scanning this machine...
  OS         windows
  Hostname   wk1-laptop
  Domain     corp.example.com
  Git email  user@example.com
  Tools      git, gh, code, claude (not found: jq, tmux, starship, wezterm, htop, rtk)
  Files      9 of 14 windows entries already exist here
```

A missing domain or git email shows `none`; with every tool found the `(not found: …)` part is left out.

#### `mksync setup`

```text
mksync setup [--create-repo <name> | --clone-repo <owner/name>] [--repo-folder <path>]
             [--name <machine>] [--profile <name>] [--replace <machine>] [--label <text>] [--reach all|profile]
             [--alias <name>] [--claude none|claude|claude-deepseek] [--mode push|pull-only]
             [--existing backup|keep|stop] [--bootstrap | --no-bootstrap] [--linked-folder PATH=WHERE]...
             [--value-layer KEY=WHERE]... [--value KEY=VALUE]... [--yes]
```

It runs the doctor first: a `MISSING` line stops it with exit 1, before any question. Inside setup the doctor block
leaves out the `WARN no machine record; run mksync setup` line (setup is what writes the record), and its stop line is
`  Fix the MISSING items, then run mksync setup again.`; `mksync doctor` on its own is unchanged. Then it scans, prints the
profile guess when it makes one, lists the profiles, asks four questions (and the label after the first, for a new
profile), the linked-folder questions and, on Ubuntu, the bootstrap question, then the value questions, prints the
summary and `Same as:`, then the guard block when one applies, then asks to confirm. Nothing on this machine is
written before a yes (only a clone behind origin is fast-forwarded first, as pull does), and after it setup asks nothing. After it, setup writes the record and the profile with the values, runs the bootstrap
if it was chosen, then acts on the fourth answer. The profiles listed are `personal` and every profile in the store that isn't retired, each with its non-retired
machines;
while public the heading is `Profiles on this machine:`, after the switch `Profiles in this repo:`:

```text
Profiles on this machine:
  1) personal
  2) work1       machine wk1-laptop
  This looks like wk1-laptop (same hostname): choosing 2 replaces it.

1/4 Which settings group should this machine use? [2]
2/4 Claude here? 1) none  2) Claude only  3) Claude plus DeepSeek [2]
3/4 Can this machine send changes back? 1) yes, I review each one first  2) no, only receive [1]
  3 file(s) differ: 3 in, 0 out, 0 both.
4/4 Files that are already here? 1) back up and replace  2) keep mine, push them first  3) don't touch my files now [1]
  Also restore apps and packages from packages/linux (uses sudo)? [y/N]
 Home folder (~/.claude/settings.json) [/home/jane]:

Machine wk1-laptop: profile work1 (acme), Claude only, push with a preview.
Public name: work1-linux
Values:
  <HOME> = /home/jane (old machine)
Same as: mksync setup --profile work1 --replace wk1-laptop --claude claude --mode push --existing backup --alias work1-linux --no-bootstrap
Save these choices and copy the settings? [Y/n]
```

With no hostname match, on a fresh work machine while the repo is public:

```text
Guess: new profile work1 (Windows); other machines' profiles can't be seen while the repo is public, so check the number

Profiles on this machine:
  1) personal

1/4 Which settings group should this machine use? [work1]
 Label for work1, to find it in lists (optional):
```

- **The questions' words.** Each question has one wording and two renderings. Piped (the shared cases, scripts, CI)
  setup prints the prompt only, byte-exact as below, with the counters `1/4` to `4/4`; the hint line is printed only
  at a terminal, and never reaches a piped run. `<profile>` is the profile chosen at question 1; `<prompt>` is the
  `prompt` of the first `sanitize` rule in `sync-config.json` that uses the placeholder, else the placeholder itself.

  | Question      | Prompt (piped and at a terminal)                                                                                            | Hint (at a terminal)                                                             |
  | ------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
  | profile       | `1/4 Which settings group should this machine use? [<n>]`                                                                   | Pick a number from the list, or type a new name to start a group of settings.    |
  | label         | `Label for <profile>, to find it in lists (optional):`                                                                      | A few words that tell this group apart in lists; Enter leaves it empty.          |
  | Claude        | `2/4 Claude here? 1) none  2) Claude only  3) Claude plus DeepSeek [<n>]`                                                   | Claude Code's settings come along only if you use it here.                       |
  | mode          | `3/4 Can this machine send changes back? 1) yes, I review each one first  2) no, only receive [1]`                          | No never sends anything from this machine; yes shows each change before it goes. |
  | your files    | `4/4 Files that are already here? 1) back up and replace  2) keep mine, push them first  3) don't touch my files now [<n>]` | Back up and replace keeps a .bak of every file it changes.                       |
  | apps          | ` Also restore apps and packages from packages/linux (uses sudo)? [y/N]`                                                    | Installs the apps and packages listed in the repo; it asks for your password.    |
  | folder        | `<file> uses <path> (<n> files, <size>). Sync this folder too? 1) on every <profile> machine  2) only here  3) no [<n>]`    | Every machine in this group gets the folder, or only this one.                   |
  | where … lives | `Where should <prompt> be remembered? 1) every <profile> machine 2) only here [1] `                                         | Every machine in this group shares it, or only this one keeps it.                |
  | value         | `<prompt> (<file>, …) [<guess>]:`                                                                                           | Enter takes the value in brackets; this machine keeps what you type.             |

  The summary line keeps its words (`push with a preview`, `pull only`), and so do the retry lines. The confirm is
  below (Confirm).

- **Layout.** The scan block, the profile list, the questions and the summary are separated by one blank line; each
  question is printed with one space after it and no newline, so answers piped on stdin leave the questions on one
  line. A question a flag answers isn't printed.
- **A clone behind origin.** On `master` with an `origin` remote, after its checks block and before the scan, setup
  fetches and fast-forwards as `mksync pull` does, so the profiles, config and files it applies are origin's. The fetch
  runs as `mksync status` runs it, under `SYNC_FETCH_TIMEOUT`, since no question has been asked yet. Behind
  by `n`, it prints `  Pulled <n> commit(s).` and reads the config again; a pulled config that needs a newer mksync
  stops as pull does, exit 2, nothing written. A failed fetch prints nothing
  and setup goes on with the clone as it is; the import's check then prints its `NOTE`, once. A failed
  fast-forward prints `ERROR: pull failed; resolve it and rerun.` on stderr, exit 1, nothing written. With no origin or
  on another branch, setup fetches nothing, and neither does a clone with changes not sent yet (an earlier setup's
  `keep` export, say): setup must still run again before a push, so it goes on with the clone as it is and the
  import's warning. After a fast-forward the import's [up-to-date check](#up-to-date-check) finds nothing to say. A
  declined confirm after a fast-forward leaves the clone updated and this machine as it was, as a declined pull does;
  `Stopped: nothing was written.` speaks of this machine.
- **Values before the summary.** After the linked-folder and bootstrap questions, setup asks every value this run's
  writes would ask ([Sanitize and hydrate](#sanitize-and-hydrate)): the import's, built from the chosen profile,
  record and entries, and, with `keep`, the whole export's (not only keep's paths, since a path `--only` refuses
  falls back to the whole export). `stop` writes only the record, so it asks only the `kept on` and replace
  questions. Each is asked once, in the import's words, with its guess in brackets; the kept-on question
  (`Where should <prompt> be remembered? …`, [Values on a machine](#values-on-a-machine)) and the replace re-ask come
  here too, in that order and before setup's header `\n  A few settings need a value for this machine:\n\n`, which is
  printed once before the first of the others (push and pull keep the import's header). A value the profile or record already has, or a `--value` gives, isn't asked. The values are saved with
  the record after the confirm (placed by the value table), before the import, the keep export and the bootstrap
  script run, so none of them asks again: after the confirm setup asks nothing. `mksync pull` still shares its input
  with its import.
- **Answers.** A question takes its flag; without one, it's asked on stdin, and an empty answer takes the suggestion
  in brackets. End of input before any answer follows the [no-terminal rule](#no-terminal); after an answer it takes the suggestion too, except at
  the confirm, where it is no (see below), and at a value question, which stops with
  `ERROR: missing value for <KEY>.`, exit 1, nothing written; so does an empty answer to a
  value question with no guess, or whose guess holds placeholder text. A typed value is checked as `--value` is: one
  holding placeholder text or a control character prints `  That value holds placeholder text; type it again.` (or
  `holds a control character`) and asks again. A choice is digits only (`0x2` or `2.0`
  is a bad answer). The first question takes a number or a new profile name; a bad answer prints
  `Pick 1 to <n>, or type a new name using a-z, 0-9 and -.` and asks again (end of input stops as below). Answers are trimmed of
  spaces, tabs and `\r` at both ends, so an answer that is only spaces counts as empty (phase 9 decision 8). A
  byte order mark before the first line of input is dropped too: Windows PowerShell pipes one when `$OutputEncoding` is
  UTF-8 with a BOM.
- **Suggestions.** The profile: the one whose non-retired record has exactly this hostname, with the `This looks like`
  line (always none while public); with two or more such records, or none, the profile guess below. Claude: `2` when
  the scan found `claude`, else `1`. Mode: `1`. Existing files: `1`, or `2` as "What differs" says.
- **The profile guess.** When no `--profile`, `--replace` or hostname match decides the profile, setup guesses from
  the scan, never from the domain's name: on Linux with no domain, `personal`; with a domain, or on any OS but Linux, a
  new profile `work<n>`. `<n>` is one more than the largest number of any profile named `work<n>` or `work-<n>` that
  this machine knows (the store's, retired ones included, and local state's), else 1; `workbench` or `work-x` don't
  count. A line before the profile list names it and why:
  `Guess: personal (Linux, no domain).`, `Guess: new profile work<n> (Windows).`, `(macOS)` or
  `(Linux, joined to a domain)`. While the repo is public a `work<n>` line ends
  `; other machines' profiles can't be seen while the repo is public, so check the number` in place of the full stop.
  The guess is question 1's suggestion: `[<n>]` for a listed profile, `[<name>]` for a new one.
- **`--yes`** asks nothing and takes every suggestion, with two limits. It takes the profile guess only when the guess
  is `work<n>` and the repo is private; otherwise, after the guess line, it stops with `ERROR: missing --profile.`,
  exit 2 (a wrong `personal` would put a work machine's settings in the shared layers; a wrong `work<n>` only keeps
  them out). It takes every value guess; a value with no guess and no `--value` stops before anything is written with
  `ERROR: missing value for <KEY>; pass --value KEY=<value>`, exit 2. `install.sh --yes` runs `setup --yes`, so on a
  personal machine it stops and asks for `--profile`.
- **No suggestion.** End of input after an answer on a question with no suggestion, or `--yes` without its flag,
  stops with `ERROR: missing --<flag>.`, exit 2, before anything is written.
- **Label.** When setup creates a profile other than `personal`, it asks after question 1, also when `--profile`
  answers question 1 (`--mode pull-only` with `--existing keep` stops before it, exit 1):
  `Label for <profile>, to find it in lists (optional):`. An empty answer or end of input leaves none; `--yes`
  doesn't ask. `--label <text>` sets it without asking; with a profile that already exists it stops with
  `ERROR: --label names a new profile; <profile> already exists.`, exit 2. A label is 1 to 30 letters, digits, spaces
  and `.-_&` with no placeholder text, else `ERROR: --label: use 1 to 30 letters, digits, spaces or .-_&`, exit 2 (a
  typed answer is asked again). It is saved as the profile's `label` key, after the others, and shows in the profile
  list (`  2) work1  (acme)`) and the summary (`profile work1 (acme)`). It is private: it never goes into a branch name,
  a commit message or a PR, and while public the profile stays in local state. Unlabelled profiles print as before.
- **Reach.** When setup creates a profile, `personal` included, it asks after the label (after question 1 when no label
  is asked): `Should changes made on this machine go to all your machines by default? [y/N]`, `[Y/n]` for `personal`.
  `y` or `yes` saves [reach](#profile-reach) `all`, `n` or `no` saves `profile`, an empty answer or end of input takes
  the suggestion (the default for the name: `all` for `personal`, `profile` otherwise), anything else is asked again
  with `Answer y or n.`. `--reach all|profile` answers it without asking, and `--yes` takes the suggestion; any other
  value is `ERROR: --reach takes all or profile.`, exit 2. An existing profile, or a replaced record's, keeps its reach
  and isn't asked; `--reach` with it changes nothing (`mksync profile set` does).
- **Public name.** Setup doesn't ask it: it guesses `<profile>-<os>` in alias form, as [the PR](#checks-before-pushing)
  does, and `--alias <name>` sets it, checked as a typed public name is, before any question (its refusal, exit 2). On
  `--replace` the old record's alias is kept unless `--alias` is given, also for a pull-only record, so a later switch
  to push keeps its branch prefix. A new pull-only machine gets none, and so does a guess the check refuses (push asks
  later).
- **`--value KEY=VALUE`**, repeatable, answers a value question without asking. `KEY` is the placeholder with or
  without its `<` `>` (`--value YOUR_NAME=Jane` and `--value '<YOUR_NAME>=Jane'` are the same), since a bare `<` is a
  shell redirect. It also replaces a saved value. Refused before any question, exit 2:
  `ERROR: --value <KEY>: no rule uses this placeholder.`, `ERROR: --value <KEY>: empty value.`,
  `ERROR: --value <KEY>: value holds a control character.` (a value is one line, as a typed answer is; a replace guess
  from `defaultEnv` holding one is no guess), and a value holding placeholder text,
  `ERROR: missing value for <KEY>.`. A typed value meets the same check and is asked again (see Answers).
- **`--linked-folder PATH=WHERE`**, repeatable, answers one [linked folder](#linked-folders)'s question without
  asking: `profile` is answer `1`, `machine` is `2`, `no` is `3`. The text is split at its last `=`, so a path may hold
  one. `PATH` is read as a linked file's folder is read (`~/`, `$HOME/`, `%USERPROFILE%\`, a drive folder, `\` or `/`,
  a trailing separator dropped) and matches the found folder with the same `~/` form; two flags for one folder, in any
  spelling, take the last. Refused before the scan, exit 2, nothing on stdout: no `=` or an empty path,
  `ERROR: --linked-folder needs PATH=profile|machine|no.`; another choice,
  `ERROR: --linked-folder must be one of profile, machine, no.` Refused after the checks block, before the scan (as
  `--value`'s rule check), exit 2, nothing written: a path that names no folder a `linked` entry's file names and that exists here
  (answered before or not), `ERROR: --linked-folder <path>: no linked folder here.`, `<path>` as given. A flag for a
  folder found here that this run doesn't ask about (an entry syncs it, or the profile answered it) changes nothing.
  `--yes` without one takes each folder's suggestion.
- **`--value-layer KEY=WHERE`**, repeatable, answers one kept-on question
  ([Values on a machine](#values-on-a-machine)) without asking: `profile` is answer `1`, `machine` is `2`. `KEY` is
  taken with or without its `<` `>`, as `--value` takes it; a key given twice takes the last. Refused before the scan,
  exit 2, nothing on stdout: no `=` or an empty key, `ERROR: --value-layer needs KEY=profile|machine.`; another
  choice, `ERROR: --value-layer must be one of profile, machine.` Refused after the checks block, before the scan (as
  `--value`'s rule check, with the same rules), exit 2, nothing written: a key no config rule uses,
  `ERROR: --value-layer <KEY>: no rule uses this placeholder.`; a key the value table places,
  `ERROR: --value-layer <KEY>: the value table keeps it on profile.` (or `machine`). A key this run doesn't ask about
  (the profile or record already holds it, or `.user-values.json` doesn't have it) changes nothing. `--yes` without
  one takes `1`.
- **Name.** `--name`, else the hostname up to its first dot (macOS reports `<name>.local`; the record keeps the
  whole hostname). A name that isn't valid stops with
  `ERROR: <value> isn't a valid machine name; use --name <machine>.`, exit 2; a profile name likewise with
  `--profile <name>`. `--name` with `--replace` stops with `ERROR: --name and --replace can't be used together.`,
  exit 1. A machine name equal to the chosen profile (from the hostname, `--name`, or a profile typed or picked at
  question 1) stops before anything is written with
  `ERROR: machine <name> can't share its profile's name; use --name <machine>.`, exit 2.
- **A new profile** gets `shell`, `git`, then each module whose tool the scan found (`gh`, `code` for `vscode`, `claude`
  for `claude` and, with Claude plus DeepSeek, `claude-worker`, `tmux`, `starship`, `wezterm`, `htop`, `rtk`), then
  `gnome` on Linux and `windows-terminal` on Windows, in the config's module order, leaving out a module whose
  `profiles` doesn't name the profile; `destinations` empty, `reach` as for a file without it
  ([Profile reach](#profile-reach)), `retired` false, then `label`, written last, when one was
  given. The Claude mode is still saved as answered, so Claude plus DeepSeek on `work-1` saves `claude-deepseek` and
  gives `claude` but not a `claude-worker` limited to `personal`. An existing profile is kept as it is
  ([Modules on a machine](#modules-on-a-machine) turns such a module off). Shared cases: `setup-deepseek-work-profile`,
  `setup-deepseek-personal`.
- **Values.** `.user-values.json`, if there is one, is copied once by the table in
  [Values on a machine](#values-on-a-machine), asking about any other placeholder as there (before the summary); a key
  the profile or record already has keeps its value, and the value question is skipped for it. The file is left as it
  is.
- **Summary.** In this order:

  ```text
  Machine <name>: profile <profile>, <Claude>, <mode>.
  Public name: <alias>
  Values:
    <YOUR_NAME> = Jane Doe (git-user-name)
    <YOUR_EMAIL> = jane@example.com (typed)
  Same as: mksync setup ...
  ```

  with the `This will:` block right after the `Machine` line, then the guard block, when there is one. `<profile>` adds
  ` (<label>)` when it has one. `<Claude>` is `none`,
  `Claude only` or `Claude plus DeepSeek`; `<mode>` is `push with a preview` or `pull only`. `Public name:` is left out
  when there is none, `Values:` when no value was asked. The source in brackets is the `suggest` source that answered,
  `typed`, `--value`, `--value, replaces the saved value`, `defaultEnv` (a replace guess from the rule's `defaultEnv`)
  or `old machine`. A repeated `--value` key takes the last value.

- **This will.** Right after the `Machine` line, before `Public name:`, setup says what a yes does:

  ```text
  This will:
    - save this machine's record (profile <profile>)
    - make git sign in to github.com as <owner> for the settings repo
    - <files line>
    - install apps and packages from packages/linux (uses sudo)
    - sync <path> on every <profile> machine
  ```

  `<profile>` is the name alone. The files line follows the fourth answer: `backup` →
  `copy <n> file(s) from the repo; files already here keep a .bak`, where `<n>` is the import check's count (its
  `<n> file(s) would change`), or `leave every file as it is: this machine matches the repo` when that count is 0;
  `stop` → `leave every file as it is`. `keep` with a diff that ran lists both sides:
  `copy this machine's <o> changed file(s) into the repo folder; mksync push sends them for review` when the diff's
  `OUT` plus `BOTH` plus `?` count `<o>` is above 0, then the `backup` line with the diff's `IN` count when it is above
  0 (keep's import takes those), and the match line when both are 0. `keep` after a failed diff (no counts)
  → `copy this machine's changed files into the repo folder; mksync push sends them for review`. Keep only exports into
  the clone: nothing is sent during setup. The sign-in line is there only when the run will have the `login` step
  ([Settings repo](#settings-repo), the owner's GitHub login). The install line is there only when the bootstrap will run (answered `y`, or
  `--bootstrap`). Each linked folder answered 1 or 2 adds one line, in question order:
  `sync <path> on every <profile> machine` (1) or `sync <path> only here` (2), `<path>` in `~/` form.

- **`Same as:`** always names `--profile`, then `--label <text>` for a new label, `--reach <value>` for a profile the
  run creates (asked, flagged or taken by `--yes`), then `--replace <name>` or `--name <name>`,
  `--claude`, `--mode`, `--existing`, `--alias <alias>` when there is one, ` --bootstrap` or ` --no-bootstrap` when the
  bootstrap was offered, then ` --linked-folder <~/path>=<choice>` for each asked linked folder whose answer isn't its
  suggestion (in question order), then ` --value-layer <KEY>=machine` for each `kept on` answered `2` (in question
  order, `KEY` bare as `--value` prints it), and ` --value KEY=VALUE` for every typed or `--value` answer (a guess
  reproduces itself). A flag answer that equals the suggestion isn't repeated, as a guess isn't, so the line run with
  `--yes` writes the same record and profile. `~/x=profile` prints as `'~/x=profile'` by the quoting rule below; quoted,
  a shell leaves the `~` alone, and the program reads `~/` itself. A
  token with a character outside `A-Za-z0-9._@/:+=-` is quoted whole in single quotes, `'` written `'\''` on Linux and
  macOS and doubled on Windows, with the typographic quotes U+2018 to U+201B PowerShell also reads as `'` (the Windows
  line targets PowerShell). On Windows a value holding `"` is left out, with
  one line after `Same as:`: `Same as: leaves out --value KEY (its value holds a ").` So is a value holding a space or
  tab that ends in `\`, which Windows PowerShell 5.1 hands on as an escaped quote:
  `Same as: leaves out --value KEY (its value ends in \ and holds a space).`
- **What differs.** Before question 4, setup runs the [import check](#import-check) and, when it finds changes, the
  [diff](#diff), which reads [the repo's history](#diff) when no [sync point](#sync-point) is recorded. It prints one
  line above question 4 (also when a flag answers it): with a sync point,
  `  <n> file(s) differ: <i> in, <o> out, <b> both.`; without one,
  `  <n> file(s) differ: <i> in, <u> unknown. No sync is recorded on this machine, so these were compared with the repo's history.`;
  after a failed diff, `  <n> file(s) differ; could not tell which side is newer.` A diff that leaves out a file for a
  missing value counts as failed. `<n>` is the diff's count (`<i> + <o> + <b>`, or `<i> + <u>` without a sync point,
  `<u>` being its `?` files); after a failed diff it is the check's `UPDATE` count. A `CREATE` never counts, since a
  file this machine lacks has nothing to overwrite, so a fresh machine gets no line. A count of 0 prints no line.
- **Question 4's suggestion.** Setup never suggests replacing this machine's changes. When the diff has an `OUT`,
  `BOTH` or `?` file, or failed while the check has an `UPDATE` line (an existing file would change), question 4
  suggests `2` (keep mine) in push mode and `3` (don't touch my files now) in pull-only mode, which can't keep.
  Otherwise it suggests `1` (back up and replace): every file that differs is `IN`, so the repo's version is newer, or
  the import only creates files. `--yes` without `--existing` takes the suggestion.
- **Guard block.** When the fourth answer is `backup` and the diff has an `OUT`, `BOTH` or `?` file, setup prints those
  diff lines after `Same as:` (and after the replace list, when there is one), then
  `  <n> file(s) changed on this machine since the last sync; back up and replace overwrites them (each keeps a .bak).`
  with a sync point, or
  `  <n> file(s) hold changes no repo version has; back up and replace overwrites them (each keeps a .bak).`
  without one. When the diff failed instead and the check has an `UPDATE` line, it prints
  `  Could not tell which side is newer; back up and replace may overwrite files changed here (each keeps a .bak).`
  `IN` lines never make a guard block, and `keep` or `stop` never do.
- **Replace list.** With no sync point, the fourth answer `backup` and an import that would update or replace at
  least one existing local file (the check's `UPDATE` lines), setup prints after `Same as:` (and its `leaves out` line
  on Windows) one blank line, then:

  ```text
  These files on this machine will be replaced (each keeps a .bak):
    ~/.config/parity/a.conf
  ```

  one local path per line, in the import check's order, in `~/` form, control characters escaped. A GNOME settings
  folder the import would load over (its backup goes to the state folder) reads as its dconf path then
  `(GNOME settings)`, e.g. `/org/gnome/desktop/interface/ (GNOME settings)`. Files the import only creates aren't listed. It
  isn't a guard block: it prints with `--yes` too, and `--yes` then applies when no guard block follows it. Its files
  are then all `IN`: older repo versions, which the repo has changed since.

- **Confirm.** `Save these choices and copy the settings? [Y/n] `, or `[y/N] ` after a guard block or the replace
  list. When the fourth answer is `stop`, nothing is copied, so the question is `Save these choices? [Y/n] ` (`stop` never makes a
  guard block or a replace list). A typed no prints `Stopped: nothing was written.` and exits 0, with no record,
  profile, bootstrap or import. An empty answer is yes at `[Y/n]` and no at `[y/N]`. End of input as the first read (every flag given) follows the [no-terminal rule](#no-terminal), since with no
  terminal, as under Claude Code's `!`, nobody answered. After an earlier answer it is no at either: it prints
  `Stopped: nothing was written. Run it again with --yes to apply without asking.` and exits 0, or the plain
  `Stopped: nothing was written.` after a guard block, where `--yes` refuses. `--yes` answers yes, also
  after the replace list, except after a guard block: there setup stops before anything is written with
  `ERROR: <n> file(s) changed on this machine since the last sync, and setup would overwrite them.` (without a sync
  point `ERROR: <n> file(s) hold changes no repo version has, and setup would overwrite them.`) and
  `Run mksync setup --existing keep to push them first, or run it without --yes to confirm.`, exit 1; after a failed
  diff, `ERROR: could not tell which side is newer; run mksync diff to see why, or run setup without --yes to confirm.`,
  exit 1. With `--mode pull-only`, which can't keep, the second line is `Run it without --yes to confirm.` A declined
  or unanswered confirm writes nothing, values included. This is the piped confirm; at a terminal the review is a
  menu instead (At a terminal).
- **At a terminal.** When stdin and stdout are both terminals and `TERM` isn't `dumb`, setup asks the same questions
  in the same words with their hint lines (The questions' words); piped runs never see this. When question 1 suggests
  a new profile, its list ends with that profile as one more numbered choice, `new: <name>`, marked as the suggestion,
  so Enter and its number both pick it; a piped run lists only the existing profiles. The review is a menu,
  `1) Run  2) Back  3) Change an answer  4) Don't run`, default `1`, or `4` after a guard block or the replace list.
  `Run` is the confirm's yes; `Don't run` is its no (`Stopped: nothing was written.`, exit 0). `Back` restores the
  answers from before the last asked question and asks it again, with its last answer as the default; back from the
  first asked question asks it again. `Change an answer` lists the asked questions, restores the answers from before
  the one picked and asks it, then walks the later questions: one still asked with a remembered answer its check still
  takes gets that answer without asking, a new one is asked, and a dropped one's answer is forgotten (answer 4 `stop`
  drops the bootstrap question); then the review again. With nothing asked (every answer from a flag), `Back` and
  `Change an answer` print `Every answer came from a flag; nothing to change here.` and show the review again.
- **Cancel and interrupt**, piped or at a terminal. Ctrl-C at a question or at the review prints
  `Cancelled: nothing was written.` on stdout and exits 130, nothing written. After a yes, the run steps go in this
  order, each only when this run has it: `profile`, `record`, `login` ([the owner's GitHub login](#settings-repo)),
  `push` (keep's export), `import` (not with `stop`, nor
  with the bootstrap chosen, whose script imports), `bootstrap`. Ctrl-C during a run step lets that step end (a
  program it started gets the Ctrl-C too and may stop at once), starts nothing after it, prints
  `Interrupted during <step>; not started: <steps>.` (`not started: none.` after the last step), and exits 130. A run
  step that fails keeps its `ERROR:` line and its exit code, and setup adds `Done: <steps>. Not started: <steps>.` on
  stderr after it (`none` for an empty list), e.g. a keep whose diff failed:
  `Done: profile, record. Not started: import.` The shared cases can't send a signal, so Ctrl-C is covered by spawned
  runs of the program (`src/app/setup.signal.test.ts`), not by a shared case.
- **Bootstrap.** On Ubuntu (the os-release `ID` is `ubuntu`), after question 4 and before the summary:
  `Also restore apps and packages from packages/linux (uses sudo)? [y/N] `; `y` chooses it, while an empty answer or
  end of input skips it. `--bootstrap` chooses it without asking, and `--no-bootstrap` or `--yes` alone skips it
  without asking; both flags together stop with `ERROR: --bootstrap and --no-bootstrap can't be used together.`, exit 2. Off Ubuntu `--no-bootstrap` is accepted and does nothing. The `stop` answer to question 4 never asks it. After
  the confirm and the record and profile are written, with `keep` setup runs keep's export as "Then" describes (and
  prints `Pushed into the repo folder; commit it with mksync push.`) before the script, while setup's terminal is still
  open; a failed export stops setup before the script with the export's code, the record and profile staying written.
  Then setup runs the script with `MKSYNC_SETUP_EXISTING` set to the fourth answer (and, with `keep`,
  `MKSYNC_SETUP_EXPORTED=1`; a script that gets `keep` without it, from an older program, runs `export` and prints the
  `Pushed into` line itself), and the script's import step does
  what "Then" says for it in place of its own import: `backup` and `keep` run `import --force` (with keep, the export
  is already done); `stop` prints
  `  SKIPPED    import (mksync setup --existing stop)` and runs no import. The steps after it (links, plugins,
  preview) see the restored files, and the script keeps the terminal for the import's questions. Setup ends with the
  script's exit code, and after it prints only the `Done.` line of "After the run" when the script exits 0; a failure leaves the record and profile in place. macOS and Windows never ask, and `--bootstrap`
  there is `ERROR: --bootstrap is Ubuntu only.`, exit 1, before the doctor. The installed program passes its
  own path to the script as `MKSYNC_PROGRAM`, and the script's import and preview run that program first, then
  `mksync` from `PATH`, then the clone's `./mksync`. A fresh machine whose bin folder is not on `PATH` yet still
  restores without Bun or Node.
- **Then**, after a yes, it writes the record and the profile. With the bootstrap chosen, the script acts on the fourth
  answer ("Bootstrap"); otherwise setup does: `backup` runs `import --force` (each
  file keeps its `.bak`); `keep`, with a diff that ran, runs `export` with `--only` for each file the diff labelled
  `OUT`, `BOTH` or `?` (without a sync point the diff reads the repo's history, so only its `?` files), prints
  `Pushed into the repo folder; commit it with mksync push.` (or `Kept on this machine; nothing to push.` when the
  export saved files only in this machine's private layers and copied none to the repo, such as a new setting kept
  in the profile ([New settings](#new-settings))), then runs `import --force`, which brings the `IN` files;
  when the diff labelled no such file, only the import runs and no `Pushed into` line prints; after a failed diff
  `keep` stops before any export with
  `ERROR: could not tell which side is newer; run mksync diff to see why, then run setup again.`, exit 1, the record and
  profile staying written; and when `--only` refuses a path (a layer added since the sync point) the whole export
  runs too; `stop` prints `Stopped: the record is written, no file was changed.` Exit 0, or the
  import's or export's code.
- **After the run.** Only when the record was written and setup exits 0 (after the import, keep's export and the
  bootstrap), it prints one line after exactly one blank line (the import's summary already ends with one, so nothing
  is added there): with `stop`,
  `Done. Your files were left as they are; mksync diff shows what differs.`; else on a push machine
  `Done. Next: mksync status any time; mksync push after you change a setting.`, and on a pull-only one
  `Done. Next: mksync status any time; mksync pull to take new settings.` Never after a no at the confirm, a failed
  import or export, or a `--yes` refusal.

A flag that can't be read stops before the scan, exit 2, like an unknown option: `ERROR: <flag> needs a value.`,
`ERROR: <flag> is repeated.`, `ERROR: <flag> must be one of <a>, <b>, <c>.` (the choices in the usage line's order).

Two answers are refused before anything is written, exit 1. A retired profile, named by `--profile` or typed at the
first question: `ERROR: profile <name> is retired; pick another name.` "Keep mine" (`--existing keep` or answer 2)
with a pull-only mode, since keep pushes first:
`ERROR: --existing keep pushes first, so it can't be used with --mode pull-only.`

A machine that already has a record stops without `--replace`:
`ERROR: this machine is already <name>; use --replace to take over another record.`, exit 1.

**Replace.** `--replace <machine>`, or taking the record the hostname suggests, takes over a record from the store: it keeps the name, profile, Claude mode,
`pullOnly` and module overrides, so the second and third questions aren't asked. `hostname` and `domain` take the
scan's, and the old pair goes to `replaced` with today's date. Each machine value is asked again, before the summary,
with a fresh guess for this machine as the suggestion (its rule's `suggest` sources, then its `defaultEnv`), else the
old machine's value (`old machine` in the summary), in the import's words without its header:
` <prompt> (<files>) [<value>]:` (a value no rule names shows its placeholder as the prompt). The old record's
alias is kept, pull-only included. A record not in the store, or retired, stops with
`ERROR: no machine <name> here; records are shared once the repo is private.`, exit 1 (while public the store holds
only this machine's own record, so only a moved disk can take one over). Until the first private push (phase 7) the
taken-over record and its profile are written to local state; the repo's `machines/` and `profiles/` are left as they
are.

#### `mksync machine list`

```text
mksync machine list
```

Prints the name of every machine record that isn't retired, one per line on stdout, in code-unit order, exit 0;
nothing when there is none. With [the repo store](#retire) it lists every record under the clone's `machines/`. While
the store is the state folder it knows only this machine's record, and stderr ends with
`Other machines: unknown until the repo is private and backed up.` A store that can't be read stops it as it stops
`machine show`. Any argument after `list` is exit 2: an option is `Unknown option: <arg>`, a word
`ERROR: unexpected argument <arg>.`. It reads; it never writes or asks, and it
reads no network.

#### `mksync machine show`

Prints the record, six lines, exit 0:

```text
machine   wk1-laptop
profile   work-1
os        windows
claude    Claude only
mode      push with a preview
modules   work-base, git, shell, vscode, claude (windows-terminal off on this machine)
```

`modules` lists the modules that are on, then in brackets each one the profile lists that is off and why, joined by
`; `: `<m> off on this machine` (the record's `remove`), `<m> off, <os> only`, `<m> off, profile <p> only` (the
module's `profiles`; with several names, `profile <a> or <b> only`), `<m> off by the Claude mode`. With none
on it says `none`. A retired record adds a seventh line, `retired   yes`. With no record:
`ERROR: no machine record here; run mksync setup.` on stderr, exit 1.

**Hostname check.** When the scan's OS, hostname or domain isn't the record's, `machine show`, `import` and
`import --check` print on stderr, before anything else, and go on:

```text
warning: the record says hostname wk1-laptop, this machine is wk1-new.
If this is a new machine, run: mksync setup --replace wk1-laptop
```

(`os` and `domain` likewise: `warning: the record says os <os>, this machine is <os>.`,
`warning: the record says domain <d>, this machine has <d>.` with `none` for `null`; one line per difference in the
order os, hostname, domain, then the `If` line once. The layers and modules follow the system the program runs on, not
the record's `os`, and an `os` difference alone only warns, push included: each system keeps its own state folder.)

**Push checks.** `export` stops with exit 1 before writing anything, on stderr, checking in this order (a hostname
or domain difference prints every difference line as above, as `ERROR:`):

```text
ERROR: this machine is retired.
ERROR: this machine is pull-only (see mksync machine show).
ERROR: the record says hostname wk1-laptop, this machine is wk1-new.
If this is a new machine, run: mksync setup --replace wk1-laptop
```

`export --preview` prints the same lines as `warning:` and goes on.

#### `mksync profile list`

```text
mksync profile list
```

Prints the name of every profile in the store `profile show` reads that isn't retired, one per line on stdout, in
code-unit order, exit 0; nothing when there is none. While the store is the state folder it knows only the profiles
made on this machine, and stderr ends with
`Profiles made on other machines: unknown until the repo is private and backed up.` A store that can't be read stops
it as it stops `profile show`. Any argument after `list` is exit 2: an option is `Unknown option: <arg>`, a word
`ERROR: unexpected argument <arg>.`. It reads; it never writes
or asks, and it reads no network.

#### `mksync profile show`

```text
mksync profile show [<name>]
```

Prints a profile from the store `profile retire` reads ([Retire](#retire), and its repo store), exit 0, never a
value:

```text
profile   work1
label     job 1 laptop
reach     profile (changes to shared settings stay in profile work1 unless you move them)
modules   work-base, git, shell, vscode, claude
values    <WORK_EMAIL>, <WORK_ORG>
layer     2 file(s): claude/settings.json, vscode/settings.json
```

- `<name>` defaults to this machine's record's profile. `label` prints only when the profile has one; a retired
  profile adds `retired   yes` last, as `machine show` does.
- `reach`: the profile's [reach](#profile-reach), from its file or, for a file without it, the default for its name:
  `profile (changes to shared settings stay in profile <p> unless you move them)` or
  `all (changes go to all machines by default)`.
- `modules` is the profile's own list, in its order; `none` with none.
- `values`: the profile's value keys with their `<` `>`, in code-unit order, never their values; `none` with none.
- `layer`: the entry `file`s the profile layer holds (a `dir` entry's as `<file>/<name inside>`), in the config's
  entry order, from the folder [`setting list --profile`](#mksync-setting-list) reads; `0 file(s)` with none.
- No `<name>` and no record: `ERROR: no machine record here; run mksync setup, or name a profile.`, exit 1. A
  profile not in the store: `ERROR: profile <name> not found: <path>`, exit 1, as retire's: `<path>` is
  `<state>/profiles/<name>.json` (the platform's separators) for the state store and `profiles/<name>.json` for
  [the repo store](#retire). An option is `Unknown option: <arg>` and a second positional
  `ERROR: unexpected argument <arg>.`, both exit 2.
- It reads; it never writes or asks, and it reads no network.

#### `mksync profile set`

```text
mksync profile set <name> --reach all|profile
```

Writes a profile's [reach](#profile-reach) into the store `profile show` reads, and prints
`Profile <name>: reach is now <value>.`, exit 0. It asks nothing: the change is one field, shown by `profile show`
and undone by setting it back.

- The same value again writes nothing and prints `Profile <name>: reach is already <value>.`, exit 0.
- No `<name>` or no `--reach`: `ERROR: profile set needs a profile and --reach: mksync profile set <name> --reach
  all|profile`, exit 2. `--reach` with nothing after it: `ERROR: --reach needs a value.`, exit 2; with a value other
  than `all` or `profile`: `ERROR: --reach takes all or profile.`, exit 2, as setup's; given twice:
  `ERROR: --reach is repeated.`, exit 2. An option other than `--reach` is
  `Unknown option: <arg>` and a second positional `ERROR: unexpected argument <arg>.`, both exit 2.
- **The old form** `mksync profile set <name> reach <value>` still works as before and prints on stderr first
  `warning: 'mksync profile set <name> reach <value>' is deprecated and will be removed. Use 'mksync profile set <name>
  --reach <value>'.` (the name and value as typed, escaped as error lines are). Its own errors keep their words: a
  field other than `reach` is `ERROR: profile set can only change reach.`, a value other than `all` or `profile` is
  `ERROR: reach must be all or profile.`, both exit 2 with no warning.
- A profile not in the store: `ERROR: profile <name> not found: <path>`, exit 1, as `profile show`.
- Writing the profile writes its other fields as they read, so a file without `reach` gets it with the rest
  unchanged. A file that can't be written: `ERROR: cannot write profile <name>: <reason>.`, exit 1.

#### `mksync profile compare`

```text
mksync profile compare
```

Compares the profile layers and suggests what could move to a shared [layer](#layers), exit 0. It suggests only: it
never writes or asks, and every profile stays as it is until you run a suggested `setting move`.

```text
Profiles compared: personal (linux), work1 (windows), work2 (windows)

Same in every profile (personal, work1, work2):
  claude  settings.json  model: "opus"
    mksync setting move claude/settings.json model --to base --dry-run

Same in every Windows profile (work1, work2):
  git  .gitconfig.local  core.autocrlf: true
    mksync setting move git/.gitconfig.local core.autocrlf --to os --dry-run

Same as the layers below:
  work2  vscode  settings.json  editor.tabSize: 2
    mksync setting move vscode/settings.json editor.tabSize --to base --dry-run

Different per profile: 14 setting(s), kept as they are.

Run each command on a machine of each profile named; drop --dry-run to move.
```

- **Profiles.** Every profile the store holds (the store [`profile show`](#mksync-profile-show) reads) that isn't
  retired and that a machine record the store holds names, unless that record is retired. A profile's OSes are its
  records' `os`, in the order `linux`, `windows`, `macos`. The first line names them in code-unit order, each with
  its OSes: `Profiles compared: <p> (<os>, …), …`, or `Profiles compared: none`. A profile left out because no record
  names it adds `Not compared (no machine record here): <p>, …` right after. While the repo is public the store holds
  only this machine's record, so only its profile is compared.
- **Settings.** What a profile layer sets, as [`setting list`](#mksync-setting-list) names it: a `json` key path (an
  array as one `[]` path, a keyed array's keys by their keyed paths), a `gitconfig` key, or a `whole` entry's file. A `mksync:remove` marker is no setting here.
  Only those three kinds are compared, as the ones `setting move` names: a `dir`, `import` or `dconf` entry and a
  profile's linked folders are left out. A profile **gets** an entry on an OS when the
  entry runs on that OS, the profile runs on it, and the entry's module is on for the profile there.
- **Same value.** Compared as the repo holds the files, so the same placeholder (`<WORK_EMAIL>`) is the same value: a
  `json` value by its compact JSON, an array by its items in any order, a `gitconfig` key by its values in order, a
  whole file by its bytes.
- **The sections**, in this order. A setting goes in the first of sections 1 and 2 that fits and in no other; section 3
  lists a profile's copy only when neither of those covers that profile:
  1. `Same in every profile (<p>, …):`, printed with two or more compared profiles. A setting that two or more
     profiles set, when every compared profile that gets its entry sets it to the same value. Suggests `--to base`.
  2. `Same in every <OS> profile (<p>, …):`, one per OS that two or more compared profiles run on, `<OS>` as the
     change block writes it (`Linux`, `Windows`, `macOS`). A setting that two or more of them set, when every compared
     profile that gets its entry on that OS sets it to the same value and runs on that OS only: the profile layer is
     read on every OS a profile runs, so an OS move would take the setting from its other OSes. Suggests `--to os`.
  3. `Same as the layers below:` A profile's setting that the base and OS layers already give it on each OS it gets
     the entry on: merged as an import merges them (removal markers included), the base and OS layers hold the same
     value there with the profile layer as without it. Moving it to the layer that gives it changes nothing for any
     machine and takes it out of the profile. Its lines start with the profile's
     name. Suggests `--to base` when the base alone gives the same value, else `--to os`.
  4. `Different per profile: <n> setting(s), kept as they are.` The settings no section lists, counted once each.
- **Lines.** A section lists its settings in the config's entry order, then by key path or name in code-unit order
  (section 3 by profile name first): `  [<profile>  ]<module>  <file>  <key>: <value>`, or `<name>  (whole file)` for
  a file. The value prints as `setting list` prints a cell: compact JSON with every value of the compared profiles and
  of this machine's record as its placeholder, cut past 40 characters, an array as `<n> item(s)`. Under each, the
  command: `    mksync setting move <file> [<key>] --to base|os --dry-run`, `<file>` the entry's `file` and `<key>` in
  single quotes when it holds anything but letters, digits and `._-[]`. A key that holds a single quote or a
  character `setting list` escapes can't be written on that line, so it is only counted.
  An empty section prints `  (none)`. A blank line goes between sections.
- **The end.** `Run each command on a machine of each profile named; drop --dry-run to move.` when a section lists
  anything. While the repo is public, then a blank line and `Other profiles: unknown while the repo is public.`
- **Usage.** Any argument after `compare` is exit 2: an option is `Unknown option: <arg>`, a word
  `ERROR: unexpected argument <arg>.`. It reads no network but the visibility
  lookup `setting list` makes.

#### Retire

```text
mksync machine retire <name> [--yes]
mksync profile retire <name> [--yes]
```

Retiring sets `retired: true`; nothing is deleted. Each asks first, and `--yes` answers:

```text
Retire machine wk1-laptop? It can't push after this. [y/N]
Retire profile work-1? A first run won't offer it after this. [y/N]
```

The question is printed with one space after it and no newline. Yes prints `Machine <name> retired.` (`Profile <name> retired.`), exit 0. No or an empty answer prints
`Nothing retired.`, exit 1; end of input follows the [no-terminal rule](#no-terminal) (it is the only question). Already retired: `Machine <name> is already retired.` (`Profile <name> is already retired.`), exit 0, nothing asked or written. A machine not in the store:
the `no machine <name> here` error above, exit 1; a profile not in the store:
`ERROR: profile <name> not found: <path>`, exit 1, where `<path>` is `<state>/profiles/<name>.json` (the platform's
separators) for the state store and `profiles/<name>.json` for the repo store. A profile still used by a record that isn't
retired is refused, naming the first such record by name:
`ERROR: profile <name> is used by machine <machine>; retire or move that machine first.`, exit 1. A retired profile
isn't listed by `setup`; a retired machine isn't offered for `--replace` and can't push.

**The repo store.** When `machine.json` is the pointer `{"name": <name>, "home": "repo"}` (written by the
[first backup](#public-repo-guard)), both commands read and write `machines/<name>.json` and
`profiles/<name>.json` in the repo; the state folder is left as it is. A run reads only its own record,
`machines/<name>.json`, so another machine's broken record doesn't stop it; only `profile retire`'s "used by" reads
every record under `machines/`. A repo record or profile that can't be read stops any command with
`ERROR: <repo path> can't be read: <reason>.` and exit 2, before anything is written; `<reason>` is the record's or
profile's own (`not valid JSON`, …), or for a file that can't be opened `a folder in its place` or
`no read permission`. A profile the clone doesn't hold is named repo-relative, as every repo-store line is:
`ERROR: profile <name> not found: profiles/<name>.json` (shared cases `pointer-profile-show` and
`pointer-profile-retire-missing`). A push commits the store's changes with the rest (the record, its profile, their
layer folders), including the public name the first push saves in the record (shared cases `commit-private-store`,
`commit-private-alias`; `commit-public-store-outside` while public).

### Public-repo guard

Until the repo is private, profiles, records and values never reach it.

**Visibility.** The guard judges where a push goes: every push URL of `origin` (`git remote get-url --push --all
origin`), each judged as below. Any public URL makes the repo public; it is private only when every URL reads
private. With no push URL, `MKSYNC_VISIBILITY` answers, as for any other origin; a git failure other than a missing
origin reads the visibility as unknown, whatever the variable says. For an origin on `github.com`: `gh repo view github.com/<owner>/<repo> --json visibility` when `gh` is signed in, otherwise
`GET https://api.github.com/repos/<owner>/<repo>`; each gets 5 seconds. A `gh` that fails or runs past its 5 seconds
can't tell, and the API is asked; any API failure (no network, no answer in time, an unknown value) counts as public. An owner must start with a letter or digit; a `github.com` origin that doesn't parse is public. An SSH origin
(`ssh://[user@]host[:port]/path` or `[user@]host:path`) on another host name is resolved with `ssh -G <host>`: an alias
whose `hostname` is `github.com` is asked as `github.com`; a host starting with `-`, or a failing `ssh -G`, is public.
For any other origin, `MKSYNC_VISIBILITY` (`private`, anything else or unset is public); the variable is never read for
`github.com`, directly or through an alias.

**Held.** While public and with a record, `export --preview` ends with the local files a private push would add, sorted:

```text
held until the repo is private: 2 file(s)
  machines/wk1-laptop.json
  profiles/work-1.json
```

The preview's diff and its count of files sent leave out paths under `profiles/` and `machines/` in any letter case,
as the guard below folds them.

**Refused.** While public, `export` stops with exit 1 before writing anything when the clone already tracks a path
under `profiles/` or `machines/` (in any letter case, as a case-insensitive file system sees them; each path is shown
as tracked), two lines per path, sorted:

```text
refused: the repo is public, so machines/wk1-laptop.json can't be pushed.
It is kept on this machine and goes in with the first push after the repo is private.
```

The record checks run first, then this one. While public, a clone whose tracked files can't be listed (`git ls-files`
fails or git can't start) stops `export` the same way, exit 1:
`ERROR: can't list the clone's files, so the public-repo guard can't check them.` A private repo needs no listing.
A folder with no `.git` isn't a clone and tracks nothing, so nothing is refused.

**The first backup.** When the guard reads private and the record isn't the pointer yet, `export --preview` ends with
the files a first backup would add, sorted, in place of the held line:

```text
First backup: profiles and machines
  machines/wk1-laptop.json
  profiles/work-1.json
```

The list holds the record, its profile, and every file in their layer folders (`<state>/machines/<name>/` as
`machines/<name>/…`, `<state>/profiles/<profile>/` as `profiles/<profile>/…`). `export` writes them into the repo,
after the entries, each with an `ADDED` or `MODIFIED` status line and its repo path as the label. When the repo already
holds `profiles/<profile>.json`, the two copies are merged: modules joined in the repo copy's order then this
machine's new ones, `destinations` joined, `retired` if either says so. The files are read after the export's own
writes, so a layer file or destination the same export adds is in the backup; a path the export already printed a
status line for isn't printed again. A value or destination the two copies set differently is asked, once per key, in
key order, after the [push preview](#push-preview) block and the
[new-setting](#new-settings) questions, and before any write:

```text
<YOUR_EMAIL> differs on profile work-1:
  repo:         jane@work1.example.com
  this machine: jane.doe@work1.example.com
Keep which? 1) the repo's  2) this machine's [1]
```

The question is printed with one space after it and no newline; answers are read as [`setup`](#mksync-setup) reads
them (`Pick 1 to 2.`), from the same input as the new-setting questions, and `--yes` keeps the repo's without asking.
A destination is shown by its layer slot. When
every file is written, `<state>/machine.json` becomes `{"name": <name>, "home": "repo"}`; from then on the record, the
profile and both layer folders are read from the repo, and every state write in this contract goes to the repo's
copy. A write that fails prints `ERROR: first backup stopped at <repo path>: <reason>.`, puts back the files this
backup already wrote (removes the ones it added, restores the earlier text of the ones it changed), leaves
`machine.json` as it was, and the export exits 1. A path that runs through a symlink in the clone (`machines/` itself,
or a layer file) stops it before any write with `<reason>` `a symlink`. A symlink in the state's layer folders
(`<state>/machines/<name>/`, `<state>/profiles/<profile>/`), or a file there whose bytes aren't UTF-8 text, stops it
before any write too, with the state path in place of the repo path, `<reason>` `a symlink` or `not UTF-8 text`, and
exit 2, as any state file that can't be read. A write of the export itself that fails ends the export with exit 1 and
no backup. A record already in the pointer form has no first backup.

### Push preview

The push side shows its changes grouped by who receives them, widest first. `export --preview` prints the block after
its status lines and before the `--stat` summary; `export` prints it before it writes. It prints only when at least
one change or new setting is found, so a run with nothing to send looks as before.

```text
Changes on wk1-laptop (profile work-1):

All machines
  1  M  vscode  settings.json     editor.fontSize: 14 -> 15
Windows machines
  2  M  git     .gitconfig.local  1 line(s) changed
Profile work-1
  3  +  claude  settings.json     permissions.allow[]: "Bash(work-tool-1 status)"
This machine only
     (none)
```

- **Header.** `Changes on <machine> (profile <profile>):` from the record, then a blank line. With no record:
  `Changes on this machine:` and only the first two groups (there's no profile or machine layer).
- **Groups,** in this order, each always printed: `All machines` (base), `<OS> machines` for this machine's OS
  (`Linux machines`, `Windows machines`, `macOS machines`), `Profile <profile>`, `This machine only`. An empty group is
  one line `(none)`, indented to the kind column. A change belongs to the group of the layer it's written to
  ([Layers](#layers)).
- **Lines:** two spaces, the number, two spaces, the kind (`M` changed, `+` added, `-` removed), two spaces, the module,
  two spaces, the file, two spaces, what changed. The number is right-aligned to the widest number in the block; module
  and file are padded to the widest in the block. Numbers run from 1 in display order across all groups, then on
  through [New settings](#new-settings).
- **The file** is the entry's `file` without its first folder (`claude/settings.json` → `settings.json`,
  `claude/docs/token-routing-map.html` → `docs/token-routing-map.html`); an `import` side file is its resolved
  `importName` (`CLAUDE.work-1.md`); a file inside a `dir` entry is `<file>/<name inside>`.
- **What changed.** For a `json` entry, one line per key path or array item: `<key path>: <old> -> <new>` (`M`),
  `<key path>: <value>` (`+`, `-`), an array item as `<path>[]: <item>`. Values are compact JSON (`"text"`, `14`,
  `{"a":1}`); one longer than 60 characters shows its first 57 and `...`. A `gitconfig` entry has the same lines, one
  per key path (`core.editor: "vim" -> "code"`); a key's value is the value git reads (quotes, escapes and a
  trailing comment taken out; `true` for a bare key): one value for a key with one line, an array for one with several. For a whole file, base text or side file:
  `<n> line(s) changed`, `<n>` the larger of the lines added and removed by a line diff; a file new to its layer is
  `+` with `new file, <n> line(s)`. A `dir` entry's file is a whole file.
- **Order.** Groups as above; inside a group, the config's entry order, then key path in code-unit order, `-` before
  `+` for one path.
- **Values are the sanitized text,** as the layer will hold it: `<YOUR_EMAIL>`, never the value.
- **The OS note.** A line under `All machines` whose entry skips an OS (its `os`, else its module's, names fewer than
  every OS) ends with two spaces and `(<os>, <os> only)`, the entry's OSes as the config lists them:
  `  1  M  claude  CLAUDE.md  19 line(s) changed  (linux, macos only)`. The other groups and new settings have no note.

Moving a change to another group ("Move a change?") comes with `mksync push` in phase 8; the numbers are already its
handles.

### New settings

A new key or a new array item in a `json` entry has no layer yet ([Layers](#layers)). With a record,
the push side lists it after the groups and asks where it goes. This holds for an entry with one layer too (a
`claude/settings.json` with only the common layer): the one present layer is the answer only without a record, so a
work profile's keys stay in its local state unless the answer says otherwise. The [preview](#push-preview) and the
[diff](#diff) plan each new setting for its suggestion, as `--yes` does:

```text
New settings
  4  +  vscode  settings.json     chat.agent.enabled: true
     Where does it go? 1) all machines  2) Windows machines  3) profile work-1  4) this machine [3]
```

- Choice 1 is the base, 2 this machine's OS layer, 3 the profile, 4 the machine. The suggestion in brackets is
  `3` (the profile) on every profile, whatever its [reach](#profile-reach): a new key or item is where private text
  and machine-only paths arrive, so it goes wider only when the answer says so.
- **A setting that names a file.** A value can name another file: a `~/…` or `<HOME>/…` path in a string of a `json`
  entry, found as the [import check](#import-check) finds references. When some machine of `all machines` wouldn't get
  that file, a line per file goes between the setting's last line and its question:

  ```text
  New settings
    1  +  parity  settings.json  delta[]: "~/.config/parity/hook.sh"
       names ~/.config/parity/hook.sh (parity: Linux machines only)
       Where does it go? 1) all machines  2) Linux machines  3) profile work-1  4) this machine [2]
  ```

  - The machines that get a file are its entry's OSes (the entry's `os`, else its module's, and only the OSes whose
    `localPaths` name the path) on its module's `profiles`. The words are `<OS> machines`, `profile <p>`, or `profile
    <p> on <OS> machines`, several OSes or profiles joined with ` or `, after the module of the first entry that names
    the path.
  - A group fits when every machine it reaches gets the file. `all machines` reaches the setting's own entry's OSes on
    every profile its module is on for, `<OS> machines` this OS on those profiles, `profile <p>` the setting's OSes on
    profile `<p>`. `this machine` always fits.
  - The suggestion stays `3` when the profile fits every file the setting names; otherwise it is the widest group that
    fits, `4` at the narrowest. A path's items share one question, so it is built from every file they name.
  - A path no entry names prints `names <path>, which mksync doesn't sync` and suggests `4`. Nothing stops: the
    setting may name a file kept by hand.
  - `--yes` takes that suggestion; its block prints no note, as it prints no question.
- **A setting sent wider than its file.** After the last answer and the last [move](#move-a-change), beside the
  [profile-value rule](#profile-values) and on a machine with a profile, every write bound for the base, an OS layer or
  the profile is read for the
  files it names that its layer's file didn't name before the run. When some machine of that layer's group doesn't
  get such a file, the export (and the push) stops before anything is written, exit 1, with one line per file after
  the block or the last question:

  ```text
  ERROR: change 1 names ~/.config/parity/hook.sh, which only Linux machines gets; send it to Linux machines or narrower.
  ```

  The change is the block's number for the line that shows the path, else the new setting that names it, else the
  file's first change. The group named is the widest that fits; when only this machine fits the line ends
  `keep it on this machine.` This covers an answer, a move, a change a profile with reach `all` sends to the layer
  that holds it, and a first push's `s`. A path no entry names doesn't stop. `mksync preview` stops the same way.
- A key or array item whose path has a destination in the profile's `destinations` isn't new: it goes there without
  asking and is listed in that layer's group.
- **Asking.** `export` asks each new setting in number order. A path's new items are listed together on consecutive
  lines, and `export` asks once, after the path's last line; the answer covers all of them, and the question names
  their numbers: `Where do 2 and 3 go?` (`Where do 2, 3 and 4 go?`) in place of `Where does it go?`. The question is
  printed with one space after it and no newline; answers are read as [`setup`](#mksync-setup) reads them: an empty
  answer or end of input takes the suggestion, an answer that isn't `1` to `4` prints `Pick 1 to 4.` and asks again.
  An answer numbered lower than the suggestion (a wider group) asks first, after the indent, with one space after it
  and no newline:

  ```text
  That's wider than the suggestion (<suggestion's words>). Send it to <choice's words>? [y/N]
  ```

  `y` takes the answer; anything else, Enter or end of input asks the question again. `--yes` takes every suggestion
  without asking; the block still prints, with no question line.
- **The answer is stored.** The setting is written to the chosen layer (a missing layer file is created, `ADDED`). For
  an array item, the destination key `<module> <file>: <path>` also goes into the profile's `destinations` with the
  layer slot (`base`, `os`, `profile`, `machine`), so the next item there isn't asked; the file is the entry's `file`
  as the block shows it, after its module folder, so the same path in another file is a different key
  (`parity settings.json: delta[]`). The profile is written with its backup, as every state write. With a pointer
  record that profile is the clone's `profiles/<profile>.json`, and the export lists that write
  (`MODIFIED profiles/<profile>.json`) and counts it, as the first backup does; an import's write to the clone's
  record prints no line. A new key's answer isn't stored: the key now has a layer.
- **The preview** never asks: in place of each question, after the path's last line and its `names` lines, it prints
  `     goes to: <choice> (asked by mksync export)`, `<choice>` the suggestion's words (`profile work-1`). Its status
  lines show the writes `export --yes` would make, the suggestion's layer included (`ADDED profiles/work-1/<file>`
  when that layer file is new).
- `--preview` with `--yes` stops with `ERROR: --preview and --yes can't be used together.`, exit 2, before anything
  runs.
- With no record nothing is asked: the [`needs a destination`](#layers) `ERROR` stays. A new file in a
  `dir` entry isn't asked either; it goes to the entry's latest layer.

### Move a change

A profile whose [reach](#profile-reach) is `profile` narrows by default: every change export would place in the base or OS
layer (a changed JSON key or item, a changed git config key, a whole file, an `import` side file) is moved to the profile layer before the push
block prints, through the same move as below. After the first block, one line:

```text
  Kept in profile <p>: <n> change(s) to shared settings; move one to send it wider.
```

"Move a change?" can still send any of them to "all machines" or "<OS> machines". `--yes` keeps them in the profile.
With the layers in local state and no private repo's first backup, the profile copy stays on this machine: the export
summary says so, and with nothing else to send the push ends with `Nothing to send: the changes stay on this machine.`
and opens no PR. On reach `all` changes go to the layer that holds them. A removal (`-`) isn't moved, nor is a file of a
`dir` entry, which has no profile copy. A move the rules below refuse stops the push with its error, so nothing is sent
wider without a word. `mksync preview` shows the same narrowed block; `export --preview`, like `export`, doesn't narrow.

A work machine doesn't remove a shared setting by accident. A removal (`-`) of a key or item a shared layer holds, from
a profile whose reach is `profile`, can't move, so the push asks after the block, and after the "Move a change?"
questions below, once per removal in number order:

```text
  Change <n> removes <path> on this machine. Remove it from <group> too? [y/N]
```

`<path>` is the key path (`editor.fontSize`; an array's path ends in `[]`; a keyed item's is
`<array>[<field>=<value>]`), or the file for a whole file, with each
control or format character shown as `\u{<hex>}`; `<group>` is `all machines` or `<os> machines`, in lower case. A
removal of a `dir` entry's file isn't asked ("Open" in `docs/design-layers.md`). Yes sends the removal to the shared
layers, as on reach `all`. No, or end of input, keeps it for the other machines: the push writes a
[`mksync:remove`](#layers) item for the key or item into the profile layer's file (creating it, with `ADDED`, when the
profile has none) and prints

```text
  Removed for profile <p> only; <group> keep <path>.
```

after the answer, then a blank line, and sends the rest. For a `gitconfig` entry the marker is a `#mksync:remove <name>`
line at the end of the key's section in the profile layer, after the section header written as the shared layer writes
it when the profile layer lacks the section; the shared layer keeps every line of the key. The question's `<path>` is
the key path (`credential "https://github.com".helper`). `--yes` answers no to each: after the block, one
`Removed for profile` line per removal, in number order, then a blank line. A whole file has no marker, so no (or
`--yes`) on a whole file's removal still stops the push with exit 1 before anything is written:

```text
  Nothing sent: restore <path> on this machine, or remove it on a personal machine.
```

A removal on reach `all` is sent as today.

`mksync push`, with a record and without `--yes`, asks after the block and the new-setting questions:

```text
Move a change? Type its number, or press Enter to go on:
```

- A number from the block asks `Move it to? 1) all machines  2) <Os> machines  3) profile <p>  4) this machine
[<current>]`, where `<current>` is the number of the group the change is in. Any other answer to either question
  prints `Pick 1 to <n>.` and asks again; an empty answer or end of input to the first one goes on. End of input to
  either question ends its line, so the output after it starts on a line of its own.
- A `json` key moved to a narrower group is written into that group's layer and left as it was in the old one: the
  narrower layer now overrides it for the machines it covers. Moved to a wider group, it is written into the new
  layer and removed from the old one, unless a layer between the two sets it, which would win once it's gone; then the
  old layer keeps it. A whole file, or an `import` side file, moves as a whole, under the same rule: a wider move
  past a layer that has the file keeps the old copy, and a narrower move past one is refused with
  `a layer narrower than <layer> has the file`. A removed setting or file has nothing to place, so moving it prints
  `change <n> removes a setting; it can't move.` Either refusal stops the push with exit 1 before anything is written.
- **A gitconfig change moves key by key.** A change line of a `gitconfig` entry names one key (`<section>[
"<subsection>"].<name>`), and a move takes every line of that key in the source layer. The move follows the `json`
  rules above:
  - **Narrower:** the target layer's lines for the key are replaced in place, at its first line. If the target has
    none, the lines go at the end of the key's section, or after a new header (written as the source writes it) at
    the end of the file. A `#mksync:remove <name>` for the key in the target goes. The source stays as the repo holds
    it.
  - **Wider:** the target gets the lines the same way. The source loses them, unless a layer between the two sets
    the key. A section the removal leaves with no key and no `#mksync:remove` line loses its header too, like an emptied JSON
    object. Its comment and blank lines stay. A file's byte order mark goes to the next line kept when the first header leaves.
  - **Comments travel with the lines:** a comment after a moved key or header on the same line goes with it.
  - **Same merged result:** the merged keys of every layer must be the same before and after the move. Otherwise
    the move is refused with `moving <path> to <layer> would change the merged result`. That covers a layer between
    that sets the key differently or removes it with a marker.
  - **Invalid layer:** a layer git can't read is refused with `not valid git config: <repo path>`.
- On this machine, the merged result of every file is the same after a move as before it; only who else receives the
  change differs. A `json` move that would change it (a layer between the two, or a narrower one, setting the same key
  differently) is refused with `moving <path> to <layer> would change the merged result`, and the push stops with
  exit 1 before anything is written; the path in that message (and in `no value at <path>`) prints with each control
  character as `\u{<hex>}`. A key is found by its own key path, so a name holding a `.` (`"[python]"` >
  `"editor.formatOnSave"`) moves whole. A move that removes the last key of an object removes the emptied object too,
  and a layer file only the export created that a move leaves as `{}` isn't written. A `gitconfig` layer file only the
  export created that a move leaves with no key and no `#mksync:remove` isn't written either; one that already exists in
  the repo is written empty, as a `json` layer keeps `{}`. A narrower move leaves the source as the repo holds it,
  its `#mksync:remove` lines included.
- A layer file a move creates prints its `ADDED` or `MODIFIED` line right after its entry's other lines, before any
  `ORPHAN` line.
- The block prints again after each move, with the change under its new group and its number kept. A change's number
  is set once, when the block first prints, and stays with it through every move; new settings keep theirs too. A group
  lists its changes in number order, so a moved change can appear between higher numbers, and typing a number always
  names the same change.
- The [profile-value rule](#profile-values) and the [guard](#public-repo-guard) run after the
  last move, so moving a change to `profile <p>` lets a refused value through.
- `--yes` and a machine without a record never ask; nothing moves but a work profile's narrowing above.

### Profile values

A profile's values don't leave the profile. Before the push side writes anything, each layer text bound for the base
or an OS layer is searched, after sanitize, for every non-empty value of the record's profile, ignoring case. The values searched are the profile's
with those the run saves to it, so a value [inferred](#sanitize-and-hydrate) in this run is searched like a saved one.
A value is a hit only as a whole token: the character just before it and the one just after it, when there is one,
are not ASCII letters or digits. So a profile value `A4` is a hit in `"team": "A4"` and `team-A4_tools` but not in
`#A4B3C2` or `pa4ge`. A hit stops the run with exit 1 before any write, two lines per hit, ordered by change number then
placeholder. The change number is the one the change block above prints for that change:

```text
refused: change 1 (vscode settings.json) holds a value of profile work-1 (<YOUR_EMAIL>) and would reach all machines.
Move it to "profile work-1", or put <YOUR_EMAIL> in the file instead.
```

`would reach` names the group in lower case (`all machines`, `linux machines`). The message names the placeholder,
never the value. `export --preview` prints the same lines after the block and exits 1. A refusal line that names a setting (`setting
move`) names a `gitconfig` key as the listing prints it, never as typed. Each value is searched in the
forms sanitize replaces: as it is, with its backslashes doubled, and for a `json` entry as a JSON string body (`\\`,
`\"`); a `json` entry's text is also searched with every escape read back in one pass (`\n`, `\t`, `\"`, `\\`, `\/`,
`\uXXXX`), so a value right after a `\n` is still a whole token. An `import` entry with no
`importName` is still searched, its hit named by its repo path. A `gitconfig` entry is searched as its raw text and as its
decoded text, one line per key, `<key path> = <value>`, with the value as git reads it: adjacent quoted parts joined
(`"gw.exa""mple.invalid"`), a line continued with a backslash at its end joined to the next, a backslash in a
subsection name dropped (`[url "gw.exa\mple.invalid/"]`), and a comment after a header or a key left out of the
decoded text but kept in the raw one. A layer git can't read is searched as raw text only. Sanitize doesn't rewrite
a split value, so the refusal is the fix. The machine's values aren't searched. This is not a
guarantee: a value written another way, or another profile's value, is the [leak scan's](#export-preview) job.

### Statusline

`mksync statusline` replaces `~/.claude/statusline.sh`: Claude Code runs it with its JSON payload on stdin, and it
prints one line on stdout and exits 0, whatever fails. It takes no options or arguments (any is `Unknown option:
<arg>`, exit 2) and prints nothing on stderr. The synced `settings.json` runs `mksync statusline`.

**Payload fields** (missing, `null` or a payload that isn't JSON: empty): `model.display_name`, `workspace.project_dir`,
the directory (`cwd`, else `workspace.current_dir`, else `workspace.project_dir`), `cost.total_cost_usd`,
`context_window.remaining_percentage`, `context_window.used_percentage`, `context_window.total_input_tokens`,
`context_window.context_window_size`, `context_window.current_usage.cache_creation_input_tokens` and
`cache_read_input_tokens` (0 when missing), `output_style.name`, `session_id`.

**Context-window file.** When `session_id` matches `^[A-Za-z0-9_-]+$` and the window size is digits only, the size and a
newline are written to `<CTX_WINDOW_DIR>/<session_id>` (default `~/.claude/state/ctx-window/`, folders created). A
failed write is ignored.

**Sections,** in this order, joined by `ESC[90m|ESC[0m` (a gray bar); each is wrapped in its color and `ESC[0m`, and
left out when empty or when what it reads fails. Colors: gray `ESC[90m`, cyan `ESC[96m`, green `ESC[92m`, yellow
`ESC[93m`, dim yellow `ESC[33m`, red `ESC[91m`, magenta `ESC[95m`, blue `ESC[94m`.

| Section          | Text                                                                                                                                                                                                                                                                                                  | Color                                     |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Time             | local `HH:MM`                                                                                                                                                                                                                                                                                         | gray                                      |
| Model            | the display name                                                                                                                                                                                                                                                                                      | cyan                                      |
| Virtual env      | `.venv` when the project folder has a `.venv` folder and a `pyproject.toml`; else the last part of `VIRTUAL_ENV`; else `conda:<CONDA_DEFAULT_ENV>`                                                                                                                                                    | green                                     |
| Project type     | the first of `pyproject.toml` `Python`, `package.json` `Node.js`, `Cargo.toml` `Rust`, `go.mod` `Go`, a `*.csproj` or `*.sln` `.NET`, in the project folder                                                                                                                                           | blue                                      |
| Directory        | the directory's last part, split on `/` or `\` (one trailing separator dropped)                                                                                                                                                                                                                       | yellow                                    |
| Git branch       | in the directory (or the working folder when there's none): the branch, `*` when `git status --porcelain` lists anything, ` ↑<n>` and ` ↓<n>` against the upstream when not 0, then a space and the last commit's age from `%cr` shortened (`3 hours ago` → `3h`; `y`, `mo`, `w`, `d`, `h`, `m`, `s`) | magenta                                   |
| Git changes      | `(+<ins>,-<del>)` summed over staged and unstaged `--numstat` (binary files skipped) when either is not 0, then `<n>?` for untracked files, space-separated                                                                                                                                           | yellow                                    |
| Cost and context | `Cost: $<cost to 2 places>` (green under 0.5, dim yellow to 2, red above), then ` ESC[90m                                                                                                                                                                                                             | ESC[0m ` when both, then the context part | per part |
| Cached           | `Cached: <tokens>`, cache creation plus cache read, when above 0                                                                                                                                                                                                                                      | cyan                                      |
| Load             | `Load: <1-minute load average>` from `/proc/loadavg`                                                                                                                                                                                                                                                  | cyan                                      |
| Memory           | `Mem: <used>G/<total>G`, one decimal, from `/proc/meminfo` (`MemTotal` minus `MemAvailable`, in GiB)                                                                                                                                                                                                  | cyan                                      |
| Output style     | the style name, unless it's `default`                                                                                                                                                                                                                                                                 | blue                                      |
| Worker mode      | `WORKER` when `~/.claude/state/worker-mode` exists                                                                                                                                                                                                                                                    | green                                     |

- **Context part.** The percent left is `remaining_percentage` rounded, else 100 minus `used_percentage`, rounded.
  Color: green above 60, dim yellow from 30, red below. Text: `Context: <bar> <used>/<size> (<pct>%)` when both token
  counts are there and the size isn't 0, else `Context: <bar> <pct>%`. The bar is `[` plus one `█` per full 10 percent
  left (0 to 10) and `░` for the rest, plus `]`. The part ends with a space, dim yellow `CLEAR` and `ESC[0m`
  (so the part ends with two resets) when the tokens used reach the clear limit: `CONTEXT_CLEAR_AT`, or 70% of the
  window size when that's smaller. `CLEAR` is opt-in: with `CONTEXT_CLEAR_AT` unset, `0` or not a whole number, the
  part has no mark. The Linux layer of `claude/settings.json` sets it to `200000` in its `env`, which Claude Code
  passes to the status line and hooks.
- **Token counts:** `1.5k`, `2M`: one decimal over 1000 (`k`) and 1000000 (`M`), a trailing `.0` dropped; below 1000
  the number rounded.
- **Rounding** is C's `printf` on a double, the cost's 2 places included: the value as stored rounds to the nearest,
  and only an exact tie goes to the even digit. `1050` tokens is `1.1k` (1.05 is stored a little above), `1250` is
  `1.2k`, a cost of `0.125` is `0.12`.
- **No section at all:** `Statusline data unavailable`.
- **Windows:** Load and Memory are left out.
- **Test overrides,** as `SYNC_HOSTNAME` is for the scan: `SYNC_NOW` is the time text, `SYNC_LOAD` the load text,
  `SYNC_MEM` the memory as `<used>/<total>`, each in MiB, or in GiB with a `G` (`1280/2048`, `1.2G/2G`), shown as
  the Memory section shows `/proc/meminfo`, and `SYNC_GIT=none` leaves out both git sections.

## macOS

`mksync` runs on macOS as the compiled `mksync-darwin-arm64`; it needs no bash or `jq` of its own. The installer and the
leak scan are bash scripts, so macOS still needs Homebrew. The reasons and the options weighed are in
[macos-research.md](archive/macos-research.md). macOS is tested in CI only (`macos-checks`).

- **Skipped**: dconf entries (`SKIPPED`, as on Windows), the [package drift](#package-drift) report, and
  `bootstrap/linux.sh`.
- **Front door**: the status's OS is the version `sw_vers -productVersion` prints. `doctor` adds a `brew` line after
  `git` (`MISSING brew: install from https://brew.sh`), and its install hints name `brew install …`. `setup` has no
  bootstrap question, and `--bootstrap` stops with `ERROR: --bootstrap is Ubuntu only.`, exit 1, as on Windows.
- **`install.sh`**: without `brew`, it stops with `ERROR: install Homebrew first: https://brew.sh`, exit 1. A missing `jq`
  or Homebrew bash 4.4 gets `Install with Homebrew: brew install bash jq [Y/n]`, never `sudo`. End of input is no, as
  at the apt question: it installs nothing and exits 1. The program download, the `PATH` hint and `mksync setup` work
  as on Linux. It reads `SYNC_OS` as `mksync` does ([Which system](#which-system)).
- **Layout**: `dotfiles/macos/<tool>/` holds macOS-only files. Files shared with Linux live in `dotfiles/common/<tool>/`
  with `"os": ["linux", "macos"]` ([layout.md](layout.md)).

## Known differences

`mksync` keeps a difference between systems only where the system forces one. Each row below is one; every other rule
on this page holds on Linux, macOS and Windows alike. The two old engines' own differences went with them at the
cut-over (tag `two-engines-final`).

| Behavior                                             | Linux                                                  | macOS                                       | Windows                                                          |
| ---------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------- | ---------------------------------------------------------------- |
| Exclude patterns                                     | case-sensitive                                         | case-sensitive                              | case-insensitive: the file system decides                        |
| Shared files without rules ([Compare](#compare))     | byte for byte                                          | byte for byte                               | CRLF folded to LF: Git on Windows may check a file out with CRLF |
| `dotfiles/windows/` text files ([Compare](#compare)) | not synced here                                        | not synced here                             | compared with CRLF folded to LF, written byte for byte           |
| `merge: dconf`                                       | supported                                              | validated, `SKIPPED`                        | validated, `SKIPPED`                                             |
| [Package drift](#package-drift)                      | supported                                              | prints nothing                              | prints nothing                                                   |
| File modes                                           | kept                                                   | kept                                        | not kept: Windows has none                                       |
| `.user-values.json` access                           | mode 600                                               | mode 600                                    | no inherited access                                              |
| `mksync setup`                                       | offers the bootstrap on Ubuntu; `--bootstrap`          | no bootstrap question; `--bootstrap` errors | no bootstrap question; `--bootstrap` errors                      |
| `mksync doctor`                                      | adds the `drift` line                                  | adds `brew`                                 | `bash` hint names Git for Windows                                |
| `mksync` on `PATH`                                   | `~/.local/bin/mksync`                                  | `~/.local/bin/mksync`                       | `%LOCALAPPDATA%\mksync\mksync.exe`                               |
| Installer                                            | `install.sh`, `curl … \| bash`, `sudo apt-get install` | `install.sh`, `brew install bash jq`        | `install.ps1`, `irm … \| iex`, winget                            |
| Leak scan                                            | `bash` on `PATH`                                       | `bash` on `PATH`                            | needs Git Bash; without it a commit stops                        |
| Commands the program starts                          | any on `PATH`                                          | any on `PATH`                               | `.exe` and `.com` only ([The program](#the-program))             |

Since the cut-over, these rules hold on every system where the old engines differed: import creates a missing target
folder; end of input at the overwrite prompt after an answer counts as yes (before one, the [no-terminal rule](#no-terminal)); status lines are `WORD       label`, colored only on a
terminal; sanitized text that isn't valid UTF-8 keeps its bytes; an invalid `defaultEnv` name stops the run; the import
check counts a missing folder as `CREATE`; a value with a default is taken without a prompt; `mksync push` behind
origin stops before the export. Linked folders become `dir` entries ([Linked folders](#linked-folders)), and the
elevated import into another user's profile (`-User`) is gone.
