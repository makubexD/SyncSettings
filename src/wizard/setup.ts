import type { Scan } from "../adapters/scan.ts";
import {
  CLAUDE_CHOICES,
  checkMachineName,
  checkPlace,
  checkProfileName,
  checkValue,
  EXISTING_CHOICES,
  LINKED_FOLDER_CHOICES,
  type LinkedFolderChoice,
  MODE_CHOICES,
} from "../cli/setup-checks.ts";
import type { LinkedFolder } from "../adapters/store.ts";
import { escapeControl, trimAnswer } from "../core/answer.ts";
import {
  isValidLabel,
  LABEL_RULE,
  type Profile,
} from "../core/config/profile.ts";
import type {
  ConfigV2,
  ConfigV2Entry,
  Os,
  SuggestSource,
} from "../core/config/types.ts";
import {
  LINKED_DESTINATION_PREFIX,
  linkedQuestion,
  linkedSuggestionNumber,
} from "../core/machine/linked.ts";
import type { ClaudeMode, MachineRecord } from "../core/machine/record.ts";
import { replaceRecord } from "../core/machine/replace.ts";
import { placeValue, type ValuePlace } from "../core/machine/values.ts";
import { checkAlias, suggestAlias } from "../core/plan/commit.ts";
import { ASK_HEADER, holdsPlaceholder } from "../core/values/hydrate.ts";
import {
  bareKey,
  confirmKind,
  FROM_FLAG,
  replacedBlock,
  sameAsLine,
  showsReplaced,
  willLines,
} from "./setup-review.ts";
import type {
  LinkedAnswer,
  ReviewFacts,
  SetupAnswers,
} from "./setup-review.ts";

/** The fourth answer: what setup does with files already on the machine. */
export type ExistingAction = "backup" | "keep" | "stop";

/** `--mode`'s values. */
export type SetupMode = "push" | "pull-only";

/** One `--value KEY=VALUE`: the placeholder with its `<` `>`, and its value. */
export interface ValueFlag {
  readonly placeholder: string;
  readonly value: string;
}

/** One `--linked-folder PATH=WHERE`: the path as given, and its answer. */
export interface LinkedFolderFlag {
  readonly path: string;
  readonly choice: LinkedFolderChoice;
}

/** One `--value-layer KEY=WHERE`: the placeholder with its `<` `>`, and where
 * its value is kept. */
export interface ValueLayerFlag {
  readonly placeholder: string;
  readonly layer: ValuePlace;
}

/** The setup flags, as `mksync setup` parses them. */
export interface SetupFlags {
  readonly name?: string;
  readonly profile?: string;
  readonly replace?: string;
  readonly claude?: ClaudeMode;
  readonly mode?: SetupMode;
  readonly existing?: ExistingAction;
  /** The public name for push branches; checked before any question. */
  readonly alias?: string;
  /** The label for a new profile (decision 8); checked by the parser. */
  readonly label?: string;
  /** `--value`, in the order given, each placeholder once (the parser checks
   * the value; the flow checks that a rule uses the placeholder). */
  readonly value?: readonly ValueFlag[];
  /** `--linked-folder`, every flag in the order given (the flow matches a
   * path to a found folder, the last flag for a folder winning). */
  readonly linkedFolder?: readonly LinkedFolderFlag[];
  /** `--value-layer`, in the order given, each placeholder once (the flow
   * checks the placeholder against the rules and the value table). */
  readonly valueLayer?: readonly ValueLayerFlag[];
  readonly yes?: boolean;
  readonly bootstrap?: boolean;
  readonly noBootstrap?: boolean;
}

/** The diff's outcome when it ran: success with its counts and the `OUT` and
 * `BOTH` lines it printed, or a failure that couldn't tell which side is newer. */
export type SetupDiff =
  | {
      readonly ok: true;
      readonly inCount: number;
      readonly outCount: number;
      readonly bothCount: number;
      /** The diff's `OUT` and `BOTH` lines, in the order it printed them. */
      readonly blocked: readonly string[];
    }
  | { readonly ok: false };

/** What the import check and the diff already know, computed by the caller
 * before the flow: the check's `UPDATE` count, whether a sync point is
 * recorded, and the diff's outcome when it ran. A `CREATE` never counts. */
export interface SetupDiffer {
  readonly updates: number;
  /** The check's `<n> file(s) would change`, `CREATE` lines included; 0 when
   * it found none. */
  readonly changes: number;
  /** The local paths of the check's `UPDATE` lines, `~/` form, in its order. */
  readonly replaced: readonly string[];
  readonly hasSyncPoint: boolean;
  /** Present when the diff ran (the check found changes and a sync point
   * exists); absent when nothing told it to run. */
  readonly diff?: SetupDiff;
}

/** What the value questions are built from: the answers so far, held in
 * memory, since nothing is written before the confirm. */
export interface SetupValueChoice {
  readonly profile: Profile;
  readonly record: MachineRecord;
  readonly action: ExistingAction;
  readonly mode: SetupMode;
  /** An existing record is taken over: its machine values are asked again. */
  readonly replaced: boolean;
}

/** Where a value in the summary's `Values:` block came from (contract
 * "Summary"): the `suggest` source that answered, a rule's `defaultEnv`
 * (a taken-over record's fresh guess), a typed answer, `--value`, or a
 * taken-over record's value. */
export type ValueSource =
  | SuggestSource
  | "defaultEnv"
  | "typed"
  | typeof FROM_FLAG
  | typeof FROM_FLAG_REPLACING
  | "old machine";

/** A value's guess and the source that gave it. */
export interface ValueGuess {
  readonly value: string;
  readonly source: ValueSource;
}

/** One value question setup asks before the summary. */
export interface SetupValueQuestion {
  /** `fill`: a value the import (or keep's export) would ask, printed after
   * the import's header; `replace`: a taken-over machine value asked again. */
  readonly kind: "fill" | "replace";
  readonly placeholder: string;
  /** The question as printed, its guess in brackets. */
  readonly text: string;
  readonly guess?: ValueGuess;
}

