import { unlinkSync } from "node:fs";
import { NoTerminalStop, noTerminalLine, replayFirst } from "./app/terminal.ts";
import { setupNewRepo } from "./app/setup-new-repo.ts";
import { folderHasEntries, halfDoneStarter, reusableFolder } from "./adapters/settings-repo.ts";
import { LEAK_SCAN_WORKFLOW, refreshLeakScan } from "./adapters/starter.ts";
import {
  alreadyHasRepo,
  halfDoneElsewhere,
  halfDoneSetup,
  NO_TERMINAL_NO_REPO,
  noRepoStop,
} from "./app/setup-repo.ts";
import { endErrorLines } from "./core/error-line.ts";
import { dirname, join, sep } from "node:path";
import pkg from "../package.json" with { type: "json" };
import {
  changedFiles,
  cleanHeadAtOrigin,
  pathsClean,
  readAheadBehind,
  readSyncPoint,
  readUpstreamFacts,
  originIncomingPaths,
  fastForwardOrigin,
  restoreFiles,
  runGitResult,
  statusPorcelain,
} from "./adapters/git.ts";
import { homeFolder, stateFolder } from "./adapters/paths.ts";
import {
  copyProfileFile,
  layerStateStamp,
  putBackProfileFile,
  stateLocation,
} from "./adapters/store.ts";
import { readAllStdin } from "./adapters/process.ts";
import { readIdentity } from "./adapters/scan.ts";
import { buildSnapshot, findRepoRoot, loadConfig, loadLayers } from "./adapters/snapshot.ts";
import {
  locateClone,
  recordClone,
  sameFolder,
  unknownClone,
} from "./adapters/clone.ts";
import type { CloneAdvice, CloneLookup } from "./adapters/clone.ts";
import type { Layers } from "./adapters/snapshot.ts";
import {
  renderStatusline,
  STATUSLINE_UNAVAILABLE,
} from "./adapters/statusline.ts";
import { readVisibility } from "./adapters/visibility.ts";
import { executeCommit, recordSyncPoint } from "./app/commit.ts";
import type { SyncPointWrite } from "./app/commit.ts";
import { diffExport } from "./app/diff.ts";
import { executeDoctor } from "./app/doctor.ts";
import { diffCommand, pullImportCommand } from "./app/guard.ts";
import { runImport } from "./app/import.ts";
import { executePull } from "./app/pull.ts";
import type { FetchResult } from "./app/pull.ts";
import { executePush } from "./app/push.ts";
import type { ConfigV2, Os } from "./core/config/types.ts";
import { configuredLocal } from "./core/plan/pick.ts";
import { executeRetire } from "./app/retire.ts";
import { executeSetup } from "./app/setup.ts";
import {
  runList,
  runProfileCompare,
  runProfileShow,
  runSettingList,
  runSettingHold,
  runSettingRevert,
  runSettingMove,
} from "./app/setting.ts";
import { executeStatus, fetchOrigin, unsentCount } from "./app/status.ts";
import { executeBootstrap } from "./app/bootstrap.ts";
import { isUbuntu, runBuiltInBootstrap } from "./adapters/bootstrap.ts";
import {
  defaultUpdateDeps,
  executeUpdate,
  OLD_PROGRAM_NAME,
} from "./app/update.ts";
import {
  askPushValues,
  failure,
  layerEntryFile,
  runExport,
  setupTerminal,
  writeLines,
} from "./app/export.ts";
import type { ExecuteOptions, Result } from "./app/export.ts";
import type { RunEnvironment } from "./app/run.ts";
import { helpText } from "./cli/help.ts";
import { parseArgs } from "./cli/parse.ts";
import type {
  CommitCommand,
  DiffCommand,
  DoctorCommand,
  MachineShowCommand,
  ProfileSetCommand,
  ProfileCompareCommand,
  ListCommand,
  ProfileShowCommand,
  PullCommand,
  PushCommand,
  RetireCommand,
  RunCommand,
  SettingListCommand,
  SettingHoldCommand,
  SettingMoveCommand,
  SettingRevertCommand,
  SetupCommand,
  StatusCommand,
  StatuslineCommand,
  UpdateCommand,
  BootstrapCommand,
} from "./cli/parse.ts";
import { yesNoAnswer } from "./core/answer.ts";
import type { AnswerDefaults } from "./core/answer.ts";
import { pickOs } from "./core/layers/select.ts";
import { checkRecord } from "./core/machine/check.ts";
import type { MachineIdentity } from "./core/machine/check.ts";
import type { MachineRecord } from "./core/machine/record.ts";
import { defaultReach } from "./core/config/profile.ts";
import { executeProfileSet } from "./app/profile-set.ts";
import { machineScope } from "./core/machine/scope.ts";
import { renderMachineShow } from "./core/machine/show.ts";
import type { SetupIo } from "./wizard/setup.ts";

