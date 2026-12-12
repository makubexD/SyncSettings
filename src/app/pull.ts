/**
 * `mksync pull` (contract "Front door", the pull row and the guard): refuse
 * unsent changes, fetch and fast-forward, then the import check and, unless
 * declined, the import. Mirrors `scripts/linux/front.sh` `front_pull`, with
 * plan decision 7: the program is the same binary before and after the
 * fast-forward, so it reads the config again through the children instead of
 * re-running itself.
 *
 * Every effect is a dependency, so the flow is testable without git, a
 * terminal or a repo.
 */

import { DEFAULT_NO } from "../core/answer.ts";
import type { SyncPointWrite } from "./commit.ts";
import type { AnswerDefaults } from "../core/answer.ts";
import { writeLines } from "./export.ts";
import type { Result } from "./export.ts";
import type { MachineChanges } from "../core/plan/types.ts";
import {
  blockedLines,
  diffCanTell,
  groupLines,
  machineChangesOf,
} from "./guard.ts";

/** What the parsed command asks a pull to do. */
export interface PullInput {
  readonly yes: boolean;
  readonly force: boolean;
  readonly paths: readonly string[];
}

/** What a pull runs; `only` is the pull's picked paths. */
export interface PullDeps {
  /** Ask every value this machine syncs that nothing fills and save every
   * known one, as push does (contract "Push asks"); an unanswered question
   * goes on. A stop's result (a refused write), or `undefined` to go on. */
  readonly askValues: () => Promise<Result | undefined>;
  /** `import --check`. */
  readonly runCheck: (only: readonly string[]) => Promise<Result>;
  /** `export --diff`. */
  readonly runDiff: (only: readonly string[]) => Promise<Result>;
  /** `import --force`; `machineChanges` names the files whose overwrite
   * drops this machine's changes (contract "Import", the dropped line). */
  readonly runImport: (
    only: readonly string[],
    machineChanges?: MachineChanges,
  ) => Promise<Result>;
  /** The status's porcelain count of the sync paths. */
  readonly unsent: () => Promise<number>;
  /** `git fetch -q origin master`, then the fast-forward. */
  readonly fetchAndFastForward: () => Promise<FetchResult>;
  readonly hasSyncPoint: () => Promise<boolean>;
  /** The clone's `HEAD` when it is clean and at origin, as push reads it. */
  readonly cleanHead: () => Promise<string | undefined>;
  /** Record `sha` as the sync point: the warning a failed write prints, or
   * the line a refused one stops with. */
  readonly recordSyncPoint: (sha: string) => SyncPointWrite;
  /** Print `question` and read one yes/no answer; `answers` says what an
   * empty answer and end of input mean. */
  readonly ask: (question: string, answers: AnswerDefaults) => Promise<boolean>;
  /** Write a result's stdout and stderr now, so a question follows them. */
  readonly print: (shown: Result) => void;
  /** The clone is on `master` with an `origin` remote. */
  readonly cloneReady: () => Promise<boolean>;
  /** Stdin and stdout are a terminal, so an empty answer was typed by someone
   * who saw the question (plan Decided 4). */
  readonly terminal: boolean;
}

/** A git step's outcome; `message` is the line to print when it failed,
 * `pulled` the commits the fast-forward took. */
export interface FetchResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly pulled?: number;
  /** The fetch itself failed (origin not reached), not the fast-forward. */
  readonly offline?: boolean;
}

/** `front_require_clone pull`. */
const CLONE_ERROR =
  "ERROR: pull needs the repo clone on master with an origin remote.\n";

/** `front_pull`'s unsent refusal, before any fetch. */
const UNSENT_ERROR =
  "ERROR: the repo has changes not sent yet; run mksync push first, or git restore them.\n";

/** `front_pull`'s fetch failure, when the caller gives no message. */
const FETCH_ERROR = "ERROR: could not reach origin.";

/** `front_pull`'s count line, printed right after the fast-forward. */
function pulledLine(count: number): string {
  return `  Pulled ${count} commit(s).\n`;
}

/** A diff that can't say which side is newer. */
const COULD_NOT_TELL =
  "  ERROR: could not tell which side is newer; run mksync diff to see why, or mksync pull --force.\n";

/** The apply question, after the guard passed: nothing here is newer, so an
 * empty answer applies, but only at a terminal; piped, a stray newline is no.
 * End of input is still no: nobody is there to answer. */
const APPLY_QUESTION = "  Apply these changes? [Y/n] ";

function applyAnswers(terminal: boolean): AnswerDefaults {
  return { empty: terminal, end: false };
}

/** The apply question under `--force`, which skips the guard: only a typed
 * yes applies. */
const FORCE_QUESTION = "  Apply these changes? [y/N] ";

/** The labels a plain pull stops on, in the order `mksync diff` groups them:
 * each would lose this machine's version. */
const BLOCKING_LABELS = ["OUT", "BOTH", "?"] as const;

/** What a declined question prints, exit 0. */
const NOTHING_APPLIED = "  Nothing applied.\n";

/** Contract "Front door", pull: the two lines for the labels that would be
 * overwritten. Without a sync point only a `?` file blocks: no repo version
 * has it. */
function overwriteError(count: number, hasSyncPoint: boolean): string {
  const reason = hasSyncPoint
    ? "changed on this machine since the last sync"
    : "hold changes no repo version has";
  return (
    `  ERROR: ${count} file(s) ${reason}, and a pull would overwrite them.\n` +
    "  Run mksync diff to review; it lists the command for each file.\n"
  );
}

