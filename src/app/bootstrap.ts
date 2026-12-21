/**
 * Contract "Settings repo", `mksync bootstrap [--dry-run]`: the built-in Ubuntu
 * bootstrap's package steps on the settings repo. A usage error is the
 * parser's; then off Ubuntu stops (exit 1) before the repo lookup; then the
 * lookup's own error; then the script, whose exit code is the command's.
 */

import type { BootstrapCommand } from "../cli/parse.ts";
import { failure } from "./export.ts";
import type { Result } from "./export.ts";

/** Off Ubuntu, before the repo lookup. */
const UBUNTU_ONLY = "ERROR: bootstrap is Ubuntu only.";

/** The script's option that skips import, links, plugins and preview. */
const PACKAGES_ONLY = "--packages-only";

const DRY_RUN = "--dry-run";

/** Where the settings repo is, or the lookup's error line. */
export type RepoLookup =
  | { readonly ok: true; readonly repoRoot: string }
  | { readonly ok: false; readonly message: string };

/** The machine facts and the script run `executeBootstrap` needs. */
export interface BootstrapDeps {
  /** Whether this machine runs Ubuntu (Linux, os-release `ID=ubuntu`). */
  readonly isUbuntu: () => boolean;
  readonly locateRepo: () => RepoLookup;
  /** Runs the bootstrap on `repoRoot` with `args`; its exit code. */
  readonly runScript: (
    repoRoot: string,
    args: readonly string[],
  ) => Promise<number>;
}

/** Runs `mksync bootstrap`; the script prints its own output. */
export async function executeBootstrap(
  command: BootstrapCommand,
  deps: BootstrapDeps,
): Promise<Result> {
  if (!deps.isUbuntu()) {
    return failure(UBUNTU_ONLY);
  }
  const located = deps.locateRepo();
  if (!located.ok) {
    return failure(located.message);
  }
  const code = await deps.runScript(located.repoRoot, [
    PACKAGES_ONLY,
    ...(command.dryRun ? [DRY_RUN] : []),
  ]);
  return { code, stdout: "", stderr: "" };
}
