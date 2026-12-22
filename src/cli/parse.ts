/**
 * The command line the program accepts (contract "The program", plan decision
 * 1): the old entry points' verbs and flags. Pure: argv in, a command or an
 * error out; nothing here touches the repo or the machine.
 */

import type { LayerName } from "../core/layers/select.ts";
import type { ClaudeMode } from "../core/machine/record.ts";
import {
  isReach,
  isValidLabel,
  LABEL_REFUSAL,
  REACH_REFUSAL,
} from "../core/config/profile.ts";
import type { Reach } from "../core/config/profile.ts";
import { escapeControl, trimAnswer } from "../core/answer.ts";
import {
  CLAUDE_CHOICES,
  checkOwnerRepo,
  checkRepoName,
  checkValue,
  EXISTING_CHOICES,
  LINKED_FOLDER_CHOICES,
  MODE_CHOICES,
  VALUE_LAYER_CHOICES,
} from "./setup-checks.ts";
import type {
  ExistingAction,
  LinkedFolderFlag,
  SetupFlags,
  SetupMode,
  ValueFlag,
  ValueLayerFlag,
} from "../wizard/setup.ts";
import type { HelpTopic } from "./help.ts";

export type CommandName = "export" | "import";

/** A command the program runs against the repo. */
export interface RunCommand {
  readonly kind: "run";
  readonly command: CommandName;
  /** `--force`: overwrite without asking (an import never skips the `.bak`). */
  readonly force: boolean;
  /** `export --preview`: what a commit would send. */
  readonly preview: boolean;
  /** `import --check`: what an import would change. */
  readonly check: boolean;
  /** `import --reset-values`: prompt again for every placeholder. */
  readonly resetValues: boolean;
  /** `export --yes`: take the suggestions without asking. */
  readonly yes: boolean;
  /** `export --diff`: label what changed on each side, writing nothing. */
  readonly diff?: boolean;
  /** With `diff`: carry the conflict blocks; set by the program, no flag sets it. */
  readonly conflicts?: boolean;
  /** With `diff`: print the form for people (`mksync diff`); set by the
   * program, no flag sets it. */
  readonly view?: boolean;
  /** Repo paths a push leaves alone; set by the program, no flag sets it. */
  readonly skip?: readonly string[];
  /** Repo paths a first-sync push keeps in the profile (`p`); set by the
   * program, no flag sets it. */
  readonly keep?: readonly string[];
  /** The front door's `preview`: show the push's block, with a work
   * profile's changes narrowed to it (contract "Move a change"). */
  readonly narrow?: boolean;
  readonly only: readonly string[];
}

/** `status`: print where this machine stands, exit 0. */
export interface StatusCommand {
  readonly kind: "status";
}

/** `doctor`: print one check line per requirement, exit 1 with a MISSING. */
export interface DoctorCommand {
  readonly kind: "doctor";
}

/** `diff [path...]`: fetch origin's `master`, then label the picked paths. */
export interface DiffCommand {
  readonly kind: "diff";
  readonly paths: readonly string[];
}

/** `pull [--yes] [--force] [path...]`: the flags and the picked paths. */
export interface PullCommand {
  readonly kind: "pull";
  readonly yes: boolean;
  readonly force: boolean;
  readonly paths: readonly string[];
}

/** `push [--yes] [--force] [-m <msg>] [path...]`: the flags, the message and the picked
 * paths. */
export interface PushCommand {
  readonly kind: "push";
  readonly yes: boolean;
  readonly force: boolean;
  readonly message?: string;
  readonly paths: readonly string[];
}

/** `machine show`: print the machine record, exit 0. */
export interface MachineShowCommand {
  readonly kind: "machine-show";
}

/** `machine retire <name>`: the record to retire and whether `--yes` answers
 * the question. */
export interface MachineRetireCommand {
  readonly kind: "machine-retire";
  readonly target: string;
  readonly yes: boolean;
}

/** `profile retire <name>`: the profile to retire and whether `--yes` answers
 * the question. */
export interface ProfileRetireCommand {
  readonly kind: "profile-retire";
  readonly target: string;
  readonly yes: boolean;
}

/** Either retire command. */
export type RetireCommand = MachineRetireCommand | ProfileRetireCommand;

/** `profile set <name> --reach all|profile`: write a profile's reach
 * (contract "Profile reach"). */
export interface ProfileSetCommand {
  readonly kind: "profile-set";
  readonly target: string;
  readonly reach: Reach;
  /** Given as the deprecated `profile set <name> reach <value>`, which
   * prints a warning (contract "mksync profile set", The old form). */
  readonly oldForm?: true;
}

/** `profile show [<name>]`: print a profile, this machine's when `target` is
 * absent, exit 0. */
export interface ProfileShowCommand {
  readonly kind: "profile-show";
  readonly target?: string;
}

/** `profile compare`: what the profiles could share, exit 0 (contract
 * "mksync profile compare"). */
export interface ProfileCompareCommand {
  readonly kind: "profile-compare";
}

/** `machine list` and `profile list`: the live names, one per line (contract
 * "mksync machine list", "mksync profile list"). */
export interface ListCommand {
  readonly kind: "machine-list" | "profile-list";
}

/** `setting list [--profile <p>]`: the settings above the base, for the
 * record's profile or the one `--profile` names (contract "mksync setting"). */
export interface SettingListCommand {
  readonly kind: "setting-list";
  readonly profile?: string;
}

/** `setting move <file> [<key>] --to <layer> [--dry-run | --yes]`: one
 * setting, or one whole file, moved into `to`'s layer. Whether the entry is
 * `json`, and so needs a key, is checked by the command, which holds the
 * config. */
export interface SettingMoveCommand {
  readonly kind: "setting-move";
  readonly file: string;
  readonly key?: string;
  readonly to: LayerName;
  readonly dryRun: boolean;
  readonly yes: boolean;
}

/** `setting hold|unhold <file> [<key>]`: add one setting, or one whole file,
 * to this machine's hold list, or take it off (contract "mksync setting hold
 * and mksync setting unhold"). The command checks the entry's kind. */
export interface SettingHoldCommand {
  readonly kind: "setting-hold" | "setting-unhold";
  readonly file: string;
  readonly key?: string;
}

/** `setting revert <file> [<key>] [--dry-run | --yes]`: take the merged
 * layers' value back for one setting, or one whole file (contract "mksync
 * setting revert"). */
