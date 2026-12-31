# Changelog

Newest first. Each release is a `v<x.y.z>` tag on `master`; update a machine with `mksync update`.

## v1.18.0 (2026-12-30)

Run `mksync update` on each machine before its next pull. This release's config uses `importStyle` (shell rc files)
and `arrayKeys` (Windows Terminal), which older versions don't know and would merge the old way.

### Added

- `docs/daily-workflow.md`, "Keep a copy of the state folder": profile and machine layers live only on the machine
  until the move to a private repo, so copy the state folder after a push that writes one. `docs/configuration.md`
  says when `whole` fits: only for a file every machine shares byte for byte.
- A new entry field, `keepWhole`: a short reason why a `.json` or git config file stays `merge: "whole"`. The
  config check (`bun tools/check-config.ts`, run in CI) now fails on such a file set to `whole` without it, naming the
  finer merge (`json` or `gitconfig`). `mksync` accepts `keepWhole` only on a `whole` entry. The `.gitconfig` and
  `.gitconfig.local` entries carry one until they switch to `merge: "gitconfig"`.
- Shell rc files merge in layers: the Linux and Windows `~/.bashrc` and the macOS `~/.zshrc` become `import` entries
  with the new `importStyle: "shell"`. The rc file is the repo's text plus one line per later layer that runs
  `~/.bashrc.<profile>` or `~/.bashrc.<machine>` when it exists. Create one of those files for lines only this job or
  this machine needs; the next push stores it in that layer. The first pull after updating adds the lines to the rc
  file (`IN` once).
- Lines an installer appends below an `import` block (nvm's loader in `.bashrc`, a note under `CLAUDE.md`'s block) are
  base text now, and import calls them unchanged once the base layer holds them. Until now they turned the whole block
  into base text.
- On a work profile, push keeps only the lines an `import` entry's shared text gained, blank lines included, in the
  profile's side file, and the shared file's line says `added lines kept in profile <p>`. A changed or removed shared
  line stops the push, naming the file and the rule, instead of copying the whole text into the profile, where it ran
  twice.
- A `json` entry's `arrayKeys` names arrays whose items match by one field (`{"profiles.list": "guid"}`): items with the
  same value merge key by key, a changed field goes to the layer that set it, and a keyed item's path prints and is
  typed as `<array>[<field>=<value>]` (`profiles.list[guid={…}].font.size`) in the preview, `mksync setting list` and
  `setting move`, `hold`, `unhold` and `revert`, which also take a whole item (`profiles.list[guid={…}]`). Type a keyed
  path in single quotes: PowerShell and zsh act on `{}` and `[]`. An item without the field, or two with the same
  value, stop that file with `ERROR` rather than guess.
- Windows Terminal's `settings.json` merges as `json` keyed by item (profiles by `guid`, schemes and themes by `name`,
  actions by `id`, keybindings by `keys`), so a job's own terminal profiles can live in its profile layer and editing
  one field of a shared profile no longer removes it from every machine. The repo's file stays the Windows layer, so
  every machine first sees it matching the repo.
- `mksync setting hold <file> [<key>]` and `mksync setting unhold`: keep one `json` or `gitconfig` key, or a whole
  file, as it is on this machine. Pull keeps the local value, push never sends it, and `status` and `diff` only count
  held differences, never showing their values. The hold list is the record's new `held` field; `mksync setting list`
  ends with a `Held on this machine:` group.
- `mksync setting revert <file> [<key>]`: takes the repo's value back for one key or one whole file on this machine,
  with a preview and a question (`--dry-run`, `--yes`), keeping a `.bak`. A held setting is refused.
- The no-sync-point push picker offers `h`, hold it here, on a machine with a record.
- `mksync bootstrap [--dry-run]` installs the apps and packages `packages/linux/` lists, on Ubuntu, with the bootstrap
  built into `mksync`; your settings files stay with `mksync pull`. Off Ubuntu it stops with
  `ERROR: bootstrap is Ubuntu only.`, exit 1, and it ends with the script's exit code. The script gains
  `--packages-only` for it, and takes the settings folder as its argument.
