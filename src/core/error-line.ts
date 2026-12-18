/**
 * Contract "Front door": every `ERROR:` line ends with a period. Applied where
 * stderr is written, so a line built anywhere follows the rule.
 */

/** A line already ending a sentence, or introducing the lines below it. */
const ENDED = /[.:?!]$/;

/** Add a period to each `ERROR:` line that has no end, keeping its line break. */
export function endErrorLines(text: string): string {
  return text.replace(/^(ERROR: .*?)(\r?)$/gm, (line, body: string, cr: string) =>
    ENDED.test(body) ? line : `${body}.${cr}`,
  );
}
