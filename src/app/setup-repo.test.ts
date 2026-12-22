import { describe, expect, test } from "bun:test";
import {
  alreadyHasRepo,
  halfDoneElsewhere,
  halfDoneSetup,
  NO_TERMINAL_NO_REPO,
  noRepoStop,
  repoFolderPath,
} from "./setup-repo.ts";

const HOME = "/home/user";
const CWD = "/work";
const REPO = "/home/user/mksync-settings";

/** Folders that exist and hold something, for the folder check. */
const FULL = new Set(["/work/full", "/home/user/full"]);

const folderHasEntries = (path: string): boolean => FULL.has(path);

describe("alreadyHasRepo", () => {
  test.each([
    ["--create-repo", { createRepo: "x" }],
    ["--clone-repo", { cloneRepo: "o/n" }],
  ])("should refuse %s on a machine that has a settings repo", (_flag, flags) => {
    // Act
    const refused = alreadyHasRepo(flags, REPO);

    // Assert
    expect(refused).toEqual({
      code: 1,
      stdout: "",
      stderr:
        `ERROR: this machine already uses the settings repo at ${REPO}.\n` +
        "mksync setup uses it; to start over with another, move that folder away first.\n",
    });
  });

  test("should ignore --repo-folder alone when a settings repo is found", () => {
    // Act
    const refused = alreadyHasRepo({ repoFolder: "elsewhere" }, REPO);

    // Assert
    expect(refused).toBeUndefined();
  });
});

describe("repoFolderPath", () => {
  test.each([
    ["~ alone", "~", HOME],
    ["a path under ~", "~/settings", "/home/user/settings"],
    ["a relative path", "full", "/work/full"],
    ["an absolute path", "/srv/settings", "/srv/settings"],
    ["%USERPROFILE% alone", "%USERPROFILE%", HOME],
    ["a path under %USERPROFILE%", `%USERPROFILE%${String.fromCharCode(92)}settings`, "/home/user/settings"],
  ])("should resolve %s", (_label, given, want) => {
    // Act
    const path = repoFolderPath(given, HOME, CWD, "/");

    // Assert
    expect(path).toBe(want);
  });
});

describe("noRepoStop", () => {
  const deps = { home: HOME, cwd: CWD, separator: "/", folderHasEntries };

  test("should refuse a --repo-folder that exists and isn't empty, naming it as given", () => {
    // Act
    const stop = noRepoStop({ createRepo: "a", repoFolder: "full" }, deps);

    // Assert
    expect(stop).toEqual({
      code: 2,
      stdout: "",
      stderr: "ERROR: --repo-folder: full exists and isn't empty.\n",
    });
  });

  test("should let through a --repo-folder a half-done setup left (a rerun)", () => {
    // Act
    const stop = noRepoStop(
      { createRepo: "a", repoFolder: "full" },
      { ...deps, reruns: (path) => path === "/work/full" },
    );

    // Assert
    expect(stop).toBeUndefined();
  });

  test("should refuse --yes with no repo flag", () => {
    // Act
    const stop = noRepoStop({ yes: true }, deps);

    // Assert
    expect(stop?.code).toBe(2);
    expect(stop?.stderr).toBe(
      "ERROR: mksync setup --yes needs --create-repo <name> or --clone-repo <owner/name>; no settings repo was found.\n",
    );
  });

  test("should check the folder before --yes", () => {
    // Act
    const stop = noRepoStop({ yes: true, repoFolder: "~/full" }, deps);

    // Assert
    expect(stop?.stderr).toBe("ERROR: --repo-folder: ~/full exists and isn't empty.\n");
  });

  test.each([
    ["an empty folder", { createRepo: "a", repoFolder: "empty" }],
    ["--yes with --create-repo", { createRepo: "a", yes: true }],
    ["--yes with --clone-repo", { cloneRepo: "o/n", yes: true }],
    ["no flags", {}],
  ])("should let %s go on", (_label, flags) => {
    // Act
    const stop = noRepoStop(flags, deps);

    // Assert
    expect(stop).toBeUndefined();
  });
});

describe("NO_TERMINAL_NO_REPO", () => {
  test("should name the repo flags first", () => {
    expect(NO_TERMINAL_NO_REPO).toBe(
      "ERROR: mksync setup needs a terminal, or --create-repo <name> or --clone-repo <owner/name> with --yes.",
    );
  });
});

describe("halfDoneSetup", () => {
  /** The found repo is the starter a half-done create left; `/home/user/live`
   * still holds a settings repo, `/home/user/gone` no longer does. */
  const STARTER = (folder: string): boolean => folder === REPO;
  const HOLDS_REPO = (folder: string): boolean => folder === "/home/user/live";
  const FOUND = { repoRoot: REPO, recorded: undefined };
  const FINISH = { kind: "finish" } as const;

  test.each([
    ["nothing is recorded", FOUND],
    ["the record names that folder (a pull ran there)", { ...FOUND, recorded: REPO }],
    ["the record names a folder that no longer holds a repo", { ...FOUND, recorded: "/home/user/gone" }],
  ] as const)("should finish the half-done starter when %s", (_label, found) => {
    expect(halfDoneSetup(found, STARTER, HOLDS_REPO)).toEqual(FINISH);
  });

  test("should name the recorded repo when another folder still holds one", () => {
    expect(halfDoneSetup({ ...FOUND, recorded: "/home/user/live" }, STARTER, HOLDS_REPO)).toEqual({
      kind: "elsewhere",
      repo: "/home/user/live",
    });
  });

  test("should leave a repo that isn't a half-done starter alone", () => {
    expect(halfDoneSetup(FOUND, () => false, HOLDS_REPO)).toBeUndefined();
  });

  test("should finish when the recorded folder is a half-done starter too", () => {
    const OTHER_STARTER = "/home/user/other";
    const starters = (folder: string): boolean => folder === REPO || folder === OTHER_STARTER;
    const holds = (folder: string): boolean => folder === OTHER_STARTER;
    expect(halfDoneSetup({ ...FOUND, recorded: OTHER_STARTER }, starters, holds)).toEqual(FINISH);
  });
});

describe("halfDoneElsewhere", () => {
  test("should stop, exit 1, naming both folders when another folder holds the settings repo", () => {
    expect(halfDoneElsewhere(REPO, "/home/user/live")).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "ERROR: this machine already uses the settings repo at /home/user/live.\n" +
        `${REPO} holds a setup that didn't finish; run mksync setup from another folder to use /home/user/live, or delete ${REPO}.\n`,
    });
  });
});