- `mksync setup` on a machine with no settings repo first makes one (`--create-repo <name>`, a new private repo from
  mksync's starter: a `sync-config.json`, a `.gitignore` and a leak-scan check pinned to this release) or clones one
  (`--clone-repo <owner/name>`), into `--repo-folder <path>` (default `~/<name>`). It asks against a temporary copy
  and makes nothing before `Run`; a failed run says `Run mksync setup again; it will use <folder>.` and the rerun,
  from any folder (that one included), picks up from there. With no terminal it stops with exit 2 and names the flags.
- `mksync doctor` says `OK settings repo is private` (or warns when it is public) and `OK leak-scan check is current`
  (or warns when it is older than this mksync's). Neither changes the exit code.
- `mksync push` writes this mksync's leak-scan check over an older one, lists it as `UPDATED
  .github/workflows/leak-scan.yml`, and sends it in the same pull request. `mksync preview` lists it too.
- `install.sh` in Git Bash, MSYS or Cygwin on Windows runs the PowerShell installer itself, with `--yes`,
  `--no-setup` and `--runtime` passed on, instead of stopping.
- `mksync setup` checks and clones a settings repo as its owner when `gh` holds the owner's token, and, for a repo
  reached over HTTPS, sets it to sign in to github.com as the owner: the summary lists
  `make git sign in to github.com as <owner> for the settings repo`, and a `login` run step after `record` prints
  `  Git signs in to github.com as <owner> in <folder>`. So a work machine whose active `gh` account is the work one
  still pulls and pushes your private repo.

### Changed

- The installers clone nothing: they download `mksync` over HTTPS (no `gh`) and run `mksync setup` in the folder
  they were started from, where setup uses the settings repo it finds or asks for one. Only `--runtime bun|node`
  (`SYNCSETTINGS_RUNTIME`) still clones the program repo. The install lines are now
  `curl -fsSL https://raw.githubusercontent.com/makubexD/SyncSettings/master/install.sh | bash` and
  `powershell -NoProfile -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/makubexD/SyncSettings/master/install.ps1 | iex"`.
  Setup's no-terminal stop with no settings repo also ends the install with `Setup needs a terminal.`, exit 0.
- `mksync doctor`'s git login warning ends `run mksync setup again` (was `run the install line again`), and the
  check is skipped for an `origin` over SSH, where the keys decide who signs in.
- With a record, the picker's question ends `skip (k) or hold it here (h)?`, `[s/r/k/h]` where it offers no `p`, and
  its retry line names `h`.
- The leak scan and the Ubuntu bootstrap are built into `mksync`: commit, push and `setup --bootstrap` no longer need
  `scripts/ci/leak-scan.sh` or `bootstrap/linux.sh` in the repo they run on. Setup offers the bootstrap on every
  Ubuntu machine.
- After a bootstrap with no desktop session, the last line is `Run mksync pull from a terminal on the desktop to
  finish.`

### Removed

- The `gh api … contents/install.sh | bash` and `… install.ps1 | Out-String | iex` install lines, and the installers'
  download through `gh`: use the `curl … | bash` and `powershell … irm … | iex` lines above (the program is public).
- The installers no longer write the settings repo's GitHub login (`mksync setup` does), and without `--runtime` they
  no longer clone or update `~/SyncSettings` (`%USERPROFILE%\SyncSettings`): update the program with `mksync update`
  and your settings with `mksync pull` (or `git pull`).

## v1.17.0 (2026-12-18)

### Added

- Every option that takes a value also takes it joined by `=` (`--profile=work-1`), `mksync push --message <msg>` is
  the long form of `-m`, and `--` ends the options of `pull`, `push`, `diff` and `check` (a path may start with `-`).
- `mksync profile list` and `mksync machine list` print the names, one per line, so the name `show`, `set` and
  `retire` need is easy to find. Until the repo is private and backed up, they say that other machines' names aren't
  known yet.
- Help for `pull`, `push`, `setup`, `setting move`, `profile set` and both `retire` commands ends with examples, and
  `mksync --help` names exit code 130 (setup cancelled).

### Changed

- **Breaking:** one no-terminal rule. A command that asks, run with stdin not a terminal, that reaches end of input
  before any answer stops with `ERROR: <command> needs a terminal or --yes.`, exit 2, and writes none of your files
  (push puts the repo folder back). It was a silent no (pull, push, setup, exit 0), a no with exit 1 (retire, export's
  missing values) or a yes (import's Overwrite). Piped answers work as before. Where `--yes` wouldn't help (import,
  or `--yes` already given) the line is `ERROR: <command> needs a terminal.` `install.sh` and `install.ps1` finish
  with `Setup needs a terminal. Run mksync setup when ready.` only when setup stops this way; any other setup error
  still fails the install. Input that is only a byte order mark, which Windows PowerShell 5.1 sends when it pipes
  nothing, is end of input.
- **Breaking:** `setting move`'s refusal with no terminal ends with a period, as the contract and every other
  `ERROR:` line do: `ERROR: setting move needs a terminal or --yes.`
- **Breaking, with the old form kept:** `mksync profile set <name> --reach all|profile`, spelled like setup's
  `--reach`. The old `mksync profile set <name> reach <value>` still works and prints a deprecation warning.
- **Breaking:** a word a command doesn't take is now `ERROR: unexpected argument <arg>.` instead of
  `Unknown option: <arg>`; an unknown option keeps `Unknown option: <arg>`. Both still exit 2.
- **Breaking:** every `ERROR:` line ends with a period (not one that ends in a path or a command to copy), and `push -m` with no message says `ERROR: -m needs a value.`
  as `commit` does (it was `Missing value for -m`).
- **Breaking:** `mksync --version` with an argument after it is a usage error (exit 2); `--version` after a command
  prints the version when the rest of the line is valid (`-m --version` is a message). A flag that takes no value (`--yes`, `--dry-run`, `--bootstrap`, …) may
  be given twice in every command; a repeated option that takes a value is still refused.
- `mksync --help` names `compare` in the `profile` line (`list, show, change, compare or retire profiles`).
- `mksync setup` at a terminal: on a fresh machine whose suggested profile is new, the list ends with `new: <name>`,
  marked, so Enter and its number pick it, instead of the list showing only `1) personal`.
- `mksync setup` at a terminal: value questions no longer offer `<` to go back when `<` would be kept as the value,
  and step titles use plain words (`sharing`, `sending changes back`, the value's prompt).
- `mksync setup --help`: `--existing` names its real default (keep, or stop in pull-only, when this machine has
  changes), and `--claude <claude-mode>` and `--mode <push-mode>` no longer share one placeholder.
- The Windows installer reports a cancelled setup (Ctrl-C) as cancelled, exit 130, instead of `setup failed`.
- `mksync setup --yes --existing keep` no longer asks where a new setting goes: its export takes the suggestion, as
  `--yes` does everywhere.
- mksync lets go of stdin once it stops asking, so it exits at a terminal and the bootstrap script gets every key.

## v1.16.0 (2026-12-14)

### Added

- `mksync profile compare` suggests what your profiles could share, without moving anything: settings every profile sets alike (move to all machines), settings every profile of one OS shares (move to that OS), and settings a profile repeats from the shared layers. Each suggestion is a `mksync setting move … --dry-run` command; a setting only one profile has is never suggested.

## v1.15.0 (2026-12-14)

### Changed

- Package drift no longer lists snaps that only lend shared files to another snap (GNOME and Mesa runtimes such as `gnome-core26` or `mesa-2604`, found with `snap connections`), so they need no line in `drift-ignore.txt`.
- `mksync` works from any folder: `pull`, `push` and `setup` run in the clone record its folder on this machine, and every command uses it when the folder you're in isn't a clone. Without one recorded, the error says to run `mksync` from the clone once.
- `mksync diff` is written for people: each changed file under `Changed in the repo`, `Changed on this machine` or `Changed on both sides`, named by its path on this machine, with its changed lines and the commands you can run next. Pull, push, setup and status read the same verdicts as before.
- `mksync` (status) asks you to review with `mksync diff` before it suggests a push or a `pull --force`; with files changed on both sides it says `mksync diff to review; it lists the command for each file.`
- `mksync update` prints each step with its time at a terminal (release found, download and size, checksum, replace), and a `What's new:` link after an update.
- The installers run `mksync setup` inside the clone, so a fresh install started from any folder finds the repo and records it.
- From a rehearsal on a copy of a work machine:
  - `mksync` (status) no longer suggests `mksync pull` when a pull would refuse (origin has updates and this machine changed a file the pull would overwrite); it says `mksync diff to review; it lists the command for each file.`
  - pull's and push's refusals end with that same line, instead of advice that could fail (`Run mksync push first, …`) or a literal `<path>`.
  - `mksync diff` names each repo-side file to pull when another file blocks a plain pull (`mksync pull ~/.gitconfig`).
  - A pull of picked files that leaves the whole machine matching the repo records the sync point, so a later edit of that file isn't counted as changed on both sides.
  - `mksync setup` outside a clone says to run `mksync setup` in the clone's folder.
  - `mksync diff` says when lines differ only in their line endings (CRLF and LF).
- A write whose repo or state folder is not an absolute path now fails, instead of landing in the folder `mksync` runs from.
- `mksync push` with new commits on GitHub takes them first when they change none of the files it sends (`Took 1 commit(s) from origin first; …`), instead of asking for a pull and a second push.
- `mksync diff` lists a file that needs a value under `Needs a value before it can sync`, by its path on this machine, instead of a `SKIPPED` line with its repo path.
- `mksync pull` and `mksync push` list the files they stop on or leave alone as `mksync diff` does: a heading such as `Changed on both sides (1)`, then each file by its path on this machine.
- A profile's `reach` (`all` or `profile`) decides where its changes go by default, in place of the profile's name: any profile can share like `personal` or keep its changes like a work profile. Existing profiles keep their behavior and get the field on their next write.
- `mksync setup` asks a new profile whether changes made on the machine should go to all your machines by default (`--reach all|profile`), `mksync profile show` prints a profile's reach, and `mksync profile set <profile> reach all|profile` changes it.
- A new setting suggests the profile on every profile, `personal` included, so a new key never goes to all machines unless you choose it.
- A new setting that names a file (a hook script, say) says which machines get that file, and suggests a group that all get it: a Linux-only script suggests `Linux machines`, a path mksync doesn't sync suggests `this machine`.
- Push stops, writing nothing, when a change would send a setting to machines that don't get the file it names (an answer, a move, or a shared change on a profile with reach `all`). The error names the change and the widest group to send it to.
- New items of one key that share a question are named in it (`Where do 8 and 9 go?`), and a pick wider than the suggestion asks `Send it to <group>? [y/N]` first, so a typo can't send a setting to more machines than you meant.
- A push you decline (`N` at `Open a PR with these changes?`) forgets its new-setting answers, so the next push asks them again instead of reusing a group you didn't send.
- A change under `All machines` whose file only some OSes get ends with those OSes, such as `(linux, macos only)`, so the block doesn't promise a file to machines that never get it.
- Claude Code's `advisorModel` stays on each machine, like `model`: push never sends it and pull never overwrites it.
- The lines pull and push show for a file changed on both sides name this machine's copy by its path here (`+++ this machine   ~/.bashrc`), not by its repo path.
  - On a work machine, `mksync diff` no longer promises a PR for a push: its rows say `save this file's changes`, and a note says push keeps changes to shared settings in the work profile (on this machine while the repo is public).
  - A push that only saved files in this machine's private profile says `1 file(s) saved on this machine only, …` and `Nothing to send: the changes stay on this machine.`, instead of `copied to the repo` followed by `the repo matches this machine`.

## v1.14.0 (2026-12-10)

### Changed

- A machine with no sync point compares each file with the repo's history: a file that equals an older repo version is `IN` (pull takes it, push leaves it alone) instead of `?`. Only a file that equals no repo version stays `?`.
- A pull never overwrites changes no repo version has without `--force`: a `?` file stops it as an `OUT` file does, with its changes shown, and a pull with no `?` file asks `[Y/n]` and runs with `--yes`, as with a sync point.
- Setup suggests keeping this machine's changes (`2`, or `3` in pull-only mode) whenever a file is `OUT`, `BOTH` or `?`, and its `backup` guard covers `?` files.
- An overwrite of this machine's changes (`pull --force`, setup's `backup`, the push picker's `r`) prints `dropped <n> line(s) only this machine had; <file>.bak keeps them`, and keeps that run's dated backups in a `kept-<run>` folder that pruning never removes.
- Backup run folders are created readable by their owner only: their copies hold filled-in values.

## v1.13.0 (2026-12-01)

### Changed

- The value checks read a git config entry as git reads it: a profile value split by a quote pair, a continued line or a backslash in a subsection is refused like a plain one.
- Refusals, listings and push errors never print a refused value: `setting list` hides it in any case, `setting move` names the key as the listing prints it, and a `json` key path prints hidden.
- `setting list` orders git config rows by what it prints and shows `removed` for a `json` marker.

## v1.12.0 (2026-12-01)

### Added

- A git config key moves between layers: `mksync setting move` moves a `gitconfig` entry's key, and `mksync setting list` shows the entry key by key.
- `p` (keep in the profile) at the no-sync-point picker covers git config files.

### Changed

- On a work machine, a changed or new git config key narrows to the profile layer on push, as a `json` key does.
- `.gitconfig` and `.gitconfig.local` switch to `merge: gitconfig` in a later PR, once every machine runs this release
  and only after the design's Open item "Left by profile-isolation phase 4" (git escapes get past the value checks) is
  fixed.

## v1.11.0 (2026-11-30)

### Added

- `mksync check` warns about a setting that names a file this machine doesn't get:
  `WARN <layer>: <path> isn't on this machine (<reason>).`, for paths in `json` entries and `@` lines in `import`
  entries. The exit code doesn't change. CI refuses a shared layer that names a file of a module limited to some
  profiles.
- A profile or machine layer can take out a key or array item an earlier layer sets: `"mksync:remove"` in a `json`
  layer, `#mksync:remove <name>` inside a section of a git config layer.
- A new merge type, `gitconfig`, merges git config files key by key (section, subsection and name, as git reads them).
  Comments, blank lines and spacing are no change.

### Changed

- On a work profile, a push that removes a shared setting asks
  `Change <n> removes <path> on this machine. Remove it from <group> too? [y/N]`. No, end of input or `--yes` keep it
  for the other machines with a removal marker in the profile layer, instead of stopping the push. A whole file's
  removal still stops.
- `.gitconfig` and `.gitconfig.local` stay `whole` in this release: v1.10.0 can't read `merge: gitconfig`, so they
  switch in a later PR, once every machine runs this release.

## v1.10.0 (2026-11-30)

### Added

- A module in `sync-config.json` can name its profiles: `"profiles": ["personal"]`. On a machine whose profile isn't in
  the list the module is off, even when the profile lists it, and `mksync machine show` says
  `<m> off, profile <p> only`. A value that isn't a non-empty list of profile names stops every command, exit 1.
  `claude-worker` is `personal` only.

### Changed

- `mksync setup` no longer adds a module to a new profile its `profiles` leaves out: Claude plus DeepSeek on a work
  profile gives `claude` without `claude-worker`. The Claude mode is still saved as answered.
- The worker's settings (its PR merge permissions, the worker-mode guard, the metrics and context-gate hooks,
  `autoMode` and `CONTEXT_CLEAR_AT`) and the personal instructions in `CLAUDE.md` moved from the shared layers to the
  `personal` profile layer. Work machines no longer get them.
- `~/.claude/RTK.md` is Linux and macOS only (module `rtk`), where `CLAUDE.md` imports it. On Windows, delete
  `~/.claude/RTK.md` by hand: mksync never deletes a file whose entry no longer applies.
- The workflow guide page is Linux only and lives in `dotfiles/linux/claude/docs/`.

## v1.9.0 (2026-11-30)

### Added

- At a terminal, `mksync setup` asks one question at a time: `Step <n> of <total>: <name>`, a numbered list with the
  suggestion marked, a hint line and `Answer [<suggestion>]:`. `<` goes back a question.
- The review is a menu: `1) Run  2) Back  3) Change an answer  4) Don't run`. Change an answer asks the one you pick
  again, then only what that change makes new. `Don't run` is `Stopped: nothing was written.`, exit 0. After a replace
  list or a guard block the default is `4`.
- Ctrl-C at a question or the review prints `Cancelled: nothing was written.`, exit 130. Ctrl-C after `Run` lets the
  current step end, starts nothing after it and prints `Interrupted during <step>; not started: <steps>.`, exit 130. A
  failing step adds `Done: <steps>. Not started: <steps>.` after its error.

### Changed

- Setup's questions run on one step engine, shared by the terminal and the plain lines; scripts, pipes and
  `TERM=dumb` keep the plain lines, in plainer words. `mksync setup --help` says how answers, back and scripts work.
- Colour follows `NO_COLOR` and `FORCE_COLOR`, per stream. Rules and symbols are UTF-8 in Windows Terminal or a UTF-8
  locale, else ASCII.
- `install.ps1` runs setup on its own console, so it gets the terminal layout, with UTF-8 output.

## v1.8.0 (2026-11-29)

### Added

- Every setup question has a flag: `mksync setup --linked-folder PATH=profile|machine|no` answers a linked folder's
  question (the path in any spelling: `~/`, `$HOME/`, `%USERPROFILE%\`), and `--value-layer KEY=profile|machine` a
  value's `kept on` question. Both repeat, the last one for a folder or key winning. A path naming no linked folder
  here, or a key no rule uses or the value table already places, stops with exit 2 before anything is asked.
- `Same as:` repeats those answers when they aren't the suggestion, so the line run with `--yes` writes the same
  record and profile.

### Changed

- `mksync setup --help` lists the two flags. Setup's choice lists live in one place, shared by the parser and the
  questions.

## v1.7.0 (2026-11-29)

### Changed

- A machine with no record shows `Next: mksync setup` in `mksync`, also when origin has updates or files differ.
  Setup pulls a clone that is behind before it scans (`Pulled <n> commit(s).`), unless the clone has changes not sent;
  that fetch gives up after `SYNC_FETCH_TIMEOUT`, as `mksync status` does.
- A first setup that would replace files already on the machine lists them (each keeps a `.bak`) and asks
  `Write the record and apply? [y/N]`, so Enter keeps your files; `--yes` still applies. GNOME settings the run would
  load over are listed too, as `<dconf path> (GNOME settings)`.
- Setup's summary says what a yes does, under `This will:`: the record, how many files it copies or exports, the
  Ubuntu packages and each linked folder.
- Setup's checks leave out the `no machine record` warning and stop with
  `Fix the MISSING items, then run mksync setup again.`
- A setup that ends well prints one `Done.` line with the next command; answer 3 ("stop") says the files were left as
  they are.
- Setup asks again, with the reason, after a typed value with placeholder text or a control character, a profile name
  it can't use, or a "kept on" answer other than 1 or 2.
- `mksync push` no longer tells you to run `mksync push`; its removal stop says
  `or remove it on a personal machine`; the commit box lines up; `mksync --help` gives the exit codes on two lines
  (saying no exits 0 for pull, push and setup, 1 for retire and setting move).
- Setup's confirm, met by the end of piped input, says `Run it again with --yes to apply without asking.`

## v1.6.1 (2026-11-29)

### Fixed

- On a work profile, `mksync diff`, `status` and pull's check read a whole file's profile copy: after a push kept it
  in the profile, the file no longer shows `OUT` and pull goes ahead.
- A home path saved with backslashes (`C:\Users\u`) no longer rewrites a forward-slash path on pull: a drive-path value
  takes the slash that follows its placeholder, so `<HOME>/.claude/...` in Claude Code's hooks stays `C:/Users/u/...`.

## v1.6.0 (2026-11-29)

### Changed

- Each machine keeps its own Claude Code model and effort: `model`, `effortLevel` and `modelSettings` in
  `claude/settings.json` are local-only. Push never sends them, pull keeps them (left unset too), and a fresh machine
  starts from the repo's value.
- On a work profile, `mksync push` keeps changes to shared settings in the profile: each change bound for all machines
  or this OS's machines moves to `Profile <p>`, and a `Kept in profile` line says how many. "Move a change?" can still
  send one wider; `--yes` keeps them in the profile. `mksync preview` shows the same. `personal` is unchanged.
- On a work profile, `mksync push` asks before removing a shared setting
  (`Change <n> removes <path> from <group>. Send the removal? [y/N]`); no, end of input or `--yes` stops with
  `Nothing sent`, exit 1.
- The status line shows `CLEAR` only when `CONTEXT_CLEAR_AT` is set; the Linux layer of `claude/settings.json` sets it
  to `200000`.

## v1.5.2 (2026-11-28)

### Changed

- Once the repo is private, `mksync push` commits this machine's record, its profile and their layer folders
  (`machines/`, `profiles/`) with the files, the public name included; the leak scan still reads everything in them
  but the record and profile JSON. While public they stay held, as before.
- At pull's `Apply these changes? [Y/n]`, an empty answer applies only at a terminal; piped, it is no
  (`Nothing applied.`), as end of input already is.

### Fixed

- Every error line that echoes a typed argument (`Unknown option:`, an unknown command or verb, a missing profile or
  machine, a `--value` key, a path) shows control and format characters as `\u{<hex>}`, so a typed escape sequence
  can't drive the terminal. Values, answers and suggestions also refuse the soft hyphen, invisible operators and tag
  characters.
- With a repo store, `profile show` and `profile retire` name `profiles/<name>.json` for a missing profile.

## v1.5.1 (2026-11-28)

### Changed

- Faster `status`, `preview`, `push`, `doctor` and `statusline`; every output is unchanged. Medians of 5 runs, before
  and after, on Linux and in the Windows VM ([Performance](docs/performance.md#after)):
  - `status` 1,286 → 869 ms on Linux and 3,046 → 1,421 ms on Windows: the fetch runs alongside the import check, and
    Windows reads the OS name while the fetch is in flight.
  - `preview` 2,307 → 949 ms on Linux and 1,931 → 1,492 ms on Windows: the package lists run at the same time, and the
    public-repo guard overlaps the export's snapshot (so does `push`'s).
  - `doctor` 1,463 → 530 ms on Linux and 236 → 146 ms on Windows.
  - `statusline` 251 → 144 ms on Linux and 1,616 → 492 ms on Windows: its six `git` calls run at the same time.
  - `--version` 68 → 18 ms on Linux: the program is compiled with `--minify --bytecode`.
- `MKSYNC_TRACE=<file>` writes one line per child step to that file, for timing runs; unset, nothing changes.

## v1.5.0 (2026-11-28)

### Changed

- `mksync pull` asks `Apply these changes? [Y/n]` once the diff check has passed: nothing here is newer than the repo,
  so Enter applies. Any other typed answer, and end of input, applies nothing. `mksync pull --force` (which skips the
  check) and a first pull with no sync point still ask `[y/N]`, where Enter is no.
- `mksync` with no command runs `mksync status`, as the docs always said, instead of printing the usage line with
  exit 2.
- A first word that is no command prints `ERROR: unknown command <word>` and `Run mksync --help for the list of
commands.`, exit 2, instead of the usage line.
- A missing or unknown verb names its group: `ERROR: machine needs show or retire`, `ERROR: unknown profile command
<verb>` and the like, then `Run mksync <group> --help for its commands.`, exit 2. `mksync machine list` was
  `Unknown option: list`.
- The contract's flag errors now say exit 2, as the program always did; nothing in the program changed.

### Added

- `--help` and `-h` at every level: `mksync --help` lists the commands, and `mksync <command> --help` or
  `mksync <group> <verb> --help` explains one, exit 0, without running it.
- `mksync profile show [<name>]` prints a profile (this machine's by default): its label, modules, the names of its
  values (never the values) and the files its layer holds.

## v1.4.0 (2026-11-27)

### Added

- `mksync setting list [--profile <p>]` shows every setting this machine's OS, profile and machine layers set above
  the shared base, each layer's value side by side (values only as their placeholders). While the repo is public it
  ends with `Other profiles: unknown while the repo is public.`
- `mksync setting move <file> [<key>] --to base|os|profile|machine [--dry-run | --yes]` moves one JSON key, or one
  whole file, from the narrowest layer that sets it to another, keeping this machine's merged result. Text bound for
  the base or an OS layer is refused when it holds a profile value or a machine value, a profile-only placeholder or this machine's home
  folder, or when the leak scan finds something. It previews the writes and asks `[y/N]`; it commits nothing, and
  `mksync push` sends a base or OS move through its PR.

## v1.3.0 (2026-11-27)

### Changed

- `mksync setup` guesses the profile from the scan, never from the domain's name: `personal` on Linux with no domain,
  else a new `work<n>` one past the largest `work<n>` or `work-<n>` this machine knows. A `Guess:` line names it
  before question 1, and Enter takes it. `--yes` takes only a `work<n>` guess, and only once the repo is private;
  otherwise it still stops with `ERROR: missing --profile`.
- Setup guesses the public name push branches use (`<profile>-<os>`), shows it as `Public name:` and saves it;
  `--alias <name>` sets it. `push --yes` takes the same guess for a record that has none.
- `--no-bootstrap` skips the Ubuntu bootstrap question, and `--yes` alone now means no instead of asking;
  `--bootstrap` with `--no-bootstrap` stops with exit 2. `Same as:` names the choice.
- Setup asks every value before the summary, with its guess, and nothing after the confirm. The summary's `Values:`
  block shows each value and where it came from; a declined confirm writes nothing. `setup --yes` takes every value
  guess and stops on a value without one: `ERROR: missing value for <KEY>; pass --value KEY=<value>`, exit 2.
- `--value KEY=VALUE` (repeatable) answers a value without asking, and `Same as:` repeats typed answers, quoted.
- Replacing a machine asks each machine value with a fresh guess for this machine, else the old value.
- A new work profile can have a short private `label` (`--label`, or asked after question 1), shown in the profile
  list and the summary; it never goes into a branch, commit or PR.

## v1.2.2 (2026-11-27)

- A machine with two GitHub accounts in `gh` (a work one active, the repo owner's beside it) now reaches the owner's
  private repo. The installers write a credential helper into the clone's own `.git/config` that asks
  `gh auth token --hostname github.com --user <owner>`, so `git pull` signs in as the owner; nothing goes into `~/.gitconfig`. Every `gh` call
  `mksync` makes (`pr create`, `release view`/`download`, `repo view`) runs with the owner's token in `GH_TOKEN`; the
  active account is never switched and the token is never printed or stored. `gh pr create` is pinned to the clone's
  origin repo.
- `mksync doctor` has a `git login` line: `OK`, or `WARN git login: git signs in as another GitHub account; run the
install line again` when a clone still signs in as someone else (it reads the helpers from every git scope).

## v1.2.1 (2026-11-27)

- `mksync preview`, `mksync push` and `mksync export` print the package drift report again on Linux, after the orphan
  report: the `DRIFT` lines `mksync doctor` counts (`WARN drift: <n> package(s) differ; run mksync preview`) are now
  the ones preview shows. A run with `--only` or picked push paths skips it. The report still changes no file, count
  or exit code.
- A `suggest` that names a source this program doesn't know, as a config written for a newer mksync can, now stops
  with `ERROR: sync-config.json: entry <file> has an unknown suggest source <name>; if the config is newer, run mksync
update.`, exit 2, instead of "has an invalid suggest". A wrong shape keeps that line and exit 1.

## v1.2.0 (2026-11-27)

- More of the first run is guessed: a value rule's `suggest` takes one source or a list, and the first source that
  answers is the suggestion. New sources, read locally with no network: `origin-owner` (the owner in the clone's
  `github.com` origin), `gh-hosts-login` (`gh config get -h github.com user`), `passwd-name` (the full name of this
  Linux or macOS user) and `gh-path` (`gh` on `PATH`). `sync-config.json` uses them for `<YOUR_GH_OWNER>`,
  `<YOUR_GH_USERNAME>` and `<YOUR_NAME>`.
- `<GH_CLI_PATH>` takes the `gh` found on `PATH` and saves it as a machine value; the fixed default is the fallback.
  It is never asked.
- The first push of a machine with a record suggests an answer for files that offer no `p` (an import, dconf or a
  folder): `[s/r/k] [s]` on `personal`, `[s/r/k] [k]` on a work profile, and Enter takes it. Without a record the
  question is unchanged.
- The public name push suggests is `<profile>-<os>` (`work2-windows`, `personal-linux`) instead of your login.
- A profile value is refused only as a whole token, ended by any character but a letter or digit: `A4` no longer
  refuses `#90a4ae`, but still refuses `team-A4_tools`. The `refused:` line names the change number the block above it
  prints for that change.

## v1.1.10 (2026-11-27)

- The first push of a machine with a record offers `p` for a JSON settings file or a whole-file entry:
  `Send this machine's version (s), keep its differences in profile work2 (p), take the repo's (r) or skip (k)? [p]`.
  `p` keeps the file's differences in the profile layer and leaves the shared file alone; for a JSON file, shared
  settings this machine lacks are added to it (a `.bak` first) and every value it had stays. Push prints
  `PROFILE <file>  (<n> change(s) kept in profile <p>; <m> shared setting(s) added here)`. Enter takes `p` on any
  profile but `personal`, `s` there. While the repo is public the profile stays in local state, so `p` alone opens no
  PR. `--yes` takes each file's suggestion, and its warning names the profile; on a work profile it stops with
  "could not tell which side is newer" when the diff fails, instead of sending everything (`--force` still sends).
- A change keeps its number through moves: after `1` moves to the profile, the next block still calls it `1`, and a
  group lists its changes in number order.
- A push that ends with `Nothing to send.` records the sync point at `HEAD` when no file was skipped, no path was
  picked, the clone is clean and up to date with `origin/master`. A first sync answered with `r` and `p` alone no
  longer asks the whole picker again, and `mksync diff` stops saying `?`.
- `mksync preview`'s summary counts the files waiting for a value:
  `3 file(s) would change; 1 more wait(s) for a value (mksync push asks for it).`
- An interactive `mksync pull` asks for every value this machine uses that nothing fills, as push does, before its
  check and guard, so it no longer stops with "could not tell which side is newer" for a missing value. `--yes`, and
  end of input to a question, keep the stop.
- The check's change block shows a missing value as its placeholder (`<YOUR_GH_OWNER>`) instead of an internal
  marker.

## v1.1.9 (2026-11-26)

- The first push of a machine with no sync point asks about each file that differs, in path order, with its line
  count: `Send this machine's version (s), take the repo's (r) or skip (k)? [s/r/k]`. `r` takes the repo's version
  (keeping a `.bak`), `k` leaves both sides, and with no `s` file push prints `Nothing to send.` and opens no PR. End
  of input skips the rest. `--yes` still sends every file that differs, after its warning.
- Push asks for every value this machine uses, also for files it doesn't send and with picked paths
  (`mksync push <path>`), and asks before it compares the two sides, so a file waiting for a value is no longer passed
  over: a file changed on both sides now stops the push. It saves every value it knows first, so the commit's search
  knows them all. `mksync push --yes` stops with the missing-value line when any of them is unknown, before anything
  is exported or pushed.
- `mksync pull` and `setup` stop with "could not tell which side is newer" when the diff left out a file for a
  missing value, since that file can hold this machine's change. `mksync push` asks the value.
- `mksync preview` and push's commit search every changed file for each value this machine knows (saved, inferred or
  a default) and for its hostname, whatever the file's own rules: `ERROR: a cached value for <PLACEHOLDER> is in
<file>; …` or `ERROR: this machine's hostname is in <file>; …`, with a hint to move the line to
  `~/.gitconfig.machine` or `~/.bashrc.local`. The value is never printed.
- `mksync diff` goes on past a file whose value is missing: it prints
  `SKIPPED <file>  (needs <PLACEHOLDER>: mksync push or pull asks for it)` and exits 3.
- On Windows, a file under `dotfiles/windows/` that differs only in line endings (CRLF against LF) is no change.
- The leak scan allows the bare SSH address of the big Git hosts (`insteadOf = git@github.com:`, also
  `git@gitlab.com`, `git@bitbucket.org`, `git@ssh.dev.azure.com`). Followed by an owner or a path
  (`git@github.com:Org/repo`) it is still a hit, as `git@` at any other host is.

## v1.1.8 (2026-11-26)

- Claude's `settings.json` names the owner of your own repos with its own placeholder, `<YOUR_GH_OWNER>`, apart from
  `<YOUR_GH_USERNAME>`, git's credential account in Windows' `.gitconfig.local`. On a work machine the two can differ.
  Nothing to migrate: push and pull read the owner from the unchanged line in your local file.
- The value question names the files that need the value: `GitHub username (~/.gitconfig.local):`.
- `mksync preview` lists every file when a value is missing. A file waiting for one reads
  `SKIPPED <file>  (needs <PLACEHOLDER>: mksync push asks for it)`, the rest are shown and scanned, and preview exits 1.
  `mksync check`'s note reads `needs <PLACEHOLDER>: mksync push or pull asks for it`.
- `mksync doctor` reads git's own view of its config and warns, without changing its exit code, about
  `~/.config/git/config`, an include mksync doesn't sync, a missing `~/.gitconfig.local`, and on Windows a `gh` on
  `PATH` that isn't the saved `<GH_CLI_PATH>`.
- A rule can suggest its answer: `"suggest": "gh-login"`, `"git-user-name"` or `"git-user-email"` runs
  `gh api user --jq .login` or `git config --global user.name` / `user.email` and shows the result as the question's
  default, `GitHub username (~/.gitconfig.local) [you]:`. Enter takes it, typing replaces it, and `--yes` (push and
  pull), end of input and `preview` never use it; output with a control character is no suggestion. The config check
  refuses any other `suggest`. `<YOUR_GH_USERNAME>`, `<YOUR_NAME>` and `<YOUR_EMAIL>` use them.

## v1.1.7 (2026-11-26)

- A rule's `defaultEnv: "HOME"` is the home folder on every OS. On Windows, which sets no `HOME`, it is `%USERPROFILE%`
  with forward slashes (`C:/Users/you`), the form Git Bash and Claude Code's hook commands read. A Windows machine no
  longer stops at `missing value for <HOME>` (Claude's `settings.json`), and pull no longer asks for it. Other
  variables are read as they are.
- Sanitize also replaces a Windows path value written with the other slash: `C:/Users/you` in its backslash forms
  (`C:\Users\you`, `C:\\Users\\you`), and a saved `C:\Users\you` as `C:/Users/you`. The leak scan's `windows-profile` rule now also finds `C:/Users/…`.
- `mksync push` asks for a value nothing fills (saved, read from this machine's files, `default`, `defaultEnv`), as
  `pull` does, and saves the answer on the profile or the machine record (`.user-values.json` without one). An empty
  answer or end of input stops the run. `--yes`, `preview`, `diff` and `check` never ask.
- A value that holds placeholder text, such as a pasted `<HOME>`, counts as no value: push and pull refuse it as an
  answer, and a saved one is never written into a file.
- On Windows, answers piped from PowerShell no longer read its byte order mark as the first answer.
- The missing-value stop names the way out:
  `missing value for <PLACEHOLDER>: run mksync push or pull in a terminal to enter it`. It replaces
  "add it to profile … or machine …" and "add it to .user-values.json".
- On Windows, `mksync doctor` no longer counts `<HOME>` as unset. With a machine record, its values line reads
  `<n> value(s) not saved yet; mksync push or pull fills them from this machine's files or asks for them`.

## v1.1.6 (2026-11-26)

- `mksync push` and `mksync preview` read each placeholder's value from this machine's own files, as `pull` does, and
  push saves it (on the profile or the machine record). A machine set up with "stop" no longer stops at
  `missing value for <YOUR_NAME>` with nothing to fill it in. Export reads a value only from a line nothing else
  could be taken for: exactly one local line fits the repo line, and every file agrees. A `defaultEnv` that is set,
  such as `HOME`, wins. Anything less certain still stops, so a shifted line can't leave a real value unsanitized.
- Push refuses a profile's value in a shared file also when the value was just read from this machine, not only when
  it was saved before.
- With a machine record, `mksync doctor`'s values line reads
  `<n> value(s) not saved yet; mksync push or pull reads them from this machine's files; pull asks for the rest`; setup no longer asks for
  them there.
- `mksync setup` suggests `3) no` for a linked folder in or under a hidden one, such as `~/.nvm` or `~/.cargo/bin` (`~/.config` aside):
  Enter no longer
  syncs a tool's install folder.

## v1.1.5 (2026-11-26)

- `mksync doctor` on Windows reads `OK bash` when Git Bash is found from `git`, as the leak scan finds it. Before, it
  looked for `bash` on `PATH` only: a machine with just Git's `cmd` folder there was told to install Git, and WSL's
  `bash.exe`, which the scan never runs, counted as found.
- Commands installed as Windows app execution aliases (`winget.exe` in `WindowsApps`) are found on `PATH`, so the
  doctor names `winget install …` where winget is installed.

## v1.1.4 (2026-11-26)

- `mksync push` no longer puts the machine's hostname in the branch name. A machine's record keeps a public name
  (`alias`), asked once on its first push from a terminal: the login is suggested and the hostname is refused. Without
  a terminal and with no public name, push stops before committing and says so.
- The status line shows only the last part of a Windows directory (`C:\…\SyncSettings` → `SyncSettings`).
- Commands (`git`, `gh`, `bash`) are found on `PATH` only. On Windows a `git.exe` in the clone used to run in place of
  git; relative `PATH` folders are now skipped on every OS.

## v1.1.3 (2026-11-25)

- A new key in a JSON file the repo holds in one layer only (Claude's `settings.json`) no longer goes to "All
  machines" by itself on a machine with a record. `mksync push` asks where it goes and suggests the profile, or all
  machines on `personal`; `mksync preview` and `mksync diff` plan that suggestion. A work machine's own Claude
  settings now stay in its local state while the repo is public.
- The leak scan no longer flags a GNOME extension ID in a dconf `.ini` on Windows. A Windows path's drive letter
  (`C:\…`) is read as part of the file name, so hit lines show the right line number there too.
- `mksync setup` asks `Write the record?` after "stop", since nothing is applied.
- `mksync diff` no longer lists a file under an old `<file>.linked/` folder in the repo (the Windows `vs.bat` before
  `MakuCustomAlias` became its own entry): nothing reads or writes those folders any more.

## v1.1.2 (2026-11-25)

- `mksync diff` sees every layer of a JSON file (common, OS, profile and machine), not only the last one. Before, it
  could say `This machine and the repo agree.` when `mksync check` said a pull would drop a new item, and the pull
  guard, setup's "keep mine" and the status line agreed with it. They now stop, or keep the item.
- Such a file still prints one line. A change in the repo and one on this machine in different layers is `BOTH`.
- `--only` accepts the path the diff prints when the file also has a profile or machine layer.
- The `ctx-print-guard` hook is synced for Linux.
- A JSON file whose local version is what the repo already builds, with the change in another layer, no longer prints a
  false `BOTH`.
- `mksync diff` exits 1 for a file it can't plan (invalid JSON, or a new setting on a machine with no record) instead of
  saying both sides agree, so `mksync pull` stops until it's fixed or `--force` is given.
- One run's backups always go into one folder, even when the run crosses a second.
- `mksync push` no longer sends the repo's newer files back to their old version: it leaves `IN` files alone and stops on
  `BOTH`. `mksync push --force` sends `BOTH` files as this machine has them.
- A `BOTH` file that stops a pull or push shows the lines of both sides.
- Pull and push still ask, but Enter is now No (`[y/N]`); `--yes` still applies. A declined push puts the repo folder
  back as it was.
- `mksync diff` also sees the base file of an `import` entry with an OS layer, and a layer the repo gained.
- A commit that has to bring the clone up to date first records no sync point.
- New page: [Pull and push modes](docs/pull-push-modes.md).

## v1.1.1 (2026-11-23)

- "Keep mine" in `mksync setup` no longer undoes the repo's newer files. After a first sync it sends only the files
  changed on this machine (`OUT` and `BOTH`) into the repo folder, then imports, so files changed only in the repo
  still arrive. Before a first sync it still sends everything. With the bootstrap, setup does this before the script,
  whose import step then only imports.
- `mksync setup` with nobody to answer (no terminal, such as Claude Code's `!`) no longer applies: end of input at
  `Write the record and apply? [Y/n]` stops with `Stopped: nothing was written.` An empty answer is still yes, piped
  answers still work, and `--yes` still applies.
- New shared cases prove `mksync pull` stops before overwriting a JSON file that holds an item only this machine has
  (a hook, say). The contract explains why an import drops such an item and that `mksync push` keeps it.

## v1.1.0 (2026-11-23)

- `mksync setup` keeps this machine's changes. It asks every question first, the bootstrap one included, then shows
  the summary and asks `Write the record and apply?`; a no writes nothing.
- Above question 4 a line says how many files the import would overwrite and, after a first sync, which side changed
  them. With `OUT` or `BOTH` files it suggests "keep mine"; "back up and replace" lists them and needs a `[y/N]`
  confirm, and `--yes` refuses, as `mksync pull --yes` does.
- A yes to the bootstrap no longer drops answer 4: setup hands it to `bootstrap/linux.sh`, whose import step backs up
  and replaces, keeps this machine's files (export, then import), or stops, before the links, plugins and preview.
- A pull-only `--yes` refusal no longer suggests `--existing keep`, which pull-only can't use.

## v1.0.2 (2026-11-20)

- Installs and `mksync update` check the program against `SHA256SUMS` only. The attestation check is gone, since
  GitHub makes no attestation for a private repo on the Free plan.
- Both files come from the same release: through a signed-in `gh`, or over HTTPS while the repo is public.
- The docs describe the finished program: finished plans and research moved to `docs/archive/`, the README has a
  "Develop" section, and this changelog starts.

## v1.0.1 (2026-11-20)

- Private-repo prep: the installers and `mksync update` work through `gh`, so they keep working once the repo is
  private.

## v1.0.0 (2026-11-20)

- One engine: `mksync`, the TypeScript program, is the only engine. The bash and PowerShell engines are deleted.
- `sync-config.json` is config v2; a v1 config stops with exit 2.
- The Claude layout is live, and a fresh Ubuntu bootstrap runs the installed program.
- Update from `v0.9.0` with `mksync update`.

## v0.9.0 (2026-11-18)

- Cut-over part 1: the config is read by `schemaVersion`, and the layout's personal keys are in place.
