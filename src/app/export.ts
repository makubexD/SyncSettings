import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SymlinkRefusal } from "../adapters/atomic.ts";
import { backupStateFile, runPlan } from "../adapters/fs.ts";
import type { RunContext } from "../adapters/fs.ts";
import { previewDiff, readOrigin, readTrackedPaths } from "../adapters/git.ts";
import type { PreviewDiff } from "../adapters/git.ts";
import { runLeakScan } from "../adapters/leakscan.ts";
import { LEAK_SCAN_WORKFLOW, leakScanState } from "../adapters/starter.ts";
import pkg from "../../package.json" with { type: "json" };
import type { DiffLine } from "../core/plan/diff.ts";
import type { ValueGap } from "../core/plan/export.ts";
import type { LeakScanResult } from "../adapters/leakscan.ts";
import { previewWorkingTree } from "../adapters/snapshot.ts";
import { suggestions } from "../adapters/suggest.ts";
import {
  firstBackupFiles,
  readBackupSides,
  readStore,
  writeFirstBackup,
  writeStoreProfile,
} from "../adapters/store.ts";
import type { BackupSides, FirstBackupFile } from "../adapters/store.ts";
import { readVisibility } from "../adapters/visibility.ts";
import { askNewSettings } from "../cli/ask.ts";
import type { RunCommand } from "../cli/parse.ts";
import { trimAnswer } from "../core/answer.ts";
import type { ConfigV2, Os, SanitizeRule } from "../core/config/types.ts";
import { guard, PROFILES_FOLDER } from "../core/guard.ts";
import type { GuardDecision, Visibility } from "../core/guard.ts";
import type { LayerName } from "../core/layers/select.ts";
import { firstBackupWrites, planFirstBackup } from "../core/machine/backup.ts";
import type {
  BackupQuestion,
  BackupSide,
  FirstBackupWrites,
  LocalBackup,
  RepoBackup,
} from "../core/machine/backup.ts";
import {
  changeLines,
  changeMoveSources,
  compactJson,
  fileLabel,
} from "../core/plan/changes.ts";
import type { MoveSource } from "../core/plan/changes.ts";
import { KNOWN_VALUE_HINT, knownValueLine } from "../core/plan/commit.ts";
import { exportMissingRules, planExport } from "../core/plan/export.ts";
import {
  changeLineNumbers,
  groupBlock,
  NOTE_LINE_BREAK,
  groupedBlock,
  OS_TITLES,
  withoutNewSettings,
} from "../core/plan/groups.ts";
import type { KeptNumbers } from "../core/plan/groups.ts";
import {
  applyMove,
  keepInProfile,
  keptInProfileLines,
  narrowToProfile,
  keepSharedRemovals,
  sharedRemovalId,
  sharedRemovals,
} from "../core/plan/move.ts";
import {
  MATCHES_HEAD,
  NOTHING_WRITTEN,
  planPreview,
} from "../core/plan/preview.ts";
import type { PreviewPlan } from "../core/plan/preview.ts";
import {
  answersOf,
  newSettingAsks,
  newSettingChoices,
  settingGroups,
  settingKey,
  storeDestination,
  suggestionAnswers,
} from "../core/plan/newsettings.ts";
import type { NewSettingChoice, SettingAsk } from "../core/plan/newsettings.ts";
import {
  profileValueHits,
  reachedGroup,
  refusedLines,
} from "../core/plan/profilevalues.ts";
import { referenceHits, referenceRefusedLines } from "../core/plan/refcheck.ts";
import { renderRun } from "../core/plan/run.ts";
import type {
  ChangeLine,
  MachineChanges,
  NewSettingLine,
  Plan,
  RepoFiles,
  RunPlan,
  Snapshot,
} from "../core/plan/types.ts";
import { formatLine } from "../core/status.ts";
import {
  ASK_HEADER,
  holdsPlaceholder,
  missingValueLine,
  valueQuestion,
} from "../core/values/hydrate.ts";
import type { Values } from "../core/values/sanitize.ts";
import type { SetupIo } from "../wizard/setup.ts";
import { setupTerminal, writeLines } from "./terminal.ts";
import type { SetupTerminal } from "./terminal.ts";

export { setupTerminal, writeLines };
export type { SetupTerminal };
import { askMoves, askRemovals } from "./push.ts";
import type { MoveSession, RemovalQuestion } from "./push.ts";
import { buildRun, endRun, startRun } from "./run.ts";
import type { BuiltRun, RunEnvironment } from "./run.ts";
import type { ImportValueAsk, SuggestSources } from "./import.ts";

/** What a diff found, so pull and push don't parse it from the text. */
export interface DiffReport {
  readonly labels: readonly DiffLine[];
  /** The files the diff left out because a placeholder has no value. */
  readonly skipped: readonly ValueGap[];
  /** The conflict block lines of the `BOTH` labels, when they were asked for. */
  readonly conflictLines: readonly string[];
  /** Each `?` label's changed line count, summed over its files (contract
   * "Front door", no sync point, interactive). */
  readonly lineCounts?: ReadonlyMap<string, number>;
  /** Each label's local path, as `mksync diff` names the file (contract
   * "`mksync diff` for people"); a label missing here prints its repo path. */
  readonly locals?: ReadonlyMap<string, string>;
}

/** What the front prints and the code it exits with. */
export interface Result {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  /** The up-to-date pull ran and the caller must stop here. */
  readonly stopped?: boolean;
  /** Set by a diff that ran to its end. */
  readonly diff?: DiffReport;
  /** The repo paths an export wrote or removed. */
  readonly repoPaths?: readonly string[];
  /** The profile and machine layer files an export saved in this machine's
   * state folder, which no push sends. */
  readonly keptHere?: number;
  /** Set by the import check: the local paths an import would replace. */
  readonly replaced?: readonly string[];
}

/** A failed command: `message` on stderr, exit `code`. */
export function failure(message: string, code = 1): Result {
  return { code, stdout: "", stderr: `${message}\n` };
}

/** Print a plan that writes nothing: the import check and the export preview. */
export function renderStatic(plan: Plan): Result {
  return { code: plan.code, stdout: writeLines(plan.lines), stderr: "" };
}

/** The temp folder prefix `previewTail` makes, removed again on every path. */
const PREVIEW_TAIL_PREFIX = "mksync-preview-tail-";

/** The repo path of the sync config, which the preview scans like a dotfile. */
const PREVIEW_CONFIG_FILE = "sync-config.json";

/** The folder the preview scans: every exported file lives under it. */
const PREVIEW_DOTFILES = "dotfiles";

/** Contract "Export preview": the scan line a clean scan prints. */
const LEAK_CLEAN = "  Leak scan: clean.";

/** Contract "Export preview": a hit leaves the diff out, so the leaked text
 * stays off the screen. */
const LEAK_HIT_WARNING =
  "  WARNING: the leak scan found the lines above. Fix them before committing.";

/** Contract "Export preview": a scan that could not run stops the preview. */
const LEAK_CANNOT_RUN =
  "ERROR: leak scan could not run; nothing was committed.";

/** Contract "Export preview": a failed comparison stops the preview. */
const DIFF_FAILED = "ERROR: git diff failed.";

/** The scan and the diff `previewTail` runs, as the app wires them; a test
 * passes stubs so it needs neither git nor bash. */
export interface PreviewTailDeps {
  readonly scan: (
    repoRoot: string,
    paths: readonly string[],
  ) => Promise<LeakScanResult>;
  readonly diff: (
    repoRoot: string,
    files: RepoFiles,
  ) => Promise<PreviewDiff | undefined>;
}

const PREVIEW_TAIL_DEPS: PreviewTailDeps = {
  scan: runLeakScan,
  diff: previewDiff,
};

