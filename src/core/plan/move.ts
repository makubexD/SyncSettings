import { escapeControl } from "../answer.ts";
import type { MergeType, Result } from "../config/types.ts";
import { defaultReach } from "../config/profile.ts";
import type { Reach } from "../config/profile.ts";
import { jsonEqual, writeJson } from "../json/value.ts";
import { unkeyArrays } from "../json/keyed.ts";
import type { ArrayKeys } from "../json/keyed.ts";
import type { JsonValue } from "../json/value.ts";
import type { LayerName } from "../layers/select.ts";
import {
  addGitRemoval,
  moveGitKey,
  restoreGitKey,
  revertGitKey,
  sameGitConfig,
  setsNoGitKey,
} from "../merge/gitconfig.ts";
import {
  addRemoval,
  mergeJsonValues,
  mergeValues,
  parseJsonBytes,
  parseKeyedBytes,
} from "../merge/json.ts";
import type { JsonLayer } from "../merge/json.ts";
import { formatLine } from "../status.ts";
import { changeLines, changeMoveSources } from "./changes.ts";
import { gitListedKey } from "./settings.ts";
import type { MoveSource } from "./changes.ts";
import { withoutNewSettings } from "./groups.ts";
import type {
  FileStep,
  NewSettingLine,
  RunPlan,
  Snapshot,
  StepAction,
} from "./types.ts";

const ENCODER = new TextEncoder();
/** A repo layer file holds LF; the split writes json changes with it. */
const REPO_EOL = "\n";

const EMPTY_OBJECT: JsonValue = { kind: "object", entries: new Map() };
const WRITE_FAILURE = "cannot write repo file";
const REMOVE_FAILURE = "cannot remove from repo";
const ITEM_SUFFIX = "[]";
/** An ORPHAN line's start: the word, padded, before its label. */
const ORPHAN_PREFIX = formatLine("ORPHAN", "");

/** Whether every slot's file, when it has one, parses as JSON. */
function parseSlots(
  slots: readonly JsonLayer[],
  arrayKeys: ArrayKeys,
): Result<readonly (JsonValue | undefined)[], string> {
  const values: (JsonValue | undefined)[] = [];
  for (const slot of slots) {
    if (slot.bytes === undefined) {
      values.push(undefined);
      continue;
    }
    const parsed = parseKeyedBytes(slot.bytes, arrayKeys);
    if (parsed === undefined) {
      return { ok: false, error: `not valid JSON: ${slot.repoPath}` };
    }
    values.push(parsed);
  }
  return { ok: true, value: values };
}

/** The value at an object-key path, or undefined when the path leaves objects. */
function valueAt(
  root: JsonValue | undefined,
  segments: readonly string[],
): JsonValue | undefined {
  let current = root;
  for (const segment of segments) {
    if (current === undefined || current.kind !== "object") {
      return undefined;
    }
    current = current.entries.get(segment);
  }
  return current;
}

/** Whether `root` holds every key of `segments`, each inside an object. */
function hasKeyPath(
  root: JsonValue | undefined,
  segments: readonly string[],
): boolean {
  let current = root;
  for (const segment of segments) {
    if (current === undefined || current.kind !== "object") {
      return false;
    }
    current = current.entries.get(segment);
  }
  return current !== undefined;
}

/** A copy of `root` with the value at `segments` set to `replacement`,
 * creating missing parent objects. An existing key keeps its position. */
function setAt(
  root: JsonValue | undefined,
  segments: readonly string[],
  replacement: JsonValue,
): JsonValue {
  const head = segments[0];
  if (head === undefined) {
    return replacement;
  }
  const entries =
    root !== undefined && root.kind === "object"
      ? new Map(root.entries)
      : new Map<string, JsonValue>();
  entries.set(head, setAt(entries.get(head), segments.slice(1), replacement));
  return { kind: "object", entries };
}

/** A copy of `root` with the value at `segments` removed, keeping the empty
 * parent objects; a path that leaves objects leaves `root` as it is. */
function removeAt(root: JsonValue, segments: readonly string[]): JsonValue {
  const head = segments[0];
  if (head === undefined || root.kind !== "object") {
    return root;
  }
  const entries = new Map(root.entries);
  if (segments.length === 1) {
    entries.delete(head);
    return { kind: "object", entries };
  }
  const child = entries.get(head);
  if (child === undefined) {
    return root;
  }
  entries.set(head, removeAt(child, segments.slice(1)));
  return { kind: "object", entries };
}

/** A copy of `root` with the value at `segments` removed, pruning each parent
 * object the removal leaves empty, up to but not including the root. A path
 * that leaves objects leaves `root` as it is. */
function removeAtPruned(
  root: JsonValue,
  segments: readonly string[],
): JsonValue {
  const head = segments[0];
  if (head === undefined || root.kind !== "object") {
    return root;
  }
  const entries = new Map(root.entries);
  if (segments.length === 1) {
    entries.delete(head);
    return { kind: "object", entries };
  }
  const child = entries.get(head);
  if (child === undefined) {
    return root;
  }
  const pruned = removeAtPruned(child, segments.slice(1));
  if (pruned.kind === "object" && pruned.entries.size === 0) {
    entries.delete(head);
  } else {
    entries.set(head, pruned);
  }
  return { kind: "object", entries };
}

function withValue(
  slot: JsonLayer,
  value: JsonValue,
  eol: "\n" | "\r\n",
  arrayKeys: ArrayKeys,
): JsonLayer {
  return {
    name: slot.name,
    repoPath: slot.repoPath,
    bytes: ENCODER.encode(writeJson(unkeyArrays(value, arrayKeys), eol)),
  };
}

/** Whether a slot between the target and the source sets the key path, so
 * removing it from the source would change the merge. */
