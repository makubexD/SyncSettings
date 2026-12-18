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

  test.each([
    ["ERROR: profile w not found: /home/u/.local/state/profiles/w.json\n"],
    ["ERROR: no entry shell/.aliases in sync-config.json\n"],
    ["ERROR: not valid JSON: C:\\Users\\u\\x\n"],
    ["ERROR: PR creation failed; branch sync/linux-1 is pushed. Run: gh pr create --base master --head sync/linux-1\n"],
    ["ERROR: --to machine needs a machine record; run mksync setup\n"],
    ["ERROR: profile set needs a profile and --reach: mksync profile set <name> --reach all|profile\n"],
    ["ERROR: no machine alias set. Run: git config syncsettings.machine <alias>\n"],
    ["ERROR: missing value for <EMAIL>; pass --value EMAIL=<value>\n"],
  ])("should leave a line that ends in a path or a command as it is: %j", (text) => {
    expect(endErrorLines(text)).toBe(text);
  });
});