export type { Result } from "./app/export.ts";

/** Git calls that could ask for credentials get the front door's `front_git`. */
const GIT_ENV: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: "0",
};

/** A push child's `export`: the picked paths, with `--yes` taking the new
 * settings' suggestions, as the design's "Push and pull" says; `keep` are the
 * first sync's `p` files. */
function pushExportCommand(
  only: readonly string[],
  yes: boolean,
  skip: readonly string[],
  keep: readonly string[] = [],
): RunCommand {
  return {
    kind: "run",
    command: "export",
    force: false,
    preview: false,
    check: false,
    resetValues: false,
    yes,
    skip,
    keep,
    only,
  };
}

/** A push child's `commit`: `--partial` when the push left files out. */
function pushCommitCommand(
  partial: boolean,
  message: string | undefined,
  yes: boolean,
): CommitCommand {
  return {
    kind: "commit",
    partial,
    yes,
    ...(message === undefined ? {} : { message }),
  };
}

/** The paths the push's `git status --short` reads: `front_push`'s, plus the
 * profile and machine layers, which only the program writes. */
const PUSH_STATUS_PATHS = [
  LEAK_SCAN_WORKFLOW,
  "dotfiles",
  "packages",
  "sync-config.json",
  "profiles",
  "machines",
] as const;

/** The push paths whose files the diff guard can call `IN`. */
const GUARDED_PATHS = ["dotfiles", "profiles", "machines"] as const;

/** Contract "No sync point, interactive": the picker offers `p` for a file
 * whose entry is `json` or `whole`. `path` is the diff's repo path. */
function entryOffersKeep(config: ConfigV2, path: string): boolean {
  const file = layerEntryFile(path);
  return config.entries.some(
    (entry) =>
      entry.file === file &&
      (entry.merge === "json" ||
        entry.merge === "whole" ||
        entry.merge === "gitconfig"),
  );
}

/** The path push's import of a `p` file names it by: its entry's local path
 * on this OS, which `--only` resolves to the entry's own copy whatever layer
 * holds it; a path no entry owns stays as it is, so the import refuses it. */
function keptImportPath(config: ConfigV2, os: Os, path: string): string {
  const file = layerEntryFile(path);
  const entry = config.entries.find((candidate) => candidate.file === file);
  const local = entry === undefined ? "" : configuredLocal(entry, os);
  return local === "" ? path : local;
}

/** The record check that stops a push, before its diff guard. */
function pushRefusal(
  record: MachineRecord,
  identity: MachineIdentity,
): Result | undefined {
  const check = checkRecord(record, identity, "push");
  return check.stop
    ? { code: 1, stdout: "", stderr: writeLines(check.lines) }
    : undefined;
}

/** Contract "Front door": pull needs the clone on `master` with an origin. */
async function cloneReady(repoRoot: string): Promise<boolean> {
  const inside = await runGitResult(repoRoot, [
    "rev-parse",
    "--is-inside-work-tree",
  ]);
  if (!inside.ok) {
    return false;
  }
  const remote = await runGitResult(repoRoot, ["remote", "get-url", "origin"]);
  if (!remote.ok) {
    return false;
  }
  const branch = await runGitResult(repoRoot, [
    "rev-parse",
    "--abbrev-ref",
    "HEAD",
  ]);
  return branch.ok && branch.stdout.trim() === "master";
}

/**
 * `git fetch -q origin master` (or the given `fetch`), then `front_pull`'s
 * counted fast-forward. A failed fetch reads as offline.
 */
async function fetchAndFastForward(
  repoRoot: string,
  fetch: () => Promise<boolean> = async () =>
    (await runGitResult(repoRoot, ["fetch", "-q", "origin", "master"], GIT_ENV))
      .ok,
): Promise<FetchResult> {
  if (!(await fetch())) {
    return {
      ok: false,
      message: "ERROR: could not reach origin.",
      offline: true,
    };
  }
  const counts = await readAheadBehind(repoRoot);
  if (!counts.ok) {
    return { ok: false, message: "ERROR: pull failed; resolve it and rerun." };
  }
  if (counts.behind === 0) {
    return { ok: true, pulled: 0 };
  }
  const merged = await runGitResult(
    repoRoot,
    ["merge", "--ff-only", "origin/master"],
    GIT_ENV,
  );
  if (!merged.ok) {
    return { ok: false, message: "ERROR: pull failed; resolve it and rerun." };
  }
  return { ok: true, pulled: counts.behind };
}

