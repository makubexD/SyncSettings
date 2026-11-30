import { selectEntries } from "../layers/select.ts";
import { formatLine, STATUS_WORDS } from "../status.ts";
import { importChangeLines } from "./changes.ts";
import { groupBlock } from "./groups.ts";
import { planImport } from "./import.ts";
import { scopeFor } from "./pick.ts";
import { refWarnings } from "./refs.ts";
import { renderRun } from "./run.ts";
import { NO_FAILURES } from "./types.ts";
import type { ChangeLine, Plan, RunPlan, Snapshot } from "./types.ts";

const DASHES = "  --------------------------------------------------";

/** The note of a file whose placeholder has no value (contract "Import check"). */
export function needsValueNote(placeholder: string): string {
  return `needs ${placeholder}: mksync push or pull asks for it`;
}

const ERROR_HINT = "see the ERROR lines above";

/** The word width `formatLine` pads to; CREATE and UPDATE use the same layout. */
const CHECK_WORD_WIDTH = 10;

/** A value that no real file holds, so a flagged entry never reads as unchanged. */
const MISSING_SENTINEL = "\u0000mksync-needs-values:";
/** The sentinel as a JSON value prints it in a change line. */
const ESCAPED_SENTINEL = MISSING_SENTINEL.replace("\u0000", "\\u0000");

const STATUS_LINE = new RegExp(
  `^ {2}(${STATUS_WORDS.join("|")}) +(.+?)(?: {2}\\(.*\\))?$`,
);

interface ImportForCheck {
  readonly plan: RunPlan;
  readonly unresolved: ReadonlySet<string>;
}

interface CheckedBody {
  readonly lines: readonly string[];
  readonly changes: number;
  readonly errors: number;
}

/** CREATE and UPDATE are check words, so `formatLine`'s type does not take them. */
function checkLine(word: "CREATE" | "UPDATE", label: string): string {
  return `  ${word.padEnd(CHECK_WORD_WIDTH)} ${label}`;
}

/**
 * The import plan the check reads its decisions from. An import stops on the
 * first placeholder with no value; a check instead reports that entry as
 * `SKIPPED` and carries on, so each missing value is filled with a sentinel
 * that can never match a file until the import plan runs to completion.
 */
function importForCheck(snapshot: Snapshot): ImportForCheck {
  const values: Record<string, string> = { ...snapshot.values };
  const unresolved = new Set<string>();
  let plan = planImport({ ...snapshot, values }, []);
  for (;;) {
    if (plan.code !== 1) {
      return { plan, unresolved };
    }
    const missing = plan.missing;
    if (missing === undefined || unresolved.has(missing)) {
      return { plan, unresolved };
    }
    unresolved.add(missing);
    // Without its brackets: a value holding placeholder text is no value.
    values[missing] = `${MISSING_SENTINEL}${missing.slice(1, -1)}`;
    plan = planImport({ ...snapshot, values }, []);
  }
}

/**
 * The repo paths of the file entries holding a placeholder with no value, each
 * with the first such placeholder in its rule order. Directory entries carry
 * no rules on import, so they are never flagged.
 */
function labelsNeedingValues(
  snapshot: Snapshot,
  unresolved: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  if (unresolved.size === 0) {
    return labels;
  }
  const selected = selectEntries(
    snapshot.config,
    scopeFor(snapshot),
    new Set(snapshot.repoFiles.keys()),
  );
  if (!selected.ok) {
    return labels;
  }
  for (const item of selected.value) {
    if (item.entry.merge === "dir" || item.entry.merge === "dconf") {
      continue;
    }
    const rules = item.entry.sanitize ?? [];
    const needed = rules.find(
      (rule) => rule.placeholder !== "" && unresolved.has(rule.placeholder),
    );
    if (needed === undefined) {
      continue;
    }
    // Every layer a status line can name, so a layered file is skipped whole.
    if (item.layers.length === 0) {
      labels.set(`${item.writeRoot}${item.entry.file}`, needed.placeholder);
      continue;
    }
    for (const layer of item.layers) {
      labels.set(layer.repoPath, needed.placeholder);
    }
  }
  return labels;
}

/**
 * Contract "Import check": a change line shows a missing value as its
 * placeholder (`<NAME>`), never the sentinel standing in for it, raw or as a
 * JSON value escapes it.
 */
function withPlaceholders(
  changes: readonly ChangeLine[],
  unresolved: ReadonlySet<string>,
): readonly ChangeLine[] {
  if (unresolved.size === 0) {
    return changes;
  }
  return changes.map((change) => {
    let what = change.what;
    // Longest first, so `<GH>` never takes the start of `<GH_OWNER>`'s marker.
    const longestFirst = [...unresolved].sort((a, b) => b.length - a.length);
    for (const placeholder of longestFirst) {
      const name = placeholder.slice(1, -1);
      what = what
        .replaceAll(`${ESCAPED_SENTINEL}${name}`, placeholder)
        .replaceAll(`${MISSING_SENTINEL}${name}`, placeholder);
    }
    return what === change.what ? change : { ...change, what };
  });
}

