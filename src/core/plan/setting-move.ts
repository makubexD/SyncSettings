/**
 * `mksync setting move` (contract "mksync setting", `mksync setting move`):
 * one setting, or one whole file, moved into another layer. The source is the
 * narrowest layer that sets the key or holds the file; the move itself is
 * "Move a change", through the same `move.ts` functions `applyMove` uses.
 * Pure: the snapshot in, the plan of the writes out.
 */

import { escapeControl } from "../answer.ts";
import type { Result } from "../config/types.ts";
import { jsonEqual } from "../json/value.ts";
import type { JsonValue } from "../json/value.ts";
import type { Layer, LayerName, SelectedEntry } from "../layers/select.ts";
import { moveGitKey, parseText, readKeys } from "../merge/gitconfig.ts";
import type { ArrayKeys } from "../json/keyed.ts";
import { parseJsonBytes, parseKeyedBytes } from "../merge/json.ts";
import type { JsonLayer } from "../merge/json.ts";
import { formatLine } from "../status.ts";
import { fileLabel } from "./changes.ts";
import { configuredLocal } from "./pick.ts";
import {
  moveJsonChange,
  moveWholeFile,
  plannedBytes,
  withMovedSlots,
} from "./move.ts";
import {
  gitCellValue,
  gitListedKey,
  jsonCellText,
  listedPaths,
} from "./settings.ts";
import type { ListedPath } from "./settings.ts";
import type { Values } from "../values/sanitize.ts";
import type { RunPlan, Snapshot } from "./types.ts";

/** A repo layer file holds LF, as `move.ts` writes it. */
const REPO_EOL = "\n";
const REMOVE_FAILURE = "cannot remove from repo";
const WHOLE_FILE = "(whole file)";
/** Contract "mksync setting": a refusal before any plan is exit 2. */
const USAGE_CODE = 2;
/** Contract "mksync setting move": a refused move is exit 1. */
const REFUSED_CODE = 1;

/** A planned move: the writes, the layer it moves from, and the preview's
 * first line. */
export interface SettingMove {
  readonly plan: RunPlan;
  readonly source: LayerName;
  readonly text: string;
  /** A gitconfig key as the listing prints it; the typed key for any other. */
  readonly key?: string;
}

/** A refusal: the line the command prints and its exit code. */
export interface SettingMoveError {
  readonly line: string;
  readonly code: number;
}

/** The target is already the layer that sets the key or holds the file. */
export interface AlreadyThere {
  readonly already: LayerName;
  /** A gitconfig key as the listing prints it; the typed key for any other. */
  readonly key?: string;
}

/** The narrowest gitconfig layer that sets the key, with its values there. */
interface FoundGitKey {
  readonly layer: Layer;
  readonly key: string;
  readonly values: readonly (string | true)[];
}

/** The narrowest json layer that sets the key: its slot, value and path. */
interface FoundKey {
  readonly layer: Layer;
  /** The layer's value, its keyed arrays keyed. */
  readonly value: JsonValue;
  readonly key: string;
  readonly listed: ListedPath;
  readonly arrayKeys: ArrayKeys;
}

function refused(
  line: string,
  code: number,
): { readonly ok: false; readonly error: SettingMoveError } {
  return { ok: false, error: { line, code } };
}

/** The first layer file that isn't valid JSON, by repo path. */
function invalidLayer(slots: readonly JsonLayer[]): string | undefined {
  return slots.find(
    (slot) =>
      slot.bytes !== undefined && parseJsonBytes(slot.bytes) === undefined,
  )?.repoPath;
}

function slotsOf(
  plan: RunPlan,
  snapshot: Snapshot,
  entry: SelectedEntry,
): JsonLayer[] {
  return entry.slots.map((slot) => ({
    name: slot.name,
    repoPath: slot.repoPath,
    bytes:
      plannedBytes(plan, slot.repoPath) ??
      snapshot.repoFiles.get(slot.repoPath),
  }));
}

/**
 * The narrowest layer whose file sets `key`, as the listing prints it or as
 * the file writes it; the found key is the file's.
 */
function findKey(
  slots: readonly JsonLayer[],
  entry: SelectedEntry,
  key: string,
  values: Values,
): FoundKey | undefined {
  for (let index = entry.slots.length - 1; index >= 0; index--) {
    const layer = entry.slots[index];
    const bytes = slots[index]?.bytes;
    if (layer === undefined || bytes === undefined) {
      continue;
    }
    const arrayKeys = entry.entry.arrayKeys ?? {};
    const value = parseKeyedBytes(bytes, arrayKeys);
    if (value === undefined) {
      continue;
    }
    const paths = listedPaths(value, arrayKeys);
    const raw =
      paths.has(key) || key !== gitListedKey(key, values)
        ? key
        : [...paths.keys()].find((path) => gitListedKey(path, values) === key);
    const listed = raw === undefined ? undefined : paths.get(raw);
    if (raw !== undefined && listed !== undefined) {
      return { layer, value, key: raw, listed, arrayKeys };
    }
  }
  return undefined;
}

