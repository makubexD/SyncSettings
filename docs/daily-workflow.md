# Daily workflow

How a settings change moves from one machine to the other with `mksync`. A push opens a pull request; nothing is
pushed to `master` directly. See [review-gate.md](review-gate.md) for what the checks do.

```mermaid
sequenceDiagram
    actor You
    participant A as Machine A
    participant GH as GitHub
    participant B as Machine B

    You->>A: mksync push
    Note over A: local files → dotfiles/, sanitized
    A->>GH: push a sync/... branch, open PR
    Note over GH: review-gate red (no label yet)
    GH-->>You: "workflow failed" email
    You->>GH: read the diff, add the reviewed label
    Note over GH: review-gate, leak-scan, lint green
    You->>GH: merge the PR
    You->>A: git pull
    You->>B: mksync pull
    Note over B: dotfiles/ → local files, placeholders filled
```

## The short version

Linux, macOS and Windows run the same commands:

```bash
mksync        # where this machine stands, and what to run next
mksync push   # on the machine you changed: export, show, open the PR
mksync pull   # on the other machine, after the merge: pull, show, apply
```

`mksync` names the next command, so you don't have to remember the order. `mksync pull` brings the settings; the
program itself is updated with `mksync update`, which replaces it only when a newer release is out. The rest of this
page is the same flow step by step. If `mksync` stops with something you don't recognize, see
[Troubleshooting `mksync`](#troubleshooting-mksync).

A machine that doesn't have `mksync` yet starts with the install line ([README](../README.md#install) has the
`--runtime node` form). Setup makes or clones your settings repo with the GitHub CLI, so sign in to it first
(`gh auth login`):

```bash
curl -fsSL https://raw.githubusercontent.com/makubexD/SyncSettings/master/install.sh | bash
```

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/makubexD/SyncSettings/master/install.ps1 | iex"
```

The Windows line works in PowerShell, cmd and Git Bash; in Git Bash the Linux line runs it for you. Setup runs in the
folder you started from, so start in your settings repo's folder if this machine already has one. With `gh` signed in,
`mksync update` downloads the release through it.

### The first run

The install line ends with `mksync setup`, and a machine with no record shows `Next: mksync setup` in `mksync` until
it runs. Setup checks the tools first; if one is `MISSING` it stops with `Fix the MISSING items, then run mksync setup
again.` On a clone that is behind, it pulls first (`Pulled <n> commit(s).`). Then it scans the machine, asks four
questions with a guess in brackets (Enter takes it), asks any value it needs, and shows what a yes will do. A new
profile also gets one more question: `Should changes made on this machine go to all your machines by default?` Yes
(the guess for `personal`) shares what you change with every machine; no (the guess for a work profile) keeps changes
to shared settings in the profile. `mksync profile show` prints the answer on its `reach` line, and
`mksync profile set <profile> --reach all` (or `profile`) changes it later:

```text
Machine box1: profile personal, none, push with a preview.
This will:
  - save this machine's record (profile personal)
  - copy 2 file(s) from the repo; files already here keep a .bak
Public name: personal-linux
Same as: mksync setup --profile personal --reach all --name box1 --claude none --mode push --existing backup --alias personal-linux

These files on this machine will be replaced (each keeps a .bak):
  ~/.config/parity/a.conf
  ~/.config/parity/b.conf
Save these choices and copy the settings? [y/N]
```

The replace list shows only on a machine that never synced and only for files that are already here; with it, Enter
is No and nothing is written. `y` applies, and setup ends with what to run next:

```text
Done. Next: mksync status any time; mksync push after you change a setting.
```

A pull-only machine reads `mksync pull to take new settings.` instead, and answer 3 ("stop") reads
`Done. Your files were left as they are; mksync diff shows what differs.` A typed answer setup can't use is asked again
with the reason (`  That value holds a control character; type it again.`). The `Same as:` line is the same run without
questions: add `--yes` to it. Without `--yes`, piped answers that run out at the confirm write nothing and print
`Stopped: nothing was written. Run it again with --yes to apply without asking.` With no terminal and nothing piped
in, setup stops at its first question with `ERROR: setup needs a terminal or --yes.`, exit 2, and writes nothing.

At a terminal the same questions come one at a time, as `Step 2 of 5: Claude` with a numbered list, a dim hint line
and `Answer [1]:` (the total grows when value questions join). Type `<` to go back a question; a value question
where `<` could be the value itself doesn't offer it. When the suggested profile is new, the profile list ends with
it, marked, as `new: <name>`, so Enter or its number picks it. The confirm is a menu:

```text
› 1) Run
  2) Back
  3) Change an answer
  4) Don't run
Answer [1]:
```

Change an answer lists every answer you gave; pick one, answer it again, and setup asks only what that change makes
new before showing the review again. `Don't run` prints `Stopped: nothing was written.` Ctrl-C at any question or at
the review prints `Cancelled: nothing was written.` (exit 130). Ctrl-C after `Run` lets the current step end, starts
nothing after it and says which steps didn't start. Scripts, pipes and `TERM=dumb` get the plain lines shown above;
`NO_COLOR` turns colour off, and boxes use plain ASCII unless the terminal is UTF-8 (Windows Terminal, or a UTF-8
locale).

On a machine with no settings repo yet, setup needs `gh` signed in (`gh auth login`), then asks for the repo first:
make a new private one from mksync's starter, or use one you already have (`owner/name`), and the folder to keep it in
(`~/<name>` by default). It asks the rest against a temporary copy, so the review shows the repo first and Enter is No:

```text
This will:
  - clone you/mksync-settings into ~/mksync-settings
  - save this machine's record (profile personal)
  …
Same as: mksync setup --clone-repo you/mksync-settings --profile personal …
```

A no, or Ctrl-C, leaves no folder and nothing on GitHub. Only a yes puts the repo in its folder (and makes a new one on
GitHub); after that mksync finds it from any folder.

## Before you pull or push

Three dry runs show what would happen, and none of them writes anything:

```bash
mksync diff      # both ways: what changed, line by line, which side changed it, and what to run next
mksync check     # repo → this machine: every file an import would create or overwrite
mksync preview   # this machine → repo: the diff a push would send
```

