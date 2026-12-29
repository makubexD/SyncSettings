/**
 * `mksync push` (contract "Front door", the push row and the program note):
 * run the export, report when the repo already matches this machine, and
 * otherwise show the repo's changes, ask, and commit. Mirrors
 * `scripts/linux/front.sh` `front_push`.
 *
 * The pull-only refusal, the "Move a change" questions and the export's other
 * questions come from the export the flow runs; this module only orders it
 * with the behind-origin check, the PR question and the commit. Every effect
 * is a dependency, so the flow is testable without git, a terminal or a repo.
 */

import { KEEP_ADDED_NOTE } from "../core/merge/import.ts";
import { NoTerminalStop } from "./terminal.ts";
import {
  DEFAULT_NO,
  escapeControl,
  trimAnswer,
  yesNoAnswer,
} from "../core/answer.ts";
import type { AnswerDefaults } from "../core/answer.ts";
import type { Result as CoreResult } from "../core/config/types.ts";
import type { Reach } from "../core/config/profile.ts";
import type { MachineChanges } from "../core/plan/types.ts";
import { groupLines } from "./guard.ts";
import { LEAK_SCAN_UPDATED_LINE, layerEntryFile, writeLines } from "./export.ts";
import { LEAK_SCAN_WORKFLOW } from "../adapters/starter.ts";
import type { SyncPointWrite } from "./commit.ts";
import type { DiffReport, Result } from "./export.ts";

/** What the parsed command asks a push to do. */
export interface PushInput {
  readonly yes: boolean;
  readonly force: boolean;
  readonly message?: string;
  readonly paths: readonly string[];
}

/** `git status --short` over the sync paths; `ok` is false when git can't
 * tell. */
export interface StatusResult {
  readonly ok: boolean;
  readonly stdout: string;
}

/** What the "Move a change" loop asks: how many lines the block lists, which
 * group each change is in, the target wording, and the move itself. */
export interface MoveSession {
  /** The number of changes the block lists. */
  readonly lineCount: number;
  /** Which group the change on `line` is in: 1 all machines, 2 this OS,
   * 3 profile, 4 this machine. */
  groupOf(line: number): 1 | 2 | 3 | 4;
  /** The targets after "Move it to?", e.g. "1) all machines  2) Linux
   * machines  3) profile work-1  4) this machine". */
  readonly targets: string;
  /** Move the change on `line` to `group`; `ok` is the block printed again. */
  move(line: number, group: 1 | 2 | 3 | 4): CoreResult<string, string>;
}

/** What the behind-origin check reads after `git fetch -q origin master`. */
export interface OriginState {
  /** The fetch succeeded; false skips the behind check, as the contract
   * says. */
  readonly fetchOk: boolean;
  /** The commits `HEAD` lacks from `origin/master`. */
  readonly behind: number;
}

/** The files an export changed and added in the repo folder. */
export interface PushedFiles {
  readonly tracked: readonly string[];
  readonly untracked: readonly string[];
}

