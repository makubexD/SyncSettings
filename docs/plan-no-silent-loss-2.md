# No silent loss, phase 2: hold and revert

**Done** 2026-12-18. As built, the shared cases are `setting-hold-*`, `setting-unhold-key`, `setting-list-held`,
`pull-held-json-key-kept`, `export-held-json-key-not-sent`, `held-whole-file-skipped`, `pull-held-gitconfig-key-kept`,
`diff-held-key-agrees`, `status-held-count`, `setting-revert-key` (dry run, no terminal, write, already),
`setting-revert-held`, `setting-revert-whole-file`, `setting-revert-profile-layer`, `setting-revert-unreadable`,
`setting-hold-folder-file` and `push-picker-hold`. After the `cli-auditor` and `wizard-auditor` passes (2026-12-18):
a file inside a `dir` entry is held only with its folder (the picker offers no `h` for it), the picker saves its holds
only once the push goes on and names the undo command, and revert reads a profile-layered file by its local path. The count line covers `whole`, `json` and
`gitconfig` holds; `dir`, `dconf` and `import` holds are skipped on pull and push but not counted.

Phase 2 of [`plan-no-silent-loss.md`](plan-no-silent-loss.md), gaps F and G. Branch `feat/no-silent-loss-2`. Started
2026-12-18. Command names approved by the user on 2026-12-18 after the `cli` skill's design: `mksync setting hold`,
`mksync setting unhold`, `mksync setting revert`. Development comes first: nothing here runs on the real machines
until the final round (one update and review per machine, after every plan is done).

## Decided (2026-12-18)

The contract (`docs/sync-contract.md`, "mksync setting hold and mksync setting unhold", "mksync setting revert", the
record's `held`, the first-sync picker's `h`) holds the exact wording; this list is the summary.

1. **Grammar.** Three verbs in the `setting` group, beside `list` and `move`, taking `<file> [<key>]` exactly as
   `setting move` does (the entry's file as `sync-config.json` names it; a `json` or `gitconfig` key path as the
   change block prints it):

   ```
   mksync setting hold   <file> [<key>]
   mksync setting unhold <file> [<key>]
   mksync setting revert <file> [<key>] [--dry-run | --yes]
   ```

   A `json` or `gitconfig` entry needs `<key>` for `revert` and accepts it or the whole file for `hold`; every other
   kind takes the file alone (`ERROR: <file> is not a json entry; it moves as a whole file, with no key.` becomes
   `… it is held (or reverted) as a whole file, with no key.`, exit 2). An array path (`permissions.allow[]`) holds or
   reverts the whole array. Unknown file (`ERROR: no entry <file> in
   sync-config.json`), exit 2, as `setting move`. A key the merged file doesn't set can still be held (it keeps this
   machine from getting it).
2. **The hold list is per machine, in the record.** `<state>/machine.json` gains an optional `held` list of
   `{ "file": "<file>", "key": "<key path>" }` (no `key`: the whole file), kept sorted and unique. It never holds a
   value. A program older than this phase refuses a record with `held` (unknown field), so every machine updates
   before one uses it: the final round does both.
3. **What a hold does.** A held key or file is this machine's alone:
   - pull, setup and import keep the local value (or its absence) and never write a held whole file;
   - push, preview and export never send it: the split leaves the layers' value for that key as it is;
   - status, diff and check don't count it as a change on either side, and print one line after the file lines when
     something held differs: `<n> setting(s) on hold here differ from the repo (mksync setting list shows the holds)`
     (not "held": the public-repo guard already prints `held until the repo is private`);
   - `setting list` gains a last group, `Held on this machine`, one row per held key or file with its file and key,
     never its value.
   For `json` it is `localOnlyKeys` for one machine and any key path, not only a top-level key; the entry's
   `localOnlyKeys` keep working beside it.
4. **`hold` and `unhold` write only the record.** No question, no `--yes`: both are undone by the other. Output on
   stdout: `Held <module> <file> <key> on this machine.` / `No longer held: <module> <file> <key>.`. Already held (or not held):
   one line saying so, exit 0. Exit 0 done, 1 when the record can't be read or written, 2 on a usage error. No record
   (`mksync setup` not run): exit 1, `ERROR: no machine record here; run mksync setup.`
5. **`revert` takes the repo's value back for one key** (or a whole file): it plans the import of that file with the
   local file as the start and only that key taken from the merged layers (removed when the layers don't set it),
   shows the change block for it, asks `Revert <key> in <local path>? [y/N]`, writes `<file>.bak` first, and prints
   `REVERTED <file> <key>`. `--dry-run` shows the block and writes nothing; `--yes` skips the question; no terminal and
   no `--yes`: exit 2 (CLI-2). A held key is refused: `ERROR: <file> <key> is held on this machine; run mksync setting
   unhold first.`, exit 1. Nothing to revert (the local value already equals the layers'): `<file> <key> already
   matches the repo.`, exit 0. Declined: exit 1, as `setting move`. A whole file reverts as `pull --force <path>` does.
6. **The first-sync picker gets `h`.** Beside `k` (skip, this run only), with a machine record: `h` holds the whole
   file and writes the record, so the next push doesn't ask. The question reads `…, take the repo's (r), skip (k) or
   hold it here (h)?` (`[s/r/k/h]` when it offers no `p`). A key-level hold from push's `Move a change?` list is left for later (design "Open").
7. **`localOnlyKeys` stays** (an entry-wide rule in `sync-config.json`); the hold is the per-machine one.

## Steps

Each step: contract text and shared cases first (`expect/` from the contract), then the code with unit tests, then
`tests/all.sh` up to the parity layer. The `cli` skill is loaded for steps 1, 2, 7 and 8; the `cli-auditor` runs at the
end.

1. **Contract** (`docs/sync-contract.md`): "Front door" and "mksync setting" for the three commands, Decided 1 to 6;
   the record's `held` field ("Machines"). Help topics written into the contract's help section.
2. **Parse and help** (`src/cli/parse.ts`, `src/cli/help.ts`): the three commands, their usage errors; cases
   `setting-hold-help`, `setting-hold-usage-*`.
3. **The record's `held` field** (`src/core/machine/record.ts`): read, validate, write, sorted and unique; unit tests.
4. **`hold` and `unhold`** (`src/app/setting.ts`): cases `setting-hold-key`, `setting-hold-file`,
   `setting-hold-already`, `setting-unhold-key`, `setting-hold-no-record`; `setting list`'s held group
   (`setting-list-held`).
5. **A held `json` key** in merge and split (`src/core/merge/json.ts`, plans): cases `pull-held-json-key-kept`,
   `push-held-json-key-not-sent`, `status-held-count`.
6. **A held `gitconfig` key and a held whole file**: cases `pull-held-gitconfig-key-kept`,
   `push-held-gitconfig-key-not-sent`, `pull-held-whole-file-skipped`, `push-held-whole-file-not-sent`.
7. **`revert`** (`src/app/setting.ts`, a plan in `src/core/plan/`): cases `setting-revert-json-key`,
   `setting-revert-gitconfig-key`, `setting-revert-dry-run`, `setting-revert-held-refused`,
   `setting-revert-already`, `setting-revert-no-terminal`, `setting-revert-declined`.
8. **The picker's `h`** (`src/app/push*.ts`): case `push-picker-hold`.
9. **Docs and audit**: `docs/daily-workflow.md` (keep a change on one machine; undo one), `docs/configuration.md`
   (`localOnlyKeys` vs a hold), README's command list, `CHANGELOG.md`, the plan marked Done; `cli-auditor` pass and its
   fixes.
