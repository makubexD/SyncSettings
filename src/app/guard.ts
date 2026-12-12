/**
 * The diff-label rules of pull's guard, shared with setup: which diff lines
 * block an overwrite, and the `IN` / `OUT` / `BOTH` / `?` counts setup's differ line
 * names. Only the parsing lives here; pull and setup keep their own wording.
 */

import type { RunCommand } from "../cli/parse.ts";
import type { MachineChanges } from "../core/plan/types.ts";
import type { DiffLabel } from "../core/plan/diff.ts";
import type { DiffReport, Result } from "./export.ts";

/** Contract "Front door": the heading of each label's group in pull's and
 * push's lists, as `mksync diff` words them. */
const GROUP_HEADINGS: Readonly<Record<DiffLabel, string>> = {
  IN: "Changed in the repo, left alone",
  OUT: "Changed on this machine",
  BOTH: "Changed on both sides",
  "?": "Different from the repo; no sync recorded here yet",
};

/**
 * Contract "Front door": the report's files with one of `labels`, in the
 * diff's form: a heading per label with its count, in `labels` order, then
 * each file by its local path, four spaces in, in the order the diff labelled
 * them. Empty when no file has one of `labels`.
 */
export function groupLines(
  report: DiffReport,
  labels: readonly DiffLabel[],
): readonly string[] {
  return labels.flatMap((label) => {
    const paths = report.labels
      .filter((line) => line.label === label)
      .map(({ path }) => report.locals?.get(path) ?? path);
    return paths.length === 0
      ? []
      : [
          `  ${GROUP_HEADINGS[label]} (${paths.length})`,
          ...paths.map((path) => `    ${path}`),
        ];
  });
}

/** A diff label line the guard stops on: `formatLine` leaves two spaces, the
 * word and one more space. A `?` line comes only without a sync point: no repo
 * version has that file. */
const BLOCKED_LINE = /^ {2}(?:OUT|BOTH|\?) /;

/** Where `formatLine` starts the label: two spaces, the word padded to ten
 * columns, one space (`src/core/status.ts`). */
const LABEL_COLUMN = 13;

const IN_LINE = /^ {2}IN /;

const OUT_LINE = /^ {2}OUT /;

const BOTH_LINE = /^ {2}BOTH /;

const UNKNOWN_LINE = /^ {2}[?] /;

/** The diff's `OUT`, `BOTH` and `?` lines, in the order it printed them. */
export function blockedLines(diff: Result): readonly string[] {
  const lines = `${diff.stdout}${diff.stderr}`.split("\n");
  return lines.filter((line) => BLOCKED_LINE.test(line));
}

/**
 * The repo path of each `OUT`, `BOTH` and `?` line, in the order the diff printed
 * them. Only the label prefix is cut, so a path with spaces comes back whole;
 * a line with any other label gives no path.
 */
export function blockedPaths(lines: readonly string[]): readonly string[] {
  return lines
    .filter((line) => BLOCKED_LINE.test(line))
    .map((line) => line.slice(LABEL_COLUMN));
}

/** The `IN`, `OUT`, `BOTH` and `?` counts a diff printed, for setup's differ
 * line. */
export interface DiffCounts {
  readonly inCount: number;
  readonly outCount: number;
  readonly bothCount: number;
  readonly unknownCount: number;
}

/** Count the diff's `IN`, `OUT`, `BOTH` and `?` label lines. */
export function diffCounts(diff: Result): DiffCounts {
  let inCount = 0;
  let outCount = 0;
  let bothCount = 0;
  let unknownCount = 0;
  for (const line of `${diff.stdout}${diff.stderr}`.split("\n")) {
    if (IN_LINE.test(line)) {
      inCount += 1;
    } else if (OUT_LINE.test(line)) {
      outCount += 1;
    } else if (BOTH_LINE.test(line)) {
      bothCount += 1;
    } else if (UNKNOWN_LINE.test(line)) {
      unknownCount += 1;
    }
  }
  return { inCount, outCount, bothCount, unknownCount };
}

/**
 * Whether the guard's diff can tell which side changed each file. One that
 * failed can't, nor one that left a file out for a missing value: that file
 * can hold this machine's change. Pull's guard, setup's and the dropped line
 * all read this one rule.
 */
export function diffCanTell(diff: Result): boolean {
  const needsValue = (diff.diff?.skipped.length ?? 0) > 0;
  return (diff.code === 0 || diff.code === 3) && !needsValue;
}

/**
 * Contract "Import", the dropped line: the files a forced overwrite would drop
 * this machine's changes from, read from the diff the guard ran; every file
 * when the diff can't tell.
 */
export function machineChangesOf(diff: Result): MachineChanges {
  return diffCanTell(diff) ? blockedPaths(blockedLines(diff)) : "all";
}

/** A pull child's `import`: the check (`--check`) or the forced apply. Setup's
 * differ line runs the same check. `yes` carries pull's `--yes`, under which no
 * suggest source runs. */
export function pullImportCommand(
  check: boolean,
  force: boolean,
  only: readonly string[],
  yes = false,
): RunCommand {
  return {
    kind: "run",
    command: "import",
    force,
    preview: false,
    check,
    resetValues: false,
    yes,
    only,
  };
}

/** A child's `export --diff`, narrowed to the pulled or picked paths. Setup's
 * guard runs the same diff over every path. `conflicts` asks for the conflict
 * blocks too, in the result's `diff`. */
export function diffCommand(
  only: readonly string[],
  conflicts = false,
  view = false,
): RunCommand {
  return {
    kind: "run",
    command: "export",
    force: false,
    preview: false,
    check: false,
    resetValues: false,
    yes: false,
    diff: true,
    ...(conflicts ? { conflicts: true } : {}),
    ...(view ? { view: true } : {}),
    only,
  };
}
