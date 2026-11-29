import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { SanitizeRule } from "../config/types.ts";
import { askValues, hydrate, inferValues, resolveValues } from "./hydrate.ts";
import { parseValuesFile, valuesFileText } from "./file.ts";
import { encodeUtf8, sanitize } from "./sanitize.ts";
import type { Values } from "./sanitize.ts";

const CASE_ROOT = new URL("../../../tests/parity/cases/", import.meta.url);

interface CaseEntry {
  readonly sanitize?: readonly SanitizeRule[];
}

interface ParityCase {
  readonly configV2: { readonly entries: readonly CaseEntry[] };
  readonly values?: Values;
}

function parityCase(name: string): ParityCase {
  return JSON.parse(
    readFileSync(new URL(`${name}/case.json`, CASE_ROOT), "utf8"),
  ) as ParityCase;
}

function caseRules(name: string): readonly SanitizeRule[] {
  return parityCase(name).configV2.entries[0]?.sanitize ?? [];
}

function caseValues(name: string): Values {
  return parityCase(name).values ?? {};
}

function caseBytes(name: string, relative: string): Uint8Array {
  return new Uint8Array(
    readFileSync(new URL(`${name}/${relative}`, CASE_ROOT)),
  );
}

function expectBytes(actual: Uint8Array, expected: Uint8Array): void {
  expect(Array.from(actual)).toEqual(Array.from(expected));
}

function expectHydrated(
  result: ReturnType<typeof hydrate>,
  expected: Uint8Array,
): void {
  expect(result.ok).toBe(true);
  if (result.ok) {
    expectBytes(result.value, expected);
  }
}

const HOME_KEY = "<HOME>";

const HOME_RULES: readonly SanitizeRule[] = [
  { placeholder: HOME_KEY, prompt: "Home directory" },
];

const FORWARD_HOME = "C:/Users/u";

const BACKSLASH_HOME = "C:\\Users\\u";

const PASTED_PLACEHOLDER = "<HOME>/x";