/** Turn the import's status lines into the check's, keeping their order. */
function checkedBody(
  imported: readonly string[],
  needsValues: ReadonlyMap<string, string>,
): CheckedBody {
  const lines: string[] = [];
  let changes = 0;
  let errors = 0;
  let warning: string | undefined;

  for (const line of imported) {
    if (line.startsWith("  WARNING:")) {
      warning = line;
      continue;
    }
    const match = STATUS_LINE.exec(line);
    if (match === null) {
      continue;
    }
    const word = match[1];
    const label = match[2];
    if (word === undefined || label === undefined) {
      continue;
    }

    const needed = needsValues.get(label);
    if (
      needed !== undefined &&
      (word === "CREATED" || word === "UPDATED" || word === "UNCHANGED")
    ) {
      lines.push(formatLine("SKIPPED", label, needsValueNote(needed)));
      changes++;
      continue;
    }
    if (word === "CREATED") {
      lines.push(checkLine("CREATE", label));
      changes++;
      continue;
    }
    if (word === "UPDATED") {
      lines.push(checkLine("UPDATE", label));
      changes++;
      continue;
    }
    if (word === "ERROR") {
      errors++;
    }
    lines.push(line);
  }

  if (warning !== undefined) {
    lines.push(warning);
  }
  return { lines, changes, errors };
}

function summaryLines(body: CheckedBody): {
  readonly lines: readonly string[];
  readonly code: number;
} {
  if (body.errors > 0) {
    return {
      lines: ["", `  ${body.errors} error(s); ${ERROR_HINT}.`, "", DASHES, ""],
      code: 1,
    };
  }
  if (body.changes === 0) {
    return {
      lines: ["", "  This machine matches the repo.", "", DASHES, ""],
      code: 0,
    };
  }
  return {
    lines: [
      "",
      `  ${body.changes} file(s) would change. mksync pull overwrites them (each keeps a .bak).`,
      "  If you changed them on this machine, run mksync push first.",
      "",
      DASHES,
      "",
    ],
    code: 3,
  };
}

/** The import check's plan, plus the local files its `UPDATE` lines name. */
export interface CheckPlan extends Plan {
  /** The local paths an import would back up and replace, in the check's
   * order; a `CREATE` or a file skipped for a missing value is never one. */
  readonly replaced: readonly string[];
}

/** Each `UPDATE` step's backed-up local path, in step (and so line) order. */
function replacedPaths(
  plan: RunPlan,
  needsValues: ReadonlyMap<string, string>,
): readonly string[] {
  const paths: string[] = [];
  for (const step of plan.steps) {
    if (needsValues.has(step.label)) {
      continue;
    }
    const kinds = step.actions.map(({ action }) => action.kind);
    for (const { action } of step.actions) {
      if (action.kind === "backup") {
        paths.push(action.path);
        break;
      }
      // A dconf UPDATE backs up into state, then loads over the folder.
      if (action.kind === "dconfLoad" && kinds.includes("writeState")) {
        paths.push(`${action.path} ${DCONF_REPLACED_SUFFIX}`);
        break;
      }
    }
  }
  return paths;
}

/** How a GNOME settings folder reads in the replace list. */
const DCONF_REPLACED_SUFFIX = "(GNOME settings)";

/**
 * The import check: what an import would change on this machine, from a
 * snapshot and nothing else. It never returns a write action.
 */
export function planCheck(snapshot: Snapshot): CheckPlan {
  const imported = importForCheck(snapshot);
  const rendered = renderRun(imported.plan, NO_FAILURES);
  if (rendered.code !== 0) {
    return {
      actions: [],
      lines: rendered.lines,
      code: rendered.code,
      replaced: [],
    };
  }

  const needsValues = labelsNeedingValues(snapshot, imported.unresolved);
  const body = checkedBody(rendered.lines, needsValues);
  const summary = summaryLines(body);
  const changes = withPlaceholders(
    importChangeLines(imported.plan, snapshot),
    imported.unresolved,
  );
  const block =
    changes.length === 0
      ? []
      : groupBlock(changes, snapshot.record, snapshot.os, "pull");
  return {
    actions: [],
    lines: [
      "",
      `  SyncSettings -- IMPORT CHECK (${snapshot.os})`,
      "",
      ...body.lines,
      ...refWarnings(snapshot),
      "",
      ...block,
      DASHES,
      ...summary.lines,
    ],
    code: summary.code,
    replaced: replacedPaths(imported.plan, needsValues),
  };
}
