/**
 * Contract "Front door": every `ERROR:` line ends with a period, unless it
 * ends in something to copy (a path or a command), where a period would be
 * copied with it. Applied where stderr is written, so a line built anywhere
 * follows the rule.
 */

/** A line already ending a sentence, or introducing the lines below it. */
const ENDED = /[.:?!]$/;

/** A last word that is a path, a file name or a `KEY=value` to type. */
const COPY_WORD = /[/\\.=]/;

/** The last clause, after the final `: ` or `; `, starts a command. */
const COMMAND_CLAUSE = /^(?:run |mksync |git |gh )/i;

/** Whether the line ends in a path or a command someone may copy. */
function endsInCopyable(body: string): boolean {
  const lastWord = body.slice(body.lastIndexOf(" ") + 1);
  const clauseStart = Math.max(body.lastIndexOf(": "), body.lastIndexOf("; "));
  const lastClause = clauseStart === -1 ? "" : body.slice(clauseStart + 2);
  return COPY_WORD.test(lastWord) || COMMAND_CLAUSE.test(lastClause);
}

/** Add a period to each `ERROR:` line that has no end, keeping its line break. */
export function endErrorLines(text: string): string {
  return text.replace(/^(ERROR: .*?)(\r?)$/gm, (line, body: string, cr: string) =>
    ENDED.test(body) || endsInCopyable(body) ? line : `${body}.${cr}`,
  );
}
