/**
 * `mksync setting list` (contract "mksync setting", `mksync setting list`):
 * load the record and the snapshot as `status` does, pick the profile, and
 * print the settings the layers above the base set. Reads only: it never
 * writes or asks.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { escapeControl } from "../core/answer.ts";
import { runPlan } from "../adapters/fs.ts";
import type { RunContext } from "../adapters/fs.ts";
import { pathsClean, readOrigin } from "../adapters/git.ts";
import { runLeakScan } from "../adapters/leakscan.ts";
import { buildSnapshot } from "../adapters/snapshot.ts";
import type { Layers } from "../adapters/snapshot.ts";
import {
  missingProfilePath,
  readStore,
  writeStoreRecord,
} from "../adapters/store.ts";
import { readVisibility } from "../adapters/visibility.ts";
import type {
  ListCommand,
  ProfileShowCommand,
  RunCommand,
  SettingHoldCommand,
  SettingListCommand,
  SettingMoveCommand,
  SettingRevertCommand,
} from "../cli/parse.ts";
import type { ConfigV2, Os } from "../core/config/types.ts";
import { STATE_FOLDER_ROOTS } from "../core/guard.ts";
import {
  addHeld,
  holdsItem,
  holdsWholeFile,
  removeHeld,
} from "../core/machine/hold.ts";
import { renderList } from "../core/machine/list.ts";
import type { HeldItem, MachineRecord } from "../core/machine/record.ts";
import { renderProfileShow } from "../core/machine/profile-show.ts";
import { isYes } from "../core/machine/retire.ts";
import { machineValues } from "../core/machine/scope.ts";
import { selectEntries } from "../core/layers/select.ts";
import type { LayerName, SelectedEntry } from "../core/layers/select.ts";
import { fileLabel } from "../core/plan/changes.ts";
import { layerWords } from "../core/plan/newsettings.ts";
import { planImport } from "../core/plan/import.ts";
import {
  primaryRepoPath,
  resolvedLocal,
  scopeFor,
} from "../core/plan/pick.ts";
import { setsKey } from "../core/plan/held.ts";
import { revertCell, revertedPlan } from "../core/plan/revert.ts";
import { renderRun } from "../core/plan/run.ts";
import { settingMoveRefusals } from "../core/plan/setting-checks.ts";
import { profileCompare } from "../core/plan/profile-compare.ts";
import type { ComparedProfile } from "../core/plan/profile-compare.ts";
import { planSettingMove, settingTarget } from "../core/plan/setting-move.ts";
import {
  gitListedKey,
  profileLayerFiles,
  renderSettingList,
  settingListHeader,
  settingRows,
} from "../core/plan/settings.ts";
import type {
  HeldRow,
  RepoVisibility,
  SettingListTarget,
} from "../core/plan/settings.ts";
import type {
  Action,
  StepAction,
  RepoFiles,
  RunPlan,
  Snapshot,
} from "../core/plan/types.ts";
import { failure, writePreviewTree } from "./export.ts";
import type { PreviewTailDeps, Result } from "./export.ts";
import { setupTerminal, writeLines } from "./terminal.ts";

/** What `mksync setting list` reads from the run. */
export interface SettingListInput {
  readonly repoRoot: string;
  readonly config: ConfigV2;
  readonly os: Os;
  readonly home: string;
  readonly state: string;
  readonly layers: Layers;
}

/** The snapshot is read as the import check reads it, as `status` does. */
const READ_COMMAND: RunCommand = {
  kind: "run",
  command: "import",
  force: false,
  preview: false,
  check: true,
  resetValues: false,
  yes: false,
  only: [],
};

type Picked =
  | {
      readonly ok: true;
      readonly layers: Layers;
      readonly target: SettingListTarget;
    }
  | { readonly ok: false; readonly result: Result };

/**
 * The layers the listing reads: `--profile` swaps in that profile with no
 * machine layer; else the record's profile and machine; no record, the OS
 * layer only.
 */