/** Contract "Front door": a failed fetch on `mksync diff` still compares the
 * last one it saw. */
const OFFLINE_LINE = "  Offline: comparing with the last fetch.\n";

/**
 * `git fetch -q origin master` as `mksync status` runs it: no prompt, under
 * `SYNC_FETCH_TIMEOUT`. `undefined` when there is no origin (the diff prints
 * nothing then); `false` when an origin exists but the fetch failed.
 */
async function fetchOriginForDiff(
  repoRoot: string,
): Promise<boolean | undefined> {
  const origin = await runGitResult(
    repoRoot,
    ["remote", "get-url", "origin"],
    GIT_ENV,
  );
  if (!origin.ok) {
    return undefined;
  }
  return fetchOrigin(repoRoot, process.env);
}

/** A question on a terminal already in use: the prompt goes out before its
 * answer is read. */
async function askTerminalQuestion(
  io: SetupIo,
  question: string,
  answers: AnswerDefaults,
): Promise<boolean> {
  io.write(question);
  return yesNoAnswer(await io.readLine(), answers);
}

type Resolved =
  | Result
  | RunCommand
  | StatusCommand
  | DoctorCommand
  | DiffCommand
  | PullCommand
  | PushCommand
  | MachineShowCommand
  | RetireCommand
  | ProfileShowCommand
  | ProfileSetCommand
  | ProfileCompareCommand
  | ListCommand
  | SettingListCommand
  | SettingMoveCommand
  | SettingHoldCommand
  | SettingRevertCommand
  | CommitCommand
  | SetupCommand
  | StatuslineCommand
  | UpdateCommand
  | BootstrapCommand;

type ExecutableCommand =
  | RunCommand
  | StatusCommand
  | DoctorCommand
  | DiffCommand
  | PullCommand
  | PushCommand
  | MachineShowCommand
  | RetireCommand
  | ProfileShowCommand
  | ProfileSetCommand
  | ProfileCompareCommand
  | ListCommand
  | SettingListCommand
  | SettingMoveCommand
  | SettingHoldCommand
  | SettingRevertCommand
  | CommitCommand
  | SetupCommand;

function isResolvedCommand(value: Resolved): value is ExecutableCommand {
  return (
    "kind" in value &&
    value.kind !== "statusline" &&
    value.kind !== "update" &&
    value.kind !== "bootstrap"
  );
}

function isBootstrapCommand(value: Resolved): value is BootstrapCommand {
  return "kind" in value && value.kind === "bootstrap";
}

function isStatuslineCommand(value: Resolved): value is StatuslineCommand {
  return "kind" in value && value.kind === "statusline";
}

function isUpdateCommand(value: Resolved): value is UpdateCommand {
  return "kind" in value && value.kind === "update";
}

/** `statusline`'s whole body: stdin in, one line out, 0 whatever fails. */
async function statuslineOutput(): Promise<string> {
  try {
    return await renderStatusline(await readAllStdin());
  } catch {
    // Contract: the command prints one line and exits 0 whatever fails.
    return STATUSLINE_UNAVAILABLE;
  }
}

/** The contract's no-record line, and exit 1. */
const NO_RECORD = "ERROR: no machine record here; run mksync setup.";

/** The repo a command works on, with the state folder that named it. */
type LocatedRepo =
  | (Extract<CloneLookup, { ok: true }> & {
      readonly state: string | undefined;
    })
  | Extract<CloneLookup, { ok: false }>;

/**
 * Contract "Which clone": the working folder first, then `<state>/clone`.
 * Without a home folder there is no state folder to read, so only the working
 * folder counts; the command's own home check reports that.
 */
/** Record `sha` as the sync point, as pull and push both do. */
function writeSyncPoint(
  repoRoot: string,
  state: string,
  config: ConfigV2,
  os: Os,
  sha: string,
): SyncPointWrite {
  const layers = loadLayers(state, repoRoot, config);
  return recordSyncPoint(
    {
      repoRoot,
      os,
      stateFolder: state,
      location: layers.ok ? layers.value.location : stateLocation(state),
      // The same stamp as `src/app/run.ts`: one backup folder per run.
      now: () => new Date(performance.timeOrigin),
      pid: process.pid,
      env: process.env,
    },
    sha,
  );
}

