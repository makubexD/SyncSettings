import { describe, expect, test } from "bun:test";
import type { Result } from "./export.ts";
import {
  blockedLines,
  blockedPaths,
  diffCounts,
  groupLines,
  machineChangesOf,
} from "./guard.ts";

const OUT_LINE = "  OUT        dotfiles/common/parity/a.conf";

const BOTH_LINE = "  BOTH       dotfiles/common/parity/b.conf";

const IN_LINE = "  IN         dotfiles/common/parity/c.conf";

const UNKNOWN_LINE = "  ?          dotfiles/common/parity/d.conf";

function diff(lines: readonly string[]): Result {
  return { code: 3, stdout: `${lines.join("\n")}\n`, stderr: "" };
}

describe("blockedLines", () => {
  test("should keep OUT, BOTH and ? lines and drop IN", () => {
    // Act
    const blocked = blockedLines(
      diff([OUT_LINE, IN_LINE, BOTH_LINE, UNKNOWN_LINE]),
    );

    // Assert
    expect(blocked).toEqual([OUT_LINE, BOTH_LINE, UNKNOWN_LINE]);
  });

  test("should count the blocking lines by their length", () => {
    // Act
    const blocked = blockedLines(diff([OUT_LINE, BOTH_LINE]));

    // Assert
    expect(blocked.length).toBe(2);
  });

  test("should keep no lines when the diff has only IN", () => {
    // Act
    const blocked = blockedLines(diff([IN_LINE]));

    // Assert
    expect(blocked).toEqual([]);
  });
});

describe("blockedPaths", () => {
  test("should give the paths of the OUT and BOTH lines in order", () => {
    // Arrange
    const lines = [OUT_LINE, BOTH_LINE];

    // Act
    const paths = blockedPaths(lines);

    // Assert
    expect(paths).toEqual([
      "dotfiles/common/parity/a.conf",
      "dotfiles/common/parity/b.conf",
    ]);
  });

  test("should give no path for IN lines and for summary or hint lines", () => {
    // Arrange
    const summary = "  2 file(s) differ: 1 in, 0 out, 0 both.";
    const hint = "  IN: mksync pull takes them.";

    // Act
    const paths = blockedPaths([IN_LINE, summary, hint]);

    // Assert
    expect(paths).toEqual([]);
  });

  test("should give the path of a ? line", () => {
    // Act
    const paths = blockedPaths([UNKNOWN_LINE]);

    // Assert
    expect(paths).toEqual(["dotfiles/common/parity/d.conf"]);
  });

  test("should keep a path with a space whole", () => {
    // Arrange
    const line = "  OUT        dotfiles/common/my folder/a b.conf";

    // Act
    const paths = blockedPaths([line]);

    // Assert
    expect(paths).toEqual(["dotfiles/common/my folder/a b.conf"]);
  });
});

describe("diffCounts", () => {
  test("should count the IN, OUT, BOTH and ? lines", () => {
    // Act
    const counts = diffCounts(
      diff([OUT_LINE, IN_LINE, BOTH_LINE, IN_LINE, UNKNOWN_LINE]),
    );

    // Assert
    expect(counts).toEqual({
      inCount: 2,
      outCount: 1,
      bothCount: 1,
      unknownCount: 1,
    });
  });

  test("should return zeroes when the diff printed no label lines", () => {
    // Act
    const counts = diffCounts({ code: 0, stdout: "", stderr: "" });

    // Assert
    expect(counts).toEqual({
      inCount: 0,
      outCount: 0,
      bothCount: 0,
      unknownCount: 0,
    });
  });
});

describe("machineChangesOf", () => {
  test("should name the OUT, BOTH and ? files when the diff worked", () => {
    // Act
    const changes = machineChangesOf(
      diff([OUT_LINE, IN_LINE, BOTH_LINE, UNKNOWN_LINE]),
    );

    // Assert
    expect(changes).toEqual([
      "dotfiles/common/parity/a.conf",
      "dotfiles/common/parity/b.conf",
      "dotfiles/common/parity/d.conf",
    ]);
  });

  test("should name every file when the diff failed", () => {
    // Act
    const changes = machineChangesOf({ code: 1, stdout: "", stderr: "" });

    // Assert
    expect(changes).toBe("all");
  });

  test("should name every file when the diff left a file out for a missing value", () => {
    // Arrange
    const leftOut: Result = {
      ...diff([IN_LINE]),
      diff: {
        labels: [],
        skipped: [
          {
            label: "dotfiles/common/parity/e.conf",
            placeholder: "<YOUR_NAME>",
          },
        ],
        conflictLines: [],
      },
    };

    // Act
    const changes = machineChangesOf(leftOut);

    // Assert
    expect(changes).toBe("all");
  });
});

describe("groupLines", () => {
  const report = {
    labels: [
      { label: "BOTH" as const, path: "dotfiles/common/parity/b.conf" },
      { label: "OUT" as const, path: "dotfiles/common/parity/a.conf" },
      { label: "IN" as const, path: "dotfiles/common/parity/c.conf" },
    ],
    skipped: [],
    conflictLines: [],
    locals: new Map([["dotfiles/common/parity/a.conf", "~/.config/a.conf"]]),
  };

  test("should print a heading per label in the given order, each file by its local path", () => {
    // Act
    const lines = groupLines(report, ["OUT", "BOTH", "?"]);

    // Assert
    expect(lines).toEqual([
      "  Changed on this machine (1)",
      "    ~/.config/a.conf",
      "  Changed on both sides (1)",
      "    dotfiles/common/parity/b.conf",
    ]);
  });

  test("should print nothing when no file has one of the labels", () => {
    // Act
    const lines = groupLines(report, ["?"]);

    // Assert
    expect(lines).toEqual([]);
  });
});
