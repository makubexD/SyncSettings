/**
 * Contract "Settings repo": `mksync setup` on a machine with no settings repo,
 * past the stops `setup-repo.ts` makes. The doctor's tool lines and the `gh`
 * check, the flags' own GitHub checks, the repo steps, then a temp copy (the
 * starter, or a clone) that the rest of setup asks against. The `repo` run
 * step moves it into its folder and, for a new repo, makes it on GitHub; the
 * temp copy is gone whichever way setup ends.
 */

import { recordClone } from "../adapters/clone.ts";
import {
  cloneCopy,
  createOnGitHub,
  folderHasEntries,
  ghLogin,
  moveCopy,
  nameTaken,
  readableSettingsRepo,
  starterCopy,
} from "../adapters/settings-repo.ts";
import type { TempCopy } from "../adapters/settings-repo.ts";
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
import type { RepoChecks, RepoChoice } from "../wizard/repo-steps.ts";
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

/** The `repo` run step: the copy moves into its folder; a new repo is then
 * made on GitHub from it. */
function makeStep(
  choice: RepoChoice,
  copy: Extract<TempCopy, { ok: true }>,
): () => Promise<Result> {
  return async () => {
    try {
      moveCopy(copy, choice.folder);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`ERROR: mksync could not put your settings repo in ${choice.folder}: ${reason}`);
    }
    if (choice.kind === "clone") {
      return { code: 0, stdout: "", stderr: "" };
    }
    const made = await createOnGitHub(choice.name, choice.folder);
    if (made.ok) {
      return { code: 0, stdout: "", stderr: "" };
    }
    const reason = made.stderr.split(/\r?\n/)[0]?.trim() || "no answer";
    return failure(`ERROR: gh couldn't make ${choice.name} on GitHub: ${reason}`);
  };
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
    const checks: RepoChecks = {
      you,
      nameTaken: (name) => nameTaken(you, name),
      readable: readableSettingsRepo,
      folderPath: (given) => repoFolderPath(given, deps.home, deps.cwd, deps.separator),
      folderHasEntries,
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
      repoSteps({ ...command, windows }, checks),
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
    const copy =
      choice.kind === "create"
        ? await starterCopy(deps.version, you)
        : await cloneCopy(choice.which);
    if (!copy.ok) {
      return failure(copy.message);
    }
    try {
      const config = loadConfig(copy.root);
      if (!config.ok) {
        return failure(config.error.message, config.error.code);
      }
      const name = choice.kind === "create" ? choice.name : choice.which.split("/")[1] ?? "";
      const finished = await executeSetup(
        copy.root,
        config.value,
        deps.os,
        deps.home,
        deps.state,
        command,
        deps.execute,
        NO_SYNC,
        {
          review: {
            willLine: repoWillLine(choice, you, folderShown(choice, name, windows)),
            sameAs: repoSameAs(choice),
          },
          folder: choice.folder,
          terminal,
          make: makeStep(choice, copy),
        },
      );
      if (finished.code === 0) {
        recordClone(deps.state, choice.folder, undefined);
      }
      return finished;
    } finally {
      copy.remove();
    }
  } finally {
    terminal.close();
  }
}