function locateRepo(advice: CloneAdvice): LocatedRepo {
  const os = pickOs(process.env.SYNC_OS, process.platform);
  const home = os.ok ? homeFolder(os.value, process.env) : undefined;
  const state =
    os.ok && home !== undefined
      ? stateFolder(os.value, home, process.env)
      : undefined;
  const lookup = locateClone(process.cwd(), state, advice);
  return lookup.ok ? { ...lookup, state } : lookup;
}

/**
 * Contract "Settings repo": `mksync setup` with no settings repo found or
 * recorded. The repo stops first, then the no-terminal stop: with stdin not a
 * terminal and nothing piped in, setup names the repo flags, exit 2.
 */
async function setupWithoutRepo(
  command: SetupCommand,
  halfDone?: string,
): Promise<Result> {
  const os = pickOs(process.env.SYNC_OS, process.platform);
  if (!os.ok) {
    return failure(os.error.message, os.error.code);
  }
  const home = homeFolder(os.value, process.env);
  if (home === undefined) {
    return failure(unknownClone("setup"));
  }
  // Contract "Settings repo", Rerun: a folder a half-done setup left for the
  // repo flag's repo passes the folder check; setup checks it again once it
  // knows the GitHub account.
  const target =
    command.createRepo !== undefined
      ? ({ kind: "create", name: command.createRepo } as const)
      : command.cloneRepo !== undefined
        ? ({ kind: "clone", which: command.cloneRepo } as const)
        : undefined;
  const stopped = noRepoStop(command, {
    home,
    cwd: process.cwd(),
    separator: sep,
    folderHasEntries,
    reruns: (path) =>
      target !== undefined && reusableFolder(path, target, undefined) !== undefined,
  });
  if (stopped !== undefined) {
    return stopped;
  }
  // Contract "Settings repo": with no terminal and nothing piped in, the
  // no-terminal line comes before the doctor; a piped line is the first answer.
  const terminal = setupTerminal({ cancelOnInterrupt: true });
  let first: string | undefined;
  if (command.yes !== true && process.stdin.isTTY !== true) {
    try {
      first = await terminal.io.readLine();
    } catch (error) {
      terminal.close();
      if (error instanceof NoTerminalStop) {
        return failure(NO_TERMINAL_NO_REPO, 2);
      }
      throw error;
    }
  }
  return setupNewRepo(command, {
    os: os.value,
    home,
    state: stateFolder(os.value, home, process.env),
    cwd: process.cwd(),
    separator: sep,
    version: pkg.version,
    terminal: replayFirst(terminal, first),
    execute,
    halfDone,
  });
}

/** True when `folder` is a repo's top folder, as `locateClone` checks the
 * recorded clone. */
function holdsRepo(folder: string): boolean {
  const root = findRepoRoot(folder);
  return root !== undefined && sameFolder(root, folder);
}