function betweenSetsKey(
  values: readonly (JsonValue | undefined)[],
  toIndex: number,
  fromIndex: number,
  segments: readonly string[],
): boolean {
  for (let index = toIndex + 1; index < fromIndex; index++) {
    if (hasKeyPath(values[index], segments)) {
      return true;
    }
  }
  return false;
}

/** Whether a slot between the target and the source holds the array item, so
 * removing it from the source would change the merge. */
function betweenSetsItem(
  values: readonly (JsonValue | undefined)[],
  toIndex: number,
  fromIndex: number,
  segments: readonly string[],
  item: JsonValue,
): boolean {
  for (let index = toIndex + 1; index < fromIndex; index++) {
    const array = valueAt(values[index], segments);
    if (
      array !== undefined &&
      array.kind === "array" &&
      array.items.some((existing) => jsonEqual(existing, item))
    ) {
      return true;
    }
  }
  return false;
}

/** The merge of the slots that hold a file, in layer order; a move must not
 * change it. A slot with no file contributes nothing. */
function mergeSlotValues(
  values: readonly (JsonValue | undefined)[],
): Result<JsonValue, string> {
  return mergeJsonValues(
    values.filter((value): value is JsonValue => value !== undefined),
  );
}

function rebuild(
  slots: readonly JsonLayer[],
  replacements: ReadonlyMap<number, JsonValue>,
  eol: "\n" | "\r\n",
  arrayKeys: ArrayKeys,
): readonly JsonLayer[] {
  const result: JsonLayer[] = [];
  for (let index = 0; index < slots.length; index++) {
    const slot = slots[index];
    if (slot === undefined) {
      continue;
    }
    const replacement = replacements.get(index);
    result.push(
      replacement === undefined
        ? slot
        : withValue(slot, replacement, eol, arrayKeys),
    );
  }
  return result;
}

/**
 * Moves one key or array item between two layer slots of a `json` file, per
 * the contract's "Move a change": a move to a narrower layer writes the value
 * into that layer without removing it from the wider one, so the narrower
 * layer overrides it; a move to a wider layer writes it into that layer and
 * removes it from the narrower one, unless a layer in between sets it. A
 * removal that empties a parent object prunes that object up to (but not
 * including) the root; an emptied array stays as an empty array. The merge of
 * every slot is the same before and after: a move whose merged result over
 * the slots in layer order would differ from the merge before it is refused.
 *
 * `path` is the new-setting path: object keys joined with ".", an array item
 * with a trailing "[]"; `keyPath` is the object keys that lead to the changed
 * value (for an item, to the array), which names a key holding a "." as one
 * segment. `item` names the one array item a `kind: "item"` move takes. Slots
 * are in layer order; a slot with no file yet can take the value and gets the
 * file. A source with no value (or no such item) at `keyPath`, a slot that
 * isn't valid JSON, or a layer not among `slots` is an error.
 */
export function moveJsonChange(
  slots: readonly JsonLayer[],
  path: string,
  keyPath: readonly string[],
  kind: "key" | "item",
  from: LayerName,
  to: LayerName,
  eol: "\n" | "\r\n",
  item?: JsonValue,
  arrayKeys: ArrayKeys = {},
): Result<readonly JsonLayer[], string> {
  const parsed = parseSlots(slots, arrayKeys);
  if (!parsed.ok) {
    return parsed;
  }
  const values = parsed.value;
  const fromIndex = slots.findIndex((slot) => slot.name === from);
  const toIndex = slots.findIndex((slot) => slot.name === to);
  if (fromIndex < 0) {
    return { ok: false, error: `no layer ${from}` };
  }
  if (toIndex < 0) {
    return { ok: false, error: `no layer ${to}` };
  }
  if (fromIndex === toIndex) {
    return { ok: true, value: slots };
  }

  if (kind === "item" ? !path.endsWith(ITEM_SUFFIX) : path === "") {
    const what = kind === "item" ? "array item" : "key";
    return { ok: false, error: `not a ${what} path: ${escapeControl(path)}` };
  }
  const sourceRoot = values[fromIndex];
  if (sourceRoot === undefined) {
    return { ok: false, error: `no value at ${escapeControl(path)}` };
  }
  const sourceValue = valueAt(sourceRoot, keyPath);
  if (sourceValue === undefined) {
    return { ok: false, error: `no value at ${escapeControl(path)}` };
  }

  const targetRoot = values[toIndex];
  const wider = toIndex < fromIndex;
  const replacements = new Map<number, JsonValue>();

  if (kind === "key") {
    // Narrower: the target is later in the merge, so its value wins; merge it
    // under the source value to keep the merged result and fill what it lacks.
    // Wider: the source value wins over the target's, so merge it on top to
    // keep keys only the target holds.
    const targetValue = valueAt(targetRoot, keyPath);
    const written =
      targetValue === undefined
        ? sourceValue
        : wider
          ? mergeValues(targetValue, sourceValue)
          : mergeValues(sourceValue, targetValue);
    replacements.set(toIndex, setAt(targetRoot, keyPath, written));
    if (wider && !betweenSetsKey(values, toIndex, fromIndex, keyPath)) {
      replacements.set(fromIndex, removeAtPruned(sourceRoot, keyPath));
    }
  } else {
    if (
      item === undefined ||
      sourceValue.kind !== "array" ||
      !sourceValue.items.some((existing) => jsonEqual(existing, item))
    ) {
      return { ok: false, error: `no value at ${escapeControl(path)}` };
    }
    const targetArray = valueAt(targetRoot, keyPath);
    const existing =
      targetArray !== undefined && targetArray.kind === "array"
        ? targetArray.items
        : [];
    if (!existing.some((other) => jsonEqual(other, item))) {
      replacements.set(
        toIndex,
        setAt(targetRoot, keyPath, {
          kind: "array",
          items: [...existing, item],
        }),
      );
    }
    if (wider && !betweenSetsItem(values, toIndex, fromIndex, keyPath, item)) {
      replacements.set(
        fromIndex,
        setAt(sourceRoot, keyPath, {
          kind: "array",
          items: sourceValue.items.filter((other) => !jsonEqual(other, item)),
        }),
      );
    }
  }

  const finalValues = values.map(
    (value, index) => replacements.get(index) ?? value,
  );
  const before = mergeSlotValues(values);
  if (!before.ok) {
    return before;
  }
  const after = mergeSlotValues(finalValues);
  if (!after.ok) {
    return after;
  }
  if (!jsonEqual(before.value, after.value)) {
    return {
      ok: false,
      error: `moving ${escapeControl(path)} to ${to} would change the merged result`,
    };
  }

  return { ok: true, value: rebuild(slots, replacements, eol, arrayKeys) };
}

