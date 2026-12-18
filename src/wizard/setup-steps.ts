/**
 * Setup's step table (contract "mksync setup"): the questions the engine asks,
 * each with its flag, suggestion, check, hint and what ends it. The rows read
 * a fixed context and the answers so far; they print nothing themselves.
 */
import type { LinkedFolder } from "../adapters/store.ts";
import {
  CLAUDE_CHOICES,
  checkPlace,
  checkProfileName,
  checkValue,
  EXISTING_CHOICES,
  LINKED_FOLDER_CHOICES,
  type LinkedFolderChoice,
  MODE_CHOICES,
} from "../cli/setup-checks.ts";
import { escapeControl } from "../core/answer.ts";
import {
  defaultReach,
  isValidLabel,
  LABEL_RULE,
} from "../core/config/profile.ts";
import type { Reach } from "../core/config/profile.ts";
import type { Profile } from "../core/config/profile.ts";
import {
  linkedQuestion,
  linkedSuggestionNumber,
} from "../core/machine/linked.ts";
import type { ClaudeMode, MachineRecord } from "../core/machine/record.ts";
import type { ValuePlace } from "../core/machine/values.ts";
import { holdsPlaceholder } from "../core/values/hydrate.ts";
import type { Choice, Next, Read, Step, StepKind, Table } from "./engine.ts";
import type {
  ExistingAction,
  ProfileGuess,
  SetupDiffer,
  SetupInput,
  SetupMode,
  SetupOutcome,
  SetupValueAnswer,
  SetupValueQuestion,
  SetupValues,
} from "./setup.ts";
import { bareKey, FROM_FLAG } from "./setup-review.ts";

export const PERSONAL = "personal";

export const DIGITS = /^[0-9]+$/;

/** Keep exports first, which a pull-only machine never does. */
export const KEEP_PULL_ONLY =
  "ERROR: --existing keep pushes first, so it can't be used with --mode pull-only.";

export const Q1 = "1/4 Which settings group should this machine use?";
export const Q2 =
  "2/4 Claude here? 1) none  2) Claude only  3) Claude plus DeepSeek";
export const Q3 =
  "3/4 Can this machine send changes back? 1) yes, I review each one first  2) no, only receive";
export const Q4 =
  "4/4 Files that are already here? 1) back up and replace  2) keep mine, push them first  3) don't touch my files now";

/** Contract "Bootstrap": the question setup asks before the summary. */
export const BOOTSTRAP_QUESTION =
  "  Also restore apps and packages from packages/linux (uses sudo)? [y/N] ";

/** The engine's group for questions 1 to 4 and the label. */
const QUESTIONS = "questions";

const BOOTSTRAP = "bootstrap";

const LINKED = "linked";

/** The `kept on` and value questions end together. */
const VALUES = "values";

/** Contract "Values before the summary": setup's header before the first
 * asked `fill` value; the engine adds its newline. Push and pull keep the
 * import's header. */
export const VALUE_HEADER =
  "\n  A few settings need a value for this machine:\n";

/** The source for a `--value` that replaces a value already saved. */
export const FROM_FLAG_REPLACING = "--value, replaces the saved value";

export function stop(message: string, code: 1 | 2): SetupOutcome {
  return { ok: false, message, code };
}

/** Bash's `[Yy]*`: the bootstrap question's yes. */
export function isYes(answer: string): boolean {
  return answer.startsWith("y") || answer.startsWith("Y");
}

export function pick<T>(
  choices: readonly T[],
): (answer: string) => T | undefined {
  return (answer) =>
    DIGITS.test(answer) ? choices[Number(answer) - 1] : undefined;
}

export function profileNamed(
  input: SetupInput,
  name: string,
): Profile | undefined {
  return input.profiles.find(
    (profile) => profile.name === name && !profile.retired,
  );
}

