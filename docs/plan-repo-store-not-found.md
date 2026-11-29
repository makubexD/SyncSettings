# Repo store: the profile not-found path

The open item "The not-found path with a repo store" (`docs/design-layers.md`, "Open", from the smart first run phase 4
review, 2026-11-28), to settle before the private switch. Contract: `docs/sync-contract.md` ("mksync profile show",
"Retire", "The repo store"). Branch `engine/repo-store-not-found`.

## The bug

With a pointer record (`machine.json` is `{"name": <name>, "home": "repo"}`), `profile show <name>` and
`profile retire <name>` read profiles from the clone's `profiles/`, but a name not there prints
`ERROR: profile <name> not found: <state>/profiles/<name>.json`, a file nobody read. Both callers build that path by
hand from the state folder (`src/app/setting.ts` `runProfileShow`, `src/app/retire.ts` `retireProfile(…, join(state,
PROFILES_FOLDER, …))`), while `readStore`'s own repo lines already say `profiles/<name>.json`
(`REPO_PROFILE_ERRORS.missing`, the record's missing profile). No shared case runs `profile show` or a missing
`profile retire` on a pointer record.

## Decided (proposed, for review)

1. **The line names the file the store read.** State store: `ERROR: profile <name> not found:
<state>/profiles/<name>.json`, unchanged (the platform's separators, as today). Repo store:
   `ERROR: profile <name> not found: profiles/<name>.json`, repo-relative with `/`, as every other repo-store line
   (`machines/<name>.json`, `<repo path> can't be read: …`). Exit codes unchanged: 1 for `show` and `retire`.
2. **One home for that path.** `Store` gains `home: "state" | "repo"`, set where `readStore` builds it, and
   `src/adapters/store.ts` exports `missingProfilePath(store, name)`. Both callers use it; neither joins a state path.
3. **Not in this plan.** The other phase 4 items (control characters in echoed arguments, Enter at pull's `[Y/n]`
   without a terminal, the `Unknown option:` hint) stay open. No release step: the change is one error line; it ships
   with the next release, or as `v1.5.2` if the user asks.

## Step 1: Shared cases for profile show and retire on a pointer record `[worker]`

Files: `tests/parity/cases/pointer-profile-show/`, `tests/parity/cases/pointer-profile-retire-missing/` (new).

Copy the fixtures of `tests/parity/cases/pointer-export-layer/`: `state/machine.json` is the pointer
`{"name": "wk1-laptop", "home": "repo"}`, `repo/machines/wk1-laptop.json` the record with profile `work-1`,
`repo/profiles/work-1.json` with modules `["parity"]` and the value `<YOUR_EMAIL>`. Env `SYNC_HOSTNAME=wk1-laptop`,
`SYNC_DOMAIN=""`, `MKSYNC_VISIBILITY=private`, `"git": "committed"`, one `parity/settings.json` entry (`merge`
`whole`). Expectations come from the contract as amended in Decided 1, not from the program.

- `pointer-profile-show`: the repo also holds `repo/profiles/work-1/parity/settings.json`. Commands (`args`,
  `stderr: true`):
  1. `profile show` → exit 0, `profile   work-1`, `modules   parity`, `values    <YOUR_EMAIL>`,
     `layer     1 file(s): parity/settings.json`.
  2. `profile show work9` → exit 1, `ERROR: profile work9 not found: profiles/work9.json`.
  - `expect/exit`: `0`, `1`. `expect/lines.txt`: `! jane@work1.example.com`. `expect/state` and `expect/repo` equal
    the inputs (nothing written).
- `pointer-profile-retire-missing`: one `profile-retire` command, target `work9`, `yes: true`, `output: all` → exit 1,
  `ERROR: profile work9 not found: profiles/work9.json`; `expect/state` and `expect/repo` equal the inputs.

Before step 2, `show` case command 1 should pass and both not-found lines fail, printing
`<HOME>/.local/state/sync-settings/profiles/work9.json`; any other failure is a fixture error.

Test: `bun run build && tests/parity/run.sh --engine dist/mksync pointer-profile`.

## Step 2: One missing-profile path from the store `[worker]`

Files: `src/adapters/store.ts`, `src/adapters/store.test.ts`, `src/app/setting.ts`, `src/app/retire.ts`.

- `Store` gains `readonly home: "state" | "repo"` (TSDoc: which store the read took, contract "The repo store"). Every
  `Store` `readStore` and `storeValue` return sets it: `"state"` with no record and with a full record, `"repo"` for a
  pointer. Any other `Store` built in the file (the `setup --replace` read) sets `"state"` or `"repo"` by the folder it
  read.
- Export `missingProfilePath(store: Store, name: string): string`: `"repo"` → `repoProfilePath(name)`;
  `"state"` → `join(store.location.profilesFolder, `${name}${PROFILE_EXTENSION}`)`. A `switch` with the
  exhaustiveness check.
- `runProfileShow` prints `ERROR: profile ${name} not found: ${missingProfilePath(store.value, name)}`;
  `src/app/retire.ts` passes `missingProfilePath(store.value, command.target)` as `retireProfile`'s `profilePath`.
  Drop imports left unused (`PROFILES_FOLDER`, `join`) only if nothing else uses them.
- Unit cases in `store.test.ts`, each with its result: `readStore` with no `machine.json` → `home` `"state"`; with a
  full record → `"state"`; with a pointer → `"repo"`; `missingProfilePath` on the no-record store, name `work9` →
  `join(<state>, "profiles", "work9.json")`; on the pointer store → `"profiles/work9.json"`.

Test: `bun test src/adapters/store.test.ts && bun run lint && bun run build && tests/parity/run.sh --engine
dist/mksync profile`; the step 1 cases now pass, and `profile-show`, `retire-*` and `store-retire-repo` still do.

## Step 3: Docs `[inline: contract and design wording]`

Files: `docs/sync-contract.md`, `docs/design-layers.md`, `CHANGELOG.md`.

- Contract, "mksync profile show" and "Retire": the not-found line is `<state>/profiles/<name>.json` for the state
  store and `profiles/<name>.json` for the repo store; "The repo store" says so in one sentence and names the two new
  cases.
- Design: move "The not-found path with a repo store" out of "Open" as decided (date, this plan).
- `CHANGELOG.md`: an `Unreleased` entry, "With a repo store, `profile show` and `profile retire` name
  `profiles/<name>.json` for a missing profile."

Test: `tests/all.sh` (the full suite, once, after review fixes).