/**
 * Moves a whole file (or an `import` side file) from one layer slot to
 * another: the target slot takes the source's bytes and the source becomes
 * empty, so the next export sees no file there.
 */
export function moveWholeFile(
  slots: readonly JsonLayer[],
  from: LayerName,
  to: LayerName,
): Result<readonly JsonLayer[], string> {
  const fromIndex = slots.findIndex((slot) => slot.name === from);
  const toIndex = slots.findIndex((slot) => slot.name === to);
  if (fromIndex < 0) {
    return { ok: false, error: `no layer ${from}` };
  }
  if (toIndex < 0) {
    return { ok: false, error: `no layer ${to}` };
  }
  if (fromIndex === toIndex) {
    return { ok: true, value: slots };
  }
  const source = slots[fromIndex];
  if (source === undefined) {
    return { ok: false, error: `no layer ${from}` };
  }
  if (source.bytes === undefined) {
    return { ok: false, error: `no file in ${from}` };
  }
  // The narrowest file wins: a narrower target that already has one, or a
  // file between a wider target and the source, would change the result.
  const wider = toIndex < fromIndex;
  if (
    !wider &&
    slots
      .slice(fromIndex + 1, toIndex + 1)
      .some((slot) => slot.bytes !== undefined)
  ) {
    return { ok: false, error: `a layer narrower than ${from} has the file` };
  }
  const keepSource =
    wider &&
    slots
      .slice(toIndex + 1, fromIndex)
      .some((slot) => slot.bytes !== undefined);
  const bytes = source.bytes;
  const result: JsonLayer[] = [];
  for (let index = 0; index < slots.length; index++) {
    const slot = slots[index];
    if (slot === undefined) {
      continue;
    }
    if (index === fromIndex) {
      result.push(
        keepSource
          ? slot
          : { name: slot.name, repoPath: slot.repoPath, bytes: undefined },
      );
    } else if (index === toIndex) {
      result.push({ name: slot.name, repoPath: slot.repoPath, bytes });
    } else {
      result.push(slot);
    }
  }
  return { ok: true, value: result };
}

/** The bytes the plan writes to `path`, or undefined when it writes none. */
export function plannedBytes(
  plan: RunPlan,
  path: string,
): Uint8Array | undefined {
  for (const step of plan.steps) {
    for (const item of step.actions) {
      if (item.action.kind === "writeRepo" && item.action.path === path) {
        return item.action.bytes;
      }
    }
  }
  return undefined;
}

function sameBytes(
  left: Uint8Array | undefined,
  right: Uint8Array | undefined,
): boolean {
  if (left === right) {
    return true;
  }
  if (
    left === undefined ||
    right === undefined ||
    left.length !== right.length
  ) {
    return false;
  }
  return left.every((byte, index) => byte === right[index]);
}

/** The `mkdir -p` of a new layer file's folder, as the export planner writes
 * one: a profile or machine layer new to this machine has no folder yet. */
function parentFolderActions(path: string): readonly StepAction[] {
  const slash = path.lastIndexOf("/");
  if (slash <= 0) {
    return [];
  }
  const parent = path.slice(0, slash);
  return [
    {
      action: { kind: "mkdir", path: parent },
      failure: `cannot create ${parent}`,
    },
  ];
}

/**
 * A plan whose writeRepo and removeRepo actions hold the layer slots' new
 * bytes: an action for a slot path is rewritten, a slot the plan did not write
 * gains one with the export planner's status line, and a slot a whole-file
 * move emptied is removed from the repo or dropped from the plan.
 */
