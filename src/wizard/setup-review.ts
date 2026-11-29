/**
 * The review's pure parts (design decision 9 of `docs/plan-friendly-1.md`):
 * each takes the answers and the facts the import check and the diff already
 * know, and returns text or a choice for `runSetup` to write. Nothing here
 * reads or writes.
 */

/** The answers the review reads, by the future wizard engine's step ids. */
export interface SetupAnswers {
  readonly existing: "backup" | "keep" | "stop";
}

/** What the import check and the diff told setup before the questions. */
export interface ReviewFacts {
  readonly hasSyncPoint: boolean;
  /** The local paths the import would replace, `~/` form, check order. */
  readonly replaced: readonly string[];
  /** A guard block is printed: the diff found this machine's changes. */
  readonly guarded: boolean;
}

/** The confirm's default: yes (`Y/n`) or no (`y/N`). */
export type ConfirmKind = "Y/n" | "y/N";

/** Contract "Replace list": the heading of the block. */
const REPLACED_HEADING =
  "These files on this machine will be replaced (each keeps a .bak):";

/**
 * Contract "Replace list": the block after `Same as:`, one blank line, the
 * heading, then one indented path per line, each line ending in a newline.
 */
export function replacedBlock(paths: readonly string[]): string {
  return `\n${[REPLACED_HEADING, ...paths.map((path) => `  ${path}`)].join("\n")}\n`;
}

/**
 * Contract "Replace list": with no sync point, answer `backup` and at least
 * one replaced file, setup lists them. It never does after a guard block,
 * which only a sync point makes.
 */
export function showsReplaced(
  answers: SetupAnswers,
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
  answers: SetupAnswers,
  facts: ReviewFacts,
): ConfirmKind {
  return facts.guarded || showsReplaced(answers, facts) ? "y/N" : "Y/n";
}
