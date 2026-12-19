/**
 * `mksync status` (contract "Front door", the status table): gather what the
 * lines read and print them. Mirrors `scripts/linux/front.sh` `front_status`:
 * the OS name, the origin fetch, the unsent files, the import check and, with
 * a sync point, the diff. Writes nothing in the repo or home and never runs
 * the up-to-date check.
 */

import { readSyncPoint, runGitResult } from "../adapters/git.ts";
import { readOsName } from "../adapters/osname.ts";
import { run } from "../adapters/process.ts";
import { buildSnapshot } from "../adapters/snapshot.ts";
import type { Layers } from "../adapters/snapshot.ts";
import { readLinkedFolders } from "../adapters/store.ts";
import type { RunCommand } from "../cli/parse.ts";
import type { ConfigV2, Os } from "../core/config/types.ts";
import type {
  DiffSplit,
  MachineFact,
  OriginFact,
  StatusFacts,
} from "../core/front/status.ts";
import { statusLines } from "../core/front/status.ts";
import { linkedStatusLine } from "../core/machine/linked.ts";
import { selectEntries } from "../core/layers/select.ts";
import { planCheck } from "../core/plan/check.ts";
import { heldDifferenceCount } from "../core/plan/held.ts";
import { scopeFor } from "../core/plan/pick.ts";
import type { Snapshot } from "../core/plan/types.ts";
import { diffExport } from "./diff.ts";
import { writeLines } from "./export.ts";
import type { Result } from "./export.ts";

/** What `mksync status` reads from the run. */
export interface StatusInput {
  readonly repoRoot: string;
  readonly config: ConfigV2;
  readonly os: Os;
  readonly home: string;
  readonly state: string;
  readonly layers: Layers;
  /** The clone `<state>/clone` names, when this run's repo is another one
   * (contract "Which clone"); `undefined` otherwise. */
  readonly otherClone?: string;
}

/** Every git call in the status runs as `front_git` does: no prompt. */
const GIT_ENV: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: "0",
};

/** The fetch limit in seconds, `front_status`'s `SYNC_FETCH_TIMEOUT`. */
const DEFAULT_FETCH_SECONDS = 15;

const MILLISECONDS_PER_SECOND = 1000;

/** The sync paths the unsent count reads, as the bash status does. */
const UNSENT_PATHS = ["dotfiles", "packages", "sync-config.json"] as const;

/** The import check the machine line runs, as `import --check` runs it. */
const CHECK_COMMAND: RunCommand = {
  kind: "run",
  command: "import",
  force: false,
  preview: false,
  check: true,
  resetValues: false,
  yes: false,
  only: [],
};

/** The check's summary line: `<n> file(s) would change.` */
const CHANGES_LINE = /^ {2}(\d+) file\(s\) would change\./;

/** The diff's summary line: `<n> file(s) differ: <i> in, <o> out, <b> both.` */
const DIFF_LINE =
  /^ {2}(\d+ file\(s\) differ: (\d+) in, (\d+) out, (\d+) both)\.$/m;

/** `SYNC_FETCH_TIMEOUT` in seconds; `undefined` when bash's `timeout` would
 * reject it and the fetch therefore fail. `0` means no limit, as GNU timeout. */
function fetchSeconds(
  env: Readonly<Record<string, string | undefined>>,
): number | undefined {
  const configured = env.SYNC_FETCH_TIMEOUT;
  const text =
    configured === undefined || configured === ""
      ? String(DEFAULT_FETCH_SECONDS)
      : configured;
  const seconds = Number(text);
  if (!Number.isInteger(seconds) || seconds < 0) {
    return undefined;
  }
  return seconds;
}

/**
 * `git fetch -q origin master` under the status fetch limit. A failed or
 * timed-out fetch is `false`, which the status reports as offline.
 */
export async function fetchOrigin(
  repoRoot: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<boolean> {
  const seconds = fetchSeconds(env);
  if (seconds === undefined) {
    return false;
  }
  const result = await run(["git", "fetch", "-q", "origin", "master"], {
    cwd: repoRoot,
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, ...GIT_ENV },
    ...(seconds === 0 ? {} : { timeoutMs: seconds * MILLISECONDS_PER_SECOND }),
  });
  // A timed-out fetch, a missing git or an unreadable folder is a failed fetch.
  if (result.timedOut === true || result.notStarted === true) {
    return false;
  }
  return result.code === 0;
}

function countUpdate(text: string): number {
  const updates = Number(text.trim());
  return Number.isInteger(updates) && updates > 0 ? updates : 0;
}