export function withMovedSlots(
  plan: RunPlan,
  snapshot: Snapshot,
  slots: readonly JsonLayer[],
): RunPlan {
  let steps: FileStep[] = plan.steps.map((step) => ({
    ...step,
    actions: [...step.actions],
  }));
  const lines = [...plan.lines];
  const removedLines = new Set<number>();
  const additions: { readonly path: string; readonly bytes: Uint8Array }[] = [];

  for (const slot of slots) {
    const planned = plannedBytes(plan, slot.repoPath);
    const before = planned ?? snapshot.repoFiles.get(slot.repoPath);
    const bytes = slot.bytes;
    if (sameBytes(before, bytes)) {
      continue;
    }
    const index = steps.findIndex((step) =>
      step.actions.some(
        (item) =>
          item.action.kind === "writeRepo" &&
          item.action.path === slot.repoPath,
      ),
    );
    const plannedStep = steps[index];
    if (
      plannedStep !== undefined &&
      bytes !== undefined &&
      sameBytes(bytes, snapshot.repoFiles.get(slot.repoPath))
    ) {
      // The move put the repo's own bytes back: the write is gone.
      steps.splice(index, 1);
      removedLines.add(plannedStep.line);
      continue;
    }
    if (bytes !== undefined) {
      if (planned === undefined) {
        additions.push({ path: slot.repoPath, bytes });
        continue;
      }
      steps = steps.map((step) => ({
        ...step,
        actions: step.actions.map((item) =>
          item.action.kind === "writeRepo" && item.action.path === slot.repoPath
            ? { ...item, action: { ...item.action, bytes } }
            : item,
        ),
      }));
      continue;
    }
    // The slot is emptied by a whole-file move.
    if (planned === undefined) {
      continue;
    }
    const step = plannedStep;
    if (step === undefined) {
      continue;
    }
    if (snapshot.repoFiles.has(slot.repoPath)) {
      // The file leaves the repo, so the mkdir and chmod that would write it go.
      steps[index] = {
        ...step,
        actions: [
          {
            action: { kind: "removeRepo", path: slot.repoPath },
            failure: REMOVE_FAILURE,
          },
        ],
      };
      lines[step.line] = formatLine("REMOVED", slot.repoPath);
    } else {
      // Only the plan wrote the file: with no write left, the step is gone.
      steps.splice(index, 1);
      removedLines.add(step.line);
    }
  }

  const keptLines: string[] = [];
  const lineMap = new Map<number, number>();
  lines.forEach((line, index) => {
    if (removedLines.has(index)) {
      return;
    }
    lineMap.set(index, keptLines.length);
    keptLines.push(line);
  });
  let movedSteps = steps.map((step) => ({
    ...step,
    line: lineMap.get(step.line) ?? step.line,
  }));
  // A new line follows the entry's last one, so it reads with the entry rather
  // than after the orphan report at the end of the block.
  const slotPaths = new Set(slots.map((slot) => slot.repoPath));
  let lastSlotLine = -1;
  for (const step of movedSteps) {
    if (
      step.actions.some(
        (item) =>
          (item.action.kind === "writeRepo" ||
            item.action.kind === "removeRepo") &&
          slotPaths.has(item.action.path),
      )
    ) {
      lastSlotLine = Math.max(lastSlotLine, step.line);
    }
  }
  const orphanLine = keptLines.findIndex((line) =>
    line.startsWith(ORPHAN_PREFIX),
  );
  let insertAt =
    lastSlotLine >= 0
      ? lastSlotLine + 1
      : orphanLine >= 0
        ? orphanLine
        : keptLines.length;
  for (const addition of additions) {
    const word = snapshot.repoFiles.has(addition.path) ? "MODIFIED" : "ADDED";
    keptLines.splice(insertAt, 0, formatLine(word, addition.path));
    movedSteps = movedSteps.map((step) =>
      step.line >= insertAt ? { ...step, line: step.line + 1 } : step,
    );
    movedSteps.push({
      label: addition.path,
      line: insertAt,
      counted: true,
      actions: [
        ...parentFolderActions(addition.path),
        {
          action: {
            kind: "writeRepo",
            path: addition.path,
            bytes: addition.bytes,
          },
          failure: WRITE_FAILURE,
        },
      ],
    });
    insertAt++;
  }
  return { ...plan, steps: movedSteps, lines: keptLines };
}

/**
 * Contract "Move a change": the export plan `plan` with its block line `line`
 * (1-based, as the block numbers it) moved to layer `to`. A json key or array
 * item goes through `moveJsonChange`, a whole file or `import` side file
 * through `moveWholeFile`; the slot bytes they return become the plan's
 * writeRepo and removeRepo actions. A line out of range, or a target layer the
 * entry has no slot for, is an error; the same layer leaves the plan as it is.
 */
export function applyMove(
  plan: RunPlan,
  snapshot: Snapshot,
  line: number,
  to: LayerName,
): Result<RunPlan, string> {
  const sources = changeMoveSources(plan, snapshot);
  const source = sources[line - 1];
  if (line < 1 || source === undefined) {
    return { ok: false, error: `no change on line ${line}` };
  }
  if (to === source.layer) {
    return { ok: true, value: plan };
  }
  // shortcut: a removed setting or file has nothing left to place in another
  // layer, so it can't move; the contract doesn't say (design "Open").
  if (changeLines(plan, snapshot)[line - 1]?.kind === "-") {
    return {
      ok: false,
      error: `change ${line} removes a setting; it can't move.`,
    };
  }
  const slots: JsonLayer[] = source.entry.slots.map((slot) => ({
    name: slot.name,
    repoPath: slot.repoPath,
    bytes:
      plannedBytes(plan, slot.repoPath) ??
      snapshot.repoFiles.get(slot.repoPath),
  }));

  let moved: Result<readonly JsonLayer[], string>;
  if (source.kind === "whole") {
    moved = moveWholeFile(slots, source.layer, to);
  } else {
    const path = source.path;
    if (path === undefined) {
      return { ok: false, error: `no path for the change on line ${line}` };
    }
    moved =
      source.entry.entry.merge === "gitconfig"
        ? moveGitKey(
            slots,
            path,
            source.layer,
            to,
            gitListedKey(path, snapshot.values),
          )
        : moveJsonChange(
            slots,
            path,
            source.keyPath,
            source.kind,
            source.layer,
            to,
            REPO_EOL,
            source.item,
            source.entry.entry.arrayKeys ?? {},
          );
  }
  if (!moved.ok) {
    return moved;
  }
  const order = slots.map((slot) => slot.name);
  const narrower = order.indexOf(to) > order.indexOf(source.layer);
  const result = narrower
    ? sourceAsInRepo(moved.value, source, snapshot)
    : { ok: true as const, value: moved.value };
  if (!result.ok) {
    return result;
  }
  const kept =
    source.kind === "whole" ||
    (source.entry.entry.merge !== "json" &&
      source.entry.entry.merge !== "gitconfig")
      ? result.value
      : withoutEmptiedNewFiles(
          result.value,
          snapshot,
          source.entry.entry.merge,
        );
  return { ok: true, value: withMovedSlots(plan, snapshot, kept) };
}