The check compares this clone with the machine and doesn't fetch. If `mksync` shows `Origin : <n> update(s) waiting`,
a pull brings those too, and its own list (shown before it asks) is the one to read.

The check can't tell which side is newer; the diff can. It fetches first, then gives each differing file one label:

| Label  | Meaning                                                      | Next                                              |
| ------ | ------------------------------------------------------------ | ------------------------------------------------- |
| `IN`   | Only the repo changed it                                     | `mksync pull` takes it                            |
| `OUT`  | Only this machine changed it                                 | `mksync push` sends it                            |
| `BOTH` | Both changed it, differently                                 | [Settle it](pull-push-modes.md#settle-a-conflict) |
| `?`    | No sync recorded, and no repo version matches this machine's | Decide by hand; the next pull or push records one |

Each machine remembers the repo commit it last agreed with (`~/.local/state/sync-settings/last-sync`, or
`%LOCALAPPDATA%\SyncSettings\last-sync` on Windows). A full pull records it, and so does a push once its PR opens. Files
you pushed read `OUT` until the PR merges, then drop out of the list.

A JSON file built from several layers (common, system, profile, machine) is one line, whichever layer changed. If the
repo changed one layer and this machine another, the line is `BOTH`.

`mksync pull` runs the diff before it applies anything and stops if a file is `OUT`, `BOTH` or `?`, so it can't replace
an edit you haven't sent. Run `mksync push` first, or `mksync pull --force` to overwrite anyway (each file keeps its
`.bak`, and a dated copy: see [Getting an old version back](#getting-an-old-version-back)). A `BOTH` file's lines are
shown from both sides.

`mksync push` runs the same diff before it exports: it sends the `OUT` files, leaves the `IN` ones alone and stops on
`BOTH`. Pull and push both ask before acting. Once the check passed, Enter at pull's question applies the repo's
files; push's question and `mksync pull --force` take Enter as No.
[Pull and push modes](pull-push-modes.md) has every label, option and case.

The first pull on a machine that already had its own settings has no sync recorded, so the diff compares each file
with the repo's history instead: a file that equals an older repo version is `IN` (the repo is newer, and the pull
takes it), and a file that equals none is `?`, since it holds changes no repo version has. A `?` file stops the pull
as an `OUT` one does, with its changes shown and
`ERROR: <n> file(s) hold changes no repo version has, and a pull would overwrite them.` Run `mksync push` first to send
them or keep them in your profile ([The first push](#the-first-push-of-a-machine-that-already-has-settings)), or
`mksync pull --force` to replace them. When no file is `?`, the pull asks `[Y/n]` as usual, and `--yes` applies it. The
history only labels files: the pull records the sync point as any full pull does, so the next diff starts from there.

`mksync setup` guards the same way: when a file holds this machine's changes (`OUT`, `BOTH` or `?`), question 4
suggests keeping them (`2`, or `3` in pull-only mode), never "back up and replace"; picking `backup` lists them and asks
`[y/N]`, and `--yes` refuses. Run by hand, the restore script still imports without that guard.

When a forced pull, setup's `backup` or the push picker's `r` replaces such a file, the `UPDATED` line is followed by
`dropped <n> line(s) only this machine had; <file>.bak keeps them`, and that run's dated copies are kept for good (see
[Getting an old version back](#getting-an-old-version-back)).

## Read the diff

`mksync diff` groups the files by who changed them and names each by its path on this machine. Under each file it
prints the changed lines, in the repo's form (values show as `<PLACEHOLDERS>`), then lists the commands that apply:

```text
  Changed on this machine, not in the repo yet (1)   (+ this machine, - the repo)

    ~/.gitconfig
      @@ -90,3 +90,5 @@
      +[includeIf "hasconfig:remote.*.url:https://github.com/<you>/**"]
      +	path = ~/.gitconfig-<you>

  --------------------------------------------------

  What you can do
    mksync push ~/.gitconfig          send this file to the repo (opens a PR)
    mksync pull --force ~/.gitconfig  put the repo's version back here (keeps a .bak)
```

The note after each heading says which side `+` and `-` lines come from: under `Changed in the repo`, `+` is what a
pull brings. A line that only
makes sense on this machine (a personal git identity, a local tool path) belongs in a file the repo doesn't sync:
`~/.gitconfig.machine` for git, `~/.bashrc.local` for the shell. When `mksync` (status) finds files changed here, its
`Next:` says to read the diff before you push.

## Run it from any folder

`mksync` works from any folder once it has run `pull`, `push` or `setup` inside the clone: it records the clone's
folder on this machine and uses it whenever the folder you're in isn't a clone. Inside another clone, that clone is
used, and `mksync` (status) names the recorded one on its `Repo` line. If the clone moves, run `mksync pull` once from
its new folder.

## Take or send only some files

`mksync pull`, `mksync push` and `mksync diff` take paths, so you can move one file and leave the rest:

```bash
mksync diff                          # see what differs, line by line, and which side changed it
mksync pull ~/.bashrc                # take the repo's version of this file only
mksync push dotfiles/common/git/.gitconfig   # send this file only
```

A path is either where the file lives on this machine (`~/.bashrc`, or relative to the folder you're in) or its path in
the repo (`dotfiles/...`). A folder entry takes a file inside it too. A path no entry syncs on this machine stops the
command before anything changes. The pull guard still checks the picked files: an `OUT` or `BOTH` file needs `--force`.

A pull or push of some files doesn't record a sync point, since the machine only agrees with part of the repo. Run a
plain `mksync pull` when you want the labels to start from there.

## Getting an old version back

Every file a pull overwrites keeps two copies of the old version: `<file>.bak` next to it, replaced by the next pull of
the same file, and a dated copy that stays for the last 20 pulls:

- Linux and macOS: `~/.local/state/sync-settings/backups/<run>/<repo path>` (under `$XDG_STATE_HOME` when it's set)
- Windows: `%LOCALAPPDATA%\SyncSettings\backups\<run>\<repo path>`

`<run>` is the date and time of the pull, so the newest folder sorts last, and the pull prints it as `Backups : <folder>`.
A run that replaced this machine's own changes (the `dropped` line above) names its folder `kept-<run>` instead, and
those folders are never pruned: delete one by hand once you no longer need it. To restore a file, copy it back over the
current one:

```bash
cp ~/.local/state/sync-settings/backups/20261109-153000-4242/dotfiles/common/git/.gitconfig ~/.gitconfig
```

## On the machine where you changed something

Start on an up-to-date `master` with no unrelated changes:

```bash
git switch master
git pull
```

See what would be sent. This changes nothing, in the repo or on the machine:

```bash
mksync preview
```

It lists each file's status, shows the full diff against `HEAD`, and runs the leak scan. The diff shows placeholders,
not your real values. If the scan finds something, the diff is left out; fix the file and preview again. A file
whose placeholder has no value yet is listed as `SKIPPED <file>  (needs <PLACEHOLDER>: mksync push asks for it)`;
preview goes on with the other files and the scan, then exits 1.

Preview and push also search every changed file for each value this machine knows (saved, inferred from its files,
or a default) and for its hostname, whatever the file's own rules are. A hit stops them with
`ERROR: a cached value for <PLACEHOLDER> is in <file>; …` or `ERROR: this machine's hostname is in <file>; …`, and the
value itself is never printed. Lines that only make sense on this machine go in a file the repo doesn't sync:
`~/.gitconfig.machine` for git (an `[include]` of it in `~/.gitconfig`), `~/.bashrc.local` for the shell (sourced
from `~/.bashrc`). A value that belongs in the shared file instead needs its placeholder's rule added to the file's
entry in `sync-config.json`.

When it looks right, copy your settings into the repo and open the PR (add `-m "<message>"` to set the title yourself):

```bash
mksync push
```

It exports, shows what changed, and asks `Open a PR with these changes? [y/N]`: only `y` opens it. Anything else puts the repo folder
back as it was. On a yes it creates the branch
`sync/<os>-<alias>-<yyyymmdd-hhmm>` (`linux`, `macos` or `windows`), commits `dotfiles/`, `packages/` and
`sync-config.json`, pushes the branch, opens the PR and switches back to `master`. It prints the PR link.

Push asks its value questions first, before it compares the two sides, so a file waiting for a value is compared too.
It asks every value this machine uses, also for files it doesn't send and with a picked path, so the commit can search
each file for all of them. `mksync push --yes` asks nothing and stops if one is still unknown: run `mksync push` once
from a terminal.

### Keep a copy of the state folder

While the repo is public, profile and machine layers live only on this machine, in the state folder
(`~/.local/state/sync-settings/` on Linux and macOS, `%LOCALAPPDATA%\SyncSettings\` on Windows;
[layout](layout.md#profiles-and-machines-in-the-state-folder)). Push writes them there, not to the PR: their status
lines start with `profiles/<name>/` or `machines/<name>/`. After a push that lists one, copy the state folder somewhere
safe (a USB drive, a private cloud folder). A lost disk loses those layers; nothing else holds them until the settings
move to a private repo.

### The first push of a machine that already has settings

A machine that had its own settings before `mksync` came has no sync point, so push compares each file with the repo's
history. A file that equals an older repo version is newer in the repo: push leaves it alone and prints its `IN` line
(`mksync pull` takes it). From a terminal it asks about each other file that differs, the ones no repo version has, in
path order, with its line count:

```text
  No sync is recorded on this machine, so the newer side of each file is unknown. mksync preview shows each change.

  dotfiles/common/claude/RTK.md  28 line(s) changed
  Send this machine's version (s), take the repo's (r) or skip (k)? [s/r/k]
```

On a machine with a [record](#try-a-machine-record), a JSON settings file or a whole-file entry also offers `p`, and
the brackets hold the answer Enter takes:

```text
  dotfiles/common/claude/settings.json  109 line(s) changed
  Send this machine's version (s), keep its differences in profile work2 (p), take the repo's (r), skip (k) or hold it here (h)? [p]
```

- `s` sends this machine's version in the PR: what differs becomes the shared file for every machine.
- `p` keeps this machine's differences in its profile, so they stay with this job and reach no other machine. The
  shared file isn't changed. Shared settings this machine lacks are added to its file (a `.bak` first); every value it
  already had stays.
- `r` takes the repo's version, as `mksync pull --force <path>` does: the local file is overwritten and keeps a `.bak`.
- `k` leaves both sides as they are, for later.
- `h` (with a record) holds the whole file on this machine: both sides stay as they are, and later pushes and pulls
  leave it alone until `mksync setting unhold <file>` ([Keep a change on one machine](#keep-a-change-on-one-machine)).
  The hold is saved only once the push goes ahead, and its line names the undo command. A file inside a synced folder
  offers no `h`: a folder is held only whole, with `mksync setting hold <folder>`.

What Enter takes depends on the profile's reach, which says where its changes go by default. A profile that keeps
its changes (reach `profile`, every work profile) takes `p`; one that shares them (reach `all`, `personal`) takes `s`.
Other files (an import such as `.bashrc`, dconf, a folder) offer no `p`; with a record their question also ends with
the answer Enter takes: `s` when the profile shares, `k` when it keeps, so an Enter on a work machine never sends its
desktop or tool folders to every machine:

```text
  dotfiles/linux/dconf/desktop.ini  12 line(s) changed
  Send this machine's version (s), take the repo's (r), skip (k) or hold it here (h)? [s/r/k/h] [k]
```

Without a record the question is `[s/r/k]`, offers no `h` and has no default.

Work #2 is the example. Its `~/.claude/settings.json` had its own hooks, plugins, marketplaces, permissions, model,
statusline and an `autoMode` block, about 110 lines away from the shared one, and lacked the shared `theme`, `tui` and
`cleanupPeriodDays`. Enter at `[p]` prints

```text
  PROFILE    dotfiles/common/claude/settings.json  (9 change(s) kept in profile work2; 4 shared setting(s) added here)
```

and every work #2 setting stays in profile `work2`, the `autoMode` block included. While the repo is public, the
profile stays in local state on this machine, so `p` alone opens no PR.

Run `mksync preview` first to see each change. Any other answer asks again; end of input after an earlier answer skips
that file and the rest, and with no terminal and nothing piped in push stops at the first question with
`ERROR: push needs a terminal or --yes.`, exit 2.
The `r` files are taken first, then the export, with the `p` files kept in the profile, then the PR holds the `s`
files. With no `s` file, push prints `Nothing to send.` and opens no PR; with no `k` file, a clean clone and `master`
up to date, it also records the sync point, and `mksync diff` agrees from then on. After a PR, run `mksync pull` once
it is merged. `mksync push --yes` asks nothing and takes each file's default (the one in brackets, else `s`), after a warning: read its PR.

### A setting the repo doesn't have yet

A new key or list item (a new hook, a new `autoMode` line) is asked where it goes: `1) all machines  2) Linux
machines  3) profile <p>  4) this machine`. Enter takes `3`, the profile, on every machine, so a new setting never
reaches all machines unless you pick `1`. Pick `2` for a setting that only works on one system, such as a hook that
runs a Linux script, and `4` for one that describes only this machine.

When the setting names a file, a `names` line before the question says which machines get that file, and Enter takes
a group that all have it:

```text
     names ~/.claude/hooks/check.sh (claude: Linux machines only)
     Where does it go? 1) all machines  2) Linux machines  3) profile personal  4) this machine [2]
