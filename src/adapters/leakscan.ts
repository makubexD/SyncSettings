/**
 * The leak scan run before anything is committed: the bash script
 * `scripts/ci/leak-scan.sh`, kept in bash by decision 4 of the phase 8 plan.
 * Contract "Settings repo": the program carries it, so a settings repo needs
 * no copy. It runs the same way and keeps its three outcomes apart.
 */

import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { decode, run, which } from "./process.ts";
import { builtInScript, withScriptFile } from "./script-file.ts";

/** The scan script's text, built into the program (`builtInScript`). */
export function leakScanText(): Promise<string> {
  return builtInScript(
    () => import("../../scripts/ci/leak-scan.sh", { with: { type: "text" } }),
    new URL("../../scripts/ci/leak-scan.sh", import.meta.url),
  );
}

/** The file name the scan runs under, in its temp folder. */
const SCAN_FILE_NAME = "leak-scan.sh";

/** Git for Windows keeps `bash.exe` in `<root>\bin`. */
const GIT_BASH = win32.join("bin", "bash.exe");

/** A command that could not start has no exit code; report it as -1. */
const FAILED_TO_START = -1;

/** How the scan ended: clean, hits to report, or it could not run. */
export type LeakScanKind = "clean" | "hits" | "could-not-run";

/** What one leak scan returned: its kind, exit code and output. */
export interface LeakScanResult {
  readonly kind: LeakScanKind;
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * The bash that runs the scan: `bash` from `PATH` off Windows. On Windows a
 * bare `bash` can be WSL's launcher in System32, so it is Git's own
 * `bash.exe`, found from `git` the way the PowerShell engine's `Find-GitBash`
 * does: `git.exe` sits in `<root>\cmd`, or in `<root>\mingw64\bin` under a
 * Git Bash shell. `undefined` when there is none.
 */
export function findBash(
  platform: NodeJS.Platform,
  gitPath: string | null,
  exists: (path: string) => boolean,
): string | undefined {
  if (platform !== "win32") {
    return "bash";
  }
  if (gitPath === null) {
    return undefined;
  }
  const parent = win32.dirname(win32.dirname(gitPath));
  return [parent, win32.dirname(parent)]
    .map((root) => win32.join(root, GIT_BASH))
    .find((candidate) => exists(candidate));
}

/**
 * Whether a bash for the scan is there, for `mksync doctor`'s `bash` line: on
 * Windows the Git Bash `findBash` finds from `git` (a `bash` on `PATH` may be
 * WSL's launcher, which the scan never runs); elsewhere `bash` on `PATH`.
 */
export function hasScanBash(
  platform: NodeJS.Platform,
  gitPath: string | null,
  exists: (path: string) => boolean,
  onPath: (command: string) => boolean,
): boolean {
  if (platform === "win32") {
    return findBash(platform, gitPath, exists) !== undefined;
  }
  return onPath("bash");
}

/** The kind a scan's exit code names; any other code could not run. */
function kindOf(code: number): LeakScanKind {
  if (code === 0) {
    return "clean";
  }
  return code === 1 ? "hits" : "could-not-run";
}

/**
 * Run the built-in scan (`scanText`, the scan script's text unless a test
 * passes another) as `bash <temp file> <paths>` in the repo root:
 * repo-relative paths, the scan's own output left to the caller. Exit 0 is
 * clean, exit 1 is hits (its stdout is the `<file>:<line>: <rule>` lines),
 * and a missing bash or any other exit is could-not-run. On Windows the bash
 * is Git's (`findBash`), so a machine without Git for Windows is
 * could-not-run.
 */
export async function runLeakScan(
  repoRoot: string,
  paths: readonly string[],
  scanText?: string,
): Promise<LeakScanResult> {
  const bash = findBash(process.platform, which("git"), existsSync);
  if (bash === undefined) {
    return {
      kind: "could-not-run",
      code: FAILED_TO_START,
      stdout: "",
      stderr: "",
    };
  }
  const text = scanText ?? (await leakScanText());
  const result = await withScriptFile(text, SCAN_FILE_NAME, (script) =>
    run([bash, script, ...paths], {
      cwd: repoRoot,
      stdout: "pipe",
      stderr: "pipe",
    }),
  );
  if (result.notStarted === true) {
    // A bash that would not start is "could not run".
    return {
      kind: "could-not-run",
      code: FAILED_TO_START,
      stdout: "",
      stderr: "",
    };
  }
  return {
    kind: kindOf(result.code),
    code: result.code,
    stdout: decode(result.stdout),
    stderr: decode(result.stderr),
  };
}