function isEmptyObject(value: JsonValue | undefined): boolean {
  return (
    value !== undefined && value.kind === "object" && value.entries.size === 0
  );
}

/**
 * Contract "Move a change": a move that removes the last key of an object
 * removes the emptied object too, so a json layer file only the plan created
 * that a move leaves as `{}` isn't written at all. A gitconfig layer file the
 * plan created that a move leaves with no key and no removal isn't either.
 */
function withoutEmptiedNewFiles(
  slots: readonly JsonLayer[],
  snapshot: Snapshot,
  merge: MergeType,
): readonly JsonLayer[] {
  return slots.map((slot) => {
    if (slot.bytes === undefined || snapshot.repoFiles.has(slot.repoPath)) {
      return slot;
    }
    const emptied =
      merge === "gitconfig"
        ? setsNoGitKey(slot.bytes)
        : isEmptyObject(parseJsonBytes(slot.bytes));
    return emptied ? { ...slot, bytes: undefined } : slot;
  });
}

/**
 * Contract "Move a change": a change moved to a narrower group is "left as it
 * was" in the old layer, as the repo holds it, so the machines the new group
 * leaves out don't receive it. The narrower layer overrides it on this
 * machine, so the merge here stays the same.
 */
function sourceAsInRepo(
  slots: readonly JsonLayer[],
  source: MoveSource,
  snapshot: Snapshot,
): Result<readonly JsonLayer[], string> {
  const arrayKeys = source.entry.entry.arrayKeys ?? {};
  const repoBytes = snapshot.repoFiles.get(source.repoPath);
  const result: JsonLayer[] = [];
  for (const slot of slots) {
    if (slot.name !== source.layer) {
      result.push(slot);
      continue;
    }
    if (source.kind === "whole" || slot.bytes === undefined) {
      result.push({ ...slot, bytes: repoBytes });
      continue;
    }
    if (source.entry.entry.merge === "gitconfig") {
      const reverted =
        source.path === undefined
          ? undefined
          : revertGitKey(slot.bytes, repoBytes, source.path);
      if (reverted === undefined) {
        return { ok: false, error: `not valid git config: ${slot.repoPath}` };
      }
      // A layer back to the repo's keys keeps the repo's bytes.
      result.push({
        ...slot,
        bytes:
          repoBytes !== undefined && sameGitConfig(reverted, repoBytes)
            ? repoBytes
            : reverted,
      });
      continue;
    }
    const current = parseKeyedBytes(slot.bytes, arrayKeys);
    const original =
      repoBytes === undefined ? undefined : parseKeyedBytes(repoBytes, arrayKeys);
    const path = source.path;
    if (current === undefined || path === undefined) {
      return { ok: false, error: `not valid JSON: ${slot.repoPath}` };
    }
    const segments = source.keyPath;
    let reverted: JsonValue;
    if (source.kind === "key") {
      const before = valueAt(original, segments);
      reverted =
        before === undefined
          ? removeAt(current, segments)
          : setAt(current, segments, before);
    } else {
      const item = source.item;
      const array = valueAt(current, segments);
      const before = valueAt(original, segments);
      const keep =
        before !== undefined &&
        before.kind === "array" &&
        item !== undefined &&
        before.items.some((other) => jsonEqual(other, item));
      reverted =
        keep ||
        item === undefined ||
        array === undefined ||
        array.kind !== "array"
          ? current
          : setAt(current, segments, {
              kind: "array",
              items: array.items.filter((other) => !jsonEqual(other, item)),
            });
    }
    result.push(withValue(slot, reverted, REPO_EOL, arrayKeys));
  }
  return { ok: true, value: result };
}

/** What `keepInProfile` left: the plan, the changes it kept in the profile and
 * the shared settings this machine lacked, which stay in their layers. */
export interface KeptInProfile {
  readonly plan: RunPlan;
  readonly kept: number;
  readonly added: number;
}

/** The entry's slots with the bytes `plan` writes, else the repo's. */
function plannedSlots(
  plan: RunPlan,
  snapshot: Snapshot,
  source: MoveSource,
): JsonLayer[] {
  return source.entry.slots.map((slot) => ({
    name: slot.name,
    repoPath: slot.repoPath,
    bytes:
      plannedBytes(plan, slot.repoPath) ??
      snapshot.repoFiles.get(slot.repoPath),
  }));
}

/**
 * The slots with the removal `source` stands for undone in its layer: a key
 * gets the repo's value back, an array item is added back, a whole file gets
 * the repo's bytes.
 */
