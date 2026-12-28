import { describe, expect, test } from "bun:test";
import { ownedPaths } from "../core/plan/diff.ts";
import type { RepoFiles } from "../core/plan/types.ts";
import { conflictLines, removesOnly } from "./diff.ts";

const A = "dotfiles/common/parity/a.conf";
const B = "dotfiles/common/parity/b.conf";
const JSON_BASE = "dotfiles/common/parity/s.json";
const JSON_OS = "dotfiles/linux/parity/s.json";
const JSON_MACHINE = "machines/box1/parity/s.json";
const JSON_PRIVATE = "dotfiles/private/parity/s.json";

const OWNED = ownedPaths([
  { repoPath: A },
  { repoPath: B },
  {
    repoPath: JSON_OS,
    layerPaths: [JSON_BASE, JSON_OS, JSON_MACHINE, JSON_PRIVATE],
  },
]);

function tree(files: Readonly<Record<string, string>>): RepoFiles {
  const encoder = new TextEncoder();
  return new Map(
    Object.entries(files).map(([path, text]) => [path, encoder.encode(text)]),
  );
}

const B_LOCAL = "~/.config/parity/b.conf";

/** This machine's path of `B`; every other file keeps its repo path. */
function localOf(path: string): string {
  return path === B ? B_LOCAL : path;
}

describe("conflictLines", () => {
  test("should give a block to a BOTH label only", async () => {
    const lines = await conflictLines({
      labels: [
        { label: "OUT", path: A },
        { label: "BOTH", path: B },
      ],
      owned: OWNED,
      theirs: tree({ [A]: "x\n", [B]: "repo line\n" }),
      mine: tree({ [A]: "y\n", [B]: "machine line\n" }),
      privatePaths: new Set(),
      localOf,
    });

    expect(lines).toEqual([
      `  --- repo           ${B}`,
      `  +++ this machine   ${B_LOCAL}`,
      "  @@ -1 +1 @@",
      "  -repo line",
      "  +machine line",
    ]);
  });

  test("should mark the side that lacks the file", async () => {
    const lines = await conflictLines({
      labels: [{ label: "BOTH", path: B }],
      owned: OWNED,
      theirs: tree({}),
      mine: tree({ [B]: "new\n" }),
      privatePaths: new Set(),
      localOf,
    });

    expect(lines[0]).toBe(`  --- repo           ${B} (missing)`);
    expect(lines.at(-1)).toBe("  +new");
  });

  test("should give a json label one block per differing public layer", async () => {
    const lines = await conflictLines({
      labels: [{ label: "BOTH", path: JSON_OS }],
      owned: OWNED,
      theirs: tree({
        [JSON_BASE]: "1\n",
        [JSON_OS]: "1\n",
        [JSON_MACHINE]: "1\n",
        [JSON_PRIVATE]: "1\n",
      }),
      mine: tree({
        [JSON_BASE]: "2\n",
        [JSON_OS]: "2\n",
        [JSON_MACHINE]: "2\n",
        [JSON_PRIVATE]: "2\n",
      }),
      privatePaths: new Set([JSON_MACHINE, JSON_PRIVATE]),
      localOf,
    });

    expect(lines.filter((line) => line.startsWith("  --- "))).toEqual([
      `  --- repo           ${JSON_BASE}`,
      `  --- repo           ${JSON_OS}`,
    ]);
  });

  test("should leave out a layer both sides hold alike", async () => {
    const lines = await conflictLines({
      labels: [{ label: "BOTH", path: JSON_OS }],
      owned: OWNED,
      theirs: tree({ [JSON_BASE]: "1\n", [JSON_OS]: "1\n" }),
      mine: tree({ [JSON_BASE]: "1\n", [JSON_OS]: "2\n" }),
      privatePaths: new Set(),
      localOf,
    });

    expect(lines.filter((line) => line.startsWith("  --- "))).toEqual([
      `  --- repo           ${JSON_OS}`,
    ]);
  });
});

const STORED_ALIASES = "[alias]\n\tst = status\n\tco = checkout\n";

function textBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe("removesOnly", () => {
  const KEYED_STORED = '{"list": [{"guid": "a", "font": 12, "name": "A"}]}';
  const KEYED_FIELD_GONE = '{"list": [{"guid": "a", "name": "A"}]}';

  test.each([
    ["the array is keyed", { list: "guid" }, true],
    ["the array isn't keyed", {}, false],
  ])("should tell a field lost inside an item as a removal only when %s", (_name, keys, expected) => {
    expect(
      removesOnly(textBytes(KEYED_STORED), textBytes(KEYED_FIELD_GONE), "json", keys),
    ).toBe(expected);
  });

  test("should be true when a gitconfig layer loses a key", () => {
    expect(
      removesOnly(
        textBytes(STORED_ALIASES),
        textBytes("[alias]\n\tst = status\n"),
        "gitconfig",
      ),
    ).toBe(true);
  });

  test("should be false when a gitconfig layer changes a value", () => {
    expect(
      removesOnly(
        textBytes(STORED_ALIASES),
        textBytes("[alias]\n\tst = status -sb\n"),
        "gitconfig",
      ),
    ).toBe(false);
  });

  test("should be false when a gitconfig text can't be read", () => {
    expect(
      removesOnly(
        textBytes(STORED_ALIASES),
        textBytes("[alias\n"),
        "gitconfig",
      ),
    ).toBe(false);
  });

  test("should be true when a gitconfig layer is gone", () => {
    expect(removesOnly(textBytes(STORED_ALIASES), undefined, "gitconfig")).toBe(
      true,
    );
  });
});
