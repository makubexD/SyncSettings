# Profile isolation, phase 3: checks and finer merges

Phase 3 of `docs/plan-profile-isolation.md`: case I (a reference check), case C's open half (a profile layer removes a
shared key) and case J (a key-level merge for git config files). Branch `engine/profile-isolation-3`. The release, the
switch of `.gitconfig.local` to the new merge and the work-machine updates come after the finish and need the user
("After the finish").

The DeepSeek balance is out (2026-11-26), so the code steps run inline with Claude until the user recharges.

## Decided (2026-11-30; the user asked Claude to settle the open questions, see "Settled")

1. **A reference is a path in a settings file that names another entry's file.** In a `json` entry, it's a substring of a
   string value that starts with `<HOME>/` or `~/` and runs to the next whitespace or quote, read as `~/…`. It counts
   only when it equals some entry's `localPath`, on any OS. In an `import` entry (`CLAUDE.md`), it's a line
   `@<name>`, resolved against the folder of the entry's `localPath`. `whole`, `dconf` and `dir` entries aren't read.
   A path no entry names isn't checked: the check reads the config, never the disk.
2. **`mksync check` warns about a reference this machine can't satisfy.** After the status lines, and before the summary,
   one line for each reference in the merged content this machine would get, when no entry in this machine's scope
   has that `localPath`:

   ```text
   WARN <repo path of the latest layer holding it>: <reference> isn't on this machine (<off reason>).
   ```

   `<off reason>` is the module's reason from `mksync machine show` (`claude-worker off, profile personal only`), or
   `<entry file> is <os> only` when the entry's `os` leaves this system out. Warnings don't change the exit code or the
   summary. Pull, push and status don't warn (they stay as fast as today).

3. **CI refuses a shared layer that reaches into a restricted module.** `tools/check-config.ts` reads the base and each
   OS layer of every `json` and `import` entry. A reference to an entry whose module has `profiles`, or whose `os` leaves
   out that layer's system, fails with
   `ERROR <repo path>: <reference> is in module <m>, which not every machine the <layer> layer reaches has.` and exit 1. This is the
   guard against case F coming back. Both use one pure finder, `src/core/refs/`.
4. **A layer can remove a key or item an earlier layer sets.** A `json` layer file other than the base may hold a
   top-level key `"mksync:remove"`: an array of `{"key": [<segments>]}` (a key) and `{"key": [<segments>], "item":
<value>}` (an array item, matched by value as removals are today). Merge folds the layers in order; at each layer it
   first takes its removals out of the result so far, then merges the layer's own keys. The key never reaches the local
   file. A marker in the base, or one that isn't that shape, stops the entry with
   `ERROR <repo path>: mksync:remove needs a list of {"key": [...]} items.` A local file that sets a key a marker removes
   sends the value to the marker's layer and drops the marker.
5. **A work machine's removal no longer stops its push.** The question from phase 1 becomes
   `  Change <n> removes <path> on this machine. Remove it from <group> too? [y/N]`. Yes sends the removal as today.
   No, end of input or `--yes` writes a marker into the profile layer and prints
   `  Removed for profile <p> only; <group> keep <path>.` A whole file's removal still stops as today: there is no file
   marker.
6. **A new merge, `gitconfig`, merges git config files key by key.** A key is (section, subsection, name). Section and
   name compare without case and the subsection with case, as git does. A key's value is the ordered list of its lines,
   so a later layer that sets `helper` replaces every `helper` line of that section (this keeps the empty `helper =`
   reset working). Merge starts from the earliest layer's text. It replaces a key in place (at its first line), adds a
   new key at the end of its section and a new section, with its comments, at the end of the file. Other comments of
   later layers are dropped. A repeated section header counts as one section. Status, check, pull and split compare
   parsed keys, as `json` does: a local file that differs only in comments, blank lines or spacing is `UNCHANGED` and
   pull leaves it alone. A changed or new key goes where a `json` key goes, with path
   `<section>[ "<subsection>"].<name>`. `sanitize` and `escapeBackslashes` work as in `whole`.
7. **A gitconfig layer removes with a comment.** `#mksync:remove <name>` inside a section removes that key of the
   earlier layers. git reads it as a comment, so a layer file stays valid git config. Push writes it as in Decided 5.
8. **Both git config files switch, after every machine updates.** `.gitconfig` and the three `.gitconfig.local`
   entries move to `gitconfig`. v1.10.0's `parseV2` rejects an unknown `merge`, so the switch is a separate PR once
   every machine runs the release ("After the finish"). Removal markers live in a profile layer, which only its own
   machine reads, so they need no migration.

## Settled (2026-11-30)