/** The value questions this run's writes would ask, in order. */
export interface SetupValues {
  /** `.user-values.json` placeholders the value table leaves as `ask`, which
   * the `kept on` question places (contract "Values on a machine"). */
  readonly places: readonly string[];
  /** The `replace` questions first, then the `fill` ones. */
  readonly questions: readonly SetupValueQuestion[];
  /** `.user-values.json` placeholders setup copies in: a `--value` for one
   * replaces a saved value. Absent when the file holds none. */
  readonly saved?: readonly string[];
}

/** A value question's answer, saved with the record after the confirm. */
export interface SetupValueAnswer {
  readonly kind: SetupValueQuestion["kind"];
  readonly placeholder: string;
  readonly value: string;
  readonly source: ValueSource;
}

/** Everything the flow reads; it reads nothing else and writes nothing. */
export interface SetupInput {
  readonly scan: Scan;
  readonly config: ConfigV2;
  /** Every profile in the store, retired ones included. */
  readonly profiles: readonly Profile[];
  /** Every record in the store other machines could be taken over from. */
  readonly records: readonly MachineRecord[];
  /** This machine's own record, when it already has one. */
  readonly own?: MachineRecord;
  readonly isPrivate: boolean;
  /** `YYYY-MM-DD`, for a replaced record's history. */
  readonly today: string;
  readonly flags: SetupFlags;
  /** What the import check and the diff already know, for question 4 and the
   * guard block. */
  readonly differ: SetupDiffer;
  /** The Ubuntu bootstrap can run here (an executable `bootstrap/linux.sh` on
   * Ubuntu), so setup asks about it before the summary. */
  readonly bootstrapOffered?: boolean;
  /** The linked folders to ask about, read once through this input: the flow
   * makes no other read and reads nothing by itself. */
  readonly linkedFolders?: (
    profile: Profile,
    record: MachineRecord,
  ) => readonly LinkedFolder[];
  /** Contract "mksync setup", `--linked-folder`: the `~`-form folders a flag
   * may name (found here, answered or not); none when absent. */
  readonly foundLinked?: readonly string[];
  /** The `~` form a flag's path matches a folder by (`linkedFolderKey`
   * against this home); the path as given when absent. */
  readonly linkedKey?: (path: string) => string;
  /** The value questions this run's writes would ask, for the answers so far
   * (contract "Values before the summary"); none when absent. */
  readonly values?: (choice: SetupValueChoice) => Promise<SetupValues>;
}

/** The terminal: text out, one answer line in, `undefined` at end of input. */
export interface SetupIo {
  write(text: string): void;
  readLine(): Promise<string | undefined>;
}

export type SetupOutcome =
  | {
      readonly ok: true;
      readonly record: MachineRecord;
      readonly profile: Profile;
      /** The profile isn't in the store yet and must be written. */
      readonly newProfile: boolean;
      readonly action: ExistingAction;
      /** True when an existing record is taken over, by `--replace` or by
       * choosing the profile the hostname suggests. */
      readonly replaced: boolean;
      /** The bootstrap question was answered `y`, or `--bootstrap` was given. */
      readonly bootstrap: boolean;
      /** The value questions' answers, in question order. */
      readonly values: readonly SetupValueAnswer[];
      /** Where each `.user-values.json` placeholder outside the table goes. */
      readonly places: Readonly<Record<string, ValuePlace>>;
    }
  | { readonly ok: false; readonly message: string; readonly code: 1 | 2 }
  /** The confirm was answered no: nothing is written, exit 0. */
  | {
      readonly ok: false;
      readonly declined: true;
      /** The line printed on stdout: contract "Confirm". */
      readonly stopLine: string;
    };

/** Keep exports first, which a pull-only machine never does. */
const KEEP_PULL_ONLY =
  "ERROR: --existing keep pushes first, so it can't be used with --mode pull-only.";

/** The source for a `--value` that replaces a value already saved. */
const FROM_FLAG_REPLACING = "--value, replaces the saved value";

const PERSONAL = "personal";

const NONE = "none";

/** The profile list pads a name with machines to this width. */
const NAME_COLUMN = 12;

const DIGITS = /^[0-9]+$/;

const CLAUDE_LABELS: Readonly<Record<ClaudeMode, string>> = {
  none: "none",
  claude: "Claude only",
  "claude-deepseek": "Claude plus DeepSeek",
};

const MODE_LABELS: Readonly<Record<SetupMode, string>> = {
  push: "push with a preview",
  "pull-only": "pull only",
};

const Q1 = "1/4 What is this machine for?";
const Q2 = "2/4 Claude here? 1) none  2) Claude only  3) Claude plus DeepSeek";
const Q3 =
  "3/4 Push with a preview, or pull only? 1) push with a preview  2) pull only";
const Q4 =
  "4/4 Files that are already here? 1) back up and replace  2) keep mine, push them first  3) stop";

/** Contract "Bootstrap": the question setup asks before the summary. */
const BOOTSTRAP_QUESTION =
  "  Also restore apps and packages from packages/linux (uses sudo)? [y/N] ";

/** Contract "Confirm": asked after the summary; nothing is written on a no. */
const CONFIRM_QUESTION = "Write the record and apply? [Y/n] ";

/** Contract "Confirm": after `stop` nothing is applied, so the question drops
 * "and apply"; `stop` never makes a guard block. */
const CONFIRM_STOP_QUESTION = "Write the record? [Y/n] ";

/** Contract "Confirm": after a guard block or the replace list the default
 * is no. */
const CONFIRM_GUARDED_QUESTION = "Write the record and apply? [y/N] ";

/** Contract "Confirm": a typed no, or end of input after a guard block. */
const STOPPED_LINE = "Stopped: nothing was written.";

/** Contract "Confirm": end of input where `--yes` would apply. */
const STOPPED_EOF_LINE =
  "Stopped: nothing was written. Run it again with --yes to apply without asking.";

/** The modules a new profile takes for each tool the scan found. */
const TOOL_MODULES: readonly (readonly [string, string])[] = [
  ["gh", "gh"],
  ["code", "vscode"],
  ["claude", "claude"],
  ["tmux", "tmux"],
  ["starship", "starship"],
  ["wezterm", "wezterm"],
  ["htop", "htop"],
  ["rtk", "rtk"],
];

/** A linked folder's `dir` entry sits under its layer's `linked/` folder. */
const LINKED_FOLDER = "linked/";

const LINKED_CHOICES: readonly number[] = [1, 2, 3];