/** What is left to print once a question has flushed the output before it. */
const NOTHING_LEFT: Result = { code: 0, stdout: "", stderr: "" };

/** Print what the pull has shown so far, then ask: the prompt must follow it. */
function askAfter(
  deps: PullDeps,
  shown: Result,
  question: string,
  answers: AnswerDefaults,
): Promise<boolean> {
  deps.print(shown);
  return deps.ask(question, answers);
}

/** A failure the flow stops on before any child runs. */
function refusal(message: string): Result {
  return { code: 1, stdout: "", stderr: message };
}

/** A result with what the pull printed before the child ran, in front of it. */
function prefixed(prefix: string, result: Result): Result {
  return prefix === "" ? result : { ...result, stdout: prefix + result.stdout };
}

/** What a child printed, appended to what the pull printed before it. */
function append(
  before: Result,
  after: Result,
  extraStdout = "",
  extraStderr = "",
): Result {
  return {
    code: after.code,
    stdout: before.stdout + after.stdout + extraStdout,
    stderr: before.stderr + after.stderr + extraStderr,
  };
}

/**
 * Run `mksync pull` end to end, stopping at the first failure. The import
 * check's output prints as it comes; the guard asks the diff only which labels
 * block and prints those. The apply question is skipped under `--yes`.
 */
export async function executePull(
  input: PullInput,
  deps: PullDeps,
): Promise<Result> {
  const only = input.paths;

  if (!(await deps.cloneReady())) {
    return refusal(CLONE_ERROR);
  }
  if ((await deps.unsent()) > 0) {
    return refusal(UNSENT_ERROR);
  }
  const fetched = await deps.fetchAndFastForward();
  if (!fetched.ok) {
    return refusal(`${fetched.message ?? FETCH_ERROR}\n`);
  }

  // The fast-forward's count prints before the check reads the new files.
  const pulled = fetched.pulled ?? 0;
  let countLine = pulled > 0 ? pulledLine(pulled) : "";

  // Contract "Front door", pull: the check and the guard's diff need every
  // value, so an interactive pull asks them first, after the count. `--yes`
  // asks nothing.
  if (!input.yes) {
    if (countLine !== "") {
      deps.print({ code: 0, stdout: countLine, stderr: "" });
      countLine = "";
    }
    const stopped = await deps.askValues();
    if (stopped !== undefined) {
      return stopped;
    }
  }

  const check = prefixed(countLine, await deps.runCheck(only));
  if (check.code === 0) {
    // Nothing to overwrite, but a full import still records the sync point.
    if (only.length === 0) {
      return append(check, await deps.runImport([]));
    }
    return check;
  }
  if (check.code !== 3) {
    return check;
  }

  // A pull overwrites this machine's version of every changed file, so ask
  // the diff which side changed them first. OUT, BOTH and ? would be lost;
  // with no sync point the diff reads the repo's history. `--force` never
  // stops on it and prints none of it: the diff only names the files whose
  // overwrite drops this machine's lines (contract "Import").
  let machineChanges: MachineChanges | undefined;
  if (input.force) {
    machineChanges = machineChangesOf(await deps.runDiff(only));
  } else {
    const hasSyncPoint = await deps.hasSyncPoint();
    const diff = await deps.runDiff(only);
    if (!diffCanTell(diff)) {
      return {
        code: 1,
        stdout: check.stdout,
        stderr: check.stderr + COULD_NOT_TELL,
      };
    }
    // The diff's lines decide; its report, when it has one, names the files.
    const blocked = blockedLines(diff);
    if (blocked.length > 0) {
      const shown =
        diff.diff === undefined
          ? blocked
          : groupLines(diff.diff, BLOCKING_LABELS);
      return {
        code: 1,
        stdout:
          check.stdout +
          writeLines(shown) +
          writeLines(diff.diff?.conflictLines ?? []),
        stderr: check.stderr + overwriteError(blocked.length, hasSyncPoint),
      };
    }
  }

  if (!input.yes) {
    const asked = input.force
      ? askAfter(deps, check, FORCE_QUESTION, DEFAULT_NO)
      : askAfter(deps, check, APPLY_QUESTION, applyAnswers(deps.terminal));
    if (!(await asked)) {
      return { code: 0, stdout: NOTHING_APPLIED, stderr: "" };
    }
    return recordWhenWhole(
      only,
      append(NOTHING_LEFT, await deps.runImport(only, machineChanges)),
      deps,
    );
  }
  return recordWhenWhole(
    only,
    append(check, await deps.runImport(only, machineChanges)),
    deps,
  );
}

/**
 * Contract "Front door", pull: a pull of picked paths records no sync point,
 * unless its import left the whole machine matching the repo; then it records
 * one as a full pull would, with no line of its own, as push does when there
 * is nothing to send.
 */
async function recordWhenWhole(
  only: readonly string[],
  imported: Result,
  deps: PullDeps,
): Promise<Result> {
  if (only.length === 0 || imported.code !== 0) {
    return imported;
  }
  const whole = await deps.runCheck([]);
  if (whole.code !== 0) {
    return imported;
  }
  const head = await deps.cleanHead();
  if (head === undefined) {
    return imported;
  }
  const written = deps.recordSyncPoint(head);
  if (written.refused !== undefined) {
    return {
      ...imported,
      code: 1,
      stderr: `${imported.stderr}${written.refused}\n`,
    };
  }
  return { ...imported, stdout: imported.stdout + written.warning };
}
