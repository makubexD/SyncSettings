# Profile isolation, phase 2: modules choose their profiles

Phase 2 of `docs/plan-profile-isolation.md`, cases E to H. Branch `engine/profile-isolation-2`. The migration of the
personal machine, the release and the work-machine updates come after the finish and need the user ("After the finish").

The DeepSeek balance is out (2026-11-26), so the code steps run inline with Claude until the user recharges.

## Decided (proposed 2026-11-30, for the user's review)

1. **A module can name its profiles.** A module in `sync-config.json` may have `profiles`, a non-empty list of profile
   names (lowercase letters, digits and `-`, not a layer's name). Anything else stops every command with
   `ERROR: <config file>: module <m> needs profiles as a non-empty list of profile names.`, exit 1, like the module `os`
   check. `claude-worker` gets `"profiles": ["personal"]`.
2. **Every run enforces it, softly.** "Modules on a machine" gains one rule: a module with `profiles` is on only when
   the list names the machine's profile. The off reason is `<m> off, profile <p> only` (several names:
   `profile <a> or <b> only`). The rules are checked in this order: `remove`, the module's `os`, `profiles`, the Claude
   mode. The rule covers a profile that lists the module and a record's `modules.add` alike. A profile file that lists
   such a module still parses: a config change in the repo must never stop the machines whose profile lists the module.
   The module is just off, and `mksync machine show` says why. With no record there is no profile, so `profiles` doesn't
   apply ("no record, every module is on" stays).
3. **Setup never adds such a module to another profile.** A new profile leaves out every module whose `profiles` doesn't
   name it, so "Claude plus DeepSeek" on `work-1` gives `claude` but not `claude-worker`. The Claude mode is still saved
   as answered. An existing profile is kept as it is (rule 2 covers it).
4. **The worker's settings go to the `personal` profile layer now, not to a module fragment.** This needs no engine
   change and follows "modules choose files, layers choose keys". Phase 1's Decided 5 already planned it for
   `CONTEXT_CLEAR_AT`. v1.9.0 already merges profile layers. The private switch's first backup carries the layer into
   the repo with no extra step. The cost: until the repo is private, the layer lives only in the personal machine's
   state folder (no git history; a reinstall loses it unless the user keeps a copy). A module-owned fragment would need
   a fifth layer kind in change blocks, moves, `setting list` and narrowing (about 8 steps), plus a config field v1.9.0
   can't read. It stays in "Open" in case the user prefers it. What leaves `dotfiles/linux/claude/settings.json` for
   `<state>/profiles/personal/claude/settings.json`:
   - `permissions.allow[]`: the three items `Bash(gh pr edit * --add-label reviewed)`,
     `Bash(gh pr merge * --merge --delete-branch)` and `Bash(gh pr checks *)`;
   - `hooks.PreToolUse[]`: the `worker-mode-guard.sh` item; `hooks.SessionStart[]`: the
     `metrics-capture.sh SessionStart` item;
   - the whole keys `hooks.UserPromptSubmit`, `hooks.PostToolUse` and `hooks.SessionEnd` (every item is a metrics or
     context-gate hook);
   - the whole keys `autoMode` and `env` (`CONTEXT_CLEAR_AT`).

   Everything else stays in the Linux layer: `Bash(*)`, `defaultMode`, `skipDangerousModePermissionPrompt`, the `rtk`
   and `ctx-print-guard` hooks, the cache-heal hook, plugins and marketplaces ("Open").

5. **`CLAUDE.md` splits through the import merge that already exists.** The base (`dotfiles/common/claude/CLAUDE.md`)
   keeps `@RTK.md`, the title, a generic intro (the `mk-exec` mention goes), "Token levers", "Working model", "Effort
   routing" and "Delegation reports". The personal profile layer (`<state>/profiles/personal/claude/CLAUDE.md`) takes
   "Environment", "Running without asking", "Worker: mk-exec" (with the ban guardrails), "Feature flow" and the commit
   trailers, word for word and in order. Pull writes it as `~/.claude/CLAUDE.personal.md` and adds the marker and
   `@CLAUDE.personal.md` to `~/.claude/CLAUDE.md`.
