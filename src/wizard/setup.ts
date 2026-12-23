import type { Scan } from "../adapters/scan.ts";
import {
  checkMachineName,
  checkPlace,
  checkProfileName,
  checkValue,
  LINKED_FOLDER_CHOICES,
  type LinkedFolderChoice,
} from "../cli/setup-checks.ts";
import type { LinkedFolder } from "../adapters/store.ts";
import { escapeControl, trimAnswer } from "../core/answer.ts";
import type { Profile } from "../core/config/profile.ts";
import { defaultReach } from "../core/config/profile.ts";
import type { Reach } from "../core/config/profile.ts";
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
import { moduleAllowsProfile } from "../core/machine/scope.ts";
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
  ConfirmKind,
  RepoReview,
  ReviewFacts,
  SetupAnswers,
} from "./setup-review.ts";
import { changeAnswer, runSteps } from "./engine.ts";
import type { AskedStep, StepsResult } from "./engine.ts";
import { plainPrompter } from "./prompter-plain.ts";
import {
  changeList,
  heading,
  reviewMenu,
  terminalPrompter,
} from "./prompter-terminal.ts";
import type { TerminalStyle } from "./prompter-terminal.ts";
import {
  afterProfile,
  claudeOf,
  FROM_FLAG_REPLACING,
  NO_ANSWERS,
  NO_VALUES,
  setupSteps,
  isYes,
  labelOnExisting,
  modeOf,
  PERSONAL,
  pick,
  profileNamed,
  replacingOf,
  stop,
} from "./setup-steps.ts";
import type { FlowAnswers, SetupContext } from "./setup-steps.ts";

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
  /** Contract "Settings repo": make a new private repo by this name. */
  readonly createRepo?: string;
  /** Contract "Settings repo": clone this `owner/name`. */
  readonly cloneRepo?: string;
  /** Contract "Settings repo": where the repo goes, as given. */
  readonly repoFolder?: string;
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
  /** A new profile's reach (contract "Profile reach"); checked by the
   * parser. */
  readonly reach?: Reach;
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

/** The diff's outcome when it ran: success with its counts and the `OUT`,
 * `BOTH` and `?` lines it printed, or a failure that couldn't tell which side
 * is newer. */
export type SetupDiff =
  | {
      readonly ok: true;
      readonly inCount: number;
      readonly outCount: number;
      readonly bothCount: number;
      /** The `?` lines: no sync point, and no repo version has the file. */
      readonly unknownCount: number;
      /** The diff's `OUT`, `BOTH` and `?` lines, in the order it printed them. */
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
  /** Present when the diff ran (the check found changes; without a sync
   * point it reads the repo's history); absent when nothing told it to run. */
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
  /** Contract "Settings repo", the owner's GitHub login: the owner the `login`
   * run step signs git in as, which the summary lists; none, no step. */
  readonly loginOwner?: string;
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
  /** Decided 11: `terminal` when stdin and stdout are both terminals, for
   * the terminal adapter and the review menu; plain when absent. */
  readonly prompter?: "plain" | "terminal";
  /** The terminal adapter's colour and symbols; all off when absent. */
  readonly terminalStyle?: TerminalStyle;
  /** Contract "Settings repo": the repo this run makes or clones first, for
   * the review's lines; none when the machine already has one. */
  readonly repo?: RepoReview;
}

/** The terminal: text out, one answer line in, `undefined` at end of input. */
export interface SetupIo {
  write(text: string): void;
  readLine(): Promise<string | undefined>;
  /** Aborted by Ctrl-C (contract "Cancel and interrupt"); a waiting
   * `readLine` then gives `undefined`. None when Ctrl-C can't be caught. */
  readonly signal?: AbortSignal;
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
    }
  /** Ctrl-C at a question or the confirm: nothing is written, exit 130. */
  | { readonly ok: false; readonly cancelled: true };

const NONE = "none";

const CANCELLED = { ok: false, cancelled: true } as const;

/** The terminal adapter's section headings (docs/plan-friendly-3.md step 13). */
const CHECKING_SECTION = "Checking this machine";
const REVIEW_SECTION = "Review";
/** Decided 4: Back or Change an answer with every answer from a flag. */
const NOTHING_TO_CHANGE =
  "Every answer came from a flag; nothing to change here.";
/** The terminal adapter with no colour and ASCII symbols. */
const NO_STYLE: TerminalStyle = { colour: false, unicode: false };

