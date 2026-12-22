import { describe, expect, test } from "bun:test";
import { withRerunLine } from "./setup-new-repo.ts";

const DONE = "Done: repo. Not started: profile, record.\n";

describe("withRerunLine", () => {
  test("should add the rerun line after the Done line when a step failed", () => {
    // Act
    const result = withRerunLine({ code: 1, stdout: "", stderr: `ERROR: x\n${DONE}` }, "~/s");

    // Assert
    expect(result.stderr).toBe(`ERROR: x\n${DONE}Run mksync setup again; it will use ~/s.\n`);
  });

  test("should leave a finished run as it is", () => {
    // Arrange
    const finished = { code: 0, stdout: "Done.\n", stderr: "" };

    // Act / Assert
    expect(withRerunLine(finished, "~/s")).toEqual(finished);
  });
});