const OS_MODULES: Readonly<Record<Os, readonly string[]>> = {
  linux: ["gnome"],
  windows: ["windows-terminal"],
  macos: [],
};

function stop(message: string, code: 1 | 2): SetupOutcome {
  return { ok: false, message, code };
}

/** Bash's `[Yy]*`: the bootstrap question's yes. */
function isYes(answer: string): boolean {
  return answer.startsWith("y") || answer.startsWith("Y");
}

/** Bash's `[Nn]*`: the confirm's no. */
function isNo(answer: string): boolean {
  return answer.startsWith("n") || answer.startsWith("N");
}

/** Contract "What differs": the line above question 4, or undefined when
 * nothing differs (a count of 0 prints no line). */
function differLine(differ: SetupDiffer): string | undefined {
  if (!differ.hasSyncPoint) {
    return differ.updates === 0
      ? undefined
      : `  ${differ.updates} file(s) differ. No sync is recorded on this machine, so the newer side is unknown.`;
  }
  if (differ.diff === undefined) {
    return undefined;
  }
  if (!differ.diff.ok) {
    return differ.updates === 0
      ? undefined
      : `  ${differ.updates} file(s) differ; could not tell which side is newer.`;
  }
  const count =
    differ.diff.inCount + differ.diff.outCount + differ.diff.bothCount;
  return count === 0
    ? undefined
    : `  ${count} file(s) differ: ${differ.diff.inCount} in, ${differ.diff.outCount} out, ${differ.diff.bothCount} both.`;
}

/** Question 4's suggestion: 2 (keep mine) when a push would overwrite an `OUT`
 * or `BOTH` file, else 1. */
function existingSuggestion(differ: SetupDiffer, mode: SetupMode): number {
  return differ.hasSyncPoint &&
    differ.diff?.ok === true &&
    (differ.diff.outCount > 0 || differ.diff.bothCount > 0) &&
    mode === "push"
    ? 2
    : 1;
}

/** The guard for answer 4, when one applies: `backup` with a sync point and
 * either a failed diff or a diff that printed an `OUT` or `BOTH` line. */
type SetupGuard =
  | {
      readonly kind: "blocked";
      readonly lines: readonly string[];
      readonly count: number;
    }
  | { readonly kind: "failed" };

function guardOf(
  differ: SetupDiffer,
  action: ExistingAction,
): SetupGuard | undefined {
  if (
    action !== "backup" ||
    !differ.hasSyncPoint ||
    differ.diff === undefined
  ) {
    return undefined;
  }
  if (!differ.diff.ok) {
    return { kind: "failed" };
  }
  return differ.diff.blocked.length === 0
    ? undefined
    : {
        kind: "blocked",
        lines: differ.diff.blocked,
        count: differ.diff.blocked.length,
      };
}

/** Contract "Guard block": the blocked diff lines and the count line, or the
 * failed-diff line, each followed by a newline. */
function guardBlockText(guard: SetupGuard): string {
  if (guard.kind === "failed") {
    return "  Could not tell which side is newer; back up and replace may overwrite files changed here (each keeps a .bak).\n";
  }
  const countLine = `  ${guard.count} file(s) changed on this machine since the last sync; back up and replace overwrites them (each keeps a .bak).`;
  return `${[...guard.lines, countLine].join("\n")}\n`;
}

/** Contract "Confirm": `--yes` after a guard block stops with these lines.
 * A pull-only machine can't keep, so its lines don't suggest it. */
function guardRefusalText(guard: SetupGuard, mode: SetupMode): string {
  if (guard.kind === "failed") {
    return "ERROR: could not tell which side is newer; run mksync diff to see why, or run setup without --yes to confirm.";
  }
  const canKeep = mode === "push";
  const next = canKeep
    ? "Run mksync setup --existing keep to push them first, or run it without --yes to confirm."
    : "Run it without --yes to confirm.";
  return `ERROR: ${guard.count} file(s) changed on this machine since the last sync, and setup would overwrite them.\n${next}`;
}

/** The hostname up to its first dot: the name `setup` suggests, since macOS
 * reports `<name>.local` and a name holds no dot. */
function shortHostname(hostname: string): string {
  const dot = hostname.indexOf(".");
  return dot === -1 ? hostname : hostname.slice(0, dot);
}

function renderScan(scan: Scan): string {
  const found =
    scan.tools.found.length === 0 ? NONE : scan.tools.found.join(", ");
  const tools =
    scan.tools.missing.length === 0
      ? found
      : `${found} (not found: ${scan.tools.missing.join(", ")})`;
  return [
    "Scanning this machine...",
    `  OS         ${scan.os}`,
    `  Hostname   ${scan.hostname}`,
    `  Domain     ${scan.domain ?? NONE}`,
    `  Git email  ${scan.gitEmail ?? NONE}`,
    `  Tools      ${tools}`,
    `  Files      ${scan.files.existing} of ${scan.files.total} ${scan.os} entries already exist here`,
    "",
    "",
  ].join("\n");
}

/** The profiles the list offers: `personal`, then every non-retired store profile. */
function listedProfiles(profiles: readonly Profile[]): readonly string[] {
  const names = profiles
    .filter((profile) => !profile.retired && profile.name !== PERSONAL)
    .map((profile) => profile.name);
  return [PERSONAL, ...names];
}

function liveRecords(
  records: readonly MachineRecord[],
): readonly MachineRecord[] {
  return records.filter((record) => !record.retired);
}