export interface SettingRevertCommand {
  readonly kind: "setting-revert";
  readonly file: string;
  readonly key?: string;
  readonly dryRun: boolean;
  readonly yes: boolean;
}

/**
 * `commit`: open a PR for the sync paths. `-m` replaces the message built from
 * the changed files; `--partial` records no sync point.
 */
export interface CommitCommand {
  readonly kind: "commit";
  readonly message?: string;
  readonly partial: boolean;
  /** A push's `--yes`: a record with no public name takes the suggestion
   * without asking. A `commit` parsed on its own is always `false`. */
  readonly yes: boolean;
}

/** `setup`: the first-run flow's flags, parsed but not validated. */
export interface SetupCommand extends SetupFlags {
  readonly kind: "setup";
  /** `--bootstrap`: run the Ubuntu bootstrap without asking. */
  readonly bootstrap?: boolean;
  /** `--no-bootstrap`: skip the Ubuntu bootstrap without asking. */
  readonly noBootstrap?: boolean;
}

/** `--version`: print the program's version, exit 0. */
export interface VersionCommand {
  readonly kind: "version";
}

/** `statusline`: print Claude Code's status line, exit 0. */
export interface StatuslineCommand {
  readonly kind: "statusline";
}

/** `bootstrap [--dry-run]`: install the packages the settings repo lists, with
 * the built-in Ubuntu bootstrap (contract "Settings repo"). */
export interface BootstrapCommand {
  readonly kind: "bootstrap";
  readonly dryRun: boolean;
}

/** `update`: download the latest release and replace the running program. */
export interface UpdateCommand {
  readonly kind: "update";
}

/** `--help` or `-h` anywhere on the line: print that topic's help, exit 0
 * (contract "Help"). */
export interface HelpCommand {
  readonly kind: "help";
  readonly topic: HelpTopic;
}

/** A usage error: an unknown option or a bad `--only`, a clash or a repeated
 * flag. Print the message on stderr, exit 2 (decision 7). */
export interface ParseError {
  readonly kind: "error";
  readonly message: string;
  readonly code: number;
}

export type ParsedCommand =
  | RunCommand
  | StatusCommand
  | DoctorCommand
  | DiffCommand
  | PullCommand
  | PushCommand
  | MachineShowCommand
  | MachineRetireCommand
  | ProfileRetireCommand
  | ProfileShowCommand
  | ProfileSetCommand
  | ProfileCompareCommand
  | ListCommand
  | SettingListCommand
  | SettingMoveCommand
  | SettingHoldCommand
  | SettingRevertCommand
  | CommitCommand
  | SetupCommand
  | VersionCommand
  | StatuslineCommand
  | UpdateCommand
  | BootstrapCommand
  | HelpCommand
  | ParseError;

const VERSION_OPTION = "--version";

const MACHINE_COMMAND = "machine";

const MACHINE_SHOW_VERB = "show";

/**
 * Contract "Front door": an argument a command doesn't take is
 * `Unknown option: <arg>` when it is an option and
 * `ERROR: unexpected argument <arg>.` when it is a word.
 */
function unexpected(arg: string): ParseError {
  return isOption(arg)
    ? error(`${UNKNOWN_OPTION_PREFIX}${escapeControl(arg)}`)
    : error(`ERROR: unexpected argument ${escapeControl(arg)}.`);
}

/** `machine list` and `profile list`. */
const LIST_VERB = "list";

const PROFILE_SHOW_VERB = "show";

const PROFILE_SET_VERB = "set";

const PROFILE_COMPARE_VERB = "compare";

/** The one profile field `profile set` changes. */
const REACH_FIELD = "reach";

const PROFILE_SET_NEEDS_ARGUMENTS =
  "ERROR: profile set needs a profile and --reach: mksync profile set <name> --reach all|profile";

/** `profile set`'s option, spelled as setup's. */
const REACH_OPTION = "--reach";

const PROFILE_SET_ONLY_REACH = "ERROR: profile set can only change reach";

const SETUP_REACH_REFUSAL = "ERROR: --reach takes all or profile";

const PROFILE_COMMAND = "profile";

/** The verb both retire commands share. */
const RETIRE_VERB = "retire";

const SETTING_COMMAND = "setting";

const SETTING_LIST_VERB = "list";

const SETTING_MOVE_VERB = "move";

const SETTING_HOLD_VERB = "hold";

const SETTING_UNHOLD_VERB = "unhold";

const SETTING_REVERT_VERB = "revert";

const SETTING_PROFILE = "--profile";

const SETTING_TO = "--to";

const SETTING_DRY_RUN = "--dry-run";

const SETTING_YES = "--yes";

const SETTING_LAYERS: readonly LayerName[] = [
  "base",
  "os",
  "profile",
  "machine",
];

/** The arguments that ask for help, anywhere on the line (decision 1). */
const HELP_OPTIONS: readonly string[] = ["--help", "-h"];

/** Each group's verbs, in the order its errors name them (decision 5). */
const GROUP_VERBS = {
  machine: ["list", "show", "retire"],
  profile: ["list", "show", "set", "compare", "retire"],
  setting: ["list", "move", "hold", "unhold", "revert"],
} as const;

type GroupName = keyof typeof GROUP_VERBS;

/** `<group> <verb>` for every verb in GROUP_VERBS. Each must be a HelpTopic,
 * so a verb added without its help text fails the type check. */
type GroupVerbTopic = {
  [G in GroupName]: `${G} ${(typeof GROUP_VERBS)[G][number]}`;
}[GroupName];

/** The commands that are one word, each its own help topic. */
const COMMAND_TOPICS: readonly HelpTopic[] = [
  "status",
  "doctor",
  "pull",
  "push",
  "diff",
  "check",
  "preview",
  "setup",
  "bootstrap",
  "update",
  "statusline",
  "export",
  "import",
  "commit",
];

const SETTING_NEEDS_TO = "ERROR: missing --to";

const SETTING_BAD_TO = "ERROR: --to takes base, os, profile or machine";

const SETTING_DRY_RUN_YES_CLASH =
  "ERROR: --dry-run and --yes can't be used together";

/** `ERROR: setting <verb> needs a file` (contract "mksync setting"). */
function settingNeedsFile(verb: string): ParseError {
  return error(`ERROR: setting ${verb} needs a file`);
}

const SETUP_COMMAND = "setup";

const COMMIT_COMMAND = "commit";

const MESSAGE_OPTION = "-m";

/** `-m`'s long form (push). */
const MESSAGE_LONG_OPTION = "--message";

