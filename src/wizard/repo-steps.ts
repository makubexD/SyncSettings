/**
 * Contract "Settings repo": setup's first steps when no settings repo is found
 * on this machine. The repo step picks a new private repo or an existing one,
 * the name or which step names it, and the folder step says where it goes.
 * Each step is answered by its flag (`--create-repo`, `--clone-repo`,
 * `--repo-folder`); `--yes` answers only the folder. The GitHub checks run
 * through `RepoChecks`, so the rows stay free of I/O.
 */

import { checkOwnerRepo, checkRepoName } from "../cli/setup-checks.ts";
import type { Next, Step, Table } from "./engine.ts";
import { pick } from "./setup-steps.ts";
import { quoteToken } from "./quote.ts";
import type { Os } from "../core/config/types.ts";

/** The repo answers so far. */
export interface RepoAnswers {
  readonly kind?: RepoKind;
  /** The new repo's name (kind `create`). */
  readonly name?: string;
  /** The existing repo, `owner/name` (kind `clone`). */
  readonly which?: string;
  /** The folder as typed or given; `undefined` takes the default. */
  readonly folder?: string;
}

export type RepoKind = "create" | "clone";

/** The repo the steps aim at, for the rerun check. */
export type RepoTarget =
  | { readonly kind: "create"; readonly name: string }
  | { readonly kind: "clone"; readonly which: string };

/** The answers' target, once the name or which step is answered. */
export function repoTarget(state: RepoAnswers): RepoTarget | undefined {
  if (state.kind === "create" && state.name !== undefined) {
    return { kind: "create", name: state.name };
  }
  if (state.kind === "clone" && state.which !== undefined) {
    return { kind: "clone", which: state.which };
  }
  return undefined;
}

/** A finished repo step: what to make or clone, and where. */
export type RepoChoice =
  | {
      readonly kind: "create";
      readonly name: string;
      readonly folder: string;
      /** `--repo-folder <path>` when the folder isn't the default. */
      readonly folderFlag?: string;
    }
  | {
      readonly kind: "clone";
      readonly which: string;
      readonly folder: string;
      readonly folderFlag?: string;
    };

/** What the steps ask GitHub and the machine; each is synchronous. */
export interface RepoChecks {
  /** The signed-in GitHub account, `<you>` in the name step's lines. */
  readonly you: string;
  /** `taken` for a repo that exists and isn't empty, `empty` for one with no
   * commit (setup pushes to it); an object carries gh's error. */
  nameTaken(name: string): "free" | "empty" | "taken" | { readonly error: string };
  /** True when `owner/name` can be read and holds a `sync-config.json`. */
  readable(which: string): boolean;
  /** The folder as a path: `~` is home, a relative path is from the working
   * folder. */
  folderPath(given: string): string;
  /** True when `path` exists and isn't an empty folder. */
  folderHasEntries(path: string): boolean;
  /** True when `path` holds what a half-done setup left for `target` (the
   * starter of that name, or a clone of that repo): a rerun uses it. */
  reuses(path: string, target: RepoTarget): boolean;
}

/** The flags the steps read. */
export interface RepoFlags {
  /** The folder default's Windows form. */
  readonly windows?: boolean;
  readonly createRepo?: string;
  readonly cloneRepo?: string;
  readonly repoFolder?: string;
  readonly yes?: boolean;
  /** The folder of a half-done setup's starter that setup was run from, as
   * an absolute path: the folder step suggests it. */
  readonly halfDone?: string | undefined;
}

/** A stop: the line and its exit code. */
export interface RepoStop {
  readonly message: string;
  readonly code: 1 | 2;
}

type RepoStep = Step<RepoAnswers, RepoStop>;

/** The new repo's suggested name. */
export const DEFAULT_REPO_NAME = "mksync-settings";

/** The engine's group: the repo steps end together. */
const GROUP = "repo";

export const REPO_FOUND_NONE = "No settings repo found on this machine.";

/** Contract "Settings repo", Rerun: in place of `REPO_FOUND_NONE` when setup
 * runs from a half-done setup's starter. */
