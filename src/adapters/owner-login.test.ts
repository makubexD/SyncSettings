import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOGIN_KEY, ownerLoginHelper, writeOwnerLogin } from "./owner-login.ts";

let folder: string;

function helperValues(): string[] {
  const result = spawnSync(
    "git",
    ["-C", folder, "config", "--local", "--get-all", LOGIN_KEY],
    { encoding: "utf8" },
  );
  return result.status === 0 ? result.stdout.replace(/\n$/, "").split("\n") : [];
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "mksync-login-"));
  spawnSync("git", ["init", "-q", folder]);
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("ownerLoginHelper", () => {
  test("should ask gh for the owner's token with no double quotes", () => {
    // Act
    const helper = ownerLoginHelper("acme");

    // Assert
    expect(helper).toBe(
      "!f() { test $1 = get || return 0; t=$(gh auth token --hostname github.com --user acme) && test -n $t && echo username=acme && echo password=$t; }; f",
    );
  });
});

describe("writeOwnerLogin", () => {
  test("should write the empty value then the helper and name the owner", async () => {
    // Act
    const result = await writeOwnerLogin(folder, "acme");

    // Assert
    expect(helperValues()).toEqual(["", ownerLoginHelper("acme")]);
    expect(result).toEqual({
      code: 0,
      stdout: `  Git signs in to github.com as acme in ${folder}\n`,
      stderr: "",
    });
  });

  test("should keep exactly two values on a rerun", async () => {
    // Arrange
    await writeOwnerLogin(folder, "acme");

    // Act
    await writeOwnerLogin(folder, "acme");

    // Assert
    expect(helperValues()).toEqual(["", ownerLoginHelper("acme")]);
  });

  test("should warn and still succeed when git can't write the config", async () => {
    // Arrange
    const notARepo = join(folder, "file");
    writeFileSync(notARepo, "x");

    // Act
    const result = await writeOwnerLogin(notARepo, "acme");

    // Assert: the file in the OS's separators, then git's own reason.
    const file = join(notARepo, ".git", "config");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr.startsWith(`WARNING: could not write the GitHub login to ${file}: `)).toBe(true);
    expect(result.stderr).toMatch(/: fatal: [^\n]+[.]\n$/);
  });
});
