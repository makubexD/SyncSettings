# Profile isolation, phase 4: gitconfig moves

Phase 4 of `docs/plan-profile-isolation.md`. It closes the "Left by profile-isolation phase 3's `gitconfig` merge" item
in `docs/design-layers.md` ("Open"). Phase 3 added `merge: gitconfig` but left out the paths that move a change between
layers. A work machine's gitconfig change still reaches the shared layer, so `.gitconfig` and `.gitconfig.local` can't
switch to `gitconfig` until this phase ships. Branch `engine/profile-isolation-4`. The release, the switch PR and the
work-machine steps come after the finish ("After the finish").

The DeepSeek balance is out (2026-11-26), so the code steps run inline with Claude until the user recharges. Once
it's recharged, each `[inline: deepseek balance out]` step can be retagged `[worker]`.

## Decided (2026-11-30)

1. **A gitconfig change moves key by key.** A change line of a `gitconfig` entry names one key (`<section>[
"<subsection>"].<name>`), and a move takes every line of that key in the source layer. The move follows the `json`
   rules in "Move a change":
   - **Narrower:** the target layer's lines for the key are replaced in place, at its first line. If the target has
     none, the lines go at the end of the key's section, or after a new header (written as the source writes it) at
     the end of the file. A `#mksync:remove <name>` for the key in the target goes. The source stays as the repo holds
     it.
   - **Wider:** the target gets the lines the same way. The source loses them, unless a layer between the two sets
     the key. A section the removal leaves with no key and no `#mksync:remove` line loses its header too, like an emptied JSON
     object. Its comment and blank lines stay.
   - **Same merged result:** the merged keys of every layer must be the same before and after the move. Otherwise
     the move is refused with `moving <path> to <layer> would change the merged result`. That covers a layer between
     that sets the key differently or removes it with a marker.
   - **Invalid layer:** a layer git can't read is refused with `not valid git config: <repo path>`.
2. **A work machine narrows gitconfig changes.** `gitconfig` joins the merges a narrowing moves (`NARROWED_MERGES`).
   On any profile but `personal`, a changed or new key in the base or OS layer goes to the profile layer, and the
   `Kept in profile` line counts it. A removal is still asked about, as phase 3 does.
3. **The no-sync-point picker offers `p` for a gitconfig file.** `p` keeps each change in the profile layer, as for
   `json`. It undoes each removal by putting the key's lines back, as the repo holds them, into the layer that lost
   them. Then any layer whose keys equal the repo's keeps the repo's bytes. `s`, `r` and `k` don't change.
4. **Diff's private-layer check reads git config.** "The export would only remove from a private layer" holds for a
   `gitconfig` entry when every key of the new text is in the stored text with the same values. That is the same rule
   as `json`, on parsed keys.
5. **`mksync setting list` lists a gitconfig entry key by key.** A line is a key path that a layer above the base
   sets, with a cell per layer that sets it, base first, as for `json`. The value is:
   - one value: the value, sanitized and cut as a `json` value, without JSON quotes (`helper: manager`);
   - more than one: `<n> value(s)`;
   - a bare key: `true`;
   - a `#mksync:remove` marker: `removed`.

   A layer file that sets no key adds no line.

6. **`mksync setting move` moves a gitconfig key.** A key is required, as for `json`. Without one, the error is
   `ERROR: <file> is a gitconfig entry; name a key` (exit 2). The key is the listing's key path. A layer git can't read
   is `ERROR: not valid git config: <repo path>` (exit 1). The move is Decided 1's. The rest of the command (source,
   target, `--dry-run`, `--yes`, `already`) works as for `json`. `<file> is not a json entry; it moves as a whole
file, with no key` stays word for word for the other kinds.

## Open (for `docs/design-layers.md`)

- The listing doesn't say how a `json` layer's `"mksync:remove"` key shows. Today it prints as a key path. Decided 5
  gives the gitconfig marker a `removed` cell. The json marker should match, in a later plan, with its own shared case.

## Step 1: Contract and shared cases for gitconfig moves `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` ("Move a change"), `tests/parity/cases/push-work-narrows-gitconfig/`,
`tests/parity/cases/push-move-gitconfig-wider/`, `tests/parity/cases/push-move-gitconfig-refused/` (all new).