/** Run the command against the repo `locateRepo` finds. */
async function execute(
  command: ExecutableCommand,
  options?: ExecuteOptions,
): Promise<Result> {
  // Contract "Settings repo": setup's temp copy, then its folder, in place of
  // the lookup.
  const located: LocatedRepo =
    options?.repoRoot === undefined
      ? locateRepo(command.kind === "setup" ? "setup" : "pull")
      : {
          ok: true,
          repoRoot: options.repoRoot,
          fromWorkingFolder: false,
          recorded: undefined,
          state: undefined,
        };
  if (!located.ok) {
    return command.kind === "setup" && located.none
      ? setupWithoutRepo(command)
      : failure(located.message);
  }
  const repoRoot = located.repoRoot;
  if (command.kind === "setup") {
    // Contract "Settings repo", Rerun: a half-done setup's starter isn't a
    // settings repo; setup finishes it, unless another folder still holds one.
    const halfDone = halfDoneSetup(located, halfDoneStarter, holdsRepo);
    if (halfDone?.kind === "finish") {
      return setupWithoutRepo(command, repoRoot);
    }
    if (halfDone?.kind === "elsewhere") {
      return halfDoneElsewhere(repoRoot, halfDone.repo);
    }
    const refused = alreadyHasRepo(command, repoRoot);
    if (refused !== undefined) {
      return refused;
    }
  }
  // Contract "Which clone": pull and push record the clone first; setup only
  // once it finishes, since a cancelled setup writes nothing.
  const recordHere = (): void => {
    if (located.fromWorkingFolder && located.state !== undefined) {
      recordClone(located.state, repoRoot, located.recorded);
    }
  };
  if (command.kind === "pull" || command.kind === "push") {
    recordHere();
  }

  if (command.kind === "diff") {
    // Contract "Front door": fetch first so the repo side is current; offline
    // still compares with the last fetch. Then exactly `export --diff --only`.
    const fetched = await fetchOriginForDiff(repoRoot);
    const result = await execute(diffCommand(command.paths, false, true));
    return fetched === false
      ? { ...result, stdout: OFFLINE_LINE + result.stdout }
      : result;
  }

  const os = pickOs(process.env.SYNC_OS, process.platform);
  if (!os.ok) {
    return failure(os.error.message, os.error.code);
  }
  const home = homeFolder(os.value, process.env);
  if (home === undefined) {
    const variable = os.value === "windows" ? "USERPROFILE" : "HOME";
    return failure(`ERROR: the home folder is not set (${variable}).`);
  }

  const config = loadConfig(repoRoot);
  if (!config.ok) {
    return failure(config.error.message, config.error.code);
  }

  const state = stateFolder(os.value, home, process.env);
  switch (command.kind) {
    case "pull": {
      // Decision 7: each child reads the config again, so a fast-forward's new
      // config and code are the ones this pull goes on with. One reader serves
      // the pull's questions and the import's value questions, so piped
      // answers left after a pull question still reach the import.
      const terminal = setupTerminal();
      try {
        return await executePull(
          { yes: command.yes, force: command.force, paths: command.paths },
          {
            askValues: async () => {
              const asked = await execute(pushExportCommand([], false, []), {
                askValues: true,
                unansweredGoesOn: true,
                terminal,
              });
              return asked.code === 0 ? undefined : asked;
            },
            runCheck: (only) => execute(pullImportCommand(true, false, only)),
            runDiff: (only) => execute(diffCommand(only, true)),
            runImport: (only, machineChanges) =>
              execute(pullImportCommand(false, true, only, command.yes), {
                terminal,
                ...(machineChanges !== undefined ? { machineChanges } : {}),
              }),
            unsent: async () => (await unsentCount(repoRoot)) ?? 0,
            fetchAndFastForward: () => fetchAndFastForward(repoRoot),
            hasSyncPoint: async () =>
              (await readSyncPoint(repoRoot, state)) !== undefined,
            cleanHead: () => cleanHeadAtOrigin(repoRoot, PUSH_STATUS_PATHS),
            recordSyncPoint: (sha) =>
              writeSyncPoint(repoRoot, state, config.value, os.value, sha),
            ask: (question, answers) =>
              askTerminalQuestion(terminal.io, question, answers),
            print: (shown) => {
              process.stdout.write(shown.stdout);
              process.stderr.write(endErrorLines(shown.stderr));
            },
            cloneReady: () => cloneReady(repoRoot),
            terminal:
              process.stdin.isTTY === true && process.stdout.isTTY === true,
          },
        );
      } finally {
        terminal.close();
      }
    }
    case "push": {
      // One terminal for the whole push: the export's questions and the PR
      // question share it, so an answer piped ahead isn't lost when the export
      // closes its own reader.
      const terminal = setupTerminal();
      try {
        return await executePush(
          {
            yes: command.yes,
            force: command.force,
            paths: command.paths,
            ...(command.message === undefined
              ? {}
              : { message: command.message }),
          },
          {
            refusal: async () => {
              const layers = loadLayers(state, repoRoot, config.value);
              if (!layers.ok) {
                return failure(layers.error.message, layers.error.code);
              }
              const record = layers.value.record;
              return record === undefined
                ? undefined
                : pushRefusal(record, readIdentity(process.env, os.value));
            },
            askValues: async () => {
              const asked = await execute(
                pushExportCommand([], command.yes, []),
                { askValues: true, terminal },
              );
              return asked.code === 0 ? undefined : asked;
            },
            hasSyncPoint: async () =>
              (await readSyncPoint(repoRoot, state)) !== undefined,
            recordProfile: () => {
              const layers = loadLayers(state, repoRoot, config.value);
              const name = layers.ok ? layers.value.record?.profile : undefined;
              if (!layers.ok || name === undefined) {
                return undefined;
              }
              const reach = layers.value.profile?.reach ?? defaultReach(name);
              return { name, reach };
            },
            holdFile: async (path) => {
              const layers = loadLayers(state, repoRoot, config.value);
              if (!layers.ok) {
                return failure(layers.error.message, layers.error.code);
              }
              return runSettingHold(
                { kind: "setting-hold", file: layerEntryFile(path) },
                {
                  repoRoot,
                  config: config.value,
                  os: os.value,
                  home,
                  state,
                  layers: layers.value,
                },
              );
            },
            offersHold: (path) => {
              const file = layerEntryFile(path);
              return config.value.entries.some(
                (entry) => entry.file === file && entry.merge !== "dir",
              );
            },
            offersKeep: (path) => entryOffersKeep(config.value, path),
            runDiff: (only, conflicts) => execute(diffCommand(only, conflicts)),
            runExport: (only, yes, skip, keep) =>
              execute(pushExportCommand(only, yes, skip, keep), {
                moves: true,
                terminal,
              }),
            stateStamp: () => layerStateStamp(state),
            keepProfile: () => {
              const layers = loadLayers(state, repoRoot, config.value);
              const name = layers.ok ? layers.value.record?.profile : undefined;
              if (!layers.ok || name === undefined) {
                return undefined;
              }
              const copy = copyProfileFile(layers.value.location, name);
              return () => putBackProfileFile(copy);
            },
            guardedClean: () => pathsClean(repoRoot, GUARDED_PATHS),
            pathsClean: () => pathsClean(repoRoot, PUSH_STATUS_PATHS),
            changedFiles: () => changedFiles(repoRoot, PUSH_STATUS_PATHS),
            restoreFiles: (files) =>
              restoreFiles(repoRoot, files, PUSH_STATUS_PATHS),
            statusShort: () => statusPorcelain(repoRoot, PUSH_STATUS_PATHS),
            ask: (question, answers) =>
              askTerminalQuestion(terminal.io, question, answers),
            askChoice: async (question) => {
              terminal.io.write(question);
              return terminal.io.readLine();
            },
            runImport: (take, machineChanges) =>
              execute(pullImportCommand(false, true, take), {
                terminal,
                machineChanges,
              }),
            runKeptImport: (keep) =>
              execute(
                pullImportCommand(
                  false,
                  true,
                  keep.map((path) =>
                    keptImportPath(config.value, os.value, path),
                  ),
                ),
                { terminal },
              ),
            print: (shown) => {
              process.stdout.write(shown.stdout);
              process.stderr.write(endErrorLines(shown.stderr));
            },
            runCommit: (partial, message) =>
              execute(pushCommitCommand(partial, message, command.yes)),
            cloneReady: () => cloneReady(repoRoot),
            originState: () => readUpstreamFacts(repoRoot),
            incomingPaths: () => originIncomingPaths(repoRoot),
            fastForward: () => fastForwardOrigin(repoRoot),
            cleanHead: () => cleanHeadAtOrigin(repoRoot, PUSH_STATUS_PATHS),
            recordSyncPoint: (sha) =>
              writeSyncPoint(repoRoot, state, config.value, os.value, sha),
            refreshLeakScan: () => refreshLeakScan(repoRoot, pkg.version),
          },
        );
      } finally {
        terminal.close();
      }
    }
    case "setup": {
      const finished = await executeSetup(
        repoRoot,
        config.value,
        os.value,
        home,
        state,
        command,
        execute,
        {
          cloneReady: () => cloneReady(repoRoot),
          // shortcut: a failed `git status` counts as no changes, so setup
          // fetches; a fast-forward the tree refuses stops with pull's error.
          unsent: async () => (await unsentCount(repoRoot)) ?? 0,
          // Under `SYNC_FETCH_TIMEOUT`, as status fetches: setup asks nothing
          // yet, so a hung network must not stall it.
          fetchAndFastForward: () =>
            fetchAndFastForward(repoRoot, () =>
              fetchOrigin(repoRoot, process.env),
            ),
          readConfig: () => loadConfig(repoRoot),
        },
      );
      if (finished.code === 0) {
        recordHere();
      }
      return finished;
    }
    case "machine-retire":
    case "profile-retire":
      return executeRetire(repoRoot, config.value, state, command);
    case "profile-set":
      return executeProfileSet(repoRoot, config.value, state, command);
    case "commit":
    case "status":
    case "doctor":
    case "machine-show":
    case "machine-list":
    case "profile-show":
    case "profile-list":
    case "profile-compare":
    case "setting-list":
    case "setting-move":
    case "setting-hold":
    case "setting-unhold":
    case "setting-revert":
    case "run":
      break;
    default: {
      const unhandled: never = command;
      throw new Error(`unhandled command: ${String(unhandled)}`);
    }
  }

  const layers = loadLayers(state, repoRoot, config.value);
  if (!layers.ok) {
    return failure(layers.error.message, layers.error.code);
  }
  const environment: RunEnvironment = {
    repoRoot,
    state,
    home,
    os: os.value,
    config: config.value,
    layers: layers.value,
    options,
  };
  switch (command.kind) {
    case "commit":
      return executeCommit({
        repoRoot,
        config: config.value,
        state,
        os: os.value,
        location: layers.value.location,
        command,
        ...(layers.value.profile !== undefined
          ? { profile: layers.value.profile }
          : {}),
        ...(layers.value.record !== undefined
          ? { record: layers.value.record }
          : {}),
      });
    case "status":
      return executeStatus({
        repoRoot,
        config: config.value,
        os: os.value,
        home,
        state,
        layers: layers.value,
        ...(located.recorded !== undefined &&
        located.fromWorkingFolder &&
        !sameFolder(located.recorded, repoRoot)
          ? { otherClone: located.recorded }
          : {}),
      });
    case "profile-show":
      return runProfileShow(command, {
        repoRoot,
        config: config.value,
        os: os.value,
        home,
        state,
        layers: layers.value,
      });
    case "machine-list":
    case "profile-list":
      return runList(command, {
        repoRoot,
        config: config.value,
        os: os.value,
        home,
        state,
        layers: layers.value,
      });
    case "profile-compare":
      return runProfileCompare({
        repoRoot,
        config: config.value,
        os: os.value,
        home,
        state,
        layers: layers.value,
      });
    case "setting-list":
      return runSettingList(command, {
        repoRoot,
        config: config.value,
        os: os.value,
        home,
        state,
        layers: layers.value,
      });
    case "setting-move":
      return runSettingMove(command, {
        repoRoot,
        config: config.value,
        os: os.value,
        home,
        state,
        layers: layers.value,
      });
    case "setting-hold":
    case "setting-unhold":
      return runSettingHold(command, {
        repoRoot,
        config: config.value,
        os: os.value,
        home,
        state,
        layers: layers.value,
      });
    case "setting-revert":
      return runSettingRevert(command, {
        repoRoot,
        config: config.value,
        os: os.value,
        home,
        state,
        layers: layers.value,
      });
    case "doctor":
      return executeDoctor({
        repoRoot,
        config: config.value,
        os: os.value,
        home,
        layers: layers.value,
      });
    case "machine-show": {
      const record = layers.value.record;
      if (record === undefined) {
        return failure(NO_RECORD);
      }
      const warnings = checkRecord(
        record,
        readIdentity(process.env, os.value),
        "pull",
      );
      const lines = renderMachineShow(
        record,
        machineScope(config.value, layers.value.profile, record, os.value),
      );
      return {
        code: 0,
        stdout: writeLines(lines),
        stderr: writeLines(warnings.lines),
      };
    }
    case "run": {
      if (command.diff === true) {
        const snapshot = await buildSnapshot(
          repoRoot,
          config.value,
          os.value,
          home,
          command,
          process.cwd(),
          process.env,
          layers.value,
        );
        return diffExport(
          repoRoot,
          state,
          snapshot,
          command.conflicts === true,
          command.view === true,
          layers.value.location.privateFiles,
        );
      }
      if (
        command.command === "export" &&
        options?.askValues === true &&
        options.terminal !== undefined
      ) {
        return askPushValues(
          environment,
          command,
          options.terminal,
          options.unansweredGoesOn === true,
        );
      }
      return command.command === "export"
        ? runExport(environment, command)
        : runImport(environment, command, options?.terminal?.io);
    }
    default: {
      const unhandled: never = command;
      throw new Error(`unhandled command: ${String(unhandled)}`);
    }
  }
}