describe("sanitize", () => {
  test("should replace a backslash Windows value written with forward slashes", () => {
    // Act
    const actual = new TextDecoder().decode(
      sanitize(
        encodeUtf8(`cmd = ${FORWARD_HOME}/a\n`),
        HOME_RULES,
        { [HOME_KEY]: BACKSLASH_HOME },
        { json: false },
      ),
    );

    // Assert
    expect(actual).toBe(`cmd = ${HOME_KEY}/a\n`);
  });

  test.each([
    ["as it is", `cmd = ${FORWARD_HOME}/a\n`, false],
    ["with backslashes", "cmd = C:\\Users\\u\\a\n", false],
    ["JSON-escaped", '{"cmd": "C:\\\\Users\\\\u\\\\a"}\n', true],
  ])(
    "should replace a forward-slash Windows value written %s",
    (_label, text, json) => {
      // Act
      const actual = new TextDecoder().decode(
        sanitize(
          encodeUtf8(text),
          HOME_RULES,
          { [HOME_KEY]: FORWARD_HOME },
          {
            json,
          },
        ),
      );

      // Assert
      expect(actual).toContain(HOME_KEY);
    },
  );

  test("sanitize-longest-first", () => {
    // Arrange
    const rules = caseRules("sanitize-longest-first");
    const values = caseValues("sanitize-longest-first");
    const local = caseBytes(
      "sanitize-longest-first",
      "home/.config/parity/a.conf",
    );
    const expected = caseBytes(
      "sanitize-longest-first",
      "expect/repo/dotfiles/common/parity/a.conf",
    );

    // Act
    const actual = sanitize(local, rules, values, { json: false });

    // Assert
    expectBytes(actual, expected);
  });

  test("sanitize-round-trip", () => {
    // Arrange
    const rules = caseRules("sanitize-round-trip");
    const values = caseValues("sanitize-round-trip");
    const local = caseBytes(
      "sanitize-round-trip",
      "home/.config/parity/git.conf",
    );
    const expectedRepo = caseBytes(
      "sanitize-round-trip",
      "expect/repo/dotfiles/common/parity/git.conf",
    );
    const expectedHome = caseBytes(
      "sanitize-round-trip",
      "expect/home/.config/parity/git.conf",
    );

    // Act
    const sanitized = sanitize(local, rules, values, { json: false });
    const hydrated = hydrate(sanitized, rules, values, { json: false });

    // Assert
    expectBytes(sanitized, expectedRepo);
    expectHydrated(hydrated, expectedHome);
  });

  test("should sanitize the backslash-doubled form of a value", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      {
        placeholder: "<WINPATH>",
        prompt: "Windows path",
        escapeBackslashes: true,
      },
    ];
    const values: Values = { "<WINPATH>": "C:\\Tools\\gh.exe" };
    const local = encodeUtf8("gh = C:\\\\Tools\\\\gh.exe\n");
    const expected = encodeUtf8("gh = <WINPATH>\n");

    // Act
    const actual = sanitize(local, rules, values, { json: false });

    // Assert
    expectBytes(actual, expected);
  });

  test("should round-trip backslash-doubled text unchanged", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      {
        placeholder: "<WINPATH>",
        prompt: "Windows path",
        escapeBackslashes: true,
      },
    ];
    const values: Values = { "<WINPATH>": "C:\\Tools\\gh.exe" };
    const repo = encodeUtf8("gh = <WINPATH>\n");
    const local = encodeUtf8("gh = C:\\\\Tools\\\\gh.exe\n");

    // Act
    const hydrated = hydrate(repo, rules, values, { json: false });
    const sanitized = sanitize(local, rules, values, { json: false });

    // Assert
    expectHydrated(hydrated, local);
    expectBytes(sanitized, repo);
  });

  test("should not rescan a placeholder it inserted when a value appears inside it", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      { placeholder: "<USER_NAME>", prompt: "User name" },
      { placeholder: "<HOST>", prompt: "Host" },
    ];
    const values: Values = { "<USER_NAME>": "parity-user", "<HOST>": "SER" };
    const content = encodeUtf8("user=parity-user host=SER");

    // Act
    const actual = sanitize(content, rules, values, { json: false });

    // Assert
    expect(new TextDecoder().decode(actual)).toBe(
      "user=<USER_NAME> host=<HOST>",
    );
  });

  test("a JSON value with quotes and backslashes round-trips", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      { placeholder: "<V>", prompt: "Value", escapeBackslashes: true },
    ];
    const values: Values = { "<V>": 'C:\\Users\\jane "JJ"' };
    const content = encodeUtf8('{"v": "<V>"}\n');

    // Act
    const hydrated = hydrate(content, rules, values, { json: true });
    const sanitized = sanitize(
      hydrated.ok ? hydrated.value : new Uint8Array(),
      rules,
      values,
      { json: true },
    );

    // Assert
    expect(hydrated.ok).toBe(true);
    if (hydrated.ok) {
      const parsed: unknown = JSON.parse(
        new TextDecoder().decode(hydrated.value),
      );
      expect(parsed).toEqual({ v: 'C:\\Users\\jane "JJ"' });
      expectBytes(sanitized, content);
    }
  });
});

