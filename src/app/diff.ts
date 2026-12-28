import { escapeControl } from "../core/answer.ts";
import {
  commitExists,
  commitsTouching,
  readCommitStamp,
  readSyncPoint,
  readTreeAt,
  readTreesAt,
  textDiff,
} from "../adapters/git.ts";
import type { EntryType, MergeType, Os } from "../core/config/types.ts";
import { selectEntries } from "../core/layers/select.ts";
import type { Layer, SelectedEntry } from "../core/layers/select.ts";
import { onlyRemoves } from "../core/json/removal.ts";
import { jsonEqual } from "../core/json/value.ts";
import { gitConfigJson } from "../core/merge/gitconfig.ts";
import { parseKeyedBytes } from "../core/merge/json.ts";
import { conflictBlock, conflictBody } from "../core/plan/conflict.ts";
import { diffView } from "../core/plan/diff-view.ts";
import type { KeptIn, ViewBody, ViewFile } from "../core/plan/diff-view.ts";
import { narrowedProfile } from "../core/plan/move.ts";
import { OS_TITLES } from "../core/plan/groups.ts";
import { changedLines } from "../core/plan/changes.ts";
import {
  diffText,
  labelDiff,
  labelFromHistory,
  ownedPaths,
} from "../core/plan/diff.ts";
import type {
  DiffHeader,
  DiffLine,
  LastSync,
  OwnedEntry,
  OwnedPaths,
  RepoRef,
} from "../core/plan/diff.ts";
import { exportValueGaps, planExport } from "../core/plan/export.ts";
import { heldCountLine, heldDifferenceCount } from "../core/plan/held.ts";
import { newSettingAsks, suggestionAnswers } from "../core/plan/newsettings.ts";
import {
  configuredLocal,
  onlySelected,
  primaryRepoPath,
  printedLabel,
  resolveOnly,
  scopeFor,
} from "../core/plan/pick.ts";
import type { RepoFiles, RunPlan, Snapshot } from "../core/plan/types.ts";
import { writeLines } from "./export.ts";
import type { Result } from "./export.ts";

/** The ref the diff compares when the last fetch left `origin/master`. */
const ORIGIN_MASTER = "refs/remotes/origin/master";

/** What the header calls that ref. */
const ORIGIN_MASTER_NAME = "origin/master";

const HEAD = "HEAD";

/** Where the files the repo tracks for the entries are. */
const DOTFILES_PREFIX = "dotfiles/";

/** The side of a file that isn't there, for a line count. */
const EMPTY_FILE = new Uint8Array();

const NO_COMMIT = "ERROR: --diff needs a git repo with a commit.";

const EXPORT_FAILED = "ERROR: the export for the diff failed; see above.";

/** Contract "Diff": the title and the blank lines around it. */
function title(os: Os): string {
  return `\n  SyncSettings -- DIFF (${os})\n\n`;
}

function treeFailure(ref: string): Result {
  return {
    code: 1,
    stdout: "",
    stderr: `ERROR: cannot read ${escapeControl(ref)} from git.\n`,
  };
}

/**
 * Contract "Diff": the merges whose profile and machine layer files the diff
 * reads from local state. A work profile's push keeps a `whole` file there too
 * (contract "Move a change").
 */
const PRIVATE_LAYER_MERGES: ReadonlySet<MergeType> = new Set<MergeType>([
  "json",
  "gitconfig",
  "whole",
]);

/** The type `ownedPaths` reads: a v2 merge type folded to an entry type. */
function ownedType(merge: MergeType): EntryType {
  if (merge === "dir") {
    return "dir";
  }
  return merge === "dconf" ? "dconf" : "file";
}

/**
 * Contract "Diff": what one entry owns. `json`, `gitconfig` and `import` read
 * several layers at once, so each layer's file counts. Any other entry reads one layer,
 * and `theirs` can read another one than `base`: both count.
 */