/** What a push runs; `only` is the push's picked paths. */
export interface PushDeps {
  /** The record's refusal (pull-only, retired, moved), before the guard. */
  readonly refusal: () => Promise<Result | undefined>;
  /** Ask every value this machine syncs that nothing fills (none under
   * `--yes`), stop on one still unknown, and save every known value, before
   * the guard (contract "Push asks"); a stop's result, or `undefined` to go
   * on. */
  readonly askValues: () => Promise<Result | undefined>;
  readonly hasSyncPoint: () => Promise<boolean>;
  /** The machine record's profile, or `undefined` without a record. */
  readonly recordProfile: () => RecordProfile | undefined;
  /** `mksync setting hold` on the whole file at repo path `path` (the
   * picker's `h`). */
  readonly holdFile: (path: string) => Promise<Result>;
  /** Whether the picker offers `h` for the file at repo path `path`: any
   * entry but a file inside a `dir` entry, held only as a whole folder. */
  readonly offersHold: (path: string) => boolean;
  /** Whether the first-sync picker offers `p` for the file at repo path
   * `path`: its entry is `json` or `whole`. */
  readonly offersKeep: (path: string) => boolean;
  /** `export --diff`, with the conflict blocks when asked for. */
  readonly runDiff: (
    only: readonly string[],
    conflicts: boolean,
  ) => Promise<Result>;
  /** `export` with the picked paths, leaving `skip` alone and keeping each
   * `keep` file's differences in the profile; `--yes` takes the new settings'
   * suggestions. */
  readonly runExport: (
    only: readonly string[],
    yes: boolean,
    skip: readonly string[],
    keep: readonly string[],
  ) => Promise<Result>;
  /** `git status --short` over the sync paths. */
  readonly statusShort: () => Promise<StatusResult>;
  /** A fingerprint of the record, profiles and layers in local state. */
  readonly stateStamp: () => string;
  /** Keep the record's profile file as it is now; a function that puts it
   * back, returning the error to print when that failed, or `undefined`
   * without a record. */
  readonly keepProfile: () => (() => string | undefined) | undefined;
  /** Nothing the diff guard compares (`dotfiles`, `profiles`, `machines`)
   * differs from the last commit. */
  readonly guardedClean: () => Promise<boolean>;
  /** Nothing under the push paths differs from the last commit. */
  readonly pathsClean: () => Promise<boolean>;
  /** The files under the push paths that differ; `undefined` when git can't
   * tell. */
  readonly changedFiles: () => Promise<PushedFiles | undefined>;
  /** Put those files back; the error to print when it failed. */
  readonly restoreFiles: (files: PushedFiles) => Promise<string | undefined>;
  /** Print `question` and read one yes/no answer; `answers` says what an
   * empty answer and end of input mean. */
  readonly ask: (question: string, answers: AnswerDefaults) => Promise<boolean>;
  /** Print `question` and read one answer, as it was typed; `undefined` at
   * end of input. */
  readonly askChoice: (question: string) => Promise<string | undefined>;
  /** `import --force --only` over `take`: each file written from its layers,
   * keeping a `.bak`; `machineChanges` names the files whose overwrite drops
   * this machine's changes. */
  readonly runImport: (
    take: readonly string[],
    machineChanges: MachineChanges,
  ) => Promise<Result>;
  /** `import --force` over the first sync's `p` files, each named by its
   * local path, since a `whole` entry's copy is the profile's now and no
   * `dotfiles/` path names it; a `.bak` is kept. */
  readonly runKeptImport: (keep: readonly string[]) => Promise<Result>;
  /** Write a result's stdout and stderr now, so a question follows them. */
  readonly print: (shown: Result) => void;
  /** `commit`, `--partial` when the push left files out. */
  readonly runCommit: (
    partial: boolean,
    message: string | undefined,
  ) => Promise<Result>;
  /** The clone is on `master` with an `origin` remote. */
  readonly cloneReady: () => Promise<boolean>;
  /** `git fetch -q origin master` and the commits `HEAD` lacks. */
  readonly originState: () => Promise<OriginState>;
  /** Contract "Settings repo": writes this mksync's leak-scan workflow over
   * a different one in the repo; true when it wrote. A repo with none is
   * left alone. */
  readonly refreshLeakScan: () => Promise<boolean>;
  /** The repo paths the commits `HEAD` lacks from `origin/master` change;
   * `undefined` when git can't tell. */
  readonly incomingPaths: () => Promise<readonly string[] | undefined>;
  /** `git merge --ff-only origin/master`: whether the clone took it. */
  readonly fastForward: () => Promise<boolean>;
  /** The clone's `HEAD` when the clone is clean and `HEAD` is
   * `origin/master`; `undefined` otherwise. */
  readonly cleanHead: () => Promise<string | undefined>;
  /** Record `sha` as the sync point: the warning a failed write prints, or
   * the line a refused one stops with. */
  readonly recordSyncPoint: (sha: string) => SyncPointWrite;
}

/** `front_require_clone push`. */
const CLONE_ERROR =
  "ERROR: push needs the repo clone on master with an origin remote.\n";

/** Contract "Front door": a push behind origin stops before the export. */
const BEHIND_ORIGIN = "ERROR: origin has updates; run mksync pull first.\n";

/** `front_push`'s line when the export left the repo as it was. */
const NOTHING_TO_SEND = "  Nothing to send: the repo matches this machine.\n";

/** The same, when an `IN` file was left alone, or a first sync's file kept in
 * the profile: the repo doesn't match, or not all of it is in the repo. */
const NOTHING_TO_SEND_IN = "  Nothing to send.\n";

/** Contract "Move a change": the same, when the export saved this machine's
 * changes only in its private profile or machine layer. */
const NOTHING_TO_SEND_KEPT =
  "  Nothing to send: the changes stay on this machine.\n";

/** A diff that can't say which side is newer. */
const COULD_NOT_TELL =
  "  ERROR: could not tell which side is newer; run mksync diff to see why, or mksync push --force.\n";

