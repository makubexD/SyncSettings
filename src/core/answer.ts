/** Spaces, tabs and `\r` at either end of a typed answer. Not `\s`, so an
 * answer keeps the other Unicode whitespace it holds (phase 9, decision 8). */
const ANSWER_PADDING = /^[ \t\r]+|[ \t\r]+$/g;

/**
 * A typed answer as bash's `read` leaves it, plus the `\r` a Windows terminal
 * keeps: spaces, tabs and carriage returns at both ends dropped. An answer
 * that is only those counts as empty.
 */
export function trimAnswer(raw: string): string {
  return raw.replace(ANSWER_PADDING, "");
}

/** C0 and C1 control characters, and the Unicode format characters that
 * reorder or hide text (the soft hyphen, the Arabic letter mark, bidi marks,
 * overrides and isolates, zero-width and invisible operators, line
 * separators, the deprecated format controls, the BOM, tag characters),
 * which a prompt must not echo to the terminal. */
const CONTROL_CHARACTER =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\u{e0000}-\u{e007f}]/u;

/**
 * Whether a value holds a character a typed answer can't: a value is one
 * line, as a typed answer is, so a newline or an escape character in a guess
 * or a `--value` is refused rather than saved and hydrated.
 */
export function holdsControlCharacter(value: string): boolean {
  return CONTROL_CHARACTER.test(value);
}

/** Every {@link CONTROL_CHARACTER} in a text, for {@link escapeControl}. */
const CONTROL_CHARACTERS = new RegExp(CONTROL_CHARACTER.source, "gu");

/**
 * An argument as an error line echoes it: each control or format character
 * becomes `\u{<hex>}`, lowercase, no padding (ESC is `\u{1b}`), so a typed
 * escape sequence can't drive the terminal. Everything else prints as typed.
 */
export function escapeControl(text: string): string {
  return text.replace(
    CONTROL_CHARACTERS,
    (found) => `\\u{${found.codePointAt(0)?.toString(16) ?? ""}}`,
  );
}

/** What an empty answer and end of input mean for a yes/no question. */
export interface AnswerDefaults {
  readonly empty: boolean;
  readonly end: boolean;
}

/** A `[y/N]` question: an empty answer and end of input are both no. */
export const DEFAULT_NO: AnswerDefaults = { empty: false, end: false };

/**
 * A yes/no answer as typed, `undefined` at end of input. An answer starting
 * with `y` or `Y` is yes; an empty one (after {@link trimAnswer}) takes
 * `defaults.empty`, end of input `defaults.end`; anything else is no.
 */
export function yesNoAnswer(
  answer: string | undefined,
  defaults: AnswerDefaults,
): boolean {
  if (answer === undefined) {
    return defaults.end;
  }
  const given = trimAnswer(answer);
  if (given === "") {
    return defaults.empty;
  }
  return /^[Yy]/.test(given);
}
