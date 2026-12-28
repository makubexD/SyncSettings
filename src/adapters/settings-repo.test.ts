import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createOnGitHub,
  folderHasEntries,
  halfDoneStarter,
  moveCopy,
  nameCheck,
  reusableFolder,
  STARTER_COMMIT,
  starterCopy,
} from "./settings-repo.ts";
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

describe("nameCheck", () => {
  test.each([
    ["a repo with a commit", 0, '{"isEmpty":false}', "", "taken"],
    ["an empty repo", 0, '{"isEmpty":true}', "", "empty"],
    ["no repo", 1, "", "GraphQL: Could not resolve to a Repository with the name 'you/s'.", "free"],
  ] as const)("should read %s", (_label, code, stdout, stderr, want) => {
    expect(nameCheck("you/s", { code, stdout, stderr })).toBe(want);
  });

  test("should give gh's first line when it can't tell", () => {
    expect(nameCheck("you/s", { code: 1, stdout: "", stderr: "HTTP 502\nmore" })).toEqual({
      error: "ERROR: gh couldn't check you/s: HTTP 502",
    });
  });
});

describe("reusableFolder", () => {
  let scratch: string;

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "settings-repo-test-"));
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  /** A git repo at `scratch/<name>` with one commit and, optionally, an origin. */
  function repo(name: string, subject: string, origin?: string): string {
    const root = join(scratch, name);
    spawnSync("git", ["init", "-q", "-b", "master", root]);
    writeFileSync(join(root, "sync-config.json"), "{}\n");
    git(root, ["add", "-A"]);
    git(root, ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", subject]);
    if (origin !== undefined) {
      git(root, ["remote", "add", "origin", origin]);
    }
    return root;
  }

  test.each([
    ["the starter with no origin", STARTER_COMMIT, undefined, "reuse"],
    ["the starter with its origin", STARTER_COMMIT, "https://github.com/you/s.git", "push"],
    ["the starter with another origin", STARTER_COMMIT, "https://github.com/you/other.git", undefined],
    ["another first commit", "Something else", undefined, undefined],
  ] as const)("should read %s for a new repo", (_label, subject, origin, want) => {
    // Arrange
    const root = repo("a", subject, origin);

    // Act / Assert
    expect(reusableFolder(root, { kind: "create", name: "s" }, "you")).toBe(want);
  });

  test.each([
    ["a clone of the same repo", "https://github.com/you/settings.git", "reuse"],
    ["a clone of another repo", "https://github.com/you/other.git", undefined],
  ] as const)("should read %s for an existing repo", (_label, origin, want) => {
    // Arrange
    const root = repo("b", "Anything", origin);

    // Act / Assert
    expect(reusableFolder(root, { kind: "clone", which: "you/settings" }, "you")).toBe(want);
  });

  test("should take any owner's origin before the login is known", () => {
    // Arrange
    const root = repo("c", STARTER_COMMIT, "https://github.com/someone/s.git");

    // Act / Assert
    expect(reusableFolder(root, { kind: "create", name: "s" }, undefined)).toBe("push");
  });

  test("should not reuse a folder that isn't a repo", () => {
    expect(reusableFolder(scratch, { kind: "create", name: "s" }, "you")).toBeUndefined();
  });
});

describe("halfDoneStarter", () => {
  let scratch: string;

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "settings-repo-test-"));
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  /** A git repo at `scratch/<name>` with one commit per subject. */
  function repo(name: string, subjects: readonly string[]): string {
    const root = join(scratch, name);
    spawnSync("git", ["init", "-q", "-b", "master", root]);
    subjects.forEach((subject, index) => {
      writeFileSync(join(root, "sync-config.json"), `{"n": ${index}}\n`);
      git(root, ["add", "-A"]);
      git(root, ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", subject]);
    });
    return root;
  }

  /** `root` pushed to a bare repo at `scratch/remote.git` as its origin. */
  function pushed(root: string): void {
    const bare = join(scratch, "remote.git");
    spawnSync("git", ["init", "-q", "--bare", "-b", "master", bare]);
    git(root, ["remote", "add", "origin", bare]);
    git(root, ["push", "-q", "-u", "origin", "master"]);
  }

  test("should be true when the starter was never pushed and has no origin", () => {
    // Arrange
    const root = repo("a", [STARTER_COMMIT]);

    // Act / Assert
    expect(halfDoneStarter(root)).toBe(true);
  });

  test("should be true when the starter has its origin but the push never landed", () => {
    // Arrange
    const root = repo("a", [STARTER_COMMIT]);
    git(root, ["remote", "add", "origin", "https://github.com/you/s.git"]);

    // Act / Assert
    expect(halfDoneStarter(root)).toBe(true);
  });

  test("should be false when the starter was pushed", () => {
    // Arrange
    const root = repo("a", [STARTER_COMMIT]);
    pushed(root);

    // Act / Assert
    expect(halfDoneStarter(root)).toBe(false);
  });

  test.each([
    ["another first commit", ["Something else"]],
    ["a commit after the starter", [STARTER_COMMIT, "Later"]],
  ] as const)("should be false when the repo has %s", (_label, subjects) => {
    // Arrange
    const root = repo("a", subjects);

    // Act / Assert
    expect(halfDoneStarter(root)).toBe(false);
  });

  test("should be false when the folder isn't a repo", () => {
    expect(halfDoneStarter(scratch)).toBe(false);
  });
});

describe("createOnGitHub", () => {
  let scratch: string;
  const savedGh = process.env.GH;

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "settings-repo-test-"));
  });

  afterEach(() => {
    if (savedGh === undefined) {
      delete process.env.GH;
    } else {
      process.env.GH = savedGh;
    }
    rmSync(scratch, { recursive: true, force: true });
  });

  test.skipIf(process.platform === "win32")(
    "should set origin to the HTTPS address when gh added an SSH one",
    async () => {
      // Arrange: a gh that, like git_protocol ssh, adds an SSH origin.
      const folder = join(scratch, "settings");
      spawnSync("git", ["init", "-q", folder]);
      const stub = join(scratch, "gh");
      writeFileSync(
        stub,
        `#!/usr/bin/env bash\ngit -C '${folder}' remote add origin git@github.com:${YOU}/s.git\n`,
        { mode: 0o755 },
      );
      process.env.GH = stub;

      // Act
      const made = await createOnGitHub("s", folder, `${YOU}/s`);

      // Assert
      expect(made.ok).toBe(true);
      expect(git(folder, ["config", "--get", "remote.origin.url"])).toBe(
        `https://github.com/${YOU}/s.git`,
      );
    },
  );
});
