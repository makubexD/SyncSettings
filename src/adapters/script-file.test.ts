import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import {
  builtInScript,
  withScriptFile,
  withScriptFolder,
} from "./script-file.ts";

const SCRIPT_TEXT = "#!/usr/bin/env bash\necho hi\n";
const SCRIPT_NAME = "check.sh";

describe("withScriptFile", () => {
  test("should hand over a file holding the script's text", async () => {
    // Act
    const text = await withScriptFile(SCRIPT_TEXT, SCRIPT_NAME, async (path) =>
      readFileSync(path, "utf8"),
    );

    // Assert
    expect(text).toBe(SCRIPT_TEXT);
  });

  test("should name the file with forward slashes and the given name", async () => {
    // Act
    const path = await withScriptFile(SCRIPT_TEXT, SCRIPT_NAME, async (file) => file);

    // Assert
    expect(path).not.toContain("\\");
    expect(path.endsWith(`/${SCRIPT_NAME}`)).toBe(true);
  });

  test("should remove the file when the callback returns", async () => {
    // Act
    const path = await withScriptFile(SCRIPT_TEXT, SCRIPT_NAME, async (file) => file);

    // Assert
    expect(existsSync(path)).toBe(false);
  });

  test("should remove the file when the callback throws", async () => {
    // Arrange
    let seen = "";

    // Act
    const run = withScriptFile(SCRIPT_TEXT, SCRIPT_NAME, async (file) => {
      seen = file;
      throw new Error("boom");
    });

    // Assert
    await expect(run).rejects.toThrow("boom");
    expect(existsSync(seen)).toBe(false);
  });
});

describe("builtInScript", () => {
  const SOURCE = new URL("./script-file.ts", import.meta.url);
  const IMPORTED = "imported text";

  test("should take the imported text under Bun", async () => {
    // Act
    const text = await builtInScript(
      async () => ({ default: IMPORTED }),
      SOURCE,
      { bun: "1.4.4" },
    );

    // Assert
    expect(text).toBe(IMPORTED);
  });

  test("should read the source file when not under Bun", async () => {
    // Act
    const text = await builtInScript(
      async () => {
        throw new Error("never imported under Node");
      },
      SOURCE,
      {},
    );

    // Assert
    expect(text).toBe(readFileSync(SOURCE, "utf8"));
  });
});

describe("withScriptFolder", () => {
  const FILES = { "main.sh": "echo main\n", "helper.sh": "echo helper\n" };

  test("should write every file into one folder it hands over", async () => {
    // Act
    const read = await withScriptFolder(FILES, async (folder) => ({
      main: readFileSync(`${folder}/main.sh`, "utf8"),
      helper: readFileSync(`${folder}/helper.sh`, "utf8"),
      slashes: folder.includes("\\"),
    }));

    // Assert
    expect(read).toEqual({
      main: FILES["main.sh"],
      helper: FILES["helper.sh"],
      slashes: false,
    });
  });

  test("should remove the folder when the callback throws", async () => {
    // Arrange
    let seen = "";

    // Act
    const run = withScriptFolder(FILES, async (folder) => {
      seen = folder;
      throw new Error("boom");
    });

    // Assert
    await expect(run).rejects.toThrow("boom");
    expect(existsSync(seen)).toBe(false);
  });
});