function ownedEntries(
  entry: SelectedEntry,
  inTheirs: SelectedEntry | undefined,
): readonly OwnedEntry[] {
  const { merge } = entry.entry;
  const repoPath = primaryRepoPath(entry);
  const own = { repoPath, type: ownedType(merge) };
  if (merge === "json" || merge === "gitconfig") {
    return [{ ...own, layerPaths: entry.slots.map((slot) => slot.repoPath) }];
  }
  if (merge === "import") {
    const git = entry.slots.filter((slot) => !isPrivate(slot));
    return [{ ...own, layerPaths: git.map((slot) => slot.repoPath) }];
  }
  if (merge === "whole") {
    // The profile and machine copies fold into the entry's `dotfiles/` line.
    const theirsPath =
      inTheirs === undefined ? repoPath : primaryRepoPath(inTheirs);
    const layerPaths = [
      ...(theirsPath === repoPath ? [] : [theirsPath]),
      ...entry.slots.filter(isPrivate).map((slot) => slot.repoPath),
    ];
    return [{ ...own, layerPaths }];
  }
  const theirsPath =
    inTheirs === undefined ? repoPath : primaryRepoPath(inTheirs);
  if (theirsPath === repoPath) {
    return [own];
  }
  return merge === "dir"
    ? [own, { ...own, repoPath: theirsPath }]
    : [{ ...own, layerPaths: [theirsPath] }];
}

/** The owned set narrowed by `--only`: the paths the diff labels and counts. */
function narrowOwned(owned: OwnedPaths, only: readonly string[]): OwnedPaths {
  return {
    exact: owned.exact,
    prefixes: owned.prefixes,
    owns: (path) => owned.owns(path) && onlySelected(owned.labelOf(path), only),
    labelOf: owned.labelOf,
  };
}

/** A layer stored in local state, which no git tree holds. */
function isPrivate(slot: Layer): boolean {
  return slot.name === "profile" || slot.name === "machine";
}

/**
 * Contract "Diff": a `json` or `whole` entry's profile and machine layers are
 * stored outside git, so the snapshot's copies join both sides of the
 * comparison. Other merge types never gain a private file. Each call returns a
 * fresh map;
 * the given tree is never changed.
 */
function withPrivateLayers(
  tree: RepoFiles,
  selected: readonly SelectedEntry[],
  repoFiles: RepoFiles,
): RepoFiles {
  const copy = new Map(tree);
  for (const entry of selected) {
    if (!PRIVATE_LAYER_MERGES.has(entry.entry.merge)) {
      continue;
    }
    for (const slot of entry.slots) {
      if (!isPrivate(slot)) {
        continue;
      }
      const bytes = repoFiles.get(slot.repoPath);
      if (bytes !== undefined) {
        copy.set(slot.repoPath, bytes);
      }
    }
  }
  return copy;
}

/**
 * `mine`: `base` with the export's repo writes applied in memory. Only the
 * repo files are touched, so a path the export doesn't mention still equals
 * `base`, as the contract requires.
 */