6. **`RTK.md` goes where `CLAUDE.md` goes, and the routing map gets `os`.** `claude/RTK.md` becomes module `rtk` with
   `"os": ["linux", "macos"]`, the systems `CLAUDE.md` (which imports it) runs on. The file stays in `dotfiles/common/`.
   `claude/docs/token-routing-map.html` gets `"os": ["linux"]` like the other `claude-worker` entries and moves to
   `dotfiles/linux/claude/docs/` (`tools/check-config.ts` wants a one-system entry's file in that system's folder).
7. **Migration.** Only the personal machine needs one; it's planned in "After the finish". v1.9.0 accepts the new
   config: `parseV2` checks no module field but `os`, so it ignores `profiles` and simply doesn't enforce it. No work
   profile lists `claude-worker` today, so that is safe until the update. The routing map's move keeps the same merged
   content, so it reads `UNCHANGED` everywhere. Windows machines keep a stray `~/.claude/RTK.md`, because mksync never
   deletes a file whose entry no longer applies; the changelog says to delete it by hand.

## Open questions (for the user's review)

1. Decided 4: the `personal` layer (no git history until the repo is private) or a module-owned fragment (about 8 more
   steps)?
2. What stays in the Linux layer of `claude/settings.json`: `Bash(*)` with `defaultMode: auto`,
   `skipDangerousModePermissionPrompt`, the `rtk hook claude` hook (breaks on a Linux machine without `rtk`) and the
   `sigil` marketplace. Move any of them to `personal` now, or leave them for phase 3?
3. Decided 5's split: should "Token levers" (RTK and context-mode) stay in the base?
4. `@RTK.md` stays in the base `CLAUDE.md`, so a Linux or macOS profile without `rtk` has a dangling import (case I,
   phase 3). Claude Code is believed to skip a missing import; not yet confirmed.
5. Should setup stop offering "Claude plus DeepSeek" on a profile `claude-worker` excludes, or note it in the summary?
   As planned, the mode is saved and the worker stays off.
6. Setup's `copy <n> file(s)` line counts the import check run before the record exists, so every module counts: a
   module the new profile leaves out (step 5, `setup-deepseek-work-profile` shows 4 for 3 copied), or one the Claude
   mode turns off, is counted but not copied. This was already true before phase 2. Count with the new record's scope?

## Step 1: Contract and shared cases for a module's `profiles` `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` ("Config" shape checks; "Modules on a machine"; the off reasons under
`mksync machine show`), `tests/parity/cases/config-v2-module-profiles-bad/`,
`tests/parity/cases/machine-show-module-profiles/`, `tests/parity/cases/machine-show-module-profiles-personal/`,
`tests/parity/cases/import-module-profiles-off/`, `tests/parity/cases/import-module-profiles-no-record/` (all new).

- Contract: Decided 1 (the field and its error line, added to the module checks after the `os` one) and Decided 2 (the
  rule, the order of the rules, the off reason, no record), word for word.
- `config-v2-module-profiles-bad`: module `parity` with `"profiles": "personal"`, command `status` with `stderr` (shape
  from `config-v2-unsafe-file-absolute`) →
  `ERROR: sync-config.json: module parity needs profiles as a non-empty list of profile names.`, exit 1.
- `machine-show-module-profiles`: modules `git`, `shell`, `worker` (`"profiles": ["personal"]`); record `wk1-laptop`,
  profile `work-1`, whose file lists `git`, `shell`, `worker`; `machine-show` (shape from `machine-show`) → the
  `modules` line reads `git, shell (worker off, profile personal only)`, exit 0.
- `machine-show-module-profiles-personal`: the same, record `home-desk` with profile `personal` →
  `modules   git, shell, worker`, exit 0.
- `import-module-profiles-off`: record on `work-1`, whose profile lists `parity` and `worker`; entries `parity/a.txt`
  (module `parity`) and `worker/b.txt` (module `worker`, `profiles: ["personal"]`), both `whole`; `import --force` →
  `CREATED` for `a.txt` only; `b.txt` gets no line and isn't written; exit 0.