function valueAt(
  value: JsonValue | undefined,
  keyPath: readonly string[],
): JsonValue | undefined {
  let current = value;
  for (const segment of keyPath) {
    if (current?.kind !== "object") {
      return undefined;
    }
    current = current.entries.get(segment);
  }
  return current;
}

/** The first layer file git can't read, by repo path. */
function invalidGitLayer(slots: readonly JsonLayer[]): string | undefined {
  return slots.find(
    (slot) => slot.bytes !== undefined && !parseText(slot.bytes).ok,
  )?.repoPath;
}

/** A typed git key as `readKeys` names it: git reads the section and the name
 * without case, the quoted subsection with it. */
function foldGitKey(typed: string): string {
  const quote = typed.indexOf('"');
  const end = typed.lastIndexOf('".');
  if (quote < 0 || end < quote) {
    return typed.toLowerCase();
  }
  return (
    typed.slice(0, quote).toLowerCase() +
    typed.slice(quote, end + 2) +
    typed.slice(end + 2).toLowerCase()
  );
}

/** The narrowest layer whose keys hold `key`; a marker alone sets nothing. */
function findGitKey(
  slots: readonly JsonLayer[],
  entry: SelectedEntry,
  typed: string,
  values: Values,
): FoundGitKey | undefined {
  for (let index = entry.slots.length - 1; index >= 0; index--) {
    const layer = entry.slots[index];
    const bytes = slots[index]?.bytes;
    if (layer === undefined || bytes === undefined) {
      continue;
    }
    const parsed = parseText(bytes);
    if (!parsed.ok) {
      continue;
    }
    // The key as the listing prints it names the key too.
    for (const [key, held] of readKeys(parsed.lines)) {
      if (
        key === typed ||
        key === foldGitKey(typed) ||
        gitListedKey(key, values) === typed
      ) {
        return { layer, key, values: held };
      }
    }
  }
  return undefined;
}

/** The array items a move carries: on a narrower move, the ones the source
 * holds that the target doesn't. */
function itemsToMove(
  slots: readonly JsonLayer[],
  found: FoundKey,
  to: LayerName,
  wider: boolean,
): readonly JsonValue[] {
  const source = valueAt(found.value, found.listed.keyPath);
  if (source?.kind !== "array") {
    return [];
  }
  // A wider move takes every item out of the source, those the target
  // already holds too: the merged result stays the same either way.
  if (wider) {
    return source.items;
  }
  const targetBytes = slots.find((slot) => slot.name === to)?.bytes;
  const target = valueAt(
    targetBytes === undefined
      ? undefined
      : parseKeyedBytes(targetBytes, found.arrayKeys),
    found.listed.keyPath,
  );
  const held = target?.kind === "array" ? target.items : [];
  return source.items.filter(
    (item) => !held.some((other) => jsonEqual(other, item)),
  );
}

function moveKey(
  slots: readonly JsonLayer[],
  found: FoundKey,
  to: LayerName,
  items: readonly JsonValue[],
): Result<readonly JsonLayer[], string> {
  const { key, listed } = found;
  const from = found.layer.name;
  if (!listed.array || items.length === 0) {
    return moveJsonChange(
      slots,
      key,
      listed.keyPath,
      "key",
      from,
      to,
      REPO_EOL,
      undefined,
      found.arrayKeys,
    );
  }
  let moved: Result<readonly JsonLayer[], string> = { ok: true, value: slots };
  for (const item of items) {
    if (!moved.ok) {
      break;
    }
    moved = moveJsonChange(
      moved.value,
      key,
      listed.keyPath,
      "item",
      from,
      to,
      REPO_EOL,
      item,
      found.arrayKeys,
    );
  }
  return moved;
}

/**
 * `withMovedSlots` drops an emptied slot the plan never wrote; a move from an
 * empty plan removes the source file from the repo, so its `REMOVED` line and
 * action are added here, after the entry's other lines.
 */
