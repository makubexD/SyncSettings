import { describe, expect, test } from "bun:test";
import { colourOn, isTerminal, paint, unicodeOn } from "./style.ts";

const UTF8_LANG = "en_US.UTF-8";

describe("colourOn", () => {
  test.each([
    ["FORCE_COLOR=1 on a pipe", { FORCE_COLOR: "1" }, false, true],
    ["FORCE_COLOR=0 at a terminal", { FORCE_COLOR: "0" }, true, false],
    ["FORCE_COLOR=false at a terminal", { FORCE_COLOR: "false" }, true, false],
    ["NO_COLOR=1 at a terminal", { NO_COLOR: "1" }, true, false],
    ["NO_COLOR empty at a terminal", { NO_COLOR: "" }, true, true],
    ["NO_COLOR empty on a pipe", { NO_COLOR: "" }, false, false],
    ["TERM=dumb at a terminal", { TERM: "dumb" }, true, false],
    [
      "FORCE_COLOR=1 and NO_COLOR=1",
      { FORCE_COLOR: "1", NO_COLOR: "1" },
      false,
      true,
    ],
    ["nothing set at a terminal", {}, true, true],
    ["nothing set on a pipe", {}, false, false],
  ] as const)(
    "should follow the colour rules when %s",
    (_label, env, streamTty, expected) => {
      expect(colourOn(env, streamTty)).toBe(expected);
    },
  );
});

describe("unicodeOn", () => {
  test.each([
    ["Windows Terminal", { WT_SESSION: "abc" }, "win32", true],
    ["Windows without WT_SESSION", { LANG: UTF8_LANG }, "win32", false],
    ["LANG=en_US.UTF-8 on Linux", { LANG: UTF8_LANG }, "linux", true],
    ["LANG=en_US.utf8 on macOS", { LANG: "en_US.utf8" }, "darwin", true],
    [
      "LC_ALL=C before LANG=…UTF-8",
      { LC_ALL: "C", LANG: UTF8_LANG },
      "linux",
      false,
    ],
    [
      "LC_CTYPE=C.UTF-8 before LANG=C",
      { LC_CTYPE: "C.UTF-8", LANG: "C" },
      "linux",
      true,
    ],
    ["no locale on Linux", {}, "linux", false],
  ] as const)(
    "should pick the symbols when %s",
    (_label, env, platform, expected) => {
      expect(unicodeOn(env, platform)).toBe(expected);
    },
  );
});

describe("isTerminal", () => {
  test.each([
    ["both streams terminals", true, true, {}, true],
    ["stdin piped", false, true, {}, false],
    ["stdout piped", true, false, {}, false],
    ["TERM=dumb", true, true, { TERM: "dumb" }, false],
  ] as const)(
    "should choose the adapter when %s",
    (_label, stdinTty, stdoutTty, env, expected) => {
      expect(isTerminal({ stdinTty, stdoutTty, env })).toBe(expected);
    },
  );
});

describe("paint", () => {
  test("should wrap the text in the style's code and a reset when on", () => {
    expect(paint(true, "green", "ok")).toBe("\u001b[32mok\u001b[0m");
  });

  test("should leave the text unchanged when off", () => {
    expect(paint(false, "red", "fail")).toBe("fail");
  });
});