```

A file mksync doesn't sync says `which mksync doesn't sync` and suggests `4`.

Several new items of one key (two `autoMode` lines, say) share one question, which names them: `Where do 8 and 9 go?`.
A pick wider than the suggestion asks once more, so a typo doesn't send a setting to more machines than you meant:

```text
     Where do 8 and 9 go? 1) all machines  2) Linux machines  3) profile personal  4) this machine [4] 2
     That's wider than the suggestion (this machine). Send it to Linux machines? [y/N]
```

Enter asks the question again. If you then answer `N` at `Open a PR with these changes?`, the answers are forgotten
and the next push asks them again. If you pick or move a setting to a
group wider than its file reaches, push stops before writing anything and names the group to use instead.

### A shared change reaches every machine by itself

After the first sync, each setting has its layer, and push and pull keep it there. Change a shared key, for example
`cleanupPeriodDays` in `~/.claude/settings.json` on the Linux machine, and `mksync push` sends it to the shared file.
Once its PR is merged, `mksync pull` on work #2 brings it in: the shared key changes there, and work #2's own settings
in profile `work2` stay as they are. A key that is in work #2's profile (its `model`, say) changes only on work #2,
and its push sends nothing to the shared file.

### Changes you didn't make

Some tools rewrite their own settings, so preview can show a file you never opened:

| File                                   | Rewritten by                                                            |
| -------------------------------------- | ----------------------------------------------------------------------- |
| `dotfiles/common/htop/htoprc`          | htop, when you change a setting in its interface                        |
| `dotfiles/linux/gnome/mimeapps.list`   | The desktop, when a default app changes                                 |
| `dotfiles/common/vscode/settings.json` | VS Code Settings Sync, with changes from your other machine             |
| `dotfiles/linux/gnome/dconf/*.ini`     | The desktop, when you change the theme, pin an app or change a shortcut |

These are real settings, so read the diff rather than reverting it. To keep one out of a PR, run `git restore <file>`
after the export; preview keeps showing it until you send it.

### A `DRIFT` line

On Linux, preview and export end by comparing `packages/linux/` with the machine. A line like this after you install
something is normal:

```text
  DRIFT      apt/cowsay  (installed, not in packages/linux/apt.txt)
```

`mksync push` prints the same lines. A push of picked paths, or an export with `--only`, skips the report.
It's only a report: nothing was changed, and it doesn't stop anything. If you want the package on a restored machine, add it to
the list, run `scripts/ci/check-packages.sh`, then `mksync push`. If not, uninstall it or add it to `drift-ignore.txt`.
[packages.md](packages.md#reading-the-report) covers every note.

### Machine alias

`<alias>` names this machine in branch names and PR bodies, so the hostname never appears there. With a machine
record it is the record's public name, asked once on the first push from a terminal and saved in the record:

```
  Public name for this machine's push branches [work2-windows]:
```

The suggestion is the record's profile and this OS, `<profile>-<os>` (`personal-linux`), so it names no person or
account; the branch's time stamp keeps two machines of one profile apart. Enter takes it. A suggestion that would be
the hostname, or too long, isn't shown. The hostname is refused. Without a terminal, push
stops with `machine <name> has no public name yet; …`: run `mksync push` once from a terminal.

Without a record, the first push from a clone asks for it:

```
  Machine alias for branch names (e.g. laptop, desktop):
```

Use lowercase letters, digits and dashes (up to 24 characters, not starting with a dash). The alias is saved
in this clone's git config, is never committed, and is reused from then on. To see or change it:

```bash
git config --get syncsettings.machine
git config syncsettings.machine desktop
```

## Reconcile the layers

A setting that one machine's profile or system sets often belongs to every machine, or the other way round. To sort
them out:

1. `mksync profile compare` suggests what the profiles could share. It never moves anything:

   ```text
   Profiles compared: personal (linux), work1 (windows), work2 (windows)

   Same in every profile (personal, work1, work2):
     claude  settings.json  model: "opus"
       mksync setting move claude/settings.json model --to base --dry-run

   Same as the layers below:
     work2  vscode  settings.json  editor.tabSize: 2
       mksync setting move vscode/settings.json editor.tabSize --to base --dry-run

   Different per profile: 14 setting(s), kept as they are.
   ```

   A setting only one profile has is never suggested, so each profile keeps its own settings. While the repo is
   public a machine sees only its own profile, so it lists only what that profile repeats from the shared layers.
   `mksync setting list` shows one machine's layers side by side.
2. Pick one setting and try the move: `mksync setting move vscode/settings.json editor.fontSize --to base --dry-run`.
   It prints the files it would write and runs every check (a profile value, a profile-only placeholder, this
   machine's home folder, the leak scan) without writing.
3. Run it again without `--dry-run` and answer `y` (or pass `--yes`).
4. `mksync push` sends a base or OS move to the other machines through its usual PR. A profile or machine move needs
   no push while the repo is public: it's in the state folder already.

A move never changes this machine: it takes the setting from the narrowest layer that sets it, so this machine's
merged file stays the same, and only where the setting is kept changes. The other machines see the difference after
the PR is merged and they pull.

### Keep a change on one machine

Some settings should stay as they are on one machine: a font size for a small screen, a model you try only here.
Hold them, and pull keeps this machine's value while push never sends it:

```text
$ mksync setting hold vscode/settings.json editor.fontSize
Held vscode settings.json editor.fontSize on this machine.
```

- A `json` or `gitconfig` entry holds one key; with no key, any entry holds the whole file, which pull never writes
  and push never sends.
- `mksync status` and `mksync diff` don't count a held difference; they add one line,
  `1 setting(s) on hold here differ from the repo (mksync setting list shows the holds)`, and never show the value.
- `mksync setting list` ends with the `Held on this machine:` group.
- `mksync setting unhold vscode/settings.json editor.fontSize` ends the hold; the next pull or push treats the key
  as usual again.

The hold is in this machine's record, so it reaches no other machine. The `h` answer at the first-sync picker holds a
whole file the same way.

### Undo one setting

To take the repo's value back for one setting, and leave the rest of the file as it is:

```text
$ mksync setting revert vscode/settings.json editor.fontSize
Revert vscode settings.json editor.fontSize: 15 -> 14
UPDATE dotfiles/common/vscode/settings.json
Revert it? [y/N] y
REVERTED vscode settings.json editor.fontSize (backup saved as settings.json.bak)
```

`--dry-run` shows the change and writes nothing; `--yes` skips the question. A file that isn't `json` or `gitconfig`
reverts as a whole, with no key. A held setting is refused until you unhold it. Revert writes only this machine's
file and its `.bak`: nothing is sent.

## Changing how `mksync` behaves

A change to what export, import or commit do starts in [sync-contract.md](sync-contract.md):

1. Write the new rule in the contract.
2. Add a shared case for it in `tests/parity/cases/` and run `tests/parity/run.sh <name>`. It fails until the
   program follows the rule, which shows the case tests something.
3. Change the program until the case passes on Linux; the PR's `program-macos` and `program-windows` jobs prove macOS
   and Windows.

Only a rule that differs by OS on purpose gets a row in the contract's Known differences and an `expect.<os>/`
folder. How to write a case and read a failure: [tests/parity/README.md](../tests/parity/README.md).

## Review and merge

Open the PR link. `review-gate` is red until you review it:

1. Read the diff. Go through the checklist in the PR description.
2. Add the `reviewed` label.
3. When all four checks are green, merge.

Then update `master` on this machine:

```bash
git pull
```

### Your settings repo's own checks

`mksync doctor` says whether your settings repo is private (`OK settings repo is private`, or a `WARN` when anyone
can read it) and whether its leak-scan check matches your mksync. After you update mksync, doctor shows `WARN the
repo's leak-scan check is older than this mksync's`: your next `mksync push` writes the new check, lists it as
`UPDATED .github/workflows/leak-scan.yml`, and sends it in the same PR. The warning stays until that PR is merged and
pulled. Neither line stops anything.

## On the other machine

```bash
mksync pull
```

It switches nothing for you: the clone must be on `master`. It fetches, fast-forwards, and shows what will change before
asking `Apply these changes? [Y/n]`. The diff check has already found nothing here newer than the repo, so Enter
applies; `n` applies nothing. With no terminal and nothing piped in, pull stops at the question with
`ERROR: pull needs a terminal or --yes.`, exit 2, and applies nothing. With `mksync pull --force` the question is `[y/N]` (Enter is No), since
`--force` skips that check. `mksync check` shows the same list without applying it.

Import asks before overwriting each file, and it always saves the old file as `<file>.bak` first, even with
`--force`. If you import a newer change over the same file later, that `.bak` is replaced. Import never deletes a local
file: one the repo doesn't have is reported as `EXTRA` and kept.

On Linux, run it in a terminal on the desktop, because GNOME settings load over the session bus. Their backups go in
`~/.local/state/sync-settings/dconf/`, and a setting the repo doesn't name stays as it is.

Pull brings settings files only. When the other machine added a package to `packages/linux/`, install it on Ubuntu
with `mksync bootstrap` (`--dry-run` first to see what it would install); it asks for your `sudo` password and leaves
your settings files alone.

## Moving a machine from the old layout

The re-layout moved every file under `dotfiles/<platform>/<tool>/` and split `.gitconfig` into a shared file and a
`.gitconfig.local` per system ([layout.md](layout.md)). A machine that hasn't caught up still has the whole `.gitconfig`,
so **import first, then export**. Do this once on each machine, before any export:

```bash
git switch master
mksync pull
```

The pull asks for any value it doesn't have cached, so run it in a terminal. It rewrites `~/.gitconfig`, keeps the old
file as `~/.gitconfig.bak` and creates `~/.gitconfig.local`. Then check that git still works, and that the repo and the
machine agree:

```bash
git config --global user.email
git config --global --includes --get-all credential.https://github.com.helper
git ls-remote origin HEAD
mksync preview
```

The second command prints the `gh` line. `mksync preview` is safe at any time, and until you import it shows `.gitconfig`
as changed.

If you exported first, nothing is lost as long as you don't commit it. Drop the export, then import:

```bash
git restore dotfiles
mksync pull
```

The export would copy the whole `.gitconfig`, credentials included, into the shared file. The push stops at the
cached-value check only when a credential is a cached value, so don't rely on it: read the diff.

## Try a machine record

`mksync setup` writes a machine record; the installers run it for you. To try a record on a machine that has none, run `setup` and tell it to stop before touching any file:

```bash
mksync setup --existing stop
```

It shows what it read (OS, hostname, tools, how many config entries already exist), guesses the profile
(`Guess: personal (Linux, no domain).`, or a new `work<n>` on a domain-joined or non-Linux machine), lists the profiles
(`personal` and any made on this machine), and asks what the machine is for, Claude, and push or pull only; Enter takes
the suggestion in brackets. A new work profile can get a short private label (`acme`) to find it in lists. Above the
last question it says how many files differ and, after a first sync, on which side. Then it asks each value the first
pull would ask, with its guess. The summary shows the profile, the public name push branches will use
(`Public name: work1-linux`), each value and where it came from, and the same choices as one command
(`Same as: mksync setup …`); then it asks `Save these choices? [Y/n]`: a no prints
`Stopped: nothing was written.` and nothing after that question is asked. A yes writes
`~/.local/state/sync-settings/machine.json` and the profile next to it, with the values, and stops:
`Stopped: the record is written, no file was changed.` If `.user-values.json` has a value it doesn't know where to keep,
it asks once, before the summary: `<KEY>: kept on 1) this profile 2) this machine [1]`.

Unattended, `--yes` takes every guess but two: it never takes a `personal` guess, and a `work<n>` guess only once the
repo is private, so pass `--profile`. A value with no guess stops it with
`ERROR: missing value for <KEY>; pass --value KEY=<value>`. Every question has a flag: `--alias`, `--label`,
`--value`, `--bootstrap` or `--no-bootstrap`, `--linked-folder PATH=profile|machine|no` for a linked folder and
`--value-layer KEY=profile|machine` for a `kept on` question set the rest without asking:

```bash
mksync setup --yes --profile work1 --linked-folder '~/work-tool-1-scripts=machine' --value-layer OTHER=machine
```

The `Same as:` line lists every answer that differs from its suggestion, so run with `--yes` on another machine it
sets that one up the same way. Quote a `~/` path, as `Same as:` does; the program reads the `~/` itself.

```bash
mksync machine show      # the record, six lines
mksync machine list      # the machine names, one per line (before a retire)
mksync profile list      # the profile names, one per line (before show, set or retire)
mksync check             # what a pull would change, with the profile and machine layers
```

`--existing backup` instead of `stop` runs the first import right away (each file keeps its `.bak`); `keep` exports this
machine's files first, so it can't be used with `--mode pull-only`. When this machine has a sync point and files it
changed since (`OUT` or `BOTH` in `mksync diff`), `backup` lists them and the confirm becomes `[y/N]`; `--yes` refuses
with exit 1, as `mksync pull --yes` does. Pick `keep` to push those changes first. Running `setup` again stops, because the machine
already has a record; `--replace <name>` takes over a record, for a reinstall. To go back to no layers at all, delete
`machine.json`; `machine retire` only marks the record so it can't push. While the repo is public, nothing of this goes
into it: `export` holds the record and profile, and refuses if the clone already tracks `profiles/` or `machines/`.

Once the record exists, `.user-values.json` is left alone: `setup` copied its values onto the record and the profile,
and from then on the program's `pull` and `push` neither read nor write it. A value found during a run (a path, a
rule's default) is saved on the record or the profile instead. A value nothing fills is asked for when `push` or
`pull` runs in a terminal, and the answer is saved the same way; with `--yes` or in `preview`, the run stops with
`missing value for <KEY>: run mksync push or pull in a terminal to enter it`, and with no terminal and nothing piped
in it stops at the question with `ERROR: <command> needs a terminal.` (or `… or --yes.`)
([configuration.md](configuration.md#profiles-and-machines)). The question names the files that need the value,
`GitHub username (~/.gitconfig.local):`. Most questions show a guess in brackets, `GitHub username
(~/.gitconfig.local) [you]:`: Enter takes it, and anything you type replaces it. Each guess is read locally, the first
source that answers wins:

| Value                | Guessed from, in order                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------- |
| `<YOUR_NAME>`        | `git config --global user.name`, then the full name of your Linux or macOS user account     |
| `<YOUR_EMAIL>`       | `git config --global user.email`                                                            |
| `<YOUR_GH_USERNAME>` | the account `gh` is logged in with (`gh config get -h github.com user`), then `gh api user` |
| `<YOUR_GH_OWNER>`    | the owner in this clone's `origin`, when it is a `github.com` address                       |

A suggestion is never used without the question, so `--yes` still stops. `<GH_CLI_PATH>` is never asked: the `gh`
found on `PATH` is saved as a machine value, and the fixed default is used only when there is none. Deleting `machine.json` brings `.user-values.json` back
into use.

## When `mksync push` stops

| Message                                                                              | What to do                                                                                                                                                                                |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no machine alias set. Run: git config syncsettings.machine <alias>`                 | It ran without a terminal, so it could not ask. Run that command with your alias (e.g. `laptop`), then run it again                                                                       |
| `machine <name> has no public name yet; …`                                           | It ran without a terminal, so it could not ask. Run `mksync push` once from a terminal and answer the question                                                                            |
| `'<answer>' is this machine's hostname; …`                                           | Pick another public name: the hostname would be published in the branch                                                                                                                   |
| `invalid machine alias '<value>' …`                                                  | Pick an alias with only `a-z`, `0-9` and `-`, not starting with `-`. If the message ends with `in git config syncsettings.machine`, fix it with `git config syncsettings.machine <alias>` |
| `commit or stash changes outside dotfiles/ first.`                                   | Commit those files on their own branch, or `git stash`, then run it again                                                                                                                 |
| `the leak scan found the lines above; nothing was committed.`                        | Open each `<file>:<line>` it listed, replace the personal text or add a `sanitize` rule, then run it again                                                                                |
| `leak scan could not run; nothing was committed.`                                    | Restore `scripts/ci/leak-scan.sh` with `git restore`. On Windows, make sure Git for Windows and its `bash.exe` are installed. Then run it again                                           |
| `missing value for <PLACEHOLDER>: run mksync push or pull in a terminal to enter it` | It ran with `--yes` or as `preview`, or the answer held a placeholder such as `<HOME>`. Run `mksync push` (or `pull`) from a terminal and type the value                                  |
| `a cached value for <PLACEHOLDER> is in <file>; nothing was committed.`              | Move that line to a file the repo doesn't sync (`~/.gitconfig.machine`, `~/.bashrc.local`), or add a `sanitize` rule for that placeholder to the file's entry, then run it again          |
| `this machine's hostname is in <file>; nothing was committed.`                       | Move that line to `~/.gitconfig.machine` or `~/.bashrc.local`, or add the hostname's rule to the file's entry, then run it again                                                          |
| `could not search for cached values; nothing was committed.`                         | A changed file could not be read. On Windows this can be a file name with unusual characters: rename it, then run it again                                                                |
| `sync-config.json: entry <file> has an unsafe path.`                                 | Fix that entry's `file`: a relative path with `/`, no `..` segment, no drive letter. Remove any symlink under `dotfiles/`                                                                 |
| `sync-config.json: entry <file> needs a dconfPath like /org/gnome/shell/.`           | Fix that dconf entry: a `dconfPath` that starts and ends with `/`                                                                                                                         |
| `sync-config.json: entry <file> has an invalid defaultEnv.`                          | Use a valid variable name: letters, digits and `_`, not starting with a digit                                                                                                             |
| `run commit.sh from master (current: <branch>).`                                     | `git switch master`, then run it again                                                                                                                                                    |
| `master is behind origin; pull first.`                                               | `git pull`, then run it again                                                                                                                                                             |
| `local master has unpushed commits; push or move them to a branch first.`            | `git branch <name>` to keep them on a branch, then `git reset --keep origin/master` (your uncommitted dotfiles changes stay)                                                              |
| `push failed; you are on <branch>.`                                                  | Fix the cause (network, auth), run the `git push -u origin <branch>` it prints, then `git switch master`                                                                                  |
| `PR creation failed; branch <branch> is pushed.`                                     | Run the `gh pr create --base master --head <branch>` it prints, then `git switch master`                                                                                                  |
| `gh is not found in PATH.`                                                           | Install the [GitHub CLI](https://cli.github.com/), then run `gh auth login`                                                                                                               |

## Getting help

`mksync --help` (or `-h`) lists every command. Put `--help` after a command or a verb to read about it:
`mksync pull --help`, `mksync setting --help`, `mksync setting move --help`. Help prints and exits 0; it never runs
the command. A word that is no command says `ERROR: unknown command <word>.` and points at `mksync --help`; a word
after a command that takes none says `ERROR: unexpected argument <word>.`, exit 2.

## Troubleshooting `mksync`

| What you see                                                                                                                                                                                   | What to do                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows: `running scripts is disabled on this system`                                                                                                                                          | It comes from running a `.ps1` directly. `mksync.exe` needs no execution policy, and the install line runs the installer with `-ExecutionPolicy Bypass`, which isn't blocked by it                                                                                                |
| Windows: the installer prints `ERROR: install Git from https://git-scm.com, …`                                                                                                                 | There's no `winget` on this machine (it comes with App Installer from the Microsoft Store). Install Git from that link, open a new window, and run the installer again. `gh` can come later; `doctor` says how                                                                    |
| `mksync` is not recognized, or `command not found`                                                                                                                                             | The window was open before the install changed `PATH`. Open a new one. If a new window still can't find it, run the install line again; on Linux and macOS it prints the `PATH` line to add when `~/.local/bin` isn't on it                                                       |
| macOS: `ERROR: install bash and jq with Homebrew (brew install bash jq), then run this again.`                                                                                                 | The installer needs Homebrew's bash and `jq` (macOS's own bash is too old). Run `brew install bash jq`, then the install line again. More in [Restore: macOS](restore.md#troubleshooting-on-macos)                                                                                |
| `Next: the machine check failed; run mksync check to see why.`                                                                                                                                 | The status couldn't compare the repo with this machine. Run `mksync check` and read its `ERROR` lines                                                                                                                                                                             |
| `ERROR: <command> needs a terminal or --yes.` (or `needs a terminal.`), exit 2                                                                                                                 | The command asks a question, but it ran with no terminal and no answer piped in (a script, CI, Claude Code's `!`). Run it in a terminal, or add `--yes` where the line offers it. Nothing was written                                                                             |
| Installer: `Setup needs a terminal. Run mksync setup when ready.`                                                                                                                              | The program is installed, but setup had no terminal to ask in. Open a terminal and run `mksync setup` (from your settings repo's folder, or any folder on a new machine)                                                                                                          |
| `WARN gh: not signed in; run gh auth login`                                                                                                                                                    | Run `gh auth login` once. Only `mksync push` needs it, to open the pull request                                                                                                                                                                                                   |
| `WARN git login: git signs in as another GitHub account; run mksync setup again`                                                                                                               | This machine has two GitHub accounts and the settings repo signs in as the one that isn't its owner. Run `mksync setup` again: it sets the repo to sign in as the owner (README, "Two GitHub accounts on one machine")                                                            |
| `SKIPPED <file>  (needs <PLACEHOLDER>: mksync push asks for it)`                                                                                                                               | A file has a placeholder (your name, email, a path) with no value yet. Run `mksync push` (or `pull`) in a terminal; it asks for the value and saves it on this machine, never in the repo                                                                                         |
| `WARN <n> value(s) not set; mksync setup asks for them` (no record yet), or `WARN <n> value(s) not saved yet; …` (with one: `mksync push` or `pull` reads them from your files and saves them) | The same thing, seen from `doctor`                                                                                                                                                                                                                                                |
| `WARN git also reads ~/.config/git/config; mksync syncs ~/.gitconfig only`                                                                                                                     | Git reads both files, so settings there apply here but never reach other machines. Move them into `~/.gitconfig` and delete the file, or keep it knowing it stays local                                                                                                           |
| `WARN git includes <path>, which mksync doesn't sync`                                                                                                                                          | Your `~/.gitconfig` (or a file it includes) pulls in another file mksync doesn't copy. Fine for a machine-only file; otherwise move its settings into a synced one                                                                                                                |
| `WARN ~/.gitconfig.local is missing; mksync pull creates it from the repo`                                                                                                                     | Run `mksync pull` in a terminal: it writes the file and asks for any value it needs                                                                                                                                                                                               |
| `WARN gh is <found path>, not <GH_CLI_PATH value>; mksync pull would point git at the wrong gh`                                                                                                | Windows: the saved `gh` path is not the `gh` on `PATH`. Run `mksync import --reset-values` in a terminal and answer the `gh` question with the found path                                                                                                                         |
| `mksync check` exits with 3                                                                                                                                                                    | Not an error: it means `<n> file(s) would change`. Read the list. If you changed any of those files on this machine, run `mksync push` first; otherwise `mksync pull` applies it. Exit 0 means the machine matches, and exit 1 means a check couldn't run (see its `ERROR` lines) |
| `ERROR: <n> file(s) changed on this machine since the last sync, and a pull would overwrite them.`                                                                                             | The pull found `OUT` or `BOTH` files (listed above the error). Run `mksync push` to send them, or `mksync pull --force` to replace them with the repo's version (each keeps a `.bak`)                                                                                             |
| `ERROR: <n> file(s) hold changes no repo version has, and a pull would overwrite them.`                                                                                                        | No sync is recorded, and the `?` files (listed above the error, with their changes) match no version the repo ever had. Run `mksync push` to send or keep them, or `mksync pull --force` to replace them (each keeps a `.bak`)                                                    |
| `ERROR: <n> file(s) changed on both sides since the last sync.`                                                                                                                                | The push found `BOTH` files and sent nothing. [Settle each one](pull-push-modes.md#settle-a-conflict), then push                                                                                                                                                                  |
| `ERROR: the repo folder has changes not sent yet, and they can hold older versions of these files; …`                                                                                          | An earlier export is still in the clone, and the push would send the repo's newer files back. Run `git stash -u` in the clone, then `mksync push`                                                                                                                                 |
| `Changed in the repo, left alone (<n>)`                                                                                                                                                        | Not an error: the push sent your other changes. Merge its PR, then `mksync pull` takes those files                                                                                                                                                                                |
| `WARNING: no sync is recorded on this machine, so this sends every file no repo version matches.`                                                                                              | `mksync push --yes` with no sync point. A file that matches an older repo version is left alone; every other file that differs is sent. Read the PR before you merge it                                                                                                           |
| `ERROR: could not tell which side is newer; …`                                                                                                                                                 | The diff couldn't run. Run `mksync diff` and read its `ERROR` line. `mksync pull --force` and `mksync push --force` go on without it; a push then exports every file                                                                                                              |
| `ERROR: the repo has changes not sent yet; run mksync push first, …`                                                                                                                           | `pull` won't mix your unsent changes with the repo's. Send them with `mksync push`, or drop them with `git restore`, then pull                                                                                                                                                    |
| `ERROR: <dir> exists and isn't a SyncSettings clone; set SYNCSETTINGS_DIR.`                                                                                                                    | The installer won't write into a folder it didn't make. Move that folder, or set `SYNCSETTINGS_DIR` to another place and run it again                                                                                                                                             |
| Windows: `ERROR: …\mksync.cmd already exists; remove it and run this again.` (or `mksync.exe`)                                                                                                 | Another `mksync.cmd` or `mksync.exe` is in the installer's bin folder. Remove or rename it if it isn't yours to keep, then run the installer again. On Linux and macOS the same line names `~/.local/bin/mksync`                                                                  |
| `ERROR: sync-config.json: this config needs a newer mksync: run mksync update.`                                                                                                                | The repo moved to a config this program doesn't know yet. Run `mksync update`, then the command again                                                                                                                                                                             |
| `ERROR: <file>: checksum does not match SHA256SUMS…`                                                                                                                                           | The installer or `mksync update` downloaded a file that isn't the one the release published, and installed nothing. Run it again later; if it keeps failing, the release itself is wrong: don't install around the check                                                          |
| `ERROR: mksync runs from the clone here; update it with git pull.`                                                                                                                             | This machine runs `mksync` from the clone (installed with `--runtime`), so there is no program to replace: `git pull` in the clone updates it                                                                                                                                     |
| `ERROR: mksync can't find your settings repo. …`                                                                                                                                               | `mksync` ran outside your settings repo before it ever ran `pull`, `push` or `setup` in it. Run `mksync pull` once from its folder ([Run it from any folder](#run-it-from-any-folder))                                                                                            |
| `ERROR: your settings repo is no longer at <path>. …`                                                                                                                                          | The settings repo `mksync` recorded moved or was deleted. Run `mksync pull` once from its new folder                                                                                                                                                                              |
| `ERROR: mksync setup needs a terminal, or --create-repo <name> or --clone-repo <owner/name> with --yes.`                                                                                       | Setup found no settings repo and had no terminal to ask in. Run it in a terminal, or name the repo with one of those flags and add `--yes`                                                                                                                                        |
| `ERROR: <you>/<name> already exists; pick another name.`                                                                                                                                       | Your GitHub account already has a repo of that name. Pick another with `--create-repo <name>`, or use that one with `--clone-repo <you>/<name>`                                                                                                                                   |
| `ERROR: can't read <owner/name> as a settings repo.`                                                                                                                                           | Check the name, and that `gh` is signed in as an account that can read it. A settings repo has a `sync-config.json`                                                                                                                                                               |
| `ERROR: <folder> exists and isn't empty; pass --repo-folder <path>.` (or `ERROR: --repo-folder: <path> exists and isn't empty.`)                                                               | The folder for the settings repo already holds files. Pass a new or empty folder with `--repo-folder <path>`, or move those files away                                                                                                                                            |
| `ERROR: this machine already uses the settings repo at <path>.`                                                                                                                                | This machine is set up already. Run `mksync setup` without `--create-repo` or `--clone-repo`; to start over with another repo, move that folder away first                                                                                                                        |
| `<folder> holds a setup that didn't finish; run mksync setup from another folder to use <repo>, or delete <folder>.`                                                                           | An earlier setup stopped in `<folder>`, and this machine already uses the settings repo at `<repo>`. Run `mksync setup` from another folder to keep using it, or delete `<folder>` if you don't need it                                                                           |
| `Run mksync setup again; it will use <folder>.`                                                                                                                                                | A setup step failed after your settings repo was in its folder. Fix what the `ERROR` line says, then run `mksync setup` again from any folder, that one included; it finishes the rest                                                                                            |
| `WARN the settings repo is public; anyone can read it`                                                                                                                                         | Your settings repo can be read by anyone. Make it private on GitHub (the repo's Settings, Change visibility); `doctor` then says `OK settings repo is private`                                                                                                                    |
| `WARN the repo's leak-scan check is older than this mksync's; mksync push updates it`                                                                                                          | Not an error. Your next `mksync push` sends this mksync's copy in its pull request; `doctor` warns until you merge it and run `mksync pull`                                                                                                                                       |

## Cleaning up

GitHub deletes the remote branch when the PR is merged. To drop the local copies:

```bash
git fetch --prune
git branch --list 'sync/*'
git branch -D <branch>
```