function pickLayers(
  command: SettingListCommand,
  input: SettingListInput,
): Picked {
  const { layers } = input;
  if (command.profile === undefined) {
    if (layers.record === undefined || layers.machine === undefined) {
      return { ok: true, layers, target: { kind: "none" } };
    }
    return {
      ok: true,
      layers,
      target: {
        kind: "record",
        machine: layers.machine,
        profile: layers.record.profile,
      },
    };
  }
  // shortcut: only the profiles this machine holds; once the repo is private
  // `--profile` may name every profile in the repo (contract "mksync setting
  // list"), which needs the repo store's layer roots.
  const store = readStore(input.state, input.repoRoot, input.config);
  if (!store.ok) {
    return {
      ok: false,
      result: failure(store.error.message, store.error.code),
    };
  }
  const profile = store.value.profiles.find(
    (held) => held.name === command.profile,
  );
  if (profile === undefined) {
    return {
      ok: false,
      result: failure(
        `ERROR: unknown profile ${escapeControl(command.profile)}`,
        2,
      ),
    };
  }
  return {
    ok: true,
    layers: { location: layers.location, profile },
    target: { kind: "profile", profile: profile.name },
  };
}

async function repoVisibility(repoRoot: string): Promise<RepoVisibility> {
  const visibility = await readVisibility(
    await readOrigin(repoRoot),
    process.env,
  );
  return visibility === "private" ? "private" : "public";
}

export async function runSettingList(
  command: SettingListCommand,
  input: SettingListInput,
): Promise<Result> {
  const picked = pickLayers(command, input);
  if (!picked.ok) {
    return picked.result;
  }
  const read = await readLayerSnapshot(input, picked.layers);
  if (!read.ok) {
    return read.result;
  }
  const { selected, snapshot } = read;
  // The record's values, or `--profile`'s, on top of what the snapshot read.
  const values = {
    ...snapshot.values,
    ...machineValues(picked.layers.profile, picked.layers.record),
  };
  const rows = settingRows(selected, snapshot.repoFiles, input.os, values);
  const held =
    command.profile === undefined
      ? heldRows(picked.layers.record?.held ?? [], input.config, values)
      : [];
  const lines = renderSettingList(
    settingListHeader(picked.target),
    rows,
    await repoVisibility(input.repoRoot),
    held,
  );
  return { code: 0, stdout: writeLines(lines), stderr: "" };
}

/** The listing's held group: the module and file as the listing prints
 * them, `-` for a file no entry names, the key hidden as the listing hides
 * it. */
function heldRows(
  held: readonly HeldItem[],
  config: ConfigV2,
  values: Readonly<Record<string, string>>,
): readonly HeldRow[] {
  return held.map((item) => ({
    module:
      config.entries.find((entry) => entry.file === item.file)?.module ??
      NO_ENTRY_MODULE,
    file: escapeControl(fileLabel(item.file)),
    key: item.key === undefined ? undefined : gitListedKey(item.key, values),
  }));
}

/** The held group's module cell for a file the config doesn't name. */
const NO_ENTRY_MODULE = "-";

/** Contract "mksync profile show": no name and no record. */
const NO_RECORD_TO_SHOW =
  "ERROR: no machine record here; run mksync setup, or name a profile.";

/** The selected entries and the files a snapshot read for `layers`, as
 * `setting list` reads them. */
async function readLayerSnapshot(
  input: SettingListInput,
  layers: Layers,
): Promise<
  | {
      readonly ok: true;
      readonly selected: readonly SelectedEntry[];
      readonly snapshot: Snapshot;
    }
  | { readonly ok: false; readonly result: Result }
> {
  const snapshot = await buildSnapshot(
    input.repoRoot,
    input.config,
    input.os,
    input.home,
    READ_COMMAND,
    process.cwd(),
    process.env,
    layers,
  );
  const selected = selectEntries(
    snapshot.config,
    scopeFor(snapshot),
    new Set(snapshot.repoFiles.keys()),
  );
  if (!selected.ok) {
    return {
      ok: false,
      result: failure(selected.error.message, selected.error.code),
    };
  }
  return { ok: true, selected: selected.value, snapshot };
}

/**
 * `mksync profile show [<name>]` (contract "mksync profile show"): the
 * profile from the store `profile retire` reads, this machine's record's by
 * default, and the files its layer holds in the folder `setting list
 * --profile` reads. Reads only.
 */