function restoreRemoved(
  slots: readonly JsonLayer[],
  source: MoveSource,
  snapshot: Snapshot,
): Result<readonly JsonLayer[], string> {
  const arrayKeys = source.entry.entry.arrayKeys ?? {};
  const result: JsonLayer[] = [];
  for (const slot of slots) {
    const repoBytes = snapshot.repoFiles.get(slot.repoPath);
    if (slot.name !== source.layer) {
      result.push(slot);
      continue;
    }
    if (source.kind === "whole" || slot.bytes === undefined) {
      result.push({ ...slot, bytes: repoBytes });
      continue;
    }
    if (source.entry.entry.merge === "gitconfig") {
      const restored =
        repoBytes === undefined || source.path === undefined
          ? undefined
          : restoreGitKey(slot.bytes, repoBytes, source.path);
      if (restored === undefined) {
        return { ok: false, error: `not valid git config: ${slot.repoPath}` };
      }
      result.push({ ...slot, bytes: restored });
      continue;
    }
    const current = parseKeyedBytes(slot.bytes, arrayKeys);
    const original =
      repoBytes === undefined ? undefined : parseKeyedBytes(repoBytes, arrayKeys);
    if (current === undefined) {
      return { ok: false, error: `not valid JSON: ${slot.repoPath}` };
    }
    let restored = current;
    if (source.kind === "key") {
      const before = valueAt(original, source.keyPath);
      if (before !== undefined) {
        restored = setAt(current, source.keyPath, before);
      }
    } else if (source.item !== undefined) {
      const item = source.item;
      const array = valueAt(current, source.keyPath);
      const items =
        array !== undefined && array.kind === "array" ? array.items : [];
      if (!items.some((other) => jsonEqual(other, item))) {
        const before = valueAt(original, source.keyPath);
        restored = setAt(current, source.keyPath, {
          kind: "array",
          items: withItemInPlace(
            items,
            item,
            before !== undefined && before.kind === "array" ? before.items : [],
          ),
        });
      }
    }
    result.push(withValue(slot, restored, REPO_EOL, arrayKeys));
  }
  return { ok: true, value: result };
}

/**
 * `items` with `item` added back where the repo's array `original` has it:
 * before the first item that follows it there and is still in `items`, else at
 * the end. A layer that lost an item from the middle of an array then equals
 * the repo's again, so `p` writes no reordered shared file.
 */
function withItemInPlace(
  items: readonly JsonValue[],
  item: JsonValue,
  original: readonly JsonValue[],
): readonly JsonValue[] {
  const from = original.findIndex((other) => jsonEqual(other, item));
  if (from >= 0) {
    for (const next of original.slice(from + 1)) {
      const at = items.findIndex((other) => jsonEqual(other, next));
      if (at >= 0) {
        return [...items.slice(0, at), item, ...items.slice(at)];
      }
    }
  }
  return [...items, item];
}

/** The slots with each layer but `keep` whose value equals the repo's put back
 * to the repo's own bytes, so a layer the moves left as it was gets no write
 * that only reformats it. */
function repoBytesWhereEqual(
  slots: readonly JsonLayer[],
  snapshot: Snapshot,
  keep: LayerName,
  merge: MergeType,
): readonly JsonLayer[] {
  return slots.map((slot) => {
    const repoBytes = snapshot.repoFiles.get(slot.repoPath);
    if (
      slot.name === keep ||
      slot.bytes === undefined ||
      repoBytes === undefined
    ) {
      return slot;
    }
    if (merge === "gitconfig") {
      return sameGitConfig(slot.bytes, repoBytes)
        ? { ...slot, bytes: repoBytes }
        : slot;
    }
    const planned = parseJsonBytes(slot.bytes);
    const original = parseJsonBytes(repoBytes);
    return planned !== undefined &&
      original !== undefined &&
      jsonEqual(planned, original)
      ? { ...slot, bytes: repoBytes }
      : slot;
  });
}

/**
 * Contract "No sync point, interactive", `p`: the export plan with every change
 * of the entry whose layer `file` is moved to the profile layer, in line order,
 * and every `-` change undone, so nothing is removed from any layer. `kept`
 * counts the changes now in the profile, `added` the removals undone: the
 * shared settings the import then writes on this machine. A file with no
 * changes leaves the plan as it is.
 */
export function keepInProfile(
  plan: RunPlan,
  snapshot: Snapshot,
  file: string,
): Result<KeptInProfile, string> {
  const ofFile = (source: MoveSource): boolean =>
    source.entry.slots.some((slot) => slot.repoPath === file);
  const firstLines = changeLines(plan, snapshot);
  const firstSources = changeMoveSources(plan, snapshot);
  let kept = 0;
  let added = 0;
  firstSources.forEach((source, index) => {
    if (!ofFile(source)) {
      return;
    }
    if (firstLines[index]?.kind === "-") {
      added += 1;
    } else {
      kept += 1;
    }
  });
  let current = plan;
  // Each pass moves or undoes one change, so the file's line count bounds the
  // passes; a change that stays put after its pass is an error, not a loop.
  for (let pass = 0; pass <= kept + added; pass++) {
    const lines = changeLines(current, snapshot);
    const sources = changeMoveSources(current, snapshot);
    const at = sources.findIndex(
      (source, index) =>
        ofFile(source) &&
        (source.layer !== "profile" || lines[index]?.kind === "-"),
    );
    const source = sources[at];
    if (source === undefined) {
      const entrySource = firstSources.find(ofFile);
      if (entrySource === undefined) {
        return { ok: true, value: { plan: current, kept, added } };
      }
      const slots = repoBytesWhereEqual(
        plannedSlots(current, snapshot, entrySource),
        snapshot,
        "profile",
        entrySource.entry.entry.merge,
      );
      return {
        ok: true,
        value: {
          plan: withMovedSlots(current, snapshot, slots),
          kept,
          added,
        },
      };
    }
    if (lines[at]?.kind === "-") {
      const restored = restoreRemoved(
        plannedSlots(current, snapshot, source),
        source,
        snapshot,
      );
      if (!restored.ok) {
        return restored;
      }
      current = withMovedSlots(current, snapshot, restored.value);
      continue;
    }
    const moved = applyMove(current, snapshot, at + 1, "profile");
    if (!moved.ok) {
      return moved;
    }
    current = moved.value;
  }
  return { ok: false, error: `could not keep ${file} in the profile` };
}

/** The merges a narrowing moves (Decided 3 of the profile-isolation plan,
 * Decided 2 of its phase 4): a json key or item, a git config key, a whole
 * file and an `import` side file. A `dir` entry's files have no profile copy
 * to move to. */