function withRemovedSources(
  plan: RunPlan,
  snapshot: Snapshot,
  slots: readonly JsonLayer[],
): RunPlan {
  const removed = slots.filter(
    (slot) =>
      slot.bytes === undefined &&
      snapshot.repoFiles.has(slot.repoPath) &&
      !plan.steps.some((step) =>
        step.actions.some(
          (item) =>
            (item.action.kind === "removeRepo" ||
              item.action.kind === "writeRepo") &&
            item.action.path === slot.repoPath,
        ),
      ),
  );
  if (removed.length === 0) {
    return plan;
  }
  const lines = [...plan.lines];
  const steps = [...plan.steps];
  for (const slot of removed) {
    steps.push({
      label: slot.repoPath,
      line: lines.length,
      counted: true,
      actions: [
        {
          action: { kind: "removeRepo", path: slot.repoPath },
          failure: REMOVE_FAILURE,
        },
      ],
    });
    lines.push(formatLine("REMOVED", slot.repoPath));
  }
  return { ...plan, steps, lines };
}

/**
 * Contract "mksync setting move": `key` (as the listing prints it) in the
 * entry whose `file` is `target`, or the whole file when `key` is absent,
 * moved to `to` on top of `plan`. The source is the narrowest layer that sets
 * it; the same layer as `to` is `already`. The errors are the lines the
 * command prints with their exit codes: exit 2 for no entry and a key given
 * or missing for the entry's kind; exit 1 for a layer that isn't valid JSON
 * or git config,
 * no layer setting the key or holding the file, the merged-result refusal,
 * the narrower-file refusal, and a `to` the entry has no slot for. A narrower
 * array move whose target holds every item is `already` too.
 */
export function planSettingMove(
  plan: RunPlan,
  snapshot: Snapshot,
  selected: readonly SelectedEntry[],
  target: string,
  key: string | undefined,
  to: LayerName,
): Result<SettingMove | AlreadyThere, SettingMoveError> {
  const entry = selected.find((candidate) => candidate.entry.file === target);
  const shownTarget = escapeControl(target);
  if (entry === undefined) {
    return refused(
      `ERROR: no entry ${shownTarget} in sync-config.json`,
      USAGE_CODE,
    );
  }
  const merge = entry.entry.merge;
  const keyed = merge === "json" || merge === "gitconfig";
  if (keyed && key === undefined) {
    return refused(
      `ERROR: ${shownTarget} is a ${merge} entry; name a key`,
      USAGE_CODE,
    );
  }
  if (!keyed && key !== undefined) {
    return refused(
      `ERROR: ${shownTarget} is not a json entry; it moves as a whole file, with no key`,
      USAGE_CODE,
    );
  }
  const slots = slotsOf(plan, snapshot, entry);
  if (merge === "json") {
    const invalid = invalidLayer(slots);
    if (invalid !== undefined) {
      return refused(`ERROR: not valid JSON: ${invalid}`, REFUSED_CODE);
    }
  }
  if (merge === "gitconfig") {
    const invalid = invalidGitLayer(slots);
    if (invalid !== undefined) {
      return refused(`ERROR: not valid git config: ${invalid}`, REFUSED_CODE);
    }
  }
  const gitFound =
    merge === "gitconfig" && key !== undefined
      ? findGitKey(slots, entry, key, snapshot.values)
      : undefined;
  const found =
    merge === "json" && key !== undefined
      ? findKey(slots, entry, key, snapshot.values)
      : undefined;
  // shortcut: a `dir` entry's folder and an `import` side file aren't found
  // by `file` here; they need the listing's per-file names (design "Open").
  const holder =
    key === undefined
      ? entry.slots.findLast((_, index) => slots[index]?.bytes !== undefined)
      : (found?.layer ?? gitFound?.layer);
  if (holder === undefined) {
    return refused(
      key === undefined
        ? `ERROR: no layer holds ${shownTarget}`
        : `ERROR: no layer sets ${gitListedKey(key, snapshot.values)} in ${shownTarget}`,
      REFUSED_CODE,
    );
  }
  const foundKey = gitFound?.key ?? found?.key;
  const listedKey =
    foundKey === undefined
      ? undefined
      : gitListedKey(foundKey, snapshot.values);
  const keyField = listedKey === undefined ? {} : { key: listedKey };
  if (holder.name === to) {
    return { ok: true, value: { already: to, ...keyField } };
  }
  const order = slots.map((slot) => slot.name);
  const narrower = order.indexOf(to) > order.indexOf(holder.name);
  const items =
    found === undefined ? [] : itemsToMove(slots, found, to, !narrower);
  if (found?.listed.array === true && narrower && items.length === 0) {
    // The target already holds every item: there is nothing to move.
    return { ok: true, value: { already: to, ...keyField } };
  }
  let moved: Result<readonly JsonLayer[], string>;
  let shown: string;
  if (found !== undefined) {
    moved = moveKey(slots, found, to, items);
    shown = `${listedKey}: ${jsonCellText(found.value, found.listed, snapshot.values) ?? ""}`;
  } else if (gitFound !== undefined) {
    moved = moveGitKey(slots, gitFound.key, holder.name, to, listedKey);
    shown = `${listedKey}: ${gitCellValue(gitFound.values, snapshot.values)}`;
  } else {
    moved = moveWholeFile(slots, holder.name, to);
    shown = WHOLE_FILE;
  }
  if (!moved.ok) {
    return refused(moved.error, REFUSED_CODE);
  }
  // A narrower move leaves the source as the repo holds it, byte for byte.
  const sourceIndex = order.indexOf(holder.name);
  const kept = narrower
    ? moved.value.map((slot, index) =>
        index === sourceIndex ? (slots[index] ?? slot) : slot,
      )
    : moved.value;
  const written = withRemovedSources(
    withMovedSlots(plan, snapshot, kept),
    snapshot,
    kept,
  );
  const label = `${entry.entry.module} ${fileLabel(entry.entry.file)}`;
  return {
    ok: true,
    value: {
      plan: written,
      source: holder.name,
      text: `Move ${label} ${shown}`,
      ...keyField,
    },
  };
}