/** The profile list pads a name with machines to this width. */
const NAME_COLUMN = 12;

const CLAUDE_LABELS: Readonly<Record<ClaudeMode, string>> = {
  none: "none",
  claude: "Claude only",
  "claude-deepseek": "Claude plus DeepSeek",
};

const MODE_LABELS: Readonly<Record<SetupMode, string>> = {
  push: "push with a preview",
  "pull-only": "pull only",
};

/** Contract "Confirm": asked after the summary; nothing is written on a no. */
const CONFIRM_QUESTION = "Save these choices and copy the settings? [Y/n] ";

/** Contract "Confirm": after `stop` nothing is applied, so the question drops
 * "and apply"; `stop` never makes a guard block. */
const CONFIRM_STOP_QUESTION = "Save these choices? [Y/n] ";

/** Contract "Confirm": after a guard block or the replace list the default
 * is no. */
const CONFIRM_STOP_GUARDED_QUESTION = "Save these choices? [y/N] ";

const CONFIRM_GUARDED_QUESTION =
  "Save these choices and copy the settings? [y/N] ";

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

const OS_MODULES: Readonly<Record<Os, readonly string[]>> = {
  linux: ["gnome"],
  windows: ["windows-terminal"],
  macos: [],
};

/** Bash's `[Nn]*`: the confirm's no. */
function isNo(answer: string): boolean {
  return answer.startsWith("n") || answer.startsWith("N");
}

/** The guard for answer 4, when one applies: `backup` with a diff that
 * printed an `OUT`, `BOTH` or `?` line, or one that failed while an existing
 * file would change. */
type SetupGuard =
  | {
      readonly kind: "blocked";
      readonly lines: readonly string[];
      readonly count: number;
      /** No sync point: the lines are `?`, files no repo version has. */
      readonly noSyncPoint: boolean;
    }
  | { readonly kind: "failed" };

/** Contract "Guard block". */
function guardOf(
  differ: SetupDiffer,
  action: ExistingAction,
): SetupGuard | undefined {
  if (action !== "backup" || differ.diff === undefined) {
    return undefined;
  }
  if (!differ.diff.ok) {
    // Only an existing file can lose this machine's changes.
    return differ.updates > 0 ? { kind: "failed" } : undefined;
  }
  return differ.diff.blocked.length === 0
    ? undefined
    : {
        kind: "blocked",
        lines: differ.diff.blocked,
        count: differ.diff.blocked.length,
        noSyncPoint: !differ.hasSyncPoint,
      };
}

/** Contract "Guard block": why the guarded files would lose something. */
function guardReason(guard: { readonly noSyncPoint: boolean }): string {
  return guard.noSyncPoint
    ? "hold changes no repo version has"
    : "changed on this machine since the last sync";
}

/** Contract "Guard block": the blocked diff lines and the count line, or the
 * failed-diff line, each followed by a newline. */