const NARROWED_MERGES: ReadonlySet<string> = new Set([
  "json",
  "gitconfig",
  "whole",
  "import",
]);

/** The merges whose shared removals a work profile's push asks about: the
 * narrowed ones; gitconfig keeps a removal with its own marker. */
const ASKED_REMOVAL_MERGES: ReadonlySet<string> = NARROWED_MERGES;

/** Contract "Move a change": the line after the first block when a work
 * profile's narrowing moved `moved` changes, and the blank line after it. */
export function keptInProfileLines(
  profile: string | undefined,
  moved: number,
): readonly string[] {
  if (moved === 0 || profile === undefined) {
    return [];
  }
  return [
    `  Kept in profile ${profile}: ${moved} change(s) to shared settings; move one to send it wider.`,
    "",
  ];
}

/** What the narrowing reads: the record's profile name and the profile's
 * reach (contract "Profile reach"). */
interface ReachSource {
  readonly record?: { readonly profile: string };
  readonly profile?: { readonly reach: Reach };
}

/** Contract "Move a change": the profile a record's push narrows to, or
 * undefined for a profile whose reach is `all`, or no record: its push sends
 * changes as they are. A profile this run didn't read gets its name's default
 * reach. */
export function narrowedProfile(source: ReachSource): string | undefined {
  const name = source.record?.profile;
  if (name === undefined) {
    return undefined;
  }
  const reach = source.profile?.reach ?? defaultReach(name);
  return reach === "profile" ? name : undefined;
}

/** What `narrowToProfile` left: the plan and the changes it moved. */
export interface Narrowed {
  readonly plan: RunPlan;
  readonly moved: number;
}

/**
 * Contract "Move a change", a work machine narrows by default: with a record
 * whose profile's reach is `profile`, every change line in the base or OS layer
 * that isn't a removal, of a json, gitconfig, whole or import entry, is moved to the
 * profile layer through `applyMove`. The
 * answered new settings (`settings`) keep the group they were given. A move's
 * refusal stops the narrowing with its error, so nothing is sent wider
 * silently. Any other record, or none, leaves the plan as it is.
 */
export function narrowToProfile(
  plan: RunPlan,
  snapshot: Snapshot,
  settings: readonly NewSettingLine[] = [],
): Result<Narrowed, string> {
  const profile = narrowedProfile(snapshot);
  if (profile === undefined) {
    return { ok: true, value: { plan, moved: 0 } };
  }
  const nextShared = (current: RunPlan): number => {
    const all = changeLines(current, snapshot);
    const sources = changeMoveSources(current, snapshot);
    const shown = new Set(withoutNewSettings(all, settings));
    return all.findIndex(
      (line, index) =>
        shown.has(line) &&
        line.kind !== "-" &&
        (line.layer === "base" || line.layer === "os") &&
        NARROWED_MERGES.has(sources[index]?.entry.entry.merge ?? ""),
    );
  };
  const total = changeLines(plan, snapshot).length;
  let current = plan;
  let moved = 0;
  // A narrower move leaves the old layer as the repo holds it, so each pass
  // takes one line out of the shared groups; the line count bounds the passes.
  for (let pass = 0; pass <= total; pass++) {
    const at = nextShared(current);
    if (at === -1) {
      return { ok: true, value: { plan: current, moved } };
    }
    const result = applyMove(current, snapshot, at + 1, "profile");
    if (!result.ok) {
      return result;
    }
    current = result.value;
    moved += 1;
  }
  return {
    ok: false,
    error: `could not keep the changes in profile ${profile}`,
  };
}

/** One removal a work profile's push asks about: where it is among the block's
 * shown lines, the shared layer it removes from, and the setting it names. */
export interface SharedRemoval {
  /** The line's index in `withoutNewSettings(changeLines(plan), settings)`. */
  readonly at: number;
  readonly layer: "base" | "os";
  /** The key path, an array's path ending in `[]`, or the file for a whole
   * file. */
  readonly path: string;
  /** The change the line stands for. */
  readonly source: MoveSource;
}

/** A removal's identity across plans: its layer file and its path. */
export function sharedRemovalId(removal: SharedRemoval): string {
  return `${removal.source.repoPath}\u0000${removal.path}`;
}

/**
 * Contract "Move a change", a work machine doesn't remove a shared setting by
 * accident: with a record whose profile's reach is `profile`, every shown removal
 * (`-`) in the base or OS layer of a json, whole, import or gitconfig entry, in line
 * order. A removal can't move, so the push asks before sending it. Any other
 * record, or none, has none.
 */
export function sharedRemovals(
  plan: RunPlan,
  snapshot: Snapshot,
  settings: readonly NewSettingLine[] = [],
): readonly SharedRemoval[] {
  const profile = narrowedProfile(snapshot);
  if (profile === undefined) {
    return [];
  }
  const all = changeLines(plan, snapshot);
  const sources = changeMoveSources(plan, snapshot);
  const found: SharedRemoval[] = [];
  withoutNewSettings(all, settings).forEach((line, at) => {
    const source = sources[all.indexOf(line)];
    if (
      line.kind !== "-" ||
      (line.layer !== "base" && line.layer !== "os") ||
      source === undefined ||
      !ASKED_REMOVAL_MERGES.has(source.entry.entry.merge)
    ) {
      return;
    }
    found.push({
      at,
      layer: line.layer,
      path: source.path ?? line.file,
      source,
    });
  });
  return found;
}

/** `current` with the key or item a removal took out of the layer put back as
 * the repo holds it; an item goes back at its old position. */
