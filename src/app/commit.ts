/**
 * `mksync commit` (contract "Checks before pushing" and "Sync point"), in
 * `commit.sh`'s order and with its lines: the banner, the presence checks, the
 * changes outside the sync paths, the public-repo guard (tracked paths and the
 * unpushed history), the leak scan, the cached values, then the branch, the
 * commit, the push, the PR, the switch back to `master` and the sync point.
 * Every check runs before the branch exists, so a refused run leaves no branch.
 */

import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { Dirent } from "node:fs";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import { runPlan } from "../adapters/fs.ts";
import type { RunContext } from "../adapters/fs.ts";
import type { GitResult } from "../adapters/git.ts";
import { ownerToken, prCreate } from "../adapters/gh.ts";
import { originRepo } from "../adapters/visibility.ts";
import {
  changedSyncPaths,
  commitStaged,
  deleteBranch,
  pushBranch,
  readAheadBehind,
  readMachineAlias,
  readParentSha,
  readUnpushedHistory,
  runGitResult,
  stagePaths,
  statusPorcelain,
  switchToMaster,
  switchToNewBranch,
} from "../adapters/git.ts";
import { runLeakScan } from "../adapters/leakscan.ts";
import { LEAK_SCAN_WORKFLOW } from "../adapters/starter.ts";
import { which } from "../adapters/process.ts";
import { readText, writeStoreRecord } from "../adapters/store.ts";
import type { StoreLocation } from "../adapters/store.ts";
import type { CommitCommand } from "../cli/parse.ts";
import type { ConfigV2, Os } from "../core/config/types.ts";
import {
  historyRefusals,
  MACHINES_FOLDER,
  PROFILES_FOLDER,
} from "../core/guard.ts";
import type { Values } from "../core/values/sanitize.ts";
import { machineValues } from "../core/machine/scope.ts";
import type { MachineRecord } from "../core/machine/record.ts";
import type { Profile } from "../core/config/profile.ts";
import {
  branchName,
  firstKnownValueHit,
  KNOWN_VALUE_HINT,
  knownValueLine,
  checkAlias,
  commitMessage,
  MACHINE_ALIAS,
  outsidePaths,
  prBody,
  suggestAlias,
} from "../core/plan/commit.ts";
import type { RunPlan } from "../core/plan/types.ts";
import { SYNC_POINT_FILE } from "../core/paths.ts";
import { parseValuesFile } from "../core/values/file.ts";
import { CANNOT_LIST_TRACKED, exportGuard } from "./export.ts";
import type { Result } from "./export.ts";

const BANNER =
  "\n" +
  "  +==========================================+\n" +
  "  |        SyncSettings -- COMMIT            |\n" +
  "  +==========================================+\n" +
  "\n";

const GIT_MISSING =
  "ERROR: git is not found in PATH. Please install Git and try again.";

const GH_MISSING =
  "ERROR: gh is not found in PATH. Install the GitHub CLI and run gh auth login.";

const STATUS_FAILED = "ERROR: git status failed.";

const OUTSIDE_HEADING = "  Changes outside sync paths:";

const OUTSIDE_ERROR = "ERROR: commit or stash changes outside dotfiles/ first.";

const NOTHING_TO_COMMIT = "  Nothing to commit -- dotfiles/ is clean.";

const LEAK_HIT_ERROR =
  "ERROR: the leak scan found the lines above; nothing was committed.";

const LEAK_CANNOT_RUN =
  "ERROR: leak scan could not run; nothing was committed.";

const CACHED_SEARCH_FAILED =
  "ERROR: could not search for cached values; nothing was committed.";

const NO_ALIAS =
  "ERROR: no machine alias set. Run: git config syncsettings.machine <alias>";

const ALIAS_PROMPT =
  "  Machine alias for branch names (e.g. laptop, desktop): ";

const CONFIG_FAILED = "ERROR: git config failed.";

const NOT_MASTER_PREFIX = "ERROR: run mksync commit from master (current: ";

const BEHIND_ERROR = "ERROR: master is behind origin; pull first.";

const AHEAD_ERROR =
  "ERROR: local master has unpushed commits; push or move them to a branch first.";