/** Ends the options of the commands that take paths: every argument after it
 * is a path (contract "Front door"). */
const END_OF_OPTIONS = "--";

const PARTIAL_OPTION = "--partial";

const STATUS_COMMAND = "status";

const DOCTOR_COMMAND = "doctor";

const DIFF_COMMAND = "diff";

const CHECK_COMMAND = "check";

const PREVIEW_COMMAND = "preview";

const PULL_COMMAND = "pull";

const PULL_YES = "--yes";

const PULL_FORCE = "--force";

const PUSH_COMMAND = "push";

const PUSH_YES = "--yes";

const PUSH_FORCE = "--force";

/** `front_push`'s missing `-m` value, before any child runs. */
const MESSAGE_NEEDS_VALUE = "ERROR: -m needs a value.";

/** Push's `--message` with nothing after it. */
const MESSAGE_LONG_NEEDS_VALUE = "ERROR: --message needs a value.";

const STATUSLINE_COMMAND = "statusline";

const UPDATE_COMMAND = "update";

const BOOTSTRAP_COMMAND = "bootstrap";

const BOOTSTRAP_DRY_RUN = "--dry-run";

const SETUP_YES = "--yes";

const SETUP_BOOTSTRAP = "--bootstrap";

const SETUP_NO_BOOTSTRAP = "--no-bootstrap";

const BOOTSTRAP_CLASH =
  "ERROR: --bootstrap and --no-bootstrap can't be used together";

/** Contract "Settings repo": one repo step answer, not both. */
const REPO_CLASH =
  "ERROR: --create-repo and --clone-repo can't be used together.";

const ONLY_OPTION = "--only";

const ONLY_NEEDS_PATH = "ERROR: --only needs a path.";

const PREVIEW_YES_CLASH = "ERROR: --preview and --yes can't be used together.";

const DIFF_CLASH = "ERROR: --diff cannot be combined with --preview or --yes.";

const CHECK_RESET_VALUES_CLASH =
  "ERROR: --check cannot be combined with --reset-values.";

const UNKNOWN_OPTION_PREFIX = "Unknown option: ";

/** The setup flags that take a value after them (decision 5). */
export const SETUP_VALUE_FLAGS = [
  "--create-repo",
  "--clone-repo",
  "--repo-folder",
  "--name",
  "--profile",
  "--replace",
  "--claude",
  "--mode",
  "--existing",
  "--alias",
  "--label",
  "--reach",
  "--value",
  "--linked-folder",
  "--value-layer",
] as const;

type SetupValueFlag = (typeof SETUP_VALUE_FLAGS)[number];

/** The options each verb accepts besides `--only`, which takes a value. */
const FLAGS: Readonly<Record<CommandName, readonly string[]>> = {
  export: ["--preview", "--diff", SETUP_YES],
  import: ["--check", "--force", "--reset-values"],
};

function isCommandName(value: string): value is CommandName {
  return value === "export" || value === "import";
}

/** A first word that is no command and no option (decision 4). */
function unknownCommand(word: string): ParseError {
  return error(
    `ERROR: unknown command ${escapeControl(word)}\nRun mksync --help for the list of commands.`,
  );
}

function groupHint(group: GroupName): string {
  return `Run mksync ${group} --help for its commands.`;
}

/** A group with no verb after it (decision 5). */
function groupNeedsVerb(group: GroupName): ParseError {
  const verbs: readonly string[] = GROUP_VERBS[group];
  const named = `${verbs.slice(0, -1).join(", ")} or ${verbs.at(-1) ?? ""}`;
  return error(`ERROR: ${group} needs ${named}\n${groupHint(group)}`);
}

/** A group verb that isn't one of the group's (decision 5). */
function groupUnknownVerb(group: GroupName, verb: string): ParseError {
  return error(
    `ERROR: unknown ${group} command ${escapeControl(verb)}\n${groupHint(group)}`,
  );
}

function isGroupName(value: string): value is GroupName {
  return Object.hasOwn(GROUP_VERBS, value);
}

function isCommandTopic(value: string): value is HelpTopic {
  return COMMAND_TOPICS.includes(value as HelpTopic);
}

/**
 * The help a line with `--help` or `-h` asks for (decision 1): the topic is
 * the command words before the first argument that isn't one. A first word
 * that is no command, or a group verb the group lacks, is still its error.
 */
function parseHelp(argv: readonly string[]): HelpCommand | ParseError {
  const first = argv[0];
  if (first === undefined || isOption(first)) {
    return { kind: "help", topic: "top" };
  }
  if (isCommandTopic(first)) {
    return { kind: "help", topic: first };
  }
  if (!isGroupName(first)) {
    return unknownCommand(first);
  }
  const verb = argv[1];
  if (verb === undefined || isOption(verb)) {
    return { kind: "help", topic: first };
  }
  const verbs: readonly string[] = GROUP_VERBS[first];
  if (!verbs.includes(verb)) {
    return groupUnknownVerb(first, verb);
  }
  // `verb` is one of `first`'s verbs, checked above.
  const topic: GroupVerbTopic = `${first} ${verb}` as GroupVerbTopic;
  return { kind: "help", topic };
}

/** Every parse error is a usage error, so it exits 2 (decision 7). */
function error(message: string): ParseError {
  return { kind: "error", message, code: 2 };
}

function isOption(arg: string): boolean {
  return arg.startsWith("-");
}

/**
 * Read the paths that follow `--only`. The entry points take one path per
 * `--only`; the contract's `[--only <path>…]` also spells several after one,
 * so every argument up to the next option is a path.
 */
function takeOnlyPaths(
  argv: readonly string[],
  start: number,
): { readonly paths: readonly string[]; readonly next: number } {
  const paths: string[] = [];
  let index = start;
  for (;;) {
    const value = argv[index];
    if (value === undefined || isOption(value)) {
      return { paths, next: index };
    }
    paths.push(value);
    index++;
  }
}

function isSetupValueFlag(value: string): value is SetupValueFlag {
  return (SETUP_VALUE_FLAGS as readonly string[]).includes(value);
}

function isChoice<T extends string>(
  choices: readonly T[],
  value: string,
): value is T {
  return choices.some((choice) => choice === value);
}

function setupError(message: string): ParseError {
  return error(`ERROR: ${message}`);
}

/** A setup flag given twice. */
function repeatedFlag(flag: string): ParseError {
  return setupError(`${flag} is repeated.`);
}