export async function runProfileShow(
  command: ProfileShowCommand,
  input: SettingListInput,
): Promise<Result> {
  const store = readStore(input.state, input.repoRoot, input.config);
  if (!store.ok) {
    return failure(store.error.message, store.error.code);
  }
  const name = command.target ?? store.value.record?.profile;
  if (name === undefined) {
    return failure(NO_RECORD_TO_SHOW);
  }
  const profile = store.value.profiles.find((held) => held.name === name);
  if (profile === undefined) {
    const path = missingProfilePath(store.value, name);
    return failure(
      `ERROR: profile ${escapeControl(name)} not found: ${escapeControl(path)}`,
    );
  }
  const read = await readLayerSnapshot(input, {
    location: input.layers.location,
    profile,
  });
  if (!read.ok) {
    return read.result;
  }
  const layerFiles = profileLayerFiles(read.selected, read.snapshot.repoFiles);
  return {
    code: 0,
    stdout: writeLines(renderProfileShow(profile, layerFiles)),
    stderr: "",
  };
}

/** The OS order `profile compare` names a profile's OSes in. */
const COMPARE_OS_ORDER: readonly Os[] = ["linux", "windows", "macos"];

/** Contract "mksync profile list": what the state store can't know. */
const PROFILES_UNKNOWN =
  "Profiles made on other machines: unknown until the repo is private and backed up.";

/** Contract "mksync machine list": what the state store can't know. */
const MACHINES_UNKNOWN =
  "Other machines: unknown until the repo is private and backed up.";

/**
 * `mksync profile list` and `mksync machine list` (contract "mksync profile
 * list", "mksync machine list"): the live names in the store `profile show`
 * reads; `machine list` reads every record under the clone's `machines/`
 * once the local record is a pointer. Reads only.
 */
export function runList(
  command: ListCommand,
  input: SettingListInput,
): Result {
  const machines = command.kind === "machine-list";
  const store = readStore(input.state, input.repoRoot, input.config, {
    usedBy: machines,
  });
  if (!store.ok) {
    return failure(store.error.message, store.error.code);
  }
  const lines = renderList(
    machines ? store.value.records : store.value.profiles,
    {
      home: store.value.home,
      unknownLine: machines ? MACHINES_UNKNOWN : PROFILES_UNKNOWN,
    },
  );
  return {
    code: 0,
    stdout: writeLines(lines.stdout),
    stderr: writeLines(lines.stderr),
  };
}

/**
 * `mksync profile compare` (contract "mksync profile compare"): every profile
 * the store holds that a record names, each with its records' OSes, compared
 * by the layer files a snapshot reads for it. Reads only.
 */
export async function runProfileCompare(
  input: SettingListInput,
): Promise<Result> {
  // `usedBy` reads every record in the repo's machines/ once the local record
  // is a pointer; with a state record only this machine's is known.
  const store = readStore(input.state, input.repoRoot, input.config, {
    usedBy: true,
  });
  if (!store.ok) {
    return failure(store.error.message, store.error.code);
  }
  const records = store.value.records.filter((record) => !record.retired);
  const live = store.value.profiles.filter((profile) => !profile.retired);
  const profiles: ComparedProfile[] = [];
  const notCompared: string[] = [];
  for (const profile of live) {
    const named = new Set(
      records
        .filter((record) => record.profile === profile.name)
        .map((record) => record.os),
    );
    const oses = COMPARE_OS_ORDER.filter((os) => named.has(os));
    if (oses.length === 0) {
      notCompared.push(profile.name);
    } else {
      profiles.push({ profile, oses });
    }
  }
  const files = new Map<string, Uint8Array>();
  const snapshots = await Promise.all(
    profiles.map(({ profile }) =>
      readLayerSnapshot(input, { location: input.layers.location, profile }),
    ),
  );
  for (const read of snapshots) {
    if (!read.ok) {
      return read.result;
    }
    for (const [path, bytes] of read.snapshot.repoFiles) {
      files.set(path, bytes);
    }
  }
  const lines = profileCompare({
    config: input.config,
    profiles,
    notCompared,
    files,
    recordValues: input.layers.record?.values ?? {},
    visibility: await repoVisibility(input.repoRoot),
  });
  return { code: 0, stdout: writeLines(lines), stderr: "" };
}

/** The plan a move starts from: nothing written yet. */
const EMPTY_PLAN: RunPlan = {
  steps: [],
  finish: [],
  lines: [],
  summary: { kind: "none" },
  code: 0,
};

/** The folder every base and OS layer file lives under. */
const DOTFILES_FOLDER = "dotfiles";
const DOTFILES_PREFIX = `${DOTFILES_FOLDER}/`;

/** A state layer's folder is its first two segments: `profiles/<p>`. */
const STATE_LAYER_DEPTH = 2;