const ADD_FAILED = "ERROR: git add failed.";

const COMMIT_FAILED = "ERROR: git commit failed.";

const PUSH_FAILED_PREFIX = "ERROR: push failed; you are on ";

const PR_FAILED_PREFIX = "ERROR: PR creation failed; branch ";

const REVIEW_LINE =
  "  Review it, add the 'reviewed' label, merge, then: git pull";

const SYNC_PATHS = ["dotfiles", "sync-config.json"] as const;

const PACKAGES_ROOT = "packages";

const VALUES_FILE = ".user-values.json";

const MACHINE_ALIAS_KEY = "syncsettings.machine";

/** The base the PR merges into, as `commit.sh` passes it. */
const BASE_BRANCH = "master";

/** `commit.sh`'s two lines per refused path (contract "Public-repo guard"). */
function refusedText(paths: readonly string[]): string {
  return paths
    .flatMap((path) => [
      `refused: the repo is public, so ${path} can't be pushed.`,
      "It is kept on this machine and goes in with the first push after the repo is private.",
    ])
    .join("\n");
}

/** The `refused` paths of the tracked and unpushed-history checks, one per
 * path, folded case-insensitively, sorted as the contract shows them. */
function mergeRefusals(...lists: readonly (readonly string[])[]): string[] {
  const byFolded = new Map<string, string>();
  for (const path of lists.flat()) {
    const folded = path.toLowerCase();
    if (!byFolded.has(folded)) {
      byFolded.set(folded, path);
    }
  }
  return [...byFolded.values()].sort();
}

/** Today's `date +%Y%m%d-%H%M`, in the machine's own time zone. */
function localStamp(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}`
  );
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The gh binary: `GH` names another, as `commit.sh` allows. */
function ghBinary(): string {
  const value = process.env.GH;
  return value === undefined || value === "" ? "gh" : value;
}

/** The paths `commit.sh` owns, with `packages/` only when the folder exists,
 * and the leak-scan workflow when the repo has one (push refreshes it). */
function syncPaths(repoRoot: string): readonly string[] {
  return [
    ...SYNC_PATHS,
    ...(isDirectory(join(repoRoot, PACKAGES_ROOT)) ? [PACKAGES_ROOT] : []),
    ...(existsSync(join(repoRoot, LEAK_SCAN_WORKFLOW)) ? [LEAK_SCAN_WORKFLOW] : []),
  ];
}

/** The repo store's folders: sync paths while the repo is private (contract
 * "Changes outside the sync paths"). */
const STORE_ROOTS = [MACHINES_FOLDER, PROFILES_FOLDER] as const;

/** The store folders that exist in the clone, while the repo is private. */
function storeRoots(repoRoot: string, isPrivate: boolean): readonly string[] {
  if (!isPrivate) {
    return [];
  }
  return STORE_ROOTS.filter((root) => isDirectory(join(repoRoot, root)));
}

/**
 * What the leak scan and the cached-value check read: the sync paths, with
 * each store folder replaced by everything in it but its records and
 * profiles (`machines/*.json`, `profiles/*.json`): the layer folders and any
 * other file. A record and a profile hold values by design once the repo is
 * private, so only their own JSON files aren't scanned.
 */
function scanPaths(
  repoRoot: string,
  paths: readonly string[],
  stores: readonly string[],
): readonly string[] {
  const held = stores.flatMap((root) => storeScanPaths(repoRoot, root));
  return [...paths.filter((path) => !stores.includes(path)), ...held];
}

/** A store folder's scanned paths. A folder that can't be listed is scanned
 * whole, records included: the check then stops rather than skip a file. */
function storeScanPaths(repoRoot: string, root: string): readonly string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(join(repoRoot, root), { withFileTypes: true });
  } catch {
    // Fail closed: scanning the whole folder can only add hits.
    return [root];
  }
  return entries
    .filter((entry) => !(entry.isFile() && entry.name.endsWith(".json")))
    .map((entry) => `${root}/${entry.name}`)
    .sort();
}

/** The error a record without a terminal and without `alias` stops with
 * (decision 3). */
function noPublicNameError(name: string): string {
  return `ERROR: machine ${name} has no public name yet; run mksync push in a terminal to set one.`;
}

