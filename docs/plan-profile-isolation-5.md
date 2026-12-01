# Profile isolation, phase 5: gitconfig value checks

Phase 5 of `docs/plan-profile-isolation.md`. It closes the two Open items that block the `merge: gitconfig` switch PR in
`docs/design-layers.md`: "Left by profile-isolation phase 4" (git escapes get past the value checks) and "Left by the
phase 4 finish review (2026-12-01)". Branch `engine/profile-isolation-5`. The release, the switch PR and the
work-machine steps come after the finish ("After the finish").

The DeepSeek balance is out, so the code steps run inline with Claude. Once it's recharged, each
`[inline: deepseek balance out]` step can be retagged `[worker]`.

## Decided (2026-12-01)

1. **The value checks read a gitconfig text as git reads it.** For a `gitconfig` entry, the refusal search (the
   profile-value check on push and `setting move`'s four checks) looks at two texts, as it does for `json`: the raw
   text and a decoded text. The decoded text is built from the parsed keys (`readKeys(parseText(...))`): one line per
   key, `<key path> = <decoded value>`, with the value as git joins it (adjacent quoted parts, a continued line, a
   backslash that drops out of a subsection). The home-folder check reads the decoded text too. Sanitize is not
   changed: it can't rewrite a split value, so the refusal is the fix.
2. **A refusal never prints what it refuses.** The `refused:` and "already there" lines of `setting move` name a
   gitconfig key as the listing prints it (values hidden, control characters escaped), not as typed. A move error in a
   push (`moving <path> to <layer> would change the merged result`, `no value at <path>`) escapes control characters
   in the path.
3. **Hiding folds case, as the refusal does.** `setting list` cells and key paths, and `setting move`'s preview, hide
   a value in any case variant (`https://GW.example.invalid/`). The placeholder replaces the text as written.
4. **A listing is ordered and unique by what it prints.** gitconfig rows sort and drop duplicates on the printed key
   (values hidden), in code-unit order. A `json` key path (`jsonRows`) prints hidden and escaped, as a gitconfig key
   does, and a `"mksync:remove"` marker in a `json` listing gets a `removed` cell.
5. **A layer git can't read lists as one `(whole file)` row**, as step 9 of phase 4 already does; the contract says so
   and a shared case pins it.
6. **A swapped-back layer keeps its markers.** `sameGitConfig` (`move.ts`) compares `#mksync:remove` lines as well as
   keys, so a text that differs from the repo only in a marker is not swapped back to the repo's bytes.

## Open (for `docs/design-layers.md`)

Whatever the review leaves, added under "Left by profile-isolation phase 5".

## Step 1: Contract and shared cases for the gitconfig value checks `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md`, and under `tests/parity/cases/`: `push-gitconfig-refuses-joined-value/`,
`push-gitconfig-refuses-continued-value/`, `push-gitconfig-refuses-subsection-value/`,
`push-gitconfig-refuses-home-include/`, `push-move-gitconfig-wider-refused/`,
`setting-move-gitconfig-refuses-header-comment/` (all new).

- Contract "Profile values (program only)": a `gitconfig` entry is searched as its raw text and as its decoded text
  (Decided 1), with the four forms the paragraph lists. The home-folder check reads both.
- Shared cases, each with the placeholder in the `refused:` line and never the value, exit 1, `expect/` written from
  the contract:
  - `push-gitconfig-refuses-joined-value`: `x = "https://gw.exa""mple.invalid"` in a shared layer's change, profile value
    `gw.example.invalid`;
  - `push-gitconfig-refuses-continued-value`: `x = https://gw.exa\` then `mple.invalid`;
  - `push-gitconfig-refuses-subsection-value`: `[url "https://gw.exa\mple.invalid/"]`;
  - `push-gitconfig-refuses-home-include`: `[includeIf "gitdir:/home/al\ice/work/"]` with home `/home/alice`;
  - `push-move-gitconfig-wider-refused`: a wider `m` of a key whose subsection holds the profile value;
  - `setting-move-gitconfig-refuses-header-comment`: `setting move … --to base` with the profile value only in the
    header's inline comment.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync gitconfig-refuses` (the cases fail until step 2).

## Step 2: The refusal search reads decoded git config `[inline: deepseek balance out]`

Files: `src/core/plan/profilevalues.ts`, `src/core/plan/setting-checks.ts`, `src/core/merge/gitconfig.ts` (a
`decodedGitText(text)` export), `src/core/plan/profilevalues.test.ts`, `src/core/plan/setting-checks.test.ts`.

- `decodedGitText`: from `readKeys(parseText(text))`, one line per key as in Decided 1; an unparsable text gives the
  raw text only.
- `sharedWrites` (`profilevalues.ts`): for a `gitconfig` entry, `texts` is `[text, decodedGitText(text)]`, as for
  `json`; `numberOf` and `heldProfileValues` take the decoded form the same way (`broughtText` decoded for a
  `gitconfig` line).
- `homeLines` (`setting-checks.ts`) reads each write's `texts`, so it sees the decoded text without a change; a unit
  test pins it.
- Unit tests: each of the four escape forms of step 1, a clean text (no hit), an unparsable text, and a case variant
  of the value.

Test: `bun test src/core/plan/profilevalues.test.ts src/core/plan/setting-checks.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync gitconfig`.

## Step 3: Contract and shared cases for hiding, order and the whole-file row `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md`, and under `tests/parity/cases/`: `setting-list-gitconfig-hides-case-variant/`,
`setting-list-gitconfig-orders-printed-keys/`, `setting-list-gitconfig-unreadable-layer/`,
`setting-move-gitconfig-refusal-names-listed-key/`, `setting-list-json-key-hidden/`,
`setting-list-json-removed-cell/`, `push-move-gitconfig-error-escapes-key/` (all new).

- Contract "mksync setting list": Decided 3 (hiding folds case), Decided 4 (order and dedupe on the printed key, a
  `json` key path hidden and escaped, the `removed` cell for a `json` marker), Decided 5 (an unreadable layer is one
  `(whole file)` row).
- Contract "mksync setting move" and "Profile values": Decided 2 (the refusal and "already there" lines name the
  listed key; a push move error escapes the path).
- Shared cases, `expect/` from the contract:
  - hiding: a subsection `https://GW.example.invalid/` lists as `<WORK_HOST>`; a cell does too;
  - order: two raw keys that hide to one printed key list once, and a hidden subsection sorts by its printed text;
  - unreadable layer: one `(whole file)` row;
  - refusal: a typed `url "https://gw.example.invalid/".insteadOf` refuses with the listed key, never the host;
  - `json`: a key path holding a value prints hidden, and a `"mksync:remove"` marker shows `removed`;
  - push error: a key path with ESC in a move error prints `\u{1b}`.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setting-list` (the cases fail until step 4).

## Step 4: Hide, order and escape in listings, refusals and move errors `[inline: deepseek balance out]`

Files: `src/core/plan/settings.ts`, `src/core/plan/setting-move.ts`, `src/app/setting.ts`,
`src/core/merge/gitconfig.ts`, `src/core/plan/move.ts`, and their `*.test.ts`.

- `hideValues` and `gitListedKey` (`settings.ts`): replace any case variant of a value form, with the placeholder in
  place of the text as written.
- `gitRows` sorts and drops duplicates on the printed key; `jsonRows` prints its key path through `hideValues` and
  `escapeControl`, and a `json` marker row gets the `removed` cell.
- `planSettingMove` returns the listed key of a gitconfig key; `setting.ts` builds the `refused:` label and the
  "already there" line from it (`:551-572`), and `setting-move.ts` builds the merged-result message from it without
  rewriting an error string afterwards (drop the `.replace`).
- `moveGitKey` and `restoreGitKey` errors (`gitconfig.ts:832`, `:870`) and `narrowToProfile` (`move.ts`) pass the path
  through `escapeControl`.
- Unit tests for each; the step-3 cases pass.

Test: `bun test src/core/plan/settings.test.ts src/core/plan/setting-move.test.ts src/core/plan/move.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setting && tests/parity/run.sh --engine dist/mksync push-move-gitconfig`.

## Step 5: A swapped-back layer keeps its markers `[inline: deepseek balance out]`

Files: `src/core/plan/move.ts`, `src/core/plan/move.test.ts`.

- A failing unit test first: a planned text that differs from the repo only in a `#mksync:remove` line, through the
  three places `sameGitConfig` decides to swap back (`:786`, `:963`, `:1323`), must keep the planned bytes.
- `sameGitConfig` compares the markers (as sorted `<key path>` removals) as well as the keys.

Test: `bun test src/core/plan/move.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync push`.

## Step 6: Review and the full suite `[inline: review and suite are the main session's]`

- Reviewers before the suite:
  - `ts-code-reviewer` on the branch diff;
  - `ts-security-auditor` on the decoded text and on every line a refusal or listing prints.
    Fix what they find, then run `tests/all.sh` under `umask 002` (the cases check file modes).

Test: `umask 002 && tests/all.sh`.

## Step 7: Docs `[inline: docs wording]`

Files: `docs/design-layers.md`, `docs/plan-profile-isolation.md`, `docs/configuration.md`, `CHANGELOG.md`.

- `design-layers.md` "Open": mark "Left by profile-isolation phase 4" and "Left by the phase 4 finish review" settled
  by this phase, with a link; add this plan's Open item.
- `plan-profile-isolation.md`: phase 5 **Done** with the date. The switch PR and the private switch follow, as in
  "After the finish".
- `configuration.md`: the value checks read a `gitconfig` entry as git reads it.
- Changelog (Unreleased): value checks read git config as git reads it; refusals, listings and push errors never print
  a refused value; `setting list` orders gitconfig rows by what it prints.

Test: `npx prettier --check docs CHANGELOG.md && bun run tools/check-config.ts`.

## After the finish (needs the user)

1. Release `v1.13.0`. This machine, then work #1 and #2, run `mksync update` and `mksync status`.
2. Once all three run it, a PR switches `.gitconfig` and the three `.gitconfig.local` entries to `merge: gitconfig`.
   Work #1 then runs `mksync push` and answers No to each `helper` removal, so its profile layer gets markers in place
   of its whole copy.
3. The private switch (`docs/plan-work-machines.md`, step 13).