function guardBlockText(guard: SetupGuard): string {
  if (guard.kind === "failed") {
    return "  Could not tell which side is newer; back up and replace may overwrite files changed here (each keeps a .bak).\n";
  }
  const countLine = `  ${guard.count} file(s) ${guardReason(guard)}; back up and replace overwrites them (each keeps a .bak).`;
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
  return `ERROR: ${guard.count} file(s) ${guardReason(guard)}, and setup would overwrite them.\n${next}`;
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

/** A new profile's modules, in the config's module order, leaving out each
 * module whose `profiles` doesn't name it (contract "A new profile"). */
function newProfileModules(
  input: SetupInput,
  claude: ClaudeMode,
  profileName: string,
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
  return Object.keys(input.config.modules).filter(
    (module) =>
      wanted.has(module) &&
      moduleAllowsProfile(input.config, module, profileName),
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
  const style: TerminalStyle | undefined =
    input.prompter === "terminal"
      ? (input.terminalStyle ?? NO_STYLE)
      : undefined;
  if (style !== undefined) {
    io.write(heading(style, CHECKING_SECTION));
  }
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

  // The linked folders and value questions are read once per set of answers
  // they depend on, however often the engine works the table out again.
  const foldersRead = new Map<string, readonly LinkedFolder[]>();
  const valuesRead = new Map<string, Promise<SetupValues>>();
  const context: SetupContext = {
    input,
    names,
    ...(match === undefined ? {} : { match }),
    ...(guess === undefined ? {} : { guess }),
    ...(replacing === undefined ? {} : { replacing }),
    name,
    linkedFlags,
    folders: (state) => {
      const first = resolveFirst(context, state);
      if (first === undefined) {
        return [];
      }
      const key = firstKey(state);
      const known = foldersRead.get(key);
      if (known !== undefined) {
        return known;
      }
      const read = input.linkedFolders?.(first.profile, first.record) ?? [];
      foldersRead.set(key, read);
      return read;
    },
    valueQuestions: (state) => {
      const first = resolveFirst(context, state);
      if (first === undefined || input.values === undefined) {
        return Promise.resolve(NO_VALUES);
      }
      const key = `${firstKey(state)}\u0000${JSON.stringify(state.linked)}`;
      const known = valuesRead.get(key);
      if (known !== undefined) {
        return known;
      }
      const linkedOn = withLinked(first, context.folders?.(state) ?? [], state);
      const read = input.values({
        profile: linkedOn.profile,
        record: linkedOn.record,
        action: first.action,
        mode: first.mode,
        replaced: first.replacing !== undefined,
      });
      valuesRead.set(key, read);
      return read;
    },
  };
  const initial: FlowAnswers = {
    ...NO_ANSWERS,
    ...(decidedProfile === undefined ? {} : { profile: decidedProfile }),
    ...(flags.label === undefined ? {} : { label: flags.label }),
    ...(flags.reach === undefined ? {} : { reach: flags.reach }),
  };
  // Contract "mksync setup": a decided profile is checked before any
  // question; an asked one is checked by its row.
  if (decidedProfile !== undefined) {
    const checked = afterProfile(context, initial, decidedProfile);
    if ("stop" in checked) {
      return checked.stop;
    }
  }
  const table = setupSteps(context);
  const prompter =
    style === undefined ? plainPrompter(io) : terminalPrompter(io, style);
  // Contract "Review and run": the summary is printed for the answers so far,
  // then the confirm (plain) or the review menu (terminal); Back and Change an
  // answer walk the table again and print the review again.
  const review = async (
    answered: FlowAnswers,
  ): Promise<{
    readonly ok: Extract<SetupOutcome, { ok: true }>;
    readonly guard: SetupGuard | undefined;
    readonly kind: ConfirmKind;
    readonly guardedDefault: boolean;
    readonly mode: SetupMode;
  }> => {
    const first = resolveFirst(context, answered);
    if (first === undefined) {
      throw new Error("setup's steps ended without answers 1 to 4");
    }
    const {
      profileName,
      label,
      claude,
      mode,
      action,
      existing,
      profile,
      record,
      alias,
    } = first;
    const replacing = first.replacing;
    const bootstrap = answered.bootstrap;
    const folders = context.folders?.(answered) ?? [];
    const linkedOn = withLinked(first, folders, answered);
    const answeredProfile = linkedOn.profile;
    const answeredRecord = linkedOn.record;
    const linked = linkedOn.answers;
    const toAsk = (await context.valueQuestions?.(answered)) ?? NO_VALUES;
    const saved = new Set([
      ...Object.keys(answeredProfile.values),
      ...Object.keys(answeredRecord.values),
      ...(toAsk.saved ?? []),
    ]);
    const valueAnswers = [
      ...answered.values,
      ...unaskedValues(flags, toAsk, saved),
    ];
    const places = answered.places;

    const bootstrapOffered =
      input.bootstrapOffered === true && action !== "stop";
    const answers: SetupAnswers = {
      profile: profileName,
      // `Same as:` repeats a label only for the profile this run creates.
      ...(existing === undefined && label !== undefined ? { label } : {}),
      // And the reach of the profile this run creates, asked or flagged.
      ...(existing === undefined ? { reach: profile.reach } : {}),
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
      ...(input.repo === undefined ? {} : { repo: input.repo }),
      ...(input.loginOwner === undefined ? {} : { loginOwner: input.loginOwner }),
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
    // Contract "Replace list": with no sync point, `backup` lists the files the
    // import replaces, also under `--yes`, and the default turns into no.
    const guard = guardOf(input.differ, action);
    const facts: ReviewFacts = {
      hasSyncPoint: input.differ.hasSyncPoint,
      replaced: input.differ.replaced,
      guarded: guard !== undefined,
      newRepo: input.repo !== undefined,
    };
    if (showsReplaced(answers, facts)) {
      io.write(replacedBlock(facts.replaced));
    }
    // Contract "Guard block": after `Same as:` and the replace list, the diff
    // lines and the count when answer 4 is `backup` and the diff found this
    // machine's changes (or failed). It turns the confirm's default into no.
    if (guard !== undefined) {
      io.write(guardBlockText(guard));
    }
    return {
      ok: {
        ok: true,
        record: answeredRecord,
        profile: answeredProfile,
        newProfile: existing === undefined,
        action,
        replaced: replacing !== undefined,
        bootstrap,
        values: valueAnswers,
        places,
      },
      guard,
      kind: confirmKind(answers, facts),
      guardedDefault:
        guard !== undefined ||
        input.repo !== undefined ||
        showsReplaced(answers, facts),
      mode,
    };
  };

  // A function, so a check after an `await` reads the signal again.
  const cancelled = (): boolean => io.signal?.aborted === true;
  // Contract "Confirm": `--yes` answers yes without printing it, also after the
  // replace list, except after a guard block, where it stops before anything
  // is written. An empty answer is yes for `[Y/n]` and no for `[y/N]`. End of
  // input is no at either: with no terminal (Claude Code's `!`, a closed pipe)
  // nobody answered, so nothing is written, and the line says how to go ahead
  // unless a guard block made `--yes` refuse.
  const plainConfirm = async (
    shown: Awaited<ReturnType<typeof review>>,
  ): Promise<SetupOutcome> => {
    const { guard, kind, mode } = shown;
    const { action } = shown.ok;
    // Ctrl-C while the table or a value's sources ran: `--yes` asks nothing,
    // so this is the first place that sees it, before anything is written.
    if (cancelled()) {
      return CANCELLED;
    }
    if (flags.yes === true) {
      return guard === undefined
        ? shown.ok
        : stop(guardRefusalText(guard, mode), 1);
    }
    const question =
      action === "stop"
        ? kind === "y/N"
          ? CONFIRM_STOP_GUARDED_QUESTION
          : CONFIRM_STOP_QUESTION
        : kind === "y/N"
          ? CONFIRM_GUARDED_QUESTION
          : CONFIRM_QUESTION;
    io.write(question);
    const line = await io.readLine();
    if (cancelled()) {
      return CANCELLED;
    }
    if (line === undefined) {
      return {
        ok: false,
        declined: true,
        stopLine: guard === undefined ? STOPPED_EOF_LINE : STOPPED_LINE,
      };
    }
    const answer = trimAnswer(line);
    return (kind === "Y/n" ? isNo(answer) : !isYes(answer))
      ? { ok: false, declined: true, stopLine: STOPPED_LINE }
      : shown.ok;
  };

  let steps: StepsResult<FlowAnswers, SetupOutcome> = await runSteps(
    table,
    initial,
    prompter,
    io.signal,
  );
  for (;;) {
    if (steps.kind === "stop") {
      return steps.stop;
    }
    if (steps.kind === "cancel") {
      return CANCELLED;
    }
    if (style !== undefined && flags.yes !== true) {
      io.write(heading(style, REVIEW_SECTION));
    }
    const shown = await review(steps.state);
    const { guard } = shown;
    if (style === undefined || flags.yes === true) {
      return plainConfirm(shown);
    }
    const choice = await reviewMenu(io, style, shown.guardedDefault);
    if (cancelled()) {
      return CANCELLED;
    }
    if (choice === "run") {
      return shown.ok;
    }
    if (choice === "dont-run") {
      return { ok: false, declined: true, stopLine: STOPPED_LINE };
    }
    if (choice === "end") {
      return {
        ok: false,
        declined: true,
        stopLine: guard === undefined ? STOPPED_EOF_LINE : STOPPED_LINE,
      };
    }
    // Decided 4: with every answer from a flag there is nothing to go back to.
    const last = steps.asked[steps.asked.length - 1];
    if (last === undefined) {
      io.write(`${NOTHING_TO_CHANGE}\n`);
      continue;
    }
    const picked =
      choice === "back" ? last.id : await pickChange(io, style, steps.asked);
    if (picked === "end") {
      return cancelled()
        ? CANCELLED
        : { ok: false, declined: true, stopLine: STOPPED_LINE };
    }
    if (picked !== undefined) {
      steps = await changeAnswer(table, steps, picked, prompter, io.signal);
    }
  }
}

/** Change an answer's pick: the asked step's id, `undefined` to show the
 * review again, or `end` at end of input. */
async function pickChange(
  io: SetupIo,
  style: TerminalStyle,
  asked: readonly AskedStep<FlowAnswers>[],
): Promise<string | undefined | "end"> {
  const at = await changeList(io, style, asked);
  return at === undefined || at === "end" ? at : asked[at]?.id;
}

/** Answers 1 to 4 resolved, with the profile and record they build before
 * any linked folder is added. */
interface ResolvedFirst {
  readonly profileName: string;
  readonly label?: string;
  readonly claude: ClaudeMode;
  readonly mode: SetupMode;
  readonly action: ExistingAction;
  readonly replacing?: MachineRecord;
  /** The store's profile, when this one already exists. */
  readonly existing?: Profile;
  readonly profile: Profile;
  readonly record: MachineRecord;
  readonly alias?: string;
}

/** The profile and record answers 1 to 4 build; `undefined` until all four
 * are in. */
function resolveFirst(
  ctx: SetupContext,
  state: FlowAnswers,
): ResolvedFirst | undefined {
  const profileName = state.profile;
  const claude = claudeOf(ctx, state);
  const mode = modeOf(ctx, state);
  const action = state.action;
  if (
    profileName === undefined ||
    claude === undefined ||
    mode === undefined ||
    action === undefined
  ) {
    return undefined;
  }
  const { input } = ctx;
  const replacing = replacingOf(ctx, profileName);
  const existing = profileNamed(input, profileName);
  const label = state.label;
  const profile: Profile = existing ?? {
    name: profileName,
    modules: newProfileModules(input, claude, profileName),
    values: {},
    destinations: {},
    reach: state.reach ?? defaultReach(profileName),
    retired: false,
    ...(label === undefined ? {} : { label }),
  };
  const built = buildRecord(
    input,
    replacing,
    ctx.name,
    profileName,
    claude,
    mode,
  );
  const alias = publicName(input, replacing, profileName, mode);
  const { alias: _kept, ...unnamed } = built;
  const record: MachineRecord =
    alias === undefined ? unnamed : { ...unnamed, alias };
  return {
    profileName,
    ...(label === undefined ? {} : { label }),
    claude,
    mode,
    action,
    ...(replacing === undefined ? {} : { replacing }),
    ...(existing === undefined ? {} : { existing }),
    profile,
    record,
    ...(alias === undefined ? {} : { alias }),
  };
}

/** What the linked folders and value questions depend on. */
function firstKey(state: FlowAnswers): string {
  return JSON.stringify([
    state.profile,
    state.label,
    state.claude,
    state.mode,
    state.action,
  ]);
}

/** The profile and record with each answered linked folder added: `1` a
 * `dir` entry on the profile, `2` on the record, `3` a `no` destination. */
function withLinked(
  first: ResolvedFirst,
  folders: readonly LinkedFolder[],
  state: FlowAnswers,
): {
  readonly profile: Profile;
  readonly record: MachineRecord;
  readonly answers: readonly LinkedAnswer[];
} {
  const { profile, record } = first;
  const profileEntries = [...(profile.entries ?? [])];
  const recordEntries = [...(record.entries ?? [])];
  const destinations = { ...profile.destinations };
  const answers: LinkedAnswer[] = [];
  for (const folder of folders) {
    const choice = Object.hasOwn(state.linked, folder.path)
      ? state.linked[folder.path]
      : undefined;
    if (choice === undefined) {
      continue;
    }
    answers.push({
      path: folder.path,
      choice,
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
  return {
    profile: {
      ...profile,
      destinations,
      ...(profile.entries !== undefined || profileEntries.length > 0
        ? { entries: profileEntries }
        : {}),
    },
    record: {
      ...record,
      ...(record.entries !== undefined || recordEntries.length > 0
        ? { entries: recordEntries }
        : {}),
    },
    answers,
  };
}

/** Contract "mksync setup", `--value`: a flag no question asks is saved
 * too, its source saying when it replaces a value already saved. */
function unaskedValues(
  flags: SetupFlags,
  values: SetupValues,
  saved: ReadonlySet<string>,
): readonly SetupValueAnswer[] {
  return (flags.value ?? [])
    .filter(
      (flag) =>
        !values.questions.some(
          (question) => question.placeholder === flag.placeholder,
        ),
    )
    .map((flag) => ({
      kind: "fill",
      placeholder: flag.placeholder,
      value: flag.value,
      source: saved.has(flag.placeholder) ? FROM_FLAG_REPLACING : FROM_FLAG,
    }));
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
