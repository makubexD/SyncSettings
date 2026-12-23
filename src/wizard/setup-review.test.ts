import { describe, expect, test } from "bun:test";
import { confirmKind, sameAsLine, willLines } from "./setup-review.ts";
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
  unknownCount: 0,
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
    layers: [],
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
  test("should list the sign-in after the record when the run has a login step", () => {
    // Act
    const text = willLines(answers({ existing: "stop", loginOwner: "owner1" }), counts());

    // Assert
    expect(text).toBe(
      block(
        RECORD_LINE,
        "  - make git sign in to github.com as owner1 for the settings repo",
        STOP_LINE,
      ),
    );
  });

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
        diff: { ok: true, inCount: 0, outCount: 0, bothCount: 0, unknownCount: 0, blocked: [] },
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
      { path: "~/.config/parity/scripts", choice: 1, suggested: 1 },
      { path: "~/notes", choice: 2, suggested: 1 },
      { path: "~/skipped", choice: 3, suggested: 1 },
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

  test.each([
    ["a space and a trailing backslash", "C:\\My Work\\", true],
    ["a trailing backslash and no space", "C:\\Work\\", false],
    ["a space and no trailing backslash", "C:\\My Work", false],
  ])(
    "should leave out a Windows value with %s only when PowerShell would mangle it",
    (_label, value, leftOut) => {
      // Arrange
      const given = answers({
        values: [
          { kind: "fill", placeholder: "<WORK_DIR>", value, source: "typed" },
        ],
      });

      // Act
      const line = sameAsLine(given, "windows");

      // Assert
      expect(
        line.includes(
          "Same as: leaves out --value WORK_DIR (its value ends in \\ and holds a space).\n",
        ),
      ).toBe(leftOut);
      expect(line.includes("--value 'WORK_DIR=")).toBe(!leftOut);
    },
  );

  const BASE =
    "Same as: mksync setup --profile work-1 --name wk1-laptop --claude claude --mode push --existing backup --alias work-1-linux";
  const NAME_VALUE = {
    kind: "fill",
    placeholder: "<YOUR_NAME>",
    value: "Ana",
    source: "typed",
  } as const;

  test("should add no flag when every linked and kept-on answer is the suggestion", () => {
    // Arrange
    const given = answers({
      linked: [
        { path: "~/x", choice: 1, suggested: 1 },
        { path: "~/big", choice: 3, suggested: 3 },
      ],
      layers: [{ placeholder: "<OTHER>", layer: "profile" }],
    });

    // Act
    const line = sameAsLine(given, "linux");

    // Assert
    expect(line).toBe(`${BASE}\n`);
  });

  test.each([
    ["no to a folder suggested profile", 3, 1, "'~/x=no'"],
    ["profile to a folder suggested no", 1, 3, "'~/x=profile'"],
    ["machine to a folder suggested profile", 2, 1, "'~/x=machine'"],
  ] as const)(
    "should repeat %s as --linked-folder",
    (_label, choice, suggested, token) => {
      // Arrange
      const given = answers({ linked: [{ path: "~/x", choice, suggested }] });

      // Act
      const line = sameAsLine(given, "linux");

      // Assert
      expect(line).toBe(`${BASE} --linked-folder ${token}\n`);
    },
  );

  test.each([
    ["linux", "'~/my '\\''x=no'"],
    ["windows", "'~/my ''x=no'"],
  ] as const)(
    "should quote a linked path with a space and a quote on %s",
    (os, token) => {
      // Arrange
      const given = answers({
        linked: [{ path: "~/my 'x", choice: 3, suggested: 1 }],
      });

      // Act
      const line = sameAsLine(given, os);

      // Assert
      expect(line).toBe(`${BASE} --linked-folder ${token}\n`);
    },
  );

  test.each(["linux", "windows"] as const)(
    "should repeat a machine kept-on answer as --value-layer before --value on %s",
    (os) => {
      // Arrange
      const given = answers({
        linked: [{ path: "~/x", choice: 2, suggested: 1 }],
        layers: [
          { placeholder: "<OTHER>", layer: "machine" },
          { placeholder: "<KEEP>", layer: "profile" },
        ],
        values: [NAME_VALUE],
      });

      // Act
      const line = sameAsLine(given, os);

      // Assert
      expect(line).toBe(
        `${BASE} --linked-folder '~/x=machine' --value-layer OTHER=machine --value YOUR_NAME=Ana\n`,
      );
    },
  );
});

describe("the settings repo in the review", () => {
  const REPO = {
    willLine: "make a private GitHub repo you/s from mksync's starter, in ~/s",
    sameAs: " --create-repo s",
  };

  test("should put the repo line first under This will:", () => {
    // Act
    const text = willLines(answers({ repo: REPO }), counts());

    // Assert
    expect(text.split("\n").slice(0, 2)).toEqual([
      "This will:",
      `  - ${REPO.willLine}`,
    ]);
  });

  test("should start Same as: with the repo flags", () => {
    // Act
    const line = sameAsLine(answers({ repo: REPO }), "linux");

    // Assert
    expect(line.startsWith("Same as: mksync setup --create-repo s --profile ")).toBe(true);
  });

  test("should default the confirm to no when a repo will be made", () => {
    // Act
    const kind = confirmKind(
      { existing: "backup" },
      { hasSyncPoint: true, replaced: [], guarded: false, newRepo: true },
    );

    // Assert
    expect(kind).toBe("y/N");
  });
});