/** The temp folder the leak scan reads, removed again on every path. */
const MOVE_SCAN_PREFIX = "mksync-setting-move-";

/** Contract "mksync setting move", Preview and question. */
const MOVE_QUESTION = "Move it? [y/N] ";
const NOTHING_MOVED = "Nothing moved.";
const DRY_RUN_LINE = "Nothing written (--dry-run).";
const MOVED = "Moved.";
const MOVED_SHARED = "Moved. mksync push sends it to the other machines.";
const NEEDS_TERMINAL = "ERROR: setting move needs a terminal or --yes.";
const LEAK_REFUSED = "refused: the leak scan found the lines above.";
// shortcut: the contract names no line for a scan that can't run; this is the
// export preview's, which holds for a move too (it commits nothing).
const LEAK_CANNOT_RUN =
  "ERROR: leak scan could not run; nothing was committed.";

/** Contract "mksync setting": a usage refusal is exit 2. */
const USAGE_CODE = 2;

/** What `mksync setting move` runs outside the core; tests pass stubs. */
export interface SettingMoveDeps {
  /** True when stdin and stdout are a terminal. */
  readonly terminal: () => boolean;
  /** Write `text` (the preview and the question) and read the answer;
   * `undefined` at end of input. */
  readonly ask: (text: string) => Promise<string | undefined>;
  /** True when `path` matches the clone's `HEAD` (`git status --porcelain`). */
  readonly clean: (repoRoot: string, path: string) => Promise<boolean>;
  readonly scan: PreviewTailDeps["scan"];
  readonly now: () => Date;
}

const SETTING_MOVE_DEPS: SettingMoveDeps = {
  terminal: () => process.stdin.isTTY === true && process.stdout.isTTY === true,
  ask: async (text) => {
    const terminal = setupTerminal();
    try {
      terminal.io.write(text);
      return await terminal.io.readLine();
    } finally {
      terminal.close();
    }
  },
  clean: (repoRoot, path) => pathsClean(repoRoot, [path]),
  scan: runLeakScan,
  // One backup folder per run, as `buildRun` stamps it.
  now: () => new Date(performance.timeOrigin),
};

/** A plan's status line as the move's preview prints it: the word and the
 * path one space apart, without the run's indent and padding. */
function statusLine(line: string): string {
  return line.trim().replace(/^(\S+)\s+/, "$1 ");
}

/** The repo paths a plan writes or removes, in plan order. */
function writtenPaths(plan: RunPlan): readonly string[] {
  return plan.steps.flatMap(({ actions }) =>
    actions.flatMap(({ action }) =>
      action.kind === "writeRepo" || action.kind === "removeRepo"
        ? [action.path]
        : [],
    ),
  );
}

function isStatePath(path: string): boolean {
  return STATE_FOLDER_ROOTS.some((root) => path.startsWith(root));
}

/**
 * A removed layer file takes the folders it empties with it, as the export's
 * removals do: up to `dotfiles/` for a base or OS file, up to the layer's
 * folder (`profiles/<p>`, `machines/<m>`) for a state file.
 */
function withPruning(item: StepAction): StepAction {
  const { action } = item;
  if (action.kind !== "removeRepo" || action.pruneUpTo !== undefined) {
    return item;
  }
  const segments = action.path.split("/");
  const stop = isStatePath(action.path)
    ? segments.slice(0, STATE_LAYER_DEPTH).join("/")
    : DOTFILES_FOLDER;
  return { ...item, action: { ...action, pruneUpTo: stop } };
}

/**
 * Contract "mksync setting move": a state file the move replaces or removes
 * keeps its `.bak`, as every state write does. A `backup` action goes before
 * each such write of a file the store holds; removals prune their folders.
 */
function withStateBackups(
  plan: RunPlan,
  snapshot: Snapshot,
  storeRoot: string,
): RunPlan {
  const steps = plan.steps.map((step) => ({
    ...step,
    actions: step.actions.flatMap((given) => {
      const item = withPruning(given);
      const { action } = item;
      if (
        (action.kind !== "writeRepo" && action.kind !== "removeRepo") ||
        !isStatePath(action.path) ||
        !snapshot.repoFiles.has(action.path)
      ) {
        return [item];
      }
      const backup: Action = {
        kind: "backup",
        path: join(storeRoot, action.path),
        repoPath: action.path,
      };
      return [{ action: backup, failure: item.failure }, item];
    }),
  }));
  return { ...plan, steps };
}