/**
 * Contract "mksync setup", `--value`: `KEY=VALUE`, the key with or without its
 * `<` `>`, the value trimmed as a typed answer is. Refused here, exit 2: no
 * `=`, an empty value, and a value holding placeholder text (the typed
 * value's refusal, word for word). Whether a rule uses the key is checked by
 * the flow, which holds the config.
 */
function parseValueFlag(text: string): ValueFlag | ParseError {
  const equals = text.indexOf("=");
  if (equals === -1) {
    return setupError("--value needs KEY=VALUE.");
  }
  const placeholder = placeholderOf(text.slice(0, equals));
  const shown = escapeControl(placeholder);
  const value = trimAnswer(text.slice(equals + 1));
  if (value === "") {
    return setupError(`--value ${shown}: empty value`);
  }
  switch (checkValue(value)) {
    case "holds placeholder text":
      return setupError(`missing value for ${shown}`);
    case "holds a control character":
      return setupError(`--value ${shown}: value holds a control character`);
    case undefined:
      return { placeholder, value };
  }
}

/** A flag's key as a placeholder: taken with or without its `<` `>`, since a
 * bare `<` is a shell redirect (`--value`, `--value-layer`). */
function placeholderOf(key: string): string {
  return /^<.*>$/.test(key) ? key : `<${key}>`;
}

/**
 * Contract "mksync setup", `--value-layer`: `KEY=WHERE`, split at the first
 * `=`, the key with or without its `<` `>`. Refused here, exit 2: no `=` or an
 * empty key, and a choice outside the list. Whether a rule uses the key, and
 * whether the value table places it, is checked by the flow.
 */
function parseValueLayerFlag(text: string): ValueLayerFlag | ParseError {
  const equals = text.indexOf("=");
  if (equals <= 0) {
    return setupError("--value-layer needs KEY=profile|machine.");
  }
  const layer = text.slice(equals + 1);
  if (!isChoice(VALUE_LAYER_CHOICES, layer)) {
    return notAChoice("--value-layer", VALUE_LAYER_CHOICES);
  }
  return { placeholder: placeholderOf(text.slice(0, equals)), layer };
}

function flagNeedsValue(flag: string): ParseError {
  return setupError(`${flag} needs a value.`);
}

function notAChoice(flag: string, choices: readonly string[]): ParseError {
  return setupError(`${flag} must be one of ${choices.join(", ")}.`);
}

/**
 * Contract "mksync setup", `--linked-folder`: `PATH=WHERE`, split at the last
 * `=` so a path may hold one. Refused here, exit 2: no `=` or an empty path,
 * and a choice outside the list. Whether the path names a folder found here is
 * checked by the flow, which reads the linked files.
 */
function parseLinkedFolderFlag(text: string): LinkedFolderFlag | ParseError {
  const equals = text.lastIndexOf("=");
  if (equals <= 0) {
    return setupError("--linked-folder needs PATH=profile|machine|no.");
  }
  const choice = text.slice(equals + 1);
  if (!isChoice(LINKED_FOLDER_CHOICES, choice)) {
    return notAChoice("--linked-folder", LINKED_FOLDER_CHOICES);
  }
  return { path: text.slice(0, equals), choice };
}

/** The retire commands' missing target, in the `needs a …` form. */
function retireNeedsName(noun: string): ParseError {
  return setupError(`${noun} retire needs a name.`);
}

/**
 * `machine retire <name> [--yes]` and `profile retire <name> [--yes]`
 * (decision 5): one target, with `--yes` either side of it. The store lookup
 * and the question belong to the caller.
 */
function parseRetire(
  argv: readonly string[],
  kind: "machine-retire" | "profile-retire",
): RetireCommand | ParseError {
  const noun = kind === "machine-retire" ? "machine" : "profile";
  let target: string | undefined;
  let yes = false;

  let index = 2;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === undefined) {
      break;
    }
    if (arg === SETUP_YES) {
      yes = true;
      index++;
      continue;
    }
    if (isOption(arg) || target !== undefined) {
      return unexpected(arg);
    }
    target = arg;
    index++;
  }

  return target === undefined ? retireNeedsName(noun) : { kind, target, yes };
}

/** The positional paths after a command, or the option that ended them. */
function parsePaths(
  argv: readonly string[],
  from: number,
): { readonly paths: readonly string[] } | ParseError {
  const paths: string[] = [];
  for (let index = from; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === undefined) {
      break;
    }
    if (arg === END_OF_OPTIONS) {
      paths.push(...argv.slice(index + 1));
      break;
    }
    if (isOption(arg)) {
      return unexpected(arg);
    }
    paths.push(arg);
  }
  return { paths };
}

/**
 * `check [path...]`: the import check over the picked paths, spelled as
 * `import --check --only <path>...`.
 */
function parseCheck(argv: readonly string[]): RunCommand | ParseError {
  const taken = parsePaths(argv, 1);
  if ("kind" in taken) {
    return taken;
  }
  return {
    kind: "run",
    command: "import",
    force: false,
    preview: false,
    check: true,
    resetValues: false,
    yes: false,
    only: taken.paths,
  };
}

/** `diff [path...]`: the paths the export diff labels. */
function parseDiff(argv: readonly string[]): DiffCommand | ParseError {
  const taken = parsePaths(argv, 1);
  if ("kind" in taken) {
    return taken;
  }
  return { kind: "diff", paths: taken.paths };
}

/** `preview`: the export preview, which takes no paths or options. */
function parsePreview(argv: readonly string[]): RunCommand | ParseError {
  const extra = argv[1];
  if (extra !== undefined) {
    return unexpected(extra);
  }
  return {
    kind: "run",
    command: "export",
    force: false,
    preview: true,
    check: false,
    resetValues: false,
    yes: false,
    only: [],
    narrow: true,
  };
}

/**
 * Parse `pull [--yes] [--force] [path...]` (contract "Front door"): every
 * argument that starts with `-` must be one of the two flags, anything else
 * is a picked path.
 */
function parsePull(argv: readonly string[]): PullCommand | ParseError {
  let yes = false;
  let force = false;
  const paths: string[] = [];

  let index = 1;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === undefined) {
      break;
    }
    if (arg === END_OF_OPTIONS) {
      paths.push(...argv.slice(index + 1));
      break;
    }
    if (arg === PULL_YES) {
      yes = true;
    } else if (arg === PULL_FORCE) {
      force = true;
    } else if (isOption(arg)) {
      return unexpected(arg);
    } else {
      paths.push(arg);
    }
    index++;
  }

  return { kind: "pull", yes, force, paths };
}

