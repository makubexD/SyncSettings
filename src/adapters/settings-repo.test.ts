import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { folderHasEntries, moveCopy, STARTER_COMMIT, starterCopy } from "./settings-repo.ts";
import { STARTER_PATHS } from "./starter.ts";

const VERSION = "1.2.3";
const YOU = "you";

/** The git variables these tests set, restored after each. */
const GIT_VARIABLES = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"] as const;

function git(cwd: string, args: readonly string[]): string {
  return spawnSync("git", [...args], { cwd, encoding: "utf8" }).stdout.trim();
}

describe("starterCopy", () => {
  let scratch: string;
  const saved = new Map<string, string | undefined>();

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "settings-repo-test-"));
    for (const name of GIT_VARIABLES) {
      saved.set(name, process.env[name]);
    }
    // A machine with no git identity: an empty global config, no system one.
    const globalConfig = join(scratch, "gitconfig");
    writeFileSync(globalConfig, "");
    process.env.GIT_CONFIG_GLOBAL = globalConfig;
    process.env.GIT_CONFIG_NOSYSTEM = "1";
  });

  afterEach(() => {
    for (const name of GIT_VARIABLES) {
      const value = saved.get(name);
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    rmSync(scratch, { recursive: true, force: true });
  });

  test("should commit the starter once, as the GitHub account when git has no identity", async () => {
    // Act
    const copy = await starterCopy(VERSION, YOU);

    // Assert
    expect(copy.ok).toBe(true);
    if (!copy.ok) {
      return;
    }
    try {
      expect(git(copy.root, ["log", "--format=%s|%an|%ae"])).toBe(
        `${STARTER_COMMIT}|${YOU}|${YOU}@users.noreply.github.com`,
      );
      expect(git(copy.root, ["ls-files"]).split("\n").sort()).toEqual([...STARTER_PATHS].sort());
      expect(git(copy.root, ["status", "--porcelain"])).toBe("");
    } finally {
      copy.remove();
    }
    expect(existsSync(copy.root)).toBe(false);
  });

  test("should move the copy into an empty folder and drop the temp one", async () => {
    // Arrange
    const copy = await starterCopy(VERSION, YOU);
    if (!copy.ok) {
      throw new Error("no starter copy");
    }
    const folder = join(scratch, "deep", "settings");

    // Act
    moveCopy(copy, folder);

    // Assert
    expect(readFileSync(join(folder, "sync-config.json"), "utf8")).toContain('"schemaVersion": 2');
    expect(git(folder, ["log", "--format=%s"])).toBe(STARTER_COMMIT);
    expect(existsSync(copy.root)).toBe(false);
  });
});

describe("folderHasEntries", () => {
  test("should be false for a missing or empty folder and true for a file or a full folder", () => {
    // Arrange
    const scratch = mkdtempSync(join(tmpdir(), "settings-repo-test-"));
    try {
      const file = join(scratch, "f");
      writeFileSync(file, "x");

      // Act / Assert
      expect(folderHasEntries(join(scratch, "missing"))).toBe(false);
      expect(folderHasEntries(file)).toBe(true);
      expect(folderHasEntries(scratch)).toBe(true);
      rmSync(file);
      expect(folderHasEntries(scratch)).toBe(false);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