- Contract:
  - "Move a change", first paragraph: the list of moved changes gains "a changed git config key".
  - A new bullet after the `json` bullet: Decided 1, word for word.
- `push-work-narrows-gitconfig`, modeled on `push-work-narrows-key` and `push-gitconfig-key`:
  - Setup: entry `git/gitconfig` (`gitconfig`), record on profile `work-1`. The base has `[user]\n\tname = A\n` and
    `[alias]\n\tst = status\n`. The local file sets `alias.st` to `status -sb`.
  - `push --yes` (export doesn't narrow): the `M alias.st` line is under `profile work-1`, followed by the `Kept in profile work-1: 1
change(s) …` line.
  - Repo: the base is unchanged; the block shows `ADDED profiles/work-1/git/gitconfig`. A push case's `expect/repo/`
    is `master` after the PR, so the profile file's text (only `[alias]\n\tst = status -sb\n`) is step 2's unit test.
- `push-move-gitconfig-wider`:
  - Setup: personal machine. The Linux layer sets `alias.co`, and the base doesn't.
  - Stdin moves change 1 to `1) all machines`.
  - The Linux layer sets `alias.co = checkout` and the machine has `switch`. The block prints again with change 1
    under all machines, then `MODIFIED` for the base and the Linux layer; the PR question is answered n, so the repo
    is unchanged. The texts (the base gains `co` at the end of `[alias]`, the Linux layer loses it with its emptied
    `[alias]` header) are step 2's unit tests.
- `push-move-gitconfig-refused`:
  - Setup (amended: export puts a changed key in the narrowest layer holding it, so the change can't be in the base
    while the profile sets it): work profile; the base sets `alias.co = checkout`, the Linux layer removes it with
    `#mksync:remove co`, the profile layer sets it to `co`, and the machine has `switch`. The change is in the profile.
  - Moving it to `1) all machines` prints `moving alias.co to base would change the merged result`.
  - Exit 1, and the repo is unchanged.
- `expect/` is written from the contract. All three fail today:
  - narrows: the key stays in the base;
  - wider and refused: `not valid JSON`.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync gitconfig` (the three new cases fail, older
`gitconfig` cases pass).

## Step 2: Move one git config key between layer texts `[inline: deepseek balance out]`

Files: `src/core/merge/gitconfig.ts`, `src/core/merge/gitconfig.test.ts`.

- `moveGitKey(slots: readonly JsonLayer[], path: string, from: LayerName, to: LayerName): Result<readonly JsonLayer[], string>`
  does Decided 1 on raw layer bytes:
  - It reuses `parseText`, `localKeys`, `withKey`, `dropRemoval`, `sectionEnd` and `printGitConfig`. It adds a
    `withoutKey(lines, section, name)` helper that drops the key's lines and an emptied header.
  - It checks the merged result by comparing `readKeys` over each slot's parsed lines, merged in layer order, before
    and after. This is the merge `GITCONFIG_MERGE` folds, without the context.
  - Errors: `no layer <name>`, `no value at <path>`, `not valid git config: <repo path>`, and the
    merged-result refusal.
- Unit cases:
  - narrower into an empty slot (gets the section header and the key);
  - narrower into a slot that has the section (key at the section's end);
  - narrower over a target marker (the marker goes);
  - narrower over an existing value (replaced in place);
  - wider (source loses the key);
  - wider emptying a section (header goes, comment stays);
  - wider past a layer that sets the key (the source keeps it);
  - a between layer that sets it differently (refused);
  - a multi-value key moving all its lines;
  - a slot git can't read (refused);
  - the same layer (unchanged).

Test: `bun test src/core/merge/gitconfig.test.ts && bun run lint`.

## Step 3: Move and narrow gitconfig changes in a push `[inline: deepseek balance out]`

Files: `src/core/plan/move.ts`, `src/core/plan/move.test.ts`.

- `applyMove`: a source whose entry merge is `gitconfig` calls `moveGitKey` instead of `moveJsonChange`.
- `sourceAsInRepo`: for a gitconfig source, the source slot gets the key back as the repo holds it (`restoreGitKey`),
  or loses it (`withoutKey`) when the repo lacks it. A slot back to the repo's keys keeps the repo's bytes
  (`sameGitConfig`).
- `withoutEmptiedNewFiles` skips non-`json` entries.
- `NARROWED_MERGES` gains `"gitconfig"`. Remove the `shortcut:` comment on `ASKED_REMOVAL_MERGES`.
- Unit cases:
  - `applyMove` of a gitconfig key to `profile` and to `base`;
  - `narrowToProfile` moves a gitconfig key and counts it;
  - a removal is still not narrowed.

Test: `bun test src/core/plan/move.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine
dist/mksync gitconfig` (step 1's cases pass).

## Step 4: Contract and shared case for `p` on a gitconfig file `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` ("No sync point, interactive"), `tests/parity/cases/push-first-sync-pick-gitconfig/`
(new).

- Contract: `p` is offered for `json`, `whole` and `gitconfig` files. A gitconfig file's removals are undone by
  putting the key's lines back (Decided 3).
- Case, modeled on `push-first-sync-pick`:
  - Setup: profile `work-1`, no sync point. The local gitconfig changes `alias.st` and lacks `user.name`, which the
    base has.
  - The answer `p` keeps `alias.st` in `dotfiles/profiles/work-1/git/gitconfig`.
  - The base is byte for byte unchanged, and the import writes `user.name` back locally.
  - It fails today, because `p` isn't offered.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync push-first-sync-pick` (the new case fails, the old
one passes).

