# Profile isolation, phase 1: work changes stay in the work profile

Phase 1 of `docs/plan-profile-isolation.md`, cases A to D. Branch `engine/profile-isolation`. Steps are inline while the
DeepSeek balance is out. The release (`v1.6.0`) and the work-machine runs come after the finish and need the user.

## Decided (proposed 2026-11-28, for the user's review)

1. **Claude's own picks are this machine's.** The `claude/settings.json` entry gets
   `localOnlyKeys: ["model", "effortLevel", "modelSettings"]`: the keys `/model` and `/effort` write. Export never
   sends them; import keeps the local value.
2. **A local-only key seeds a machine that lacks it.** Today a local-only key the local file doesn't hold is dropped on
   import. It now takes the merged layers' value instead, so a fresh machine starts from the base's `"model": "opus"`
   and keeps whatever it picks after that.
3. **A work machine narrows by default.** On any profile but `personal`, every change export would place in the base
   or OS layer (a changed JSON key or item, a whole file, an `import` side file) is moved to the profile layer before
   the push block prints, through the same `applyMove` "Move a change" uses. After the block, one line:
   `  Kept in profile <p>: <n> change(s) to shared settings; move one to send it wider.` "Move a change?" can still
   send any of them to "all machines" or "<OS> machines". `--yes` keeps them in the profile. `personal` is unchanged:
   its changes go to the layer that holds them, as today. `mksync preview` shows the same narrowed block.
4. **A work machine doesn't remove a shared setting by accident.** A removal (`-`) of a key or item a shared layer
   holds, from a profile other than `personal`, can't move (no layer can remove another's key), so the push asks after
   the block: ` Change <n> removes <path> from <group>. Send the removal? [y/N]`; no, or end of input, stops the
   push with `  Nothing sent: restore <path> on this machine, or remove it from personal.` and exit 1. `--yes` stops
   the same way, naming each removal. A profile-layer removal marker is phase 3.
5. **`CLEAR` is opt-in.** The status line shows `CLEAR` only when `CONTEXT_CLEAR_AT` is set to a positive whole number
   (still lowered to 70% of a smaller window); unset or `0`, no mark. The Linux layer of `claude/settings.json` gets
   `"env": { "CONTEXT_CLEAR_AT": "200000" }`, so personal Linux keeps both the mark and the context gate's threshold
   (Claude Code passes settings `env` to the status line and hooks; checked in its settings reference, `env`). Phase 2
   moves the key to the personal layer with the rest of the worker's settings. The gate hook keeps its own default.

## Step 1: Contract and shared cases for Claude's local picks `[inline: contract wording and expectations, DeepSeek balance out]`

Files: `docs/sync-contract.md` (the JSON merge's `localOnlyKeys` sentence), `docs/configuration.md` (`localOnlyKeys`
row), `tests/parity/cases/json-local-only-kept/` (new), `tests/parity/cases/json-local-only-seed/` (new).

- Contract (Decided 2): "Keys listed in the entry's `localOnlyKeys` keep their local value and are never pushed; a key
  the local file doesn't hold takes the merged layers' value."
- `json-local-only-kept`: entry `parity/a.json` with `localOnlyKeys: ["model"]`; repo base `{"model":"opus","a":1}`;
  local `{"model":"fable","a":1}`, sync point set. `export --diff` → `UNCHANGED`, exit 0; `pull --force` (or the
  import the case runner uses) → local still `{"model":"fable","a":1}`.
- `json-local-only-seed`: same entry, no local file → import writes `{"model":"opus","a":1}`.
- `expect/` written from the contract. `json-local-only-seed` fails today (the key is dropped); the other passes.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync json-local-only` (one fails, for the seed).

## Step 2: Seed local-only keys, and Claude's picks local `[inline: DeepSeek balance out]`

Files: `src/core/merge/json.ts`, `src/core/merge/json.test.ts`, `sync-config.json`.

- `applyLocalOnlyKeys`: a key the local file doesn't hold keeps the merged value instead of being deleted; a key it
  holds still takes the local value.
- `sync-config.json`: the `claude/settings.json` entry gets `"localOnlyKeys": ["model", "effortLevel",
"modelSettings"]`.
- Unit cases: local holds the key → local value; local lacks it → merged value; no local file → merged value; merged
  isn't an object → unchanged.

Test: `bun test src/core/merge/json.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync
json-` (step 1's cases pass, every other `json-` case still does).

## Step 3: Contract and shared cases for narrowing on a work profile `[inline: contract wording and expectations, DeepSeek balance out]`

Files: `docs/sync-contract.md` ("Move a change", the push row), `tests/parity/cases/push-work-narrows-key/`,
`tests/parity/cases/push-work-narrows-whole/`, `tests/parity/cases/push-work-widen/`,
`tests/parity/cases/push-personal-base/` (all new).

- Contract: Decided 3, word for word, under "Move a change".
- `push-work-narrows-key`: profile `work-1`, a JSON key the base holds changed, `push --yes` → the profile layer
  holds the new value, the base is unchanged, the block lists it under `Profile work-1` and the `Kept in profile`
  line prints.
- `push-work-narrows-whole`: profile `work-1`, a whole file the OS layer holds changed, `push --yes` → the profile
  copy holds it, the OS layer is unchanged.
- `push-work-widen`: as `push-work-narrows-key`, interactive, answers `1` then `1` to "Move a change?" → the base
  takes it, no profile copy.
- `push-personal-base`: profile `personal`, the same change → base, no `Kept in profile` line (today's behaviour,
  pinned).
- Shape from `push-front-move` (`git: remote`, `stubs: ["gh"]`). `expect/` from the contract.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync push-` (the three work cases fail, everything else
passes).