export function halfDoneLine(folder: string): string {
  return `Setup didn't finish in ${folder}; answer as before to finish it.`;
}

export const REPO_QUESTION =
  "Your settings repo? 1) make a new private one (from mksync's starter)  2) use one I already have (clone it)";

const REPO_HINT = "Your settings live in a private GitHub repo that only you can read.";

const NAME_HINT =
  "Letters, digits, . - and _; it is made private under your GitHub account.";

const WHICH_HINT =
  "The settings repo you made on another machine, e.g. you/mksync-settings.";

const FOLDER_HINT = "mksync remembers it; you can run mksync from any folder.";

const KINDS: readonly RepoKind[] = ["create", "clone"];

/** Setup's no-terminal line when it would ask the repo step first; also the
 * which step's end of input, which has no default. */
export const NO_TERMINAL_NO_REPO =
  "ERROR: mksync setup needs a terminal, or --create-repo <name> or --clone-repo <owner/name> with --yes.";

/** `<you>/<name> already exists; pick another name.` */
export function takenLine(you: string, name: string): string {
  return `${you}/${name} already exists; pick another name.`;
}

/** `can't read <owner/name> as a settings repo.` */
export function unreadableLine(which: string): string {
  return `can't read ${which} as a settings repo.`;
}

/** The repo's own name: the new name, or the cloned repo's after its `/`. */
function repoName(state: RepoAnswers): string | undefined {
  return state.kind === "create" ? state.name : state.which?.split("/")[1];
}

/** The folder's default, which follows the name: `~/<name>`, or
 * `%USERPROFILE%` then `<name>` on Windows. */
export function defaultFolder(name: string, windows: boolean): string {
  return windows ? `%USERPROFILE%\\${name}` : `~/${name}`;
}

function repoRow(flags: RepoFlags): RepoStep {
  const found =
    flags.halfDone === undefined ? REPO_FOUND_NONE : halfDoneLine(flags.halfDone);
  const answer = (state: RepoAnswers, kind: RepoKind): { next: RepoAnswers } =>
    // Switching between a new and an existing repo drops the other's answer.
    ({ next: kind === state.kind ? state : { kind, ...(state.folder === undefined ? {} : { folder: state.folder }) } });
  return {
    id: "repo",
    kind: "choice",
    flag: "--create-repo",
    before: (_state, asking) => (asking ? found : undefined),
    question: () => ({
      asks: `${REPO_QUESTION} [1] `,
      title: "settings repo",
      hint: REPO_HINT,
      choices: [
        { label: "make a new private one (from mksync's starter)" },
        { label: "use one I already have (clone it)" },
      ],
      suggestion: "1",
      group: GROUP,
    }),
    given: (state) => {
      if (flags.createRepo !== undefined) {
        return { next: { ...state, kind: "create", name: flags.createRepo } };
      }
      return flags.cloneRepo === undefined
        ? undefined
        : { next: { ...state, kind: "clone", which: flags.cloneRepo } };
    },
    read: (text, state) => {
      if (text === "") {
        return answer(state, "create");
      }
      const kind = pick(KINDS)(text);
      return kind === undefined ? { retry: "Pick 1 or 2." } : answer(state, kind);
    },
    atEnd: (state) => answer(state, "create"),
  };
}

