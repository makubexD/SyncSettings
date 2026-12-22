import { describe, expect, test } from "bun:test";
import { runSteps } from "./engine.ts";
import type { Prompter, Reply } from "./engine.ts";
import {
  defaultFolder,
  flagRefusal,
  repoChoice,
  repoSameAs,
  repoSteps,
  repoWillLine,
} from "./repo-steps.ts";
import type { RepoAnswers, RepoChecks, RepoFlags } from "./repo-steps.ts";

const YOU = "you";
const HOME = "/home/you";

/** GitHub as these tests see it: `taken` exists with a commit; `you/settings`
 * is a settings repo; `full` is a folder that isn't empty. */
const CHECKS: RepoChecks = {
  you: YOU,
  nameTaken: (name) => (name === "taken" ? "taken" : name === "empty" ? "empty" : "free"),
  readable: (which) => which === "you/settings",
  folderPath: (given) => (given.startsWith("~/") ? `${HOME}/${given.slice(2)}` : `/work/${given}`),
  folderHasEntries: (path) => path === "/work/full" || path === "/work/half",
  // `half` holds the starter a half-done create of `mksync-settings` left.
  reuses: (path, target) =>
    path === "/work/half" && target.kind === "create" && target.name === "mksync-settings",
};

/** Replies in order; records every ask (by title), retry and note. */
function scripted(replies: readonly Reply[]): { prompter: Prompter; log: string[] } {
  const queue = [...replies];
  const log: string[] = [];
  return {
    log,
    prompter: {
      ask: (question) => {
        log.push(`ask ${question.title}`);
        return Promise.resolve(queue.shift() ?? { kind: "end" });
      },
      retry: (line) => {
        log.push(`retry ${line}`);
      },
      endGroup: () => {},
      note: (line) => {
        log.push(`note ${line}`);
      },
    },
  };
}

const say = (text: string): Reply => ({ kind: "answer", text });
const BACK: Reply = { kind: "back" };

async function run(flags: RepoFlags, replies: readonly Reply[], checks: RepoChecks = CHECKS) {
  const { prompter, log } = scripted(replies);
  const result = await runSteps(repoSteps(flags, checks), {} as RepoAnswers, prompter);
  return { result, log };
}

describe("repoSteps", () => {
  test("should take a new repo, its default name and folder when every answer is empty", async () => {
    // Act
    const { result, log } = await run({}, [say(""), say(""), say("")]);

    // Assert
    expect(log).toEqual(["note No settings repo found on this machine.", "ask settings repo", "ask repo name", "ask folder"]);
    expect(result.kind === "done" && repoChoice(result.state, CHECKS, false)).toEqual({
      kind: "create",
      name: "mksync-settings",
      folder: `${HOME}/mksync-settings`,
    });
  });

  test("should ask the name again when it is taken", async () => {
    // Act
    const { result, log } = await run({}, [say("1"), say("taken"), say("mine"), say("")]);

    // Assert
    expect(log).toContain("retry you/taken already exists; pick another name.");
    expect(result.kind === "done" && result.state.name).toBe("mine");
  });

  test("should ask which repo again when it can't be read as a settings repo", async () => {
    // Act
    const { result, log } = await run({}, [say("2"), say("you/other"), say("you/settings"), say("")]);

    // Assert
    expect(log).toContain("retry can't read you/other as a settings repo.");
    expect(result.kind === "done" && repoChoice(result.state, CHECKS, false)).toEqual({
      kind: "clone",
      which: "you/settings",
      folder: `${HOME}/settings`,
    });
  });

  test("should go back from the name to the repo step, and switching drops the name", async () => {
    // Act
    const { result, log } = await run({}, [say("1"), BACK, say("2"), say("you/settings"), say("")]);

    // Assert
    expect(log.filter((line) => line.startsWith("ask")).slice(0, 3)).toEqual([
      "ask settings repo",
      "ask repo name",
      "ask settings repo",
    ]);
    expect(result.kind === "done" && result.state.name).toBeUndefined();
  });

  test("should let the folder's default follow the name", async () => {
    // Act
    const { result } = await run({}, [say("1"), say("work-settings"), say("")]);

    // Assert
    expect(result.kind === "done" && result.state.folder).toBe("~/work-settings");
  });

  test("should refuse a folder that isn't empty and ask again", async () => {
    // Act
    const { result, log } = await run({}, [say(""), say(""), say("full"), say("empty")]);

    // Assert
    expect(log).toContain("retry full exists and isn't empty.");
    expect(result.kind === "done" && repoChoice(result.state, CHECKS, false)?.folderFlag).toBe("empty");
  });

  test("should take a folder a half-done setup left for the same repo", async () => {
    // Act
    const { result, log } = await run({}, [say(""), say(""), say("half")]);

    // Assert
    expect(log.some((line) => line.startsWith("retry"))).toBe(false);
    expect(result.kind === "done" && result.state.folder).toBe("half");
  });

  test("should take an empty repo's name: setup pushes to it", async () => {
    // Act
    const { result, log } = await run({}, [say(""), say("empty"), say("")]);

    // Assert
    expect(log.some((line) => line.startsWith("retry"))).toBe(false);
    expect(result.kind === "done" && result.state.name).toBe("empty");
  });

  test("should ask nothing with a repo flag and --yes", async () => {
    // Act
    const { result, log } = await run({ cloneRepo: "you/settings", yes: true }, []);

    // Assert
    expect(log).toEqual([]);
    expect(result.kind === "done" && result.state.folder).toBe("~/settings");
  });

  test("should still ask the repo step with --repo-folder alone", async () => {
    // Act
    const { result, log } = await run({ repoFolder: "elsewhere" }, [say(""), say("")]);

    // Assert
    expect(log).toEqual(["note No settings repo found on this machine.", "ask settings repo", "ask repo name"]);
    expect(result.kind === "done" && result.state.folder).toBe("elsewhere");
  });

  test("should stop with the no-terminal line when input ends at the which step", async () => {
    // Act
    const { result } = await run({}, [say("2")]);

    // Assert
    expect(result).toEqual({
      kind: "stop",
      stop: {
        message:
          "ERROR: mksync setup needs a terminal, or --create-repo <name> or --clone-repo <owner/name> with --yes.",
        code: 2,
      },
    });
  });
});