describe("hydrate", () => {
  test("should stop rather than write a value that holds a placeholder", () => {
    // Act
    const actual = hydrate(
      encodeUtf8(`cmd = ${HOME_KEY}\n`),
      HOME_RULES,
      { [HOME_KEY]: PASTED_PLACEHOLDER },
      { json: false },
    );

    // Assert
    expect(actual.ok).toBe(false);
  });

  test("hydrate-creates", () => {
    // Arrange
    const rules = caseRules("hydrate-creates");
    const values = caseValues("hydrate-creates");
    const repo = caseBytes(
      "hydrate-creates",
      "repo/dotfiles/common/parity/git.conf",
    );
    const expected = caseBytes(
      "hydrate-creates",
      "expect/home/.config/parity/git.conf",
    );

    // Act
    const actual = hydrate(repo, rules, values, { json: false });

    // Assert
    expectHydrated(actual, expected);
  });

  test("hydrate-escape-backslashes", () => {
    // Arrange
    const rules = caseRules("hydrate-escape-backslashes");
    const values = caseValues("hydrate-escape-backslashes");
    const repo = caseBytes(
      "hydrate-escape-backslashes",
      "repo/dotfiles/common/parity/a.conf",
    );
    const expected = caseBytes(
      "hydrate-escape-backslashes",
      "expect/home/.config/parity/a.conf",
    );

    // Act
    const actual = hydrate(repo, rules, values, { json: false });

    // Assert
    expect(actual.ok).toBe(true);
    if (actual.ok) {
      expectBytes(actual.value, expected);
    }
  });

  test("missing-value-stops", () => {
    // Arrange
    const rules = caseRules("missing-value-stops");
    const repo = caseBytes(
      "missing-value-stops",
      "repo/dotfiles/common/parity/a.conf",
    );

    // Act
    const actual = hydrate(repo, rules, {}, { json: false });

    // Assert
    expect(actual).toEqual({
      ok: false,
      error: {
        message:
          "missing value for <YOUR_NAME>: run mksync push or pull in a terminal to enter it",
        code: 1,
        placeholder: "<YOUR_NAME>",
      },
    });
  });

  test("should name the placeholder when it reports one missing value", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      { placeholder: "<HOME>", prompt: "Home directory" },
    ];
    const content = encodeUtf8("home=<HOME>");

    // Act
    const actual = hydrate(content, rules, {}, { json: false });

    // Assert
    expect(actual).toEqual({
      ok: false,
      error: {
        message:
          "missing value for <HOME>: run mksync push or pull in a terminal to enter it",
        code: 1,
        placeholder: "<HOME>",
      },
    });
  });

  test("bytes 0xff 0xfe around a placeholder survive sanitize then hydrate", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      { placeholder: "<V>", prompt: "Value" },
    ];
    const values: Values = { "<V>": "C:\\Tools" };
    const content = Uint8Array.from([
      0xff,
      0xfe,
      ...encodeUtf8("<V>"),
      0xfe,
      0xff,
    ]);
    const expectedHydrated = Uint8Array.from([
      0xff,
      0xfe,
      ...encodeUtf8("C:\\Tools"),
      0xfe,
      0xff,
    ]);

    // Act
    const hydrated = hydrate(content, rules, values, { json: false });
    const sanitized = sanitize(
      hydrated.ok ? hydrated.value : new Uint8Array(),
      rules,
      values,
      { json: false },
    );

    // Assert
    expectHydrated(hydrated, expectedHydrated);
    expectBytes(sanitized, content);
  });
});

describe("inferValues", () => {
  test("infer-value", () => {
    // Arrange
    const rules = caseRules("infer-value");
    const local = caseBytes("infer-value", "home/.config/parity/a.conf");
    const repo = caseBytes("infer-value", "repo/dotfiles/common/parity/a.conf");
    const expected = JSON.parse(
      new TextDecoder().decode(caseBytes("infer-value", "expect/values.json")),
    ) as Values;

    // Act
    const inferred = inferValues(local, repo, rules);
    const hydrated = hydrate(repo, rules, inferred, { json: false });

    // Assert
    expect(inferred).toEqual(expected);
    expectHydrated(hydrated, local);
  });

  test("should infer the plain value from its backslash-doubled form", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      {
        placeholder: "<WINPATH>",
        prompt: "Windows path",
        escapeBackslashes: true,
      },
    ];
    const local = encodeUtf8("gh = C:\\\\Tools\\\\gh.exe\n");
    const repo = encodeUtf8("gh = <WINPATH>\n");

    // Act
    const inferred = inferValues(local, repo, rules);

    // Assert
    expect(inferred).toEqual({ "<WINPATH>": "C:\\Tools\\gh.exe" });
  });

  test("should infer nothing when the local file still holds the placeholder", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      { placeholder: "<NAME>", prompt: "Name" },
    ];
    const local = encodeUtf8("name = <NAME>\n");
    const repo = encodeUtf8("name = <NAME>\n");

    // Act
    const inferred = inferValues(local, repo, rules);

    // Assert
    expect(inferred).toEqual({});
  });

  test("should infer nothing when the context around the placeholder overlaps", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      { placeholder: "<NAME>", prompt: "Name" },
    ];
    const local = encodeUtf8("abcba\n");
    const repo = encodeUtf8("abc<NAME>cba\n");

    // Act
    const inferred = inferValues(local, repo, rules);

    // Assert
    expect(inferred).toEqual({});
  });
});

