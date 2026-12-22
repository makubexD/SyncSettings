/**
 * Contract "Front door", "Which clone": mksync finds its repo in the working
 * folder first, then in the clone `<state>/clone` names, so an installed
 * program works from any folder.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { writeAtomic } from "./atomic.ts";
import { findRepoRoot } from "./snapshot.ts";

/** The state file naming the clone mksync uses outside one. */
export const CLONE_FILE = "clone";

/** A plain file anyone may read: it names a folder, nothing secret. */
const CLONE_FILE_MODE = 0o644;

/** What the clone errors tell the user to run there: setup for `mksync
 * setup`, which a new machine needs before any pull; pull for the rest. */
export type CloneAdvice = "pull" | "setup";

/** The step each advice names, as the clone errors print it. */
const ADVICE_STEP: Readonly<Record<CloneAdvice, string>> = {
  pull: "run mksync pull once there",
  setup: "run mksync setup there",
};

/** The contract's line when no settings repo is found or recorded. Setup
 * keeps its own line until it can make or clone one (split S3 step 3). */
export function unknownClone(advice: CloneAdvice = "pull"): string {
  return advice === "setup"
    ? `ERROR: mksync can't find your SyncSettings clone. Go to the clone's folder and ${ADVICE_STEP.setup}; mksync remembers it.`
    : "ERROR: mksync can't find your settings repo. Run mksync setup to make or clone one.";
}

export const UNKNOWN_CLONE = unknownClone("pull");

/** The contract's line for a recorded clone whose folder holds no config:
 * the same for every command, setup included. */
export function goneClone(path: string): string {
  return `ERROR: your settings repo is no longer at ${path}. Go to its new folder and ${ADVICE_STEP.pull}; mksync remembers it.`;
}

/** Where the repo came from, or the line the command stops with. */
export type CloneLookup =
  | {
      readonly ok: true;
      readonly repoRoot: string;
      /** True when the working folder (or a parent) held it. */
      readonly fromWorkingFolder: boolean;
      /** The clone `<state>/clone` names, when it holds a path. */
      readonly recorded: string | undefined;
    }
  | {
      readonly ok: false;
      readonly message: string;
      /** True when no repo was found or recorded at all, false when the
       * recorded folder moved: only the first lets setup make or clone one. */
      readonly none: boolean;
    };

/** The path `<state>/clone` holds, or `undefined` when it holds none. */
export function readRecordedClone(stateFolder: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(join(stateFolder, CLONE_FILE), "utf8");
  } catch {
    // No file (or an unreadable one) means no clone is recorded.
    return undefined;
  }
  const path = text.split(/\r?\n/)[0]?.trim() ?? "";
  return path === "" ? undefined : path;
}

/** Two folder paths name the same folder; Windows paths ignore case. */
export function sameFolder(
  a: string,
  b: string,
  platform: string = process.platform,
): boolean {
  const left = resolve(a);
  const right = resolve(b);
  return platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

/**
 * The repo for a command run in `cwd`: the working folder or its parents
 * first, else the recorded clone when it still holds a config. `stateFolder`
 * is `undefined` when the state folder can't be worked out (no home), which
 * leaves only the working folder. `advice` picks the step the errors name.
 */
export function locateClone(
  cwd: string,
  stateFolder: string | undefined,
  advice: CloneAdvice = "pull",
): CloneLookup {
  const recorded =
    stateFolder === undefined ? undefined : readRecordedClone(stateFolder);
  const found = findRepoRoot(cwd);
  if (found !== undefined) {
    return { ok: true, repoRoot: found, fromWorkingFolder: true, recorded };
  }
  if (recorded === undefined) {
    return { ok: false, message: unknownClone(advice), none: true };
  }
  const repoRoot = findRepoRoot(recorded);
  if (repoRoot === undefined || !sameFolder(repoRoot, recorded)) {
    return { ok: false, message: goneClone(recorded), none: false };
  }
  return { ok: true, repoRoot, fromWorkingFolder: false, recorded };
}

/**
 * Write `repoRoot` to `<state>/clone` unless it already names that folder.
 * The contract lets no run fail on it, so a failed write is dropped.
 */
export function recordClone(
  stateFolder: string,
  repoRoot: string,
  recorded: string | undefined,
): void {
  if (recorded !== undefined && sameFolder(recorded, repoRoot)) {
    return;
  }
  try {
    mkdirSync(stateFolder, { recursive: true });
    writeAtomic(
      join(stateFolder, CLONE_FILE),
      `${resolve(repoRoot)}\n`,
      CLONE_FILE_MODE,
    );
  } catch {
    // Contract "Which clone": a failed write is skipped without a word; the
    // next pull, push or setup tries again.
    return;
  }
}
