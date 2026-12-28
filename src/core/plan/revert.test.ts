import { describe, expect, test } from "bun:test";
import { revertCell, revertedPlan } from "./revert.ts";
import type { RunPlan } from "./types.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const LOCAL_PATH = "/home/u/.config/parity/settings.json";
const STATUS = "UPDATE dotfiles/common/parity/settings.json";
const RUN_LINE =
  "  UPDATED   dotfiles/common/parity/settings.json  (backup saved as settings.json.bak)";

function bytes(text: string): Uint8Array {
  return encoder.encode(text);
}

/** An import plan that backs up and writes `written` to the local path. */
function importPlanWriting(written: string): RunPlan {
  return {
    prepare: [],
    steps: [
      {
        label: "dotfiles/common/parity/settings.json",
        line: 0,
        counted: true,
        actions: [
          { action: { kind: "backup", path: LOCAL_PATH }, failure: "backup" },
          {
            action: { kind: "writeLocal", path: LOCAL_PATH, bytes: bytes(written) },
            failure: "write",
          },
        ],
      },
    ],
    finish: [{ kind: "writeState", path: "last-sync", text: "abc\n" }],
    lines: [RUN_LINE],
    summary: { kind: "none" },
    code: 0,
  } as unknown as RunPlan;
}

const NOTHING_PLANNED: RunPlan = {
  steps: [],
  finish: [],
  lines: ["UNCHANGED dotfiles/common/parity/settings.json"],
  summary: { kind: "none" },
  code: 0,
};

function writtenText(plan: RunPlan): string | undefined {
  for (const step of plan.steps) {
    for (const { action } of step.actions) {
      if (action.kind === "writeLocal") {
        return decoder.decode(action.bytes);
      }
    }
  }
  return undefined;
}

describe("revertCell", () => {
  test("should print a json key's compact value", () => {
    expect(revertCell({ merge: "json" }, bytes('{"a":{"b":15}}'), "a.b", {})).toBe("15");
  });

  test("should print (none) for a side that doesn't set the key", () => {
    expect(revertCell({ merge: "json" }, bytes("{}"), "a.b", {})).toBe("(none)");
    expect(revertCell({ merge: "json" }, undefined, "a.b", {})).toBe("(none)");
  });

  test("should hide a known value behind its placeholder", () => {
    expect(
      revertCell({ merge: "json" }, bytes('{"user":"Ana"}'), "user", { "<NAME>": "Ana" }),
    ).toBe('"<NAME>"');
  });

  test("should print a gitconfig key's value without quotes", () => {
    expect(
      revertCell({ merge: "gitconfig" }, bytes("[alias]\n\tco = checkout\n"), "alias.co", {}),
    ).toBe("checkout");
  });
});

describe("revertedPlan", () => {
  test("should be already the repo's when the import writes nothing", () => {
    expect(
      revertedPlan(NOTHING_PLANNED, LOCAL_PATH, { merge: "json" }, "a", bytes("{}")),
    ).toEqual({ kind: "already" });
  });

  test("should take only the named key from the import's bytes", () => {
    const plan = importPlanWriting('{\n  "a": 1,\n  "b": 2\n}\n');
    const result = revertedPlan(
      plan,
      LOCAL_PATH,
      { merge: "json" },
      "a",
      bytes('{\n  "a": 5,\n  "b": 9\n}\n'),
    );
    expect(result.kind).toBe("revert");
    if (result.kind !== "revert") {
      return;
    }
    expect(writtenText(result.plan)).toBe('{\n  "a": 1,\n  "b": 9\n}\n');
    expect(result.line).toBe(STATUS);
    expect(result.backup).toBe(true);
    expect(result.plan.finish).toEqual([]);
    expect(result.plan.prepare).toBeUndefined();
  });

  test("should be already the repo's when only other keys differ", () => {
    const plan = importPlanWriting('{\n  "a": 1,\n  "b": 2\n}\n');
    expect(
      revertedPlan(plan, LOCAL_PATH, { merge: "json" }, "a", bytes('{"a":1,"b":9}')),
    ).toEqual({ kind: "already" });
  });

  test("should write the whole file when no key is named", () => {
    const plan = importPlanWriting("a=1\n");
    const result = revertedPlan(plan, LOCAL_PATH, { merge: "whole" }, undefined, bytes("a=2\n"));
    expect(result.kind === "revert" && writtenText(result.plan)).toBe("a=1\n");
  });

  test("should write the import's bytes when the local file is missing", () => {
    const plan = importPlanWriting('{\n  "a": 1\n}\n');
    const result = revertedPlan(plan, LOCAL_PATH, { merge: "json" }, "a", undefined);
    expect(result.kind === "revert" && writtenText(result.plan)).toBe(
      '{\n  "a": 1\n}\n',
    );
  });

  test("should keep CRLF when the import writes CRLF", () => {
    const plan = importPlanWriting('{\r\n  "a": 1\r\n}\r\n');
    const result = revertedPlan(plan, LOCAL_PATH, { merge: "json" }, "a", bytes('{"a":2}'));
    expect(result.kind === "revert" && writtenText(result.plan)).toBe(
      '{\r\n  "a": 1\r\n}\r\n',
    );
  });

  test("should refuse a local file its kind can't read", () => {
    const plan = importPlanWriting('{\n  "a": 1\n}\n');
    expect(
      revertedPlan(plan, LOCAL_PATH, { merge: "json" }, "a", bytes("{")).kind,
    ).toBe("unreadable");
  });
});

describe("revertedPlan with an unreadable local file", () => {
  test("should refuse it even when the import plans nothing for it", () => {
    expect(
      revertedPlan(NOTHING_PLANNED, LOCAL_PATH, { merge: "json" }, "model", bytes("{bad")),
    ).toEqual({ kind: "unreadable" });
  });

  test("should refuse a gitconfig git can't read", () => {
    expect(
      revertedPlan(NOTHING_PLANNED, LOCAL_PATH, { merge: "gitconfig" }, "alias.co", bytes("[alias\n")),
    ).toEqual({ kind: "unreadable" });
  });
});
