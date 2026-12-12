/**
 * Contract "`mksync diff` for people": the diff's verdicts as plain groups,
 * each file by its local path with its changed lines, then the commands that
 * apply. Pure: the caller reads the trees and diffs the files.
 */

import type { DiffHeader, DiffLabel, DiffText } from "./diff.ts";
import {
  DIFF_AGREE,
  DIFF_DASHES,
  DIFF_NO_SYNC_HINT,
  DIFF_NO_SYNC_NOTE,
  diffHeaderLines,
  needValueLine,
} from "./diff.ts";

/** One changed layer file of a label: its layer's name when the entry is
 * layered, and its body lines as the conflict block shows them. */
export interface ViewBody {
  readonly layer: string | undefined;
  readonly lines: readonly string[];
  /** One side ends lines in CRLF and the other doesn't, so lines that read
   * the same can still show as changed. */
  readonly endingsDiffer: boolean;
}

/** One label as the view prints it. */
export interface ViewFile {
  readonly label: DiffLabel;
  /** The label's repo path: the sort key, as the labels sort. */
  readonly path: string;
  /** The local path the file is named by (`~/.gitconfig`). */
  readonly local: string;
  /** Empty when the change is only in a private layer. */
  readonly bodies: readonly ViewBody[];
}

/** A file the diff left out because a placeholder has no value. */
export interface ViewGap {
  /** The gap's repo path: the sort key, as the labels sort. */
  readonly path: string;
  /** The local path the file is named by. */
  readonly local: string;
  /** The first placeholder nothing fills. */
  readonly placeholder: string;
}

export interface DiffViewInput {
  readonly header: DiffHeader;
  readonly files: readonly ViewFile[];
  readonly skipped: readonly ViewGap[];
  readonly onlyGiven: boolean;
  /** A pull-only machine is never told to push. */
  readonly pullOnly: boolean;
  /** A work machine, whose push keeps changes to shared settings in its
   * profile: the profile's name, and whether that profile is kept in this
   * machine's state folder rather than the repo. */
  readonly keptIn?: KeptIn | undefined;
}

/** Where a work machine's push keeps changes to shared settings. */
export interface KeptIn {
  readonly profile: string;
  readonly here: boolean;
}

const FILE_INDENT = "    ";

const BODY_INDENT = "      ";

/** The note that follows a group's heading, three spaces after it. */
const NOTE_GAP = "   ";

const PRIVATE_ONLY = `${BODY_INDENT}the change is in a profile or machine layer; not shown`;

const ACTIONS_TITLE = "  What you can do";

/** Picked paths that all match the repo. */
const PICKED_AGREE = "  The picked file(s) match the repo.";

/** A command row names each file up to this many, then one row with `PATH`. */
export const MAX_FILE_ROWS = 5;

/** The word a row prints for "one of the files above" past `MAX_FILE_ROWS`. */
const ANY_FILE = "PATH";

const ANY_FILE_NOTE = "    (PATH is one of the files listed above)";

const PULL_ONLY_NOTE =
  "    (this machine only takes changes from the repo; changes made here are not sent)";

const ENDINGS_NOTE = `${BODY_INDENT}(some lines differ only in their line endings: Windows CRLF on one side, LF on the other)`;

/** Contract "Move a change": what a work machine's push does with a change
 * to shared settings, under the push rows. */
function keptInNote(keptIn: KeptIn): string {
  return keptIn.here
    ? `    (push keeps changes to shared settings in profile ${keptIn.profile}; while the repo is public, it stays on this machine and no PR opens)`
    : `    (push keeps changes to shared settings in profile ${keptIn.profile}; its PR changes only that profile)`;
}

const HAND_MERGE_NOTE =
  "    To keep parts of both: edit the file by hand, then mksync push --force on it.";