## Step 4: Narrow a work profile's changes `[inline: DeepSeek balance out]`

Files: `src/core/plan/move.ts`, `src/core/plan/move.test.ts`, `src/app/export.ts`.

- `move.ts` exports `narrowToProfile(plan, snapshot)`: with a record whose profile isn't `personal`, applies
  `applyMove(plan, snapshot, line, "profile")` to every change line whose layer is `base` or `os` and whose kind isn't
  `-`, last line first so earlier numbers stay valid; returns the plan and the count moved. Any other record, or none,
  returns the plan and 0.
- `export.ts`: both push paths (interactive and `--yes`) and the preview call it after planning, before the block
  prints; a count over 0 prints the `Kept in profile` line after the block.
- Unit cases: work profile, base key change → moved, count 1; OS whole file → moved; removal → not moved; `personal`
  → unchanged, count 0; no record → unchanged.

Test: `bun test src/core/plan/move.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine
dist/mksync push-` (step 3's cases pass, every other `push-` case still does).

## Step 5: Contract, cases and code for a work profile's removals `[inline: DeepSeek balance out]`

Files: `docs/sync-contract.md` ("Move a change"), `tests/parity/cases/push-work-removal-yes/`,
`tests/parity/cases/push-work-removal-asked/` (new), `src/app/export.ts`, `src/app/push.ts`, `src/app/push.test.ts`.

- Contract: Decided 4, word for word.
- `push-work-removal-yes`: profile `work-1`, a base key removed locally, `push --yes` → exit 1, the stop line, base
  unchanged.
- `push-work-removal-asked`: same, interactive; stdin `y` → the base loses the key, exit 0; a second command with
  stdin `\n` → the stop line, exit 1.
- `push.ts`: `askRemovals(lines, readAnswer, write)` asks each shared removal with `DEFAULT_NO`; `export.ts` calls it
  after "Move a change?" on a profile other than `personal`, and under `--yes` stops at once.
- Unit cases: no removals → no question; one removal answered `y` → go on; answered empty → stop; `--yes` → stop.

Test: `bun test src/app/push.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync
push-work`.

## Step 6: `CLEAR` opt-in `[inline: DeepSeek balance out]`

Files: `docs/sync-contract.md` ("Statusline"), `tests/parity/cases/statusline-clear/`,
`tests/parity/cases/statusline-clear-off/` (new), `src/core/statusline/format.ts`, `src/core/statusline/format.test.ts`,
`src/adapters/statusline.ts`, `dotfiles/linux/claude/settings.json`.

- Contract: Decided 5.
- `statusline-clear`: gets `"env": {"CONTEXT_CLEAR_AT": "200000"}`, expectation unchanged. `statusline-clear-off`:
  the same payload with no `CONTEXT_CLEAR_AT` → no `CLEAR`; with `0` → no `CLEAR`.
- `format.ts`: `clearLimit` returns `undefined` when the configured value is `undefined` or `0`; `tokensReachClear`
  is false then. `DEFAULT_CLEAR_AT` goes.
- `dotfiles/linux/claude/settings.json`: `"env": { "CONTEXT_CLEAR_AT": "200000" }`.
- Unit cases: unset → no mark at 210k of 1M; `200000` → mark; `0` → no mark; `200000` with a 200k window → mark at
  140k (70%).

Test: `bun test src/core/statusline && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync
statusline`.

## Step 7: Docs `[inline: contract and design wording]`

Files: `docs/design-layers.md`, `docs/configuration.md`, `CHANGELOG.md`, `docs/plan-profile-isolation.md`,
`docs/sync-contract.md`.

- Design: "Push and pull" records Decided 3 and 4 (date, this plan); "Case 5: Claude Code rewrites `settings.json`
  itself" says `model`, `effortLevel` and `modelSettings` are local-only; the Open list gets phase 2 and 3's items.
- `configuration.md`: the `claude/settings.json` example shows `localOnlyKeys`.
- `CHANGELOG.md` `Unreleased`: each machine keeps its own Claude model and effort; a work machine's changes stay in its
  profile unless moved wider; a work machine asks before removing a shared setting; `CLEAR` shows only with
  `CONTEXT_CLEAR_AT`.
- Roadmap: phase 1 marked **Done** in the finish.
- Contract: read the changed sections once more against the code.

Test: `tests/all.sh` (the full suite, once, after review fixes).
