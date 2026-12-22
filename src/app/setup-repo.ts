/**
 * Contract "Settings repo", Setup with no settings repo: the stops `mksync
 * setup` makes about the repo step before the doctor or any question. The
 * parser has already refused the usage errors it can see alone (both repo
 * flags, a bad name, not `owner/name`).
 */

import { sameFolder } from "../adapters/clone.ts";
import type { Result } from "./export.ts";
import type { SetupFlags } from "../wizard/setup.ts";

/** The flags these stops read. */
export type RepoStepFlags = Pick<
  SetupFlags,
  "createRepo" | "cloneRepo" | "repoFolder" | "yes"
>;

/** A usage error, as the contract numbers it. */
const USAGE_CODE = 2;

/** An error that isn't a usage error. */
const ERROR_CODE = 1;

export { NO_TERMINAL_NO_REPO } from "../wizard/repo-steps.ts";

/** `--yes` never makes or clones a repo: it needs a repo flag. */
const YES_NEEDS_REPO_FLAG =
  "ERROR: mksync setup --yes needs --create-repo <name> or --clone-repo <owner/name>; no settings repo was found.";

/** The hint after the already-uses line. */
const ALREADY_HINT =
  "mksync setup uses it; to start over with another, move that folder away first.";

/** The home folder at the start of `--repo-folder`. */
const HOME_PREFIX = "~";

function stop(lines: readonly string[], code: number): Result {
  return { code, stdout: "", stderr: lines.map((line) => `${line}\n`).join("") };
}

/** Where the lookup found the repo, as `locateClone` tells it. */
export interface FoundRepo {
  readonly repoRoot: string;
  /** The folder `<state>/clone` names, if any. */
  readonly recorded: string | undefined;
}

/** What setup does with a half-done setup's starter: finish it, or stop
 * because another folder still holds the machine's settings repo. */
export type HalfDone =
  | { readonly kind: "finish" }
  | { readonly kind: "elsewhere"; readonly repo: string };

/**
 * Contract "Settings repo", Rerun: the repo the lookup found (in the working
 * folder or through `<state>/clone`) is a half-done setup's starter
 * (`isStarter`). Setup finishes it unless `<state>/clone` names another folder
 * that still holds a settings repo (`holdsRepo`) that isn't a half-done
 * starter too; `undefined` for any other repo, which setup takes as the
 * machine's settings repo.
 */
export function halfDoneSetup(
  found: FoundRepo,
  isStarter: (folder: string) => boolean,
  holdsRepo: (folder: string) => boolean,
): HalfDone | undefined {
  if (!isStarter(found.repoRoot)) {
    return undefined;
  }
  const { recorded } = found;
  return recorded !== undefined &&
    !sameFolder(recorded, found.repoRoot) &&
    holdsRepo(recorded) &&
    !isStarter(recorded)
    ? { kind: "elsewhere", repo: recorded }
    : { kind: "finish" };
}

/**
 * Contract "Settings repo", Rerun: setup in the half-done `folder` while
 * `<state>/clone` names the settings repo at `repo`: stop, exit 1, naming both.
 */
export function halfDoneElsewhere(folder: string, repo: string): Result {
  return stop(
    [
      `ERROR: this machine already uses the settings repo at ${repo}.`,
      `${folder} holds a setup that didn't finish; run mksync setup from another folder to use ${repo}, or delete ${folder}.`,
    ],
    ERROR_CODE,
  );
}

/**
 * A machine that already has a settings repo, given `--create-repo` or
 * `--clone-repo`: stop, exit 1. `--repo-folder` alone is ignored there.
 */
export function alreadyHasRepo(
  flags: RepoStepFlags,
  repoRoot: string,
): Result | undefined {
  if (flags.createRepo === undefined && flags.cloneRepo === undefined) {
    return undefined;
  }
  return stop(
    [`ERROR: this machine already uses the settings repo at ${repoRoot}.`, ALREADY_HINT],
    ERROR_CODE,
  );
}

/** The Windows home as the folder step shows it, `%USERPROFILE%`. */
export const WINDOWS_HOME = "%USERPROFILE%";

/**
 * `--repo-folder` as a path: `~` at the start is `home`, a relative path is
 * taken from `cwd`. `separator` joins the parts, as the OS spells paths.
 */
export function repoFolderPath(
  given: string,
  home: string,
  cwd: string,
  separator: string,
): string {
  const isAbsolute = given.startsWith("/") || given.startsWith("\\") || /^[A-Za-z]:/.test(given);
  if (isAbsolute) {
    return given;
  }
  if (given === HOME_PREFIX || given === WINDOWS_HOME) {
    return home;
  }
  if (given.startsWith(`${WINDOWS_HOME}\\`)) {
    return `${home}${separator}${given.slice(WINDOWS_HOME.length + 1)}`;
  }
  if (given.startsWith(`${HOME_PREFIX}/`) || given.startsWith(`${HOME_PREFIX}\\`)) {
    return `${home}${separator}${given.slice(HOME_PREFIX.length + 1)}`;
  }
  return `${cwd}${separator}${given}`;
}

/** What the stops need from the machine. */
export interface NoRepoDeps {
  readonly home: string;
  readonly cwd: string;
  readonly separator: string;
  /** True when `path` exists and isn't an empty folder. */
  readonly folderHasEntries: (path: string) => boolean;
  /** Contract "Settings repo", Rerun: true when `path` holds what a
   * half-done setup left for the repo flag's repo; it isn't refused here. */
  readonly reruns?: (path: string) => boolean;
}

/**
 * With no settings repo found: a `--repo-folder` that exists and isn't empty
 * (exit 2), then `--yes` with no repo flag (exit 2). `undefined` lets setup go
 * on. The no-terminal stop comes after these, at setup's first read.
 */
export function noRepoStop(
  flags: RepoStepFlags,
  deps: NoRepoDeps,
): Result | undefined {
  if (flags.repoFolder !== undefined) {
    const path = repoFolderPath(flags.repoFolder, deps.home, deps.cwd, deps.separator);
    if (deps.folderHasEntries(path) && deps.reruns?.(path) !== true) {
      return stop(
        [`ERROR: --repo-folder: ${flags.repoFolder} exists and isn't empty.`],
        USAGE_CODE,
      );
    }
  }
  if (flags.yes === true && flags.createRepo === undefined && flags.cloneRepo === undefined) {
    return stop([YES_NEEDS_REPO_FLAG], USAGE_CODE);
  }
  return undefined;
}