## Step 5: `p` keeps a gitconfig file in the profile `[inline: deepseek balance out]`

Files: `src/main.ts`, `src/core/plan/move.ts`, `src/core/plan/move.test.ts`.

- `entryOffersKeep` accepts `gitconfig`.
- `restoreRemoved`: for a gitconfig source, `restoreGitKey(slot.bytes, repoBytes, path)`. An unreadable slot is
  `not valid git config: <repo path>`.
- `repoBytesWhereEqual`: a gitconfig slot compares with `sameGitConfig`.
- Unit cases: `keepInProfile` on a gitconfig file with one change and one removal → `kept` 1, `added` 1, the base
  unchanged in bytes.

Test: `bun test src/core/plan/move.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine
dist/mksync push-first-sync-pick`.

## Step 6: Contract and shared case for diff's gitconfig private layer `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` ("Diff"), `tests/parity/cases/diff-gitconfig-private-removes/` (new).

- Contract: "Only a `json` layer can be removed from" becomes "Only a `json` or `gitconfig` layer can be removed from"
  (Decided 4).
- Case, modeled on `diff-gitconfig-layers-in`:
  - Setup: the stored profile layer sets `alias.st` and `alias.co`. The local file has `alias.st` only. Git's
    layers changed since the sync point.
  - `mksync diff` shows no change for the profile layer.
  - It fails today, because the removal of `alias.co` shows.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync diff-gitconfig`.

## Step 7: Diff reads a private gitconfig layer `[inline: deepseek balance out]`

Files: `src/app/diff.ts`, `src/app/diff.test.ts`.

- `removesOnly(before, after, merge)`: a `gitconfig` entry parses both with `gitConfigJson`, then calls
  `onlyRemoves`. `withoutUnapplied` calls it for `json` and `gitconfig`.
- Unit cases:
  - a gitconfig layer losing a key → true;
  - one changing a value → false;
  - unreadable text → false.

Test: `bun test src/app/diff.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync
diff-gitconfig`.

## Step 8: Contract and shared case for listing a gitconfig entry `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` ("mksync setting list"), `tests/parity/cases/setting-list-gitconfig/` (new).

- Contract: Decided 5 as a bullet after the `json` bullet. The example gains a `git  .gitconfig.local` entry with a
  `credential "https://github.com".helper` line.
- Case:
  - Setup: record on profile `work-1`. The OS layer sets `alias.co = checkout` and a two-value
    `credential "https://github.com".helper`. The profile layer sets `user.email` to the profile's email value, and
    has `#mksync:remove helper` in that credential section.
  - Lines:
    - `alias.co  Linux machines: checkout`;
    - the credential line, `Linux machines: 2 value(s)  profile work-1: removed`;
    - `user.email  profile work-1: <EMAIL>`.
  - It fails today, because the entry prints one `(whole file)` line.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setting-list`.

## Step 9: `setting list` rows for gitconfig `[inline: deepseek balance out]`

Files: `src/core/plan/settings.ts`, `src/core/plan/settings.test.ts`.

- `settingRows`: a `gitconfig` entry builds key rows from each layer's parsed keys and markers (`readKeys`, plus the
  layer's `remove` lines). Cells follow Decided 5, and values go through the same sanitize and cut as `jsonCellText`.
- Unit cases:
  - one value;
  - a multi-value key;
  - a bare key;
  - a marker;
  - a value the profile's values hide;
  - a layer with no keys (no row);
  - unreadable text (falls back to the `(whole file)` row).

Test: `bun test src/core/plan/settings.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine
dist/mksync setting-list`.

## Step 10: Contract and shared cases for `setting move` on gitconfig `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` ("mksync setting move"), `tests/parity/cases/setting-move-gitconfig-key/`,
`tests/parity/cases/setting-move-gitconfig-no-key/` (new).

- Contract:
  - `<key>` is required for `json` and `gitconfig` entries.
  - The new error line is `ERROR: <file> is a gitconfig entry; name a key`, and the invalid layer line is
    `ERROR: not valid git config: <repo path>` (Decided 6).
- `setting-move-gitconfig-key`:
  - Setup: as `setting-move-key-narrower`. The base sets `alias.co`.
  - `setting move git/gitconfig alias.co --to profile --yes` writes `[alias]\n\tco = …\n` into the profile layer and
    leaves the base unchanged.
  - Exit 0, with the command's `Move` line.
- `setting-move-gitconfig-no-key`: `setting move git/gitconfig --to profile` prints the new error on stderr and exits 2.
- Both fail today: the first is refused as "not a json entry", and the second moves the whole file.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setting-move-gitconfig`.

