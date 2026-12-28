/**
 * `mksync setting revert` (contract "mksync setting revert"): the import's
 * plan for one file, narrowed to the named key, and the values its preview
 * prints.
 */

import type { Values } from "../values/sanitize.ts";
import { parseKeyedBytes } from "../merge/json.ts";
import { heldDiffers, withHeldKeys } from "./held.ts";
import type { HoldEntry } from "./held.ts";
import { gitKeyCell, jsonCellText, listedPaths } from "./settings.ts";
import type { FileStep, RunPlan, StepAction } from "./types.ts";

/** The preview's word for a side that doesn't set the key. */
export const NO_VALUE = "(none)";

const ARRAY_SUFFIX = "[]";

const CRLF = "\r\n";

/** The run's past-tense words as the preview (the check) prints them. */
const PREVIEW_WORDS: Readonly<Record<string, string>> = {
  CREATED: "CREATE",
  UPDATED: "UPDATE",
};

/** Where a run line's note starts: two spaces and a parenthesis. */
const NOTE_START = "  (";

/** A run's status line as the preview prints it: the check's word and the
 * label one space apart, without the indent, padding or note. */
function previewLine(line: string): string {
  const trimmed = line.trim();
  const space = trimmed.search(/\s/u);
  if (space < 0) {
    return trimmed;
  }
  const word = trimmed.slice(0, space);
  const rest = trimmed.slice(space).trimStart();
  const note = rest.indexOf(NOTE_START);
  const label = note < 0 ? rest : rest.slice(0, note);
  return `${PREVIEW_WORDS[word] ?? word} ${label}`;
}

/**
 * What one side holds at `key`, as the listing prints a cell: the sanitized
 * compact value, cut; `(none)` when it doesn't set the key.
 */
export function revertCell(
  entry: HoldEntry,
  bytes: Uint8Array | undefined,
  key: string,
  values: Values,
): string {
  if (bytes === undefined) {
    return NO_VALUE;
  }
  if (entry.merge === "gitconfig") {
    return gitKeyCell(bytes, key, values) ?? NO_VALUE;
  }
  const arrayKeys = entry.arrayKeys ?? {};
  const value = parseKeyedBytes(bytes, arrayKeys);
  if (value === undefined) {
    return NO_VALUE;
  }
  const listed = listedPaths(value, arrayKeys).get(key) ?? {
    keyPath: [key.endsWith(ARRAY_SUFFIX) ? key.slice(0, -ARRAY_SUFFIX.length) : key],
    array: key.endsWith(ARRAY_SUFFIX),
  };
  return jsonCellText(value, listed, values) ?? NO_VALUE;
}

/** What reverting one file comes to. */
export type RevertOutcome =
  | { readonly kind: "already" }
  | { readonly kind: "unreadable" }
  | {
      readonly kind: "revert";
      /** Only the file's own step: no values saved, no sync point. */
      readonly plan: RunPlan;
      /** The import's status line for the file, as the preview prints it. */
      readonly line: string;
      /** Whether the old file is kept as `<file>.bak` first. */
      readonly backup: boolean;
    };

/** Whether a step writes this machine's copy: the named file for a key, any
 * file or dconf load of the entry for a whole file (`dir` and `dconf`). */
function writesLocal(
  step: FileStep,
  localPath: string,
  key: string | undefined,
): boolean {
  return step.actions.some(({ action }) =>
    key === undefined
      ? action.kind === "writeLocal" || action.kind === "dconfLoad"
      : action.kind === "writeLocal" && action.path === localPath,
  );
}

/**
 * The import plan `plan` (for this one entry) narrowed to the step that
 * writes `localPath`, or with no key the entry's first writing step; with a
 * `key`, that step writes the local file with only that key as the import
 * would write it. Already the repo's when the import writes nothing there, or
 * the key is the same on both sides.
 */
export function revertedPlan(
  plan: RunPlan,
  localPath: string,
  entry: HoldEntry,
  key: string | undefined,
  local: Uint8Array | undefined,
): RevertOutcome {
  // A local file its kind can't read is refused first: the import may plan
  // nothing for it, which would read as already the repo's.
  if (
    key !== undefined &&
    local !== undefined &&
    withHeldKeys(entry, local, local, [key], "\n") === undefined
  ) {
    return { kind: "unreadable" };
  }
  const step = plan.steps.find((candidate) =>
    writesLocal(candidate, localPath, key),
  );
  if (step === undefined) {
    return { kind: "already" };
  }
  let actions: readonly StepAction[] = step.actions;
  if (key !== undefined && local !== undefined) {
    let failed = false;
    let same = false;
    actions = step.actions.map((item) => {
      const { action } = item;
      if (action.kind !== "writeLocal" || action.path !== localPath) {
        return item;
      }
      if (heldDiffers(entry, action.bytes, local, { whole: false, keys: [key] }) === 0) {
        same = true;
        return item;
      }
      const eol = new TextDecoder().decode(action.bytes).includes(CRLF) ? CRLF : "\n";
      const bytes = withHeldKeys(entry, local, action.bytes, [key], eol);
      if (bytes === undefined) {
        failed = true;
        return item;
      }
      return { ...item, action: { ...action, bytes } };
    });
    if (same) {
      return { kind: "already" };
    }
    if (failed) {
      return { kind: "unreadable" };
    }
  }
  const narrowed: FileStep = { ...step, actions };
  return {
    kind: "revert",
    plan: {
      steps: [narrowed],
      finish: [],
      lines: plan.lines,
      summary: { kind: "none" },
      code: 0,
    },
    line: previewLine(plan.lines[step.line] ?? ""),
    backup: actions.some(({ action }) => action.kind === "backup"),
  };
}
