# No silent loss, phase 4: finer merges

Phase 4 of [`plan-no-silent-loss.md`](plan-no-silent-loss.md), gaps I and J. Branch `feat/nsl-4-array-keys`. Started
2026-12-28. Three parts, each a design decision before its cases: (1) Windows Terminal's settings to `json` with item
keys, (2) a layered merge for shell rc files, (3) a `check-config` warning for `whole` on a file type with a finer
merge. Development comes first: nothing here runs on the real machines until the final round.

## Part 1: item keys for `json` arrays **Done** 2026-12-28

### Decided (2026-12-28, option B, approved by the user)

The user compared plain `json` (A) with `json` plus item keys (B) and chose B. Under A, `json` compares array items
whole, so editing one field of a shared Windows Terminal profile (its font) removes the profile from every machine's
layer and asks about the edited copy as a new item: the same silent loss this plan stops.

1. **`arrayKeys`.** A `json` entry may set `arrayKeys`: an object mapping an array's key path (object keys joined with
   `.`, as `profiles.list`) to the field that names its items (`guid`). Other entries are unchanged.
2. **Merge and split.** In a keyed array, two items with the same key value are one item: they merge key by key, a
   later layer winning, as objects do. Order: the base's items in its order, then each later layer's new items, as
   arrays merge today. A changed field goes to the layer that set it; a new item is a new setting (asked, or taken from
   `destinations`); a removed item is removed from the layer that added it, or by a `mksync:remove` marker.
3. **Paths.** A keyed item prints as `<array>[<field>=<value>]` and a key inside it continues with `.`:
   `profiles.list[guid={61c54bbd-…}].font.size`. The preview, `setting list`, `profile compare`, `setting move`,
   `setting hold`, `setting unhold`, `setting revert` and `destinations` all use this form, and the commands that take
   a `<key>` read it back. A `destinations` entry for `<array>[]` also answers each new item of a keyed array.
4. **Stop, don't guess.** In a keyed array of any layer or of the local file, an item that isn't an object, has no key
   field, has a key that isn't a string, or repeats another item's key stops that file: `ERROR`, note
   `<array>: needs an array of items, each with its own "<field>"`, nothing of that file written. One bad file doesn't
   stop the rest.
5. **Config check.** `arrayKeys` only on a `json` entry (`can not use arrayKeys with merge <merge>`), an object of
   non-empty strings (`needs arrayKeys as an object of non-empty field names`), no path inside another keyed path
   (`has arrayKeys path <p> inside keyed path <q>`). Each stops with exit 1, as every other shape check does.
6. **Windows Terminal.** The `windows-terminal/settings.json` entry becomes `json` with
   `{"profiles.list": "guid", "schemes": "name", "themes": "name", "actions": "id", "keybindings": "keys"}`. The repo
   file stays the Windows layer, so every machine first sees "matches the repo". Each job's own profiles live in its
   local profile layer, never in the public repo, until the split's S5.
7. **Inside.** Each layer and the local file are read with every keyed array turned into an object keyed by its item
   key; the existing object rules merge, split, remove, hold and move; the arrays are rebuilt before writing. One
   helper prints and parses keyed paths.

### Confirm on Windows (final round)

- Terminal's generated profiles (WSL, Git Bash, Visual Studio shells) carry the same `guid` on every machine. A machine
  without that program should not show the profile: check on a real machine.
- Terminal rewrites `settings.json` in its own layout; the next `mksync status` must still say it matches.
- Every `actions` item carries an `id` and every `keybindings` item a string `keys` (CLI-26). An old-style action
  without `id`, an unbind (`"command": null`) or a `keys` list stops the file with `ERROR`: check a real Terminal file
  on each work machine before the first pull; if one fails, take `actions` or `keybindings` out of `arrayKeys`.

### Steps

