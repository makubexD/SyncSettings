/**
 * A lossless git config parser and printer. Every line comes back with its
 * own text and line ending, so printing the parsed lines gives back the same
 * bytes. Section, subsection, key names and values follow git's own reading
 * (`config.c`), so two files that git reads the same parse to the same keys.
 */

/** A `[section]` or `[section "subsection"]` as git identifies it. */
export interface GitSection {
  /** Lowercased: git compares section names without case. */
  readonly name: string;
  /** Kept as written: git compares subsections with case. */
  readonly subsection: string | undefined;
}

interface LineText {
  /**
   * The line as written, without its line ending. A key continued with `\`
   * holds every physical line it spans, with their endings between them.
   */
  readonly text: string;
  /** `"\n"`, `"\r\n"`, or `""` for a last line with no ending. */
  readonly eol: string;
}

export interface GitBlankLine extends LineText {
  readonly kind: "blank";
  readonly section: GitSection | undefined;
}

export interface GitCommentLine extends LineText {
  readonly kind: "comment";
  readonly section: GitSection | undefined;
}

export interface GitHeaderLine extends LineText {
  readonly kind: "header";
  readonly section: GitSection;
}

export interface GitKeyLine extends LineText {
  readonly kind: "key";
  readonly section: GitSection;
  /** Lowercased: git compares key names without case. */
  readonly name: string;
  /** The value git reads; `true` for a bare `name` with no `=`. */
  readonly value: string | true;
}

/** `#mksync:remove <name>`: removes that key of the earlier layers. */
export interface GitRemoveLine extends LineText {
  readonly kind: "remove";
  readonly section: GitSection;
  /** Lowercased, as a key's name. */
  readonly name: string;
}

export type GitLine =
  GitBlankLine | GitCommentLine | GitHeaderLine | GitKeyLine | GitRemoveLine;

export type GitParseResult =
  | { readonly ok: true; readonly lines: readonly GitLine[] }
  | { readonly ok: false; readonly error: string };

const CRLF = "\r\n";

const LF = "\n";

/** A byte order mark, which git reads only at the start of a file. */
export const BYTE_ORDER_MARK = "\uFEFF";

const REMOVE_MARKER = /^#mksync:remove[ \t]+([A-Za-z][A-Za-z0-9-]*)[ \t]*$/;

const KEY_START = /[A-Za-z]/;

const KEY_CHAR = /[A-Za-z0-9-]/;

const SECTION_CHAR = /[A-Za-z0-9.-]/;

const VALUE_SPACE = /[ \t\r]/;

