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