/**
 * Parse `push [--yes] [--force] [-m <msg>] [path...]` as `front_push` does: `-m` takes
 * the next argument as its message even when it starts with `-`, a later `-m`
 * replaces an earlier one, and every argument that isn't a flag is a picked
 * path.
 */
function parsePush(argv: readonly string[]): PushCommand | ParseError {
  let yes = false;
  let force = false;
  let message: string | undefined;
  const paths: string[] = [];

  let index = 1;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === undefined) {
      break;
    }
    if (arg === END_OF_OPTIONS) {
      paths.push(...argv.slice(index + 1));
      break;
    }
    if (arg === PUSH_YES) {
      yes = true;
      index++;
      continue;
    }
    if (arg === PUSH_FORCE) {
      force = true;
      index++;
      continue;
    }
    if (arg === MESSAGE_OPTION || arg === MESSAGE_LONG_OPTION) {
      const value = argv[index + 1];
      if (value === undefined) {
        return error(
          arg === MESSAGE_OPTION ? MESSAGE_NEEDS_VALUE : MESSAGE_LONG_NEEDS_VALUE,
        );
      }
      message = value;
      index += 2;
      continue;
    }
    if (isOption(arg)) {
      return unexpected(arg);
    }
    paths.push(arg);
    index++;
  }

  return {
    kind: "push",
    yes,
    force,
    paths,
    ...(message === undefined ? {} : { message }),
  };
}

/**
 * Parse the flags after `setup` (decision 5). The flow validates names, not
 * this parser; here a flag only has to take its value and be given once.
 */
function parseSetup(argv: readonly string[]): SetupCommand | ParseError {
  let createRepo: string | undefined;
  let cloneRepo: string | undefined;
  let repoFolder: string | undefined;
  let name: string | undefined;
  let profile: string | undefined;
  let replace: string | undefined;
  let claude: ClaudeMode | undefined;
  let mode: SetupMode | undefined;
  let existing: ExistingAction | undefined;
  let alias: string | undefined;
  let label: string | undefined;
  let reach: Reach | undefined;
  const values: ValueFlag[] = [];
  const linkedFolders: LinkedFolderFlag[] = [];
  const valueLayers: ValueLayerFlag[] = [];
  let yes = false;
  let bootstrap = false;
  let noBootstrap = false;

  let index = 1;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === undefined) {
      break;
    }
    if (arg === SETUP_YES) {
      yes = true;
      index++;
      continue;
    }
    if (arg === SETUP_BOOTSTRAP) {
      bootstrap = true;
      index++;
      continue;
    }
    if (arg === SETUP_NO_BOOTSTRAP) {
      noBootstrap = true;
      index++;
      continue;
    }
    if (!isSetupValueFlag(arg)) {
      return unexpected(arg);
    }
    const value = argv[index + 1];
    if (value === undefined || isOption(value)) {
      return flagNeedsValue(arg);
    }
    switch (arg) {
      case "--create-repo": {
        if (createRepo !== undefined) {
          return repeatedFlag(arg);
        }
        const reason = checkRepoName(value);
        if (reason !== undefined) {
          return setupError(`${arg}: ${escapeControl(value)} ${reason}.`);
        }
        createRepo = value;
        break;
      }
      case "--clone-repo": {
        if (cloneRepo !== undefined) {
          return repeatedFlag(arg);
        }
        const reason = checkOwnerRepo(value);
        if (reason !== undefined) {
          return setupError(`${arg}: ${escapeControl(value)} ${reason}.`);
        }
        cloneRepo = value;
        break;
      }
      case "--repo-folder":
        if (repoFolder !== undefined) {
          return repeatedFlag(arg);
        }
        repoFolder = value;
        break;
      case "--name":
        if (name !== undefined) {
          return repeatedFlag(arg);
        }
        name = value;
        break;
      case "--profile":
        if (profile !== undefined) {
          return repeatedFlag(arg);
        }
        profile = value;
        break;
      case "--replace":
        if (replace !== undefined) {
          return repeatedFlag(arg);
        }
        replace = value;
        break;
      case "--claude":
        if (claude !== undefined) {
          return repeatedFlag(arg);
        }
        if (!isChoice(CLAUDE_CHOICES, value)) {
          return notAChoice(arg, CLAUDE_CHOICES);
        }
        claude = value;
        break;
      case "--mode":
        if (mode !== undefined) {
          return repeatedFlag(arg);
        }
        if (!isChoice(MODE_CHOICES, value)) {
          return notAChoice(arg, MODE_CHOICES);
        }
        mode = value;
        break;
      case "--existing":
        if (existing !== undefined) {
          return repeatedFlag(arg);
        }
        if (!isChoice(EXISTING_CHOICES, value)) {
          return notAChoice(arg, EXISTING_CHOICES);
        }
        existing = value;
        break;
      case "--alias":
        if (alias !== undefined) {
          return repeatedFlag(arg);
        }
        alias = value;
        break;
      case "--label":
        if (label !== undefined) {
          return repeatedFlag(arg);
        }
        if (!isValidLabel(value)) {
          return error(LABEL_REFUSAL);
        }
        label = value;
        break;
      case "--reach":
        if (reach !== undefined) {
          return repeatedFlag(arg);
        }
        if (!isReach(value)) {
          return error(SETUP_REACH_REFUSAL);
        }
        reach = value;
        break;
      case "--value": {
        const parsed = parseValueFlag(value);
        if ("kind" in parsed) {
          return parsed;
        }
        // A key given twice: the later answer wins, in the first one's place.
        const earlier = values.findIndex(
          (given) => given.placeholder === parsed.placeholder,
        );
        if (earlier === -1) {
          values.push(parsed);
        } else {
          values[earlier] = parsed;
        }
        break;
      }
      case "--linked-folder": {
        const parsed = parseLinkedFolderFlag(value);
        if ("kind" in parsed) {
          return parsed;
        }
        // Every flag in argv order: one folder may be spelled several ways,
        // and the flow, which reads each spelling, takes the last.
        linkedFolders.push(parsed);
        break;
      }
      case "--value-layer": {
        const parsed = parseValueLayerFlag(value);
        if ("kind" in parsed) {
          return parsed;
        }
        // A key given twice: the later answer wins, in the first one's place.
        const earlier = valueLayers.findIndex(
          (given) => given.placeholder === parsed.placeholder,
        );
        if (earlier === -1) {
          valueLayers.push(parsed);
        } else {
          valueLayers[earlier] = parsed;
        }
        break;
      }
    }
    index += 2;
  }

  if (bootstrap && noBootstrap) {
    return error(BOOTSTRAP_CLASH);
  }
  if (createRepo !== undefined && cloneRepo !== undefined) {
    return error(REPO_CLASH);
  }

  return {
    kind: "setup",
    ...(createRepo === undefined ? {} : { createRepo }),
    ...(cloneRepo === undefined ? {} : { cloneRepo }),
    ...(repoFolder === undefined ? {} : { repoFolder }),
    ...(name === undefined ? {} : { name }),
    ...(profile === undefined ? {} : { profile }),
    ...(replace === undefined ? {} : { replace }),
    ...(claude === undefined ? {} : { claude }),
    ...(mode === undefined ? {} : { mode }),
    ...(existing === undefined ? {} : { existing }),
    ...(alias === undefined ? {} : { alias }),
    ...(label === undefined ? {} : { label }),
    ...(reach === undefined ? {} : { reach }),
    ...(values.length === 0 ? {} : { value: values }),
    ...(linkedFolders.length === 0 ? {} : { linkedFolder: linkedFolders }),
    ...(valueLayers.length === 0 ? {} : { valueLayer: valueLayers }),
    ...(yes ? { yes: true } : {}),
    ...(bootstrap ? { bootstrap: true } : {}),
    ...(noBootstrap ? { noBootstrap: true } : {}),
  };
}