/** Contract "Label": `--label` with a profile that already exists is refused. */
export function labelOnExisting(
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

/** Contract "What differs": the line above question 4, or undefined when
 * nothing differs (a count of 0 prints no line). */
export function differLine(differ: SetupDiffer): string | undefined {
  if (differ.diff === undefined) {
    return undefined;
  }
  if (!differ.diff.ok) {
    return differ.updates === 0
      ? undefined
      : `  ${differ.updates} file(s) differ; could not tell which side is newer.`;
  }
  const { inCount, outCount, bothCount, unknownCount } = differ.diff;
  if (!differ.hasSyncPoint) {
    const count = inCount + unknownCount;
    return count === 0
      ? undefined
      : `  ${count} file(s) differ: ${inCount} in, ${unknownCount} unknown. ${NO_SYNC_HISTORY}`;
  }
  const count = inCount + outCount + bothCount;
  return count === 0
    ? undefined
    : `  ${count} file(s) differ: ${inCount} in, ${outCount} out, ${bothCount} both.`;
}

/** Contract "What differs": the differ line's note with no sync point. */
const NO_SYNC_HISTORY =
  "No sync is recorded on this machine, so these were compared with the repo's history.";

/** Question 4's answers that keep this machine's files. */
const KEEP_MINE = 2;
const DONT_TOUCH = 3;
const BACKUP_AND_REPLACE = 1;

/** Whether the diff found this machine's own changes in a file the import
 * would overwrite: an `OUT`, `BOTH` or `?` file, or a failed diff while an
 * existing file would change. */
function holdsMachineChanges(differ: SetupDiffer): boolean {
  if (differ.diff === undefined) {
    return false;
  }
  if (!differ.diff.ok) {
    return differ.updates > 0;
  }
  return differ.diff.blocked.length > 0;
}

/** Contract "Question 4's suggestion": never replace this machine's changes.
 * They suggest keep (2) in push mode and don't touch (3) in pull-only mode,
 * which can't keep; otherwise back up and replace (1). */
export function existingSuggestion(
  differ: SetupDiffer,
  mode: SetupMode,
): number {
  if (!holdsMachineChanges(differ)) {
    return BACKUP_AND_REPLACE;
  }
  return mode === "push" ? KEEP_MINE : DONT_TOUCH;
}

/** What the rows read besides the answers: fixed before the first question. */
export interface SetupContext {
  readonly input: SetupInput;
  /** The profile list, numbered from 1. */
  readonly names: readonly string[];
  /** The record this hostname suggests, when one does. */
  readonly match?: MachineRecord;
  readonly guess?: ProfileGuess;
  /** The record `--replace` names. */
  readonly replacing?: MachineRecord;
  /** `--name`, else the short hostname. */
  readonly name: string;
  /** The linked folders to ask about once answers 1 to 4 are in; none when
   * absent. */
  readonly folders?: (state: FlowAnswers) => readonly LinkedFolder[];
  /** `--linked-folder`'s answer by the folder's `~/` path, the last flag
   * winning. */
  readonly linkedFlags?: ReadonlyMap<string, LinkedFolderChoice>;
  /** The value questions once every linked folder is answered; none when
   * absent. */
  readonly valueQuestions?: (state: FlowAnswers) => Promise<SetupValues>;
}

/** The answers so far: questions 1 to 4, the label, the bootstrap, the
 * linked folders and the values. */
export interface FlowAnswers {
  readonly profile?: string;
  readonly label?: string;
  /** A new profile's reach, asked or from `--reach`. */
  readonly reach?: Reach;
  readonly claude?: ClaudeMode;
  readonly mode?: SetupMode;
  readonly action?: ExistingAction;
  readonly bootstrap: boolean;
  /** Each linked folder's answer by its `~/` path: 1 this profile, 2 this
   * machine, 3 no. */
  readonly linked: Readonly<Record<string, LinkedChoice>>;
  /** Where each `kept on` placeholder goes, when answered or flagged. */
  readonly places: Readonly<Record<string, ValuePlace>>;
  /** The value answers, in question order. */
  readonly values: readonly SetupValueAnswer[];
  /** The import's header was printed before an asked `fill` value. */
  readonly headed: boolean;
}

/** A linked folder's numbered answer. */
export type LinkedChoice = 1 | 2 | 3;

/** The answers a run starts from: none yet. */
export const NO_ANSWERS: FlowAnswers = {
  bootstrap: false,
  linked: {},
  places: {},
  values: [],
  headed: false,
};

/** A setup row: an engine step plus the check it answers with, imported from
 * the command's checks, never a copy. */
export interface SetupStep extends Step<FlowAnswers, SetupOutcome> {
  readonly hint: string;
  readonly validator:
    readonly string[] | ((text: string) => string | boolean | undefined);
}

type Outcome = Next<FlowAnswers, SetupOutcome>;

/** `--profile`, else the replaced record's profile: decided before asking. */
export function decidedProfile(ctx: SetupContext): string | undefined {
  return ctx.replacing?.profile ?? ctx.input.flags.profile;
}

/** The record taken over: `--replace`'s, else the hostname's when its
 * profile is chosen. */
export function replacingOf(
  ctx: SetupContext,
  profile: string | undefined,
): MachineRecord | undefined {
  if (ctx.replacing !== undefined) {
    return ctx.replacing;
  }
  return ctx.match !== undefined && profile === ctx.match.profile
    ? ctx.match
    : undefined;
}

/** Claude's answer: a replaced record keeps its own. */
export function claudeOf(
  ctx: SetupContext,
  state: FlowAnswers,
): ClaudeMode | undefined {
  return replacingOf(ctx, state.profile)?.claude ?? state.claude;
}

/** The mode: a replaced record keeps its own. */
export function modeOf(
  ctx: SetupContext,
  state: FlowAnswers,
): SetupMode | undefined {
  const replacing = replacingOf(ctx, state.profile);
  if (replacing === undefined) {
    return state.mode;
  }
  return replacing.pullOnly ? "pull-only" : "push";
}

/**
 * The checks once the profile is known, in the contract's order: a retired
 * profile, a machine sharing its profile's name, `--label` on an existing
 * profile, then two flags that can't go together (that stop prints no blank
 * line after an asked question 1).
 */
export function afterProfile(
  ctx: SetupContext,
  state: FlowAnswers,
  profile: string,
): Outcome {
  const { input } = ctx;
  if (
    ctx.replacing === undefined &&
    input.profiles.some(
      (candidate) => candidate.name === profile && candidate.retired,
    )
  ) {
    return {
      stop: stop(`ERROR: profile ${profile} is retired; pick another name.`, 1),
    };
  }
  const machineName = replacingOf(ctx, profile)?.name ?? ctx.name;
  if (machineName === profile) {
    return {
      stop: stop(
        `ERROR: machine ${machineName} can't share its profile's name; use --name <machine>.`,
        2,
      ),
    };
  }
  if (input.flags.label !== undefined && decidedProfile(ctx) === undefined) {
    const refused = labelOnExisting(input, profile);
    if (refused !== undefined) {
      return { stop: refused };
    }
  }
  if (input.flags.mode === "pull-only" && input.flags.existing === "keep") {
    return { stop: stop(KEEP_PULL_ONLY, 1), keepGroup: true };
  }
  return { next: { ...state, profile } };
}

/** Question 1's suggestion: the hostname's profile, else the guess (its list
 * number, or the new name). */
function profileSuggestion(ctx: SetupContext): number | string | undefined {
  if (ctx.match !== undefined) {
    return ctx.names.indexOf(ctx.match.profile) + 1;
  }
  if (ctx.guess !== undefined) {
    const listed = ctx.names.indexOf(ctx.guess.name);
    return listed === -1 ? ctx.guess.name : listed + 1;
  }
  return undefined;
}

/** A list number, or a new profile's name; a number is never a name. */
function readProfile(
  names: readonly string[],
  text: string,
): string | undefined {
  const chosen = pick(names)(text);
  if (chosen !== undefined) {
    return chosen;
  }
  return checkProfileName(text) === undefined && !DIGITS.test(text)
    ? text
    : undefined;
}

/**
 * The profile list as choices. A suggested new profile (a name, not a list
 * number) is a last, terminal-only choice that answers its name, so Enter and
 * its number pick it and `1` is never the obvious pick by accident (WIZ-2).
 */
function profileChoices(
  names: readonly string[],
  suggestion: string | number | undefined,
): readonly Choice[] {
  const listed = names.map((label) => ({ label }));
  return typeof suggestion === "string"
    ? [
        ...listed,
        {
          label: `new: ${suggestion}`,
          answer: suggestion,
          hint: "Enter starts this new group",
        },
      ]
    : listed;
}

const MISSING_PROFILE: Outcome = {
  stop: stop("ERROR: missing --profile", 2),
  keepGroup: true,
};

function profileRow(ctx: SetupContext): SetupStep {
  const suggestion = profileSuggestion(ctx);
  const { flags } = ctx.input;
  const yesTakes = ctx.match !== undefined || (ctx.guess?.takenByYes ?? false);
  const suggested = (state: FlowAnswers): Outcome => {
    const profile =
      suggestion === undefined
        ? undefined
        : readProfile(ctx.names, String(suggestion));
    return profile === undefined
      ? MISSING_PROFILE
      : afterProfile(ctx, state, profile);
  };
  return {
    id: "profile",
    kind: "choice",
    flag: "--profile",
    hint: "Pick a number from the list, or type a new name to start a group of settings.",
    validator: checkProfileName,
    question: () => ({
      asks: suggestion === undefined ? `${Q1} ` : `${Q1} [${suggestion}] `,
      title: "profile",
      hint: "Pick a number from the list, or type a new name to start a group of settings.",
      choices: profileChoices(ctx.names, suggestion),
      ...(suggestion === undefined ? {} : { suggestion: String(suggestion) }),
      group: QUESTIONS,
    }),
    given: (state) => {
      if (flags.yes !== true) {
        return undefined;
      }
      return yesTakes
        ? suggested(state)
        : { stop: stop("ERROR: missing --profile", 2) };
    },
    read: (text, state): Read<FlowAnswers, SetupOutcome> => {
      if (text === "") {
        return suggested(state);
      }
      const profile = readProfile(ctx.names, text);
      return profile === undefined
        ? {
            retry: `Pick 1 to ${ctx.names.length}, or type a new name using a-z, 0-9 and -.`,
          }
        : afterProfile(ctx, state, profile);
    },
    atEnd: suggested,
  };
}

const LABEL_HINT =
  "A few words that tell this group apart in lists; Enter leaves it empty.";

function labelRow(profile: string): SetupStep {
  return {
    id: "label",
    kind: "text",
    flag: "--label",
    hint: LABEL_HINT,
    validator: isValidLabel,
    question: () => ({
      asks: ` Label for ${profile}, to find it in lists (optional): `,
      title: "label",
      hint: LABEL_HINT,
      group: QUESTIONS,
    }),
    given: () => undefined,
    read: (text, state) => {
      if (text === "") {
        return { next: withoutLabel(state) };
      }
      return isValidLabel(text)
        ? { next: { ...state, label: text } }
        : { retry: `Use ${LABEL_RULE}.` };
    },
    atEnd: (state) => ({ next: withoutLabel(state) }),
  };
}

const REACH_HINT =
  "Yes shares what you change here with every machine; no keeps changes to shared settings in this group.";

/** Contract "mksync setup", Reach: asked for a new profile after its
 * label. Enter takes the profile's default reach; `y` is all, `n` profile. */
function reachRow(profile: string): SetupStep {
  const suggested = defaultReach(profile);
  const take = (state: FlowAnswers, reach: Reach): Outcome => ({
    next: { ...state, reach },
  });
  return {
    id: "reach",
    kind: "yesno",
    flag: "--reach",
    hint: REACH_HINT,
    validator: ["y", "n"],
    question: () => ({
      asks: ` Should changes made on this machine go to all your machines by default? ${suggested === "all" ? "[Y/n]" : "[y/N]"} `,
      title: "sharing",
      hint: REACH_HINT,
      suggestion: suggested === "all" ? "y" : "n",
      group: QUESTIONS,
    }),
    given: () => undefined,
    read: (text, state) => {
      if (text === "") {
        return take(state, suggested);
      }
      const answer = text.toLowerCase();
      if (answer === "y" || answer === "yes") {
        return take(state, "all");
      }
      if (answer === "n" || answer === "no") {
        return take(state, "profile");
      }
      return { retry: "Answer y or n." };
    },
    atEnd: (state) => take(state, suggested),
  };
}

function withoutLabel(state: FlowAnswers): FlowAnswers {
  const { label: _dropped, ...rest } = state;
  return rest;
}

interface ChoiceSpec<T> {
  readonly id: string;
  readonly title: string;
  readonly flag: string;
  readonly hint: string;
  readonly question: string;
  readonly choices: readonly T[];
  readonly labels: readonly string[];
  /** The flag's answer, when given. */
  readonly given: T | undefined;
  /** 1-based. */
  readonly suggestion: number;
  readonly answer: (state: FlowAnswers, value: T) => Outcome;
}

/** A numbered question: its flag answers it, `--yes` takes the suggestion,
 * an empty answer or end of input takes it too. */
function choiceRow<T extends string>(
  ctx: SetupContext,
  spec: ChoiceSpec<T>,
): SetupStep {
  const suggested = spec.choices[spec.suggestion - 1] as T;
  const kind: StepKind = "choice";
  return {
    id: spec.id,
    kind,
    flag: spec.flag,
    hint: spec.hint,
    validator: spec.choices,
    question: () => ({
      asks: `${spec.question} [${spec.suggestion}] `,
      title: spec.title,
      hint: spec.hint,
      choices: spec.labels.map((label) => ({ label })),
      suggestion: String(spec.suggestion),
      group: QUESTIONS,
    }),
    given: (state) => {
      if (spec.given !== undefined) {
        return spec.answer(state, spec.given);
      }
      return ctx.input.flags.yes === true
        ? spec.answer(state, suggested)
        : undefined;
    },
    read: (text, state) => {
      if (text === "") {
        return spec.answer(state, suggested);
      }
      const value = pick(spec.choices)(text);
      return value === undefined
        ? { retry: `Pick 1 to ${spec.choices.length}.` }
        : spec.answer(state, value);
    },
    atEnd: (state) => spec.answer(state, suggested),
  };
}

function claudeRow(ctx: SetupContext): SetupStep {
  return choiceRow(ctx, {
    id: "claude",
    title: "Claude",
    flag: "--claude",
    hint: "Claude Code's settings come along only if you use it here.",
    question: Q2,
    choices: CLAUDE_CHOICES,
    labels: ["none", "Claude only", "Claude plus DeepSeek"],
    given: ctx.input.flags.claude,
    suggestion: ctx.input.scan.tools.found.includes("claude") ? 2 : 1,
    answer: (state, claude) => ({ next: { ...state, claude } }),
  });
}

function modeRow(ctx: SetupContext): SetupStep {
  return choiceRow(ctx, {
    id: "mode",
    title: "sending changes back",
    flag: "--mode",
    hint: "No never sends anything from this machine; yes shows each change before it goes.",
    question: Q3,
    choices: MODE_CHOICES,
    labels: ["yes, I review each one first", "no, only receive"],
    given: ctx.input.flags.mode,
    suggestion: 1,
    answer: (state, mode) => ({ next: { ...state, mode } }),
  });
}

function existingRow(ctx: SetupContext, state: FlowAnswers): SetupStep {
  const mode = modeOf(ctx, state) ?? "push";
  const row = choiceRow(ctx, {
    id: "existing",
    title: "your files",
    flag: "--existing",
    hint: "Back up and replace keeps a .bak of every file it changes.",
    question: Q4,
    choices: EXISTING_CHOICES,
    labels: [
      "back up and replace",
      "keep mine, push them first",
      "don't touch my files now",
    ],
    given: ctx.input.flags.existing,
    suggestion: existingSuggestion(ctx.input.differ, mode),
    answer: (answered, action) =>
      mode === "pull-only" && action === "keep"
        ? { stop: stop(KEEP_PULL_ONLY, 1) }
        : { next: { ...answered, action } },
  });
  // Contract "What differs": one line above question 4, also when a flag
  // answers it.
  return { ...row, before: () => differLine(ctx.input.differ) };
}

const BOOTSTRAP_HINT =
  "Installs the apps and packages listed in the repo; it asks for your password.";

function bootstrapRow(ctx: SetupContext): SetupStep {
  const { flags } = ctx.input;
  return {
    id: "bootstrap",
    kind: "yesno",
    flag: "--bootstrap",
    hint: BOOTSTRAP_HINT,
    validator: isYes,
    question: () => ({
      asks: BOOTSTRAP_QUESTION,
      title: "apps",
      hint: BOOTSTRAP_HINT,
      suggestion: "n",
      group: BOOTSTRAP,
    }),
    // Contract "Bootstrap": `--bootstrap` chooses it, `--no-bootstrap` or
    // `--yes` alone skips it, without asking.
    given: (state) => {
      if (flags.bootstrap === true) {
        return { next: { ...state, bootstrap: true } };
      }
      return flags.noBootstrap === true || flags.yes === true
        ? { next: { ...state, bootstrap: false } }
        : undefined;
    },
    read: (text, state) => ({ next: { ...state, bootstrap: isYes(text) } }),
    atEnd: (state) => ({ next: { ...state, bootstrap: false } }),
  };
}

const LINKED_CHOICES: readonly LinkedChoice[] = [1, 2, 3];

function linkedRow(ctx: SetupContext, folder: LinkedFolder): SetupStep {
  const suggestion = linkedSuggestionNumber(folder.suggestion);
  const hint = "Every machine in this group gets the folder, or only this one.";
  const set = (state: FlowAnswers, choice: LinkedChoice): Outcome => ({
    next: { ...state, linked: { ...state.linked, [folder.path]: choice } },
  });
  return {
    id: `linked:${folder.path}`,
    kind: "choice",
    flag: "--linked-folder",
    hint,
    validator: LINKED_FOLDER_CHOICES,
    question: (state) => {
      const profile = chosenProfile(state);
      return {
        asks: `${linkedQuestion(folder.file, folder.path, folder.count, folder.bytes, profile)} [${suggestion}] `,
        title: `folder ${folder.path}`,
        hint,
        choices: [
          { label: `on every ${profile} machine` },
          { label: "only here" },
          { label: "no" },
        ],
        suggestion: String(suggestion),
        group: LINKED,
      };
    },
    given: (state) => {
      const flagged = ctx.linkedFlags?.get(folder.path);
      if (flagged !== undefined) {
        const choice = LINKED_CHOICES[LINKED_FOLDER_CHOICES.indexOf(flagged)];
        return choice === undefined ? undefined : set(state, choice);
      }
      return ctx.input.flags.yes === true ? set(state, suggestion) : undefined;
    },
    read: (text, state) => {
      if (text === "") {
        return set(state, suggestion);
      }
      const choice = pick(LINKED_CHOICES)(text);
      return choice === undefined
        ? { retry: "Pick 1 to 3." }
        : set(state, choice);
    },
    atEnd: (state) => set(state, suggestion),
  };
}

/** Contract "Values on a machine": the question that places a
 * `.user-values.json` placeholder the value table doesn't name. */
function placeQuestion(prompt: string, profile: string): string {
  return `Where should ${prompt} be remembered? 1) every ${profile} machine 2) only here [1] `;
}

/** Contract "Values on a machine": the `prompt` of the first `sanitize` rule
 * that uses the placeholder, else the placeholder itself. */
function promptOf(ctx: SetupContext, placeholder: string): string {
  for (const entry of ctx.input.config.entries) {
    const rule = entry.sanitize?.find(
      (candidate) => candidate.placeholder === placeholder,
    );
    if (rule !== undefined) {
      return rule.prompt;
    }
  }
  return placeholder;
}

/** The profile chosen at question 1: always answered before the linked
 * folder and value rows are in the table. */
function chosenProfile(state: FlowAnswers): string {
  if (state.profile === undefined) {
    throw new Error("setup asked a later row before question 1");
  }
  return state.profile;
}

/** Contract "Values on a machine": a "kept on" answer other than 1 or 2. */
const PLACE_RETRY = "Pick 1 or 2.";

const PLACE_HINT =
  "Every machine in this group shares it, or only this one keeps it.";

function placeRow(ctx: SetupContext, placeholder: string): SetupStep {
  const set = (state: FlowAnswers, place: ValuePlace): Outcome => ({
    next: { ...state, places: { ...state.places, [placeholder]: place } },
  });
  return {
    id: `value-layer:${placeholder}`,
    kind: "choice",
    flag: "--value-layer",
    hint: PLACE_HINT,
    validator: checkPlace,
    question: (state) => {
      const profile = chosenProfile(state);
      return {
        asks: placeQuestion(promptOf(ctx, placeholder), profile),
        title: `where ${placeholder} lives`,
        hint: PLACE_HINT,
        choices: [
          { label: `every ${profile} machine` },
          { label: "only here" },
        ],
        suggestion: "1",
        group: VALUES,
      };
    },
    // `--value-layer` answers it, also under `--yes`; `--yes` alone leaves it
    // to the value table's default.
    given: (state) => {
      const flagged = ctx.input.flags.valueLayer?.find(
        (flag) => flag.placeholder === placeholder,
      );
      if (flagged !== undefined) {
        return set(state, flagged.layer);
      }
      return ctx.input.flags.yes === true ? { next: state } : undefined;
    },
    read: (text, state) =>
      checkPlace(text) === undefined
        ? set(state, text === "2" ? "machine" : "profile")
        : { retry: PLACE_RETRY },
    atEnd: (state) => set(state, "profile"),
  };
}

/** Contract "mksync setup", Answers: the retry line for a typed value the
 * `--value` check refuses; `undefined` for one it takes. */
function valueRetry(answer: string): string | undefined {
  const reason = checkValue(answer);
  return reason === undefined
    ? undefined
    : `  That value ${reason}; type it again.`;
}

/** `--value`'s answer for a question, when one names its placeholder. */
export function valueFromFlag(
  ctx: SetupContext,
  question: SetupValueQuestion,
): SetupValueAnswer | undefined {
  const flagged = ctx.input.flags.value?.find(
    (flag) => flag.placeholder === question.placeholder,
  );
  return flagged === undefined
    ? undefined
    : {
        kind: question.kind,
        placeholder: question.placeholder,
        value: flagged.value,
        source: question.kind === "replace" ? FROM_FLAG_REPLACING : FROM_FLAG,
      };
}

const VALUE_HINT =
  "Enter takes the value in brackets; this machine keeps what you type.";

/**
 * Contract "mksync setup", Values before the summary: an empty answer takes
 * the guess in brackets and a typed answer wins. End of input, an empty
 * answer with no guess, or a guess holding placeholder text stops with
 * `ERROR: missing value for <KEY>`, exit 1. `--yes` takes the guess and stops
 * on a value with no guess, exit 2.
 */
function valueRow(ctx: SetupContext, question: SetupValueQuestion): SetupStep {
  const missing: Outcome = {
    stop: stop(`ERROR: missing value for ${question.placeholder}`, 1),
  };
  // Only an asked `fill` question prints the header, so only its answer
  // marks it printed.
  const add = (
    state: FlowAnswers,
    answer: SetupValueAnswer,
    asked = false,
  ): Outcome => ({
    next: {
      ...state,
      values: [...state.values, answer],
      headed: state.headed || (asked && question.kind === "fill"),
    },
  });
  return {
    id: `value:${question.placeholder}`,
    kind: "value",
    flag: "--value",
    hint: VALUE_HINT,
    validator: checkValue,
    question: () => ({
      asks: question.text,
      title: promptOf(ctx, question.placeholder),
      hint: VALUE_HINT,
      ...(question.guess === undefined
        ? {}
        : { suggestion: question.guess.value }),
      group: VALUES,
    }),
    // The import's header goes before the first `fill` question asked; the
    // engine prints the line and its newline.
    before: (state, asking) =>
      asking && question.kind === "fill" && !state.headed
        ? VALUE_HEADER
        : undefined,
    given: (state) => {
      const flagged = valueFromFlag(ctx, question);
      if (flagged !== undefined) {
        return add(state, flagged);
      }
      if (ctx.input.flags.yes !== true) {
        return undefined;
      }
      if (question.guess === undefined) {
        return {
          stop: stop(
            `ERROR: missing value for ${question.placeholder}; pass --value ${bareKey(question.placeholder)}=<value>`,
            2,
          ),
        };
      }
      return add(state, {
        kind: question.kind,
        placeholder: question.placeholder,
        ...question.guess,
      });
    },
    read: (text, state) => {
      const retry = valueRetry(text);
      if (retry !== undefined) {
        return { retry };
      }
      const answer =
        text === ""
          ? question.guess
          : { value: text, source: "typed" as const };
      if (answer === undefined || holdsPlaceholder(answer.value)) {
        return missing;
      }
      return add(
        state,
        {
          kind: question.kind,
          placeholder: question.placeholder,
          ...answer,
        },
        true,
      );
    },
    atEnd: () => missing,
  };
}

/** No value question: a flow given no `valueQuestions` asks none. */
export const NO_VALUES: SetupValues = { places: [], questions: [] };

/** Setup's whole table: the first rows, then once answers 1 to 4 are in one
 * row per linked folder, then once every folder is answered the `kept on`
 * rows and the value rows. */
export function setupSteps(
  ctx: SetupContext,
): Table<FlowAnswers, SetupOutcome> {
  return async (state) => {
    const rows: SetupStep[] = [...firstRows(ctx, state)];
    if (state.action === undefined) {
      return rows;
    }
    const folders = ctx.folders?.(state) ?? [];
    rows.push(...folders.map((folder) => linkedRow(ctx, folder)));
    if (folders.some((folder) => !Object.hasOwn(state.linked, folder.path))) {
      return rows;
    }
    const values = (await ctx.valueQuestions?.(state)) ?? NO_VALUES;
    rows.push(
      ...values.places.map((placeholder) => placeRow(ctx, placeholder)),
      ...values.questions.map((question) => valueRow(ctx, question)),
    );
    return rows;
  };
}

/** The rows for questions 1 to 4: question 1 unless decided, the label and
 * the reach for a new profile, Claude and the mode unless a replaced record keeps them,
 * question 4, and the bootstrap unless not offered or answer 4 is `stop`. */
export function firstRows(
  ctx: SetupContext,
  state: FlowAnswers,
): readonly SetupStep[] {
  const { input } = ctx;
  const { flags } = input;
  const rows: SetupStep[] = [];
  if (decidedProfile(ctx) === undefined) {
    rows.push(profileRow(ctx));
  }
  const profile = state.profile;
  if (
    profile !== undefined &&
    flags.yes !== true &&
    flags.label === undefined &&
    replacingOf(ctx, profile) === undefined &&
    profile !== PERSONAL &&
    profileNamed(input, profile) === undefined
  ) {
    rows.push(labelRow(profile));
  }
  if (
    profile !== undefined &&
    flags.yes !== true &&
    flags.reach === undefined &&
    replacingOf(ctx, profile) === undefined &&
    profileNamed(input, profile) === undefined
  ) {
    rows.push(reachRow(profile));
  }
  if (replacingOf(ctx, profile)?.claude === undefined) {
    rows.push(claudeRow(ctx));
  }
  if (replacingOf(ctx, profile) === undefined) {
    rows.push(modeRow(ctx));
  }
  rows.push(existingRow(ctx, state));
  if (input.bootstrapOffered === true && state.action !== "stop") {
    rows.push(bootstrapRow(ctx));
  }
  return rows;
}
