# Profile isolation: a work machine never mixes into the others

Roadmap. Found 2026-11-28 by reviewing what each machine gets, after work #1 showed `CLEAR` in its status line and a
push preview that would send work-machine changes to every machine. Branch `engine/profile-isolation`. The private
switch (`docs/plan-work-machines.md`, step 13) waits for phase 1.

## What the review found

Work #1 is clean of DeepSeek: profile `work1` lists no `claude-worker`, none of its files exist there, and its
`settings.json` holds only context-mode's own hook. The isolation holds today because `claude-worker` entries are
`os: ["linux"]` and only `personal` lists the module. What is wrong or only held by convention:

| #   | Case                                                                                                                                                                                                                                  | Phase |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| A   | `/model` writes `model` into `~/.claude/settings.json`; `model` lives in the base layer, so work #1's `fable` would go to every machine. Each machine should keep its own pick.                                                       | 1     |
| B   | A change on a work machine to a key or whole file a shared layer holds goes back to that shared layer. Work #1 dropped two `gh` credential helpers from `.gitconfig.local` (for its work account); a push would drop them on work #2. | 1     |
| C   | A work machine removing a shared JSON key or item removes it for every machine, and a removal can't be moved.                                                                                                                         | 1     |
| D   | `CLEAR` is on by default at 200k tokens: the threshold of the personal `/next` context gate, shown on every machine.                                                                                                                  | 1     |
| E   | Nothing stops a work profile from listing `claude-worker`; setup adds it on "Claude + DeepSeek" for any profile.                                                                                                                      | 2     |
| F   | The Linux layer of `claude/settings.json` (module `claude`) holds the worker hooks, the auto-merge permissions and the personal auto-mode text: any Linux or WSL work machine would get hooks to scripts it doesn't have.             | 2     |
| G   | `claude/CLAUDE.md` (module `claude`, Linux and macOS) holds the DeepSeek and plan-flow instructions.                                                                                                                                  | 2     |
| H   | `claude/RTK.md` is module `claude`, so Windows gets it without `CLAUDE.md` to read it; `claude/docs/token-routing-map.html` has no `os`.                                                                                              | 2     |
| I   | Nothing checks that a setting names a file of a module the profile lists (a hook path into `claude-worker`).                                                                                                                          | 3     |
| J   | `.gitconfig.local` is `whole`: a profile can only own the whole file, not the credential section that differs.                                                                                                                        | 3     |

## Phases

1. **Work changes stay in the work profile** (`docs/plan-profile-isolation-1.md`): cases A to D. **Done** 2026-11-28
   (unreleased). Released, then work #1 pushes with its changes in profile `work1`, and work #2 updates.
2. **Modules choose their profiles**: E to H. A module's `profiles` list, enforced by setup, `profile` edits and every
   run; the worker's hooks and permissions move out of the Linux layer (a module-owned fragment of another module's
   JSON file, or the `personal` layer once private); `CLAUDE.md` splits into a base and `CLAUDE.personal.md`;
   `RTK.md` moves to `rtk`; the routing map gets `os` (`docs/plan-profile-isolation-2.md`). **Done** 2026-11-30 (the
   worker's settings went to the `personal` layer); the personal machine's migration and `v1.10.0` follow, in that
   plan's "After the finish".
3. **Checks and finer merges**: I and J, and removals a profile can make (C's open half): a reference check in
   `mksync check` and CI, a key-level merge for git config files, and a profile-layer removal marker
   (`docs/plan-profile-isolation-3.md`). **Done** 2026-11-30; `v1.11.0` is on every machine. The PR that switches
   the git config entries to `gitconfig` waits for phase 4.
4. **gitconfig moves**: a gitconfig key moves between layers, narrows on a work push, takes the picker's `p`, reads in
   diff's private-layer check and lists and moves in `mksync setting` (`docs/plan-profile-isolation-4.md`). **Done** 2026-12-01. Then
   `v1.12.0`, the switch PR and the private switch, in that plan's "After the finish".
5. **gitconfig value checks**: the refusal search reads a git config text as git reads it (joined and continued
   values, a backslash in a subsection, an `includeIf` home folder), and refusals, listings and push errors never
   print a refused value (`docs/plan-profile-isolation-5.md`). **Done** 2026-12-01. Then `v1.13.0`, the switch PR and the private switch.
   The switch PR is now phase 3 of `docs/plan-no-silent-loss.md` (2026-12-10), and the private switch its phase 7.

Each phase's step plan is written when it starts. Phase 1 is the smallest set that lets work #1 push safely.
