# Friendly mksync: a wizard a beginner can trust

Started 2026-11-29. The user asked for the next work to make `mksync` "more fancy and for dummies, a stronger
wizard", before anything else, with the switch to a private repo last. A wizard audit (2026-11-29, `wizard-auditor`,
findings WIZ-1 to WIZ-20 below, distinct from the 2026-11-22 audit's ids in `docs/plan-setup-wizard.md`) found one
unsafe default, a review that doesn't say what will happen, jargon in every question, no back or "change an answer",
and no visual hierarchy. Its phase 2 ("a friendlier setup") was never planned; this roadmap takes it over.

## Decided (proposed 2026-11-29, for the user's review)

1. **Safety and clarity first, looks second.** Phase 1 fixes what can hurt or confuse (the first-run default, the
   review, the next step) in the text every run prints. The terminal UI comes after, on top of fixed wording.
2. **One wording, two renderings.** Piped runs (the shared cases, scripts, CI) keep plain lines, byte-exact as the
   contract fixes them. A run where stdin and stdout are both a terminal gets the same words with layout, colour,
   hints, a true step counter and back. The terminal rendering never reaches a shared case, so it isn't contract
   output; the words are.
3. **Prompts stay on stdout.** The project contract ("Layout") wins over the wizard skill's stderr rule, as the
   2026-11-22 audit already recorded (its WIZ-5, "Not planned").
4. **No dependency for phase 3.** The terminal rendering is line-based (bold, colour, one choice per line, `<` for
   back, a review menu), so it works through pipes, in PowerShell 5.1 and under `TERM=dumb`. Arrow-key menus are
   phase 4, and only after a Windows VM check and `ts-add-package`.
5. **Colour rules.** `NO_COLOR` set → none; `FORCE_COLOR` set → on; `TERM=dumb` → none; else on only when stdout is a
   terminal. Meaning is never carried by colour alone: every coloured word also reads on its own.
6. **Boxes and symbols stay ASCII** unless the terminal is known to show UTF-8 (Windows Terminal, a UTF-8 locale on
   Linux and macOS). PowerShell 5.1's conhost gets ASCII.

## Phase 1: a safe, clear first run

Plan: `docs/plan-friendly-1.md`. Release `v1.7.0`. Changes contract output (the user's review of this plan is the
yes for WIZ-1, 2, 3, 4, 6 and 7).

- **WIZ-3:** `mksync status` on a machine with no record says `Next: mksync setup`.
- **WIZ-1:** a first run (no sync point) that would replace files lists them and asks `[y/N]`.
- **WIZ-2:** setup's review says what will happen: record, files, apps, folders.
- **WIZ-4:** the checks inside setup don't tell the user to run something else.
- **WIZ-15:** setup ends with what to do next.
- **WIZ-9, WIZ-14:** a typed value is checked like `--value`; a retry says what is allowed; "kept on" accepts 1 or 2
  only.
- **WIZ-6, WIZ-7:** push no longer says "run mksync push" in the middle of a push; the removal stop line is plain;
  the commit box closes; top-level help says what exit 1 means.

## Phase 2: plain words, and every answer has a flag

Plan: `docs/plan-friendly-2.md`, written when phase 1 is done. Release `v1.8.0`. Changes contract output.

- **P3, WIZ-18:** one exported module for setup's choices and validators, used by the parser and the wizard.
- **P1, P2, WIZ-8:** `--linked <path>=profile|machine|no` and `--value-place <KEY>=profile|machine`, so
  `Same as:` repeats every answer.
- **WIZ-5:** plain-words questions. Proposed, for the user to change:

  | Today                                                        | Proposed                                                                                  |
  | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
  | `What is this machine for?`                                  | `Which settings group should this machine use?`                                           |
  | `Push with a preview, or pull only?`                         | `Can this machine send changes back? 1) yes, I review each one first 2) no, only receive` |
  | `3) stop` (question 4)                                       | `3) don't touch my files now`                                                             |
  | `Write the record and apply?`                                | `Save these choices and copy the settings?`                                               |
  | `Sync it as a folder? 1) this profile 2) this machine 3) no` | `Sync this folder too? 1) on every <profile> machine 2) only here 3) no`                  |
  | `<KEY>: kept on 1) this profile 2) this machine`             | `Where should <prompt> be remembered? 1) every <profile> machine 2) only here`            |
  | `Enter values to fill the placeholders in the config files:` | `A few settings need a value for this machine:`                                           |

- **WIZ-16:** one hint line before push's "Move a change?", the removal question and the new-settings question.

## Phase 3: a real wizard at the terminal

Plan: `docs/plan-friendly-3.md`. Release `v1.9.0`. Terminal-only, so no shared case changes; checked by unit tests
with a scripted prompter and in the Windows VM.

- **WIZ-19:** setup's questions as a step table run by a small engine, behind a Prompter port with two adapters:
  plain (today's bytes, every `setup-*` case green) and terminal.
- **WIZ-13, WIZ-12:** sections with bold titles ("Checking this machine", "Your answers", "Review"), one choice per
  line with a one-line hint, colour per Decided 5, and a true counter (`Step 5 of 7: values`).
- **WIZ-11, WIZ-10:** `<` goes back; the review offers Run, Change an answer, Back and Cancel; Ctrl-C prints
  `Cancelled: nothing was written.` and exits 130; an empty required value is asked again.
- **WIZ-17:** `install.ps1` runs setup on the console instead of through `| Out-Host`, and sets UTF-8 output, so
  Windows' first run gets the terminal rendering.
- The same rendering for push's and pull's questions, through the same adapter.

## Phase 4: arrow keys (optional)

Plan written only if phase 3's VM check shows raw mode works in the compiled Windows program. Select menus with the
arrow keys, through `@clack/prompts` (vetted with `ts-add-package`) or a small raw-mode reader of our own, behind the
same adapter. Falls back to phase 3's lines wherever raw mode isn't available.

## After this roadmap, in order

1. `docs/plan-profile-isolation.md` phases 2 and 3 (modules choose their profiles; checks and finer merges).
2. The phase 1 leftovers in `docs/design-layers.md` "Open" (block keys unescaped, `dir` removals not asked, `import`
   side files kept in a profile not read by the diff).
3. **Last:** the switch to a private repo (`docs/plan-work-machines.md` step 13), when the user says so.

## Not planned

- Prompts on stderr, and refusing to read piped answers (Decided 3).
- Changing a declined setup's exit code from 0 to 1 (WIZ-7 rewords the help instead).
- The other interactive entry points (`setting move`, the commit questions, `machine`/`profile retire`) until phase
  3's adapter exists; they move onto it in phase 3 if they fit, else in a later plan.
