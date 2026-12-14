# Profile reach and the reference check on push

Approved 2026-12-14, D1 to D4 as proposed.

Found 2026-12-14 on the personal machine (Linux, profile `personal`, `master` at `3d8f4ddd`). `mksync diff` planned
three new settings in `~/.claude/settings.json` for "all machines": two `autoMode.environment` items (text about the
machine and its deploys), a `hooks.PreToolUse` item that runs `~/.claude/hooks/reviewer-model-guard.sh`, and
`advisorModel`. A plain `mksync push` would have published the first two to the public repo and sent the hook to the
Windows machines, where the script isn't. `advisorModel` is settled by PR #155 (`localOnlyKeys`).

Two causes, both general, and one gap:

1. **The profile name `personal` decides behavior.** Four rules test the name: the first-push picker's suggestion
   (contract "Front door", `s` on `personal`, `p` or `k` elsewhere), "New settings" (suggestion `1` on `personal`,
   `3` elsewhere), "Move a change" (every profile but `personal` narrows) and the removal question (asked on every
   profile but `personal`). A second personal machine under another name, or a fourth profile that should share,
   behaves like a work machine. Code: `src/app/push.ts:203`, `src/core/plan/move.ts:45`,
   `src/core/plan/newsettings.ts:8`, `src/wizard/setup-steps.ts:41`.
2. **Push doesn't read references.** `mksync check` warns when a setting names a file this machine doesn't get
   (contract "Import check", the `WARN … isn't on this machine` line), but pull, push and status don't look. So a push can
   send a setting to machines that lack the file it names.
3. **Gap: starting to sync a new file means editing `sync-config.json` by hand** (here, `reviewer-model-guard.sh`).

Nothing here is hard-coded per profile or OS: the rules read the profile file, each entry's `os` and each module's
`profiles`, so a new profile, OS or limit needs no code change.

## PR 2: a profile's reach

Split in two: **2a** (the field, its migration, the four rules and D1) and **2b** (the setup question, `profile show`,
`profile set`).

As built in 2b, two details differ from the draft below:

- `profile show` prints reach as its other lines do: `reach     all (changes go to all machines by default)` or
  `reach     profile (changes to shared settings stay in profile <p> unless you move them)`.
- `profile set` writes the profile as `profile retire` does, without a `.bak`: the change is one field, shown by
  `profile show` and undone by setting it back. The same value again writes nothing (`reach is already <value>`).

### Contract (proposed text)

**Profile file.** A profile gains one field, written after `destinations`:

```json
  "reach": "all"
```

