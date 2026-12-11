/**
 * Contract "`mksync diff` for people": the diff's verdicts as plain groups,
 * each file by its local path with its changed lines, then the commands that
 * apply. Pure: the caller reads the trees and diffs the files.
 */

import { formatLine } from "../status.ts";
import { needsValueNote } from "./check.ts";
import type { DiffHeader, DiffLabel, DiffText } from "./diff.ts";
import {
  DIFF_AGREE,
  DIFF_DASHES,
  diffHeaderLines,
  needValueLine,
} from "./diff.ts";
import type { ValueGap } from "./export.ts";
import { ONLY_WARNING } from "./run.ts";

/** One changed layer file of a label: its layer's name when the entry is
 * layered, and its body lines as the conflict block shows them. */
export interface ViewBody {
  readonly layer: string | undefined;
  readonly lines: readonly string[];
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

export interface DiffViewInput {
  readonly header: DiffHeader;
  readonly files: readonly ViewFile[];
  readonly skipped: readonly ValueGap[];
  readonly onlyGiven: boolean;
  /** A pull-only machine is never told to push. */
  readonly pullOnly: boolean;
}

const FILE_INDENT = "    ";

const BODY_INDENT = "      ";

/** The note that follows a group's heading, three spaces after it. */
const NOTE_GAP = "   ";

const PRIVATE_ONLY = `${BODY_INDENT}the change is in a layer kept on this machine; not shown`;

const ACTIONS_TITLE = "  What you can do";

/** A placeholder for a command that names more than one file. */
const ANY_FILE = "<file>";

/** The groups in the order they print, with their headings and notes. */
const GROUPS: readonly {
  readonly label: DiffLabel;
  readonly heading: (count: number) => string;
  readonly note: string;
}[] = [
  {
    label: "IN",
    heading: (n) => `Changed in the repo, not on this machine yet (${n})`,
    note: "+ is the repo's",
  },
  {
    label: "OUT",
    heading: (n) => `Changed on this machine, not in the repo yet (${n})`,
    note: "+ is this machine's",
  },
  {
    label: "BOTH",
    heading: (n) => `Changed on both sides; you decide (${n})`,
    note: "+ is this machine's",
  },
  {
    label: "?",
    heading: (n) => `Different from the repo; no sync recorded here yet (${n})`,
    note: "+ is this machine's",
  },
];

/** One row of "What you can do": when it applies and what it prints. */
interface ActionRow {
  readonly labels: readonly DiffLabel[];
  readonly pushes: boolean;
  readonly command: (file: string) => string;
  readonly text: string;
}

const ACTIONS: readonly ActionRow[] = [
  {
    labels: ["IN"],
    pushes: false,
    command: () => "mksync pull",
    text: "take the repo's changes",
  },
  {
    labels: ["OUT", "?"],
    pushes: true,
    command: () => "mksync push",
    text: "send this machine's changes to the repo (opens a PR)",
  },
  {
    labels: ["BOTH"],
    pushes: true,
    command: (file) => `mksync push --force ${file}`,
    text: "send this machine's version over the repo's",
  },
  {
    labels: ["OUT", "BOTH", "?"],
    pushes: false,
    command: (file) => `mksync pull --force ${file}`,
    text: "put the repo's version back here (keeps a .bak)",
  },
];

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
  }
  return lines;
}

/** "What you can do": the rows that apply, the commands padded to align. */
function actionLines(
  files: readonly ViewFile[],
  pullOnly: boolean,
): readonly string[] {
  const rows = ACTIONS.filter((row) => !(pullOnly && row.pushes))
    .map((row) => {
      const covered = files.filter((file) => row.labels.includes(file.label));
      const only = covered.length === 1 ? covered[0] : undefined;
      return covered.length === 0
        ? undefined
        : { command: row.command(only?.local ?? ANY_FILE), text: row.text };
    })
    .filter((row) => row !== undefined);
  if (rows.length === 0) {
    return [];
  }
  const width = Math.max(...rows.map((row) => row.command.length)) + 2;
  return [
    ACTIONS_TITLE,
    ...rows.map((row) => `    ${row.command.padEnd(width)}${row.text}`),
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
  const skipped = [...input.skipped]
    .map((gap) => ({ path: gap.label, gap }))
    .sort(byPath);
  for (const { gap } of skipped) {
    lines.push(
      formatLine("SKIPPED", gap.label, needsValueNote(gap.placeholder)),
    );
  }
  if (skipped.length > 0) {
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
  if (input.onlyGiven && nothing) {
    lines.push(ONLY_WARNING);
  }
  lines.push(DIFF_DASHES, "");
  if (nothing) {
    lines.push(`  ${DIFF_AGREE}`, "");
    return { lines, exit: 0 };
  }
  const actions = actionLines(input.files, input.pullOnly);
  lines.push(...actions);
  if (skipped.length > 0) {
    if (actions.length > 0) {
      lines.push("");
    }
    lines.push(needValueLine(skipped.length));
  }
  lines.push("");
  return { lines, exit: 3 };
}