/** The public-name question, with the suggestion in brackets when there is
 * one (decision 1). */
function aliasPrompt(suggestion: string | undefined): string {
  const hint = suggestion === undefined ? "" : ` [${suggestion}]`;
  return `  Public name for this machine's push branches${hint}: `;
}

/** The error a failed save of the public name stops with. */
function saveFailedError(file: string): string {
  return `ERROR: could not save the public name in ${file}; nothing was committed.`;
}

/** Ask on stderr, as the git-config prompt does; no terminal or end of input
 * gives `undefined`. */
async function askOnTerminal(prompt: string): Promise<string | undefined> {
  if (process.stdin.isTTY !== true) {
    return undefined;
  }
  const reader = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    return await reader.question(prompt);
  } finally {
    reader.close();
  }
}

/**
 * The machine named in the branch: the record's `alias` when it has one;
 * without one, a name asked for on the first push from a terminal and saved
 * in the record (decisions 1 to 3); without a record, `commit.sh`'s
 * `git config syncsettings.machine`, asked for on a terminal and saved there,
 * or the contract's error without one.
 */
async function resolveMachineAlias(
  repoRoot: string,
  record: MachineRecord | undefined,
  location: StoreLocation,
  askAlias: (prompt: string) => Promise<string | undefined>,
  os: Os,
  yes: boolean,
): Promise<{ readonly alias?: string; readonly error?: string }> {
  if (record !== undefined) {
    if (record.alias !== undefined) {
      // A stored alias is checked too: a record edited by hand, or carried to
      // a machine with that hostname, must not publish it (decision 2).
      const stored = checkAlias(record.alias, record);
      return "error" in stored
        ? { error: stored.error }
        : { alias: stored.alias };
    }
    const suggestion = suggestAlias(record.profile, os, record.hostname);
    // `push --yes` takes the suggestion without asking; one the check refuses
    // stops as without a terminal.
    const answer = yes
      ? (suggestion ?? undefined)
      : await askAlias(aliasPrompt(suggestion));
    if (answer === undefined) {
      return { error: noPublicNameError(record.name) };
    }
    const trimmed = answer.trim();
    const chosen =
      trimmed === "" && suggestion !== undefined ? suggestion : trimmed;
    const checked = checkAlias(chosen, record);
    if ("error" in checked) {
      return { error: checked.error };
    }
    try {
      writeStoreRecord(location, { ...record, alias: checked.alias });
    } catch {
      // A read-only state folder or a folder in the file's place: say where,
      // and stop before anything is committed.
      return { error: saveFailedError(location.recordFile) };
    }
    process.stderr.write(`  Saved public name: ${checked.alias}\n`);
    return { alias: checked.alias };
  }

  const configured = await readMachineAlias(repoRoot);
  if (configured.alias !== undefined) {
    if (!MACHINE_ALIAS.test(configured.alias)) {
      return {
        error: `ERROR: invalid machine alias '${configured.alias}' in git config ${MACHINE_ALIAS_KEY} (use a-z, 0-9, -).`,
      };
    }
    return { alias: configured.alias };
  }

  if (process.stdin.isTTY !== true) {
    return { error: NO_ALIAS };
  }
  const reader = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  let answer: string;
  try {
    answer = (await reader.question(ALIAS_PROMPT)).trim();
  } finally {
    reader.close();
  }
  if (!MACHINE_ALIAS.test(answer)) {
    return {
      error: `ERROR: invalid machine alias '${answer}' (use a-z, 0-9, -).`,
    };
  }
  const saved = await runGitResult(repoRoot, [
    "config",
    MACHINE_ALIAS_KEY,
    answer,
  ]);
  if (!saved.ok) {
    return { error: CONFIG_FAILED };
  }
  process.stderr.write(`  Saved machine alias: ${answer}\n`);
  return { alias: answer };
}

/** The values cached for this machine: a record's and its profile's, else
 * `.user-values.json`'s (decision 3). */
function cachedValues(
  repoRoot: string,
  profile: Profile | undefined,
  record: MachineRecord | undefined,
): Values {
  if (record !== undefined) {
    return machineValues(profile, record);
  }
  return parseValuesFile(readText(join(repoRoot, VALUES_FILE)));
}