describe("repoSteps defaults taken without asking", () => {
  /** The defaults' own folders: `~/settings` isn't empty, `~/mksync-settings`
   * holds what a half-done create left. */
  const FULL_DEFAULTS: RepoChecks = {
    ...CHECKS,
    folderHasEntries: (path) =>
      path === `${HOME}/settings` || path === `${HOME}/mksync-settings`,
    reuses: (path, target) =>
      path === `${HOME}/mksync-settings` && target.kind === "create",
  };
  const FOLDER_STOP = {
    kind: "stop",
    stop: { message: "ERROR: ~/settings exists and isn't empty; pass --repo-folder <path>.", code: 2 },
  } as const;

  test("should stop when --yes takes a default folder that isn't empty", async () => {
    // Act
    const { result } = await run({ cloneRepo: "you/settings", yes: true }, [], FULL_DEFAULTS);

    // Assert
    expect(result).toEqual(FOLDER_STOP);
  });

  test("should stop when input ends at a default folder that isn't empty", async () => {
    // Act
    const { result } = await run({ cloneRepo: "you/settings" }, [], FULL_DEFAULTS);

    // Assert
    expect(result).toEqual(FOLDER_STOP);
  });

  test("should take a default folder a half-done setup left when input ends", async () => {
    // Act
    const { result } = await run({}, [], FULL_DEFAULTS);

    // Assert
    expect(result.kind === "done" && result.state.folder).toBe("~/mksync-settings");
  });

  test("should stop when input ends at the name and the default name is taken", async () => {
    // Arrange
    const takenDefault: RepoChecks = {
      ...CHECKS,
      nameTaken: (name) => (name === "mksync-settings" ? "taken" : "free"),
    };

    // Act
    const { result } = await run({}, [], takenDefault);

    // Assert
    expect(result).toEqual({
      kind: "stop",
      stop: { message: "ERROR: you/mksync-settings already exists; pick another name.", code: 1 },
    });
  });
});

