import { describe, expect, test } from "bun:test";
import type { ConfigV2, ConfigV2Entry, MergeType } from "../config/types.ts";
import { entriesByLocalPath, findRefs } from "./find.ts";

function entry(merge: MergeType, localPath = "~/.c/A.md"): ConfigV2Entry {
  return { file: "c/A", module: "c", merge, localPath };
}

describe("findRefs in a json entry", () => {
  test.each([
    ["<HOME> path", '{"h": "<HOME>/.a/b.sh"}', ["~/.a/b.sh"]],
    ["~ path then a word", '{"h": "~/.a/b.sh x"}', ["~/.a/b.sh"]],
    [
      "two paths in one command",
      '{"h": "<HOME>/.a/node.sh <HOME>/.a/c.mjs"}',
      ["~/.a/node.sh", "~/.a/c.mjs"],
    ],
    ["a single-quoted path", `{"h": "sh '<HOME>/.a/b.sh' x"}`, ["~/.a/b.sh"]],
    ["nested in arrays and objects", '{"a": [{"b": {"c": "~/.x"}}]}', ["~/.x"]],
    [
      "repeats once, in order",
      '{"a": "~/.y", "b": "~/.x", "c": "~/.y"}',
      ["~/.y", "~/.x"],
    ],
    ["a number", '{"h": 3}', []],
    ["a key name only", '{"~/.a/b.sh": true}', []],
    ["no path start", '{"h": "/usr/bin/x ~ <HOME>"}', []],
    ["text that doesn't parse", "{", []],
  ])("%s", (_name, text, expected) => {
    expect(findRefs(entry("json"), text)).toEqual(expected);
  });
});

describe("findRefs in an import entry", () => {
  test("a line @B.md resolves against the local folder", () => {
    expect(findRefs(entry("import"), "@B.md\n\n# A\n")).toEqual(["~/.c/B.md"]);
  });

  test("CRLF and indentation are read", () => {
    expect(findRefs(entry("import"), "# A\r\n  @B.md\r\n")).toEqual([
      "~/.c/B.md",
    ]);
  });

  test("@ mid-line is not a reference", () => {
    expect(findRefs(entry("import"), "see @B.md\n")).toEqual([]);
  });

  test("an import entry with only localPaths uses the first", () => {
    const only: ConfigV2Entry = {
      file: "c/A",
      module: "c",
      merge: "import",
      localPaths: { linux: "~/.d/A.md" },
    };
    expect(findRefs(only, "@B.md\n")).toEqual(["~/.d/B.md"]);
  });
});

describe("findRefs in other entries", () => {
  test.each(["whole", "dconf", "dir"] as const)("%s is not read", (merge) => {
    expect(findRefs(entry(merge), '{"h": "~/.a/b.sh"}\n@B.md\n')).toEqual([]);
  });
});

describe("entriesByLocalPath", () => {
  test("maps localPath and localPaths values, in config order", () => {
    const a: ConfigV2Entry = {
      file: "g/a",
      module: "g",
      merge: "whole",
      localPath: "~/.g",
      os: ["linux"],
    };
    const b: ConfigV2Entry = {
      file: "g/b",
      module: "g",
      merge: "whole",
      localPath: "~/.g",
      os: ["windows"],
    };
    const c: ConfigV2Entry = {
      file: "v/c",
      module: "v",
      merge: "json",
      localPaths: { linux: "~/.v/c", windows: "~/AppData/v/c" },
    };
    const config: ConfigV2 = {
      schemaVersion: 2,
      modules: {},
      entries: [a, b, c],
    };
    const map = entriesByLocalPath(config);
    expect(map.get("~/.g")).toEqual([a, b]);
    expect(map.get("~/.v/c")).toEqual([c]);
    expect(map.get("~/AppData/v/c")).toEqual([c]);
    expect(map.size).toBe(3);
  });
});