describe("resolveValues", () => {
  test("should count a cached value that holds a placeholder as missing", () => {
    // Act
    const actual = resolveValues(
      HOME_RULES,
      { [HOME_KEY]: PASTED_PLACEHOLDER },
      {},
      {},
    );

    // Assert
    expect(actual.ok).toBe(false);
  });

  test("missing-value-stops", () => {
    // Arrange
    const rules = caseRules("missing-value-stops");

    // Act
    const actual = resolveValues(rules, {}, {}, {});

    // Assert
    expect(actual).toEqual({
      ok: false,
      error: {
        message:
          "missing value for <YOUR_NAME>: run mksync push or pull in a terminal to enter it",
        code: 1,
        placeholder: "<YOUR_NAME>",
      },
    });
  });

  test("should name the placeholder when no owner is given", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      { placeholder: "<HOME>", prompt: "Home directory" },
    ];

    // Act
    const actual = resolveValues(rules, {}, {}, {});

    // Assert
    expect(actual).toEqual({
      ok: false,
      error: {
        message:
          "missing value for <HOME>: run mksync push or pull in a terminal to enter it",
        code: 1,
        placeholder: "<HOME>",
      },
    });
  });

  test("cached beats inferred", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      { placeholder: "<A>", prompt: "A" },
    ];

    // Act
    const actual = resolveValues(
      rules,
      { "<A>": "cached" },
      { "<A>": "inferred" },
      {},
    );

    // Assert
    expect(actual).toEqual({ ok: true, value: { "<A>": "cached" } });
  });

  test("default then defaultEnv order", () => {
    // Arrange
    const withDefault: readonly SanitizeRule[] = [
      {
        placeholder: "<A>",
        prompt: "A",
        default: "from-default",
        defaultEnv: "E",
      },
    ];
    const withEnvOnly: readonly SanitizeRule[] = [
      { placeholder: "<A>", prompt: "A", defaultEnv: "E" },
    ];
    const env = { E: "from-env" };

    // Act
    const preferred = resolveValues(withDefault, {}, {}, env);
    const fallback = resolveValues(withEnvOnly, {}, {}, env);

    // Assert
    expect(preferred).toEqual({
      ok: true,
      value: { "<A>": "from-default" },
    });
    expect(fallback).toEqual({ ok: true, value: { "<A>": "from-env" } });
  });

  test("defaultenv-invalid (default env path)", () => {
    // Arrange
    const rules = caseRules("defaultenv-invalid");

    // Act
    const noValue = resolveValues(rules, {}, {}, {});
    const cached = resolveValues(
      rules,
      { "<YOUR_NAME>": "Parity User" },
      {},
      {},
    );

    // Assert
    // The invalid name is a config error the parser reports; this module only
    // reads values, so an unset name leaves the placeholder unresolved.
    expect(noValue).toEqual({
      ok: false,
      error: {
        message:
          "missing value for <YOUR_NAME>: run mksync push or pull in a terminal to enter it",
        code: 1,
        placeholder: "<YOUR_NAME>",
      },
    });
    expect(cached).toEqual({
      ok: true,
      value: { "<YOUR_NAME>": "Parity User" },
    });
  });
});