/** Characters a shell would split or expand: such a path prints quoted. */
const NEEDS_QUOTES = /[\s"'`$&;|<>()*?![\]{}#\\]/;

/** The group of files that need a value first; it prints before the others. */
function needsValueHeading(count: number): string {
  return `  Needs a value before it can sync (${count})${NOTE_GAP}(mksync push or pull asks for it)`;
}

/** The groups in the order they print, with their headings and notes. */
const GROUPS: readonly {
  readonly label: DiffLabel;
  readonly heading: (count: number) => string;
  readonly note: string;
}[] = [
  {
    label: "IN",
    heading: (n) => `Changed in the repo, not on this machine yet (${n})`,
    note: "(+ the repo, - this machine)",
  },
  {
    label: "OUT",
    heading: (n) => `Changed on this machine, not in the repo yet (${n})`,
    note: "(+ this machine, - the repo)",
  },
  {
    label: "BOTH",
    heading: (n) => `Changed on both sides; you decide (${n})`,
    note: "(+ this machine, - the repo)",
  },
  {
    label: "?",
    heading: (n) => `Different from the repo; no sync recorded here yet (${n})`,
    note: "(+ this machine, - the repo)",
  },
];

/** One kind of row in "What you can do". */
interface ActionRow {
  readonly labels: readonly DiffLabel[];
  readonly pushes: boolean;
  /** `each`: one row per file (up to `MAX_FILE_ROWS`); `one`: a single row,
   * naming the file when only one is covered. */
  readonly rows: "each" | "one";
  /** `alone`: only when every changed file is an `IN` one; `mixed`: only
   * when another file blocks a plain pull. Absent: always. */
  readonly when?: "alone" | "mixed";
  readonly command: (file: string | undefined) => string;
  readonly text: (file: string | undefined) => string;
  /** The text on a work machine, whose push may keep the change in its
   * profile instead of sending it to everyone. */
  readonly keptText?: (file: string | undefined) => string;
}

/** The rows in the order they print: taking before sending, and the safe
 * `pull --force` (it keeps a `.bak`) before `push --force`. */
const ACTIONS: readonly ActionRow[] = [
  {
    labels: ["IN"],
    pushes: false,
    rows: "one",
    when: "alone",
    command: () => "mksync pull",
    text: () => "take the repo's changes",
  },
  {
    // A plain pull refuses while an OUT, BOTH or ? file is there: name the
    // repo's files, which a pull of picked files takes.
    labels: ["IN"],
    pushes: false,
    rows: "each",
    when: "mixed",
    command: (file) => `mksync pull ${file ?? ANY_FILE}`,
    text: () => "take this file from the repo",
  },
  {
    labels: ["OUT", "?"],
    pushes: true,
    rows: "one",
    command: (file) =>
      file === undefined ? "mksync push" : `mksync push ${file}`,
    text: (file) =>
      file === undefined
        ? "send this machine's changes to the repo (opens a PR)"
        : "send this file to the repo (opens a PR)",
    keptText: (file) =>
      file === undefined
        ? "save this machine's changes"
        : "save this file's changes",
  },
  {
    labels: ["OUT", "BOTH", "?"],
    pushes: false,
    rows: "each",
    command: (file) => `mksync pull --force ${file ?? ANY_FILE}`,
    text: () => "put the repo's version back here (keeps a .bak)",
  },
  {
    labels: ["BOTH"],
    pushes: true,
    rows: "each",
    command: (file) => `mksync push --force ${file ?? ANY_FILE}`,
    text: () => "replace the repo's version with this machine's (opens a PR)",
    keptText: () => "keep this machine's version over the repo's",
  },
];

/** A local path as a command argument: quoted when a shell would split it.
 * mksync expands `~` itself, so a quoted `~` still works. */
export function shellPath(path: string): string {
  if (!NEEDS_QUOTES.test(path)) {
    return path;
  }
  return `"${path.replace(/(["\\$`])/g, "\\$1")}"`;
}

/** The lines of one file: its local path, then each body under its layer. */
function fileLines(file: ViewFile): readonly string[] {
  const lines = [`${FILE_INDENT}${file.local}`];
  if (file.bodies.length === 0) {
    lines.push(PRIVATE_ONLY);
  }
  for (const body of file.bodies) {
    if (body.layer !== undefined) {
      lines.push(`${BODY_INDENT}${body.layer}`);
    }
    lines.push(...body.lines.map((line) => `${FILE_INDENT}${line}`));
    if (body.endingsDiffer) {
      lines.push(ENDINGS_NOTE);
    }
  }
  return lines;
}

/** One printed row before padding. */
interface Row {
  readonly command: string;
  readonly text: string;
}