/** Nothing planned yet: the layers as the snapshot read them. */
const EMPTY_TARGET_PLAN: RunPlan = {
  steps: [],
  finish: [],
  lines: [],
  summary: { kind: "none" },
  code: 0,
};

/** `hold`, `unhold` and `revert`: the verb's word in the whole-file refusal
 * (contract "mksync setting"). */
export type TargetVerb = "held" | "released" | "reverted";

/** Each verb's command word, for the folder refusal's hint. */
const VERB_COMMANDS: Readonly<Record<TargetVerb, string>> = {
  held: "hold",
  released: "release",
  reverted: "revert",
};

/** The entry `hold`, `unhold` and `revert` name, with the key as the record
 * stores it and as the listing prints it. */
export interface SettingTarget {
  readonly entry: SelectedEntry;
  /** The key as the layers write it, or as typed when no layer sets it (a
   * git section and name folded to lower case). */
  readonly key?: string;
  /** The key as the listing prints it: values hidden, controls escaped. */
  readonly listedKey?: string;
  /** Whether a layer sets the key. */
  readonly layerSets?: boolean;
}

/**
 * Resolve `<file> [<key>]` for `hold`, `unhold` and `revert`: the entry, then
 * the key's form. A missing key on a json or gitconfig entry is refused only
 * where `keyRequired` (revert); a key on any other kind always is. Every
 * refusal is a usage error, exit 2.
 */
export function settingTarget(
  snapshot: Snapshot,
  selected: readonly SelectedEntry[],
  target: string,
  key: string | undefined,
  verb: TargetVerb,
  keyRequired: boolean,
): Result<SettingTarget, SettingMoveError> {
  const entry = selected.find((candidate) => candidate.entry.file === target);
  const shownTarget = escapeControl(target);
  // Contract "mksync setting hold": a file inside a `dir` entry goes only
  // with its whole folder.
  const folder = selected.find(
    (candidate) =>
      candidate.entry.merge === "dir" &&
      target.startsWith(`${candidate.entry.file}/`),
  );
  if (entry === undefined && folder !== undefined) {
    const shownFolder = escapeControl(folder.entry.file);
    return refused(
      `ERROR: ${shownTarget} is inside the dir entry ${shownFolder}; name ${shownFolder} to ${VERB_COMMANDS[verb]} the whole folder`,
      USAGE_CODE,
    );
  }
  if (entry === undefined) {
    return refused(
      `ERROR: no entry ${shownTarget} in sync-config.json`,
      USAGE_CODE,
    );
  }
  const merge = entry.entry.merge;
  const keyed = merge === "json" || merge === "gitconfig";
  if (keyed && key === undefined && keyRequired) {
    // Contract "mksync setting revert": the whole file comes back with a pull.
    return refused(
      `ERROR: ${shownTarget} is a ${merge} entry; name a key\nTo take the whole file back: mksync pull --force ${escapeControl(configuredLocal(entry.entry, snapshot.os))}`,
      USAGE_CODE,
    );
  }
  if (!keyed && key !== undefined) {
    return refused(
      `ERROR: ${shownTarget} is not a json entry; it is ${verb} as a whole file, with no key`,
      USAGE_CODE,
    );
  }
  if (key === undefined) {
    return { ok: true, value: { entry } };
  }
  const slots = slotsOf(EMPTY_TARGET_PLAN, snapshot, entry);
  const found =
    merge === "gitconfig"
      ? findGitKey(slots, entry, key, snapshot.values)?.key
      : findKey(slots, entry, key, snapshot.values)?.key;
  const stored = found ?? (merge === "gitconfig" ? foldGitKey(key) : key);
  return {
    ok: true,
    value: {
      entry,
      key: stored,
      listedKey: gitListedKey(stored, snapshot.values),
      layerSets: found !== undefined,
    },
  };
}
