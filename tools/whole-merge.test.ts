import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { ConfigV2, ConfigV2Entry } from "../src/core/config/types.ts";
import { parseV2 } from "../src/core/config/v2.ts";
import { wholeMergeProblems } from "./whole-merge.ts";

const REASON = "switches to merge gitconfig once every machine runs v1.13.0";

function wholeEntry(file: string, extra: Partial<ConfigV2Entry> = {}): ConfigV2Entry {
  return { file, module: "tool", merge: "whole", localPath: `~/${file}`, ...extra };
}

function configWith(...entries: ConfigV2Entry[]): ConfigV2 {
  return { schemaVersion: 2, modules: { tool: { description: "Tool" } }, entries };
}

describe("wholeMergeProblems", () => {
  test.each([
    ["a .json file", "tool/settings.json", "tool/settings.json: merge whole on a JSON file; use merge json, or add \"keepWhole\": \"<why it stays whole>\" to the entry"],
    ["an upper-case .JSON file", "tool/Settings.JSON", "tool/Settings.JSON: merge whole on a JSON file; use merge json, or add \"keepWhole\": \"<why it stays whole>\" to the entry"],
    ["a .gitconfig file", "git/.gitconfig", "git/.gitconfig: merge whole on a git config file; use merge gitconfig, or add \"keepWhole\": \"<why it stays whole>\" to the entry"],
    ["a .GitConfig file in another case", "git/.GitConfig", "git/.GitConfig: merge whole on a git config file; use merge gitconfig, or add \"keepWhole\": \"<why it stays whole>\" to the entry"],
    ["a .gitconfig.<name> file", "git/.gitconfig.local", "git/.gitconfig.local: merge whole on a git config file; use merge gitconfig, or add \"keepWhole\": \"<why it stays whole>\" to the entry"],
  ])("should name the finer merge when %s is whole", (_label, file, problem) => {
    // Act
    const problems = wholeMergeProblems(configWith(wholeEntry(file)));

    // Assert
    expect(problems).toEqual([problem]);
  });

  test("should name the entry's systems when it has an os list", () => {
    // Act
    const problems = wholeMergeProblems(configWith(wholeEntry("git/.gitconfig.local", { os: ["linux", "macos"] })));

    // Assert
    expect(problems).toEqual([
      "git/.gitconfig.local (linux, macos): merge whole on a git config file; use merge gitconfig, or add \"keepWhole\": \"<why it stays whole>\" to the entry",
    ]);
  });

  test.each([
    ["a whole file with no finer merge", wholeEntry("git/ignore")],
    ["a file named like .gitconfig but longer", wholeEntry("git/.gitconfigs")],
    ["a JSON file with keepWhole", wholeEntry("tool/settings.json", { keepWhole: REASON })],
    ["a git config file with keepWhole", wholeEntry("git/.gitconfig", { keepWhole: REASON })],
    ["a JSON file that merges as json", { ...wholeEntry("tool/settings.json"), merge: "json" as const }],
  ])("should find nothing for %s", (_label, entry) => {
    // Act
    const problems = wholeMergeProblems(configWith(entry));

    // Assert
    expect(problems).toEqual([]);
  });

  test("should find nothing in the repo's sync-config.json", () => {
    // Arrange
    const parsed = parseV2(readFileSync("sync-config.json", "utf8"));
    if (!parsed.ok) {
      throw new Error(parsed.error.message);
    }

    // Act
    const problems = wholeMergeProblems(parsed.value);

    // Assert
    expect(problems).toEqual([]);
  });
});