1. **Contract and docs first.** `docs/sync-contract.md` ("json entries", key paths, the commands' `<key>`),
   `docs/configuration.md` (`arrayKeys`), `docs/design-layers.md` (decision). Docs: those three.
2. **Shared cases, red.** Import merges a profile layer's item into a keyed array; a changed field inside a keyed item
   goes to its layer in preview and export; a new keyed item asks with its printed path and is taken by
   `destinations`; a removed item; a bad item stops the file; `setting list` and `setting hold` with a keyed path;
   config errors for `arrayKeys`. Show each failing against the current program.
3. **Code.** The keying helper (`src/core/json/`), merge and split, path printing and parsing for move, hold, revert,
   list and show, the config check. Unit tests first for each.
4. **The Windows Terminal entry.** `sync-config.json` switches; a case shows the repo file matching itself.
5. **Audits and docs.** `cli-auditor` pass, CHANGELOG, this file marked **Done**. The audit's CLI-21 to CLI-25 were
   fixed (a whole item by its printed path in move, hold and revert; quoted keyed paths in help; config-error cases);
   CLI-26 is under "Confirm on Windows".

## Part 2: layered shell rc files **Done** 2026-12-29

### Decided (2026-12-28, option A, approved by the user)

The user compared one file per layer, sourced from the rc file (A), with marked blocks inside one file (B), and chose
A: it builds on the `import` merge `CLAUDE.md` already uses, and each layer stays a plain file. Then, on two questions
the probe raised, the user chose "always list the machine's layers" and "keep only added lines".

1. **`importStyle`.** An `import` entry may set `importStyle`: `markdown` (the default, as today) or `shell`. Shell
   writes the marker `# mksync: layers below are written by mksync pull` and, per layer,
   `if [ -f "$HOME/<path>" ]; then . "$HOME/<path>"; fi`, where `<path>` is the side file's path under `~/`. A shell
   entry needs every local path under `~/`, and local paths and `importName` without `"`, `$`, `` ` `` or `\`;
   otherwise the config stops with exit 1.
2. **Every layer listed (shell only).** The block names every layer after the base text's on this machine (the OS,
   profile and machine slots that come after it), whether or not it holds a file: the `[ -f ]` guard skips a missing
   one. A machine starts its own layer by creating the side file (`~/.bashrc.work-1`): it runs at once, and the next
   push adds it to that layer. Pull writes a side file only for a layer that holds one. `markdown` keeps listing only
   layers that hold a file, since an `@` line can't be guarded.
3. **Lines below the block (both styles).** The marker that counts is the last marker line whose next non-blank line
   is an import line or the end of the file. The block is that marker with the import and blank lines after it. Lines
   after the block (an installer appends its loader there) are base text, stored after the text above the marker; the
   next pull writes them above the block. Until now any such line turned the whole block into base text.
4. **Compared by parts.** Import calls the local file `UNCHANGED` when its base text and block are what pull would
   write: lines below the block that the base layer already holds, blank lines after the block and a missing final
   newline aren't a change.
5. **A work profile keeps only added lines (both styles).** When a profile's reach is `profile` and the base text
   gains lines (every line of the layer's base text still there, in order), export keeps the new lines in the
   profile's side file, blank ones included, after its own text, and leaves the base layer as it is (its line notes
   `added lines kept in profile <p>`); a side file that already ends with those lines gets nothing again. A base text
   that lost or changed a line stops that file with `ERROR`, note `a work profile keeps only added lines; undo the
   shared change or push it from personal`, nothing of it written; push stops before sending anything and prints that
   reason. Until now the whole base text was copied into the profile, so it ran twice.
6. **The rc entries.** The Linux and Windows `.bashrc` and the macOS `.zshrc` become `import` with `importStyle`
   `shell` and `importName` `.bashrc.{layer}` (`.zshrc.{layer}`). Login files (`.profile`, `.bash_profile`,
   `.zprofile`) stay `whole`. A machine with a record sees `IN` for its rc file once: the first pull adds the block.

### Confirm on Windows (final round)

- Git Bash's `$HOME` is the folder the program calls `~` (`C:\Users\<user>`), so the block's lines find the side
  files: check on a real work machine before its first pull of the new entry.

### Steps

1. **Contract and docs first.** `docs/sync-contract.md` ("`import` entries", "Move a change"), `docs/configuration.md`
   (`importStyle`), `docs/design-layers.md` (decision). Docs: those three.
2. **Shared cases, red.** A shell entry's pull writes the block for every later slot and only the side files that
   exist; a new local side file is pushed to its layer; lines below the block are base text on export and `UNCHANGED`
   on import (markdown too); a work profile keeps added lines, and stops on a removed one; config errors for
   `importStyle`. Show each failing against the current program.
3. **Code.** `src/core/merge/import.ts` (style, slots, tail, parsed compare), the config check, the snapshot reading
   every slot's side file, the narrowing. Unit tests first for each.
4. **The rc entries.** `sync-config.json` switches; a case shows the repo file matching itself.
5. **Audits and docs.** `cli-auditor` pass, CHANGELOG, this file marked **Done**. The audit's CLI-28 to CLI-35 were
   fixed: shell-safe local paths, the whole added run kept with its blank lines, push's own reason, the base's
   "kept in profile" note, clearer config errors and the run order in the docs. A second pass's CLI-36 to CLI-38
   were fixed too: a code span in the contract, both notes on the base's line, and Linux and macOS twins of the core
   cases (`-linux`, `-macos`).

## Part 3: `whole` where a finer merge exists **Done** 2026-12-29

### Decided (2026-12-29, option B, approved by the user)

`tools/check-config.ts` fails (exit 1, so CI goes red) when an entry is `whole` on a file type with a finer merge: a
`.json` file (`json`) or a git config file, `.gitconfig` or `.gitconfig.<name>` (`gitconfig`). An entry that really
means `whole` says why in a new field, `keepWhole`, a short non-empty reason such as `switches to merge gitconfig once every machine
runs v1.13.0`. A warning was turned down: one that prints on every run gets ignored. The program accepts `keepWhole`
only on a `whole` entry; older versions ignore it, so work #2 (v1.12.0) still reads the config. The four git entries
(`.gitconfig` and the three `.gitconfig.local`) get a `keepWhole` until the `merge: gitconfig` switch
([`plan-profile-isolation-5.md`](plan-profile-isolation-5.md), "After the finish") removes it.

### Steps

1. **Contract and docs first.** `docs/sync-contract.md` (shape checks), `docs/configuration.md` (`keepWhole`),
   `docs/design-layers.md` (the Open item decided). Docs: those three.
2. **Shared cases, red.** `keepWhole` on another merge, and a `keepWhole` that isn't a non-empty string, stop every
   command; a `whole` entry with `keepWhole` pulls as before. Show each failing against the current program.
3. **Code.** The config check in `src/core/config/v2.ts`; the `check-config` rule in its own module with unit tests
   first (`tools/whole-merge.ts`).
4. **The git entries.** `sync-config.json` gets the four `keepWhole` reasons; `check-config` passes on the repo.
5. **Audit and docs.** `cli-auditor` pass, CHANGELOG, this file marked **Done**. The audit's CLI-39 to CLI-41 were
   fixed: a `keepWhole` on the wrong merge is named before its value, the docs say "short reason" as the code checks,
   and the check's line shows the field to add and matches `.gitconfig` in any letter case.