/**
 * Parse `profile show [<name>]`: one optional name that isn't an option; an
 * option, or a second positional, is `Unknown option: <arg>`.
 */
function parseProfileShow(
  argv: readonly string[],
): ProfileShowCommand | ParseError {
  const name = argv[2];
  if (name === undefined) {
    return { kind: "profile-show" };
  }
  if (isOption(name)) {
    return unexpected(name);
  }
  const extra = argv[3];
  return extra === undefined
    ? { kind: "profile-show", target: name }
    : unexpected(extra);
}

/** Parse `machine list` or `profile list`: no arguments; any argument after
 * the verb is `Unknown option: <arg>`. */
function parseList(
  argv: readonly string[],
  kind: ListCommand["kind"],
): ListCommand | ParseError {
  const extra = argv[2];
  return extra === undefined
    ? { kind }
    : unexpected(extra);
}

/**
 * Parse `profile compare`: no arguments; any argument after the verb is
 * `Unknown option: <arg>`.
 */
function parseProfileCompare(
  argv: readonly string[],
): ProfileCompareCommand | ParseError {
  const extra = argv[2];
  return extra === undefined
    ? { kind: "profile-compare" }
    : unexpected(extra);
}

/**
 * Parse `profile set <name> --reach all|profile` (contract "mksync profile
 * set"). Without `--reach`, exactly three positionals are the deprecated
 * `<name> reach <value>`, marked `oldForm`; its own errors keep their words.
 */
function parseProfileSet(
  argv: readonly string[],
): ProfileSetCommand | ParseError {
  const positionals: string[] = [];
  let reach: string | undefined;
  for (let index = 2; index < argv.length; index++) {
    const arg = argv[index] ?? "";
    if (arg === REACH_OPTION) {
      const value = argv[index + 1];
      if (value === undefined || isOption(value)) {
        return error(`ERROR: ${REACH_OPTION} needs a value.`);
      }
      if (reach !== undefined) {
        return error(`ERROR: ${REACH_OPTION} is repeated.`);
      }
      reach = value;
      index++;
    } else if (isOption(arg)) {
      return unexpected(arg);
    } else {
      positionals.push(arg);
    }
  }
  const [name, field, value, extra] = positionals;
  if (reach !== undefined) {
    if (name === undefined) {
      return error(PROFILE_SET_NEEDS_ARGUMENTS);
    }
    if (field !== undefined) {
      return unexpected(field);
    }
    return isReach(reach)
      ? { kind: "profile-set", target: name, reach }
      : error(SETUP_REACH_REFUSAL);
  }
  if (name === undefined || field === undefined || value === undefined) {
    return error(PROFILE_SET_NEEDS_ARGUMENTS);
  }
  if (extra !== undefined) {
    return unexpected(extra);
  }
  if (field !== REACH_FIELD) {
    return error(PROFILE_SET_ONLY_REACH);
  }
  if (!isReach(value)) {
    return error(`ERROR: ${REACH_REFUSAL}`);
  }
  return { kind: "profile-set", target: name, reach: value, oldForm: true };
}

/**
 * Parse `commit [-m <msg>] [--partial]` as `commit.sh` does: `-m` takes the
 * next argument as its message even when it starts with `-`, a later `-m`
 * replaces an earlier one, and `--partial` may repeat. Any other argument,
 * positional ones included, is `Unknown option: <arg>`.
 */
function parseCommit(argv: readonly string[]): CommitCommand | ParseError {
  let message: string | undefined;
  let partial = false;

  let index = 1;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === undefined) {
      break;
    }
    if (arg === MESSAGE_OPTION) {
      const value = argv[index + 1];
      if (value === undefined) {
        return setupError(`${MESSAGE_OPTION} needs a value.`);
      }
      message = value;
      index += 2;
      continue;
    }
    if (arg === PARTIAL_OPTION) {
      partial = true;
      index++;
      continue;
    }
    return unexpected(arg);
  }

  return {
    kind: "commit",
    ...(message === undefined ? {} : { message }),
    partial,
    yes: false,
  };
}

/**
 * `setting list [--profile <p>]` (contract "mksync setting"): `--profile`
 * once, with a value; any other argument is `Unknown option: <arg>`.
 */
function parseSettingList(
  argv: readonly string[],
): SettingListCommand | ParseError {
  let profile: string | undefined;
  let index = 2;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === undefined) {
      break;
    }
    if (arg !== SETTING_PROFILE) {
      return unexpected(arg);
    }
    if (profile !== undefined) {
      return repeatedFlag(arg);
    }
    const value = argv[index + 1];
    if (value === undefined || isOption(value)) {
      return flagNeedsValue(arg);
    }
    profile = value;
    index += 2;
  }
  return profile === undefined
    ? { kind: "setting-list" }
    : { kind: "setting-list", profile };
}

/**
 * `setting move <file> [<key>] --to <layer> [--dry-run | --yes]` (contract
 * "mksync setting"): at most two positionals, each flag at most once, in any
 * order. A third positional or an unknown flag is `Unknown option: <arg>`.
 */