/** Contract "Suggestions": the one live record with exactly this hostname, once private. */
function hostnameMatch(input: SetupInput): MachineRecord | undefined {
  if (!input.isPrivate) {
    return undefined;
  }
  const matches = liveRecords(input.records).filter(
    (record) => record.hostname === input.scan.hostname,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function renderProfiles(
  input: SetupInput,
  names: readonly string[],
  match: MachineRecord | undefined,
): string {
  const heading = input.isPrivate
    ? "Profiles in this repo:"
    : "Profiles on this machine:";
  const live = liveRecords(input.records);
  const lines = [heading];
  names.forEach((name, index) => {
    const machines = live
      .filter((record) => record.profile === name)
      .map((record) => record.name);
    // shortcut: the contract shows one machine per profile; several are joined
    // by ", " under "machines", pending the design's Open item.
    const owned =
      machines.length === 0
        ? ""
        : `${name.padEnd(NAME_COLUMN)}${machines.length === 1 ? "machine" : "machines"} ${machines.join(", ")}`;
    const label = input.profiles.find(
      (profile) => profile.name === name,
    )?.label;
    const labelled = label === undefined ? "" : `  (${label})`;
    lines.push(`  ${index + 1}) ${owned === "" ? name : owned}${labelled}`);
  });
  if (match !== undefined) {
    const choice = names.indexOf(match.profile) + 1;
    lines.push(
      `  This looks like ${match.name} (same hostname): choosing ${choice} replaces it.`,
    );
  }
  return `${lines.join("\n")}\n\n`;
}

/** A new profile's modules, in the config's module order. */
function newProfileModules(
  input: SetupInput,
  claude: ClaudeMode,
): readonly string[] {
  const found = new Set(input.scan.tools.found);
  const wanted = new Set(["shell", "git", ...OS_MODULES[input.scan.os]]);
  for (const [tool, module] of TOOL_MODULES) {
    if (found.has(tool)) {
      wanted.add(module);
    }
  }
  if (found.has("claude") && claude === "claude-deepseek") {
    wanted.add("claude-worker");
  }
  return Object.keys(input.config.modules).filter((module) =>
    wanted.has(module),
  );
}

/** The profile guess: its name, the line's reason and whether `--yes` may take it. */
export interface ProfileGuess {
  readonly name: string;
  /** What follows `Guess: ` on the printed line, final period included. */
  readonly reason: string;
  readonly takenByYes: boolean;
}

const WORK_NAME = /^work-?(\d+)$/;

const OS_LABELS: Readonly<Record<Os, string>> = {
  linux: "Linux",
  windows: "Windows",
  macos: "macOS",
};

/**
 * Decision 1 of the smart-first-run plan, contract "The profile guess": from
 * the scan only (never the domain's name). Linux with no domain is `personal`;
 * anything else is a new `work<n>`, one past the largest `work<n>` or
 * `work-<n>` among `knownProfiles` (retired and local ones included).
 */
export function guessProfile(
  scan: Scan,
  knownProfiles: readonly string[],
  visibility: "public" | "private",
): ProfileGuess {
  const hasDomain = scan.domain !== null && scan.domain !== "";
  if (scan.os === "linux" && !hasDomain) {
    return {
      name: PERSONAL,
      reason: "personal (Linux, no domain).",
      takenByYes: false,
    };
  }
  let highest = 0;
  for (const known of knownProfiles) {
    const found = WORK_NAME.exec(known);
    if (found !== null) {
      highest = Math.max(highest, Number(found[1]));
    }
  }
  const name = `work${highest + 1}`;
  const where =
    scan.os === "linux" ? "Linux, joined to a domain" : OS_LABELS[scan.os];
  const isPublic = visibility === "public";
  const note = isPublic
    ? "; other machines' profiles can't be seen while the repo is public, so check the number"
    : ".";
  return {
    name,
    reason: `new profile ${name} (${where})${note}`,
    takenByYes: !isPublic,
  };
}

/**
 * Contract "mksync setup", Answers: writes `prompt` and reads one answer,
 * trimmed, until `check` passes it; a refused answer prints the retry line
 * `check` returns and asks again. `undefined` at end of input, which the
 * caller decides on. Every question that asks again goes through here.
 */
export async function askChecked(
  io: SetupIo,
  prompt: string,
  check: (answer: string) => string | undefined,
): Promise<string | undefined> {
  for (;;) {
    io.write(prompt);
    const line = await io.readLine();
    if (line === undefined) {
      return undefined;
    }
    const answer = trimAnswer(line);
    const retry = check(answer);
    if (retry === undefined) {
      return answer;
    }
    io.write(`${retry}\n`);
  }
}

/** Asks one question until it gets a usable answer, or returns `undefined` at
 * end of input when there is no suggestion. A suggestion is a list number or
 * a new profile's name; an empty answer and end of input take it. */
async function ask<T>(
  io: SetupIo,
  question: string,
  suggestion: number | string | undefined,
  read: (answer: string) => T | undefined,
  retry: string,
): Promise<T | undefined> {
  const prompt =
    suggestion === undefined ? `${question} ` : `${question} [${suggestion}] `;
  const answer = await askChecked(io, prompt, (text) =>
    text === "" || read(text) !== undefined ? undefined : retry,
  );
  if (answer === undefined || answer === "") {
    return suggestion === undefined ? undefined : read(String(suggestion));
  }
  return read(answer);
}

function pick<T>(choices: readonly T[]): (answer: string) => T | undefined {
  return (answer) =>
    DIGITS.test(answer) ? choices[Number(answer) - 1] : undefined;
}

/** A question answered by its flag, by `--yes` with the suggestion, or by the user. */
async function answer<T>(
  io: SetupIo,
  flags: SetupFlags,
  flag: T | undefined,
  choices: readonly T[],
  question: string,
  suggestion: number,
): Promise<T> {
  if (flag !== undefined) {
    return flag;
  }
  const suggested = choices[suggestion - 1] as T;
  if (flags.yes === true) {
    return suggested;
  }
  const value = await ask(
    io,
    question,
    suggestion,
    pick(choices),
    `Pick 1 to ${choices.length}.`,
  );
  return value ?? suggested;
}

function profileNamed(input: SetupInput, name: string): Profile | undefined {
  return input.profiles.find(
    (profile) => profile.name === name && !profile.retired,
  );
}

/** The `dir` entry a linked folder's answer adds to a layer, under a folder
 * name that layer doesn't use yet: a second folder of the same name becomes
 * `<name>-2`, then `<name>-3`. */
function linkedEntry(
  entries: readonly ConfigV2Entry[],
  folder: LinkedFolder,
): ConfigV2Entry {
  const used = new Set(entries.map((entry) => entry.file));
  let name = folder.name;
  for (let index = 2; used.has(`${LINKED_FOLDER}${name}`); index += 1) {
    name = `${folder.name}-${index}`;
  }
  return {
    file: `${LINKED_FOLDER}${name}`,
    module: folder.module,
    merge: "dir",
    localPath: folder.path,
    description: `Linked folder ${folder.path}`,
  };
}

/** The linked-folder question's answer: `--linked-folder`'s when one names
 * the folder, the suggestion under `--yes`, else the user's, ending at end of
 * input on the suggestion. */
async function linkedAnswer(
  io: SetupIo,
  flags: SetupFlags,
  folder: LinkedFolder,
  flagged: LinkedFolderChoice | undefined,
): Promise<number> {
  if (flagged !== undefined) {
    return LINKED_FOLDER_CHOICES.indexOf(flagged) + 1;
  }
  const suggestion = linkedSuggestionNumber(folder.suggestion);
  if (flags.yes === true) {
    return suggestion;
  }
  const value = await ask(
    io,
    linkedQuestion(folder.file, folder.path, folder.count, folder.bytes),
    suggestion,
    pick(LINKED_CHOICES),
    "Pick 1 to 3.",
  );
  return value ?? suggestion;
}

/**
 * The first-run flow of `mksync setup`, per the contract's "mksync setup": the
 * scan block, the profile list, the four questions, the bootstrap question,
 * the value questions, the summary and the confirm. It returns the record and
 * profile to write, the values asked and what to do with existing files; it
 * writes nothing, and asks nothing after the confirm.
 */
export async function runSetup(
  input: SetupInput,
  io: SetupIo,
): Promise<SetupOutcome> {
  const { flags, scan } = input;
  if (flags.name !== undefined && flags.replace !== undefined) {
    return stop("ERROR: --name and --replace can't be used together.", 1);
  }
  if (input.own !== undefined && flags.replace === undefined) {
    return stop(
      `ERROR: this machine is already ${input.own.name}; use --replace to take over another record.`,
      1,
    );
  }
  let replacing: MachineRecord | undefined;
  if (flags.replace !== undefined) {
    replacing = liveRecords(input.records).find(
      (record) => record.name === flags.replace,
    );
    if (replacing === undefined) {
      return stop(
        `ERROR: no machine ${escapeControl(flags.replace)} here; records are shared once the repo is private.`,
        1,
      );
    }
  }
  const name = flags.name ?? shortHostname(scan.hostname);
  if (replacing === undefined && checkMachineName(name) !== undefined) {
    return stop(
      `ERROR: ${escapeControl(name)} isn't a valid machine name; use --name <machine>.`,
      2,
    );
  }
  if (
    flags.profile !== undefined &&
    checkProfileName(flags.profile) !== undefined
  ) {
    return stop(
      `ERROR: ${escapeControl(flags.profile)} isn't a valid profile name; use --profile <name>.`,
      2,
    );
  }
  // Contract "mksync setup", Public name: a typed name is checked as push
  // checks one, before the scan and any question.
  if (flags.alias !== undefined) {
    const checked = checkAlias(flags.alias, { hostname: scan.hostname });
    if ("error" in checked) {
      return stop(checked.error, 2);
    }
  }

  // Contract "mksync setup", `--value`: a placeholder no rule uses is refused
  // before any question. shortcut: only the config's own rules count, not a
  // rule a profile's or record's `entries` add.
  const known = new Set(rulePlaceholders(input.config));
  for (const given of flags.value ?? []) {
    if (!known.has(given.placeholder)) {
      return stop(
        `ERROR: --value ${escapeControl(given.placeholder)}: no rule uses this placeholder`,
        2,
      );
    }
  }

  // Contract "mksync setup", `--value-layer`: checked as `--value`'s key is,
  // then refused for a placeholder the value table already places.
  for (const given of flags.valueLayer ?? []) {
    const shown = escapeControl(given.placeholder);
    if (!known.has(given.placeholder)) {
      return stop(
        `ERROR: --value-layer ${shown}: no rule uses this placeholder`,
        2,
      );
    }
    const place = placeValue(given.placeholder);
    if (place !== "ask") {
      return stop(
        `ERROR: --value-layer ${shown}: the value table keeps it on ${place}`,
        2,
      );
    }
  }

  // Contract "mksync setup", `--linked-folder`: a path naming no linked
  // folder found here is refused before the scan, as `--value`'s key is.
  const found = new Set(input.foundLinked ?? []);
  const linkedKey = input.linkedKey ?? ((path: string): string => path);
  for (const given of flags.linkedFolder ?? []) {
    if (!found.has(linkedKey(given.path))) {
      return stop(
        `ERROR: --linked-folder ${escapeControl(given.path)}: no linked folder here`,
        2,
      );
    }
  }
  // The last flag for a folder wins, whatever its spelling.
  const linkedFlags = new Map(
    (flags.linkedFolder ?? []).map((given) => [
      linkedKey(given.path),
      given.choice,
    ]),
  );

  const names = listedProfiles(input.profiles);
  const decidedProfile = replacing?.profile ?? flags.profile;
  // Contract "Label": `--label` names a new profile, so an existing one stops
  // before any question (`personal` always exists).
  if (decidedProfile !== undefined && flags.label !== undefined) {
    const refused = labelOnExisting(input, decidedProfile);
    if (refused !== undefined) {
      return refused;
    }
  }
  const match =
    replacing === undefined && flags.name === undefined
      ? hostnameMatch(input)
      : undefined;
  io.write(renderScan(scan));
  // Contract "The profile guess": printed only when nothing else decides it.
  const guess =
    decidedProfile === undefined && match === undefined
      ? guessProfile(
          scan,
          input.profiles.map((profile) => profile.name),
          input.isPrivate ? "private" : "public",
        )
      : undefined;
  if (guess !== undefined) {
    io.write(`Guess: ${guess.reason}\n\n`);
  }
  io.write(renderProfiles(input, names, match));

  let asked = false;
  let profileName = decidedProfile;
  if (profileName === undefined) {
    let suggestion: number | string | undefined;
    if (match !== undefined) {
      suggestion = names.indexOf(match.profile) + 1;
    } else if (guess !== undefined) {
      const listed = names.indexOf(guess.name);
      suggestion = listed === -1 ? guess.name : listed + 1;
    }
    const yesTakes = match !== undefined || (guess?.takenByYes ?? false);
    if (flags.yes === true && !yesTakes) {
      return stop("ERROR: missing --profile", 2);
    }
    if (flags.yes === true) {
      profileName =
        typeof suggestion === "number" ? names[suggestion - 1] : suggestion;
    } else {
      asked = true;
      profileName = await ask(
        io,
        Q1,
        suggestion,
        (text) => {
          const chosen = pick(names)(text);
          if (chosen !== undefined) {
            return chosen;
          }
          // A number is always a choice, never a new profile's name.
          return checkProfileName(text) === undefined && !DIGITS.test(text)
            ? text
            : undefined;
        },
        `Pick 1 to ${names.length}, or type a new name using a-z, 0-9 and -.`,
      );
    }
    if (profileName === undefined) {
      return stop("ERROR: missing --profile", 2);
    }
  }
  if (
    replacing === undefined &&
    input.profiles.some(
      (candidate) => candidate.name === profileName && candidate.retired,
    )
  ) {
    if (asked) {
      io.write("\n");
    }
    return stop(
      `ERROR: profile ${profileName} is retired; pick another name.`,
      1,
    );
  }
  if (
    replacing === undefined &&
    match !== undefined &&
    profileName === match.profile
  ) {
    replacing = match;
  }
  const machineName = replacing?.name ?? name;
  if (machineName === profileName) {
    if (asked) {
      io.write("\n");
    }
    return stop(
      `ERROR: machine ${machineName} can't share its profile's name; use --name <machine>.`,
      2,
    );
  }

  if (flags.label !== undefined && decidedProfile === undefined) {
    const refused = labelOnExisting(input, profileName);
    if (refused !== undefined) {
      if (asked) {
        io.write("\n");
      }
      return refused;
    }
  }
  let label = flags.label;
  // Two flags that can't go together stop before the label question asks
  // anything; an answered conflict stops after question 4.
  if (flags.mode === "pull-only" && flags.existing === "keep") {
    return stop(KEEP_PULL_ONLY, 1);
  }
  if (
    flags.yes !== true &&
    flags.label === undefined &&
    replacing === undefined &&
    profileName !== PERSONAL &&
    profileNamed(input, profileName) === undefined
  ) {
    asked = true;
    label = await askLabel(io, profileName);
  }
  let claude = replacing?.claude;
  let mode: SetupMode | undefined =
    replacing === undefined
      ? undefined
      : replacing.pullOnly
        ? "pull-only"
        : "push";
  if (claude === undefined) {
    asked ||= flags.claude === undefined && flags.yes !== true;
    claude = await answer(
      io,
      flags,
      flags.claude,
      CLAUDE_CHOICES,
      Q2,
      scan.tools.found.includes("claude") ? 2 : 1,
    );
  }
  if (mode === undefined) {
    asked ||= flags.mode === undefined && flags.yes !== true;
    mode = await answer(io, flags, flags.mode, MODE_CHOICES, Q3, 1);
  }
  asked ||= flags.existing === undefined && flags.yes !== true;
  // Contract "What differs": one line above question 4, also when a flag
  // answers it; a count of 0 prints nothing.
  const shown = differLine(input.differ);
  if (shown !== undefined) {
    io.write(`${shown}\n`);
  }
  const action = await answer(
    io,
    flags,
    flags.existing,
    EXISTING_CHOICES,
    Q4,
    existingSuggestion(input.differ, mode),
  );
  if (asked) {
    io.write("\n");
  }
  if (mode === "pull-only" && action === "keep") {
    return stop(KEEP_PULL_ONLY, 1);
  }

  // Contract "Bootstrap": asked after question 4 and before the summary, never
  // for the `stop` answer; `--bootstrap` chooses it without asking, and
  // `--no-bootstrap` or `--yes` alone skips it without asking.
  const askBootstrap =
    input.bootstrapOffered === true &&
    action !== "stop" &&
    flags.bootstrap !== true &&
    flags.noBootstrap !== true &&
    flags.yes !== true;
  let bootstrap =
    input.bootstrapOffered === true &&
    flags.bootstrap === true &&
    action !== "stop";
  if (askBootstrap) {
    io.write(BOOTSTRAP_QUESTION);
    const answer = trimAnswer((await io.readLine()) ?? "");
    io.write("\n");
    bootstrap = isYes(answer);
  }

  const existing = profileNamed(input, profileName);
  const profile: Profile = existing ?? {
    name: profileName,
    modules: newProfileModules(input, claude),
    values: {},
    destinations: {},
    retired: false,
    ...(label === undefined ? {} : { label }),
  };
  const built = buildRecord(input, replacing, name, profileName, claude, mode);
  const alias = publicName(input, replacing, profileName, mode);
  const { alias: _kept, ...unnamed } = built;
  const record: MachineRecord =
    alias === undefined ? unnamed : { ...unnamed, alias };

  const profileEntries = [...(profile.entries ?? [])];
  const recordEntries = [...(record.entries ?? [])];
  const destinations = { ...profile.destinations };
  const folders = input.linkedFolders?.(profile, record) ?? [];
  const linked: LinkedAnswer[] = [];
  for (const folder of folders) {
    const choice = await linkedAnswer(
      io,
      flags,
      folder,
      linkedFlags.get(folder.path),
    );
    // The loop below reads anything but 1 or 2 as no, and so does the review.
    linked.push({
      path: folder.path,
      choice: choice === 1 ? 1 : choice === 2 ? 2 : 3,
      suggested: linkedSuggestionNumber(folder.suggestion),
    });
    if (choice === 1) {
      profileEntries.push(linkedEntry(profileEntries, folder));
    } else if (choice === 2) {
      recordEntries.push(linkedEntry(recordEntries, folder));
    } else {
      destinations[`${LINKED_DESTINATION_PREFIX}${folder.path}`] = "no";
    }
  }
  // A question asked ends its line; a flag or `--yes` asks none.
  const linkedAsked = folders.some((folder) => !linkedFlags.has(folder.path));
  if (linkedAsked && flags.yes !== true) {
    io.write("\n");
  }
  const answeredProfile: Profile = {
    ...profile,
    destinations,
    ...(profile.entries !== undefined || profileEntries.length > 0
      ? { entries: profileEntries }
      : {}),
  };
  const answeredRecord: MachineRecord = {
    ...record,
    ...(record.entries !== undefined || recordEntries.length > 0
      ? { entries: recordEntries }
      : {}),
  };

  const toAsk =
    (await input.values?.({
      profile: answeredProfile,
      record: answeredRecord,
      action,
      mode,
      replaced: replacing !== undefined,
    })) ?? NO_VALUES;
  const valued = await askValues(
    io,
    flags,
    new Set([
      ...Object.keys(answeredProfile.values),
      ...Object.keys(answeredRecord.values),
      ...(toAsk.saved ?? []),
    ]),
    toAsk,
  );
  if (!valued.ok) {
    return valued.stop;
  }
  const { answers: valueAnswers, places } = valued;

  const bootstrapOffered = input.bootstrapOffered === true && action !== "stop";
  const answers: SetupAnswers = {
    profile: profileName,
    // `Same as:` repeats a label only for the profile this run creates.
    ...(existing === undefined && label !== undefined ? { label } : {}),
    machine: {
      flag: replacing === undefined ? "name" : "replace",
      name: record.name,
    },
    claude,
    mode,
    existing: action,
    ...(alias === undefined ? {} : { alias }),
    bootstrap: !bootstrapOffered ? "not offered" : bootstrap ? "yes" : "no",
    linked,
    // In question order: `places` holds a flag's answer before an asked one.
    layers: toAsk.places.flatMap((placeholder) => {
      const layer = Object.hasOwn(places, placeholder)
        ? places[placeholder]
        : undefined;
      return layer === undefined ? [] : [{ placeholder, layer }];
    }),
    values: valueAnswers,
  };
  const aliasLine = alias === undefined ? "" : `Public name: ${alias}\n`;
  const shownLabel = profile.label;
  const labelShown = shownLabel === undefined ? "" : ` (${shownLabel})`;
  io.write(
    `Machine ${record.name}: profile ${profileName}${labelShown}, ${CLAUDE_LABELS[claude]}, ${MODE_LABELS[mode]}.\n` +
      willLines(answers, input.differ) +
      aliasLine +
      valuesBlock(valueAnswers) +
      sameAsLine(answers, scan.os),
  );
  // Contract "Guard block": after `Same as:`, the diff lines and the count when
  // answer 4 is `backup` with a sync point and an `OUT` or `BOTH` file (or a
  // failed diff). It turns the confirm's default into no.
  const guard = guardOf(input.differ, action);
  if (guard !== undefined) {
    io.write(guardBlockText(guard));
  }
  // Contract "Replace list": with no sync point, `backup` lists the files the
  // import replaces, also under `--yes`, and the default turns into no.
  const facts: ReviewFacts = {
    hasSyncPoint: input.differ.hasSyncPoint,
    replaced: input.differ.replaced,
    guarded: guard !== undefined,
  };
  if (showsReplaced(answers, facts)) {
    io.write(replacedBlock(facts.replaced));
  }
  // Contract "Confirm": `--yes` answers yes without printing it, also after the
  // replace list, except after a guard block, where it stops before anything
  // is written. An empty answer is yes for `[Y/n]` and no for `[y/N]`. End of
  // input is no at either: with no terminal (Claude Code's `!`, a closed pipe)
  // nobody answered, so nothing is written, and the line says how to go ahead
  // unless a guard block made `--yes` refuse.
  if (flags.yes === true) {
    if (guard !== undefined) {
      return stop(guardRefusalText(guard, mode), 1);
    }
  } else {
    const kind = confirmKind(answers, facts);
    const question =
      kind === "y/N"
        ? CONFIRM_GUARDED_QUESTION
        : action === "stop"
          ? CONFIRM_STOP_QUESTION
          : CONFIRM_QUESTION;
    io.write(question);
    const line = await io.readLine();
    if (line === undefined) {
      return {
        ok: false,
        declined: true,
        stopLine: guard === undefined ? STOPPED_EOF_LINE : STOPPED_LINE,
      };
    }
    const answer = trimAnswer(line);
    if (kind === "Y/n" ? isNo(answer) : !isYes(answer)) {
      return { ok: false, declined: true, stopLine: STOPPED_LINE };
    }
  }
  return {
    ok: true,
    record: answeredRecord,
    profile: answeredProfile,
    newProfile: existing === undefined,
    action,
    replaced: replacing !== undefined,
    bootstrap,
    values: valueAnswers,
    places,
  };
}

/** No value question: a flow given no `values` reader asks none. */
const NO_VALUES: SetupValues = { places: [], questions: [] };

/** Contract "Values on a machine": the question that places a
 * `.user-values.json` placeholder the value table doesn't name. */
function placeQuestion(placeholder: string): string {
  return `${placeholder}: kept on 1) this profile 2) this machine [1] `;
}

/** Contract "Values on a machine": a "kept on" answer other than 1 or 2. */
const PLACE_RETRY = "Pick 1 or 2.";

/** Contract "mksync setup", Answers: the retry line for a typed value the
 * `--value` check refuses; `undefined` for one it takes. */
function valueRetry(answer: string): string | undefined {
  const reason = checkValue(answer);
  return reason === undefined
    ? undefined
    : `  That value ${reason}; type it again.`;
}

/** What the value questions gave: the answers and places, or the stop. */
type AskedValues =
  | {
      readonly ok: true;
      readonly answers: readonly SetupValueAnswer[];
      readonly places: Readonly<Record<string, ValuePlace>>;
    }
  | { readonly ok: false; readonly stop: SetupOutcome };

/**
 * Contract "mksync setup", Values before the summary, Answers, `--value`,
 * `--value-layer`, `--yes`: a question whose placeholder `--value` or
 * `--value-layer` names isn't asked. The
 * `kept on` questions come first, then each value question, the import's
 * header before the first `fill` one asked. An empty answer takes the guess in
 * brackets and a typed answer wins. End of input, an empty answer with no
 * guess, or an answer holding placeholder text stops with
 * `ERROR: missing value for <KEY>`, exit 1: end of input never takes a guess.
 * `--yes` asks nothing, takes every guess and each place's `1`, and stops on a
 * value with no guess, exit 2. A `--value` no question asks is saved too, and
 * its source says when it replaces a value already saved (`saved`).
 */
async function askValues(
  io: SetupIo,
  flags: SetupFlags,
  saved: ReadonlySet<string>,
  values: SetupValues,
): Promise<AskedValues> {
  const places: Record<string, ValuePlace> = {};
  // `--value-layer` answers a `kept on` question, also under `--yes`; a flag
  // for a placeholder no question places answers nothing.
  const layers = new Map(
    (flags.valueLayer ?? []).map((flag) => [flag.placeholder, flag.layer]),
  );
  for (const placeholder of values.places) {
    const layer = layers.get(placeholder);
    if (layer !== undefined) {
      places[placeholder] = layer;
    }
  }
  const answers: SetupValueAnswer[] = [];
  const given = new Map(
    (flags.value ?? []).map((flag) => [flag.placeholder, flag.value]),
  );
  const fromFlag = (
    question: SetupValueQuestion,
  ): SetupValueAnswer | undefined => {
    const value = given.get(question.placeholder);
    return value === undefined
      ? undefined
      : {
          kind: question.kind,
          placeholder: question.placeholder,
          value,
          source: question.kind === "replace" ? FROM_FLAG_REPLACING : FROM_FLAG,
        };
  };
  // A `--value` no question asks: saved too, marked when it replaces one.
  const unasked = (): SetupValueAnswer[] =>
    [...given]
      .filter(
        ([placeholder]) =>
          !values.questions.some(
            (question) => question.placeholder === placeholder,
          ),
      )
      .map(([placeholder, value]) => ({
        kind: "fill",
        placeholder,
        value,
        source: saved.has(placeholder) ? FROM_FLAG_REPLACING : FROM_FLAG,
      }));
  if (flags.yes === true) {
    for (const question of values.questions) {
      const flagged = fromFlag(question);
      if (flagged !== undefined) {
        answers.push(flagged);
        continue;
      }
      if (question.guess === undefined) {
        const key = bareKey(question.placeholder);
        return {
          ok: false,
          stop: stop(
            `ERROR: missing value for ${question.placeholder}; pass --value ${key}=<value>`,
            2,
          ),
        };
      }
      answers.push({
        kind: question.kind,
        placeholder: question.placeholder,
        ...question.guess,
      });
    }
    return { ok: true, answers: [...answers, ...unasked()], places };
  }
  let anyAsked = false;
  for (const placeholder of values.places) {
    if (layers.has(placeholder)) {
      continue;
    }
    anyAsked = true;
    const answer = await askChecked(io, placeQuestion(placeholder), (text) =>
      checkPlace(text) === undefined ? undefined : PLACE_RETRY,
    );
    places[placeholder] = answer === "2" ? "machine" : "profile";
  }
  let headed = false;
  for (const question of values.questions) {
    const flagged = fromFlag(question);
    if (flagged !== undefined) {
      answers.push(flagged);
      continue;
    }
    anyAsked = true;
    if (question.kind === "fill" && !headed) {
      io.write(ASK_HEADER);
      headed = true;
    }
    // A typed value is checked as `--value` is and asked again; an empty
    // answer takes the guess, and end of input stops below.
    const typed = await askChecked(io, question.text, valueRetry);
    const answer: ValueGuess | undefined =
      typed === undefined
        ? undefined
        : typed !== ""
          ? { value: typed, source: "typed" }
          : question.guess;
    if (answer === undefined || holdsPlaceholder(answer.value)) {
      io.write("\n");
      return {
        ok: false,
        stop: stop(`ERROR: missing value for ${question.placeholder}`, 1),
      };
    }
    answers.push({
      kind: question.kind,
      placeholder: question.placeholder,
      ...answer,
    });
  }
  if (anyAsked) {
    io.write("\n");
  }
  return { ok: true, answers: [...answers, ...unasked()], places };
}

/** Contract "Summary": the `Values:` block, one line per value asked, with
 * its source; empty when no value was asked. */
function valuesBlock(answers: readonly SetupValueAnswer[]): string {
  if (answers.length === 0) {
    return "";
  }
  const lines = answers.map(
    (answer) => `  ${answer.placeholder} = ${answer.value} (${answer.source})`,
  );
  return `Values:\n${lines.join("\n")}\n`;
}

/** The placeholders the config's sanitize rules name. */
function rulePlaceholders(config: ConfigV2): readonly string[] {
  return config.entries.flatMap((entry) =>
    (entry.sanitize ?? []).map((rule) => rule.placeholder),
  );
}

/** Contract "Label": `--label` with a profile that already exists is refused. */
function labelOnExisting(
  input: SetupInput,
  profile: string,
): SetupOutcome | undefined {
  if (profile !== PERSONAL && profileNamed(input, profile) === undefined) {
    return undefined;
  }
  return stop(
    `ERROR: --label names a new profile; ${escapeControl(profile)} already exists`,
    2,
  );
}

/** Contract "Label": asked after question 1 for a new profile; an empty
 * answer or end of input leaves none, a bad answer is asked again. */
async function askLabel(
  io: SetupIo,
  profile: string,
): Promise<string | undefined> {
  for (;;) {
    io.write(` Label for ${profile}, to find it in lists (optional): `);
    const line = await io.readLine();
    const text = line === undefined ? "" : trimAnswer(line);
    if (text === "") {
      return undefined;
    }
    if (isValidLabel(text)) {
      return text;
    }
    io.write(`Use ${LABEL_RULE}.\n`);
  }
}

/**
 * Contract "mksync setup", Public name: `--alias`, else a replaced record's
 * alias (pull-only included, so a later switch to push keeps its branch
 * prefix), else the `<profile>-<os>` guess push makes; none for a new
 * pull-only machine (unless `--alias` names one) or a guess the check refuses.
 */
function publicName(
  input: SetupInput,
  replacing: MachineRecord | undefined,
  profile: string,
  mode: SetupMode,
): string | undefined {
  if (input.flags.alias !== undefined) {
    return input.flags.alias;
  }
  if (replacing?.alias !== undefined) {
    return replacing.alias;
  }
  if (mode === "pull-only") {
    return undefined;
  }
  return suggestAlias(profile, input.scan.os, input.scan.hostname);
}

function buildRecord(
  input: SetupInput,
  replacing: MachineRecord | undefined,
  name: string,
  profile: string,
  claude: ClaudeMode,
  mode: SetupMode,
): MachineRecord {
  const { scan } = input;
  if (replacing === undefined) {
    return {
      name,
      profile,
      os: scan.os,
      hostname: scan.hostname,
      domain: scan.domain,
      claude,
      pullOnly: mode === "pull-only",
      modules: { add: [], remove: [] },
      values: {},
      replaced: [],
      retired: false,
    };
  }
  return replaceRecord(replacing, scan, input.today);
}
