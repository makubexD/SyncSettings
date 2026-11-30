import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { GitKeyLine, GitLine, GitSection } from "./gitconfig-text.ts";
import {
  parseGitConfig,
  printGitConfig,
  sameSection,
  sectionPath,
} from "./gitconfig-text.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");

const REPO_FILES = [
  "dotfiles/common/git/.gitconfig",
  "dotfiles/linux/git/.gitconfig.local",
  "dotfiles/macos/git/.gitconfig.local",
  "dotfiles/windows/git/.gitconfig.local",
] as const;

function linesOf(text: string): readonly GitLine[] {
  const parsed = parseGitConfig(text);
  if (!parsed.ok) {
    throw new Error(
      `expected ${JSON.stringify(text)} to parse: ${parsed.error}`,
    );
  }
  return parsed.lines;
}

function keysOf(text: string): readonly GitKeyLine[] {
  return linesOf(text).filter((line) => line.kind === "key");
}

function headerSections(text: string): readonly GitSection[] {
  return linesOf(text).flatMap((line) =>
    line.kind === "header" ? [line.section] : [],
  );
}

function onlyKey(text: string): GitKeyLine {
  const keys = keysOf(text);
  expect(keys).toHaveLength(1);
  const [key] = keys;
  if (key === undefined) {
    throw new Error("no key parsed");
  }
  return key;
}

describe("parseGitConfig and printGitConfig", () => {
  test.each(REPO_FILES)(
    "should print the same bytes when parsing the repo's %s",
    (path) => {
      const text = readFileSync(join(REPO_ROOT, path), "utf8");

      const lines = linesOf(text);

      expect(printGitConfig(lines)).toBe(text);
    },
  );

  test("should read one section when only the section name's case differs", () => {
    const [lower, upper] = headerSections('[a "B"]\n[A "B"]\n');

    expect(lower && upper && sameSection(lower, upper)).toBe(true);
    expect(lower).toEqual({ name: "a", subsection: "B" });
  });

  test("should read two sections when only the subsection's case differs", () => {
    const [lower, upper] = headerSections('[a "b"]\n[a "B"]\n');

    expect(lower && upper && sameSection(lower, upper)).toBe(false);
  });

  test("should lowercase a legacy dotted subsection as git does", () => {
    expect(headerSections("[sec.Sub]\n")).toEqual([
      { name: "sec", subsection: "sub" },
    ]);
  });

  test("should read one key when only the key name's case differs", () => {
    const keys = keysOf("[core]\n\tKey = v\n\tkey = v\n");

    expect(keys.map((key) => [key.name, key.value])).toEqual([
      ["key", "v"],
      ["key", "v"],
    ]);
  });

  test("should read true when a key has no =", () => {
    expect(onlyKey("[a]\n\tbare\n").value).toBe(true);
  });

  test("should read an empty string when a key has = and no value", () => {
    expect(onlyKey("[a]\n\thelper =\n").value).toBe("");
    expect(onlyKey("[a]\n\thelper = \n").value).toBe("");
  });

  test("should join a \\ continuation into one key line as git does", () => {
    const text = "[a]\n\tc = one \\\n  two\n\td = x\n";

    const lines = linesOf(text);
    const key = onlyKey("[a]\n\tc = one \\\n  two\n");

    expect(key.value).toBe("one   two");
    expect(key.text).toBe("\tc = one \\\n  two");
    expect(lines.map((line) => line.kind)).toEqual(["header", "key", "key"]);
    expect(printGitConfig(lines)).toBe(text);
  });

  test("should keep spaces between words and drop them at the ends", () => {
    expect(onlyKey("[a]\n\tf =  x   y  \n").value).toBe("x   y");
  });

  test("should keep a tab between words as a tab, as git does", () => {
    expect(onlyKey("[a]\n\tx = p\tq\n").value).toBe("p\tq");
  });

  test.each([
    ["#", "[a]\n# note\n\tk = v\n"],
    [";", "[a]\n; note\n\tk = v\n"],
  ])("should keep a %s comment line in its section", (_mark, text) => {
    const lines = linesOf(text);

    expect(lines.map((line) => line.kind)).toEqual([
      "header",
      "comment",
      "key",
    ]);
    expect(lines[1]?.section).toEqual({ name: "a", subsection: undefined });
    expect(printGitConfig(lines)).toBe(text);
  });

  test.each([
    ["# outside quotes", "[a]\n\td = b # c\n", "b"],
    ["; outside quotes", "[a]\n\td = b ; c\n", "b"],
    ["# inside quotes", '[a]\n\te = "b # c"\n', "b # c"],
    ["escapes", '[a]\n\te = "q\\"t\\\\\\tn"\n', 'q"t\\\tn'],
  ])("should read a value's %s as git does", (_case, text, value) => {
    expect(onlyKey(text).value).toBe(value);
  });

  test("should keep CRLF endings and read values without the CR", () => {
    const text = "[core]\r\n\teditor = vim\r\n\r\n# c\r\n[user]\r\n\tname = A";

    const lines = linesOf(text);

    expect(printGitConfig(lines)).toBe(text);
    expect(lines.map((line) => line.eol)).toEqual([
      "\r\n",
      "\r\n",
      "\r\n",
      "\r\n",
      "\r\n",
      "",
    ]);
    expect(keysOf(text).map((key) => key.value)).toEqual(["vim", "A"]);
  });

  test("should read #mksync:remove inside a section as a removal", () => {
    const lines = linesOf(
      '[credential "https://github.com"]\n\t#mksync:remove Helper\n',
    );

    expect(lines[1]).toMatchObject({
      kind: "remove",
      name: "helper",
      section: { name: "credential", subsection: "https://github.com" },
    });
  });

  test("should read #mksync:remove before any section as a comment", () => {
    expect(linesOf("#mksync:remove helper\n")[0]?.kind).toBe("comment");
  });

  test.each([
    [
      "a key before any section",
      "k = v\n",
      "line 1: a key comes before any section header",
    ],
    ["an unclosed header", "[a\n", "line 1: a section header is not closed"],
    [
      "an unclosed value quote",
      '[a]\n\tk = "v\n',
      "line 2: a value's quote is not closed",
    ],
    [
      "an unknown escape",
      "[a]\n\tk = \\q\n",
      "line 2: a value has an unknown escape \\q",
    ],
    [
      "a key with no =",
      "[a]\n\tk v\n",
      "line 2: key k has no = before its value",
    ],
  ])("should stop with the line when the text has %s", (_case, text, error) => {
    expect(parseGitConfig(text)).toEqual({ ok: false, error });
  });

  test("should give no lines for an empty text", () => {
    expect(parseGitConfig("")).toEqual({ ok: true, lines: [] });
  });
});

describe("sectionPath", () => {
  test.each([
    [{ name: "core", subsection: undefined }, "core"],
    [
      { name: "credential", subsection: "https://github.com" },
      'credential "https://github.com"',
    ],
    [{ name: "a", subsection: 'q"b\\' }, 'a "q\\"b\\\\"'],
  ])("should print %o as %s", (section, path) => {
    expect(sectionPath(section)).toBe(path);
  });
});
