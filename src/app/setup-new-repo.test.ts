import { describe, expect, test } from "bun:test";
import { makeStep, withRerunLine } from "./setup-new-repo.ts";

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

describe("makeStep", () => {
  const MISSING_FOLDER = "/mksync-test-no-such-folder/s";

  test("should call made when a clone is in its folder", async () => {
    // Arrange
    const choice = { kind: "clone", which: "you/s", folder: MISSING_FOLDER } as const;
    const calls: string[] = [];

    // Act
    const result = await makeStep(choice, undefined, "none", "you", { value: true }, () =>
      calls.push("made"),
    )();

    // Assert
    expect(result.code).toBe(0);
    expect(calls).toEqual(["made"]);
  });

  test("should not call made when GitHub didn't get the repo", async () => {
    // Arrange
    const choice = { kind: "create", name: "s", folder: MISSING_FOLDER } as const;
    const calls: string[] = [];

    // Act
    const result = await makeStep(choice, undefined, "push", "you", { value: true }, () =>
      calls.push("made"),
    )();

    // Assert
    expect(result.code).not.toBe(0);
    expect(calls).toEqual([]);
  });
});