/** The rows of one action for the files it covers. */
function rowsOf(
  action: ActionRow,
  covered: readonly ViewFile[],
  kept: boolean,
): readonly Row[] {
  if (covered.length === 0) {
    return [];
  }
  const text = (kept ? action.keptText : undefined) ?? action.text;
  const paths = covered.map((file) => shellPath(file.local));
  const single = paths.length === 1 ? paths[0] : undefined;
  if (action.rows === "one" || paths.length > MAX_FILE_ROWS) {
    const file = action.rows === "one" ? single : undefined;
    return [{ command: action.command(file), text: text(file) }];
  }
  return paths.map((path) => ({
    command: action.command(path),
    text: text(path),
  }));
}

/** "What you can do": the rows that apply, the commands padded to align, and
 * the notes they need. */
function actionLines(
  files: readonly ViewFile[],
  pullOnly: boolean,
  keptIn: KeptIn | undefined,
): readonly string[] {
  const mixed = files.some((file) => file.label !== "IN");
  const applies = (action: ActionRow): boolean =>
    !(pullOnly && action.pushes) &&
    (action.when === undefined || (action.when === "mixed") === mixed);
  const rows = ACTIONS.filter(applies).flatMap((action) =>
    rowsOf(
      action,
      files.filter((file) => action.labels.includes(file.label)),
      keptIn !== undefined,
    ),
  );
  if (rows.length === 0) {
    return [];
  }
  const width = Math.max(...rows.map((row) => row.command.length)) + 2;
  const notes: string[] = [];
  if (rows.some((row) => row.command.endsWith(` ${ANY_FILE}`))) {
    notes.push(ANY_FILE_NOTE);
  }
  if (!pullOnly && files.some((file) => file.label === "BOTH")) {
    notes.push(HAND_MERGE_NOTE);
  }
  if (pullOnly && files.some((file) => file.label !== "IN")) {
    notes.push(PULL_ONLY_NOTE);
  }
  if (
    !pullOnly &&
    keptIn !== undefined &&
    files.some((file) => file.label !== "IN")
  ) {
    notes.push(keptInNote(keptIn));
  }
  return [
    ACTIONS_TITLE,
    ...rows.map((row) => `    ${row.command.padEnd(width)}${row.text}`),
    ...notes,
  ];
}

/** Sort by the label's repo path, by code unit, as the labels sort. */
function byPath(a: { readonly path: string }, b: { readonly path: string }) {
  if (a.path === b.path) {
    return 0;
  }
  return a.path < b.path ? -1 : 1;
}

/**
 * The view's lines after the title, and its exit code: 0 when nothing differs
 * and no file was skipped, 3 otherwise, as `diffText`.
 */
export function diffView(input: DiffViewInput): DiffText {
  const lines: string[] = [...diffHeaderLines(input.header), ""];
  const skipped = [...input.skipped].sort(byPath);
  if (skipped.length > 0) {
    lines.push(needsValueHeading(skipped.length), "");
    for (const gap of skipped) {
      lines.push(`${FILE_INDENT}${gap.local}  (needs ${gap.placeholder})`);
    }
    lines.push("");
  }
  for (const group of GROUPS) {
    const files = input.files
      .filter((file) => file.label === group.label)
      .sort(byPath);
    if (files.length === 0) {
      continue;
    }
    lines.push(`  ${group.heading(files.length)}${NOTE_GAP}${group.note}`, "");
    for (const file of files) {
      lines.push(...fileLines(file), "");
    }
  }
  const nothing = input.files.length === 0 && skipped.length === 0;
  lines.push(DIFF_DASHES, "");
  if (nothing) {
    lines.push(input.onlyGiven ? PICKED_AGREE : `  ${DIFF_AGREE}`, "");
    return { lines, exit: 0 };
  }
  const actions = actionLines(input.files, input.pullOnly, input.keptIn);
  lines.push(...actions);
  if (input.header.lastSync === undefined && input.files.length > 0) {
    lines.push("", `  ${DIFF_NO_SYNC_NOTE}`, `  ${DIFF_NO_SYNC_HINT}`);
  }
  if (skipped.length > 0) {
    if (actions.length > 0) {
      lines.push("");
    }
    lines.push(needValueLine(skipped.length));
  }
  lines.push("");
  return { lines, exit: 3 };
}