function nameRow(checks: RepoChecks): RepoStep {
  return {
    id: "name",
    kind: "text",
    flag: "--create-repo",
    question: () => ({
      asks: `Name for the new repo [${DEFAULT_REPO_NAME}] `,
      title: "repo name",
      hint: NAME_HINT,
      suggestion: DEFAULT_REPO_NAME,
      group: GROUP,
    }),
    given: () => undefined,
    read: (text, state) => {
      const name = text === "" ? DEFAULT_REPO_NAME : text;
      const reason = checkRepoName(name);
      if (reason !== undefined) {
        return { retry: `${name} ${reason}.` };
      }
      const taken = checks.nameTaken(name);
      if (taken === "taken") {
        return { retry: takenLine(checks.you, name) };
      }
      if (taken !== "free" && taken !== "empty") {
        return { stop: { message: taken.error, code: 1 } };
      }
      return { next: { ...state, name } };
    },
    // Contract "Settings repo": a default taken without asking is checked as
    // a typed name is, and a refusal stops.
    atEnd: (state) => {
      const taken = checks.nameTaken(DEFAULT_REPO_NAME);
      if (taken === "taken") {
        return { stop: { message: `ERROR: ${takenLine(checks.you, DEFAULT_REPO_NAME)}`, code: 1 } };
      }
      if (taken !== "free" && taken !== "empty") {
        return { stop: { message: taken.error, code: 1 } };
      }
      return { next: { ...state, name: DEFAULT_REPO_NAME } };
    },
  };
}

function whichRow(checks: RepoChecks): RepoStep {
  return {
    id: "which",
    kind: "text",
    flag: "--clone-repo",
    question: () => ({
      asks: "Which repo? (owner/name) ",
      title: "which repo",
      hint: WHICH_HINT,
      group: GROUP,
    }),
    given: () => undefined,
    read: (text, state) => {
      const reason = checkOwnerRepo(text);
      if (reason !== undefined) {
        return { retry: text === "" ? "Type owner/name, e.g. you/mksync-settings." : `${text} ${reason}.` };
      }
      return checks.readable(text)
        ? { next: { ...state, which: text } }
        : { retry: unreadableLine(text) };
    },
    atEnd: () => ({ stop: { message: NO_TERMINAL_NO_REPO, code: 2 } }),
  };
}

function folderRow(flags: RepoFlags, checks: RepoChecks, name: string): RepoStep {
  const usual = defaultFolder(name, flags.windows === true);
  // Windows paths ignore case, as `sameFolder` in `adapters/clone.ts` reads them.
  const same = (a: string, b: string): boolean =>
    flags.windows === true ? a.toLowerCase() === b.toLowerCase() : a === b;
  /** True when the folder at `path` holds what a half-done setup left for the
   * repo chosen so far. */
  const reusable = (path: string, state: RepoAnswers): boolean => {
    const target = repoTarget(state);
    return target !== undefined && checks.reuses(path, target);
  };
  /** True when `folder` isn't empty and isn't what a half-done setup left. */
  const refused = (folder: string, state: RepoAnswers): boolean => {
    const path = checks.folderPath(folder);
    return checks.folderHasEntries(path) && !reusable(path, state);
  };
  // Contract "Settings repo", Rerun: run from a half-done setup's starter, the
  // step suggests that folder when setup can finish it for the repo chosen (in
  // the default's form when it is the default's own folder); else the usual.
  const suggestedFor = (state: RepoAnswers): string =>
    flags.halfDone !== undefined &&
    !same(checks.folderPath(usual), flags.halfDone) &&
    reusable(flags.halfDone, state)
      ? flags.halfDone
      : usual;
  // Contract "Settings repo": the suggestion taken without asking stops when
  // a typed one would be asked again.
  const takeSuggested = (state: RepoAnswers): Next<RepoAnswers, RepoStop> => {
    const suggested = suggestedFor(state);
    return refused(suggested, state)
      ? {
          stop: {
            message: `ERROR: ${suggested} exists and isn't empty; pass --repo-folder <path>.`,
            code: 2,
          },
        }
      : { next: { ...state, folder: suggested } };
  };
  return {
    id: "folder",
    kind: "text",
    flag: "--repo-folder",
    question: (state) => ({
      asks: `Folder for your settings repo on this machine [${suggestedFor(state)}] `,
      title: "folder",
      hint: FOLDER_HINT,
      suggestion: suggestedFor(state),
      group: GROUP,
    }),
    given: (state) => {
      if (flags.repoFolder !== undefined) {
        return { next: { ...state, folder: flags.repoFolder } };
      }
      return flags.yes === true ? takeSuggested(state) : undefined;
    },
    read: (text, state) => {
      const folder = text === "" ? suggestedFor(state) : text;
      return refused(folder, state)
        ? { retry: `${folder} exists and isn't empty.` }
        : { next: { ...state, folder } };
    },
    atEnd: takeSuggested,
  };
}