function parseSettingMove(
  argv: readonly string[],
): SettingMoveCommand | ParseError {
  const positionals: string[] = [];
  let to: string | undefined;
  let dryRun = false;
  let yes = false;

  let index = 2;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === undefined) {
      break;
    }
    if (arg === SETTING_TO) {
      if (to !== undefined) {
        return repeatedFlag(arg);
      }
      const value = argv[index + 1];
      if (value === undefined || isOption(value)) {
        return flagNeedsValue(arg);
      }
      to = value;
      index += 2;
      continue;
    }
    if (arg === SETTING_DRY_RUN) {
      dryRun = true;
      index++;
      continue;
    }
    if (arg === SETTING_YES) {
      yes = true;
      index++;
      continue;
    }
    if (isOption(arg) || positionals.length === 2) {
      return unexpected(arg);
    }
    positionals.push(arg);
    index++;
  }

  const [file, key] = positionals;
  if (file === undefined) {
    return settingNeedsFile(SETTING_MOVE_VERB);
  }
  if (to === undefined) {
    return error(SETTING_NEEDS_TO);
  }
  if (!isChoice(SETTING_LAYERS, to)) {
    return error(SETTING_BAD_TO);
  }
  if (dryRun && yes) {
    return error(SETTING_DRY_RUN_YES_CLASH);
  }
  return {
    kind: "setting-move",
    file,
    ...(key === undefined ? {} : { key }),
    to,
    dryRun,
    yes,
  };
}

/** The `<file> [<key>]` of `hold`, `unhold` and `revert`, with `revert`'s
 * `--dry-run` and `--yes` when `takesAnswers`: at most two positionals, any
 * other option `Unknown option: <arg>`. */
interface SettingTarget {
  readonly file: string;
  readonly key?: string;
  readonly dryRun: boolean;
  readonly yes: boolean;
}

function parseSettingTarget(
  argv: readonly string[],
  verb: string,
  takesAnswers: boolean,
): SettingTarget | ParseError {
  const positionals: string[] = [];
  let dryRun = false;
  let yes = false;
  // After `--`, a word starting with `-` is a file or a key, not an option.
  let optionsEnded = false;
  for (const arg of argv.slice(2)) {
    if (!optionsEnded && arg === END_OF_OPTIONS) {
      optionsEnded = true;
      continue;
    }
    if (!optionsEnded && takesAnswers && arg === SETTING_DRY_RUN) {
      dryRun = true;
      continue;
    }
    if (!optionsEnded && takesAnswers && arg === SETTING_YES) {
      yes = true;
      continue;
    }
    if ((!optionsEnded && isOption(arg)) || positionals.length === 2) {
      return unexpected(arg);
    }
    positionals.push(arg);
  }
  const [file, key] = positionals;
  if (file === undefined) {
    return settingNeedsFile(verb);
  }
  if (dryRun && yes) {
    return error(SETTING_DRY_RUN_YES_CLASH);
  }
  return { file, ...(key === undefined ? {} : { key }), dryRun, yes };
}

/** `setting hold|unhold <file> [<key>]` (contract "mksync setting hold and
 * mksync setting unhold"). */
function parseSettingHold(
  argv: readonly string[],
  verb: typeof SETTING_HOLD_VERB | typeof SETTING_UNHOLD_VERB,
): SettingHoldCommand | ParseError {
  const target = parseSettingTarget(argv, verb, false);
  if ("kind" in target) {
    return target;
  }
  return {
    kind: verb === SETTING_HOLD_VERB ? "setting-hold" : "setting-unhold",
    file: target.file,
    ...(target.key === undefined ? {} : { key: target.key }),
  };
}

/** `setting revert <file> [<key>] [--dry-run | --yes]` (contract "mksync
 * setting revert"). */
function parseSettingRevert(
  argv: readonly string[],
): SettingRevertCommand | ParseError {
  const target = parseSettingTarget(argv, SETTING_REVERT_VERB, true);
  if ("kind" in target) {
    return target;
  }
  return { kind: "setting-revert", ...target };
}

/** `setting list|move|hold|unhold|revert …`: the verb picks the parser. An
 * option in the verb's place is an unknown option, as everywhere else. */
function parseSetting(
  argv: readonly string[],
):
  | SettingListCommand
  | SettingMoveCommand
  | SettingHoldCommand
  | SettingRevertCommand
  | ParseError {
  const verb = argv[1];
  if (verb === undefined) {
    return groupNeedsVerb("setting");
  }
  if (verb === SETTING_LIST_VERB) {
    return parseSettingList(argv);
  }
  if (verb === SETTING_MOVE_VERB) {
    return parseSettingMove(argv);
  }
  if (verb === SETTING_HOLD_VERB || verb === SETTING_UNHOLD_VERB) {
    return parseSettingHold(argv, verb);
  }
  if (verb === SETTING_REVERT_VERB) {
    return parseSettingRevert(argv);
  }
  return isOption(verb)
    ? unexpected(verb)
    : groupUnknownVerb("setting", verb);
}

/** The options that take a value, the ones `--opt=value` may join. */
const VALUE_OPTIONS: ReadonlySet<string> = new Set([
  ...SETUP_VALUE_FLAGS,
  SETTING_PROFILE,
  SETTING_TO,
  ONLY_OPTION,
  MESSAGE_LONG_OPTION,
]);

/**
 * Contract "Front door": `--opt=value` is `--opt value` for an option that
 * takes a value, split at the first `=`; any other `=` form stays as typed.
 * The argument after a value option (or `-m`) is its value as typed, and
 * nothing after `--` is touched.
 */
function splitJoinedValues(argv: readonly string[]): {
  /** The arguments with every joined value split. */
  readonly args: readonly string[];
  /** How many of `args` come before the `--` that ends the options: all of
   * them when there is none. A `--` that is a value option's value doesn't
   * end them. */
  readonly optionCount: number;
  /** The indexes in `args` that are an option's value, not an option. */
  readonly valueAt: ReadonlySet<number>;
} {
  const split: string[] = [];
  const valueAt = new Set<number>();
  let optionCount: number | undefined;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";
    if (arg === END_OF_OPTIONS) {
      optionCount = split.length;
      split.push(...argv.slice(index));
      break;
    }
    if (VALUE_OPTIONS.has(arg) || arg === MESSAGE_OPTION) {
      split.push(arg);
      const value = argv[index + 1];
      if (value !== undefined) {
        valueAt.add(split.length);
        split.push(value);
      }
      index++;
      continue;
    }
    const equals = arg.indexOf("=");
    const name = arg.slice(0, equals);
    if (equals > 0 && VALUE_OPTIONS.has(name)) {
      split.push(name);
      valueAt.add(split.length);
      split.push(arg.slice(equals + 1));
      continue;
    }
    split.push(arg);
  }
  return { args: split, optionCount: optionCount ?? split.length, valueAt };
}