The user asked Claude to settle the four open questions and to test where the answer wasn't clear.

1. **A dangling reference is a `WARN`, and exit stays 0.** Exit 3 means "pull would change files". Pull can't fix a
   reference: the fix is to turn the module on or remove the setting. Exit 3 would also keep `mksync check` red forever on
   a machine that is right to leave the module off.
2. **The default answer, No, keeps a shared setting shared, and `--yes` does the same.** `--yes` takes each question's
   default, and the marker changes only this profile. This is the safe side, as phase 1's stop was. The question now
   says where the setting is removed, with "this machine" first and "too" for the wider removal.
3. **A later layer's comments outside its new sections are dropped.** A test showed that a `json` entry with other
   formatting and key order reads `UNCHANGED` (`check` on a throwaway case). `gitconfig` compares the same way
   (Decided 6), so comments never cause a change or an overwrite. Keeping every layer's comments would repeat the
   header comments of a profile copy that is a full file (work #1's).
4. **`.gitconfig` switches too.** Its one layer merges to the same bytes, so nothing changes until a profile sets a key
   (a work `user.email`, an alias). It needs the same release gate as `.gitconfig.local`, so it goes in the same PR.
   Step 10's round trip covers it (sections `[remote "origin"]`, `[include]`, 26 aliases).

git confirms Decided 6 and 7 (`git config -f` on a test file): a repeated `[Credential "https://github.com"]` header
adds to the same key (section and key names ignore case), `[credential "https://GitHub.com"]` is another subsection, the
empty `helper =` is kept as a value, and `#mksync:remove …` is ignored.

## Step 1: Contract and shared cases for references `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` ("Import check"), `tests/parity/cases/check-ref-module-off/`,
`tests/parity/cases/check-ref-os-only/`, `tests/parity/cases/check-ref-ok/`, `tests/parity/cases/check-ref-import/`
(all new).

- Contract: Decided 1 and 2, word for word, as a new paragraph after "Import check"'s status lines.
- `check-ref-module-off`: modules `tool`, `worker` (`"profiles": ["personal"]`); record on profile `work-1` listing
  both; entry `tool/settings.json` (`json`) whose `hook` is `"<HOME>/.tool/guard.sh"`; entry `worker/guard.sh`
  (`whole`, module `worker`, `localPath` `~/.tool/guard.sh`); local files match → `UNCHANGED` lines, then
  `WARN dotfiles/common/tool/settings.json: ~/.tool/guard.sh isn't on this machine (worker off, profile personal only).`,
  `This machine matches the repo.`, exit 0.
- `check-ref-os-only`: no record; the guard entry has `"os": ["windows"]` → the `WARN` line ends `(worker/guard.sh is windows only).`,
  exit 0.
- `check-ref-ok`: the same as `check-ref-module-off` on profile `personal` → no `WARN`, exit 0.
- `check-ref-import`: entry `tool/MAIN.md` (`import`) whose first line is `@EXTRA.md`, entry `tool/EXTRA.md` in a
  module the record removes → one `WARN` naming `~/.tool/EXTRA.md`, exit 0.
- `expect/` is written from the contract. Every case but `check-ref-ok` fails today.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync check-ref` (three fail, `check-ref-ok` passes).

## Step 2: The reference finder `[inline: deepseek balance out]`

Files: `src/core/refs/find.ts`, `src/core/refs/find.test.ts` (new).

- `findRefs(entry: ConfigV2Entry, text: string): readonly string[]` returns Decided 1's references, as `~/…`, in
  order and without repeats; `json` text that doesn't parse returns none.
- `entriesByLocalPath(config: ConfigV2): ReadonlyMap<string, readonly ConfigV2Entry[]>`.
- Unit cases: `"<HOME>/.a/b.sh"` → `~/.a/b.sh`; `"~/.a/b.sh x"` → `~/.a/b.sh`;
  `"<HOME>/.a/node.sh <HOME>/.a/c.mjs"` → both; a number or key name → none; an `import` line `@B.md` with
  `localPath` `~/.c/A.md` → `~/.c/B.md`; `@` mid-line → none; a `whole` entry → none; `{` → none.

Test: `bun test src/core/refs && bun run lint`.

## Step 3: `mksync check` warns `[inline: deepseek balance out]`

Files: `src/app/import.ts`, `src/app/import.test.ts`.

- In the check path only: for every `json` and `import` entry checked, run `findRefs` on the merged sanitized text;
  for each reference no in-scope entry names, print the `WARN` line with the off reason from `machineScope`
  (`src/core/machine/scope.ts`) or `<os> only`. Lines go after the status lines, in entry order.
- Unit cases: the four step 1 shapes on in-memory inputs, plus a reference to an entry this machine has → no line.

Test:
`bun test src/app/import.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync check-`
(step 1's cases and every other `check-` case pass).

## Step 4: CI refuses a shared layer's restricted reference `[inline: deepseek balance out]`

Files: `tools/check-config.ts`, `tools/check-config.test.ts` (new if missing), `docs/configuration.md`.

- Decided 3 with `findRefs` and `entriesByLocalPath`; the tool's own `effectiveOs` gives way to
  `src/core/layers/select.ts`'s.
- Unit cases: the base layer naming a `profiles` module's file → the `ERROR` line; the Linux layer naming a
  Windows-only entry's file → the `ERROR` line; naming a same-OS file of an unrestricted module → none; the repo's own
  config → none.
- `docs/configuration.md`: one paragraph on references and this check.

Test: `bun test tools && bun run tools/check-config.ts` (exit 0 on the repo).

## Step 5: Contract and shared cases for the removal marker `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` (json merge; the work-machine removal question), `docs/design-layers.md` (Case 4,
"Removing a key in a later layer" leaves "Open"), `tests/parity/cases/import-profile-remove-key/`,
`tests/parity/cases/import-profile-remove-item/`, `tests/parity/cases/import-remove-marker-base/`,
`tests/parity/cases/push-work-removal-marker/` (new), `tests/parity/cases/push-work-removal-asked/`,
`tests/parity/cases/push-work-removal-yes/` (updated).

- Contract: Decided 4 and 5, word for word; the phase 1 `Nothing sent` text stays only for a whole file.
- `import-profile-remove-key`: base `{"a": 1, "b": 2}`, profile `work-1` layer `{"mksync:remove": [{"key": ["b"]}]}` →
  local `{"a": 1}`, `CREATED`, exit 0.
- `import-profile-remove-item`: base `{"l": ["x", "y"]}`, profile marker `{"key": ["l"], "item": "y"}` → `{"l": ["x"]}`.
- `import-remove-marker-base`: the marker in the base → the `ERROR` line, exit 1.
- `push-work-removal-marker`: work-1 local drops base key `b`, push answering `n` → the new question, the
  `Removed for profile work-1 only; all machines keep b.` line, the profile layer gains the marker, base unchanged, exit 0.
- `push-work-removal-asked`/`-yes`: their `expect/` follow Decided 5 (a marker, exit 0); a whole-file removal case
  keeps the old stop.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync remov` (the new and updated cases fail).

## Step 6: Merge honors the marker `[inline: deepseek balance out]`

Files: `src/core/merge/json.ts`, `src/core/merge/json.test.ts`.

- `mergeJsonValues` applies each non-base layer's `mksync:remove` before its keys and strips the key; a bad shape or a
  base marker returns Decided 4's error.
- Unit cases: key removed; nested key; item removed; a later layer re-adds the removed key → present; marker naming a
  missing key → no change; bad shape → error; base marker → error; no marker → the merge as today.

Test: `bun test src/core/merge/json.test.ts && bun run lint`.

## Step 7: Split keeps and drops markers `[inline: deepseek balance out]`

Files: `src/core/merge/json.ts`, `src/core/merge/json.test.ts`.

- `splitJson`: a key a marker removes that the local file lacks is no change; one the local file sets goes to the
  marker's layer and the marker item goes; a marker in a layer survives a split that doesn't touch it.
- Add `addRemoval(layerValue, segments, item?)` for push.
- Unit cases: the three rules, plus `addRemoval` on a layer with and without a marker key, and twice for the same path
  (one item).

Test: `bun test src/core/merge && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync import-`.

## Step 8: Push writes the marker `[inline: deepseek balance out]`

Files: `src/app/push.ts`, `src/app/push.test.ts`.

- Decided 5: the new question and line; No, end of input and `--yes` write the marker through `addRemoval` into the
  profile layer and send the rest; a whole-file removal stops as today.
- Unit cases: y → removal sent; n → marker and line; end of input → marker; `--yes` → marker; whole file → the old
  stop; control characters in the path → escaped as today.

Test:
`bun test src/app/push.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync push-work`.

## Step 9: Contract and shared cases for `gitconfig` `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` (merge types), `docs/configuration.md` (`merge`),
`tests/parity/cases/import-gitconfig-override/`, `tests/parity/cases/import-gitconfig-multivalue/`,
`tests/parity/cases/import-gitconfig-remove/`, `tests/parity/cases/check-gitconfig-comments/`,
`tests/parity/cases/push-gitconfig-key/` (new).

- Contract: Decided 6 and 7, word for word.
- `import-gitconfig-override`: base `[user]\n\tname = A\n[core]\n\teditor = vim\n`, Linux layer `[core]\n\teditor = code\n`
  → local `[user]\n\tname = A\n[core]\n\teditor = code\n`, `CREATED`.
- `import-gitconfig-multivalue`: base section `credential "https://github.com"` with `helper = ` and `helper = !gh`,
  profile layer with one `helper = manager` → the section holds only `helper = manager`.
- `import-gitconfig-remove`: the profile layer `[credential "https://github.com"]\n\t#mksync:remove helper\n` → no
  `helper` line in that section.
- `check-gitconfig-comments`: the local file has the base's keys plus a comment and other spacing → `UNCHANGED`,
  exit 0.
- `push-gitconfig-key`: personal machine changes `core.editor` → the change block shows `M core.editor`, it goes to the
  layer holding it, exit 0.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync gitconfig` (all fail: `merge: gitconfig` is an error
today).

## Step 10: Parse and print git config `[inline: deepseek balance out]`

Files: `src/core/merge/gitconfig-text.ts`, `src/core/merge/gitconfig-text.test.ts` (new).

- A pure parser keeping every line (header, key, comment, blank) with its section, and a printer that gives back the
  same bytes. `#mksync:remove <name>` lines come back as removals.
- Unit cases: round trip of the repo's `.gitconfig` and three `.gitconfig.local` files byte for byte; `[a "B"]` vs `[A "B"]` same
  section; `[a "b"]` vs `[a "B"]` different; `Key = v` vs `key = v` same key; a bare `key` (true); a `\` continuation;
  `;` and `#` comments; CRLF kept.

Test: `bun test src/core/merge/gitconfig-text.test.ts && bun run lint`.

## Step 11: The `gitconfig` strategy `[inline: deepseek balance out]`

Files: `src/core/merge/gitconfig.ts`, `src/core/merge/gitconfig.test.ts` (new), `src/core/merge/strategy.ts`,
`src/core/config/v2.ts`, `src/core/config/types.ts`.

- `MergeType` and `MERGE_TYPES` gain `gitconfig`; `strategyFor` returns the new strategy; `escapeBackslashes` is allowed
  as for `whole`.
- `merge` and `split` per Decided 6 and 7, with the `SplitResult` shape `JSON_MERGE` uses; a `compare` by parsed
  keys, as `json` has, so comments and spacing aren't a change.
- Unit cases: step 9's five shapes; a new section with comments added at the end; a key repeated in two later layers →
  the last wins; split of a new key → the write layer; split of a removed key on `personal` → removed from the layer
  holding it; split of a removed key on a work profile → a removal for push to ask about.

Test:
`bun test src/core/merge src/core/config && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync gitconfig`
(step 9's cases pass).

## Step 12: Push writes a gitconfig marker `[inline: deepseek balance out]`

Files: `src/app/push.ts`, `src/app/push.test.ts`, `tests/parity/cases/push-work-gitconfig-removal/` (new).

- Step 8's No path, for a `gitconfig` entry, adds `#mksync:remove <name>` to that section of the profile layer (the
  section header is written when the layer lacks it).
- Shared case: work-1 drops `helper` from `credential "https://github.com"`, answers `n` → the profile layer has the
  comment, the Windows layer is unchanged, exit 0.

Test:
`bun test src/app/push.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync gitconfig`.

## Step 13: Docs `[inline: contract and design wording]`

Files: `docs/sync-contract.md`, `docs/design-layers.md`, `docs/configuration.md`, `docs/plan-profile-isolation.md`,
`CHANGELOG.md`.

- Contract and design: reread steps 1-12 against the code; the design's "Open" loses "Removing a key in a later layer"
  and phase 3's item, and gains what this phase left (whole-file removals, `dconf` and `dir` refs).
- Roadmap: phase 3 **Done** with the date.
- Changelog (Unreleased): `mksync check` warnings, the removal marker, the `gitconfig` merge, and that
  `.gitconfig.local` switches only after every machine updates.

Test: `npx prettier --check docs CHANGELOG.md && bun run tools/check-config.ts`.

## After the finish (needs the user)

1. Release `v1.11.0`; this machine, then work #1 and #2 run `mksync update` and `mksync status`.
2. Once all three run it: a PR switches `.gitconfig` and the three `.gitconfig.local` entries to `merge: gitconfig`. Work #1 then runs
   `mksync push` and answers No to each `helper` removal, so its profile layer gets the markers in place of its whole
   copy.
3. The private switch (`docs/plan-work-machines.md`, step 13).
