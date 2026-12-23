/**
 * Contract "Settings repo": `mksync setup` on a machine with no settings repo,
 * past the stops `setup-repo.ts` makes. The doctor's tool lines and the `gh`
 * check, the flags' own GitHub checks, the repo steps, then a temp copy (the
 * starter, or a clone) that the rest of setup asks against. The `repo` run
 * step moves it into its folder and, for a new repo, makes it on GitHub; the
 * temp copy is gone whichever way setup ends.
 */

import { recordClone } from "../adapters/clone.ts";
import { ownerTokenNow } from "../adapters/gh.ts";
import {
  cloneCopy,
  createOnGitHub,
  folderHasEntries,
  ghLogin,
  moveCopy,
  nameTaken,
  pushStarter,
  readableSettingsRepo,
  reusableFolder,
  starterCopy,
} from "../adapters/settings-repo.ts";
import type { NameState, TempCopy } from "../adapters/settings-repo.ts";
import { loadConfig } from "../adapters/snapshot.ts";
import type { RunCommand, SetupCommand } from "../cli/parse.ts";
import type { Os } from "../core/config/types.ts";
import { runSteps } from "../wizard/engine.ts";
import { plainPrompter } from "../wizard/prompter-plain.ts";
import { terminalPrompter } from "../wizard/prompter-terminal.ts";
import {
  flagRefusal,
  repoChoice,
  repoSameAs,
  repoSteps,
  repoWillLine,
} from "../wizard/repo-steps.ts";
import type { RepoChecks, RepoChoice, RepoTarget } from "../wizard/repo-steps.ts";
import { executeDoctorNoRepo } from "./doctor.ts";
import { failure } from "./export.ts";
import type { ExecuteOptions, Result } from "./export.ts";
import { executeSetup, terminalChoice } from "./setup.ts";
import type { SetupSync } from "./setup.ts";
import { repoFolderPath } from "./setup-repo.ts";
import type { SetupTerminal } from "./terminal.ts";

/** Contract "Settings repo", `gh`: missing. */
export const GH_MISSING =
  "ERROR: mksync needs gh to make or clone your settings repo; install it from https://cli.github.com, then run mksync setup again.";

/** Contract "Settings repo", `gh`: not signed in. */
export const GH_SIGNED_OUT =
  "ERROR: mksync needs gh signed in to make or clone your settings repo; run gh auth login, then mksync setup again.";

/** Contract "Cancel and interrupt". */
const CANCELLED: Result = {
  code: 130,
  stdout: "Cancelled: nothing was written.\n",
  stderr: "",
};

/** What setup needs from the machine and the caller. */
export interface NewRepoDeps {
  readonly os: Os;
  readonly home: string;
  readonly state: string;
  readonly cwd: string;
  readonly separator: string;
  /** This mksync's version, which the starter's workflow pins. */
  readonly version: string;
  /** The terminal, its first piped line already put back. */
  readonly terminal: SetupTerminal;
  readonly execute: (command: RunCommand, options?: ExecuteOptions) => Promise<Result>;
  /** The half-done setup's starter setup was run from, if any (contract
   * "Settings repo", Rerun): the folder step suggests it. */
  readonly halfDone?: string | undefined;
}

/** A new repo's setup skips the fast-forward (its copy is fresh), so none
 * of these is called. */
const NEVER_FETCHED = "a new repo's setup never fetches";
const NO_SYNC: SetupSync = {
  cloneReady: () => Promise.reject(new Error(NEVER_FETCHED)),
  unsent: () => Promise.reject(new Error(NEVER_FETCHED)),
  fetchAndFastForward: () => Promise.reject(new Error(NEVER_FETCHED)),
  readConfig: () => {
    throw new Error(NEVER_FETCHED);
  },
};

/** The folder as the review shows it: as typed, or the default's form. */
function folderShown(choice: RepoChoice, name: string, windows: boolean): string {
  if (choice.folderFlag !== undefined) {
    return choice.folderFlag;
  }
  return windows ? `%USERPROFILE%\\${name}` : `~/${name}`;
}

/** Contract "Settings repo", Running: the line after `Done:` when a run
 * step failed once the folder held the repo. */
export function withRerunLine(result: Result, folder: string): Result {
  return result.code === 0 || result.code === CANCELLED.code
    ? result
    : { ...result, stderr: `${result.stderr}Run mksync setup again; it will use ${folder}.\n` };
}

const DONE_STEP: Result = { code: 0, stdout: "", stderr: "" };

/** How the `repo` run step reaches GitHub for a new repo. */
export type NewRepoWay = "create" | "push" | "none";

/**
 * The `repo` run step: the temp copy moves into its folder (a rerun's folder
 * is already there), then a new repo is made on GitHub from it, or pushed to
 * when `<you>/<name>` is there and empty. `inFolder` turns true once the
 * folder holds the repo, for the rerun line; `made` runs once the step
 * succeeded, so a later failure's rerun finds the folder from anywhere.
 */