## Step 11: `setting move` moves a gitconfig key `[inline: deepseek balance out]`

Files: `src/core/plan/setting-move.ts`, `src/core/plan/setting-move.test.ts`.

- `planSettingMove`:
  - `json` and `gitconfig` both need a key, and the no-key error names the entry's merge.
  - A gitconfig entry checks its layers with `parseGitConfig`, finds the narrowest layer whose keys hold `key`, and
    moves it with `moveGitKey`.
  - The shown text is the key and the listing's cell value.
- Unit cases:
  - narrower;
  - wider;
  - already there;
  - no layer sets the key;
  - an unreadable layer;
  - a key with no gitconfig entry;
  - the merged-result refusal.

Test: `bun test src/core/plan/setting-move.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine
dist/mksync setting-move`.

## Step 12: Review and the full suite `[inline: review and suite are the main session's]`

- Reviewers before the suite:
  - `ts-code-reviewer` on the branch diff;
  - `ts-security-auditor` on the values in `setting list` cells and markers.
    Fix what they find, then run `tests/all.sh` once.

Test: `tests/all.sh`.

## Step 13: Docs `[inline: docs wording]`

Files: `docs/design-layers.md`, `docs/plan-profile-isolation.md`, `docs/configuration.md`, `CHANGELOG.md`.

- `design-layers.md` "Open":
  - Mark the "Left by profile-isolation phase 3's `gitconfig` merge" item settled by this phase, with a link.
  - Add this plan's Open item.
- `plan-profile-isolation.md`: phase 4 **Done** with the date. The switch PR and the private switch follow, as in
  "After the finish".
- `configuration.md`: `merge: gitconfig` moves, narrows, lists and keeps with `p` like `json`.
- Changelog (Unreleased):
  - gitconfig keys move, narrow on work machines, list in `setting list` and move with `setting move`;
  - `p` covers git config files;
  - `.gitconfig` and `.gitconfig.local` switch in a later PR, once every machine runs this release, and only after the design's Open item "Left by profile-isolation phase 4" (git escapes get past the value checks) is fixed.

Test: `npx prettier --check docs CHANGELOG.md && bun run tools/check-config.ts`.

## After the finish (needs the user)

1. Release `v1.12.0`. This machine, then work #1 and #2, run `mksync update` and `mksync status`.
2. Once all three run it, a PR switches `.gitconfig` and the three `.gitconfig.local` entries to `merge: gitconfig`.
   Work #1 then runs `mksync push` and answers No to each `helper` removal, so its profile layer gets markers in place
   of its whole copy.
3. The private switch (`docs/plan-work-machines.md`, step 13).