/** The bytes of each changed sync file that still exists, for the cached-value
 * search; a deleted or unreadable path is left out, as `commit.sh` skips it. */
function readChangedFiles(
  repoRoot: string,
  paths: readonly string[],
): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  for (const path of paths) {
    try {
      const absolute = join(repoRoot, path);
      if (statSync(absolute).isFile()) {
        files.set(path, readFileSync(absolute));
      }
    } catch {
      // A path no longer on disk is not searched; the commit doesn't remove it.
    }
  }
  return files;
}

/** Switch back to `master` and drop `branch`, after `git add` or `git commit`
 * failed, so no commit is lost. Both failures are ignored: the error that
 * stopped the run is the one to report. */
async function cleanupBranch(repoRoot: string, branch: string): Promise<void> {
  await switchToMaster(repoRoot);
  await deleteBranch(repoRoot, branch);
}

/** What writing the sync point printed: the contract's warning when it only
 * failed, or the line a refused symlink stopped the run with. */
export interface SyncPointWrite {
  readonly warning: string;
  readonly refused: string | undefined;
}

/** Record `sha` as the sync point in the context's state folder (an opened
 * PR's parent, or the clone's `HEAD` after a push that sent nothing), and
 * warn when the write fails, as `write_last_sync` does. A symlinked sync point
 * is refused. */
export function recordSyncPoint(
  context: RunContext,
  sha: string,
): SyncPointWrite {
  const path = join(context.stateFolder, SYNC_POINT_FILE);
  const text = `${sha}\n`;
  const plan: RunPlan = {
    steps: [],
    finish: [{ kind: "writeState", path, text }],
    lines: [],
    summary: { kind: "none" },
    code: 0,
  };
  const outcome = runPlan(plan, context);
  if (outcome.refused !== undefined) {
    return { warning: "", refused: outcome.refused };
  }
  let written: string | undefined;
  try {
    written = readFileSync(path, "utf8");
  } catch {
    written = undefined;
  }
  return {
    warning:
      written === text
        ? ""
        : `  WARNING: could not record the sync point in ${path}.\n`,
    refused: undefined,
  };
}

/**
 * Contract "Checks before pushing", Git failures: a failed git step's own
 * error lines, with trailing whitespace trimmed and one newline. A run that
 * printed nothing on stderr gets the contract's fallback, naming the step.
 */
function gitErrorText(result: GitResult, step: string): string {
  const text = result.stderr.trim();
  return text === "" ? `ERROR: git ${step} failed.\n` : `${text}\n`;
}

/** What `mksync commit` reads from the run. */
export interface CommitInput {
  readonly repoRoot: string;
  readonly config: ConfigV2;
  readonly state: string;
  readonly os: Os;
  readonly location: StoreLocation;
  readonly command: CommitCommand;
  readonly record?: MachineRecord;
  readonly profile?: Profile;
  /** The public-name question, injectable for tests; absent asks on the
   * terminal (see `askOnTerminal`). */
  readonly askAlias?: (prompt: string) => Promise<string | undefined>;
}

/**
 * Run `mksync commit` end to end. `commit.sh`'s order and lines; a check that
 * refuses exits 1 before any branch exists. A failed git step prints git's own
 * error lines and exits 1. A failed add or commit switches back to `master` and
 * drops the branch; a failed read of the new commit keeps the branch and its
 * commit checked out, since the commit already succeeded, and so do a failed
 * push or PR, as `commit.sh` does.
 */