const COMMENT_START = /[#;]/;

/** git's escapes inside a value; any other `\x` is an error. */
const VALUE_ESCAPES: Readonly<Record<string, string>> = {
  t: "\t",
  b: "\b",
  n: "\n",
  "\\": "\\",
  '"': '"',
};

interface PhysicalLine {
  readonly text: string;
  readonly eol: string;
}

type Step<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

function splitPhysical(text: string): readonly PhysicalLine[] {
  if (text === "") {
    return [];
  }
  const pieces = text.split(LF);
  const last = pieces.pop() ?? "";
  const lines: PhysicalLine[] = pieces.map((piece) =>
    piece.endsWith("\r")
      ? { text: piece.slice(0, -1), eol: CRLF }
      : { text: piece, eol: LF },
  );
  if (last !== "") {
    lines.push({ text: last, eol: "" });
  }
  return lines;
}

function leadingSpace(text: string): number {
  let index = 0;
  while (index < text.length && (text[index] === " " || text[index] === "\t")) {
    index += 1;
  }
  return index;
}

/** The rest of a header line may hold only spaces and a comment. */
function isEmptyRest(rest: string): boolean {
  const start = leadingSpace(rest);
  return start === rest.length || COMMENT_START.test(rest[start] ?? "");
}

/**
 * `[name]`, legacy `[name.sub]`, or `[name "sub"]`, from the `[` on.
 * shortcut: git reads `[a.b "c"]` and `[a "b.c"]` as one section; here the
 * first is section `a.b`. git never writes that form, and no synced file has it.
 */
function parseHeader(text: string): Step<GitSection> {
  let index = 1;
  while (index < text.length && SECTION_CHAR.test(text[index] ?? "")) {
    index += 1;
  }
  const name = text.slice(1, index).toLowerCase();
  if (name === "") {
    return { ok: false, error: "a section header has no name" };
  }
  if (text[index] === "]") {
    const rest = text.slice(index + 1);
    if (!isEmptyRest(rest)) {
      // shortcut: git also reads a key after `]` on the same line; no synced
      // file does that, so it stops here instead of being parsed.
      return { ok: false, error: "a key follows a section header on its line" };
    }
    const dot = name.indexOf(".");
    return {
      ok: true,
      value:
        dot === -1
          ? { name, subsection: undefined }
          : { name: name.slice(0, dot), subsection: name.slice(dot + 1) },
    };
  }
  index += leadingSpace(text.slice(index));
  if (text[index] !== '"') {
    return { ok: false, error: "a section header is not closed" };
  }
  index += 1;
  let subsection = "";
  for (;;) {
    const char = text[index];
    if (char === undefined) {
      return { ok: false, error: "a subsection's quote is not closed" };
    }
    index += 1;
    if (char === '"') {
      break;
    }
    if (char === "\\") {
      const escaped = text[index];
      if (escaped === undefined) {
        return { ok: false, error: "a subsection's quote is not closed" };
      }
      subsection += escaped;
      index += 1;
      continue;
    }
    subsection += char;
  }
  if (text[index] !== "]") {
    return { ok: false, error: "a section header is not closed" };
  }
  if (!isEmptyRest(text.slice(index + 1))) {
    return { ok: false, error: "a key follows a section header on its line" };
  }
  return { ok: true, value: { name, subsection } };
}

interface ParsedValue {
  readonly value: string;
  /** The index of the last physical line the value used. */
  readonly lastRow: number;
}

/**
 * git's `parse_value`: spaces and tabs outside quotes drop at the ends and
 * stay as written between words, `#` or `;` outside quotes starts a comment, `"`
 * toggles quoting, and a `\` at the end of a line goes on to the next.
 */
function parseValue(
  lines: readonly PhysicalLine[],
  startRow: number,
  startColumn: number,
): Step<ParsedValue> {
  let row = startRow;
  let column = startColumn;
  const nextChar = (): string => {
    const text = lines[row]?.text ?? "";
    if (column < text.length) {
      column += 1;
      return text[column - 1] ?? LF;
    }
    return LF;
  };
  let value = "";
  let pendingSpace = "";
  let quoted = false;
  let inComment = false;
  for (;;) {
    const char = nextChar();
    if (char === LF) {
      if (quoted) {
        return { ok: false, error: "a value's quote is not closed" };
      }
      return { ok: true, value: { value, lastRow: row } };
    }
    if (inComment) {
      continue;
    }
    if (!quoted && VALUE_SPACE.test(char)) {
      if (value !== "") {
        pendingSpace += char;
      }
      continue;
    }
    if (!quoted && COMMENT_START.test(char)) {
      inComment = true;
      continue;
    }
    value += pendingSpace;
    pendingSpace = "";
    if (char === "\\") {
      const escaped = nextChar();
      if (escaped === LF) {
        if (row + 1 < lines.length) {
          row += 1;
          column = 0;
        }
        continue;
      }
      const replacement = VALUE_ESCAPES[escaped];
      if (replacement === undefined) {
        return {
          ok: false,
          error: `a value has an unknown escape \\${escaped}`,
        };
      }
      value += replacement;
      continue;
    }
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    value += char;
  }
}

interface ParsedKey {
  readonly name: string;
  readonly value: string | true;
  readonly lastRow: number;
}

/** git's `get_value`: a name, spaces, then `=` and a value or nothing. */
function parseKey(
  lines: readonly PhysicalLine[],
  row: number,
  start: number,
): Step<ParsedKey> {
  const text = lines[row]?.text ?? "";
  let index = start;
  while (index < text.length && KEY_CHAR.test(text[index] ?? "")) {
    index += 1;
  }
  const name = text.slice(start, index).toLowerCase();
  index += leadingSpace(text.slice(index));
  if (index === text.length) {
    return { ok: true, value: { name, value: true, lastRow: row } };
  }
  if (text[index] !== "=") {
    return { ok: false, error: `key ${name} has no = before its value` };
  }
  const parsed = parseValue(lines, row, index + 1);
  if (!parsed.ok) {
    return parsed;
  }
  return {
    ok: true,
    value: { name, value: parsed.value.value, lastRow: parsed.value.lastRow },
  };
}

/** Join physical lines `first..last` into one logical line's text and end. */
function joinRows(
  lines: readonly PhysicalLine[],
  first: number,
  last: number,
): LineText {
  let text = "";
  for (let row = first; row < last; row += 1) {
    const line = lines[row];
    text += (line?.text ?? "") + (line?.eol ?? "");
  }
  return {
    text: text + (lines[last]?.text ?? ""),
    eol: lines[last]?.eol ?? "",
  };
}

/**
 * Parse a git config text into its lines. An error names the line (from 1)
 * git would also reject: a key outside a section, an unclosed header or
 * quote, an unknown escape.
 */
export function parseGitConfig(text: string): GitParseResult {
  const physical = splitPhysical(text);
  const lines: GitLine[] = [];
  let section: GitSection | undefined;
  for (let row = 0; row < physical.length; row += 1) {
    const line = physical[row] ?? { text: "", eol: "" };
    const bomLength =
      row === 0 && line.text.startsWith(BYTE_ORDER_MARK)
        ? BYTE_ORDER_MARK.length
        : 0;
    const start = bomLength + leadingSpace(line.text.slice(bomLength));
    const first = line.text[start];
    const fail = (error: string): GitParseResult => ({
      ok: false,
      error: `line ${row + 1}: ${error}`,
    });
    if (first === undefined) {
      lines.push({ kind: "blank", section, ...line });
      continue;
    }
    if (COMMENT_START.test(first)) {
      const marker = REMOVE_MARKER.exec(line.text.slice(start));
      const name = marker?.[1];
      if (section !== undefined && name !== undefined) {
        lines.push({
          kind: "remove",
          section,
          name: name.toLowerCase(),
          ...line,
        });
      } else {
        lines.push({ kind: "comment", section, ...line });
      }
      continue;
    }
    if (first === "[") {
      const header = parseHeader(line.text.slice(start));
      if (!header.ok) {
        return fail(header.error);
      }
      section = header.value;
      lines.push({ kind: "header", section, ...line });
      continue;
    }
    if (!KEY_START.test(first)) {
      return fail("a line is not a key, a section header or a comment");
    }
    if (section === undefined) {
      return fail("a key comes before any section header");
    }
    const key = parseKey(physical, row, start);
    if (!key.ok) {
      return fail(key.error);
    }
    lines.push({
      kind: "key",
      section,
      name: key.value.name,
      value: key.value.value,
      ...joinRows(physical, row, key.value.lastRow),
    });
    row = key.value.lastRow;
  }
  return { ok: true, lines };
}

/** Print parsed lines back: the same bytes the parsed text had. */
export function printGitConfig(lines: readonly GitLine[]): string {
  return lines.map((line) => line.text + line.eol).join("");
}

/** Whether two sections are the same to git. */
export function sameSection(a: GitSection, b: GitSection): boolean {
  return a.name === b.name && a.subsection === b.subsection;
}

/**
 * A section as a change's path shows it: `core`, or
 * `credential "https://github.com"` with `"` and `\` escaped as git writes
 * them, so two sections share a path only when git reads them as one.
 */
export function sectionPath(section: GitSection): string {
  if (section.subsection === undefined) {
    return section.name;
  }
  const escaped = section.subsection.replace(/["\\]/g, (char) => `\\${char}`);
  return `${section.name} "${escaped}"`;
}