/**
 * Resolve the arguments that need no repo: the version, help or an
 * unknown option. A command comes back for `main` to execute.
 */
export function run(argv: readonly string[]): Resolved {
  const parsed = parseArgs(argv);
  switch (parsed.kind) {
    case "run":
      return parsed;
    case "status":
      return parsed;
    case "doctor":
      return parsed;
    case "diff":
      return parsed;
    case "pull":
      return parsed;
    case "push":
      return parsed;
    case "machine-show":
      return parsed;
    case "commit":
      return parsed;
    case "setup":
      return parsed;
    case "statusline":
      return parsed;
    case "update":
      return parsed;
    case "bootstrap":
      return parsed;
    case "machine-retire":
    case "profile-retire":
    case "profile-set":
    case "profile-show":
    case "profile-compare":
    case "machine-list":
    case "profile-list":
    case "setting-list":
    case "setting-move":
    case "setting-hold":
    case "setting-unhold":
    case "setting-revert":
      return parsed;
    case "version":
      return { code: 0, stdout: `mksync ${pkg.version}\n`, stderr: "" };
    case "help":
      return { code: 0, stdout: helpText(parsed.topic), stderr: "" };
    case "error":
      return { code: parsed.code, stdout: "", stderr: `${parsed.message}\n` };
    default: {
      const unhandled: never = parsed;
      throw new Error(`unhandled command: ${String(unhandled)}`);
    }
  }
}