export async function executeCommit(input: CommitInput): Promise<Result> {
  const { repoRoot, config, state, os, location, command, record, profile } =
    input;
  const askAlias = input.askAlias ?? askOnTerminal;
  let stdout = BANNER;
  const done = (code: number, stderr: string): Result => ({
    code,
    stdout,
    stderr,
  });
  const fail = (message: string): Result => done(1, `${message}\n`);

  if (which("git") === null) {
    return fail(GIT_MISSING);
  }
  if (which(ghBinary()) === null) {
    return fail(GH_MISSING);
  }

  // The guard is read first: while it reads private, the repo store's
  // folders are sync paths. Its errors still print after the outside lines.
  const guardResult = await exportGuard(repoRoot, state, config);
  const stores = storeRoots(repoRoot, guardResult?.visibility === "private");
  const paths = [...syncPaths(repoRoot), ...stores];

  // Contract "Checks before pushing", Changes outside the sync paths.
  const porcelain = await statusPorcelain(repoRoot);
  if (!porcelain.ok) {
    return fail(STATUS_FAILED);
  }
  const outside = outsidePaths(
    porcelain.stdout,
    paths.includes(PACKAGES_ROOT),
    [...stores, ...paths.filter((path) => path === LEAK_SCAN_WORKFLOW)],
  );
  if (outside.length > 0) {
    return fail(
      [
        OUTSIDE_HEADING,
        ...outside.map((line) => `    ${line}`),
        OUTSIDE_ERROR,
      ].join("\n"),
    );
  }

  const status = await statusPorcelain(repoRoot, paths);
  if (!status.ok) {
    return fail(STATUS_FAILED);
  }
  let statusLines = status.stdout.split("\n").filter((line) => line !== "");
  if (statusLines.length === 0) {
    stdout += `${NOTHING_TO_COMMIT}\n\n`;
    return done(0, "");
  }

  // Contract "Checks before pushing", program: the public-repo guard on the
  // tracked paths and on every commit in origin/master..HEAD.
  if (guardResult === undefined) {
    return fail(CANNOT_LIST_TRACKED);
  }
  const history = await readUnpushedHistory(repoRoot);
  if (!history.ok) {
    // The guard can't read the unpushed commits, so it can't clear them.
    return fail(CANNOT_LIST_TRACKED);
  }
  const refused = mergeRefusals(
    guardResult.decision.refused,
    historyRefusals(guardResult.visibility, history.commits),
  );
  if (refused.length > 0) {
    return fail(refusedText(refused));
  }

  // Contract "Checks before pushing", Leak scan: the record and profile JSON
  // hold values by design, so the scan reads the store's layer folders only.
  const scanned = scanPaths(repoRoot, paths, stores);
  const scan = await runLeakScan(repoRoot, scanned);
  stdout += scan.stdout;
  if (scan.kind === "hits") {
    return done(1, `${scan.stderr}${LEAK_HIT_ERROR}\n`);
  }
  if (scan.kind === "could-not-run") {
    return done(1, `${scan.stderr}${LEAK_CANNOT_RUN}\n`);
  }

  // Contract "Checks before pushing", Cached values.
  const changed = await changedSyncPaths(repoRoot, scanned);
  if (!changed.ok) {
    return fail(CACHED_SEARCH_FAILED);
  }
  const hit = firstKnownValueHit(
    readChangedFiles(repoRoot, changed.paths),
    cachedValues(repoRoot, profile, record),
    record?.hostname,
  );
  if (hit !== undefined) {
    return fail(`${knownValueLine(hit, "committed")}\n${KNOWN_VALUE_HINT}`);
  }

  const machine = await resolveMachineAlias(
    repoRoot,
    record,
    location,
    askAlias,
    input.os,
    command.yes === true,
  );
  if (machine.alias === undefined) {
    return fail(machine.error ?? NO_ALIAS);
  }
  const machineAlias = machine.alias;
  if (
    record !== undefined &&
    record.alias === undefined &&
    !location.privateFiles
  ) {
    // The public name was saved in the clone's machines/<name>.json (the
    // repo store): list it, so it is staged with this commit.
    const saved = await statusPorcelain(repoRoot, paths);
    if (!saved.ok) {
      return fail(STATUS_FAILED);
    }
    statusLines = saved.stdout.split("\n").filter((line) => line !== "");
  }

  stdout += "  Changed files:\n";
  for (const line of statusLines) {
    stdout += `    ${line}\n`;
  }
  stdout += "\n";

  const message = commitMessage(command.message, statusLines);
  stdout += `  Commit message: ${message}\n\n`;

  const current = await runGitResult(repoRoot, [
    "symbolic-ref",
    "--short",
    "HEAD",
  ]);
  if (!current.ok) {
    return done(1, gitErrorText(current, "symbolic-ref"));
  }
  const branchCurrent = current.stdout.trim();
  if (branchCurrent !== BASE_BRANCH) {
    return fail(`${NOT_MASTER_PREFIX}${branchCurrent}).`);
  }

  const fetched = await runGitResult(repoRoot, [
    "fetch",
    "origin",
    BASE_BRANCH,
  ]);
  if (!fetched.ok) {
    return done(1, gitErrorText(fetched, "fetch"));
  }
  const counts = await readAheadBehind(repoRoot);
  if (!counts.ok) {
    return done(1, gitErrorText(counts, "rev-list"));
  }
  if (counts.behind > 0) {
    const merged = await runGitResult(repoRoot, [
      "merge",
      "--ff-only",
      `origin/${BASE_BRANCH}`,
    ]);
    if (!merged.ok) {
      return fail(BEHIND_ERROR);
    }
  }
  if (counts.ahead > 0) {
    return fail(AHEAD_ERROR);
  }

  const branch = branchName(os, machineAlias, localStamp(new Date()));
  const switched = await switchToNewBranch(repoRoot, branch);
  if (!switched.ok) {
    return done(1, gitErrorText(switched, "switch"));
  }

  const added = await stagePaths(repoRoot, paths);
  if (!added.ok) {
    await cleanupBranch(repoRoot, branch);
    return fail(ADD_FAILED);
  }
  const committed = await commitStaged(repoRoot, message);
  if (!committed.ok) {
    await cleanupBranch(repoRoot, branch);
    return fail(COMMIT_FAILED);
  }
  const parent = await readParentSha(repoRoot);
  if (parent.sha === undefined) {
    // The commit succeeded, so the branch and its commit stay checked out.
    return done(1, gitErrorText(parent, "rev-parse"));
  }

  const pushed = await pushBranch(repoRoot, branch);
  // From here the branch holds the only commit of the changes: a failure
  // leaves it checked out, as commit.sh does, so its message can say how to
  // finish.
  if (!pushed.ok) {
    return fail(
      `${PUSH_FAILED_PREFIX}${branch}. Fix and run: git push -u origin ${branch}`,
    );
  }

  const bodyFolder = mkdtempSync(join(tmpdir(), "mksync-pr-"));
  const bodyFile = join(bodyFolder, "body");
  writeFileSync(
    bodyFile,
    prBody(
      statusLines,
      os,
      machineAlias,
      record === undefined ? undefined : profile?.name,
    ),
  );
  let prUrl = "";
  try {
    const origin = await originRepo(repoRoot);
    const pr = await prCreate(repoRoot, {
      base: BASE_BRANCH,
      head: branch,
      title: message,
      bodyFile,
      ...(origin === undefined
        ? {}
        : { repo: `${origin.owner}/${origin.repo}` }),
      token: await ownerToken(origin?.owner),
    });
    if (!pr.ok) {
      return fail(
        `${PR_FAILED_PREFIX}${branch} is pushed. Run: gh pr create --base ${BASE_BRANCH} --head ${branch}`,
      );
    }
    prUrl = pr.stdout.trim();
  } finally {
    rmSync(bodyFolder, { recursive: true, force: true });
  }

  const back = await switchToMaster(repoRoot);
  if (!back.ok) {
    return done(1, gitErrorText(back, "switch"));
  }

  // A fast-forward brought commits no diff compared with this machine, so the
  // parent isn't what the machine agrees with.
  if (!command.partial && counts.behind === 0) {
    const syncPoint = recordSyncPoint(
      {
        repoRoot,
        os,
        stateFolder: state,
        location,
        // The same stamp as `src/app/run.ts`: one backup folder per run.
        now: () => new Date(performance.timeOrigin),
        pid: process.pid,
        env: process.env,
      },
      parent.sha,
    );
    if (syncPoint.refused !== undefined) {
      return done(1, `${syncPoint.refused}\n`);
    }
    stdout += syncPoint.warning;
  }

  stdout += `  PR opened: ${prUrl}\n`;
  stdout += `${REVIEW_LINE}\n\n`;
  return done(0, "");
}
