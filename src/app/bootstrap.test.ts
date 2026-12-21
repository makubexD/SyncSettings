import { describe, expect, test } from "bun:test";
import { executeBootstrap } from "./bootstrap.ts";
import type { BootstrapDeps } from "./bootstrap.ts";

const REPO_ROOT = "/settings";

const LOOKUP_ERROR =
  "ERROR: mksync can't find your settings repo. Run mksync setup to make or clone one.";

const UBUNTU_ONLY = "ERROR: bootstrap is Ubuntu only.\n";

/** Deps for an Ubuntu machine with a settings repo, recording each call. */
function makeDeps(overrides: Partial<BootstrapDeps> = {}): {
  deps: BootstrapDeps;
  calls: string[];
} {
  const calls: string[] = [];
  const deps: BootstrapDeps = {
    isUbuntu: () => true,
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