/** Text split into lines, the trailing newline's empty piece dropped. */
function textLines(text: string): readonly string[] {
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/** Where the scan, stat and diff go: before MATCHES_HEAD when the preview
 * printed it, else before NOTHING_WRITTEN, as bash does. `-1` when neither is
 * there, which appends. */
function insertionPoint(lines: readonly string[]): number {
  const matches = lines.indexOf(MATCHES_HEAD);
  return matches === -1 ? lines.indexOf(NOTHING_WRITTEN) : matches;
}

/** The preview's lines with `inserted` before its insertion point. */
function withInserted(
  lines: readonly string[],
  inserted: readonly string[],
): readonly string[] {
  const index = insertionPoint(lines);
  if (index === -1) {
    return [...lines, ...inserted];
  }
  return [...lines.slice(0, index), ...inserted, ...lines.slice(index)];
}

/** The lines before the insertion point: all a failed scan or diff prints. */
function beforeInsertion(lines: readonly string[]): readonly string[] {
  const index = insertionPoint(lines);
  return index === -1 ? [...lines] : lines.slice(0, index);
}

/**
 * Write the tree's repo files under `tmp`, the way the temp clone holds them:
 * `dotfiles/` and `sync-config.json`, the two paths the preview compares and
 * scans. Gives back the scan's paths, each only when something was written
 * there, so the scan never reads the real repo.
 */
export async function writePreviewTree(
  tmp: string,
  tree: RepoFiles,
): Promise<readonly string[]> {
  const dotfiles = join(tmp, PREVIEW_DOTFILES);
  await mkdir(dotfiles, { recursive: true });
  const config = join(tmp, PREVIEW_CONFIG_FILE);
  let configWritten = false;
  for (const [path, bytes] of tree) {
    const inDotfiles = path.startsWith(`${PREVIEW_DOTFILES}/`);
    if (path !== PREVIEW_CONFIG_FILE && !inDotfiles) {
      continue;
    }
    const target = join(tmp, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
    if (path === PREVIEW_CONFIG_FILE) {
      configWritten = true;
    }
  }
  return configWritten ? [dotfiles, config] : [dotfiles];
}

/**
 * Contract "Export preview": the tail a preview prints before its end, from
 * the repo tree a real export would leave. The leak scan runs first and on a
 * temp copy, so a hit keeps the leaked text off the screen and the diff never
 * runs; a clean scan is followed by git's stat and diff of `tree`. The temp
 * folder is removed on every path.
 */
export async function previewTail(
  repoRoot: string,
  preview: PreviewPlan,
  deps: PreviewTailDeps = PREVIEW_TAIL_DEPS,
): Promise<Result> {
  const tree = preview.tree;
  if (tree === undefined) {
    return renderStatic(preview);
  }
  const tmp = await mkdtemp(join(tmpdir(), PREVIEW_TAIL_PREFIX));
  try {
    const paths = await writePreviewTree(tmp, tree);
    const scan = await deps.scan(repoRoot, paths);
    if (scan.kind === "could-not-run") {
      return {
        code: 1,
        stdout: writeLines(beforeInsertion(preview.lines)),
        stderr: `${LEAK_CANNOT_RUN}\n`,
      };
    }
    if (scan.kind === "hits") {
      // grep echoes each scanned path as given, so on Windows a hit starts
      // with the temp folder and a backslash; both forms are stripped.
      const hits = textLines(scan.stdout).map((line) =>
        line.replaceAll(`${tmp}/`, "").replaceAll(`${tmp}\\`, ""),
      );
      return renderStatic({
        actions: [],
        lines: withInserted(preview.lines, [...hits, LEAK_HIT_WARNING]),
        code: 1,
      });
    }
    // Contract "Export preview": after a clean scan, a known value in a file
    // the preview would change stops it as a commit would, with no diff.
    const known = preview.knownValueHit;
    if (known !== undefined) {
      return {
        code: 1,
        stdout: writeLines(withInserted(preview.lines, [LEAK_CLEAN])),
        stderr: `${knownValueLine(known, "written")}\n${KNOWN_VALUE_HINT}\n`,
      };
    }
    const diff = await deps.diff(repoRoot, tree);
    if (diff === undefined) {
      return {
        code: 1,
        stdout: writeLines(beforeInsertion(preview.lines)),
        stderr: `${DIFF_FAILED}\n`,
      };
    }
    return renderStatic({
      actions: [],
      lines: withInserted(preview.lines, [
        LEAK_CLEAN,
        ...textLines(diff.stat),
        ...textLines(diff.diff),
      ]),
      code: 0,
    });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** What a child run adds to its command: the push turns the "Move a change"
 * questions on, and shares its terminal so the answers left for its PR
 * question aren't lost when the export's reader closes. */
export interface ExecuteOptions {
  /** Contract "Settings repo": the repo to run against, in place of the
   * lookup (setup's temp copy, then the folder it moved to). */
  readonly repoRoot?: string;
  readonly moves?: boolean;
  /** Push's value questions only, before its guard (`askPushValues`). */
  readonly askValues?: boolean;
  /** Pull's use of them: a question left unanswered goes on instead of
   * stopping, so the pull's guard decides (contract "Front door", pull). */
  readonly unansweredGoesOn?: boolean;
  readonly terminal?: SetupTerminal;
  /** An import's files whose overwrite drops this machine's changes, from the
   * guard's diff (contract "Import", the dropped line). */
  readonly machineChanges?: MachineChanges;
}

/** What running a plan gave back: its printed result and the run's dated
 * backup folder when a copy landed. */
export interface AppliedPlan {
  readonly result: Result;
  readonly backups: string | undefined;
}

/** The guard's decision and the visibility it read. */
export interface ExportGuard {
  readonly decision: GuardDecision;
  readonly visibility: Visibility;
}

/**
 * Decision 10: the public-repo guard's decision for an export. A private repo
 * holds and refuses nothing and needs no listing; while public, the local store
 * names the held files and `git ls-files` names the refused paths.
 * `undefined` means a public repo whose tracked files can't be listed, so the
 * guard can't check them.
 */
export async function exportGuard(
  repoRoot: string,
  state: string,
  config: ConfigV2,
): Promise<ExportGuard | undefined> {
  const origins = await readOrigin(repoRoot);
  const visibility = await readVisibility(origins, process.env);
  if (visibility === "private") {
    return { decision: { held: [], refused: [] }, visibility };
  }
  const tracked = await readTrackedPaths(repoRoot);
  if (tracked === undefined) {
    return undefined;
  }
  const store = readStore(state, repoRoot, config);
  const localRecords = store.ok ? store.value : { profiles: [] };
  // An unknown visibility fails closed: only a private repo may receive state.
  const guardVisibility = visibility === "unknown" ? "public" : visibility;
  return {
    decision: guard(guardVisibility, tracked, localRecords),
    visibility: guardVisibility,
  };
}

/** Contract "Public-repo guard (program only)": while public, a clone whose
 * tracked files can't be listed stops export: the guard fails closed. */
export const CANNOT_LIST_TRACKED =
  "ERROR: can't list the clone's files, so the public-repo guard can't check them.";

/**
 * Contract "New settings (program only)", Asking: print the block up to the
 * settings and ask each path's question through the terminal `setup` uses.
 * Settings that share a destination key are listed together, and the question
 * comes after the last of them; its answer is the answer for all of them. The
 * head comes from `tentative`, the plan with the suggestions as provisional
 * answers, since the answered plan isn't known until the questions are
 * through.
 */
async function askSettings(
  snapshot: Snapshot,
  tentative: RunPlan,
  settings: readonly NewSettingLine[],
  asks: readonly SettingAsk[],
  io: SetupIo,
  tail: readonly string[] = [],
): Promise<readonly NewSettingChoice[]> {
  const grouped = groupedBlock(
    withoutNewSettings(changeLines(tentative, snapshot), settings),
    snapshot.record,
    snapshot.os,
    "push",
    settings,
  );
  for (const line of grouped.head) {
    io.write(`${line}\n`);
  }
  const lastOfGroup = new Map<number, readonly number[]>();
  for (const group of settingGroups(settings)) {
    const last = group[group.length - 1];
    if (last !== undefined) {
      lastOfGroup.set(last, group);
    }
  }
  const choices = new Array<NewSettingChoice>(settings.length);
  for (const [index, line] of grouped.settings.entries()) {
    const group = lastOfGroup.get(index);
    if (group === undefined) {
      io.write(`${line}\n`);
      continue;
    }
    const ask = asks[index];
    if (ask === undefined) {
      throw new Error(`new setting ${index} has no question`);
    }
    // The notes on the files the group names go between its last line and
    // the question.
    const noted = [
      line,
      ...ask.notes.map((note) => `${grouped.indent}${note}`),
    ];
    const [choice] = await askNewSettings(
      io,
      {
        settings: [noted.join(NOTE_LINE_BREAK)],
        indent: grouped.indent,
        numbers: group.map((member) => grouped.firstSettingNumber + member),
      },
      ask.question,
    );
    // The question follows the group's last line, and one answer covers the
    // whole group. A terminal with no input falls back to the suggestion.
    for (const member of group) {
      choices[member] = choice ?? ask.question.suggestion;
    }
  }
  for (const line of tail) {
    io.write(`${line}\n`);
  }
  return settings.map((_, index) => {
    const choice = choices[index] ?? asks[index]?.question.suggestion;
    if (choice === undefined) {
      throw new Error(`new setting ${index} has no answer`);
    }
    return choice;
  });
}

/** Storing the item answers: the export's result, and the repo profile it
 * wrote when the store is the clone (a pointer), which the export lists and
 * counts as the first backup does. */
interface StoredDestinations {
  readonly result: Result;
  readonly profilePath?: string;
}

/**
 * Contract "New settings (program only)", The answer is stored: an array
 * item's answer also goes into the profile's `destinations`, with its dated
 * backup before the write, at the run's store (contract "Where records are
 * kept"). A new key's answer isn't stored, since the key now has a layer. The
 * write prints no status line, except into the clone: then the export lists
 * the profile it wrote, as the first backup does.
 */
function storeItemDestinations(
  snapshot: Snapshot,
  context: RunContext,
  settings: readonly NewSettingLine[],
  choices: readonly NewSettingChoice[],
  applied: AppliedPlan,
): StoredDestinations {
  const profile = snapshot.profile;
  const result = applied.result;
  if (profile === undefined || result.code !== 0) {
    return { result };
  }
  let updated = profile;
  settings.forEach((setting, index) => {
    const choice = choices[index];
    if (setting.kind === "item" && choice !== undefined) {
      updated = storeDestination(
        updated,
        settingKey(setting),
        choice.layer,
        "item",
      );
    }
  });
  if (updated === profile) {
    return { result };
  }
  const profilePath = `${PROFILES_FOLDER}/${profile.name}.json`;
  const backup = backupStateFile(
    join(context.location.profilesFolder, `${profile.name}.json`),
    profilePath,
    context,
    applied.backups,
  );
  try {
    writeStoreProfile(context.location, updated);
  } catch (error) {
    if (error instanceof SymlinkRefusal) {
      return {
        result: {
          ...result,
          code: 1,
          stderr: `${result.stderr}${error.message}\n`,
        },
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      result: {
        ...result,
        code: 1,
        stderr: `${result.stderr}ERROR: cannot write the profile ${profile.name}: ${message}\n`,
      },
    };
  }
  const stored =
    backup.warning === undefined
      ? result
      : { ...result, stderr: `${result.stderr}${backup.warning}\n` };
  return context.location.privateFiles
    ? { result: stored }
    : { result: stored, profilePath };
}

/**
 * Contract "Profile values (program only)": the refused lines a final export
 * plan would print after its block, or undefined when no layer text bound for
 * a shared layer holds a profile value. `lines` is the change line list the
 * block is built from.
 */
function exportRefusal(
  plan: RunPlan,
  snapshot: Snapshot,
  lines: readonly ChangeLine[],
  settings: readonly NewSettingLine[] = [],
): readonly string[] | undefined {
  const profileName = snapshot.record?.profile ?? snapshot.profile?.name;
  if (profileName === undefined) {
    return undefined;
  }
  const refused = [
    ...refusedLines(
      profileValueHits(plan, snapshot, lines),
      profileName,
      snapshot.os,
    ),
    ...referenceRefusedLines(
      referenceHits(plan, snapshot, lines, settings),
      snapshot.os,
      profileName,
    ),
  ];
  return refused.length === 0 ? undefined : refused;
}

/**
 * Print the export's grouped block, unless it holds nothing. Returns whether it
 * printed, so the run that follows can leave it out when the block came first,
 * ahead of the first-backup questions (contract decision 2).
 */
function printBlock(
  io: SetupIo,
  lines: readonly ChangeLine[],
  snapshot: Snapshot,
  settings: readonly NewSettingLine[] = [],
  tail: readonly string[] = [],
): boolean {
  if (lines.length === 0 && settings.length === 0) {
    return false;
  }
  for (const line of [
    ...groupBlock(lines, snapshot.record, snapshot.os, "push", settings),
    ...tail,
  ]) {
    io.write(`${line}\n`);
  }
  return true;
}

/** The layer a "Move it to?" group names, in the contract's order. */
const MOVE_GROUP_LAYERS: Readonly<Record<1 | 2 | 3 | 4, LayerName>> = {
  1: "base",
  2: "os",
  3: "profile",
  4: "machine",
};

/** The group a change line's layer is in: 1 all machines, 2 this OS, 3 the
 * profile, 4 this machine. */
function moveGroupOf(layer: LayerName): 1 | 2 | 3 | 4 {
  switch (layer) {
    case "base":
      return 1;
    case "os":
      return 2;
    case "profile":
      return 3;
    case "machine":
      return 4;
    default: {
      const unhandled: never = layer;
      throw new Error(`unhandled layer: ${String(unhandled)}`);
    }
  }
}

/** The block's change lines for `plan`, with the answered new settings dropped
 * (they print under `New settings`), each line's index in `changeLines`, which
 * `applyMove` takes, and each line's identity, which a move keeps. */
interface ShownChanges {
  readonly lines: readonly ChangeLine[];
  readonly indexes: readonly number[];
  readonly identities: readonly (string | undefined)[];
}

/**
 * What a change stays through a move (contract "Move a change": its number is
 * kept): the entry, the file the line names, the kind of change, its key path
 * and its array item. The layer, the change kind and the value text are left
 * out, since a move changes them.
 * shortcut: an `import` side file's name holds its layer, so a side file moved
 * to another layer counts as a new change and takes the next free number.
 */
function changeIdentity(line: ChangeLine, source: MoveSource): string {
  return [
    source.entry.entry.file,
    line.file,
    source.kind,
    JSON.stringify(source.keyPath),
    source.item === undefined ? "" : compactJson(source.item),
  ].join("\u0000");
}

function shownChanges(
  plan: RunPlan,
  snapshot: Snapshot,
  settings: readonly NewSettingLine[],
): ShownChanges {
  const all = changeLines(plan, snapshot);
  const sources = changeMoveSources(plan, snapshot);
  const lines = withoutNewSettings(all, settings);
  const indexes = lines.map((line) => all.indexOf(line));
  const identities = indexes.map((index) => {
    const line = all[index];
    const source = sources[index];
    return line === undefined || source === undefined
      ? undefined
      : changeIdentity(line, source);
  });
  return { lines, indexes, identities };
}

/** The numbers `first` gave each identity, the first line winning a shared
 * one. */
function numbersByIdentity(
  first: ShownChanges,
  record: { readonly name: string; readonly profile: string },
  os: Os,
): ReadonlyMap<string, number> {
  const numbers = changeLineNumbers(first.lines, record, os);
  const byIdentity = new Map<string, number>();
  first.identities.forEach((identity, at) => {
    const number = numbers[at];
    if (
      identity !== undefined &&
      number !== undefined &&
      number > 0 &&
      !byIdentity.has(identity)
    ) {
      byIdentity.set(identity, number);
    }
  });
  return byIdentity;
}

/** The kept number of each of `shown`'s lines, parallel to its lines. */
function keptNumbers(
  shown: ShownChanges,
  byIdentity: ReadonlyMap<string, number>,
): KeptNumbers {
  return shown.identities.map((identity) =>
    identity === undefined ? undefined : byIdentity.get(identity),
  );
}

/** One shown change the block numbers `number`: its layer and the index
 * `applyMove` takes. */
interface NumberedChange {
  readonly layer: LayerName;
  readonly index: number;
}

/** The shown change the block numbers `number` (the number the user types,
 * not the input index), or undefined when it prints none. */
function changeForNumber(
  shown: ShownChanges,
  record: { readonly name: string; readonly profile: string },
  os: Os,
  number: number,
  kept: KeptNumbers,
): NumberedChange | undefined {
  const at = changeLineNumbers(shown.lines, record, os, kept).indexOf(number);
  const line = at === -1 ? undefined : shown.lines[at];
  const index = at === -1 ? undefined : shown.indexes[at];
  if (line === undefined || index === undefined || index < 0) {
    return undefined;
  }
  return { layer: line.layer, index };
}

/** The plan the "Move a change" questions left, with the shared removals to
 * ask under their kept numbers, or the move's error. */
type MoveRun =
  | {
      readonly ok: true;
      readonly plan: RunPlan;
      readonly removals: readonly RemovalQuestion[];
    }
  | { readonly ok: false; readonly error: string };

/**
 * Contract "Move a change": ask "Move a change?" over the plan's block, from
 * the terminal the export asks its other questions on. The caller has already
 * printed the block. A move replaces the plan and prints the block again; an
 * empty answer or the end of the input goes on, and a move's error ends the
 * export.
 */
async function askMoveQuestions(
  plan: RunPlan,
  snapshot: Snapshot,
  settings: readonly NewSettingLine[],
  io: SetupIo,
): Promise<MoveRun> {
  const record = snapshot.record;
  if (record === undefined) {
    return { ok: true, plan, removals: [] };
  }
  let current = plan;
  const shown = (): ShownChanges => shownChanges(current, snapshot, settings);
  const first = shown();
  if (first.lines.length === 0) {
    return { ok: true, plan, removals: [] };
  }
  // Contract "Move a change": a change's number is set by the block's first
  // print and kept through every move.
  const byIdentity = numbersByIdentity(first, record, snapshot.os);
  const kept = (): KeptNumbers => keptNumbers(shown(), byIdentity);
  const session: MoveSession = {
    get lineCount() {
      const now = shown();
      return Math.max(
        0,
        ...changeLineNumbers(now.lines, record, snapshot.os, kept()),
      );
    },
    groupOf: (number) => {
      const change = changeForNumber(
        shown(),
        record,
        snapshot.os,
        number,
        kept(),
      );
      if (change === undefined) {
        throw new Error(`no change on line ${number}`);
      }
      return moveGroupOf(change.layer);
    },
    targets: `1) all machines  2) ${OS_TITLES[snapshot.os]} machines  3) profile ${record.profile}  4) this machine`,
    move: (number, group) => {
      const change = changeForNumber(
        shown(),
        record,
        snapshot.os,
        number,
        kept(),
      );
      if (change === undefined) {
        return { ok: false, error: `no change on line ${number}` };
      }
      const moved = applyMove(
        current,
        snapshot,
        change.index + 1,
        MOVE_GROUP_LAYERS[group],
      );
      if (!moved.ok) {
        return moved;
      }
      current = moved.value;
      return {
        ok: true,
        value: writeLines(
          groupBlock(
            shown().lines,
            record,
            snapshot.os,
            "push",
            settings,
            [],
            kept(),
          ),
        ),
      };
    },
  };
  const result = await askMoves(
    session,
    () => io.readLine(),
    (text) => io.write(text),
  );
  return result.ok
    ? {
        ok: true,
        plan: current,
        removals: removalQuestions(current, snapshot, settings, kept()),
      }
    : { ok: false, error: result.error };
}

/**
 * Contract "Move a change": the work profile's shared removals in `plan`, in
 * number order, each under the number the block prints for it; `kept` holds
 * the numbers a move loop kept, parallel to the shown lines.
 */
function removalQuestions(
  plan: RunPlan,
  snapshot: Snapshot,
  settings: readonly NewSettingLine[],
  kept?: KeptNumbers,
): readonly RemovalQuestion[] {
  const removals = sharedRemovals(plan, snapshot, settings);
  if (removals.length === 0) {
    return [];
  }
  const numbers = changeLineNumbers(
    withoutNewSettings(changeLines(plan, snapshot), settings),
    snapshot.record,
    snapshot.os,
    kept,
  );
  return removals
    .flatMap((removal) => {
      const number = numbers[removal.at];
      // Every removal is a change line, so it has a number.
      return number === undefined
        ? []
        : [
            {
              number,
              path: removal.path,
              group: reachedGroup(removal.layer, snapshot.os),
              whole: removal.source.kind === "whole",
              id: sharedRemovalId(removal),
            },
          ];
    })
    .sort((left, right) => left.number - right.number);
}

/** The plan after the shared-removal questions, and whether the block is on
 * the terminal now; or the stop's result. */
type RemovalRun =
  | {
      readonly ok: true;
      readonly plan: RunPlan;
      readonly blockPrinted: boolean;
    }
  | { readonly ok: false; readonly result: Result };

/**
 * Contract "Move a change": ask the shared removals after the "Move a change"
 * questions, or under `--yes` answer no to each, and keep the ones answered no
 * for the profile with a `mksync:remove` marker. A whole file's no stops, with
 * `before` (the block, when the terminal doesn't have it yet) ahead of the stop
 * lines. Under `--yes`, `before` is printed ahead of the `Removed for profile`
 * lines, so the block comes first.
 */
async function resolveRemovals(
  plan: RunPlan,
  snapshot: Snapshot,
  settings: readonly NewSettingLine[],
  removals: readonly RemovalQuestion[],
  io: SetupIo,
  yes: boolean,
  before: readonly string[] = [],
): Promise<RemovalRun> {
  const profile = snapshot.record?.profile;
  if (removals.length === 0 || profile === undefined) {
    return { ok: true, plan, blockPrinted: false };
  }
  const printsBlock =
    yes && before.length > 0 && !removals.some((removal) => removal.whole);
  if (printsBlock) {
    for (const line of before) {
      io.write(`${line}\n`);
    }
  }
  const asked = await askRemovals(
    removals,
    () => io.readLine(),
    (text) => io.write(text),
    { profile, yes },
  );
  if (!asked.ok) {
    return {
      ok: false,
      result: {
        code: 1,
        stdout: writeLines([...before, ...asked.error.split("\n")]),
        stderr: "",
      },
    };
  }
  if (asked.value.length === 0) {
    return { ok: true, plan, blockPrinted: printsBlock };
  }
  const kept = keepSharedRemovals(
    plan,
    snapshot,
    settings,
    new Set(asked.value.map((removal) => removal.id)),
  );
  if (!kept.ok) {
    return {
      ok: false,
      result: { code: 1, stdout: "", stderr: `${kept.error}\n` },
    };
  }
  return { ok: true, plan: kept.value, blockPrinted: printsBlock };
}

/**
 * Run an export plan and print its grouped block before its status lines. The
 * answered new settings are listed under `New settings` and never repeated in
 * their layer's group. A profile value bound for a shared layer stops the run
 * before anything is written, with the refused lines after the block. With
 * `blockPrinted`, the caller already printed the block, ahead of the
 * first-backup questions. `notes` print before the status lines.
 */
function runExportPlan(
  plan: RunPlan,
  snapshot: Snapshot,
  context: RunContext,
  settings: readonly NewSettingLine[] = [],
  choices: readonly NewSettingChoice[] = [],
  backup?: FirstBackupRun,
  answers?: ReadonlyMap<string, BackupSide>,
  blockPrinted = false,
  notes: readonly string[] = [],
  tail: readonly string[] = [],
  insidePush = false,
): ExportRun {
  const lines = withoutNewSettings(changeLines(plan, snapshot), settings);
  const refused = exportRefusal(plan, snapshot, lines, settings);
  if (refused !== undefined) {
    const block =
      blockPrinted || (lines.length === 0 && settings.length === 0)
        ? []
        : [
            ...groupBlock(
              lines,
              snapshot.record,
              snapshot.os,
              "push",
              settings,
            ),
            ...tail,
          ];
    return {
      result: {
        code: 1,
        stdout: writeLines(block) + writeLines(refused),
        stderr: "",
      },
      prepared: undefined,
      backups: undefined,
    };
  }
  const applied = applyExportPlan(
    plan,
    snapshot,
    context,
    settings,
    choices,
    backup,
    answers,
    notes,
    insidePush,
  );
  if (blockPrinted || (lines.length === 0 && settings.length === 0)) {
    return applied;
  }
  return {
    ...applied,
    result: {
      ...applied.result,
      stdout:
        writeLines([
          ...groupBlock(lines, snapshot.record, snapshot.os, "push", settings),
          ...tail,
        ]) + applied.result.stdout,
    },
  };
}

/** What a first backup needs at export time: both sides and whether to ask. */
export interface FirstBackupRun {
  readonly stateFolder: string;
  readonly repoRoot: string;
  readonly config: ConfigV2;
  readonly local: LocalBackup;
  readonly repo: RepoBackup;
  readonly yes: boolean;
}

/** The first backup's writes and the files whose status lines it prints. */
interface FirstBackupPrepared {
  readonly files: readonly FirstBackupFile[];
  readonly writes: FirstBackupWrites;
}

/** An export run and the first backup it planned after its own writes. */
interface ExportRun {
  readonly result: Result;
  readonly prepared: FirstBackupPrepared | undefined;
  readonly backups: string | undefined;
}

/** Contract "The first backup": the question with both sides shown, one space
 * after it and no newline. */
const KEEP_WHICH = "Keep which? 1) the repo's  2) this machine's [1] ";

const BACKUP_PICK_ONE = "Pick 1 to 2.\n";

const REPO_SIDE = "repo";

const MACHINE_SIDE = "machine";

/**
 * Contract "The first backup": ask each differing value or destination in key
 * order, showing the repo's side first. Answers are read as `setup` reads them:
 * an empty answer or end of input keeps the first choice (the repo's), a bad
 * answer prints `Pick 1 to 2.` and asks again.
 */
async function askBackupQuestions(
  io: SetupIo,
  questions: readonly BackupQuestion[],
): Promise<ReadonlyMap<string, BackupSide>> {
  const answers = new Map<string, BackupSide>();
  for (const question of questions) {
    io.write(`${question.key} differs on profile ${question.profile}:\n`);
    io.write(`  repo:         ${question.repo}\n`);
    io.write(`  this machine: ${question.machine}\n`);
    for (;;) {
      io.write(KEEP_WHICH);
      const answer = (await io.readLine())?.trim() ?? "";
      if (answer === "" || answer === "1") {
        answers.set(`${question.kind}:${question.key}`, REPO_SIDE);
        break;
      }
      if (answer === "2") {
        answers.set(`${question.kind}:${question.key}`, MACHINE_SIDE);
        break;
      }
      io.write(BACKUP_PICK_ONE);
    }
  }
  return answers;
}

/** Ask the first backup's questions from the sides read before the export.
 * The backup's files are planned later, from what the export writes. */
async function askFirstBackup(
  run: FirstBackupRun,
  io: SetupIo,
): Promise<ReadonlyMap<string, BackupSide>> {
  const plan = planFirstBackup(run.local, run.repo);
  return run.yes
    ? new Map<string, BackupSide>()
    : await askBackupQuestions(io, plan.questions);
}

/** A file the export wrote (or will write) that gets a status line and a count. */
interface WrittenFile {
  readonly path: string;
  readonly status: "ADDED" | "MODIFIED";
}

/**
 * Contract "The first backup": the backup's status lines come after the
 * entries and count towards the export's total, so they are planned into the
 * run. The backup's own actions are empty: the files are written after the
 * export, by `finishFirstBackup`. A layer file the export wrote to the store
 * already has its status line from that write; the backup copies it to the
 * repo without printing its path twice. The profile a pointer export writes
 * into the clone joins them the same way (contract "The answer is stored").
 */
function withWrittenFiles(
  plan: RunPlan,
  files: readonly WrittenFile[],
): RunPlan {
  if (files.length === 0) {
    return plan;
  }
  const lines = [...plan.lines];
  const steps = [...plan.steps];
  const labelled = new Set(steps.map((step) => step.label));
  for (const file of files) {
    if (labelled.has(file.path)) {
      continue;
    }
    lines.push(formatLine(file.status, file.path));
    steps.push({
      label: file.path,
      line: lines.length - 1,
      counted: true,
      actions: [],
    });
  }
  return { ...plan, lines, steps };
}

/**
 * Write the first backup into the repo, then make the record the pointer. A
 * failed write leaves `machine.json` as it was and exits 1 with the contract's
 * line. A refused or failed export writes nothing.
 */
function finishFirstBackup(
  run: FirstBackupRun | undefined,
  prepared: FirstBackupPrepared | undefined,
  result: Result,
): Result {
  if (run === undefined || prepared === undefined || result.code !== 0) {
    return result;
  }
  const written = writeFirstBackup(
    run.stateFolder,
    run.repoRoot,
    run.local.record.name,
    prepared.files,
  );
  if (written.ok) {
    return result;
  }
  return {
    ...result,
    code: 1,
    stderr: `${result.stderr}${written.error.message}\n`,
  };
}

/** The repo paths a plan's steps write or remove. */
function touchedRepoPaths(plan: RunPlan): readonly string[] {
  return plan.steps.flatMap(({ actions }) =>
    actions.flatMap(({ action }) =>
      action.kind === "writeRepo" || action.kind === "removeRepo"
        ? [action.path]
        : [],
    ),
  );
}

/**
 * Contract "The first backup": run the export's steps, store the item answers
 * in the profile, then read both sides again. The export has just written the
 * layer files and destinations the backup must carry, so its files are
 * planned from that read, and its status lines and count come from them.
 * Nothing is written for the backup here; `finishFirstBackup` writes it.
 */
function applyExportPlan(
  plan: RunPlan,
  snapshot: Snapshot,
  context: RunContext,
  settings: readonly NewSettingLine[],
  choices: readonly NewSettingChoice[],
  backup: FirstBackupRun | undefined,
  answers: ReadonlyMap<string, BackupSide> | undefined,
  notes: readonly string[] = [],
  insidePush = false,
): ExportRun {
  const outcome = runPlan(plan, context);
  // A failed write fails the export: nothing more is stored or backed up.
  const refused = outcome.refused;
  const runCode = refused === undefined ? renderRun(plan, outcome).code : 1;
  const stored = storeItemDestinations(snapshot, context, settings, choices, {
    result: { code: runCode, stdout: "", stderr: "" },
    backups: outcome.backups,
  });
  let prepared: FirstBackupPrepared | undefined;
  let code = stored.result.code;
  let stderr = refused === undefined ? stored.result.stderr : `${refused}\n`;
  if (backup !== undefined && answers !== undefined && code === 0) {
    const sides = readBackupSides(
      backup.stateFolder,
      backup.repoRoot,
      backup.config,
    );
    if (!sides.ok) {
      code = sides.error.code;
      stderr = `${stderr}${sides.error.message}\n`;
    } else if (sides.value !== undefined) {
      const writes = firstBackupWrites(
        sides.value.local,
        sides.value.repo,
        answers,
      );
      prepared = {
        files: firstBackupFiles(backup.repoRoot, writes),
        writes,
      };
    }
  }
  const written: WrittenFile[] = [
    ...(stored.profilePath === undefined
      ? []
      : [{ path: stored.profilePath, status: "MODIFIED" as const }]),
    ...(prepared?.files ?? []),
  ];
  const planned = withWrittenFiles(plan, written);
  const rendered = renderRun(planned, outcome, {
    insidePush,
    // A private repo's first backup moves the state folder's layers into the
    // repo, so they stay here only without one.
    privateLayers: context.location.privateFiles && backup === undefined,
  });
  return {
    result: {
      code,
      stdout: writeLines([...notes, ...rendered.lines]),
      stderr,
      repoPaths: touchedRepoPaths(plan),
      keptHere: rendered.keptHere,
    },
    prepared,
    backups: outcome.backups,
  };
}

/** The suggestion sources a run asks for, injected so the tests run none. */
export type SuggestValues = (rules: readonly SanitizeRule[]) => Promise<Values>;

export type AskedValues =
  | { readonly ok: true; readonly snapshot: Snapshot }
  | { readonly ok: false; readonly line: string };

/**
 * Contract "Push asks": ask for each value nothing fills, as import does, with
 * its header and one `<prompt> (<file>, …): ` line each, before the change list. The
 * answers join the snapshot's saved values, so the plan sanitizes with them
 * and saves them where inferred values go. An empty answer or end of input
 * stops at once with the missing-value line.
 */
export async function askExportValues(
  snapshot: Snapshot,
  io: SetupIo,
  yes: boolean,
  suggest: SuggestValues = suggestions,
): Promise<AskedValues> {
  // `--yes` asks nothing, so no source runs and no suggestion is taken.
  if (yes) {
    return { ok: true, snapshot };
  }
  const missing = exportMissingRules(snapshot);
  if (missing.length === 0) {
    return { ok: true, snapshot };
  }
  const suggested = await suggest(missing.map(({ rule }) => rule));
  const values: Record<string, string> = { ...snapshot.values };
  io.write(ASK_HEADER);
  for (const { rule, files } of missing) {
    const suggestion = suggested[rule.placeholder];
    io.write(valueQuestion(rule.prompt ?? "", files, suggestion));
    const raw = await io.readLine();
    const typed = trimAnswer(raw ?? "");
    // Enter takes the suggestion; end of input never does.
    const answer =
      typed === "" && raw !== undefined && suggestion !== undefined
        ? suggestion
        : typed;
    if (answer === "" || holdsPlaceholder(answer)) {
      return { ok: false, line: missingValueLine(rule.placeholder) };
    }
    values[rule.placeholder] = answer;
  }
  io.write("\n");
  return { ok: true, snapshot: { ...snapshot, values, valuesAnswered: true } };
}

/** The whole export keep's value list is read for. `diff: true` only keeps
 * the snapshot from asking the package managers for the drift report, which a
 * value list never reads (contract "Package drift"). */
const SETUP_EXPORT: RunCommand = {
  kind: "run",
  command: "export",
  force: false,
  preview: false,
  check: false,
  resetValues: false,
  yes: false,
  only: [],
  diff: true,
};

/**
 * Contract "mksync setup", Values before the summary: the value questions
 * keep's export would ask on `env.layers` (the profile and record setup holds
 * in memory), in rule order, in the words `askExportValues` prints, each with
 * its suggestion and the source that answered. The whole export is read, not
 * only keep's paths: a path `--only` refuses falls back to the whole export,
 * and after the confirm setup asks nothing.
 */
export async function exportValueAsks(
  env: RunEnvironment,
  suggest: SuggestSources,
): Promise<readonly ImportValueAsk[]> {
  const { snapshot } = await buildRun(env, SETUP_EXPORT);
  const missing = exportMissingRules(snapshot);
  if (missing.length === 0) {
    return [];
  }
  const found = await suggest(missing.map(({ rule }) => rule));
  return missing.map(({ rule, files }) => {
    const suggestion = Object.hasOwn(found, rule.placeholder)
      ? found[rule.placeholder]
      : undefined;
    return {
      placeholder: rule.placeholder,
      text: valueQuestion(rule.prompt ?? "", files, suggestion?.value),
      ...(suggestion !== undefined ? { suggestion } : {}),
    };
  });
}

/**
 * Contract "Push asks": push asks its value questions before its diff guard,
 * so the guard and the export after it find the answers saved. `command`
 * picks no path: every value this machine syncs is asked, whatever the push
 * sends, so the commit's search knows them all. Under `--yes` nothing is
 * asked, and an unknown value stops the push before anything is exported.
 * Then every known value is saved where a full export would save it, the
 * inferred ones too. Exit 0 goes on; an empty answer, end of input, an
 * unknown value or a refused write stops with its line. With
 * `unansweredGoesOn` (pull), an empty answer or end of input saves nothing
 * and goes on, and so does a value still unknown, so the caller's own guard
 * stops as it did before the questions.
 */
export async function askPushValues(
  env: RunEnvironment,
  command: RunCommand,
  terminal: SetupTerminal,
  unansweredGoesOn = false,
): Promise<Result> {
  const { snapshot, context } = await buildRun(env, command);
  const asked = await askExportValues(
    snapshot,
    terminal.io,
    command.yes,
    (rules) => suggestions(rules, { repoRoot: context.repoRoot }),
  );
  if (!asked.ok) {
    if (!unansweredGoesOn) {
      return failure(asked.line);
    }
    // The question's line is still open; the pull's own output starts below it.
    terminal.io.write("\n");
    return { code: 0, stdout: "", stderr: "" };
  }
  const unknown = exportMissingRules(asked.snapshot)[0];
  if (unknown !== undefined && !unansweredGoesOn) {
    return failure(missingValueLine(unknown.rule.placeholder));
  }
  const prepare = planExport(asked.snapshot).prepare ?? [];
  if (prepare.length === 0) {
    return { code: 0, stdout: "", stderr: "" };
  }
  const outcome = runPlan(
    {
      prepare,
      steps: [],
      finish: [],
      lines: [],
      summary: { kind: "none" },
      code: 0,
    },
    context,
  );
  return outcome.refused === undefined
    ? { code: 0, stdout: "", stderr: "" }
    : failure(outcome.refused);
}

/** A layer's folder in a repo path: `dotfiles/<os>/`, `profiles/<name>/` or
 * `machines/<name>/`. */
const LAYER_FOLDER = /^(?:dotfiles|profiles|machines)\/[^/]+\//;

/** The config entry's `file` that a layer's repo path holds. */
export function layerEntryFile(path: string): string {
  return path.replace(LAYER_FOLDER, "");
}

/** Whether a new setting is in one of the `keep` files, whose new settings
 * end in the profile with no question (contract "No sync point, interactive",
 * `p`). */
function keptSettingTest(
  config: ConfigV2,
  keep: readonly string[],
): (setting: NewSettingLine) => boolean {
  const files = new Set(keep.map(layerEntryFile));
  return (setting) =>
    config.entries.some(
      (entry) =>
        files.has(entry.file) &&
        entry.module === setting.module &&
        fileLabel(entry.file) === setting.file,
    );
}

/** The plan with each `keep` file's changes placed in the profile, and the
 * `PROFILE` line for each; a placement's error stops the export. */
type KeptPlan =
  | {
      readonly ok: true;
      readonly plan: RunPlan;
      readonly notes: readonly string[];
      /** The lines the first block ends with: the narrowing's Kept line. */
      readonly tail?: readonly string[];
    }
  | { readonly ok: false; readonly error: string };

/**
 * `planKeptFiles`, then, with `narrow` (the push's answered new settings), a
 * work profile's narrowing (contract "Move a change"): every other change for
 * the base or OS layer moves to the profile, and `tail` holds the Kept line.
 */
function planKept(
  snapshot: Snapshot,
  answers: ReadonlyMap<string, LayerName>,
  keep: readonly string[],
  narrow?: readonly NewSettingLine[],
): KeptPlan {
  const kept = planKeptFiles(snapshot, answers, keep);
  if (!kept.ok || narrow === undefined) {
    return kept;
  }
  const narrowed = narrowToProfile(kept.plan, snapshot, narrow);
  if (!narrowed.ok) {
    return { ok: false, error: narrowed.error };
  }
  return {
    ...kept,
    plan: narrowed.value.plan,
    tail: keptInProfileLines(snapshot.record?.profile, narrowed.value.moved),
  };
}

/**
 * Contract "No sync point, interactive", `p`: plan with `answers`, then keep
 * each `keep` file's differences in the record's profile, in path order.
 * Without a `keep` file or a record the plan is `planExport`'s.
 */
function planKeptFiles(
  snapshot: Snapshot,
  answers: ReadonlyMap<string, LayerName>,
  keep: readonly string[],
): KeptPlan {
  let plan = planExport(snapshot, answers);
  const profile = snapshot.record?.profile;
  if (keep.length === 0 || profile === undefined) {
    return { ok: true, plan, notes: [] };
  }
  const notes: string[] = [];
  for (const path of keep) {
    const kept = keepInProfile(plan, snapshot, path);
    if (!kept.ok) {
      return { ok: false, error: kept.error };
    }
    plan = kept.value.plan;
    notes.push(
      formatLine(
        "PROFILE",
        path,
        `${kept.value.kept} change(s) kept in profile ${profile}; ${kept.value.added} shared setting(s) added here`,
      ),
    );
  }
  return { ok: true, plan, notes };
}

/**
 * The push side with a record: ask where each new setting goes, plan with the
 * answers, run, then store an array item's answer in the profile (contract
 * "New settings (program only)"). Without a record, or with no new setting,
 * the export is the plan as it stands.
 *
 * With `moves`, the push also asks "Move a change" after the block and the new
 * setting questions, before the profile-value rule and the guard (contract
 * "Move a change"). `shared` is the push's terminal, so the answers it leaves
 * for the PR question aren't lost when this run's reader closes.
 */
export async function executeExport(
  snapshot: Snapshot,
  command: RunCommand,
  context: RunContext,
  backup?: FirstBackupRun,
  moves = false,
  shared?: SetupTerminal,
): Promise<Result> {
  // One terminal for every question this export asks, so answers read for the
  // new settings stay available to the first backup's questions. The push
  // passes its own, so the answers left for its PR question aren't lost when a
  // reader closes.
  const terminal = shared ?? setupTerminal();
  try {
    const asked = await askExportValues(
      snapshot,
      terminal.io,
      command.yes,
      (rules) => suggestions(rules, { repoRoot: context.repoRoot }),
    );
    if (!asked.ok) {
      return { code: 1, stdout: "", stderr: `${asked.line}\n` };
    }
    snapshot = asked.snapshot;
    // Contract "No sync point, interactive", `p`: a kept file's new settings
    // end in the profile, so only the others are asked. They are planned in
    // the base first, so `keepInProfile` moves every change of the file in
    // line order and the profile layer lists its keys in that order.
    const keep = command.keep ?? [];
    const isKept = keptSettingTest(snapshot.config, keep);
    const found = planExport(snapshot).newSettings ?? [];
    const keptAnswers = new Map<string, LayerName>(
      found
        .filter(isKept)
        .map((setting) => [settingKey(setting), "base" as const]),
    );
    const settings = found.filter((setting) => !isKept(setting));
    const withKept = (
      answers: ReadonlyMap<string, LayerName>,
    ): ReadonlyMap<string, LayerName> => new Map([...keptAnswers, ...answers]);
    const question = newSettingChoices(snapshot.record, snapshot.os);
    const asks = newSettingAsks(
      settings,
      snapshot.record,
      snapshot.os,
      snapshot.config,
    );
    if (question === undefined || asks === undefined) {
      const planned = planKept(
        snapshot,
        keptAnswers,
        keep,
        moves ? settings : undefined,
      );
      if (!planned.ok) {
        return { code: 1, stdout: "", stderr: `${planned.error}\n` };
      }
      const plannedLines = withoutNewSettings(
        changeLines(planned.plan, snapshot),
        settings,
      );
      let plan = planned.plan;
      let blockPrinted = false;
      // The moves run before the profile-value rule, so a change moved to a
      // group that may hold the value is judged in its new group (contract
      // "Move a change").
      if (moves && !command.yes && snapshot.record !== undefined) {
        if (plannedLines.length > 0) {
          blockPrinted = printBlock(
            terminal.io,
            plannedLines,
            snapshot,
            [],
            planned.tail,
          );
          const loop = await askMoveQuestions(
            plan,
            snapshot,
            settings,
            terminal.io,
          );
          if (!loop.ok) {
            return { code: 1, stdout: "", stderr: `${loop.error}\n` };
          }
          const removed = await resolveRemovals(
            loop.plan,
            snapshot,
            settings,
            loop.removals,
            terminal.io,
            false,
          );
          if (!removed.ok) {
            return removed.result;
          }
          plan = removed.plan;
        }
      }
      if (moves && command.yes) {
        const removed = await resolveRemovals(
          plan,
          snapshot,
          settings,
          removalQuestions(plan, snapshot, settings),
          terminal.io,
          true,
          [
            ...groupBlock(
              plannedLines,
              snapshot.record,
              snapshot.os,
              "push",
              [],
            ),
            ...(planned.tail ?? []),
          ],
        );
        if (!removed.ok) {
          return removed.result;
        }
        plan = removed.plan;
        blockPrinted = blockPrinted || removed.blockPrinted;
      }
      // A refused export writes nothing, so its later questions are not asked;
      // the value questions above come first, since the plan needs the values.
      const lines = withoutNewSettings(changeLines(plan, snapshot), settings);
      const refused = exportRefusal(plan, snapshot, lines);
      let answers: ReadonlyMap<string, BackupSide> | undefined;
      if (refused === undefined && backup !== undefined) {
        // The block comes before the first-backup questions (decision 2).
        if (!blockPrinted) {
          blockPrinted = printBlock(
            terminal.io,
            lines,
            snapshot,
            [],
            planned.tail,
          );
        }
        answers = await askFirstBackup(backup, terminal.io);
      }
      const applied = runExportPlan(
        plan,
        snapshot,
        context,
        [],
        [],
        backup,
        answers,
        blockPrinted,
        planned.notes,
        planned.tail,
        // Only push asks the moves, so `moves` also says this runs inside it.
        moves,
      );
      return finishFirstBackup(backup, applied.prepared, applied.result);
    }

    if (command.yes) {
      const choices = asks.map((ask) => ask.question.suggestion);
      const planned = planKept(
        snapshot,
        withKept(answersOf(settings, choices)),
        keep,
        moves ? settings : undefined,
      );
      if (!planned.ok) {
        return { code: 1, stdout: "", stderr: `${planned.error}\n` };
      }
      let plan = planned.plan;
      let blockPrinted = false;
      if (moves) {
        const removed = await resolveRemovals(
          plan,
          snapshot,
          settings,
          removalQuestions(plan, snapshot, settings),
          terminal.io,
          true,
          [
            ...groupBlock(
              withoutNewSettings(changeLines(plan, snapshot), settings),
              snapshot.record,
              snapshot.os,
              "push",
              settings,
            ),
            ...(planned.tail ?? []),
          ],
        );
        if (!removed.ok) {
          return removed.result;
        }
        plan = removed.plan;
        blockPrinted = removed.blockPrinted;
      }
      const lines = withoutNewSettings(changeLines(plan, snapshot), settings);
      const refused = exportRefusal(plan, snapshot, lines, settings);
      let answers: ReadonlyMap<string, BackupSide> | undefined;
      if (refused === undefined && backup !== undefined) {
        // The block comes before the first-backup questions (decision 2).
        blockPrinted = printBlock(
          terminal.io,
          lines,
          snapshot,
          settings,
          planned.tail,
        );
        answers = await askFirstBackup(backup, terminal.io);
      }
      const applied = runExportPlan(
        plan,
        snapshot,
        context,
        settings,
        choices,
        backup,
        answers,
        blockPrinted,
        planned.notes,
        planned.tail,
        // Only push asks the moves, so `moves` also says this runs inside it.
        moves,
      );
      return finishFirstBackup(backup, applied.prepared, applied.result);
    }

    const tentative = planKept(
      snapshot,
      withKept(suggestionAnswers(settings, asks)),
      keep,
      moves ? settings : undefined,
    );
    if (!tentative.ok) {
      return { code: 1, stdout: "", stderr: `${tentative.error}\n` };
    }
    const choices = await askSettings(
      snapshot,
      tentative.plan,
      settings,
      asks,
      terminal.io,
      tentative.tail,
    );
    const planned = planKept(
      snapshot,
      withKept(answersOf(settings, choices)),
      keep,
      moves ? settings : undefined,
    );
    if (!planned.ok) {
      return { code: 1, stdout: "", stderr: `${planned.error}\n` };
    }
    let plan = planned.plan;
    // The block and the new-setting questions are already on the terminal, so
    // the moves ask next, before the profile-value rule (contract "Move a
    // change").
    if (moves && snapshot.record !== undefined) {
      const loop = await askMoveQuestions(
        plan,
        snapshot,
        settings,
        terminal.io,
      );
      if (!loop.ok) {
        return { code: 1, stdout: "", stderr: `${loop.error}\n` };
      }
      const removed = await resolveRemovals(
        loop.plan,
        snapshot,
        settings,
        loop.removals,
        terminal.io,
        false,
      );
      if (!removed.ok) {
        return removed.result;
      }
      plan = removed.plan;
    }
    // The head and the questions are already on the terminal, so only the blank
    // line that ends the last question and the refused lines follow.
    const refused = exportRefusal(
      plan,
      snapshot,
      withoutNewSettings(changeLines(plan, snapshot), settings),
      settings,
    );
    if (refused !== undefined) {
      return { code: 1, stdout: writeLines(["", ...refused]), stderr: "" };
    }
    const answers =
      backup === undefined
        ? undefined
        : await askFirstBackup(backup, terminal.io);
    const applied = applyExportPlan(
      plan,
      snapshot,
      context,
      settings,
      choices,
      backup,
      answers,
      planned.notes,
      moves,
    );
    return finishFirstBackup(backup, applied.prepared, applied.result);
  } finally {
    if (shared === undefined) {
      terminal.close();
    }
  }
}

/** Contract "Public-repo guard (program only)", Refused: two lines per path. */
function refusedText(paths: readonly string[]): string {
  return paths
    .flatMap((path) => [
      `refused: the repo is public, so ${path} can't be pushed.`,
      "It is kept on this machine and goes in with the first push after the repo is private.",
    ])
    .join("\n");
}

/** Contract "Settings repo": the line push prints when it writes this
 * mksync's leak-scan check over an older one, and preview prints first. */
export const LEAK_SCAN_UPDATED_LINE = writeLines([
  formatLine("UPDATED", LEAK_SCAN_WORKFLOW, "this mksync's leak-scan check"),
]);

/** Contract "Public-repo guard (program only)", Held: the line and the paths. */
function heldText(paths: readonly string[]): string {
  return writeLines([
    `held until the repo is private: ${paths.length} file(s)`,
    ...paths.map((path) => `  ${path}`),
  ]);
}

/** How an export's start came out: stopped with its printed result, or ready
 * to run with the guard's answer, the first backup's sides and the snapshot. */
export type ExportStart =
  | { readonly kind: "stop"; readonly result: Result }
  | {
      readonly kind: "go";
      readonly guard: ExportGuard;
      readonly backupSides: BackupSides | undefined;
      readonly built: BuiltRun;
    };

/**
 * Settle the public-repo guard and the snapshot, which run at the same time:
 * the snapshot only reads, so its work may overlap the guard's network call.
 * Both are settled before anything is written or printed, and they are judged
 * in the order the export always used: the guard's error, then its stop on
 * tracked files it can't list, its refusal (not for a preview), the first
 * backup's sides for a private repo (contract "The first backup"), and only
 * then a snapshot that failed. Neither promise is left floating.
 */
export async function settleExportStart(
  guardPending: Promise<ExportGuard | undefined>,
  builtPending: Promise<BuiltRun>,
  preview: boolean,
  readSides: () => ReturnType<typeof readBackupSides>,
): Promise<ExportStart> {
  const [guardSettled, builtSettled] = await Promise.allSettled([
    guardPending,
    builtPending,
  ]);
  if (guardSettled.status === "rejected") {
    throw guardSettled.reason;
  }
  const exportGuardResult = guardSettled.value;
  if (exportGuardResult === undefined) {
    return { kind: "stop", result: failure(CANNOT_LIST_TRACKED) };
  }
  if (!preview && exportGuardResult.decision.refused.length > 0) {
    return {
      kind: "stop",
      result: failure(refusedText(exportGuardResult.decision.refused)),
    };
  }
  let backupSides: BackupSides | undefined;
  if (exportGuardResult.visibility === "private") {
    const sides = readSides();
    if (!sides.ok) {
      return {
        kind: "stop",
        result: failure(sides.error.message, sides.error.code),
      };
    }
    backupSides = sides.value;
  }
  if (builtSettled.status === "rejected") {
    throw builtSettled.reason;
  }
  return {
    kind: "go",
    guard: exportGuardResult,
    backupSides,
    built: builtSettled.value,
  };
}

/**
 * Run `mksync export` end to end: the up-to-date and record checks, the
 * public-repo guard's refusal, the first backup's sides, then the export
 * itself.
 */
export async function runExport(
  env: RunEnvironment,
  command: RunCommand,
): Promise<Result> {
  const started = await startRun(env, command);
  if (started.kind === "stop") {
    return started.result;
  }
  const { finish, check } = started;

  // The record checks run first, then the public-repo guard's (contract
  // "Public-repo guard (program only)"), whose network call overlaps the
  // snapshot (decision 4 of `docs/plan-speed.md`).
  // Nothing the snapshot runs may block the event loop for long: the
  // visibility read has a 5 s limit, and a blocked loop would make a private
  // repo read as "unknown" (closed, but wrong). The package lists are async.
  const start = await settleExportStart(
    exportGuard(env.repoRoot, env.state, env.config),
    buildRun(env, command),
    command.preview,
    () => readBackupSides(env.state, env.repoRoot, env.config),
  );
  if (start.kind === "stop") {
    return finish(start.result);
  }
  const exportGuardResult = start.guard;
  const backupSides = start.backupSides;
  const { snapshot, context } = start.built;

  let result: Result;
  // A preview that left out a file for a missing value prints its tail and
  // the held block as a clean one does, then exits 1 (contract "Export
  // preview").
  let previewSkipped = false;
  if (command.preview) {
    const firstBackup =
      backupSides === undefined
        ? undefined
        : planFirstBackup(backupSides.local, backupSides.repo).paths;
    const preview = planPreview(
      snapshot,
      previewWorkingTree(env.repoRoot, snapshot.repoFiles),
      firstBackup,
      command.narrow === true,
    );
    result =
      preview.tree !== undefined
        ? await previewTail(env.repoRoot, preview)
        : renderStatic(preview);
    previewSkipped = preview.skipped === true;
    if ((await leakScanState(env.repoRoot, pkg.version)) === "old") {
      result = { ...result, stdout: LEAK_SCAN_UPDATED_LINE + result.stdout };
    }
  } else {
    const firstBackup: FirstBackupRun | undefined =
      backupSides === undefined
        ? undefined
        : {
            stateFolder: env.state,
            repoRoot: env.repoRoot,
            config: env.config,
            local: backupSides.local,
            repo: backupSides.repo,
            yes: command.yes,
          };
    result = await executeExport(
      snapshot,
      command,
      context,
      firstBackup,
      env.options?.moves ?? false,
      env.options?.terminal,
    );
  }
  if (
    command.preview &&
    result.code === 0 &&
    exportGuardResult.decision.held.length > 0
  ) {
    result = {
      ...result,
      stdout: result.stdout + heldText(exportGuardResult.decision.held),
    };
  }
  if (previewSkipped && result.code === 0) {
    result = { ...result, code: 1 };
  }
  return endRun(result, check, finish);
}