/** An ERROR status line's label, color codes allowed around the word. */
const ERROR_LINE_RE = /ERROR(?:\x1b\[[0-9;]*m)?\s+(\S+)/;

/**
 * Contract "import entries", a work profile's push: when the diff failed on a
 * file the work-profile rule refuses, push names that file and the rule rather
 * than "could not tell", whose `--force` hint can't send it either.
 */
function stopReason(diff: Result): string {
  const line = `${diff.stdout}\n${diff.stderr}`
    .split("\n")
    .find((candidate) => candidate.includes(KEEP_ADDED_NOTE));
  const path = line === undefined ? undefined : ERROR_LINE_RE.exec(line)?.[1];
  return path === undefined
    ? COULD_NOT_TELL
    : `  ERROR: ${path}: ${KEEP_ADDED_NOTE}.\n`;
}

/** Contract "Front door", no sync point, interactive: the picker's header. */
const FIRST_SYNC_HEADER =
  "  No sync is recorded on this machine, so the newer side of each file is unknown. mksync preview shows each change.\n";

/** The picker's question for each file. */
const CHOICE_QUESTION =
  "  Send this machine's version (s), take the repo's (r) or skip (k)? [s/r/k] ";

/** The picker's question with a record and no `p`: it offers `h`. */
const HOLD_QUESTION =
  "  Send this machine's version (s), take the repo's (r), skip (k) or hold it here (h)? [s/r/k/h] ";

/** The picker's question with no `p`: `h` where the file can be held, and the
 * suggestion, when there is one, in brackets at the end. */
function choiceQuestion(hold: boolean, suggestion: Choice | undefined): string {
  const question = hold ? HOLD_QUESTION : CHOICE_QUESTION;
  return suggestion === undefined ? question : `${question}[${suggestion}] `;
}

/** The picker's line for any other answer, before it asks again. */
const PICK_CHOICE = "  Pick s, r or k.\n";

/** The same, when the question offers `h` and no `p`. */
const PICK_CHOICE_HOLD = "  Pick s, r, k or h.\n";

/** The same, when the question offers `p` (and `h`). */
const PICK_CHOICE_KEEP = "  Pick s, p, r, k or h.\n";

/** The record's profile: its name, for the question, and its reach, which
 * picks the suggestion (contract "Profile reach"). */
export interface RecordProfile {
  readonly name: string;
  readonly reach: Reach;
}

/** The picker's question when it offers `p`, with the suggestion an empty
 * answer takes. */
function keepQuestion(profile: string, suggestion: Choice): string {
  return `  Send this machine's version (s), keep its differences in profile ${profile} (p), take the repo's (r), skip (k) or hold it here (h)? [${suggestion}] `;
}

/** `p` on a profile whose reach is `profile`, `s` on one whose reach is
 * `all`. */
function suggestionFor(profile: RecordProfile): Choice {
  return profile.reach === "all" ? "s" : "p";
}

/** For a file with no `p`: `s` on reach `all`, `k` on reach `profile`, so an
 * Enter on a machine that keeps its changes never sends a file to the shared
 * layers. */
function noKeepSuggestionFor(profile: RecordProfile): Choice {
  return profile.reach === "all" ? "s" : "k";
}

/** `--yes` with no sync point, when some files stay in the profile. */
function keptWarning(count: number, profile: string): string {
  return `  WARNING: no sync is recorded on this machine; the differences of ${count} file(s) stay in profile ${profile}, the rest are sent.\n`;
}

const NO_SYNC_POINT =
  "  WARNING: no sync is recorded on this machine, so this sends every file no repo version matches.\n";

/** Contract "Front door": what follows the files a push left alone. */
const LEFT_ALONE_HINT = "  Run mksync pull to take them.";

function bothError(count: number): string {
  return (
    `  ERROR: ${count} file(s) changed on both sides since the last sync.\n` +
    "  Run mksync diff to review; it lists the command for each file.\n"
  );
}

/** An older version already in the repo folder would go out with the commit. */
const IN_BUT_DIRTY =
  "  ERROR: the repo folder has changes not sent yet, and they can hold older versions of these files; run git stash -u, then push again.\n";

/** A declined question, after the repo folder was put back. */
const NOTHING_SENT = "  Nothing sent; the repo folder is as it was.\n";

/** A declined question, when the repo folder already had changes. */
const KEPT_IN_REPO =
  "  Kept in the repo. Run mksync push again, or git restore dotfiles to drop them.\n";

/** The question after the changes; an empty answer or end of input is no. */
const PR_QUESTION = "  Open a PR with these changes? [y/N] ";

/** `commit`'s failed `git status`, as it prints it. */
const STATUS_FAILED = "ERROR: git status failed.\n";

/** The "Move a change" question; the answer is a line number or Enter. */
const MOVE_QUESTION =
  "Move a change? Type its number, or press Enter to go on: ";

/** The target groups, in the order "Move it to?" lists them. */
const GROUPS = [1, 2, 3, 4] as const;

/** One answer to a question: a picked value, an empty answer, or the end of
 * the input. */
type Answer<T> =
  | { readonly kind: "value"; readonly value: T }
  | { readonly kind: "empty" }
  | { readonly kind: "end" };

/** The number `answer` names, when it is one of `1` to `limit`. */
function pickNumber(answer: string, limit: number): number | undefined {
  if (!/^[1-9]\d*$/.test(answer)) {
    return undefined;
  }
  const number = Number(answer);
  return number <= limit ? number : undefined;
}

/** The group `answer` names, when it is one of `1` to `4`. */
function pickGroup(answer: string): 1 | 2 | 3 | 4 | undefined {
  return GROUPS.find((group) => answer === String(group));
}

/**
 * Print `question` and read its answer; an invalid answer prints
 * `Pick 1 to <limit>.` and asks the question again.
 */
async function askNumber<T>(
  question: string,
  limit: number,
  pick: (answer: string) => T | undefined,
  readAnswer: (question: string) => Promise<string | undefined>,
  write: (text: string) => void,
): Promise<Answer<T>> {
  write(question);
  for (;;) {
    const answer = await readAnswer(question);
    if (answer === undefined) {
      return { kind: "end" };
    }
    const text = trimAnswer(answer);
    if (text === "") {
      return { kind: "empty" };
    }
    const value = pick(text);
    if (value !== undefined) {
      return { kind: "value", value };
    }
    write(`Pick 1 to ${limit}.\n`);
    write(question);
  }
}

/**
 * Ask "Move a change?" until the answer is Enter or the input ends: a line
 * number asks where the change goes, a move prints the block again and asks
 * for another change, and an empty target keeps the change where it is. A
 * moved change's error ends the loop with it. End of input ends the
 * question's line.
 */
export async function askMoves(
  session: MoveSession,
  readAnswer: (question: string) => Promise<string | undefined>,
  write: (text: string) => void,
): Promise<CoreResult<void, string>> {
  for (;;) {
    const line = await askNumber(
      MOVE_QUESTION,
      session.lineCount,
      (answer) => pickNumber(answer, session.lineCount),
      readAnswer,
      write,
    );
    if (line.kind === "end") {
      // No answer ended the question's line, so the output after it starts on
      // its own.
      write("\n");
    }
    if (line.kind !== "value") {
      return { ok: true, value: undefined };
    }
    const current = session.groupOf(line.value);
    const target = await askNumber(
      `Move it to? ${session.targets} [${current}] `,
      GROUPS.length,
      pickGroup,
      readAnswer,
      write,
    );
    if (target.kind === "end") {
      write("\n");
      return { ok: true, value: undefined };
    }
    if (target.kind === "empty") {
      continue;
    }
    const moved = session.move(line.value, target.value);
    if (!moved.ok) {
      return moved;
    }
    write(moved.value);
  }
}

/** One removal of a shared setting a work profile's push asks about: the
 * change's number in the block, the setting, the group it leaves, in lower
 * case (`all machines`, `linux machines`), whether it is a whole file, which
 * has no marker, and the id `keepSharedRemovals` knows it by. */
export interface RemovalQuestion {
  readonly number: number;
  readonly path: string;
  readonly group: string;
  readonly whole: boolean;
  readonly id: string;
}

/** Contract "Move a change": the line a declined, or `--yes`, whole-file
 * removal stops the push with. */
export function removalStopLine(path: string): string {
  return `  Nothing sent: restore ${escapeControl(path)} on this machine, or remove it on a personal machine.`;
}

/** Contract "Move a change": the line a removal kept for the profile prints. */
export function removalKeptLine(
  profile: string,
  removal: RemovalQuestion,
): string {
  return `  Removed for profile ${profile} only; ${removal.group} keep ${escapeControl(removal.path)}.`;
}

/**
 * Contract "Move a change", a work machine doesn't remove a shared setting by
 * accident: ask each removal in turn, `[y/N]`. Yes sends it. No, an empty
 * answer or end of input keeps it for the profile, printing its `Removed for
 * profile` line, and a blank line after the last question; a whole file has no
 * marker, so no stops with its stop line. With `yes` (`--yes`) nothing is asked:
 * any whole-file removal stops, naming each one, and the rest are kept, their
 * lines and a blank line printed. The value is the removals to keep for the
 * profile; the error is the stop lines, without a trailing newline.
 */
export async function askRemovals(
  removals: readonly RemovalQuestion[],
  readAnswer: (question: string) => Promise<string | undefined>,
  write: (text: string) => void,
  options: { readonly profile: string; readonly yes?: boolean },
): Promise<CoreResult<readonly RemovalQuestion[], string>> {
  if (options.yes === true) {
    const wholes = removals.filter((removal) => removal.whole);
    if (wholes.length > 0) {
      return {
        ok: false,
        error: wholes
          .map((removal) => removalStopLine(removal.path))
          .join("\n"),
      };
    }
    if (removals.length > 0) {
      write(
        removals
          .map((removal) => `${removalKeptLine(options.profile, removal)}\n`)
          .join("") + "\n",
      );
    }
    return { ok: true, value: removals };
  }
  const kept: RemovalQuestion[] = [];
  for (const removal of removals) {
    const question = `  Change ${removal.number} removes ${escapeControl(removal.path)} on this machine. Remove it from ${removal.group} too? [y/N] `;
    write(question);
    const answer = await readAnswer(question);
    if (yesNoAnswer(answer, DEFAULT_NO)) {
      continue;
    }
    if (answer === undefined) {
      // No answer ended the question's line.
      write("\n");
    }
    if (removal.whole) {
      return { ok: false, error: removalStopLine(removal.path) };
    }
    write(`${removalKeptLine(options.profile, removal)}\n`);
    kept.push(removal);
  }
  if (kept.length > 0) {
    write("\n");
  }
  return { ok: true, value: kept };
}

/** What the guard decided: stop with a result, or go on, importing `take`
 * first, leaving `skip` alone and committing with `--partial` when the push
 * sends less than everything. `nothingToSend`: no file is left to send. */
type GuardOutcome =
  | { readonly kind: "stop"; readonly result: Result }
  | {
      readonly kind: "go";
      readonly shown: string;
      readonly skip: readonly string[];
      readonly take: readonly string[];
      /** The files whose differences stay in the profile (`p`). */
      readonly keep: readonly string[];
      /** The files to hold on this machine (`h`), also under `skip`; held
       * only once the push goes on past its checks. */
      readonly hold?: readonly string[];
      readonly partial: boolean;
      readonly nothingToSend?: boolean;
    };

/** A picker answer: send, keep in the profile, take the repo's, skip, or
 * hold it here. */
type Choice = "s" | "p" | "r" | "k" | "h";

/** What one file's question offers: `p` with its profile (and `h`), or only
 * `s`, `r` and `k`, plus `h` where the file can be held. A suggestion, which
 * an empty answer takes, comes with a machine record; none without one. */
type ChoiceOffer =
  | {
      readonly keep: false;
      readonly hold: boolean;
      readonly suggestion: Choice | undefined;
    }
  | {
      readonly keep: true;
      readonly hold: true;
      readonly profile: string;
      readonly suggestion: Choice;
    };

/** The choice `answer` names, ignoring case and spaces around it; an empty
 * answer takes the suggestion, and `p` and `h` count only where offered. */
export function pickChoice(
  answer: string,
  offer: ChoiceOffer,
): Choice | undefined {
  const typed = trimAnswer(answer).toLowerCase();
  if (typed === "" && offer.suggestion !== undefined) {
    return offer.suggestion;
  }
  if (typed === "p") {
    return offer.keep ? "p" : undefined;
  }
  if (typed === "h") {
    return offer.hold ? "h" : undefined;
  }
  return typed === "s" || typed === "r" || typed === "k" ? typed : undefined;
}

/**
 * Ask the file's question until the answer names a choice; any other answer
 * prints the `Pick` line first. `undefined` at end of input.
 */
async function askOneChoice(
  deps: PushDeps,
  offer: ChoiceOffer,
): Promise<Choice | undefined> {
  const question = offer.keep
    ? keepQuestion(offer.profile, offer.suggestion)
    : choiceQuestion(offer.hold, offer.suggestion);
  const pick = offer.keep
    ? PICK_CHOICE_KEEP
    : offer.hold
      ? PICK_CHOICE_HOLD
      : PICK_CHOICE;
  for (;;) {
    const answer = await deps.askChoice(question);
    if (answer === undefined) {
      return undefined;
    }
    const choice = pickChoice(answer, offer);
    if (choice !== undefined) {
      return choice;
    }
    deps.print({ code: 0, stdout: pick, stderr: "" });
  }
}

/** What the picker offers for `path`. */
function offerFor(path: string, deps: PushDeps): ChoiceOffer {
  const profile = deps.recordProfile();
  if (profile === undefined) {
    return { keep: false, hold: false, suggestion: undefined };
  }
  if (!deps.offersKeep(path)) {
    return {
      keep: false,
      hold: deps.offersHold(path),
      suggestion: noKeepSuggestionFor(profile),
    };
  }
  return {
    keep: true,
    hold: true,
    profile: profile.name,
    suggestion: suggestionFor(profile),
  };
}

/** The `Held` line's last sentence end, replaced by the undo hint. */
const HELD_LINE_END = ".\n";

/**
 * Contract "Front door", the picker's `h`: hold the whole file as
 * `mksync setting hold <file>` does and print its line, indented, with the
 * command that undoes it; a hold that can't be saved prints its error. Either
 * way the file was skipped.
 */
async function holdHere(path: string, deps: PushDeps): Promise<void> {
  const held = await deps.holdFile(path);
  if (held.code !== 0) {
    deps.print({ code: 0, stdout: "", stderr: held.stderr });
    return;
  }
  const line = held.stdout.endsWith(HELD_LINE_END)
    ? held.stdout.slice(0, -HELD_LINE_END.length)
    : held.stdout.trimEnd();
  deps.print({
    code: 0,
    stdout: `  ${line} (undo: mksync setting unhold ${layerEntryFile(path)}).\n`,
    stderr: "",
  });
}

/** The `?` paths of a diff report, in path order. */
function unknownPaths(report: DiffReport): readonly string[] {
  return report.labels
    .filter(({ label }) => label === "?")
    .map(({ path }) => path)
    .sort();
}

/**
 * Contract "Front door", no sync point, interactive: ask about each file the
 * diff labels `?`, in path order. `r` files are taken, `r` and `k` files left
 * out of the export, `p` files kept in the profile; end of input is `k` for
 * that file and every one after.
 */
async function pickFirstSync(
  report: DiffReport,
  deps: PushDeps,
): Promise<GuardOutcome> {
  const unknown = unknownPaths(report);
  if (unknown.length === 0) {
    return {
      kind: "go",
      shown: "",
      skip: [],
      take: [],
      keep: [],
      partial: false,
    };
  }
  deps.print({ code: 0, stdout: FIRST_SYNC_HEADER, stderr: "" });
  const take: string[] = [];
  const skip: string[] = [];
  const keep: string[] = [];
  const hold: string[] = [];
  let ended = false;
  for (const path of unknown) {
    if (ended) {
      skip.push(path);
      continue;
    }
    const lines = report.lineCounts?.get(path) ?? 0;
    deps.print({
      code: 0,
      stdout: `\n  ${path}  ${lines} line(s) changed\n`,
      stderr: "",
    });
    const choice = await askOneChoice(deps, offerFor(path, deps));
    if (choice === undefined) {
      ended = true;
    }
    if (choice === "r") {
      take.push(path);
    }
    if (choice === "p") {
      keep.push(path);
    }
    if (choice === "h") {
      hold.push(path);
    }
    if (choice !== "s" && choice !== "p") {
      skip.push(path);
    }
  }
  // The last answer ends its line, so the next output starts on its own.
  deps.print({ code: 0, stdout: "\n", stderr: "" });
  return {
    kind: "go",
    shown: "",
    skip,
    take,
    keep,
    hold,
    partial: skip.length > 0,
    nothingToSend: skip.length === unknown.length,
  };
}

/** The `IN` paths of a diff report, in the order it labelled them. */
function inPaths(report: DiffReport): readonly string[] {
  return report.labels
    .filter(({ label }) => label === "IN")
    .map(({ path }) => path);
}

/** Contract "Front door": the `IN` files under their heading and the hint
 * to pull them, or nothing when no file is `IN`. */
function leftAloneText(report: DiffReport): string {
  const lines = groupLines(report, ["IN"]);
  return lines.length === 0 ? "" : writeLines([...lines, LEFT_ALONE_HINT]);
}

/**
 * Contract "Front door", no sync point, `--yes`: the diff runs with the repo's
 * history. An `IN` file is left alone, and every `?` file takes its
 * suggestion: with a work record a `?` file that offers `p` stays in the
 * profile, every other one is sent. A failed diff stops with the
 * could-not-tell line, unless `--force` sends everything.
 */
async function yesFirstSync(
  input: PushInput,
  deps: PushDeps,
): Promise<GuardOutcome> {
  const diff = await deps.runDiff(input.paths, false);
  const report = reportOf(diff);
  if (report === undefined) {
    if (input.force) {
      return {
        kind: "go",
        shown: NO_SYNC_POINT,
        skip: [],
        take: [],
        keep: [],
        partial: false,
      };
    }
    const reason = input.paths.length > 0 ? diff.stdout : "";
    return {
      kind: "stop",
      result: { code: 1, stdout: reason, stderr: stopReason(diff) },
    };
  }
  const left = inPaths(report);
  const profile = deps.recordProfile();
  const keep =
    profile !== undefined && suggestionFor(profile) === "p"
      ? unknownPaths(report).filter((path) => deps.offersKeep(path))
      : [];
  const warning =
    profile !== undefined && keep.length > 0
      ? keptWarning(keep.length, profile.name)
      : NO_SYNC_POINT;
  return {
    kind: "go",
    shown: leftAloneText(report) + warning,
    skip: left,
    take: [],
    keep,
    partial: left.length > 0,
  };
}

/** The diff's labels, when it ran to its end. */
function reportOf(diff: Result): DiffReport | undefined {
  return diff.code === 0 || diff.code === 3 ? diff.diff : undefined;
}

/**
 * Contract "Front door": what the repo changed since the last sync is never
 * sent back to its old version. Without a sync point the diff reads the repo's
 * history: an `IN` file is left alone and each `?` file is asked about, or
 * under `--yes` takes its suggestion.
 */
async function guardPush(
  input: PushInput,
  deps: PushDeps,
): Promise<GuardOutcome> {
  const hasSyncPoint = await deps.hasSyncPoint();
  if (!hasSyncPoint && input.yes) {
    return yesFirstSync(input, deps);
  }
  const diff = await deps.runDiff(input.paths, hasSyncPoint && !input.force);
  const report = reportOf(diff);
  if (report === undefined) {
    if (input.force) {
      // No sync point and no diff: the push sends every file that differs.
      const shown = hasSyncPoint ? "" : NO_SYNC_POINT;
      return {
        kind: "go",
        shown,
        skip: [],
        take: [],
        keep: [],
        partial: true,
      };
    }
    // A picked path that isn't synced fails the diff: its line says so.
    const reason = input.paths.length > 0 ? diff.stdout : "";
    return {
      kind: "stop",
      result: { code: 1, stdout: reason, stderr: stopReason(diff) },
    };
  }
  if (!hasSyncPoint) {
    // An `IN` file needs no question: its lines print before the first one.
    const left = inPaths(report);
    if (left.length > 0) {
      deps.print({ code: 0, stdout: leftAloneText(report), stderr: "" });
    }
    const picked = await pickFirstSync(report, deps);
    if (picked.kind !== "go" || left.length === 0) {
      return picked;
    }
    return { ...picked, skip: [...left, ...picked.skip], partial: true };
  }
  const both = report.labels.filter(({ label }) => label === "BOTH");
  if (both.length > 0 && !input.force) {
    return {
      kind: "stop",
      result: {
        code: 1,
        stdout:
          writeLines(groupLines(report, ["BOTH"])) +
          writeLines(report.conflictLines),
        stderr: bothError(both.length),
      },
    };
  }
  const left = inPaths(report);
  return {
    kind: "go",
    shown: leftAloneText(report),
    skip: left,
    take: [],
    keep: [],
    partial: left.length > 0,
  };
}

/** The changed files the export itself wrote or removed. Any other one was
 * edited, added or ignored before, and isn't the push's to put back. */
function exportedOnly(
  changed: PushedFiles,
  repoPaths: readonly string[] | undefined,
): PushedFiles {
  const written = new Set(repoPaths ?? []);
  // Only the program writes the store's folders, some of it outside the plan.
  const isExported = (path: string): boolean =>
    written.has(path) || /^(machines|profiles)\//.test(path);
  return {
    tracked: changed.tracked.filter(isExported),
    untracked: changed.untracked.filter(isExported),
  };
}

/**
 * Contract "Settings repo": after the export, an older leak-scan check is
 * written over and listed, so it goes with this push and a decline puts it
 * back; a push of named paths sends only those. True when it wrote.
 */
async function refreshedLeakScan(
  only: readonly string[],
  deps: PushDeps,
): Promise<boolean> {
  if (only.length > 0 || !(await deps.refreshLeakScan())) {
    return false;
  }
  deps.print({
    code: 0,
    stdout: LEAK_SCAN_UPDATED_LINE,
    stderr: "",
  });
  return true;
}

/** Contract "Front door": a declined push leaves no trace, unless the push
 * paths had changes before it, or the export also wrote local state
 * (`changed` is then absent). */
async function declined(
  changed: PushedFiles | undefined,
  deps: PushDeps,
): Promise<Result> {
  if (changed === undefined) {
    return { code: 0, stdout: KEPT_IN_REPO, stderr: "" };
  }
  const failed = await deps.restoreFiles(changed);
  return failed === undefined
    ? { code: 0, stdout: NOTHING_SENT, stderr: "" }
    : { code: 1, stdout: KEPT_IN_REPO, stderr: failed };
}

/**
 * Contract "No sync point, interactive", `p`: after the export, each kept file
 * is written on this machine from its layers (`.bak` first), so it gains the
 * shared settings it lacked. The import's lines follow the export's; a failed
 * import stops the push with its code.
 */
async function importKept(
  exported: Result,
  keep: readonly string[],
  deps: PushDeps,
): Promise<Result> {
  if (keep.length === 0) {
    return exported;
  }
  const imported = await deps.runKeptImport(keep);
  return {
    ...exported,
    code: imported.code,
    stdout: exported.stdout + imported.stdout,
    stderr: exported.stderr + imported.stderr,
  };
}

/**
 * Contract "Sync point": a push that ends with `Nothing to send.` left this
 * machine and the repo in agreement, so it records the clone's `HEAD`, unless
 * a file was skipped (`k`, or an `IN` file left alone), paths were picked, the
 * fetch failed, or the clone is dirty or not at `origin/master`. A refused
 * write stops with exit 1; a failed one adds its warning.
 */
async function nothingSent(
  sent: Result,
  agrees: boolean,
  deps: PushDeps,
): Promise<Result> {
  if (!agrees) {
    return sent;
  }
  const head = await deps.cleanHead();
  if (head === undefined) {
    return sent;
  }
  const written = deps.recordSyncPoint(head);
  if (written.refused !== undefined) {
    return { ...sent, code: 1, stderr: `${sent.stderr}${written.refused}\n` };
  }
  return { ...sent, stdout: sent.stdout + written.warning };
}

/** Contract "Front door": the line a push prints after taking origin's
 * commits. */
function tookLine(commits: number): string {
  return `  Took ${commits} commit(s) from origin first; none of them change a file this push sends.\n`;
}

/** The config file: a change to it can change which files this machine
 * syncs. */
const CONFIG_FILE = "sync-config.json";

/** A profile definition or machine record (`profiles/<name>.json`,
 * `machines/<name>.json`): a change to one can change this machine's layers. */
const RECORD_FILE = /^(?:profiles|machines)\/[^/]+\.json$/;

/**
 * Contract "Front door": whether origin's incoming commits spare the files
 * this push compares. They don't when one changes the config, a profile or
 * machine record, or any layer of a file the diff labelled or left out for a
 * missing value.
 */
export function incomingSpares(
  incoming: readonly string[],
  report: DiffReport,
): boolean {
  const compared = new Set(
    [
      ...report.labels.map(({ path }) => path),
      ...report.skipped.map(({ label }) => label),
    ].map(layerEntryFile),
  );
  return incoming.every(
    (path) =>
      path !== CONFIG_FILE &&
      !RECORD_FILE.test(path) &&
      !compared.has(layerEntryFile(path)),
  );
}

/**
 * Fast-forward the clone to `origin/master` when the incoming commits spare
 * every file this push compares; false, with the clone unchanged, when they
 * don't or git can't tell.
 */
async function takeOriginFirst(
  input: PushInput,
  deps: PushDeps,
): Promise<boolean> {
  const incoming = await deps.incomingPaths();
  if (incoming === undefined) {
    return false;
  }
  const report = reportOf(await deps.runDiff(input.paths, false));
  if (report === undefined || !incomingSpares(incoming, report)) {
    return false;
  }
  return deps.fastForward();
}

/**
 * Run `mksync push` end to end, stopping at the export's first failure. The
 * export's output prints before the repo's changes, and the commit's output
 * follows.
 */
export async function executePush(
  input: PushInput,
  deps: PushDeps,
): Promise<Result> {
  const only = input.paths;
  if (!(await deps.cloneReady())) {
    return { code: 1, stdout: "", stderr: CLONE_ERROR };
  }

  const refused = await deps.refusal();
  if (refused !== undefined) {
    return refused;
  }

  // Contract "Front door": a repo behind origin takes origin's commits first
  // when they change none of the files this push sends; otherwise it stops
  // before the export would offer its own pull. A failed fetch skips the check.
  const origin = await deps.originState();
  if (origin.fetchOk && origin.behind > 0) {
    if (!(await takeOriginFirst(input, deps))) {
      return { code: 1, stdout: "", stderr: BEHIND_ORIGIN };
    }
    deps.print({ code: 0, stdout: tookLine(origin.behind), stderr: "" });
  }

  // Taken before the value questions: with the store in the repo folder,
  // saving their answers writes `profiles/` or `machines/`, which the commit
  // sends anyway.
  const cleanBeforeValues = await deps.guardedClean();

  // Contract "Push asks": the guard's diff and the commit's search need every
  // value, so the questions come first. `--yes` asks nothing, and an unknown
  // value stops the push here.
  const stopped = await deps.askValues();
  if (stopped !== undefined) {
    return stopped;
  }

  const guard = await guardPush(input, deps);
  if (guard.kind === "stop") {
    return guard.result;
  }
  if (guard.shown !== "") {
    // The export can ask questions, so the guard's lines go out before them.
    deps.print({ code: 0, stdout: guard.shown, stderr: "" });
  }

  // The commit stages every push path, so a stale `IN` file would be sent.
  if (guard.skip.length > 0 && !cleanBeforeValues) {
    return { code: 1, stdout: "", stderr: IN_BUT_DIRTY };
  }

  // Contract "Front door": the picker's `h` files are held only now, past
  // every check that stops the push, so a stopped push holds nothing.
  for (const path of guard.hold ?? []) {
    await holdHere(path, deps);
  }

  // Contract "Front door": the picker's `r` files are imported before the
  // export, which leaves them out; a failed import stops the push. The picker
  // asks only about `?` files, so each holds this machine's changes (contract
  // "Import", the dropped line).
  if (guard.take.length > 0) {
    const imported = await deps.runImport(guard.take, guard.take);
    if (imported.code !== 0) {
      return imported;
    }
    deps.print(imported);
  }
  // The picker lists its `r` files under `skip` too, since the export leaves
  // them out; only the others were left as they differ.
  const taken = new Set(guard.take);
  const agrees =
    only.length === 0 &&
    origin.fetchOk &&
    guard.skip.every((path) => taken.has(path));
  if (guard.nothingToSend === true) {
    return nothingSent(
      { code: 0, stdout: NOTHING_TO_SEND_IN, stderr: "" },
      agrees,
      deps,
    );
  }

  const stateBefore = deps.stateStamp();
  const putBackProfile = deps.keepProfile();
  const cleanBefore = await deps.pathsClean();
  const ran = await deps.runExport(only, input.yes, guard.skip, guard.keep);
  if (ran.code !== 0) {
    return ran;
  }
  if (ran.stopped) {
    return { code: ran.code, stdout: ran.stdout, stderr: ran.stderr };
  }
  const exported = await importKept(ran, guard.keep, deps);
  if (exported.code !== 0) {
    return exported;
  }
  const refreshed = await refreshedLeakScan(only, deps);

  const status = await deps.statusShort();
  if (!status.ok) {
    return {
      code: 1,
      stdout: exported.stdout,
      stderr: exported.stderr + STATUS_FAILED,
    };
  }
  if (status.stdout.trim() === "") {
    return nothingSent(
      {
        code: 0,
        stdout:
          exported.stdout +
          (guard.skip.length > 0 || guard.keep.length > 0
            ? NOTHING_TO_SEND_IN
            : (exported.keptHere ?? 0) > 0
              ? NOTHING_TO_SEND_KEPT
              : NOTHING_TO_SEND),
        stderr: exported.stderr,
      },
      agrees,
      deps,
    );
  }

  deps.print({
    code: 0,
    stdout: exported.stdout + status.stdout,
    stderr: exported.stderr,
  });
  if (input.yes) {
    return deps.runCommit(only.length > 0 || guard.partial, input.message);
  }
  // Listed before the question: a file made while it waits isn't this push's.
  const listed = cleanBefore ? await deps.changedFiles() : undefined;
  const decline = async (): Promise<Result> => {
    // The new settings' answers are undone first, so the next push asks them
    // again. A record or layer the export moved out of local state is only in
    // the repo folder now, so putting the folder back would lose it.
    const failed = putBackProfile?.();
    if (failed !== undefined) {
      return { code: 1, stdout: KEPT_IN_REPO, stderr: failed };
    }
    const restorable = deps.stateStamp() === stateBefore;
    const changed =
      listed === undefined || !restorable
        ? undefined
        : exportedOnly(listed, [
            ...(exported.repoPaths ?? []),
            ...(refreshed ? [LEAK_SCAN_WORKFLOW] : []),
          ]);
    return declined(changed, deps);
  };
  let accepted: boolean;
  try {
    accepted = await deps.ask(PR_QUESTION, DEFAULT_NO);
  } catch (error) {
    // Contract "No terminal": the repo folder is put back before the stop.
    if (error instanceof NoTerminalStop) {
      await decline();
    }
    throw error;
  }
  if (!accepted) {
    return decline();
  }
  return deps.runCommit(only.length > 0 || guard.partial, input.message);
}