describe("askValues", () => {
  test("should stop when an answer holds a placeholder", () => {
    // Act
    const actual = askValues(HOME_RULES, { [HOME_KEY]: "/old" }, {}, [
      PASTED_PLACEHOLDER,
    ]);

    // Assert
    expect(actual.ok).toBe(false);
  });

  test("should replace a cached value with the answer", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      { placeholder: "<HOME>", prompt: "Home directory" },
    ];

    // Act
    const actual = askValues(rules, { "<HOME>": "/old" }, {}, ["/new"]);

    // Assert
    expect(actual).toEqual({
      ok: true,
      value: { "<HOME>": "/new" },
    });
  });

  test("should take the cached default when the answer is empty", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      { placeholder: "<HOME>", prompt: "Home directory" },
    ];

    // Act
    const actual = askValues(rules, { "<HOME>": "/old" }, {}, [""]);

    // Assert
    expect(actual).toEqual({
      ok: true,
      value: { "<HOME>": "/old" },
    });
  });

  test("should take the rule default when the answers run out", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      {
        placeholder: "<HOME>",
        prompt: "Home directory",
        default: "/home/user",
      },
    ];

    // Act
    const actual = askValues(rules, {}, {}, []);

    // Assert
    expect(actual).toEqual({
      ok: true,
      value: { "<HOME>": "/home/user" },
    });
  });

  test("should stop with the missing-value error when no default and no answer exist", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      { placeholder: "<HOME>", prompt: "Home directory" },
    ];

    // Act
    const actual = askValues(rules, {}, {}, []);

    // Assert
    expect(actual).toEqual({
      ok: false,
      error: {
        message:
          "missing value for <HOME>: run mksync push or pull in a terminal to enter it",
        code: 1,
        placeholder: "<HOME>",
      },
    });
  });

  test("should stop with the missing-value error when the answer is empty and there is no default", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      { placeholder: "<NAME>", prompt: "Name" },
    ];
    const cached: Values = {};

    // Act
    const actual = askValues(rules, cached, {}, [""]);

    // Assert
    expect(actual).toEqual({
      ok: false,
      error: {
        message:
          "missing value for <NAME>: run mksync push or pull in a terminal to enter it",
        code: 1,
        placeholder: "<NAME>",
      },
    });
    expect(cached).toEqual({});
  });

  test("should ask a duplicate placeholder only once", () => {
    // Arrange
    const rules: readonly SanitizeRule[] = [
      { placeholder: "<HOME>", prompt: "Home directory" },
      { placeholder: "<HOME>", prompt: "Home again" },
      { placeholder: "<B>", prompt: "B" },
    ];

    // Act
    const actual = askValues(rules, {}, {}, ["/one", "two"]);

    // Assert
    expect(actual).toEqual({
      ok: true,
      value: { "<HOME>": "/one", "<B>": "two" },
    });
  });
});

describe("valuesFileText", () => {
  test("should sort keys and indent by two spaces with a trailing newline, as jq -S does", () => {
    // Arrange
    const values: Values = { "<B>": "two", "<A>": "one" };

    // Act
    const text = valuesFileText(values);

    // Assert
    expect(text).toBe('{\n  "<A>": "one",\n  "<B>": "two"\n}\n');
  });

  test("should JSON-escape quotes and backslashes", () => {
    // Arrange
    const values: Values = { "<PATH>": 'C:\\Users\\"x"' };

    // Act
    const text = valuesFileText(values);

    // Assert
    expect(text).toBe('{\n  "<PATH>": "C:\\\\Users\\\\\\"x\\""\n}\n');
  });
});