/**
 * Delete the program an earlier Windows update moved aside, so a restart
 * after an update leaves nothing behind. Only Windows has one; any error
 * leaves the file, because a leftover is harmless.
 */
export function removeOldProgram(platform: string, execPath: string): void {
  if (platform !== "win32") {
    return;
  }
  try {
    unlinkSync(join(dirname(execPath), OLD_PROGRAM_NAME));
  } catch {
    // A leftover is harmless: leave it, whatever the error (usually ENOENT).
  }
}

/** The command's name as typed, for the no-terminal line. */
function typedName(command: ExecutableCommand): string {
  return command.kind === "run" ? command.command : command.kind.replace("-", " ");
}

/** Whether `--yes` would get past the command's questions: it takes the
 * flag (import doesn't) and it was not given. */
function offersYes(command: ExecutableCommand): boolean {
  if (command.kind === "run" && command.command === "import") {
    return false;
  }
  // Setup's flags leave `yes` out when it isn't given.
  return "yes" in command ? command.yes !== true : command.kind === "setup";
}

/** Run a command; end of input before any answer, with no terminal, is
 * `ERROR: <command> needs a terminal or --yes.` (or `needs a terminal.` where
 * `--yes` wouldn't help), exit 2 (contract "No terminal"). */
async function executeOrStop(command: ExecutableCommand): Promise<Result> {
  try {
    return await execute(command);
  } catch (error) {
    if (error instanceof NoTerminalStop) {
      // The question has no newline yet; at a terminal the line starts on its
      // own line. Piped output keeps the contract's bytes.
      if (process.stdout.isTTY) {
        process.stdout.write("\n");
      }
      return failure(noTerminalLine(typedName(command), offersYes(command)), 2);
    }
    throw error;
  }
}