function appliedTree(base: RepoFiles, plan: RunPlan): RepoFiles {
  const tree = new Map(base);
  for (const step of plan.steps) {
    for (const { action } of step.actions) {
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
 * The export plan for `files`. The diff never asks, so a new setting takes the
 * suggestion, as `--yes` does; the plan is made again with those answers.
 */
function planSuggested(snapshot: Snapshot, files: RepoFiles): RunPlan {
  const atFiles = { ...snapshot, repoFiles: files };
  const first = planExport(atFiles);
  const settings = first.newSettings ?? [];
  const asks = newSettingAsks(
    settings,
    snapshot.record,
    snapshot.os,
    snapshot.config,
  );
  return asks === undefined
    ? first
    : planExport(atFiles, suggestionAnswers(settings, asks));
}

/** Whether every file was planned: an `ERROR` file leaves `mine` unknown. */
function planned(plan: RunPlan): boolean {
  return plan.code === 0 && plan.errorLines === undefined;
}

/**
 * Contract "Diff": the labels of the `json` and `gitconfig` entries whose local file is what
 * `theirs` already builds. The same change can sit in other layers there than
 * the ones an export would pick, so no layer file alone shows it.
 */
function settledLabels(
  snapshot: Snapshot,
  theirs: RepoFiles,
  keyedEntries: readonly SelectedEntry[],
): ReadonlySet<string> {
  const plan = planSuggested(snapshot, theirs);
  if (!planned(plan)) {
    return new Set();
  }
  const after = appliedTree(theirs, plan);
  const settled = keyedEntries.filter(({ slots }) =>
    slots.every(({ repoPath }) =>
      sameFile(after.get(repoPath), theirs.get(repoPath)),
    ),
  );
  return new Set(settled.map(primaryRepoPath));
}

function sameFile(
  a: Uint8Array | undefined,
  b: Uint8Array | undefined,
): boolean {
  return a === undefined || b === undefined
    ? a === b
    : Buffer.compare(a, b) === 0;
}

/**
 * Contract "Diff", private layers: whether the export's text `after` (none:
 * the file goes) only removes from the stored layer text `before`. A `json`
 * text may lose keys or array items at any depth; a `gitconfig` text may lose
 * keys, and every key it keeps has the same values in the same order. Any
 * other merge, or a text that doesn't parse, doesn't only remove.
 */
export function removesOnly(
  before: Uint8Array,
  after: Uint8Array | undefined,
  merge: MergeType,
  arrayKeys: Readonly<Record<string, string>> = {},
): boolean {
  if (after === undefined) {
    return merge === "json" || merge === "gitconfig";
  }
  if (merge === "gitconfig") {
    const old = gitConfigJson(before);
    const now = gitConfigJson(after);
    return (
      old?.kind === "object" &&
      now?.kind === "object" &&
      [...now.entries].every(([path, value]) => {
        const stored = old.entries.get(path);
        return stored !== undefined && jsonEqual(stored, value);
      })
    );
  }
  if (merge !== "json") {
    return false;
  }
  const old = parseKeyedBytes(before, arrayKeys);
  const now = parseKeyedBytes(after, arrayKeys);
  return old !== undefined && now !== undefined && onlyRemoves(old, now);
}

/**
 * Contract "Diff": a private layer has no history, so what it holds and the
 * local file lacks may never have been applied here. Such a layer file goes
 * back to its stored version: when the export would only remove from it, or
 * when the local file is what git's layers alone build. Only a `json` or
 * `gitconfig` layer can be removed from; a `whole` copy is replaced.
 */
function withoutUnapplied(
  mine: RepoFiles,
  base: RepoFiles,
  privateEntries: readonly SelectedEntry[],
  gitUnchanged: (path: string) => boolean,
): RepoFiles {
  const tree = new Map(mine);
  for (const { entry, slots } of privateEntries) {
    const untouched = slots.every(({ repoPath }) => gitUnchanged(repoPath));
    for (const slot of slots) {
      const stored = base.get(slot.repoPath);
      if (!isPrivate(slot) || stored === undefined) {
        continue;
      }
      const removing = removesOnly(
        stored,
        mine.get(slot.repoPath),
        entry.merge,
        entry.arrayKeys,
      );
      if (untouched || removing) {
        tree.set(slot.repoPath, stored);
      }
    }
  }
  return tree;
}

function headerOf(
  repoRef: RepoRef,
  short: string,
  lastSync: LastSync | undefined,
): DiffHeader {
  return {
    ...(lastSync !== undefined ? { lastSync } : {}),
    repo: { ref: repoRef, short },
  };
}

/** What the conflict blocks are read from. */
export interface ConflictInput {
  readonly labels: readonly DiffLine[];
  readonly owned: OwnedPaths;
  readonly theirs: RepoFiles;
  readonly mine: RepoFiles;
  /** The paths of layers kept in local state, never printed. */
  readonly privatePaths: ReadonlySet<string>;
  /** A repo file's path on this machine, as `sync-config.json` spells it. */
  readonly localOf: (path: string) => string;
}

/**
 * Contract "Conflict block": the blocks of the `BOTH` and `?` labels, in label order,
 * one per `dotfiles/` file of the label where the two sides differ. A file git
 * can't diff keeps its header lines, so the refusal it explains still prints.
 */
export async function conflictLines(
  input: ConflictInput,
): Promise<readonly string[]> {
  const { owned, theirs, mine } = input;
  const all = [...new Set([...theirs.keys(), ...mine.keys()])]
    .filter(
      (path) =>
        path.startsWith(DOTFILES_PREFIX) &&
        !input.privatePaths.has(path) &&
        owned.owns(path) &&
        !sameFile(theirs.get(path), mine.get(path)),
    )
    .sort();
  const paths = input.labels
    .filter(({ label }) => label === "BOTH" || label === "?")
    .flatMap(({ path: label }) =>
      all.filter((path) => owned.labelOf(path) === label),
    );
  const lines: string[] = [];
  // One git at a time: a conflict list is short, and its length is unbounded.
  for (const path of paths) {
    const before = theirs.get(path);
    const after = mine.get(path);
    const diff = await textDiff(before, after);
    const sides = { theirs: before !== undefined, mine: after !== undefined };
    const paths = { repo: path, local: input.localOf(path) };
    lines.push(...conflictBlock(paths, sides, diff ?? ""));
  }
  return lines;
}

/** The `dotfiles/` prefix of the base layer, every machine's. */
const COMMON_PREFIX = "dotfiles/common/";

/**
 * Contract "`mksync diff` for people": the local path a label is named by,
 * as `sync-config.json` spells it; a `dir` entry's file under its folder. A
 * label no entry of this run reads (an older tree's path) keeps its repo path.
 */
function labelLocal(
  label: string,
  selected: readonly SelectedEntry[],
  os: Os,
): { readonly local: string; readonly layered: boolean } {
  for (const entry of selected) {
    const primary = primaryRepoPath(entry);
    const local = configuredLocal(entry.entry, os);
    if (entry.entry.merge === "dir" && label.startsWith(`${primary}/`)) {
      const separator = local.endsWith("/") ? "" : "/";
      return {
        local: `${local}${separator}${label.slice(primary.length + 1)}`,
        layered: false,
      };
    }
    if (
      label === primary ||
      label === printedLabel(entry) ||
      entry.slots.some((slot) => slot.repoPath === label)
    ) {
      const layered =
        entry.entry.merge === "json" || entry.entry.merge === "gitconfig";
      return { local: local === "" ? label : local, layered };
    }
  }
  return { local: label, layered: false };
}

const CR = 0x0d;
const LF = 0x0a;

/** Whether any line of `bytes` ends in CRLF. */
function hasCrlf(bytes: Uint8Array): boolean {
  for (let index = 1; index < bytes.length; index += 1) {
    if (bytes[index] === LF && bytes[index - 1] === CR) {
      return true;
    }
  }
  return false;
}

/** The layer a `dotfiles/` file belongs to, as preview's group titles name it. */
function layerTitle(repoPath: string, os: Os): string {
  return repoPath.startsWith(COMMON_PREFIX)
    ? "all machines"
    : `${OS_TITLES[os]} machines`;
}

/**
 * Contract "`mksync diff` for people": every label with its local path and a
 * body per `dotfiles/` file where the two sides differ, as the conflict blocks
 * read them. `IN` runs from this machine to the repo, every other label from
 * the repo to this machine.
 */
async function viewFiles(
  input: ConflictInput,
  selected: readonly SelectedEntry[],
  os: Os,
): Promise<readonly ViewFile[]> {
  const { owned, theirs, mine } = input;
  const changed = [...new Set([...theirs.keys(), ...mine.keys()])]
    .filter(
      (path) =>
        path.startsWith(DOTFILES_PREFIX) &&
        !input.privatePaths.has(path) &&
        owned.owns(path) &&
        !sameFile(theirs.get(path), mine.get(path)),
    )
    .sort();
  const files: ViewFile[] = [];
  // One git at a time, as `conflictLines`: the list is short.
  for (const { label, path } of input.labels) {
    const { local, layered } = labelLocal(path, selected, os);
    const bodies: ViewBody[] = [];
    for (const file of changed.filter((p) => owned.labelOf(p) === path)) {
      const repoSide = theirs.get(file);
      const machineSide = mine.get(file);
      const diff =
        label === "IN"
          ? await textDiff(machineSide, repoSide)
          : await textDiff(repoSide, machineSide);
      bodies.push({
        layer: layered ? layerTitle(file, os) : undefined,
        lines: conflictBody(diff ?? ""),
        endingsDiffer:
          repoSide !== undefined &&
          machineSide !== undefined &&
          hasCrlf(repoSide) !== hasCrlf(machineSide),
      });
    }
    files.push({ label, path, local, bodies });
  }
  return files;
}

/** `mine` as an export planned against one `base` would leave it, or the plan that failed. */
type PlannedMine =
  | { readonly ok: true; readonly mine: RepoFiles }
  | { readonly ok: false; readonly plan: RunPlan };

/**
 * Contract "Diff": `mine` for one `base`. `base` is git's tree and `baseTree`
 * the same with the private layers; the export is planned against `baseTree`,
 * and a private layer file the local file never took goes back to its stored
 * version (`withoutUnapplied`, judged against what git's layers alone build).
 */
function planMine(
  scoped: Snapshot,
  base: RepoFiles,
  baseTree: RepoFiles,
  selected: readonly SelectedEntry[],
): PlannedMine {
  const exportPlan = planSuggested(scoped, baseTree);
  if (!planned(exportPlan)) {
    return { ok: false, plan: exportPlan };
  }
  // What the export would write with no private layer at all. `--only` was
  // resolved before and can name a label git's layers alone don't have here.
  const gitPlan = planSuggested({ ...scoped, only: [] }, base);
  const gitMine = appliedTree(base, gitPlan);
  const mine = withoutUnapplied(
    appliedTree(baseTree, exportPlan),
    baseTree,
    selected.filter(({ entry }) => PRIVATE_LAYER_MERGES.has(entry.merge)),
    (path) => planned(gitPlan) && sameFile(gitMine.get(path), base.get(path)),
  );
  return { ok: true, mine };
}

/** Contract "Diff", the repo's history: how many past commits one diff reads at most. */
const HISTORY_LIMIT = 50;

/** What the history's look needs from the diff that labelled a file `?`. */
interface HistoryInput {
  readonly repoRoot: string;
  readonly repoRef: RepoRef;
  readonly labels: readonly DiffLine[];
  readonly owned: OwnedPaths;
  /** `theirs` as git holds it, without the private layers. */
  readonly theirs: RepoFiles;
  /** `theirs` with the private layers, as the labels were read against it. */
  readonly theirsTree: RepoFiles;
  readonly mine: RepoFiles;
  readonly scoped: Snapshot;
  readonly selected: readonly SelectedEntry[];
}

/** Each `?` label's paths: every owned path that labels as it, private layers included. */
function unknownGroups(input: HistoryInput): ReadonlyMap<string, string[]> {
  const unknown = new Set(
    input.labels.filter(({ label }) => label === "?").map(({ path }) => path),
  );
  const groups = new Map<string, string[]>();
  const paths = new Set([
    ...input.owned.exact,
    ...input.theirsTree.keys(),
    ...input.mine.keys(),
  ]);
  for (const path of paths) {
    if (!input.owned.owns(path)) {
      continue;
    }
    const label = input.owned.labelOf(path);
    if (!unknown.has(label)) {
      continue;
    }
    const group = groups.get(label);
    if (group === undefined) {
      groups.set(label, [path]);
    } else {
      group.push(path);
    }
  }
  return groups;
}

/**
 * Contract "Diff", the repo's history: with no sync point, each `?` entry gets
 * one more look. The commits of `theirs` that touched its git files, newest
 * first and at most `HISTORY_LIMIT`, each stand in as `base`: `theirs` with
 * those files as the commit held them, plus the private layers, and `mine`
 * planned against it. The first commit where `mine` equals `base` decides
 * (`labelFromHistory`); none keeps `?`. When git can't tell, every label
 * stays as it was: a `?` is the safe side.
 */
async function withHistory(input: HistoryInput): Promise<readonly DiffLine[]> {
  const groups = unknownGroups(input);
  const gitPaths = [
    ...new Set(
      [...groups.values()].flatMap((paths) =>
        paths.filter((path) => path.startsWith(DOTFILES_PREFIX)),
      ),
    ),
  ];
  if (gitPaths.length === 0) {
    return input.labels;
  }
  const commits = await commitsTouching(
    input.repoRoot,
    input.repoRef,
    gitPaths,
    HISTORY_LIMIT,
  );
  if (commits === undefined || commits.length === 0) {
    return input.labels;
  }
  const versions = await readTreesAt(input.repoRoot, commits, gitPaths);
  if (versions === undefined) {
    return input.labels;
  }
  const settled = new Map<string, "IN" | undefined>();
  for (const commit of commits) {
    if (settled.size === groups.size) {
      break;
    }
    const base = new Map(input.theirs);
    for (const path of gitPaths) {
      base.delete(path);
    }
    for (const [path, bytes] of versions.get(commit) ?? []) {
      base.set(path, bytes);
    }
    const baseTree = withPrivateLayers(
      base,
      input.selected,
      input.scoped.repoFiles,
    );
    const atCommit = planMine(input.scoped, base, baseTree, input.selected);
    if (!atCommit.ok) {
      continue;
    }
    for (const [label, paths] of groups) {
      if (settled.has(label)) {
        continue;
      }
      const verdict = labelFromHistory(paths, input.theirsTree, [
        { base: baseTree, mine: atCommit.mine },
      ]);
      if (verdict !== "?") {
        settled.set(label, verdict);
      }
    }
  }
  return input.labels.flatMap((line) => {
    if (line.label !== "?" || !settled.has(line.path)) {
      return [line];
    }
    const verdict = settled.get(line.path);
    return verdict === undefined ? [] : [{ label: verdict, path: line.path }];
  });
}

/**
 * Contract "Move a change": a work profile's push keeps changes to shared
 * settings in the profile, so the view says where; a profile whose reach is
 * `all`, or no record,
 * sends them to everyone.
 */
function keptIn(
  snapshot: Snapshot,
  privateLayers: boolean,
): KeptIn | undefined {
  const profile = narrowedProfile(snapshot);
  return profile === undefined ? undefined : { profile, here: privateLayers };
}

/**
 * Contract "Diff", **Program.**: `mksync export --diff` reads `base` (the sync
 * point's tree, or `theirs` without one) and `theirs` (`origin/master` when the
 * ref exists, else `HEAD`) from git objects, plans an export with `base` as the
 * repo side, and applies its writes to a copy of `base` for `mine`. Prints the
 * labels and the header, exits 0 when nothing differs and 3 when something
 * does. It writes nothing: no repo file, no sync point, no `.user-values.json`.
 * The result's `diff` carries the labels, and the conflict blocks when
 * `conflicts` asks for them; the text is the same either way.
 */
/**
 * Contract "What a hold does": after the file lines, one line counting the
 * held settings that differ, never their values; the text's closing blank
 * line stays last.
 */
function withHeldCount(
  lines: readonly string[],
  count: number,
): readonly string[] {
  if (count === 0) {
    return lines;
  }
  const line = `  ${heldCountLine(count)}`;
  return lines.at(-1) === ""
    ? [...lines.slice(0, -1), line, ""]
    : [...lines, line];
}

export async function diffExport(
  repoRoot: string,
  stateFolder: string,
  snapshot: Snapshot,
  conflicts = false,
  view = false,
  privateLayers = false,
): Promise<Result> {
  const [headStamp, syncPoint, hasOrigin] = await Promise.all([
    readCommitStamp(repoRoot, HEAD),
    readSyncPoint(repoRoot, stateFolder),
    commitExists(repoRoot, ORIGIN_MASTER),
  ]);
  if (headStamp === undefined) {
    return { code: 1, stdout: "", stderr: `${NO_COMMIT}\n` };
  }

  const repoRef: RepoRef = hasOrigin ? "origin/master" : "HEAD";
  const [repoStamp, theirs] = await Promise.all([
    hasOrigin
      ? readCommitStamp(repoRoot, ORIGIN_MASTER_NAME)
      : Promise.resolve(headStamp),
    readTreeAt(repoRoot, repoRef),
  ]);
  if (repoStamp === undefined) {
    return treeFailure(ORIGIN_MASTER_NAME);
  }
  if (theirs === undefined) {
    return treeFailure(repoRef);
  }

  let base = theirs;
  let lastSync: LastSync | undefined;
  if (syncPoint !== undefined) {
    const [stamp, tree] = await Promise.all([
      readCommitStamp(repoRoot, syncPoint),
      readTreeAt(repoRoot, syncPoint),
    ]);
    if (stamp === undefined || tree === undefined) {
      return treeFailure(syncPoint);
    }
    base = tree;
    lastSync = { short: stamp.short, date: stamp.date };
  }

  const selected = selectEntries(
    snapshot.config,
    scopeFor(snapshot),
    new Set(base.keys()),
  );
  if (!selected.ok) {
    return {
      code: selected.error.code,
      stdout: "",
      stderr: `${selected.error.message}\n`,
    };
  }
  // As the entry points do, `--only` is resolved before any tree is compared.
  const only = resolveOnly(snapshot, selected.value);
  if (!only.ok) {
    return {
      code: only.plan.code,
      stdout: writeLines(only.plan.lines),
      stderr: "",
    };
  }

  const baseTree = withPrivateLayers(base, selected.value, snapshot.repoFiles);
  const theirsTree = withPrivateLayers(
    theirs,
    selected.value,
    snapshot.repoFiles,
  );

  // Contract "Diff": a file whose placeholder has no value is left out of
  // every export plan here, as the preview leaves it out, and printed
  // `SKIPPED`; sanitizing it with a stand-in would give a wrong label. The
  // gaps cover every entry, since some plans below run without `--only`.
  const allGaps = exportValueGaps({
    ...snapshot,
    only: [],
    repoFiles: baseTree,
  });
  const gapLabels = new Set(allGaps.map((gap) => gap.label));
  const scoped: Snapshot =
    allGaps.length === 0
      ? snapshot
      : { ...snapshot, skip: [...(snapshot.skip ?? []), ...gapLabels] };

  const plannedMine = planMine(scoped, base, baseTree, selected.value);
  if (!plannedMine.ok) {
    return {
      code: 1,
      // A plan that stopped has only its message; else only the failed files.
      stdout: writeLines(plannedMine.plan.errorLines ?? plannedMine.plan.lines),
      stderr: `${EXPORT_FAILED}\n`,
    };
  }
  const mine = plannedMine.mine;
  const keyedEntries = selected.value.filter(
    ({ entry }) => entry.merge === "json" || entry.merge === "gitconfig",
  );
  const selectedTheirs = selectEntries(
    snapshot.config,
    scopeFor(snapshot),
    new Set(theirs.keys()),
  );
  if (!selectedTheirs.ok) {
    return {
      code: selectedTheirs.error.code,
      stdout: "",
      stderr: `${selectedTheirs.error.message}\n`,
    };
  }
  const allOwned = ownedPaths(
    selected.value.flatMap((entry, index) =>
      ownedEntries(entry, selectedTheirs.value[index]),
    ),
  );
  const owned =
    only.paths.length === 0 ? allOwned : narrowOwned(allOwned, only.paths);
  const verdicts = labelDiff({
    owned,
    base: baseTree,
    theirs: theirsTree,
    mine,
    hasSyncPoint: syncPoint !== undefined,
  });
  // Only a `BOTH` can be settled: its export changed the base, so the local
  // file was there to compare.
  const settled = verdicts.some(({ label }) => label === "BOTH")
    ? settledLabels({ ...scoped, only: [] }, theirsTree, keyedEntries)
    : new Set<string>();
  const gaps = allGaps.filter((gap) => owned.owns(gap.label));
  const tableLabels = verdicts.filter(
    ({ label, path }) =>
      !gapLabels.has(path) && (label !== "BOTH" || !settled.has(path)),
  );
  const labels =
    syncPoint === undefined
      ? await withHistory({
          repoRoot,
          repoRef,
          labels: tableLabels,
          owned,
          theirs,
          theirsTree,
          mine,
          scoped,
          selected: selected.value,
        })
      : tableLabels;
  // Outside `json` and `gitconfig`, the local file can hold a private layer's
  // content.
  const privatePaths = new Set(
    selected.value.flatMap(({ entry, slots }) => {
      const overridden =
        entry.merge !== "json" &&
        entry.merge !== "gitconfig" &&
        slots.some(
          (slot) => isPrivate(slot) && snapshot.repoFiles.has(slot.repoPath),
        );
      return slots
        .filter((slot) => overridden || isPrivate(slot))
        .map(({ repoPath }) => repoPath);
    }),
  );
  const header = headerOf(repoRef, repoStamp.short, lastSync);
  const localOf = (path: string): string =>
    labelLocal(path, selected.value, snapshot.os).local;
  const text = view
    ? diffView({
        header,
        files: await viewFiles(
          { labels, owned, theirs: theirsTree, mine, privatePaths, localOf },
          selected.value,
          snapshot.os,
        ),
        skipped: gaps.map((gap) => ({
          path: gap.label,
          local: localOf(gap.label),
          placeholder: gap.placeholder,
        })),
        onlyGiven: snapshot.only.length > 0,
        pullOnly: snapshot.record?.pullOnly === true,
        keptIn: keptIn(snapshot, privateLayers),
      })
    : diffText(labels, header, snapshot.only.length > 0, gaps);
  const lines = withHeldCount(
    text.lines,
    heldDifferenceCount(snapshot, selected.value),
  );
  return {
    code: text.exit,
    stdout: `${title(snapshot.os)}${writeLines(lines)}`,
    stderr: "",
    diff: {
      labels,
      skipped: gaps,
      conflictLines: conflicts
        ? await conflictLines({
            labels,
            owned,
            theirs: theirsTree,
            mine,
            privatePaths,
            localOf,
          })
        : [],
      lineCounts: unknownLineCounts(labels, owned, theirsTree, mine),
      locals: new Map(labels.map(({ path }) => [path, localOf(path)])),
    },
  };
}

/**
 * Contract "Front door" (no sync point, interactive): each `?` label's
 * changed lines between the repo's files and this machine's, summed over the
 * label's files, its layers' too, as the picker prints them.
 */
function unknownLineCounts(
  labels: readonly DiffLine[],
  owned: OwnedPaths,
  theirs: RepoFiles,
  mine: RepoFiles,
): ReadonlyMap<string, number> {
  const unknown = new Set(
    labels.filter(({ label }) => label === "?").map(({ path }) => path),
  );
  const counts = new Map<string, number>();
  for (const path of new Set([...theirs.keys(), ...mine.keys()])) {
    if (!owned.owns(path)) {
      continue;
    }
    const label = owned.labelOf(path);
    const before = theirs.get(path);
    const after = mine.get(path);
    if (!unknown.has(label) || sameFile(before, after)) {
      continue;
    }
    const lines = changedLines(before ?? EMPTY_FILE, after ?? EMPTY_FILE);
    counts.set(label, (counts.get(label) ?? 0) + lines);
  }
  return counts;
}
