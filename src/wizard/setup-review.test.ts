import { describe, expect, test } from "bun:test";
import { sameAsLine, willLines } from "./setup-review.ts";
import type { ReviewCounts, SetupAnswers } from "./setup-review.ts";

const RECORD_LINE = "  - save this machine's record (profile work-1)";
const MATCH_LINE =
  "  - leave every file as it is: this machine matches the repo";
const STOP_LINE = "  - leave every file as it is";
const COPY_IN_3 =
  "  - copy 3 file(s) from the repo; files already here keep a .bak";
const COPY_IN_1 =
  "  - copy 1 file(s) from the repo; files already here keep a .bak";
const COPY_OUT_2 =
  "  - copy this machine's 2 changed file(s) into the repo folder; mksync push sends them for review";
const KEEP_ALL =
  "  - copy this machine's changed files into the repo folder; mksync push sends them for review";
const BOOTSTRAP_LINE =
  "  - install apps and packages from packages/linux (uses sudo)";
const LINKED_PROFILE_LINE =
  "  - sync ~/.config/parity/scripts on every work-1 machine";
const LINKED_HERE_LINE = "  - sync ~/notes only here";

/** A diff with one `IN`, one `OUT` and one `BOTH` file. */
const MIXED_DIFF = {
  ok: true,
  inCount: 1,
  outCount: 1,
  bothCount: 1,
  blocked: [],
} as const;

function answers(overrides: Partial<SetupAnswers> = {}): SetupAnswers {
  return {
    profile: "work-1",
    machine: { flag: "name", name: "wk1-laptop" },
    claude: "claude",
    mode: "push",
    existing: "backup",
    alias: "work-1-linux",
    bootstrap: "not offered",
    linked: [],
    values: [],
    ...overrides,
  };
}

function counts(overrides: Partial<ReviewCounts> = {}): ReviewCounts {
  return { changes: 0, ...overrides };
}

/** The block for these `  - ` lines. */
function block(...lines: readonly string[]): string {
  return `This will:\n${lines.map((line) => `${line}\n`).join("")}`;
}

describe("willLines", () => {
  test("should count the check's changes when answer 4 is backup", () => {
    // Act
    const text = willLines(answers(), counts({ changes: 3 }));

    // Assert
    expect(text).toBe(block(RECORD_LINE, COPY_IN_3));
  });

  test("should say the machine matches when backup changes nothing", () => {
    // Act
    const text = willLines(answers(), counts());

    // Assert
    expect(text).toBe(block(RECORD_LINE, MATCH_LINE));
  });

  test("should leave every file when answer 4 is stop", () => {
    // Act
    const text = willLines(
      answers({ existing: "stop" }),
      counts({ changes: 3 }),
    );

    // Assert
    expect(text).toBe(block(RECORD_LINE, STOP_LINE));
  });

  test("should list both sides when keep has a diff", () => {
    // Act
    const text = willLines(
      answers({ existing: "keep" }),
      counts({ changes: 3, diff: MIXED_DIFF }),
    );

    // Assert
    expect(text).toBe(block(RECORD_LINE, COPY_OUT_2, COPY_IN_1));
  });

  test("should say the machine matches when keep's diff is empty", () => {
    // Act
    const text = willLines(
      answers({ existing: "keep" }),
      counts({
        diff: { ok: true, inCount: 0, outCount: 0, bothCount: 0, blocked: [] },
      }),
    );

    // Assert
    expect(text).toBe(block(RECORD_LINE, MATCH_LINE));
  });

  test.each([
    ["no diff ran", counts({ changes: 2 })],
    ["the diff failed", counts({ changes: 2, diff: { ok: false } })],
  ])("should give keep's line without a count when %s", (_name, given) => {
    // Act
    const text = willLines(answers({ existing: "keep" }), given);

    // Assert
    expect(text).toBe(block(RECORD_LINE, KEEP_ALL));
  });

  test("should add the install line when the bootstrap runs", () => {
    // Act
    const text = willLines(answers({ bootstrap: "yes" }), counts());

    // Assert
    expect(text).toBe(block(RECORD_LINE, MATCH_LINE, BOOTSTRAP_LINE));
  });

  test("should leave out the install line when the bootstrap is declined", () => {
    // Act
    const text = willLines(answers({ bootstrap: "no" }), counts());

    // Assert
    expect(text).toBe(block(RECORD_LINE, MATCH_LINE));
  });

  test("should add one line per linked folder kept, in order", () => {
    // Arrange
    const linked = [
      { path: "~/.config/parity/scripts", choice: 1 },
      { path: "~/notes", choice: 2 },
      { path: "~/skipped", choice: 3 },
    ] as const;

    // Act
    const text = willLines(answers({ linked }), counts());

    // Assert
    expect(text).toBe(
      block(RECORD_LINE, MATCH_LINE, LINKED_PROFILE_LINE, LINKED_HERE_LINE),
    );
  });
});

describe("sameAsLine", () => {
  test("should match today's Linux line with a label, bootstrap and value", () => {
    // Arrange
    const given = answers({
      label: "my laptop",
      bootstrap: "no",
      values: [
        {
          kind: "fill",
          placeholder: "<YOUR_NAME>",
          value: "Ana Lopez",
          source: "typed",
        },
        {
          kind: "fill",
          placeholder: "<YOUR_EMAIL>",
          value: "ana@example.com",
          source: "git-user-email",
        },
      ],
    });

    // Act
    const line = sameAsLine(given, "linux");

    // Assert
    expect(line).toBe(
      "Same as: mksync setup --profile work-1 --label 'my laptop' --name wk1-laptop --claude claude --mode push --existing backup --alias work-1-linux --no-bootstrap --value 'YOUR_NAME=Ana Lopez'\n",
    );
  });

  test("should match today's Windows line, leaving out a value holding a quote", () => {
    // Arrange
    const given = answers({
      machine: { flag: "replace", name: "wk1-laptop" },
      values: [
        {
          kind: "fill",
          placeholder: "<YOUR_NAME>",
          value: "Ana O'Neil",
          source: "--value",
        },
        {
          kind: "fill",
          placeholder: "<NOTE>",
          value: 'say "hi"',
          source: "typed",
        },
      ],
    });

    // Act
    const line = sameAsLine(given, "windows");

    // Assert
    expect(line).toBe(
      "Same as: mksync setup --profile work-1 --replace wk1-laptop --claude claude --mode push --existing backup --alias work-1-linux --value 'YOUR_NAME=Ana O''Neil'\nSame as: leaves out --value NOTE (its value holds a \").\n",
    );
  });
});
