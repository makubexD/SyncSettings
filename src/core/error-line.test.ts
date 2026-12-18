import { describe, expect, test } from "bun:test";
import { endErrorLines } from "./error-line.ts";

describe("endErrorLines", () => {
  test.each([
    ["ERROR: missing --profile\n", "ERROR: missing --profile.\n"],
    ["ERROR: done already.\n", "ERROR: done already.\n"],
    ["ERROR: the record can't be read:\n  - x\n", "ERROR: the record can't be read:\n  - x\n"],
    [
      "ERROR: unknown command bogus\nRun mksync --help for the list of commands.\n",
      "ERROR: unknown command bogus.\nRun mksync --help for the list of commands.\n",
    ],
    ["warning: no period\nUnknown option: -x\n", "warning: no period\nUnknown option: -x\n"],
    ["ERROR: a\r\nERROR: b.\r\n", "ERROR: a.\r\nERROR: b.\r\n"],
    ["", ""],
  ])("should end every ERROR line with a period for %j", (text, ended) => {
    expect(endErrorLines(text)).toBe(ended);
  });
});