describe("repoSteps in a half-done setup's folder", () => {
  /** Setup run from inside `/work/half`, which a half-done create left. */
  const HALF = "/work/half";
  /** As `reusableFolder` reads it: a starter with no `origin` is finished
   * under any new name, never as a clone. */
  const HALF_CHECKS: RepoChecks = {
    ...CHECKS,
    folderPath: (given) => (given.startsWith("/") ? given : CHECKS.folderPath(given)),
    reuses: (path, target) => path === HALF && target.kind === "create",
  };
  /** A starter whose `origin` is already `you/mksync-settings`: only that name. */
  const HALF_WITH_ORIGIN: RepoChecks = {
    ...HALF_CHECKS,
    reuses: (path, target) => path === HALF && target.kind === "create" && target.name === "mksync-settings",
  };
  const HALF_LINE = `note Setup didn't finish in ${HALF}; answer as before to finish it.`;

  test("should say setup didn't finish there in place of no settings repo found", async () => {
    // Act
    const { log } = await run({ halfDone: HALF }, [say(""), say(""), say("")], HALF_CHECKS);

    // Assert
    expect(log).toEqual([HALF_LINE, "ask settings repo", "ask repo name", "ask folder"]);
  });

  test("should suggest that folder when every answer is empty", async () => {
    // Act
    const { result } = await run({ halfDone: HALF }, [say(""), say(""), say("")], HALF_CHECKS);

    // Assert
    expect(result.kind === "done" && repoChoice(result.state, HALF_CHECKS, false)).toEqual({
      kind: "create",
      name: "mksync-settings",
      folder: HALF,
      folderFlag: HALF,
    });
  });

  test("should take that folder when --yes answers the folder", async () => {
    // Act
    const { result } = await run(
      { halfDone: HALF, createRepo: "mksync-settings", yes: true },
      [],
      HALF_CHECKS,
    );

    // Assert
    expect(result.kind === "done" && result.state.folder).toBe(HALF);
  });

  test.each([
    ["a clone of a starter with no origin", { cloneRepo: "you/settings" }, HALF_CHECKS, "~/settings"],
    ["a clone of a starter with its origin", { cloneRepo: "you/settings" }, HALF_WITH_ORIGIN, "~/settings"],
    ["another name than the starter's origin", { createRepo: "mine" }, HALF_WITH_ORIGIN, "~/mine"],
  ] as const)("should suggest the usual folder when setup can't finish that one for %s", async (_label, repo, checks, want) => {
    // Act
    const { result } = await run({ halfDone: HALF, ...repo, yes: true }, [], checks);

    // Assert
    expect(result.kind === "done" && result.state.folder).toBe(want);
  });

  test("should suggest that folder for any new name when the starter has no origin", async () => {
    // Act
    const { result } = await run({ halfDone: HALF, createRepo: "mine", yes: true }, [], HALF_CHECKS);

    // Assert
    expect(result.kind === "done" && result.state.folder).toBe(HALF);
  });

  test("should check that folder once per repo when the question is asked and answered", async () => {
    // Arrange
    const asked: string[] = [];
    const counting: RepoChecks = {
      ...HALF_CHECKS,
      reuses: (path, target) => {
        asked.push(`${path} ${target.kind === "create" ? target.name : target.which}`);
        return HALF_CHECKS.reuses(path, target);
      },
    };

    // Act
    await run({ halfDone: HALF }, [say(""), say(""), say("")], counting);

    // Assert
    expect(asked).toEqual([`${HALF} mksync-settings`]);
  });

  test("should keep the default's form when that folder is the default's", async () => {
    // Arrange
    const atDefault: RepoChecks = {
      ...HALF_CHECKS,
      folderHasEntries: (path) => path === `${HOME}/mksync-settings`,
      reuses: (path) => path === `${HOME}/mksync-settings`,
    };

    // Act
    const { result } = await run({ halfDone: `${HOME}/mksync-settings` }, [say(""), say(""), say("")], atDefault);

    // Assert
    expect(result.kind === "done" && result.state.folder).toBe("~/mksync-settings");
  });
});

describe("defaultFolder", () => {
  test.each([
    ["Linux and macOS", false, "~/s"],
    ["Windows", true, `%USERPROFILE%${String.fromCharCode(92)}s`],
  ])("should suggest the home form on %s", (_label, windows, want) => {
    expect(defaultFolder("s", windows)).toBe(want);
  });
});

describe("flagRefusal", () => {
  test.each([
    [{ createRepo: "taken" }, "ERROR: you/taken already exists; pick another name."],
    [{ cloneRepo: "you/other" }, "ERROR: can't read you/other as a settings repo."],
  ])("should refuse %o with exit 1", (flags, message) => {
    expect(flagRefusal(flags, CHECKS)).toEqual({ message, code: 1 });
  });

  test("should let good flags through", () => {
    expect(flagRefusal({ createRepo: "free" }, CHECKS)).toBeUndefined();
    expect(flagRefusal({ cloneRepo: "you/settings" }, CHECKS)).toBeUndefined();
  });
});

describe("the review's repo lines", () => {
  test("should describe a new repo and repeat its flags", () => {
    // Arrange
    const choice = { kind: "create", name: "s", folder: "/w/x", folderFlag: "x" } as const;

    // Act / Assert
    expect(repoWillLine(choice, YOU, "~/s")).toBe(
      "make a private GitHub repo you/s from mksync's starter, in ~/s",
    );
    expect(repoSameAs(choice, "linux")).toBe(" --create-repo s --repo-folder x");
  });

  test("should quote a folder with a space for the line's shell", () => {
    // Arrange
    const choice = {
      kind: "create",
      name: "s",
      folder: "/w/my s",
      folderFlag: "~/my s",
    } as const;

    // Act / Assert
    expect(repoSameAs(choice, "linux")).toBe(" --create-repo s --repo-folder '~/my s'");
    expect(repoSameAs(choice, "windows")).toBe(" --create-repo s --repo-folder '~/my s'");
  });

  test("should describe a clone and leave out the default folder", () => {
    // Arrange
    const choice = { kind: "clone", which: "you/settings", folder: "/home/you/settings" } as const;

    // Act / Assert
    expect(repoWillLine(choice, YOU, "~/settings")).toBe("clone you/settings into ~/settings");
    expect(repoSameAs(choice, "linux")).toBe(" --clone-repo you/settings");
  });
});