/** The repo tree with the move applied, as the leak scan's temp copy holds it. */
function movedTree(plan: RunPlan, files: RepoFiles): RepoFiles {
  const tree = new Map(files);
  for (const { actions } of plan.steps) {
    for (const { action } of actions) {
      if (action.kind === "writeRepo") {
        tree.set(action.path, action.bytes);
      } else if (action.kind === "removeRepo") {
        tree.delete(action.path);
      }
    }
  }
  return tree;
}

/**
 * Contract "mksync setting move", Checks: the leak scan on a temporary copy
 * of the clone with the move applied, as the export preview runs it. A hit
 * prints the scan's lines (the temp folder stripped) and the refusal.
 */
async function leakScanRefusal(
  repoRoot: string,
  plan: RunPlan,
  snapshot: Snapshot,
  scan: SettingMoveDeps["scan"],
): Promise<Result | undefined> {
  const tmp = await mkdtemp(join(tmpdir(), MOVE_SCAN_PREFIX));
  try {
    const paths = await writePreviewTree(
      tmp,
      movedTree(plan, snapshot.repoFiles),
    );
    const scanned = await scan(repoRoot, paths);
    if (scanned.kind === "could-not-run") {
      return failure(LEAK_CANNOT_RUN);
    }
    if (scanned.kind === "clean") {
      return undefined;
    }
    const hits = scanned.stdout
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => line.replaceAll(`${tmp}/`, "").replaceAll(`${tmp}\\`, ""));
    return failure(writeLines([...hits, LEAK_REFUSED]).trimEnd());
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** The first `dotfiles/` path the move writes that differs from `HEAD`. */
async function dirtyRefusal(
  repoRoot: string,
  plan: RunPlan,
  clean: SettingMoveDeps["clean"],
): Promise<Result | undefined> {
  for (const path of writtenPaths(plan)) {
    if (path.startsWith(DOTFILES_PREFIX) && !(await clean(repoRoot, path))) {
      return failure(
        `refused: ${path} has changes that aren't sent; run mksync push first.`,
      );
    }
  }
  return undefined;
}

/** Run the move's writes; a failed or refused write is exit 1. */
function writeMove(
  plan: RunPlan,
  snapshot: Snapshot,
  input: SettingListInput,
  now: () => Date,
): Result | undefined {
  const context: RunContext = {
    repoRoot: input.repoRoot,
    os: input.os,
    stateFolder: input.state,
    location: input.layers.location,
    env: snapshot.env,
    now,
    pid: process.pid,
  };
  const backedUp = withStateBackups(
    plan,
    snapshot,
    dirname(input.layers.location.profilesFolder),
  );
  const outcome = runPlan(backedUp, context);
  if (outcome.refused !== undefined) {
    return failure(outcome.refused);
  }
  if (outcome.failed.size === 0) {
    return undefined;
  }
  const errors = renderRun(backedUp, outcome).lines.filter((line) =>
    line.startsWith("ERROR"),
  );
  return failure(errors.join("\n"));
}

/**
 * `mksync setting move` (contract "mksync setting", `mksync setting move`):
 * plan the move, refuse a dirty base or OS file, run the checks on text bound
 * for the base or an OS layer, then print the preview and ask (or not, under
 * `--dry-run` or `--yes`) before the writes. It never commits.
 */
export async function runSettingMove(
  command: SettingMoveCommand,
  input: SettingListInput,
  deps: SettingMoveDeps = SETTING_MOVE_DEPS,
): Promise<Result> {
  const snapshot = await buildSnapshot(
    input.repoRoot,
    input.config,
    input.os,
    input.home,
    READ_COMMAND,
    process.cwd(),
    process.env,
    input.layers,
  );
  const selected = selectEntries(
    snapshot.config,
    scopeFor(snapshot),
    new Set(snapshot.repoFiles.keys()),
  );
  if (!selected.ok) {
    return failure(selected.error.message, selected.error.code);
  }
  const planned = planSettingMove(
    EMPTY_PLAN,
    snapshot,
    selected.value,
    command.file,
    command.key,
    command.to,
  );
  // The entry and key refusals come first, then the record's.
  if (!planned.ok && planned.error.code === USAGE_CODE) {
    return failure(planned.error.line, planned.error.code);
  }
  const record = input.layers.record;
  if (
    record === undefined &&
    (command.to === "profile" || command.to === "machine")
  ) {
    return failure(
      `ERROR: --to ${command.to} needs a machine record; run mksync setup`,
      USAGE_CODE,
    );
  }
  if (!planned.ok) {
    return failure(planned.error.line, planned.error.code);
  }
  const profileName = input.layers.profile?.name ?? record?.profile ?? "";
  const group = (layer: LayerName): string =>
    layerWords(layer, input.os, profileName);
  const key = planned.value.key ?? command.key;
  const named = key === undefined ? command.file : `${command.file} ${key}`;
  if ("already" in planned.value) {
    return {
      code: 0,
      stdout: `${named} is already in ${group(planned.value.already)}; nothing to move.\n`,
      stderr: "",
    };
  }
  const { plan, source, text } = planned.value;
  const dirty = await dirtyRefusal(input.repoRoot, plan, deps.clean);
  if (dirty !== undefined) {
    return dirty;
  }
  // A `dir` entry is named `<file>/<name inside>`.
  const module = selected.value.find(
    ({ entry }) =>
      entry.file === command.file || command.file.startsWith(`${entry.file}/`),
  )?.entry.module;
  const label = [module, fileLabel(command.file), key]
    .filter((part) => part !== undefined && part !== "")
    .join(" ");
  const refusals = settingMoveRefusals(
    plan,
    snapshot,
    input.layers.profile,
    record?.values ?? {},
    input.home,
    input.os,
    label,
  );
  if (refusals.length > 0) {
    return failure(refusals.join("\n"));
  }
  const shared = writtenPaths(plan).some((path) =>
    path.startsWith(DOTFILES_PREFIX),
  );
  if (shared) {
    const leaked = await leakScanRefusal(
      input.repoRoot,
      plan,
      snapshot,
      deps.scan,
    );
    if (leaked !== undefined) {
      return leaked;
    }
  }
  const preview = writeLines([
    text,
    `  from ${group(source)} to ${group(command.to)}`,
    ...plan.lines.map(statusLine),
  ]);
  if (command.dryRun) {
    return { code: 0, stdout: `${preview}${DRY_RUN_LINE}\n`, stderr: "" };
  }
  let shown = preview;
  if (!command.yes) {
    if (!deps.terminal()) {
      return failure(NEEDS_TERMINAL, USAGE_CODE);
    }
    // The preview and the question are written as they are asked; the result
    // carries only what follows the answer.
    const answer = await deps.ask(`${preview}${MOVE_QUESTION}`);
    if (!isYes(answer)) {
      return { code: 1, stdout: `${NOTHING_MOVED}\n`, stderr: "" };
    }
    // The clone may have changed while the question waited.
    const dirtyNow = await dirtyRefusal(input.repoRoot, plan, deps.clean);
    if (dirtyNow !== undefined) {
      return dirtyNow;
    }
    shown = "";
  }
  const failed = writeMove(plan, snapshot, input, deps.now);
  if (failed !== undefined) {
    return { ...failed, stdout: shown };
  }
  return {
    code: 0,
    stdout: `${shown}${shared ? MOVED_SHARED : MOVED}\n`,
    stderr: "",
  };
}

/** Contract "mksync setting hold and mksync setting unhold": no record. */
const NO_RECORD_TO_HOLD = "ERROR: no machine record here; run mksync setup.";

const WHOLE_FILE_LABEL = "(whole file)";

/** The `Held` line's ending for a key no layer or local file sets. */
const NOTHING_SETS_IT = "no layer or local file sets it yet.";

/** Where `hold` and `unhold` write the record: the store's record file. */
export interface SettingHoldDeps {
  readonly writeRecord: (location: Layers["location"], record: MachineRecord) => void;
}

const SETTING_HOLD_DEPS: SettingHoldDeps = {
  writeRecord: writeStoreRecord,
};

/**
 * `mksync setting hold|unhold <file> [<key>]` (contract "mksync setting hold
 * and mksync setting unhold"): resolve the entry and the key, then add the
 * item to the record's hold list or take it off. Writes only the record and
 * asks nothing; each verb undoes the other.
 */
export async function runSettingHold(
  command: SettingHoldCommand,
  input: SettingListInput,
  deps: SettingHoldDeps = SETTING_HOLD_DEPS,
): Promise<Result> {
  const holding = command.kind === "setting-hold";
  const snapshot = await buildSnapshot(
    input.repoRoot,
    input.config,
    input.os,
    input.home,
    READ_COMMAND,
    process.cwd(),
    process.env,
    input.layers,
  );
  const selected = selectEntries(
    snapshot.config,
    scopeFor(snapshot),
    new Set(snapshot.repoFiles.keys()),
  );
  if (!selected.ok) {
    return failure(selected.error.message, selected.error.code);
  }
  const target = settingTarget(
    snapshot,
    selected.value,
    command.file,
    command.key,
    holding ? "held" : "released",
    false,
  );
  if (!target.ok) {
    return failure(target.error.line, target.error.code);
  }
  const record = input.layers.record;
  if (record === undefined) {
    return failure(NO_RECORD_TO_HOLD);
  }
  const { entry, key, listedKey } = target.value;
  const item: HeldItem = key === undefined ? { file: entry.entry.file } : { file: entry.entry.file, key };
  const label = (held: HeldItem, listed: string | undefined): string =>
    [
      entry.entry.module,
      escapeControl(fileLabel(held.file)),
      held.key === undefined ? WHOLE_FILE_LABEL : (listed ?? held.key),
    ].join(" ");
  const named = label(item, listedKey);
  const current = record.held ?? [];
  if (holding) {
    const added = addHeld(current, item);
    if (added.outcome === "already") {
      return { code: 0, stdout: `Already held: ${named}.\n`, stderr: "" };
    }
    if (added.outcome === "covered") {
      const whole = label({ file: item.file }, undefined);
      return { code: 0, stdout: `Already held: ${whole}.\n`, stderr: "" };
    }
    const saved = saveHeld(input, record, added.held, deps);
    // A key nothing sets is held too, with a note, so a typo shows.
    const local = snapshot.localFiles.get(
      resolvedLocal(entry.entry, snapshot.os, snapshot.home),
    );
    const unset =
      key !== undefined &&
      target.value.layerSets !== true &&
      !setsKey(
        entry.entry.merge,
        local?.kind === "file" ? local.bytes : undefined,
        key,
      );
    return (
      saved ?? {
        code: 0,
        stdout: unset
          ? `Held ${named} on this machine; ${NOTHING_SETS_IT}\n`
          : `Held ${named} on this machine.\n`,
        stderr: "",
      }
    );
  }
  const removed = removeHeld(current, item);
  if (removed.outcome === "absent") {
    return { code: 0, stdout: `Not held: ${named}.\n`, stderr: "" };
  }
  const saved = saveHeld(input, record, removed.held, deps);
  return (
    saved ?? { code: 0, stdout: `No longer held: ${named}.\n`, stderr: "" }
  );
}

/** Write the record with its new hold list; a failed write is exit 1. */
function saveHeld(
  input: SettingListInput,
  record: MachineRecord,
  held: readonly HeldItem[],
  deps: SettingHoldDeps,
): Result | undefined {
  try {
    deps.writeRecord(input.layers.location, { ...record, held });
    return undefined;
  } catch (error) {
    if (error instanceof Error) {
      return failure(
        `ERROR: could not save the hold list in ${escapeControl(input.layers.location.recordFile)}; nothing was changed.`,
      );
    }
    throw error;
  }
}

const REVERT_QUESTION = "Revert it? [y/N] ";
const NOTHING_REVERTED = "Nothing reverted.";
const REVERT_NEEDS_TERMINAL = "ERROR: setting revert needs a terminal or --yes.";
const VALUE_ARROW = " -> ";

/** What `mksync setting revert` runs outside the core; tests pass stubs. */
export type SettingRevertDeps = Pick<SettingMoveDeps, "terminal" | "ask" | "now">;

/**
 * `mksync setting revert <file> [<key>]` (contract "mksync setting revert"):
 * plan the import for that one file as `pull --force <path>` would, keep only
 * the named key of it, then print the preview and ask (or not, under
 * `--dry-run` or `--yes`) before writing the local file and its `.bak`.
 * Writes no repo file and no record, and runs no git command.
 */
export async function runSettingRevert(
  command: SettingRevertCommand,
  input: SettingListInput,
  deps: SettingRevertDeps = SETTING_MOVE_DEPS,
): Promise<Result> {
  const read = await buildSnapshot(
    input.repoRoot,
    input.config,
    input.os,
    input.home,
    READ_COMMAND,
    process.cwd(),
    process.env,
    input.layers,
  );
  const selected = selectEntries(
    read.config,
    scopeFor(read),
    new Set(read.repoFiles.keys()),
  );
  if (!selected.ok) {
    return failure(selected.error.message, selected.error.code);
  }
  const target = settingTarget(
    read,
    selected.value,
    command.file,
    command.key,
    "reverted",
    true,
  );
  if (!target.ok) {
    return failure(target.error.line, target.error.code);
  }
  const { entry, key, listedKey } = target.value;
  const label = [
    entry.entry.module,
    escapeControl(fileLabel(key === undefined ? command.file : entry.entry.file)),
    key === undefined ? WHOLE_FILE_LABEL : (listedKey ?? key),
  ].join(" ");
  const held = input.layers.record?.held ?? [];
  if (
    holdsWholeFile(held, entry.entry.file) ||
    (key !== undefined && holdsItem(held, { file: entry.entry.file, key }))
  ) {
    return failure(
      `ERROR: ${label} is on hold here; run mksync setting unhold first.`,
    );
  }

  // The import of this one file, as `mksync pull --force <path>` plans it,
  // named by its local path: `--only` resolves that to the entry whatever
  // layer holds it, where a private layer's repo path is refused.
  const localPath = resolvedLocal(entry.entry, input.os, input.home);
  const snapshot = await buildSnapshot(
    input.repoRoot,
    input.config,
    input.os,
    input.home,
    { ...READ_COMMAND, check: false, force: true, only: [localPath] },
    process.cwd(),
    process.env,
    input.layers,
  );
  const plan = planImport(snapshot, []);
  if (plan.code !== 0) {
    return { code: plan.code, stdout: writeLines(plan.lines), stderr: "" };
  }
  const local = snapshot.localFiles.get(localPath);
  const localBytes = local?.kind === "file" ? local.bytes : undefined;
  const outcome = revertedPlan(
    plan,
    localPath,
    entry.entry.merge,
    key,
    localBytes,
  );
  if (outcome.kind === "already") {
    return { code: 0, stdout: `Already the repo's: ${label}.\n`, stderr: "" };
  }
  if (outcome.kind === "unreadable") {
    return failure(`ERROR: can't read ${escapeControl(localPath)} as ${entry.entry.merge}.`);
  }
  const written = outcome.plan.steps
    .flatMap(({ actions }) => actions)
    .find(({ action }) => action.kind === "writeLocal")?.action;
  const first =
    key === undefined
      ? `Revert ${label}`
      : `Revert ${label}: ${revertCell(entry.entry.merge, localBytes, key, snapshot.values)}${VALUE_ARROW}${revertCell(
          entry.entry.merge,
          written?.kind === "writeLocal" ? written.bytes : undefined,
          key,
          snapshot.values,
        )}`;
  const preview = writeLines([first, statusLine(outcome.line)]);
  if (command.dryRun) {
    return { code: 0, stdout: `${preview}${DRY_RUN_LINE}\n`, stderr: "" };
  }
  let shown = preview;
  if (!command.yes) {
    if (!deps.terminal()) {
      return failure(REVERT_NEEDS_TERMINAL, USAGE_CODE);
    }
    const answer = await deps.ask(`${preview}${REVERT_QUESTION}`);
    if (!isYes(answer)) {
      return { code: 1, stdout: `${NOTHING_REVERTED}\n`, stderr: "" };
    }
    shown = "";
  }
  const context: RunContext = {
    repoRoot: input.repoRoot,
    os: input.os,
    stateFolder: input.state,
    location: input.layers.location,
    env: snapshot.env,
    now: deps.now,
    pid: process.pid,
  };
  const run = runPlan(outcome.plan, context);
  if (run.refused !== undefined) {
    return { ...failure(run.refused), stdout: shown };
  }
  if (run.failed.size > 0) {
    const errors = renderRun(outcome.plan, run).lines.filter((line) =>
      line.startsWith("ERROR"),
    );
    return { ...failure(errors.join("\n")), stdout: shown };
  }
  const backup = outcome.backup
    ? ` (backup saved as ${escapeControl(basename(localPath))}.bak)`
    : "";
  return {
    code: 0,
    stdout: `${shown}REVERTED ${label}${backup}\n`,
    stderr: "",
  };
}