- `reach` says where this profile's changes go by default: `all` sends a change to the layer that holds it (today's
  `personal`), `profile` keeps changes to shared settings in the profile (today's work profiles).
- Any other value stops with `profile <p>: reach must be all or profile`, exit 2, as other profile field errors.
- **A profile file without `reach`** (every file written before this release) reads as `all` when the profile is named
  `personal` and `profile` otherwise, and the next write of the profile adds the field. This is the only place the name
  is read, and only to keep today's behavior; it goes with the other migrations at phase 10.

**Each rule that names `personal` reads `reach` instead:**

| Rule (contract section)                        | `reach: all`                           | `reach: profile`                    |
| ---------------------------------------------- | -------------------------------------- | ----------------------------------- |
| First-push picker suggestion ("Front door")    | `s`                                    | `p`, or `k` for a file with no `p`  |
| Changes to shared settings ("Move a change")   | go to the layer that holds them        | kept in the profile                 |
| Removal of a shared key or item                | sent                                   | asked, `[y/N]`                      |
| Setup's profile guess ("mksync setup")         | unchanged: `personal` on Linux with no domain, `work<n>` otherwise; the guess only names the profile |

**New settings** (decision D1 below): the suggestion is `3` (the profile) on every profile, whatever its reach. A new
key or item is the one change no layer holds yet, and it is where private text (`autoMode`) and machine-only paths
(hooks) come in. `1` stays one keypress away, and an array item's answer is stored in `destinations`, so it's asked
once per profile.

**Setup** asks for a new profile, after the label question:

```text
  Should changes made on this machine go to all your machines by default? [y/N]
```

- The suggestion is `y` when the profile guess is `personal`, `N` otherwise. `--reach all|profile` answers it;
  `--yes` without `--reach` takes the suggestion.
- An existing profile keeps its `reach`. `mksync profile show` prints it: `Reach   : all (changes go to all
  machines by default)` or `Reach   : profile (changes stay in profile <p> unless you move them)`.

**Changing it later** (decision D3): `mksync profile set <p> reach all|profile`, which writes the profile with its
backup and prints `Profile <p>: reach is now <value>.` No other field is settable in this PR.

### Cases (written before the code)

- `profile-reach-missing-personal`: a `personal` profile file without `reach` behaves as `all`; after a push the file
  holds `"reach": "all"`.
- `profile-reach-missing-work`: the same for `work-1`, `profile`.
- `profile-reach-invalid`: `"reach": "wide"` stops with the error above, exit 2.
- `push-reach-all-other-name`: a profile named `home` with `reach: all` sends a changed shared key to the base layer and
  suggests `s` at the first push (today only `personal` does).
- `push-reach-profile-personal`: `personal` with `reach: profile` keeps the change in the profile.
- `push-new-setting-suggests-profile`: on a `reach: all` profile, a new key's question suggests `[3]`; `--yes` puts it
  in the profile layer.
- `setup-asks-reach`, `setup-reach-flag`, `setup-yes-reach-suggestion`; `profile-show-reach`; `profile-set-reach`.
- Existing cases that name `personal` keep passing unchanged (the migration reads their files as `all`).

## PR 3: push reads references

### Contract (proposed text)

**References** are found as the import check finds them (same definition: a `<HOME>/` or `~/` path in a `json` string
value that equals an entry's `localPath`, an `@<name>` line in an `import` entry).

**A referenced file's reach** is the set of machines that get it: the entry's `os`, and its module's `profiles`. A
layer reaches `all machines`, `<OS> machines`, `profile <p>` or `this machine`.

**New settings.** When a new setting names a file, its question names it and the suggestion is the widest group the
file reaches:

```text
  4  +  claude  settings.json     hooks.PreToolUse[]: {"matcher":"Agent","hooks":[{"type":"command",…
     names ~/.claude/hooks/reviewer-model-guard.sh (claude-worker: profile personal only)
     Where does it go? 1) all machines  2) Linux machines  3) profile personal  4) this machine [3]
```

**A change bound for a group wider than its file's reach** (an answer, a move, `s` at the first push, or a `reach:
all` change) stops the push before anything is written, exit 1:

```text
ERROR: change 4 names ~/.claude/hooks/reviewer-model-guard.sh, which only profile personal gets; send it to profile personal or narrower.
```

**A reference no entry names** (decision D4): the question line says `names ~/x, which mksync doesn't sync`, and the
suggestion is `4` (this machine). Nothing stops: the setting may name a file the user keeps by hand.

**As built.** PR 3 lands in two parts. 3a: the `names` lines and the suggestion. The suggestion stays `3` when the
profile fits, as D1 wants, and is the widest fitting group otherwise (decided 2026-12-14). `--yes` prints no `names`
line. 3b: the stop, one check after the last move, beside the profile-value rule, over every write bound for the
base, an OS layer or the profile (decided 2026-12-14). Only a path the layer's file didn't name before the run stops, so
a setting already in the repo doesn't block a push; when no shared group fits, the line ends `keep it on this machine.`

### Cases

- `push-ref-new-setting-suggests-os`: a new item naming a `linux`-only entry's file suggests `2) Linux machines`.
- `push-ref-new-setting-suggests-profile`: the file's module is limited to `personal`; suggestion `3`.
- `push-ref-wider-answer-stops`: answer `1` for that item stops with the error, exit 1, nothing written.
- `push-ref-move-wider-stops`: the same through "Move a change?".
- `push-ref-unsynced-file`: the referenced path has no entry; the note line and suggestion `4`.
- `push-ref-ok`: a reference whose file every machine gets changes nothing (today's output).

## Later, not drafted: `mksync add`

Start syncing a file without editing JSON: `mksync add ~/.claude/hooks/reviewer-model-guard.sh` asks the module (from
the config's list), which systems get it (suggested from this machine's OS) and writes the entry; the next push sends
the entry and the file together. Its own plan once PRs 2 and 3 are in.

## Decisions (approved 2026-12-14)

- **D1. New settings suggest the profile on every profile**, whatever its `reach`: new keys are where private text
  and machine-only paths arrive.
- **D2. The setup question's wording** as above.
- **D3. `mksync profile set <p> reach …`** changes it later.
- **D4. A reference no entry names** suggests `4` and warns; it doesn't stop the push.

## Now, on the personal machine (before PR 2)

After PR #155 merges: in the clone, `git pull` and `bun run build`. Then add the hook's entry: in `sync-config.json`,
after the `claude/hooks/worker-mode-guard.sh` entry, a copy of it with `reviewer-model-guard.sh` in `file` and
`localPath` and a matching `description`. Read the script first: it goes into the public repo, and leak-scan only
catches patterns. Run `./dist/mksync preview` and check the groups, then `./dist/mksync push`, answering `3) profile
personal` for the two `autoMode.environment` items and the `hooks.PreToolUse` item. The two dconf changes go to `Linux
machines` as they are.

## Docs step

`docs/sync-contract.md` ("Front door", "New settings", "Move a change", "mksync setup", "mksync profile show",
profile fields), `docs/design-layers.md` (profile file, Open items closed), `docs/daily-workflow.md` (first push and
new settings, in plain words), `CHANGELOG.md`.