/**
 * Parse argv into the program's command, its help, the version or an
 * option error. An argument that starts with `-` and isn't a valid flag for
 * the verb is `Unknown option: <arg>`; a stray word is
 * `ERROR: unexpected argument <arg>.` (contract "Front door").
 */
export function parseArgs(typed: readonly string[]): ParsedCommand {
  const { args: argv, optionCount, valueAt } = splitJoinedValues(typed);
  const options = argv.slice(0, optionCount);
  if (options.some((arg) => HELP_OPTIONS.includes(arg))) {
    return parseHelp(options);
  }
  const command = argv[0];
  if (command === undefined) {
    return { kind: "status" };
  }
  if (command === VERSION_OPTION) {
    // A repeated --version counts once, as any flag without a value does.
    const extra = argv.slice(1).find((arg) => arg !== VERSION_OPTION);
    return extra === undefined ? { kind: "version" } : unexpected(extra);
  }
  // Contract "Front door": after a command, --version prints the version as
  // --help prints help, once the rest parses: an unknown command stays an
  // error, and an option's value that reads --version is that value.
  const versionAt = options.flatMap((arg, index) =>
    arg === VERSION_OPTION && !valueAt.has(index) ? [index] : [],
  );
  if (versionAt.length > 0) {
    const rest = parseArgs(argv.filter((_, index) => !versionAt.includes(index)));
    return rest.kind === "error" ? rest : { kind: "version" };
  }
  if (command === STATUSLINE_COMMAND) {
    const extra = argv[1];
    return extra === undefined
      ? { kind: "statusline" }
      : unexpected(extra);
  }
  if (command === BOOTSTRAP_COMMAND) {
    // A repeated --dry-run counts once, as any flag without a value does.
    const extra = argv.slice(1).find((arg) => arg !== BOOTSTRAP_DRY_RUN);
    return extra === undefined
      ? { kind: "bootstrap", dryRun: argv.includes(BOOTSTRAP_DRY_RUN) }
      : unexpected(extra);
  }
  if (command === UPDATE_COMMAND) {
    const extra = argv[1];
    return extra === undefined
      ? { kind: "update" }
      : unexpected(extra);
  }
  if (command === STATUS_COMMAND) {
    const extra = argv[1];
    return extra === undefined
      ? { kind: "status" }
      : unexpected(extra);
  }
  if (command === DOCTOR_COMMAND) {
    const extra = argv[1];
    return extra === undefined
      ? { kind: "doctor" }
      : unexpected(extra);
  }
  if (command === DIFF_COMMAND) {
    return parseDiff(argv);
  }
  if (command === CHECK_COMMAND) {
    return parseCheck(argv);
  }
  if (command === PREVIEW_COMMAND) {
    return parsePreview(argv);
  }
  if (command === PULL_COMMAND) {
    return parsePull(argv);
  }
  if (command === PUSH_COMMAND) {
    return parsePush(argv);
  }
  if (command === MACHINE_COMMAND) {
    const verb = argv[1];
    if (verb === undefined) {
      return groupNeedsVerb("machine");
    }
    if (verb === RETIRE_VERB) {
      return parseRetire(argv, "machine-retire");
    }
    if (verb === LIST_VERB) {
      return parseList(argv, "machine-list");
    }
    if (verb !== MACHINE_SHOW_VERB) {
      return isOption(verb)
        ? unexpected(verb)
        : groupUnknownVerb("machine", verb);
    }
    const extra = argv[2];
    return extra === undefined
      ? { kind: "machine-show" }
      : unexpected(extra);
  }
  if (command === PROFILE_COMMAND) {
    const verb = argv[1];
    if (verb === undefined) {
      return groupNeedsVerb("profile");
    }
    if (verb === RETIRE_VERB) {
      return parseRetire(argv, "profile-retire");
    }
    if (verb === PROFILE_SHOW_VERB) {
      return parseProfileShow(argv);
    }
    if (verb === PROFILE_SET_VERB) {
      return parseProfileSet(argv);
    }
    if (verb === PROFILE_COMPARE_VERB) {
      return parseProfileCompare(argv);
    }
    if (verb === LIST_VERB) {
      return parseList(argv, "profile-list");
    }
    return isOption(verb)
      ? unexpected(verb)
      : groupUnknownVerb("profile", verb);
  }
  if (command === SETTING_COMMAND) {
    return parseSetting(argv);
  }
  if (command === SETUP_COMMAND) {
    return parseSetup(argv);
  }
  if (command === COMMIT_COMMAND) {
    return parseCommit(argv);
  }
  if (isOption(command) || !isCommandName(command)) {
    return isOption(command)
      ? unexpected(command)
      : unknownCommand(command);
  }

  const flags = FLAGS[command];
  const only: string[] = [];
  let force = false;
  let preview = false;
  let check = false;
  let resetValues = false;
  let yes = false;
  let diff = false;

  let index = 1;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === undefined) {
      break;
    }
    if (arg === ONLY_OPTION) {
      const taken = takeOnlyPaths(argv, index + 1);
      if (taken.paths.length === 0) {
        return error(ONLY_NEEDS_PATH);
      }
      only.push(...taken.paths);
      index = taken.next;
      continue;
    }
    if (!flags.includes(arg)) {
      return unexpected(arg);
    }
    switch (arg) {
      case "--force":
        force = true;
        break;
      case "--preview":
        preview = true;
        break;
      case "--diff":
        diff = true;
        break;
      case "--check":
        check = true;
        break;
      case "--reset-values":
        resetValues = true;
        break;
      case SETUP_YES:
        yes = true;
        break;
      default:
        return unexpected(arg);
    }
    index++;
  }

  if (yes && preview) {
    return error(PREVIEW_YES_CLASH);
  }
  if (diff && (preview || yes)) {
    return error(DIFF_CLASH);
  }
  if (check && resetValues) {
    return error(CHECK_RESET_VALUES_CLASH);
  }

  return {
    kind: "run",
    command,
    force,
    preview,
    check,
    resetValues,
    yes,
    ...(diff ? { diff: true } : {}),
    only,
  };
}
