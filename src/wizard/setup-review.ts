/**
 * The review's pure parts (design decision 9 of `docs/plan-friendly-1.md`):
 * each takes the answers and the facts the import check and the diff already
 * know, and returns text or a choice for `runSetup` to write. Nothing here
 * reads or writes.
 */

import type { Reach } from "../core/config/profile.ts";
import { escapeControl } from "../core/answer.ts";
import type { Os } from "../core/config/types.ts";
import type { ClaudeMode } from "../core/machine/record.ts";
import type { ValuePlace } from "../core/machine/values.ts";
import { LINKED_FOLDER_CHOICES } from "../cli/setup-checks.ts";
import { quoteToken } from "./quote.ts";
import type {
  ExistingAction,
  SetupDiff,
  SetupMode,
  SetupValueAnswer,
} from "./setup.ts";

/** The summary's source for a `--value` answer. */
export const FROM_FLAG = "--value";

/** A linked folder's answer: 1 this profile, 2 this machine, 3 no. */
export interface LinkedAnswer {
  /** The folder in `~/` form. */
  readonly path: string;
  readonly choice: 1 | 2 | 3;
  /** The question's suggestion; `Same as:` repeats only another answer. */
  readonly suggested: 1 | 3;
}

/** A `kept on` answer: the placeholder with its `<` `>`, and its place. */
export interface LayerAnswer {
  readonly placeholder: string;
  readonly layer: ValuePlace;
}

/** The answers the review reads, by the future wizard engine's step ids. */
export interface SetupAnswers {
  readonly profile: string;
  /** A new profile's label, which `Same as:` repeats as `--label`. */
  readonly label?: string;
  /** A new profile's reach, which `Same as:` repeats as `--reach`. */
  readonly reach?: Reach;
  /** `--name <name>` for a new record, `--replace <name>` for a taken one. */
  readonly machine: {
    readonly flag: "name" | "replace";
    readonly name: string;
  };
  readonly claude: ClaudeMode;
  readonly mode: SetupMode;
  readonly existing: ExistingAction;
  readonly alias?: string;
  /** `yes`: the bootstrap runs after the import. */
  readonly bootstrap: "yes" | "no" | "not offered";
  readonly linked: readonly LinkedAnswer[];
  /** The `kept on` answers, in question order. */
  readonly layers: readonly LayerAnswer[];
  readonly values: readonly SetupValueAnswer[];
  /** Contract "Settings repo": the repo setup makes or clones first. */
  readonly repo?: RepoReview;
  /** Contract "Settings repo", the owner's GitHub login: the run's `login`
   * step signs git in as this owner. */
  readonly loginOwner?: string;
}

/** The review's repo lines: `This will:`'s first line and the flags
 * `Same as:` starts with. */
export interface RepoReview {
  readonly willLine: string;
  readonly sameAs: string;
}

/** What the import check and the diff told setup before the questions. */
export interface ReviewFacts {
  readonly hasSyncPoint: boolean;
  /** The local paths the import would replace, `~/` form, check order. */
  readonly replaced: readonly string[];
  /** A guard block is printed: the diff found this machine's changes. */
  readonly guarded: boolean;
  /** Contract "Settings repo": the repo step will run. */
  readonly newRepo?: boolean;
}

/** The counts `This will:` reads. */
export interface ReviewCounts {
  /** The import check's `<n> file(s) would change`; 0 when it found none. */
  readonly changes: number;
  /** Present when the diff ran. */
  readonly diff?: SetupDiff;
}

/** The confirm's default: yes (`Y/n`) or no (`y/N`). */
export type ConfirmKind = "Y/n" | "y/N";

/** Contract "Replace list": the heading of the block. */
const REPLACED_HEADING =
  "These files on this machine will be replaced (each keeps a .bak):";

/** Contract "This will": the block's heading. */
const WILL_HEADING = "This will:";

/** Contract "This will": the files lines that carry no count. */
const MATCH_LINE = "leave every file as it is: this machine matches the repo";
const STOP_LINE = "leave every file as it is";
const KEEP_ALL_LINE =
  "copy this machine's changed files into the repo folder; mksync push sends them for review";