/** `checks` with `reuses` worked out once per folder and repo: it runs git
 * several times, and the folder step asks it for the question, the suggestion
 * and the answer. Nothing is written before the review, so the answer holds. */
function onceEach(checks: RepoChecks): RepoChecks {
  const known = new Map<string, boolean>();
  return {
    ...checks,
    reuses: (path, target) => {
      const key = `${path}\0${target.kind}\0${target.kind === "create" ? target.name : target.which}`;
      const cached = known.get(key);
      if (cached !== undefined) {
        return cached;
      }
      const answer = checks.reuses(path, target);
      known.set(key, answer);
      return answer;
    },
  };
}

/** The steps still to ask for the answers so far, in order. */
export function repoSteps(flags: RepoFlags, given: RepoChecks): Table<RepoAnswers, RepoStop> {
  const checks = onceEach(given);
  return async (state) => {
    const rows: RepoStep[] = [repoRow(flags)];
    if (state.kind === "create" && flags.createRepo === undefined) {
      rows.push(nameRow(checks));
    }
    if (state.kind === "clone" && flags.cloneRepo === undefined) {
      rows.push(whichRow(checks));
    }
    const name = repoName(state);
    if (name !== undefined) {
      rows.push(folderRow(flags, checks, name));
    }
    return rows;
  };
}

/** The finished answers as a choice; `undefined` while a step is open. */
export function repoChoice(
  state: RepoAnswers,
  checks: RepoChecks,
  windows: boolean,
): RepoChoice | undefined {
  const name = repoName(state);
  if (name === undefined || state.folder === undefined) {
    return undefined;
  }
  const folder = checks.folderPath(state.folder);
  const folderFlag = state.folder === defaultFolder(name, windows) ? undefined : state.folder;
  const extra = folderFlag === undefined ? {} : { folderFlag };
  if (state.kind === "create" && state.name !== undefined) {
    return { kind: "create", name: state.name, folder, ...extra };
  }
  if (state.kind === "clone" && state.which !== undefined) {
    return { kind: "clone", which: state.which, folder, ...extra };
  }
  return undefined;
}

/**
 * The flags' own checks, before any question (contract: from a flag, exit 1):
 * a `--create-repo` name that exists and isn't empty, a `--clone-repo` repo
 * that can't be read as a settings repo.
 */
export function flagRefusal(flags: RepoFlags, checks: RepoChecks): RepoStop | undefined {
  if (flags.createRepo !== undefined) {
    const taken = checks.nameTaken(flags.createRepo);
    if (taken === "taken") {
      return { message: `ERROR: ${takenLine(checks.you, flags.createRepo)}`, code: 1 };
    }
    if (taken !== "free" && taken !== "empty") {
      return { message: taken.error, code: 1 };
    }
  }
  if (flags.cloneRepo !== undefined && !checks.readable(flags.cloneRepo)) {
    return { message: `ERROR: ${unreadableLine(flags.cloneRepo)}`, code: 1 };
  }
  return undefined;
}

/** `This will:`'s first line for the choice. */
export function repoWillLine(choice: RepoChoice, you: string, folderShown: string): string {
  return choice.kind === "create"
    ? `make a private GitHub repo ${you}/${choice.name} from mksync's starter, in ${folderShown}`
    : `clone ${choice.which} into ${folderShown}`;
}

/** `Same as:`'s first flags for the choice, each value quoted for `os`'s
 * shell. mksync reads a leading `~` itself, so a quoted one still works. */
export function repoSameAs(choice: RepoChoice, os: Os): string {
  const repo =
    choice.kind === "create"
      ? ` --create-repo ${quoteToken(choice.name, os)}`
      : ` --clone-repo ${quoteToken(choice.which, os)}`;
  return choice.folderFlag === undefined
    ? repo
    : `${repo} --repo-folder ${quoteToken(choice.folderFlag, os)}`;
}
