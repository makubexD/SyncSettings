/**
 * Setup's step table (contract "mksync setup"): the questions the engine asks,
 * each with its flag, suggestion, check, hint and what ends it. The rows read
 * a fixed context and the answers so far; they print nothing themselves.
 */
import {
  CLAUDE_CHOICES,
  checkProfileName,
  EXISTING_CHOICES,
  MODE_CHOICES,
} from "../cli/setup-checks.ts";
import { escapeControl } from "../core/answer.ts";
import { isValidLabel, LABEL_RULE } from "../core/config/profile.ts";
import type { Profile } from "../core/config/profile.ts";
import type { ClaudeMode, MachineRecord } from "../core/machine/record.ts";
import type { Next, Read, Step, StepKind, Table } from "./engine.ts";
import type {
  ExistingAction,
  ProfileGuess,
  SetupDiffer,
  SetupInput,
  SetupMode,
  SetupOutcome,
} from "./setup.ts";

export const PERSONAL = "personal";

export const DIGITS = /^[0-9]+$/;

/** Keep exports first, which a pull-only machine never does. */
export const KEEP_PULL_ONLY =
  "ERROR: --existing keep pushes first, so it can't be used with --mode pull-only.";

export const Q1 = "1/4 What is this machine for?";
export const Q2 =
  "2/4 Claude here? 1) none  2) Claude only  3) Claude plus DeepSeek";
export const Q3 =
  "3/4 Push with a preview, or pull only? 1) push with a preview  2) pull only";
export const Q4 =
  "4/4 Files that are already here? 1) back up and replace  2) keep mine, push them first  3) stop";

/** Contract "Bootstrap": the question setup asks before the summary. */
export const BOOTSTRAP_QUESTION =
  "  Also restore apps and packages from packages/linux (uses sudo)? [y/N] ";

/** The engine's group for questions 1 to 4 and the label. */
const QUESTIONS = "questions";

const BOOTSTRAP = "bootstrap";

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
export function existingSuggestion(
  differ: SetupDiffer,
  mode: SetupMode,
): number {
  return differ.hasSyncPoint &&
    differ.diff?.ok === true &&
    (differ.diff.outCount > 0 || differ.diff.bothCount > 0) &&
    mode === "push"
    ? 2
    : 1;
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
}

/** The answers to questions 1 to 4, the label and the bootstrap. */
export interface FirstAnswers {
  readonly profile?: string;
  readonly label?: string;
  readonly claude?: ClaudeMode;
  readonly mode?: SetupMode;
  readonly action?: ExistingAction;
  readonly bootstrap: boolean;
}

/** A setup row: an engine step plus the check it answers with, imported from
 * the command's checks, never a copy. */
export interface SetupStep extends Step<FirstAnswers, SetupOutcome> {
  readonly hint: string;
  readonly validator:
    readonly string[] | ((text: string) => string | boolean | undefined);
}

type Outcome = Next<FirstAnswers, SetupOutcome>;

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
  state: FirstAnswers,
): ClaudeMode | undefined {
  return replacingOf(ctx, state.profile)?.claude ?? state.claude;
}

/** The mode: a replaced record keeps its own. */
export function modeOf(
  ctx: SetupContext,
  state: FirstAnswers,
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
  state: FirstAnswers,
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

const MISSING_PROFILE: Outcome = {
  stop: stop("ERROR: missing --profile", 2),
  keepGroup: true,
};

function profileRow(ctx: SetupContext): SetupStep {
  const suggestion = profileSuggestion(ctx);
  const { flags } = ctx.input;
  const yesTakes = ctx.match !== undefined || (ctx.guess?.takenByYes ?? false);
  const suggested = (state: FirstAnswers): Outcome => {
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
      choices: ctx.names.map((label) => ({ label })),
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
    read: (text, state): Read<FirstAnswers, SetupOutcome> => {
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

function withoutLabel(state: FirstAnswers): FirstAnswers {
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
  readonly answer: (state: FirstAnswers, value: T) => Outcome;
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
    title: "mode",
    flag: "--mode",
    hint: "Pull only never sends anything from this machine.",
    question: Q3,
    choices: MODE_CHOICES,
    labels: ["push with a preview", "pull only"],
    given: ctx.input.flags.mode,
    suggestion: 1,
    answer: (state, mode) => ({ next: { ...state, mode } }),
  });
}

function existingRow(ctx: SetupContext, state: FirstAnswers): SetupStep {
  const mode = modeOf(ctx, state) ?? "push";
  const row = choiceRow(ctx, {
    id: "existing",
    title: "your files",
    flag: "--existing",
    hint: "Back up and replace keeps a .bak of every file it changes.",
    question: Q4,
    choices: EXISTING_CHOICES,
    labels: ["back up and replace", "keep mine, push them first", "stop"],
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

/** The rows for the answers so far: question 1 unless decided, the label for
 * a new profile, Claude and the mode unless a replaced record keeps them,
 * question 4, and the bootstrap unless not offered or answer 4 is `stop`. */
export function firstSteps(
  ctx: SetupContext,
): Table<FirstAnswers, SetupOutcome> {
  return (state) => Promise.resolve(firstRows(ctx, state));
}

export function firstRows(
  ctx: SetupContext,
  state: FirstAnswers,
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