/** The program: argv in, its output printed, its exit code out. */
export async function main(argv: readonly string[]): Promise<number> {
  removeOldProgram(process.platform, process.execPath);
  const resolved = run(argv);
  if (isStatuslineCommand(resolved)) {
    process.stdout.write(await statuslineOutput());
    return 0;
  }
  if (isBootstrapCommand(resolved)) {
    // Contract "Settings repo": the script prints its own lines.
    const result = await executeBootstrap(resolved, {
      isUbuntu: () => {
        const os = pickOs(process.env.SYNC_OS, process.platform);
        return os.ok && isUbuntu(os.value, process.env);
      },
      stdinIsTerminal: () => process.stdin.isTTY === true,
      locateRepo: () => locateRepo("pull"),
      runScript: (repoRoot, args) =>
        runBuiltInBootstrap(repoRoot, args, process.env),
    });
    process.stderr.write(endErrorLines(result.stderr));
    return result.code;
  }
  if (isUpdateCommand(resolved)) {
    const result = await executeUpdate({
      ...defaultUpdateDeps(pkg.version),
      // Contract "Update", progress: only a person at a terminal sees it.
      ...(process.stderr.isTTY === true
        ? { progress: (line: string) => process.stderr.write(`${line}\n`) }
        : {}),
    });
    process.stdout.write(result.stdout);
    process.stderr.write(endErrorLines(result.stderr));
    return result.code;
  }
  const result = isResolvedCommand(resolved)
    ? await executeOrStop(resolved)
    : resolved;
  process.stdout.write(result.stdout);
  process.stderr.write(endErrorLines(result.stderr));
  return result.code;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