function restoredValue(
  current: JsonValue,
  original: JsonValue | undefined,
  source: MoveSource,
): JsonValue {
  const segments = source.keyPath;
  const before = valueAt(original, segments);
  if (before === undefined) {
    return current;
  }
  const item = source.item;
  if (source.kind === "key" || item === undefined) {
    return setAt(current, segments, before);
  }
  const array = valueAt(current, segments);
  const items =
    array !== undefined && array.kind === "array" ? array.items : [];
  if (
    before.kind !== "array" ||
    items.some((other) => jsonEqual(other, item))
  ) {
    return current;
  }
  const position = before.items.findIndex((other) => jsonEqual(other, item));
  const at = Math.min(Math.max(position, 0), items.length);
  return setAt(current, segments, {
    kind: "array",
    items: [...items.slice(0, at), item, ...items.slice(at)],
  });
}

/** One json removal kept for the profile: the shared layer keeps the key or
 * item, and the profile layer gains a `mksync:remove` item for it. */
function keepRemoval(
  plan: RunPlan,
  snapshot: Snapshot,
  source: MoveSource,
): Result<RunPlan, string> {
  const arrayKeys = source.entry.entry.arrayKeys ?? {};
  const slots = plannedSlots(plan, snapshot, source);
  const result: JsonLayer[] = [];
  for (const slot of slots) {
    if (slot.name !== source.layer && slot.name !== "profile") {
      result.push(slot);
      continue;
    }
    const current =
      slot.bytes === undefined ? undefined : parseKeyedBytes(slot.bytes, arrayKeys);
    if (slot.bytes !== undefined && current === undefined) {
      return { ok: false, error: `not valid JSON: ${slot.repoPath}` };
    }
    if (slot.name === "profile") {
      const marked = addRemoval(current, source.keyPath, source.item);
      if (marked === undefined) {
        return {
          ok: false,
          error: `${slot.repoPath} can't hold a mksync:remove item`,
        };
      }
      result.push(withValue(slot, marked, REPO_EOL, arrayKeys));
      continue;
    }
    const repoBytes = snapshot.repoFiles.get(slot.repoPath);
    const original =
      repoBytes === undefined ? undefined : parseKeyedBytes(repoBytes, arrayKeys);
    const restored = restoredValue(current ?? EMPTY_OBJECT, original, source);
    // A layer back to the repo's value keeps the repo's bytes, so its write
    // goes from the plan even when the repo file isn't in mksync's layout.
    result.push(
      original !== undefined && jsonEqual(restored, original)
        ? { ...slot, bytes: repoBytes }
        : withValue(slot, restored, REPO_EOL, arrayKeys),
    );
  }
  return { ok: true, value: withMovedSlots(plan, snapshot, result) };
}

/** One gitconfig removal kept for the profile: the shared layer gets the
 * key's lines back as the repo holds them, and the profile layer gains a
 * `#mksync:remove` line in the key's section. */
function keepGitRemoval(
  plan: RunPlan,
  snapshot: Snapshot,
  source: MoveSource,
): Result<RunPlan, string> {
  const original = snapshot.repoFiles.get(source.repoPath);
  const path = source.path;
  if (original === undefined || path === undefined) {
    return { ok: false, error: `no layer holds ${source.repoPath}` };
  }
  const result: JsonLayer[] = [];
  for (const slot of plannedSlots(plan, snapshot, source)) {
    if (slot.name === "profile") {
      const marked = addGitRemoval(slot.bytes, original, path);
      if (marked === undefined) {
        return {
          ok: false,
          error: `${slot.repoPath} can't hold a #mksync:remove line`,
        };
      }
      result.push({ ...slot, bytes: marked });
      continue;
    }
    if (slot.name !== source.layer) {
      result.push(slot);
      continue;
    }
    const restored =
      slot.bytes === undefined
        ? original
        : restoreGitKey(slot.bytes, original, path);
    if (restored === undefined) {
      return { ok: false, error: `not valid git config: ${slot.repoPath}` };
    }
    // A layer back to the repo's keys keeps the repo's bytes.
    result.push({
      ...slot,
      bytes: sameGitConfig(restored, original) ? original : restored,
    });
  }
  return { ok: true, value: withMovedSlots(plan, snapshot, result) };
}

/**
 * Contract "Move a change": the plan with each shared removal `ids` names (by
 * `sharedRemovalId`) kept for the work profile, so the other machines keep the
 * setting: its shared layer is left as the repo holds it and the profile
 * layer's file gains a `mksync:remove` item (a `#mksync:remove` line for a
 * gitconfig entry), created with `ADDED` when the
 * profile has none. A whole file has no marker: one named is an error.
 */
export function keepSharedRemovals(
  plan: RunPlan,
  snapshot: Snapshot,
  settings: readonly NewSettingLine[],
  ids: ReadonlySet<string>,
): Result<RunPlan, string> {
  let current = plan;
  const done = new Set<string>();
  // Each pass keeps one removal, so the number of ids bounds the passes.
  for (let pass = 0; pass <= ids.size; pass++) {
    const next = sharedRemovals(current, snapshot, settings).find((removal) => {
      const id = sharedRemovalId(removal);
      return ids.has(id) && !done.has(id);
    });
    if (next === undefined) {
      return { ok: true, value: current };
    }
    done.add(sharedRemovalId(next));
    if (next.source.kind === "whole") {
      return {
        ok: false,
        error: `${next.path} is a whole file; it has no mksync:remove`,
      };
    }
    const kept =
      next.source.entry.entry.merge === "gitconfig"
        ? keepGitRemoval(current, snapshot, next.source)
        : keepRemoval(current, snapshot, next.source);
    if (!kept.ok) {
      return kept;
    }
    current = kept.value;
  }
  return { ok: true, value: current };
}