const BOOTSTRAP_LINE =
  "install apps and packages from packages/linux (uses sudo)";

function copyInLine(count: number): string {
  return `copy ${count} file(s) from the repo; files already here keep a .bak`;
}

function copyOutLine(count: number): string {
  return `copy this machine's ${count} changed file(s) into the repo folder; mksync push sends them for review`;
}

/**
 * Contract "Replace list": the block after `Same as:`, one blank line, the
 * heading, then one indented path per line, each line ending in a newline.
 */
export function replacedBlock(paths: readonly string[]): string {
  return `\n${[REPLACED_HEADING, ...paths.map((path) => `  ${escapeControl(path)}`)].join("\n")}\n`;
}

/**
 * Contract "Replace list": with no sync point, answer `backup` and at least
 * one replaced file, setup lists them. A guard block for `?` files follows it.
 */
export function showsReplaced(
  answers: Pick<SetupAnswers, "existing">,
  facts: ReviewFacts,
): boolean {
  return (
    answers.existing === "backup" &&
    !facts.hasSyncPoint &&
    facts.replaced.length > 0
  );
}

/** Contract "Confirm": no is the default after a guard block or the list. */
export function confirmKind(
  answers: Pick<SetupAnswers, "existing">,
  facts: ReviewFacts,
): ConfirmKind {
  return facts.guarded || facts.newRepo === true || showsReplaced(answers, facts)
    ? "y/N"
    : "Y/n";
}

/** Contract "This will": the files lines for the fourth answer. */
function filesLines(
  existing: ExistingAction,
  counts: ReviewCounts,
): readonly string[] {
  switch (existing) {
    case "stop":
      return [STOP_LINE];
    case "backup":
      return [counts.changes === 0 ? MATCH_LINE : copyInLine(counts.changes)];
    case "keep": {
      if (counts.diff === undefined || !counts.diff.ok) {
        return [KEEP_ALL_LINE];
      }
      // Keep exports this machine's own changes: `OUT`, `BOTH` and `?`.
      const out =
        counts.diff.outCount +
        counts.diff.bothCount +
        counts.diff.unknownCount;
      const lines = [
        ...(out > 0 ? [copyOutLine(out)] : []),
        ...(counts.diff.inCount > 0 ? [copyInLine(counts.diff.inCount)] : []),
      ];
      return lines.length === 0 ? [MATCH_LINE] : lines;
    }
    default: {
      const unhandled: never = existing;
      throw new Error(`Unhandled existing action: ${String(unhandled)}`);
    }
  }
}

/** Contract "This will": one line per linked folder answered 1 or 2. */
function linkedLine(profile: string, answer: LinkedAnswer): string[] {
  switch (answer.choice) {
    case 1:
      return [`sync ${escapeControl(answer.path)} on every ${profile} machine`];
    case 2:
      return [`sync ${escapeControl(answer.path)} only here`];
    case 3:
      return [];
    default: {
      const unhandled: never = answer.choice;
      throw new Error(`Unhandled linked answer: ${String(unhandled)}`);
    }
  }
}

/**
 * Contract "This will": the block after the `Machine` line, the heading then
 * one `  - ` line each (repo, record, sign-in, files, bootstrap, linked folders), each
 * ending in a newline.
 */
export function willLines(answers: SetupAnswers, counts: ReviewCounts): string {
  const lines = [
    ...(answers.repo === undefined ? [] : [answers.repo.willLine]),
    `save this machine's record (profile ${answers.profile})`,
    ...(answers.loginOwner === undefined ? [] : [loginLine(answers.loginOwner)]),
    ...filesLines(answers.existing, counts),
    ...(answers.bootstrap === "yes" ? [BOOTSTRAP_LINE] : []),
    ...answers.linked.flatMap((answer) => linkedLine(answers.profile, answer)),
  ];
  return `${WILL_HEADING}\n${lines.map((line) => `  - ${line}\n`).join("")}`;
}

/** Contract "This will": the sign-in line, when the run has a `login` step. */
export function loginLine(owner: string): string {
  return `make git sign in to github.com as ${owner} for the settings repo`;
}