describe("parseValuesFile", () => {
  test("should read a number as its text", () => {
    // Arrange
    const text = '{"<PORT>": 8080}';

    // Act
    const values = parseValuesFile(text);

    // Assert
    expect(values).toEqual({ "<PORT>": "8080" });
  });

  test("should read true as its text", () => {
    // Arrange
    const text = '{"<FLAG>": true}';

    // Act
    const values = parseValuesFile(text);

    // Assert
    expect(values).toEqual({ "<FLAG>": "true" });
  });

  test("should read null as the text null", () => {
    // Arrange
    const text = '{"<EMPTY>": null}';

    // Act
    const values = parseValuesFile(text);

    // Assert
    expect(values).toEqual({ "<EMPTY>": "null" });
  });

  test("should keep a string as it is", () => {
    // Arrange
    const text = '{"<NAME>": "me"}';

    // Act
    const values = parseValuesFile(text);

    // Assert
    expect(values).toEqual({ "<NAME>": "me" });
  });

  test("should write an object as compact JSON", () => {
    // Arrange
    const text = '{"<SETTINGS>": {"size": 2}}';

    // Act
    const values = parseValuesFile(text);

    // Assert
    expect(values).toEqual({ "<SETTINGS>": '{"size":2}' });
  });

  test("should be empty when the file is missing", () => {
    expect(parseValuesFile(undefined)).toEqual({});
  });

  test("should be empty when the file is not JSON", () => {
    expect(parseValuesFile("{")).toEqual({});
  });
});

describe("hydrate, a drive-path value", () => {
  const rules: readonly SanitizeRule[] = [
    { placeholder: "<HOME>", prompt: "Home folder" },
  ];
  const saved: Values = { "<HOME>": "C:\\Users\\u" };
  const decoder = new TextDecoder();

  function hydrated(text: string, json: boolean, values = saved): string {
    const result = hydrate(encodeUtf8(text), rules, values, { json });
    return result.ok ? decoder.decode(result.value) : "error";
  }

  test("should write forward slashes when a slash follows the placeholder", () => {
    // Act
    const text = hydrated(String.raw`{"c": "\"<HOME>/.claude/x.mjs\""}`, true);

    // Assert
    expect(text).toBe(String.raw`{"c": "\"C:/Users/u/.claude/x.mjs\""}`);
  });

  test("should write backslashes when a JSON-escaped backslash follows the placeholder", () => {
    // Act
    const text = hydrated(String.raw`{"c": "<HOME>\\AppData"}`, true, {
      "<HOME>": "C:/Users/u",
    });

    // Assert
    expect(text).toBe(String.raw`{"c": "C:\\Users\\u\\AppData"}`);
  });

  test("should keep the saved form when an escaped quote follows the placeholder", () => {
    // Act
    const text = hydrated(String.raw`{"c": "\"<HOME>\""}`, true);

    // Assert
    expect(text).toBe(String.raw`{"c": "\"C:\\Users\\u\""}`);
  });

  test("should write a plain backslash when one follows the placeholder in a text file", () => {
    // Act
    const text = hydrated(String.raw`path=<HOME>\x`, false, {
      "<HOME>": "C:/Users/u",
    });

    // Assert
    expect(text).toBe(String.raw`path=C:\Users\u\x`);
  });

  test("should round-trip a forward-slash path through sanitize when the value was saved with backslashes", () => {
    // Arrange
    const local = String.raw`{"c": "\"C:/Users/u/.claude/x.mjs\""}`;

    // Act
    const repo = sanitize(encodeUtf8(local), rules, saved, { json: true });
    const back = hydrate(repo, rules, saved, { json: true });

    // Assert
    expect(back.ok ? decoder.decode(back.value) : "error").toBe(local);
  });

  test("should leave a value that isn't a drive path as saved", () => {
    // Act
    const text = hydrated("path=<HOME>/x", false, { "<HOME>": "/home/u" });

    // Assert
    expect(text).toBe("path=/home/u/x");
  });
});
