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

/** The script's exit when this machine can't run it, sudo's refusal among them. */
const CANT_RUN_CODE = 2;

/** After exit 2 with no terminal: sudo had nowhere to ask for its password. */
const SUDO_HINT =
  "Run mksync bootstrap from a terminal so sudo can ask for its password.";

/** Where the settings repo is, or the lookup's error line. */
export type RepoLookup =
  | { readonly ok: true; readonly repoRoot: string }
  | { readonly ok: false; readonly message: string };

/** The machine facts and the script run `executeBootstrap` needs. */
export interface BootstrapDeps {
  /** Whether this machine runs Ubuntu (Linux, os-release `ID=ubuntu`). */
  readonly isUbuntu: () => boolean;
  /** Whether stdin, which the script inherits, is a terminal sudo can ask in. */
  readonly stdinIsTerminal: () => boolean;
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
  // Checked after the script, never before: a cached sudo ticket or a
  // NOPASSWD rule needs no terminal.
  const sudoHadNoTerminal =
    code === CANT_RUN_CODE && !command.dryRun && !deps.stdinIsTerminal();
  return sudoHadNoTerminal
    ? failure(SUDO_HINT, code)
    : { code, stdout: "", stderr: "" };
}
