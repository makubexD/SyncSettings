import { describe, expect, test } from "bun:test";
import { executeBootstrap } from "./bootstrap.ts";
import type { BootstrapDeps } from "./bootstrap.ts";

const REPO_ROOT = "/settings";

const LOOKUP_ERROR =
  "ERROR: mksync can't find your settings repo. Run mksync setup to make or clone one.";

const UBUNTU_ONLY = "ERROR: bootstrap is Ubuntu only.\n";

const SUDO_HINT =
  "Run mksync bootstrap from a terminal so sudo can ask for its password.\n";

/** The script's exit when this machine can't run it, sudo's refusal among them. */
const CANT_RUN_CODE = 2;

/** Deps for an Ubuntu machine with a settings repo, recording each call. */
function makeDeps(overrides: Partial<BootstrapDeps> = {}): {
  deps: BootstrapDeps;
  calls: string[];
} {
  const calls: string[] = [];
  const deps: BootstrapDeps = {
    isUbuntu: () => true,
    stdinIsTerminal: () => true,
    locateRepo: () => {
      calls.push("locate");
      return { ok: true, repoRoot: REPO_ROOT };
    },
    runScript: async (repoRoot, args) => {
      calls.push(`run ${repoRoot} ${args.join(" ")}`);
      return 0;
    },
    ...overrides,
  };
  return { deps, calls };
}

describe("executeBootstrap", () => {
  test("should run the script with --packages-only on the settings repo when on Ubuntu", async () => {
    // Arrange
    const { deps, calls } = makeDeps();

    // Act
    const result = await executeBootstrap({ kind: "bootstrap", dryRun: false }, deps);

    // Assert
    expect(result).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(calls).toEqual(["locate", `run ${REPO_ROOT} --packages-only`]);
  });

  test("should pass --dry-run on to the script when given", async () => {
    // Arrange
    const { deps, calls } = makeDeps();

    // Act
    await executeBootstrap({ kind: "bootstrap", dryRun: true }, deps);

    // Assert
    expect(calls).toEqual(["locate", `run ${REPO_ROOT} --packages-only --dry-run`]);
  });

  test("should end with the script's exit code when it fails", async () => {
    // Arrange
    const { deps } = makeDeps({ runScript: async () => 130 });

    // Act
    const result = await executeBootstrap({ kind: "bootstrap", dryRun: false }, deps);

    // Assert
    expect(result.code).toBe(130);
  });

  test("should add the sudo hint when the script exits 2 with no terminal", async () => {
    // Arrange
    const { deps } = makeDeps({
      stdinIsTerminal: () => false,
      runScript: async () => CANT_RUN_CODE,
    });

    // Act
    const result = await executeBootstrap({ kind: "bootstrap", dryRun: false }, deps);

    // Assert
    expect(result).toEqual({ code: CANT_RUN_CODE, stdout: "", stderr: SUDO_HINT });
  });

  test.each([
    ["at a terminal", true, false, CANT_RUN_CODE],
    ["with --dry-run, which never asks sudo", false, true, CANT_RUN_CODE],
    ["when a step failed (exit 1)", false, false, 1],
  ])("should add no hint %s", async (_label, terminal, dryRun, code) => {
    // Arrange
    const { deps } = makeDeps({
      stdinIsTerminal: () => terminal,
      runScript: async () => code,
    });

    // Act
    const result = await executeBootstrap({ kind: "bootstrap", dryRun }, deps);

    // Assert
    expect(result).toEqual({ code, stdout: "", stderr: "" });
  });

  test("should stop with exit 1 before the repo lookup when the machine isn't Ubuntu", async () => {
    // Arrange
    const { deps, calls } = makeDeps({ isUbuntu: () => false });

    // Act
    const result = await executeBootstrap({ kind: "bootstrap", dryRun: false }, deps);

    // Assert
    expect(result).toEqual({ code: 1, stdout: "", stderr: UBUNTU_ONLY });
    expect(calls).toEqual([]);
  });

  test("should stop with the lookup's error and run nothing when there is no settings repo", async () => {
    // Arrange
    const { deps, calls } = makeDeps({
      locateRepo: () => ({ ok: false, message: LOOKUP_ERROR }),
    });

    // Act
    const result = await executeBootstrap({ kind: "bootstrap", dryRun: false }, deps);

    // Assert
    expect(result).toEqual({ code: 1, stdout: "", stderr: `${LOOKUP_ERROR}\n` });
    expect(calls).toEqual([]);
  });
});