/** A placeholder without its `<` `>`, as `--value KEY=VALUE` names it. */
export function bareKey(placeholder: string): string {
  return placeholder.replace(/^<(.*)>$/, "$1");
}

/** A typed or `--value` answer, which `Same as:` repeats; a guess isn't. */
function isGiven(answer: SetupValueAnswer): boolean {
  return answer.source === "typed" || answer.source.startsWith(FROM_FLAG);
}

/**
 * Windows PowerShell 5.1 can't hand some values to a program intact, so they
 * are left out: one with a `"`, and one with whitespace that ends in `\`,
 * which it quotes as `"…\"` and the program reads as an escaped quote.
 */
function leftOutReason(answer: SetupValueAnswer, os: Os): string | undefined {
  if (os !== "windows") {
    return undefined;
  }
  const { value } = answer;
  if (value.includes('"')) {
    return 'its value holds a "';
  }
  return /\s/.test(value) && value.endsWith("\\")
    ? "its value ends in \\ and holds a space"
    : undefined;
}

function isLeftOut(answer: SetupValueAnswer, os: Os): boolean {
  return leftOutReason(answer, os) !== undefined;
}

/** Contract "`Same as:`": ` --value KEY=VALUE` for every typed or `--value`
 * answer, the token quoted whole when it needs it. */
function valueFlags(answers: readonly SetupValueAnswer[], os: Os): string {
  return answers
    .filter((answer) => isGiven(answer) && !isLeftOut(answer, os))
    .map(
      (answer) =>
        ` --value ${quoteToken(`${bareKey(answer.placeholder)}=${answer.value}`, os)}`,
    )
    .join("");
}

/** Contract "`Same as:`": ` --linked-folder <~/path>=<choice>` for each
 * linked answer that isn't its suggestion, in question order. */
function linkedFlags(linked: readonly LinkedAnswer[], os: Os): string {
  return linked
    .filter((answer) => answer.choice !== answer.suggested)
    .map(
      (answer) =>
        ` --linked-folder ${quoteToken(`${answer.path}=${LINKED_FOLDER_CHOICES[answer.choice - 1]}`, os)}`,
    )
    .join("");
}

/** Contract "`Same as:`": ` --value-layer <KEY>=machine` for each `kept on`
 * answered 2, in question order; `profile` is the suggestion. */
function layerFlags(layers: readonly LayerAnswer[], os: Os): string {
  return layers
    .filter((answer) => answer.layer === "machine")
    .map(
      (answer) =>
        ` --value-layer ${quoteToken(`${bareKey(answer.placeholder)}=machine`, os)}`,
    )
    .join("");
}

/** Contract "`Same as:`": one line after it for each value left out on Windows. */
function valueLeftOut(answers: readonly SetupValueAnswer[], os: Os): string {
  return answers
    .flatMap((answer) => {
      const reason = isGiven(answer) ? leftOutReason(answer, os) : undefined;
      return reason === undefined
        ? []
        : [
            `Same as: leaves out --value ${bareKey(answer.placeholder)} (${reason}).\n`,
          ];
    })
    .join("");
}

/**
 * Contract "`Same as:`": the line, then one `leaves out` line per value
 * Windows quoting can't carry, each ending in a newline.
 */
export function sameAsLine(answers: SetupAnswers, os: Os): string {
  const label =
    answers.label === undefined
      ? ""
      : ` --label ${quoteToken(answers.label, os)}`;
  const reach = answers.reach === undefined ? "" : ` --reach ${answers.reach}`;
  const alias = answers.alias === undefined ? "" : ` --alias ${answers.alias}`;
  const bootstrap =
    answers.bootstrap === "not offered"
      ? ""
      : answers.bootstrap === "yes"
        ? " --bootstrap"
        : " --no-bootstrap";
  return (
    `Same as: mksync setup${answers.repo?.sameAs ?? ""} --profile ${answers.profile}${label}${reach} --${answers.machine.flag} ${answers.machine.name} --claude ${answers.claude} --mode ${answers.mode} --existing ${answers.existing}${alias}${bootstrap}${linkedFlags(answers.linked, os)}${layerFlags(answers.layers, os)}${valueFlags(answers.values, os)}\n` +
    valueLeftOut(answers.values, os)
  );
}