/**
 * The origin line, or the fetch it waits on. The probes before the fetch are
 * awaited; the fetch is only started, so the import check can run while it is
 * in flight (decision 2 of `docs/plan-speed.md`).
 */
type PendingOrigin =
  | { readonly kind: "known"; readonly origin: OriginFact }
  | { readonly kind: "fetching"; readonly fetched: Promise<boolean> };

/** The git side once the probes have run: not a clone, or a clone whose
 * origin line may still wait on its fetch. */
type PendingGit =
  | { readonly kind: "not-git" }
  | { readonly kind: "clone"; readonly origin: PendingOrigin };

/** What the origin line reads, once the repo is known to be a git clone. */
async function startOrigin(
  repoRoot: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<PendingOrigin> {
  const remote = await runGitResult(
    repoRoot,
    ["remote", "get-url", "origin"],
    GIT_ENV,
  );
  if (!remote.ok) {
    return { kind: "known", origin: { kind: "no-origin" } };
  }
  const symbolic = await runGitResult(
    repoRoot,
    ["rev-parse", "--abbrev-ref", "HEAD"],
    GIT_ENV,
  );
  const branch = symbolic.ok ? symbolic.stdout.trim() : "unknown";
  if (branch !== "master") {
    return { kind: "known", origin: { kind: "branch", branch } };
  }
  // Not awaited: `run` spawns the child in this call, and `fetchOrigin` never
  // rejects, so the promise is safe to hold while the check runs.
  return { kind: "fetching", fetched: fetchOrigin(repoRoot, env) };
}

/** The origin line once its fetch, if any, has finished. */
async function finishOrigin(
  repoRoot: string,
  pending: PendingOrigin,
): Promise<OriginFact> {
  if (pending.kind === "known") {
    return pending.origin;
  }
  if (!(await pending.fetched)) {
    return { kind: "offline" };
  }
  const counted = await runGitResult(
    repoRoot,
    ["rev-list", "--count", "HEAD..origin/master"],
    GIT_ENV,
  );
  const updates = counted.ok ? countUpdate(counted.stdout) : 0;
  return { kind: "fetched", updates };
}

/** Changed files under the sync paths; `null` when the folder isn't a clone. */
export async function unsentCount(repoRoot: string): Promise<number | null> {
  const status = await runGitResult(
    repoRoot,
    ["status", "--porcelain", "--untracked-files=all", "--", ...UNSENT_PATHS],
    GIT_ENV,
  );
  // A failed status prints nothing, so `wc -l` reads it as no changes.
  if (!status.ok) {
    return 0;
  }
  return status.stdout.split("\n").filter((line) => line !== "").length;
}

/** The git probes, and the fetch started when one is due. */
async function startGitFacts(
  repoRoot: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<PendingGit> {
  const repo = await runGitResult(
    repoRoot,
    ["rev-parse", "--is-inside-work-tree"],
    GIT_ENV,
  );
  if (!repo.ok) {
    return { kind: "not-git" };
  }
  return { kind: "clone", origin: await startOrigin(repoRoot, env) };
}

/** The git side of the status: the origin line and the unsent count. */
async function finishGitFacts(
  repoRoot: string,
  pending: PendingGit,
): Promise<{ readonly origin: OriginFact; readonly unsent: number | null }> {
  if (pending.kind === "not-git") {
    return { origin: { kind: "not-git" }, unsent: null };
  }
  const origin = await finishOrigin(repoRoot, pending.origin);
  return { origin, unsent: await unsentCount(repoRoot) };
}

/** The file count the check printed, or `undefined` when it printed none. */
function changedCount(lines: readonly string[]): number | undefined {
  for (const line of lines) {
    const match = CHANGES_LINE.exec(line);
    if (match !== null) {
      const count = Number(match[1]);
      return Number.isInteger(count) ? count : undefined;
    }
  }
  return undefined;
}

/** The diff summary the status line shows, or `null` when it has none. */
function parseDiffSummary(stdout: string): DiffSplit | null {
  const match = DIFF_LINE.exec(stdout);
  if (match === null) {
    return null;
  }
  const summary = match[1];
  const inCount = match[2];
  const outCount = match[3];
  const bothCount = match[4];
  if (
    summary === undefined ||
    inCount === undefined ||
    outCount === undefined ||
    bothCount === undefined
  ) {
    return null;
  }
  return {
    summary,
    in: Number(inCount),
    out: Number(outCount),
    both: Number(bothCount),
  };
}

/**
 * The diff's split of a differing machine, when a sync point is recorded and
 * the diff exits 3 with its summary line. Anything else is no split.
 */
async function diffSplit(
  repoRoot: string,
  state: string,
  snapshot: Snapshot,
): Promise<DiffSplit | null> {
  if ((await readSyncPoint(repoRoot, state)) === undefined) {
    return null;
  }
  try {
    const result: Result = await diffExport(repoRoot, state, snapshot);
    return result.code === 3 ? parseDiffSummary(result.stdout) : null;
  } catch {
    // A failed diff keeps the plain machine line.
    return null;
  }
}

/** The import check's verdict, before the diff split that needs the fetch. */
type CheckVerdict =
  | { readonly kind: "unknown" }
  | { readonly kind: "match" }
  | {
      readonly kind: "differ";
      readonly count: number;
      readonly snapshot: Snapshot;
    };

/** The import check on this machine. It reads the working tree and the
 * machine, never `origin/master`, so it may run while the fetch does. */
/** The held settings that differ, read from the check's snapshot; any error
 * prints no count line. */
function heldCount(snapshot: Snapshot): number {
  const selected = selectEntries(
    snapshot.config,
    scopeFor(snapshot),
    new Set(snapshot.repoFiles.keys()),
  );
  return selected.ok ? heldDifferenceCount(snapshot, selected.value) : 0;
}

async function checkMachine(
  input: StatusInput,
): Promise<{ readonly verdict: CheckVerdict; readonly heldDiffer: number }> {
  const verdict = await checkVerdict(input);
  return verdict.snapshot === undefined
    ? { verdict: verdict.verdict, heldDiffer: 0 }
    : { verdict: verdict.verdict, heldDiffer: heldCount(verdict.snapshot) };
}

async function checkVerdict(input: StatusInput): Promise<{
  readonly verdict: CheckVerdict;
  readonly snapshot?: Snapshot;
}> {
  let snapshot: Snapshot;
  let plan: ReturnType<typeof planCheck>;
  try {
    snapshot = await buildSnapshot(
      input.repoRoot,
      input.config,
      input.os,
      input.home,
      CHECK_COMMAND,
      process.cwd(),
      process.env,
      input.layers,
    );
    plan = planCheck(snapshot);
  } catch {
    return { verdict: { kind: "unknown" } };
  }
  if (plan.code === 0) {
    return { verdict: { kind: "match" }, snapshot };
  }
  if (plan.code !== 3) {
    return { verdict: { kind: "unknown" }, snapshot };
  }
  const count = changedCount(plan.lines);
  if (count === undefined) {
    return { verdict: { kind: "unknown" }, snapshot };
  }
  return { verdict: { kind: "differ", count, snapshot }, snapshot };
}

/** The machine line's fact: a differing machine gets the diff's split, which
 * reads `origin/master` and so runs only after the fetch has finished. */
async function machineFact(
  input: StatusInput,
  verdict: CheckVerdict,
): Promise<MachineFact> {
  if (verdict.kind !== "differ") {
    return verdict;
  }
  return {
    kind: "differ",
    count: verdict.count,
    diff: await diffSplit(input.repoRoot, input.state, verdict.snapshot),
  };
}

/**
 * Run `mksync status` end to end: gather the facts and print the lines
 * `statusLines` returns, exit 0. Nothing is written.
 */
export async function executeStatus(input: StatusInput): Promise<Result> {
  // Started first and awaited last: the caption's child runs alongside the
  // fetch and the check, and the header still comes first (decision 1 of
  // `docs/plan-speed.md`).
  const osNamePending = readOsName(input.os, process.env);
  const pendingGit = await startGitFacts(input.repoRoot, process.env);
  const { verdict, heldDiffer } = await checkMachine(input);
  const git = await finishGitFacts(input.repoRoot, pendingGit);
  const machine = await machineFact(input, verdict);
  const facts: StatusFacts = {
    os: input.os,
    osName: await osNamePending,
    repo: input.repoRoot,
    ...(input.otherClone !== undefined ? { otherClone: input.otherClone } : {}),
    origin: git.origin,
    unsent: git.unsent,
    machine,
    pullOnly: input.layers.record?.pullOnly === true,
    hasRecord: input.layers.record !== undefined,
    linked: readLinkedFolders(
      input.home,
      input.os,
      input.config,
      input.layers.profile,
      input.layers.record,
    ).map((folder) => linkedStatusLine(folder.path)),
    heldDiffer,
  };
  return { code: 0, stdout: writeLines(statusLines(facts)), stderr: "" };
}