- `import-module-profiles-no-record`: the same config and no state → both files `CREATED`, exit 0 (pins "no record").
- `expect/` is written from the contract. Every case fails today except `import-module-profiles-no-record`.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync module-profiles` (four fail, the no-record case
passes).

## Step 2: Parse a module's `profiles` `[inline: deepseek balance out]`

Files: `src/core/config/types.ts`, `src/core/config/v2.ts`, `src/core/config/v2.test.ts`.

- `types.ts`: `ConfigV2Module` gets `readonly profiles?: readonly string[]`.
- `v2.ts`: `ConfigMessages` gets `moduleProfiles: (module) => \`${prefix}: module ${module} needs profiles as a
  non-empty list of profile
  names.\``. In `parseV2`'s module loop, after the `os`check, a module that has`profiles`fails with exit 1 unless it is an array of at least one string, each matching`LAYER_NAME`and not in`RESERVED_LAYER_NAMES` (`src/core/layers/names.ts`).
- Unit cases: `["personal"]` → ok; `["personal", "home-2"]` → ok; no `profiles` → ok; `"personal"` → the line, code 1;
  `[]` → the line; `[1]` → the line; `["Work 1"]` → the line; `["linux"]` → the line (a layer's name).

Test:
`bun test src/core/config/v2.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync config-v2`
(step 1's `config-v2-module-profiles-bad` passes, every other `config-v2` case still does).

## Step 3: A module is off outside its profiles `[inline: deepseek balance out]`

Files: `src/core/machine/scope.ts`, `src/core/machine/scope.test.ts`.

- Export `moduleAllowsProfile(config: ConfigV2, module: string, profile: string): boolean`. It returns true when the
  module has no `profiles` or the list names `profile`.
- `offReason` gets the profile name (`profile?.name ?? record?.profile`, passed in by `machineScope`). After the module
  `os` rule and before the Claude mode, a name `moduleAllowsProfile` refuses gives
  `` `${module} off, profile ${profiles.join(" or ")} only` ``. With no name (no record, no profile) the rule is
  skipped.
- Unit cases:
  - profile `work-1` lists `worker` (profiles `personal`) → off, reason `worker off, profile personal only`;
  - profile `personal` → on;
  - `["personal", "home-2"]` on `work-1` → `worker off, profile personal or home-2 only`;
  - record `modules.add: ["worker"]` on `work-1` → off with the same reason;
  - `remove` and `profiles` both apply → the `remove` reason;
  - a module `os` other than this one plus `profiles` → the OS reason;
  - no record and no profile → on;
  - Claude mode `claude` on `personal` → `worker off by the Claude mode` when `worker` is `claude-worker`.

Test:
`bun test src/core/machine && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync module-profiles`
(all of step 1's cases pass).

## Step 4: Contract and shared cases for setup and `profiles` `[inline: contract wording and expectations]`

Files: `docs/sync-contract.md` (`mksync setup`, "A new profile"), `tests/parity/cases/setup-deepseek-work-profile/`,
`tests/parity/cases/setup-deepseek-personal/` (new).

- Contract: "A new profile" ends with "leaving out a module whose `profiles` doesn't name the profile" (Decided 3).
- `setup-deepseek-work-profile`: shape from `setup-flags`. Modules `shell`, `git`, `claude`, `claude-worker`
  (`"profiles": ["personal"]`), one `whole` entry each. `SYNC_TOOLS=git,gh,claude`. Options `name wk1-laptop`,
  `profile work-1`, `claude claude-deepseek`, `mode push`, `existing backup`, `yes` →
  - `expect/state/profiles/work-1.json` lists `shell`, `git`, `claude`;
  - `machine.json` has `"claude": "claude-deepseek"`;
  - the worker entry's file isn't written; exit 0.
- `setup-deepseek-personal`: the same with `name home-desk` and `profile personal` → modules `shell`, `git`, `claude`,
  `claude-worker`, and the worker file is written; exit 0.
- `expect/` is written from the contract. `setup-deepseek-work-profile` fails today (the profile lists `claude-worker`);
  the personal case passes.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync setup-deepseek`.

## Step 5: Setup leaves a module out of other profiles `[inline: deepseek balance out]`

Files: `src/wizard/setup.ts`, `src/wizard/setup.test.ts`.

- `newProfileModules(input, claude, profileName)`: the final `Object.keys(input.config.modules).filter(...)` also needs
  `moduleAllowsProfile(input.config, module, profileName)` (from `src/core/machine/scope.ts`). `resolveFirst` passes
  `profileName`.
- Unit cases (the scripted runs `setup.test.ts` already uses):
  - a new `work-1` with Claude plus DeepSeek and `claude` found → no `claude-worker`;
  - a new `personal`, the same answers → `claude-worker`, last in the config's module order;
  - a module with `profiles: ["work-1"]` whose tool was found → kept for `work-1`, left out for `personal`;
  - an existing `work-1` file that lists `claude-worker` → written back unchanged.

Test:
`bun test src/wizard/setup.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine dist/mksync setup-`
(step 4's cases pass, every other `setup-` case still does).

## Step 6: Pin the profile-layer merges the split relies on `[inline: contract expectations]`

Files: `tests/parity/cases/import-block-profile/`, `tests/parity/cases/json-merge-profile-items/` (new).

- `import-block-profile`: entry `claude/CLAUDE.md`, `merge: import`, `importName: CLAUDE.{layer}.md`,
  `localPath ~/.config/parity/CLAUDE.md`. Repo base is `base\n`; record on profile `personal`, whose file lists
  `parity`; `state/profiles/personal/claude/CLAUDE.md` is `personal\n`. `import --force` →
  - the local file is `base\n` + the marker line + `@CLAUDE.personal.md\n`;
  - `CLAUDE.personal.md` beside it holds `personal\n`;
  - status lines as the contract's import block gives; exit 0.
- `json-merge-profile-items`: a `json` entry. The OS layer holds `{"hooks":{"A":[{"c":"os"}]}}`. The `personal` profile
  layer holds `{"hooks":{"A":[{"c":"p"}],"B":[{"c":"p"}]},"env":{"X":"1"}}`. `import --force` → the local file is
  `{"hooks":{"A":[{"c":"os"},{"c":"p"}],"B":[{"c":"p"}]},"env":{"X":"1"}}` in the contract's layout.
- Both pin today's behaviour (Layers, import and json rules) and pass at once. `expect/` comes from the contract.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync 'import-block-profile|json-merge-profile-items'`.

## Step 7: Config: the worker for `personal` only, `RTK.md` to `rtk`, the routing map on Linux `[inline: deepseek balance out]`

Files: `sync-config.json`, `dotfiles/common/claude/docs/token-routing-map.html` →
`dotfiles/linux/claude/docs/token-routing-map.html` (`git mv`).

- Module `claude-worker` gets `"profiles": ["personal"]` (Decided 1).
- Entry `claude/RTK.md`: `"module": "rtk"`, `"os": ["linux", "macos"]`; the description
  `RTK command-output notes (imported by CLAUDE.md)` stays.
- Entry `claude/docs/token-routing-map.html`: `"os": ["linux"]`. Move the file with `git mv`, content unchanged.

Test: `bun run tools/check-config.ts && bun test src/core/config` (`config v2 OK`, no unowned file).

## Step 8: Take the worker's settings out of the Linux layer `[inline: personal-settings judgment in a public repo]`

Files: `dotfiles/linux/claude/settings.json`.

- Remove exactly Decided 4's list. Empty arrays and objects go too (`hooks` keeps `PreToolUse` with the `rtk` and
  `ctx-print-guard` items, and `SessionStart` with the cache-heal item).
- Keep the file's key order and two-space layout. Nothing else changes.

Test:
`jq empty dotfiles/linux/claude/settings.json && ! grep -nE 'metrics-capture|context-gate|worker-mode-guard|gh pr (merge|edit|checks)|autoMode|CONTEXT_CLEAR_AT' dotfiles/linux/claude/settings.json && bun run tools/check-config.ts && leak-scan && ! grep -rl "$HOME" dotfiles/`.

## Step 9: Split the base `CLAUDE.md` `[inline: personal-text judgment in a public repo]`

Files: `dotfiles/common/claude/CLAUDE.md`.

- Keep Decided 5's base sections. The intro becomes "Global guidance for Claude Code. Claude plans and reviews;
  subagents do broad, parallel or mechanical work. The orchestrator holds the architecture and interrogates every
  result."
- Remove the personal sections. Their text is kept for the migration through git history:
  `git show master:dotfiles/common/claude/CLAUDE.md`.

Test:
`head -1 dotfiles/common/claude/CLAUDE.md | grep -qx '@RTK.md' && ! grep -nE 'mk-exec|DeepSeek|plan-next|pr-ready|worker-mode|nvm|Plan-Step' dotfiles/common/claude/CLAUDE.md && leak-scan`.

## Step 10: Docs `[inline: contract and design wording]`

Files: `docs/design-layers.md`, `docs/configuration.md`, `docs/layout.md`, `README.md`, `CHANGELOG.md`,
`docs/plan-profile-isolation.md`, `docs/sync-contract.md`.

- Design:
  - "Modules and profiles": `claude-worker`'s `profiles` enforces what only the convention held, with Decided 1 to 3
    (date, this plan).
  - The catalog rows for `claude/RTK.md` (module `rtk`, Linux and macOS) and the routing map (`claude-worker`,
    `dotfiles/linux/`).
  - "Case 5"/"Case 7" say the worker's settings and the personal instructions live in the `personal` layer.
  - The Open item for phase 2 goes; new Open items: the module fragment (Decided 4's alternative), the settings kept in
    the Linux layer, the `@RTK.md` import on a machine without `rtk`, and the Claude question offering DeepSeek on a
    work profile.
- `configuration.md`: the `modules` row and a `profiles` paragraph with the `claude-worker` example; the `os` text for
  `RTK.md`.
- `layout.md`: the "Where a file goes" example for "the same on every system" no longer names `claude/RTK.md` (use
  `git/.gitconfig`).
- `README.md` "What gets synced": `~/.claude/RTK.md` is Linux and macOS; the guide page is Linux, `personal` only.
- `CHANGELOG.md` `Unreleased`:
  - a module can name its profiles, and `claude-worker` is `personal` only;
  - setup no longer adds the worker to a work profile;
  - the worker's hooks, merge permissions, auto-mode text and `CONTEXT_CLEAR_AT` and the personal instructions moved to
    the `personal` layer;
  - `RTK.md` is Linux and macOS only (delete `~/.claude/RTK.md` on Windows by hand).
- Roadmap: phase 2 is marked **Done** in the finish.
- Contract: read the changed sections once more against the code.

Test: `tests/all.sh` (the full suite, once, after review fixes).

## After the finish (needs the user)

The repo change and the personal layer must arrive together. If the personal machine pulls the trimmed repo first, its
hooks and personal instructions go; if it pushes first, they come back into the shared layers. So until the migration's
last command: no `mksync push` from the personal machine after step 8, and no `mksync pull` from the merged `master`.

1. On the personal machine, `mksync machine show` must print `profile   personal` and list `rtk` and `claude-worker` on
   (checked 2026-11-30: it does).
2. Before merging, write `<state>/profiles/personal/claude/settings.json`. It holds exactly what step 8 removed, in the
   same shape and with the same placeholders (`<HOME>`), from `git show master:dotfiles/linux/claude/settings.json`.
   `mksync status` must show `claude/settings.json` unchanged: the items are the same as the Linux layer's, and arrays
   merge them once.
3. Write `<state>/profiles/personal/claude/CLAUDE.md`: the sections step 9 removed, from
   `git show master:dotfiles/common/claude/CLAUDE.md`. Copy `<state>/profiles/personal/` somewhere private, outside the
   repo.
4. Merge the PR, then `mksync pull`. `settings.json` is rewritten with the worker's items after the Linux ones (order
   only); `CLAUDE.md` gets the marker and `@CLAUDE.personal.md`, and `CLAUDE.personal.md` is written; `.bak` files are
   kept. Then `mksync status` is clean. A new Claude Code session shows the hooks (`/hooks`) and the import (`/memory`),
   and the status line still shows `CLEAR` past 200k.
5. Release `v1.10.0` (`profiles` enforced). Each work machine runs `mksync update`, then `mksync pull`; Windows ones
   delete `~/.claude/RTK.md`.