export function makeStep(
  choice: RepoChoice,
  copy: Extract<TempCopy, { ok: true }> | undefined,
  way: NewRepoWay,
  you: string,
  inFolder: { value: boolean },
  made: () => void,
): () => Promise<Result> {
  const done = (): Result => {
    made();
    return DONE_STEP;
  };
  return async () => {
    if (copy !== undefined) {
      try {
        moveCopy(copy, choice.folder);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return failure(`ERROR: mksync could not put your settings repo in ${choice.folder}: ${reason}`);
      }
    }
    inFolder.value = true;
    if (choice.kind === "clone" || way === "none") {
      return done();
    }
    if (way === "push") {
      return (await pushStarter(choice.folder, `${you}/${choice.name}`))
        ? done()
        : failure(`ERROR: git couldn't push to ${you}/${choice.name}.`);
    }
    const created = await createOnGitHub(choice.name, choice.folder, `${you}/${choice.name}`);
    if (created.ok) {
      return done();
    }
    const reason = created.stderr.split(/\r?\n/)[0]?.trim() || "no answer";
    return failure(`ERROR: gh couldn't make ${choice.name} on GitHub: ${reason}`);
  };
}

/** The owner part of `owner/name`. */
function ownerOf(which: string): string {
  return which.split("/")[0] ?? "";
}

/** Runs setup with no settings repo; closes the terminal. */
export async function setupNewRepo(
  command: SetupCommand,
  deps: NewRepoDeps,
): Promise<Result> {
  const { terminal } = deps;
  try {
    // Contract "Settings repo": the doctor's tool lines, then `gh`.
    const doctor = await executeDoctorNoRepo(deps.os);
    process.stdout.write(doctor.result.stdout);
    if (doctor.result.code !== 0) {
      return { code: 1, stdout: "", stderr: "" };
    }
    if (doctor.gh === "missing") {
      return failure(GH_MISSING);
    }
    const you = doctor.gh === "signed-in" ? ghLogin() : undefined;
    if (you === undefined) {
      return failure(GH_SIGNED_OUT);
    }
    const windows = deps.os === "windows";
    // The name step's answers, so the run step knows an empty repo without
    // asking GitHub again.
    const names = new Map<string, NameState>();
    // Contract "Settings repo", the owner's GitHub login: the which step's
    // checks and the clone run as the repo's owner (gh.ts caches the token).
    const tokenFor = (which: string): string | undefined => ownerTokenNow(ownerOf(which));
    const checks: RepoChecks = {
      you,
      nameTaken: (name) => {
        const state = nameTaken(you, name);
        names.set(name, state);
        return state;
      },
      readable: (which) => readableSettingsRepo(which, tokenFor(which)),
      folderPath: (given) => repoFolderPath(given, deps.home, deps.cwd, deps.separator),
      folderHasEntries,
      reuses: (path, target) => reusableFolder(path, target, you) !== undefined,
    };
    const refused = flagRefusal(command, checks);
    if (refused !== undefined) {
      return failure(refused.message, refused.code);
    }
    const style = terminalChoice(process.env);
    const prompter =
      style.terminalStyle === undefined
        ? plainPrompter(terminal.io)
        : terminalPrompter(terminal.io, style.terminalStyle);
    const asked = await runSteps(
      repoSteps({ ...command, windows, halfDone: deps.halfDone }, checks),
      {},
      prompter,
      terminal.io.signal,
    );
    if (asked.kind === "cancel" || terminal.io.signal?.aborted === true) {
      return CANCELLED;
    }
    if (asked.kind === "stop") {
      return failure(asked.stop.message, asked.stop.code);
    }
    const choice = repoChoice(asked.state, checks, windows);
    if (choice === undefined) {
      throw new Error("the repo steps ended without a repo and a folder");
    }
    const target: RepoTarget =
      choice.kind === "create"
        ? { kind: "create", name: choice.name }
        : { kind: "clone", which: choice.which };
    // Contract "Settings repo", Rerun: a folder a half-done setup left is
    // used as it is, with no temp copy.
    const rerun = folderHasEntries(choice.folder)
      ? reusableFolder(choice.folder, target, you)
      : undefined;
    if (folderHasEntries(choice.folder) && rerun === undefined) {
      return failure(
        `ERROR: --repo-folder: ${choice.folderFlag ?? choice.folder} exists and isn't empty.`,
        2,
      );
    }
    const copy =
      rerun !== undefined
        ? undefined
        : choice.kind === "create"
          ? await starterCopy(deps.version, you)
          : await cloneCopy(choice.which, tokenFor(choice.which));
    if (copy !== undefined && !copy.ok) {
      return failure(copy.message);
    }
    const name = choice.kind === "create" ? choice.name : choice.which.split("/")[1] ?? "";
    const shown = folderShown(choice, name, windows);
    const way: NewRepoWay =
      choice.kind === "clone"
        ? "none"
        : rerun === "push" || names.get(choice.name) === "empty"
          ? "push"
          : "create";
    const inFolder = { value: rerun !== undefined };
    try {
      const root = copy?.root ?? choice.folder;
      const config = loadConfig(root);
      if (!config.ok) {
        return failure(config.error.message, config.error.code);
      }
      const finished = await executeSetup(
        root,
        config.value,
        deps.os,
        deps.home,
        deps.state,
        command,
        deps.execute,
        NO_SYNC,
        {
          review: {
            willLine: repoWillLine(choice, you, shown),
            sameAs: repoSameAs(choice, deps.os),
          },
          folder: choice.folder,
          owner: choice.kind === "clone" ? ownerOf(choice.which) : you,
          terminal,
          make: makeStep(choice, copy, way, you, inFolder, () =>
            recordClone(deps.state, choice.folder, undefined),
          ),
        },
      );
      // Contract "Settings repo", Running: the rerun line names the folder by
      // its full path, which holds from any folder.
      return inFolder.value ? withRerunLine(finished, choice.folder) : finished;
    } finally {
      copy?.remove();
    }
  } finally {
    terminal.close();
  }
}
