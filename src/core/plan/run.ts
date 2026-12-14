import { isStatePath } from "../guard.ts";
import { formatLine } from "../status.ts";
import type {
  ExportSummary,
  ImportSummary,
  RunOutcome,
  RunPlan,
  Summary,
} from "./types.ts";

const DASHES = "  --------------------------------------------------";

/** Contract "Picking files": the warning a run prints when `--only` reached nothing. */
export const ONLY_WARNING = "  WARNING: --only matched no file.";

/** The sync point shows only its first seven characters, as bash does. */
const SYNC_POINT_SHOWN = 7;

/** The import summary, in `import.sh`'s order. */
function importSummaryLines(
  summary: ImportSummary,
  count: number,
  failed: boolean,
  backups: string | undefined,
): readonly string[] {
  const lines: string[] = ["", DASHES, "", `  ${count} file(s) applied.`, ""];
  if (backups !== undefined) {
    lines.push(`  Backups    : ${backups}`);
    lines.push("");
  }
  if (!failed && summary.syncPoint !== undefined) {
    lines.push(
      `  Sync point : ${summary.syncPoint.slice(0, SYNC_POINT_SHOWN)}`,
    );
    lines.push("");
  }
  lines.push(DASHES);
  lines.push("");
  return lines;
}

/** How a run is printed: `mksync export` and `pull` pass none. */
export interface RenderOptions {
  /** Inside `mksync push`, which sends the changes itself: the export
   * summary leaves out its "then run mksync push" line. */
  readonly insidePush?: boolean;
  /** The profile and machine layers are in this machine's state folder, not
   * the repo: the export summary counts their files apart. */
  readonly privateLayers?: boolean;
}

/** What a run wrote, counted for its summary: `kept` are the export's
 * profile and machine layer files that stay in this machine's state folder. */
interface Counts {
  readonly copied: number;
  readonly kept: number;
}

/** The end of the export summary's line for the files copied to the repo. */
export const COPIED_TO_REPO = "file(s) copied to the repo.";

/** The end of the export summary's line for the layer files kept on this
 * machine (contract "Move a change"), which are not sent. */
export const SAVED_HERE_ONLY =
  "file(s) saved on this machine only, in its private profile and machine layers.";

function keptHereLine(kept: number): string {
  return `  ${kept} ${SAVED_HERE_ONLY}`;
}

/** The export summary, as `export.ts`'s `summaryLines` writes it. */
function exportSummaryLines(
  summary: ExportSummary,
  counts: Counts,
  insidePush: boolean,
): readonly string[] {
  const lines: string[] = ["", DASHES];
  const { copied, kept } = counts;
  if (copied > 0 || kept > 0) {
    if (copied > 0) {
      lines.push("");
      lines.push(`  ${copied} ${COPIED_TO_REPO}`);
    }
    if (kept > 0) {
      lines.push("");
      lines.push(keptHereLine(kept));
    }
    if (copied > 0 && !insidePush) {
      lines.push("");
      lines.push("  Review the changes, then run  mksync push");
    }
  } else {
    lines.push("");
    lines.push("  Repo is up to date. No changes detected.");
    if (summary.skipped > 0) {
      lines.push("");
      lines.push(
        `  Note: ${summary.skipped} file(s) skipped because they do not exist locally.`,
      );
      lines.push(
        "  If this is a new machine, run  mksync setup  first to apply the repo settings.",
      );
    }
  }
  lines.push("");
  lines.push(DASHES);
  lines.push("");
  return lines;
}

function summaryLines(
  summary: Summary,
  counts: Counts,
  failed: boolean,
  backups: string | undefined,
  insidePush: boolean,
): readonly string[] {
  const lines: string[] = [];
  if (summary.kind !== "none" && summary.onlyMatchedNothing) {
    lines.push(ONLY_WARNING);
  }
  switch (summary.kind) {
    case "none":
      break;
    case "import":
      lines.push(
        ...importSummaryLines(
          summary,
          counts.copied + counts.kept,
          failed,
          backups,
        ),
      );
      break;
    case "export":
      lines.push(...exportSummaryLines(summary, counts, insidePush));
      break;
    default: {
      const unhandled: never = summary;
      throw new Error(`Unhandled summary kind: ${String(unhandled)}`);
    }
  }
  return lines;
}

/**
 * The lines a run prints: the body with each failed step's line replaced by
 * `ERROR <label> (<reason>)` and each step's warnings before its line, then
 * the summary. The count is the counted steps that did not fail; a failed step
 * drops the sync point line, as the bash engine records nothing after an error.
 */
export function renderRun(
  plan: RunPlan,
  outcome: RunOutcome,
  options: RenderOptions = {},
): {
  readonly lines: readonly string[];
  readonly code: number;
  /** The counted layer files kept in this machine's state folder. */
  readonly keptHere: number;
} {
  const stepAtLine = new Map<number, number>();
  plan.steps.forEach((step, index) => {
    stepAtLine.set(step.line, index);
  });

  const lines: string[] = [];
  plan.lines.forEach((line, lineIndex) => {
    const stepIndex = stepAtLine.get(lineIndex);
    if (stepIndex === undefined) {
      lines.push(line);
      return;
    }
    const step = plan.steps[stepIndex];
    if (step === undefined) {
      lines.push(line);
      return;
    }
    lines.push(...(outcome.warnings.get(stepIndex) ?? []));
    const failure = outcome.failed.get(stepIndex);
    if (failure !== undefined) {
      lines.push(formatLine("ERROR", step.label, failure));
      return;
    }
    lines.push(line);
    if (step.after !== undefined) {
      lines.push(step.after);
    }
  });

  const failed = outcome.failed.size > 0;
  const written = plan.steps.filter(
    (step, index) => step.counted && !outcome.failed.has(index),
  );
  // Only an export writes layer files; an import's count stays whole.
  const kept =
    options.privateLayers === true && plan.summary.kind === "export"
      ? written.filter((step) => isStatePath(step.label)).length
      : 0;
  const counts = { copied: written.length - kept, kept };
  lines.push(
    ...summaryLines(
      plan.summary,
      counts,
      failed,
      outcome.backups,
      options.insidePush === true,
    ),
  );
  return { lines, code: plan.code, keptHere: kept };
}
