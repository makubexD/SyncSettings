import type { Result } from "../config/types.ts";
import { jsonEqual, parseJson, writeJson } from "../json/value.ts";
import type { JsonValue } from "../json/value.ts";
import { keyArrays, keyedPathText, unkeyArrays } from "../json/keyed.ts";
import type { ArrayKeys } from "../json/keyed.ts";
import type { LayerName } from "../layers/select.ts";
import type { LayerChange, LayerFile, NewSetting } from "./types.ts";

export type { LayerName };
export type { NewSetting };

const NO_LAYERS = "mergeJsonValues needs at least one layer";

function mergeObjectValues(
  earlier: ReadonlyMap<string, JsonValue>,
  later: ReadonlyMap<string, JsonValue>,
): JsonValue {
  const entries = new Map<string, JsonValue>(earlier);
  for (const [key, value] of later) {
    const earlierValue = entries.get(key);
    entries.set(
      key,
      earlierValue === undefined ? value : mergeValues(earlierValue, value),
    );
  }
  return { kind: "object", entries };
}

function mergeArrayValues(
  earlier: readonly JsonValue[],
  later: readonly JsonValue[],
): JsonValue {
  const items = [...earlier];
  for (const item of later) {
    if (!items.some((existing) => jsonEqual(existing, item))) {
      items.push(item);
    }
  }
  return { kind: "array", items };
}

/** Merges one value over another by the design's rules 1 to 3, as
 * `mergeJsonValues` does for each layer, with no `mksync:remove` handling: for
 * values below a layer's top level. */
export function mergeValues(earlier: JsonValue, later: JsonValue): JsonValue {
  if (earlier.kind === "object" && later.kind === "object") {
    return mergeObjectValues(earlier.entries, later.entries);
  }
  if (earlier.kind === "array" && later.kind === "array") {
    return mergeArrayValues(earlier.items, later.items);
  }
  return later;
}

/** The top-level key a layer other than the base removes earlier layers'
 * keys and array items with (contract "Layers", json). */
export const REMOVE_MARKER = "mksync:remove";

/** The note a marker in the base, or one of the wrong shape, stops with. */
export const BAD_REMOVE_MARKER =
  'mksync:remove needs a list of {"key": [...]} items';

/** The base layer's label; `base` is a reserved profile and machine name, so
 * no other layer has it. */
const BASE_LABEL = "base";

const MARKER_KEY_FIELD = "key";
const MARKER_ITEM_FIELD = "item";

/** One `mksync:remove` item: the key at `key`, or, with `item`, that item of
 * the array at `key`, matched by value. */
export interface Removal {
  readonly key: readonly string[];
  readonly item?: JsonValue;
}

/** A layer's value with its marker taken out, and the marker's removals. */
export interface LayerRemovals {
  readonly value: JsonValue;
  readonly removals: readonly Removal[];
}

function readRemoval(value: JsonValue): Removal | undefined {
  if (value.kind !== "object") {
    return undefined;
  }
  for (const field of value.entries.keys()) {
    if (field !== MARKER_KEY_FIELD && field !== MARKER_ITEM_FIELD) {
      return undefined;
    }
  }
  const key = value.entries.get(MARKER_KEY_FIELD);
  if (key === undefined || key.kind !== "array" || key.items.length === 0) {
    return undefined;
  }
  const segments: string[] = [];
  for (const segment of key.items) {
    if (segment.kind !== "string") {
      return undefined;
    }
    segments.push(segment.value);
  }
  const item = value.entries.get(MARKER_ITEM_FIELD);
  return item === undefined ? { key: segments } : { key: segments, item };
}

/**
 * Splits a layer's `mksync:remove` from its own keys. A layer that isn't an
 * object, or has no marker, has no removals. A marker that isn't an array of
 * `{"key": [<segments>]}` and `{"key": [<segments>], "item": <value>}`, with
 * at least one string segment and no other field, is `BAD_REMOVE_MARKER`.
 */
export function readRemovals(value: JsonValue): Result<LayerRemovals, string> {
  if (value.kind !== "object") {
    return { ok: true, value: { value, removals: [] } };
  }
  const marker = value.entries.get(REMOVE_MARKER);
  if (marker === undefined) {
    return { ok: true, value: { value, removals: [] } };
  }
  if (marker.kind !== "array") {
    return { ok: false, error: BAD_REMOVE_MARKER };
  }
  const removals: Removal[] = [];
  for (const entry of marker.items) {
    const removal = readRemoval(entry);
    if (removal === undefined) {
      return { ok: false, error: BAD_REMOVE_MARKER };
    }
    removals.push(removal);
  }
  const entries = new Map(value.entries);
  entries.delete(REMOVE_MARKER);
  return { ok: true, value: { value: { kind: "object", entries }, removals } };
}

/** `merged` with each removal taken out; one naming a key or item `merged`
 * doesn't hold changes nothing. */
function applyRemovals(
  merged: JsonValue,
  removals: readonly Removal[],
): JsonValue {
  let result = merged;
  for (const removal of removals) {
    if (removal.item === undefined) {
      result = removeKeyPath(result, removal.key);
      continue;
    }
    const item = removal.item;
    const array = getAtPath(result, removal.key);
    if (array === undefined || array.kind !== "array") {
      continue;
    }
    const kept = array.items.filter((existing) => !jsonEqual(existing, item));
    if (kept.length !== array.items.length) {
      result = setKeyPath(result, removal.key, { kind: "array", items: kept });
    }
  }
  return result;
}

/**
 * `layer` with a `mksync:remove` item for the key at `segments`, or, with
 * `item`, for that item of the array there; push writes it into a profile
 * layer. The marker key is added last when the layer has none, and an equal
 * item already there isn't repeated. A missing layer is the empty object.
 * Undefined when the layer isn't an object or its marker isn't an array: no
 * marker can go there.
 */
export function addRemoval(
  layer: JsonValue | undefined,
  segments: readonly string[],
  item?: JsonValue,
): JsonValue | undefined {
  const value = layer ?? EMPTY_OBJECT;
  if (value.kind !== "object") {
    return undefined;
  }
  const marker = value.entries.get(REMOVE_MARKER);
  if (marker !== undefined && marker.kind !== "array") {
    return undefined;
  }
  const existing = marker?.items ?? [];
  const fields = new Map<string, JsonValue>([
    [
      MARKER_KEY_FIELD,
      {
        kind: "array",
        items: segments.map((segment) => ({ kind: "string", value: segment })),
      },
    ],
  ]);
  if (item !== undefined) {
    fields.set(MARKER_ITEM_FIELD, item);
  }
  const removal: JsonValue = { kind: "object", entries: fields };
  if (existing.some((entry) => jsonEqual(entry, removal))) {
    return value;
  }
  const entries = new Map(value.entries);
  entries.set(REMOVE_MARKER, { kind: "array", items: [...existing, removal] });
  return { kind: "object", entries };
}

/**
 * Merges parsed layer values in layer order (base, OS, profile, machine), per
 * the design's rules 1 to 3: objects merge key by key, a later value wins
 * unless both values are objects; arrays collect the base's items in order,
 * then each later layer's items that aren't equal to one already there. Key
 * order is the earliest layer's, then keys only later layers have in their
 * order; a key a later layer replaces keeps its position.
 *
 * Each layer's `mksync:remove` is taken out of it; a later layer's removals
 * come out of the result so far before its own keys merge, so a still later
 * layer can set the key again. The first layer's marker has nothing to remove.
 * A marker of the wrong shape is the error `BAD_REMOVE_MARKER`; `mergeJson`
 * also refuses one in the base.
 *
 * @throws RangeError when `layers` is empty; a caller always has a layer.
 */
export function mergeJsonValues(
  layers: readonly JsonValue[],
): Result<JsonValue, string> {
  const first = layers[0];
  if (first === undefined) {
    throw new RangeError(NO_LAYERS);
  }
  const firstRead = readRemovals(first);
  if (!firstRead.ok) {
    return firstRead;
  }
  let merged = firstRead.value.value;
  for (let index = 1; index < layers.length; index++) {
    const layer = layers[index];
    if (layer === undefined) {
      continue;
    }
    const read = readRemovals(layer);
    if (!read.ok) {
      return read;
    }
    merged = mergeValues(
      applyRemovals(merged, read.value.removals),
      read.value.value,
    );
  }
  return { ok: true, value: merged };
}

function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Invalid UTF-8 counts as not JSON, for a layer and for the local file.
    return undefined;
  }
}

/** The JSON value a file holds, or undefined when it isn't valid UTF-8 JSON. */
export function parseJsonBytes(bytes: Uint8Array): JsonValue | undefined {
  const text = decodeUtf8(bytes);
  if (text === undefined) {
    return undefined;
  }
  const parsed = parseJson(text);
  return parsed.ok ? parsed.value : undefined;
}

/** `bytes` parsed as `parseJsonBytes` does, with the keyed arrays keyed
 * (contract "json entries, item keys"); undefined when either step fails. */
export function parseKeyedBytes(
  bytes: Uint8Array,
  arrayKeys: ArrayKeys,
): JsonValue | undefined {
  const parsed = parseJsonBytes(bytes);
  if (parsed === undefined) {
    return undefined;
  }
  const keyed = keyArrays(parsed, arrayKeys);
  return keyed.ok ? keyed.value : undefined;
}

function hasRemoveMarker(value: JsonValue): boolean {
  return value.kind === "object" && value.entries.has(REMOVE_MARKER);
}

function parseLayer(
  layer: LayerFile,
  arrayKeys: ArrayKeys,
): Result<JsonValue, string> {
  const parsed = parseJsonBytes(layer.bytes);
  return parsed === undefined
    ? { ok: false, error: `not valid JSON: ${layer.repoPath}` }
    : keyArrays(parsed, arrayKeys);
}

/**
 * Fills `localOnlyKeys` from the local file. A key the local file's object
 * holds takes its local value, at the merged position when the merge has the
 * key and appended at the end otherwise; a key it doesn't hold stays out, as
 * the machine left it unset (Claude Code drops `model` for the default). A
 * missing local file, one that isn't valid JSON and one that isn't an object
 * give nothing to go by, so the keys keep the merged layers' value: a fresh
 * machine is seeded from the repo. When the merged value isn't an object, the
 * keys don't apply.
 */
function applyLocalOnlyKeys(
  merged: JsonValue,
  local: {
    readonly bytes: Uint8Array | undefined;
    readonly localOnlyKeys: readonly string[];
  },
): JsonValue {
  if (merged.kind !== "object") {
    return merged;
  }
  const localValue =
    local.bytes === undefined ? undefined : parseJsonBytes(local.bytes);
  const localEntries =
    localValue !== undefined && localValue.kind === "object"
      ? localValue.entries
      : undefined;
  if (localEntries === undefined) {
    return merged;
  }
  const entries = new Map<string, JsonValue>(merged.entries);
  for (const key of local.localOnlyKeys) {
    const value = localEntries.get(key);
    if (value === undefined) {
      entries.delete(key);
    } else {
      entries.set(key, value);
    }
  }
  return { kind: "object", entries };
}

/**
 * Builds the local file from an entry's layers: each one decoded as UTF-8 and
 * parsed strictly, the values hydrated already, merged with
 * `mergeJsonValues`, then `localOnlyKeys` filled from the local file and the
 * result written in the contract's layout with `eol`.
 *
 * A layer that isn't valid JSON is the error `not valid JSON: <layer path>`,
 * naming the first failing layer. `localOnlyKeys` are exact top-level key
 * names, never key paths, as VS Code keys such as `window.zoomLevel` contain
 * dots. `arrayKeys` names the keyed arrays (contract "json entries, item
 * keys"); a layer whose keyed array can't be keyed is refused with its note.
 */
export function mergeJson(
  layers: readonly LayerFile[],
  eol: "\n" | "\r\n",
  local?: {
    readonly bytes: Uint8Array | undefined;
    readonly localOnlyKeys: readonly string[];
  },
  arrayKeys: ArrayKeys = {},
): Result<Uint8Array, string> {
  const values: JsonValue[] = [];
  for (const layer of layers) {
    const parsed = parseLayer(layer, arrayKeys);
    if (!parsed.ok) {
      return parsed;
    }
    if (layer.label === BASE_LABEL && hasRemoveMarker(parsed.value)) {
      return { ok: false, error: BAD_REMOVE_MARKER };
    }
    values.push(parsed.value);
  }
  const merged = mergeJsonValues(values);
  if (!merged.ok) {
    return merged;
  }
  const result = unkeyArrays(
    local === undefined ? merged.value : applyLocalOnlyKeys(merged.value, local),
    arrayKeys,
  );
  return { ok: true, value: new TextEncoder().encode(writeJson(result, eol)) };
}

/**
 * One layer slot in layer order (base, OS, profile, machine). `bytes` is
 * undefined when this machine has the layer but it holds no file yet: a merge
 * skips it, and a change may create it.
 */
export interface JsonLayer {
  readonly name: LayerName;
  readonly repoPath: string;
  readonly bytes: Uint8Array | undefined;
}

/** One change per layer whose content differs, in layer order, plus the new
 * settings no layer could take. */
export interface JsonSplit {
  readonly changes: readonly LayerChange[];
  readonly newSettings: readonly NewSetting[];
}

const INVALID_JSON = "not valid JSON";
const EMPTY_OBJECT: JsonValue = { kind: "object", entries: new Map() };
const EMPTY_DESTINATIONS: ReadonlyMap<string, LayerName> = new Map();

interface SplitState {
  readonly name: LayerName;
  readonly repoPath: string;
  /** Whether this slot's file exists. Only present states can be an entry's
   * one layer, so a missing OS slot beside a present base doesn't count. */
  readonly present: boolean;
  value: JsonValue | undefined;
  changed: boolean;
}

interface SplitContext {
  readonly states: readonly SplitState[];
  readonly arrayKeys: ArrayKeys;
  readonly destinations: ReadonlyMap<string, LayerName>;
  readonly hasRecord: boolean;
  readonly newSettings: NewSetting[];
}

/** Whether `value` holds every key of `segments`, each inside an object. */
function hasKeyPath(value: JsonValue, segments: readonly string[]): boolean {
  if (segments.length === 0) {
    return true;
  }
  const head = segments[0];
  if (head === undefined || value.kind !== "object") {
    return false;
  }
  const child = value.entries.get(head);
  return child !== undefined && hasKeyPath(child, segments.slice(1));
}

/** The value at an object-key path, or undefined when the path leaves objects. */
function getAtPath(
  value: JsonValue | undefined,
  segments: readonly string[],
): JsonValue | undefined {
  let current = value;
  for (const segment of segments) {
    if (current === undefined || current.kind !== "object") {
      return undefined;
    }
    current = current.entries.get(segment);
  }
  return current;
}

/** A copy of `value` with the key at `segments` set to `replacement`, creating
 * missing parent objects. An existing key keeps its position. */
function setKeyPath(
  value: JsonValue,
  segments: readonly string[],
  replacement: JsonValue,
): JsonValue {
  if (segments.length === 0) {
    return replacement;
  }
  const head = segments[0];
  if (head === undefined) {
    return value;
  }
  const tail = segments.slice(1);
  const entries = value.kind === "object" ? new Map(value.entries) : new Map();
  if (tail.length === 0) {
    entries.set(head, replacement);
  } else {
    const child = entries.get(head);
    entries.set(head, setKeyPath(child ?? EMPTY_OBJECT, tail, replacement));
  }
  return { kind: "object", entries };
}

/** A copy of `value` with the key at `segments` removed. */
function removeKeyPath(
  value: JsonValue,
  segments: readonly string[],
): JsonValue {
  if (segments.length === 0 || value.kind !== "object") {
    return value;
  }
  const head = segments[0];
  if (head === undefined) {
    return value;
  }
  const tail = segments.slice(1);
  const entries = new Map(value.entries);
  if (tail.length === 0) {
    entries.delete(head);
    return { kind: "object", entries };
  }
  const child = entries.get(head);
  if (child === undefined) {
    return value;
  }
  entries.set(head, removeKeyPath(child, tail));
  return { kind: "object", entries };
}

/** A copy of `value` with `item` appended to the array at `segments`, creating
 * the array and its parent objects when missing. */
function appendArrayItem(
  value: JsonValue,
  segments: readonly string[],
  item: JsonValue,
): JsonValue {
  if (segments.length === 0) {
    const items = value.kind === "array" ? [...value.items] : [];
    items.push(item);
    return { kind: "array", items };
  }
  const head = segments[0];
  if (head === undefined) {
    return value;
  }
  const tail = segments.slice(1);
  const entries = value.kind === "object" ? new Map(value.entries) : new Map();
  const child = entries.get(head);
  entries.set(head, appendArrayItem(child ?? EMPTY_OBJECT, tail, item));
  return { kind: "object", entries };
}

/** A copy of `value` with only the `keys` (top-level) kept out. */
function withoutTopLevelKeys(
  value: JsonValue,
  keys: readonly string[],
): JsonValue {
  if (value.kind !== "object" || keys.length === 0) {
    return value;
  }
  const entries = new Map(value.entries);
  for (const key of keys) {
    entries.delete(key);
  }
  return { kind: "object", entries };
}

/** The layer slot a new setting goes to, or undefined when none can take it:
 * the destination's slot when this run has it, else, only on a machine with no
 * record, the one present layer. With a record the setting is asked. */
function resolveNewSettingTarget(
  lookupKey: string,
  context: SplitContext,
): SplitState | undefined {
  const destination = context.destinations.get(lookupKey);
  if (destination !== undefined) {
    const named = context.states.find((state) => state.name === destination);
    if (named !== undefined) {
      return named;
    }
  }
  if (context.hasRecord) {
    return undefined;
  }
  const present = context.states.filter((state) => state.present);
  if (present.length === 1) {
    return present[0];
  }
  return undefined;
}

function sameSegments(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((segment, index) => segment === right[index])
  );
}

/** Whether a removal is the one for `segments` (and `item`, for an array
 * item): a key removal never matches an item, nor an item removal a key. */
function removalMatches(
  removal: Removal,
  segments: readonly string[],
  item: JsonValue | undefined,
): boolean {
  if (!sameSegments(removal.key, segments)) {
    return false;
  }
  if (removal.item === undefined || item === undefined) {
    return removal.item === undefined && item === undefined;
  }
  return jsonEqual(removal.item, item);
}

/** The index of the latest layer whose marker removes `segments` (or `item`
 * of the array there): the removal that took effect in the merge. */
function latestRemovalLayer(
  segments: readonly string[],
  item: JsonValue | undefined,
  context: SplitContext,
): number | undefined {
  for (let index = context.states.length - 1; index >= 0; index--) {
    const value = context.states[index]?.value;
    if (value === undefined) {
      continue;
    }
    const read = readRemovals(value);
    if (
      read.ok &&
      read.value.removals.some((removal) =>
        removalMatches(removal, segments, item),
      )
    ) {
      return index;
    }
  }
  return undefined;
}

/** `value` with the marker's items for `segments` (and `item`) taken out, and
 * the marker key itself when none is left. */
function withoutRemoval(
  value: JsonValue,
  segments: readonly string[],
  item: JsonValue | undefined,
): JsonValue {
  const marker =
    value.kind === "object" ? value.entries.get(REMOVE_MARKER) : undefined;
  if (
    value.kind !== "object" ||
    marker === undefined ||
    marker.kind !== "array"
  ) {
    return value;
  }
  const kept = marker.items.filter((entry) => {
    const removal = readRemoval(entry);
    return removal === undefined || !removalMatches(removal, segments, item);
  });
  const entries = new Map(value.entries);
  if (kept.length === 0) {
    entries.delete(REMOVE_MARKER);
  } else {
    entries.set(REMOVE_MARKER, { kind: "array", items: kept });
  }
  return { kind: "object", entries };
}

/**
 * A key a layer's marker removes, and that the local file sets again, goes to
 * the marker's layer. A scalar replaces what earlier layers set, so the marker
 * item goes; an object or array would merge with their value, so the marker
 * stays and keeps exactly the local value. False when no marker removes it.
 */
function restoreRemovedKey(
  segments: readonly string[],
  value: JsonValue,
  context: SplitContext,
): boolean {
  const index = latestRemovalLayer(segments, undefined, context);
  const state = index === undefined ? undefined : context.states[index];
  if (state === undefined || state.value === undefined) {
    return false;
  }
  const keepsMarker = value.kind === "object" || value.kind === "array";
  const base = keepsMarker
    ? state.value
    : withoutRemoval(state.value, segments, undefined);
  state.value = setKeyPath(base, segments, value);
  state.changed = true;
  return true;
}

/** Whether a layer before `index` holds `item` in its array at `segments`. */
function earlierLayerHoldsItem(
  index: number,
  segments: readonly string[],
  item: JsonValue,
  context: SplitContext,
): boolean {
  return context.states.slice(0, index).some((state) => {
    const array = getAtPath(state.value, segments);
    return (
      array !== undefined &&
      array.kind === "array" &&
      array.items.some((existing) => jsonEqual(existing, item))
    );
  });
}

/**
 * An array item a layer's marker removes, and that the local file holds again:
 * the marker item goes, and the item goes to the marker's layer only when no
 * earlier layer brings it back. False when no marker removes it.
 */
function restoreRemovedItem(
  segments: readonly string[],
  item: JsonValue,
  context: SplitContext,
): boolean {
  const index = latestRemovalLayer(segments, item, context);
  const state = index === undefined ? undefined : context.states[index];
  if (index === undefined || state === undefined || state.value === undefined) {
    return false;
  }
  const without = withoutRemoval(state.value, segments, item);
  state.value = earlierLayerHoldsItem(index, segments, item, context)
    ? without
    : appendArrayItem(without, segments, item);
  state.changed = true;
  return true;
}

/** For a new item of a keyed array, the slot a `destinations` entry for the
 * array's `[]` path names (contract "json entries, item keys"). */
function keyedArrayTarget(
  segments: readonly string[],
  context: SplitContext,
): SplitState | undefined {
  const arraySegments = segments.slice(0, -1);
  if (context.arrayKeys[arraySegments.join(".")] === undefined) {
    return undefined;
  }
  const arrayPath = keyedPathText(arraySegments, context.arrayKeys);
  const destination = context.destinations.get(`${arrayPath}[]`);
  return destination === undefined
    ? undefined
    : context.states.find((state) => state.name === destination);
}

function addNewKey(
  segments: readonly string[],
  value: JsonValue,
  context: SplitContext,
): void {
  if (restoreRemovedKey(segments, value, context)) {
    return;
  }
  const path = keyedPathText(segments, context.arrayKeys);
  const target =
    resolveNewSettingTarget(path, context) ??
    keyedArrayTarget(segments, context);
  if (target === undefined) {
    context.newSettings.push({ path, value });
    return;
  }
  target.value = setKeyPath(target.value ?? EMPTY_OBJECT, segments, value);
  target.changed = true;
}

function addNewArrayItem(
  segments: readonly string[],
  item: JsonValue,
  context: SplitContext,
): void {
  if (restoreRemovedItem(segments, item, context)) {
    return;
  }
  const arrayPath = keyedPathText(segments, context.arrayKeys);
  const itemPath = `${arrayPath}[]`;
  const target = resolveNewSettingTarget(itemPath, context);
  if (target === undefined) {
    context.newSettings.push({ path: itemPath, value: item });
    return;
  }
  target.value = appendArrayItem(target.value ?? EMPTY_OBJECT, segments, item);
  target.changed = true;
}

/** Whether a removal hides `segments` (and `item`) in the merge: a key
 * removal hides the key and everything under it, an item removal that item. */
function removalHides(
  removal: Removal,
  segments: readonly string[],
  item: JsonValue | undefined,
): boolean {
  if (removal.item === undefined) {
    return (
      removal.key.length <= segments.length &&
      removal.key.every((segment, index) => segment === segments[index])
    );
  }
  return (
    item !== undefined &&
    sameSegments(removal.key, segments) &&
    jsonEqual(removal.item, item)
  );
}

/** The first layer a removal from the local file reaches: the one after the
 * latest marker that hides the key or item, since the layers up to that
 * marker don't reach this machine and other machines may still read them. */
function firstReachingLayer(
  segments: readonly string[],
  item: JsonValue | undefined,
  context: SplitContext,
): number {
  for (let index = context.states.length - 1; index >= 0; index--) {
    const value = context.states[index]?.value;
    if (value === undefined) {
      continue;
    }
    const read = readRemovals(value);
    if (
      read.ok &&
      read.value.removals.some((removal) =>
        removalHides(removal, segments, item),
      )
    ) {
      return index + 1;
    }
  }
  return 0;
}

/** A key removed from the local file goes out of every layer that sets it and
 * that reaches this machine, so an earlier layer's value can't resurface. */
function removeKeyFromEveryLayer(
  segments: readonly string[],
  context: SplitContext,
): void {
  const first = firstReachingLayer(segments, undefined, context);
  for (const state of context.states.slice(first)) {
    const value = state.value;
    if (value !== undefined && hasKeyPath(value, segments)) {
      state.value = removeKeyPath(value, segments);
      state.changed = true;
    }
  }
}

/** An array item removed from the local file goes out of every layer whose
 * array holds it and that reaches this machine: the layer that added it and
 * any later repeat. */
function removeItemFromEveryLayer(
  segments: readonly string[],
  item: JsonValue,
  context: SplitContext,
): void {
  const first = firstReachingLayer(segments, item, context);
  for (const state of context.states.slice(first)) {
    const value = state.value;
    if (value === undefined) {
      continue;
    }
    const array = getAtPath(value, segments);
    if (array === undefined || array.kind !== "array") {
      continue;
    }
    const kept = array.items.filter((existing) => !jsonEqual(existing, item));
    if (kept.length === array.items.length) {
      continue;
    }
    state.value = setKeyPath(value, segments, { kind: "array", items: kept });
    state.changed = true;
  }
}

/** A changed scalar or a type change goes to the latest layer that sets the
 * key path, keeping that key's position in the layer. */
function setInLatestLayer(
  segments: readonly string[],
  value: JsonValue,
  context: SplitContext,
): void {
  for (let index = context.states.length - 1; index >= 0; index--) {
    const state = context.states[index];
    if (state === undefined) {
      continue;
    }
    if (state.value !== undefined && hasKeyPath(state.value, segments)) {
      state.value = setKeyPath(state.value, segments, value);
      state.changed = true;
      return;
    }
  }
  // A changed key always has a layer that sets it; with no present layer the
  // merged value is the empty object, so the key is new, not changed.
}

function diffArrays(
  local: readonly JsonValue[],
  merged: readonly JsonValue[],
  path: readonly string[],
  context: SplitContext,
): void {
  for (const item of merged) {
    if (!local.some((existing) => jsonEqual(existing, item))) {
      removeItemFromEveryLayer(path, item, context);
    }
  }
  for (const item of local) {
    if (!merged.some((existing) => jsonEqual(existing, item))) {
      addNewArrayItem(path, item, context);
    }
  }
}

function diffObjects(
  local: ReadonlyMap<string, JsonValue>,
  merged: ReadonlyMap<string, JsonValue>,
  path: readonly string[],
  context: SplitContext,
): void {
  for (const [key] of merged) {
    if (!local.has(key)) {
      removeKeyFromEveryLayer([...path, key], context);
    }
  }
  for (const [key, localValue] of local) {
    const mergedValue = merged.get(key);
    if (mergedValue === undefined) {
      addNewKey([...path, key], localValue, context);
    } else {
      diffValues(localValue, mergedValue, [...path, key], context);
    }
  }
}

function diffValues(
  local: JsonValue,
  merged: JsonValue,
  path: readonly string[],
  context: SplitContext,
): void {
  if (local.kind === "object" && merged.kind === "object") {
    diffObjects(local.entries, merged.entries, path, context);
    return;
  }
  if (local.kind === "array" && merged.kind === "array") {
    diffArrays(local.items, merged.items, path, context);
    return;
  }
  if (jsonEqual(local, merged)) {
    return;
  }
  setInLatestLayer(path, local, context);
}

/**
 * Splits a changed local file back into its layers, per the contract's
 * "Splitting a changed file": the parsed local file is compared with the merge
 * of the present layers (the empty object with none), and each difference goes
 * to one layer. A new key or array item with no layer to take it lands in
 * `newSettings`, and then nothing of the file changes at all. `localOnlyKeys`
 * and the local file's own top-level `mksync:remove` are ignored on both sides, and values are written as they are: the caller
 * sanitizes.
 *
 * Errors: a present layer that isn't JSON is `not valid JSON: <layer path>`,
 * and a local file that isn't valid UTF-8 or JSON is `not valid JSON`.
 */
export function splitJson(
  local: Uint8Array,
  layers: readonly JsonLayer[],
  options: {
    readonly destinations?: ReadonlyMap<string, LayerName>;
    readonly localOnlyKeys?: readonly string[];
    /** With a record, a one-layer entry's new setting is asked, not placed. */
    readonly hasRecord?: boolean;
    /** The keyed arrays (contract "json entries, item keys"). */
    readonly arrayKeys?: ArrayKeys;
  },
): Result<JsonSplit, string> {
  const arrayKeys = options.arrayKeys ?? {};
  const parsedLocal = parseJsonBytes(local);
  if (parsedLocal === undefined) {
    return { ok: false, error: INVALID_JSON };
  }
  const keyedLocal = keyArrays(parsedLocal, arrayKeys);
  if (!keyedLocal.ok) {
    return keyedLocal;
  }
  const localValue = keyedLocal.value;

  const states: SplitState[] = [];
  const values: JsonValue[] = [];
  for (const layer of layers) {
    const keyed =
      layer.bytes === undefined
        ? undefined
        : parseLayer({ repoPath: layer.repoPath, bytes: layer.bytes }, arrayKeys);
    if (keyed !== undefined && !keyed.ok) {
      return keyed;
    }
    const parsed = keyed?.value;
    states.push({
      name: layer.name,
      repoPath: layer.repoPath,
      present: layer.bytes !== undefined,
      value: parsed,
      changed: false,
    });
    if (parsed !== undefined) {
      values.push(parsed);
    }
  }

  const mergedResult =
    values.length === 0
      ? { ok: true as const, value: EMPTY_OBJECT }
      : mergeJsonValues(values);
  if (!mergedResult.ok) {
    return mergedResult;
  }
  const merged = mergedResult.value;
  // A local file's own "mksync:remove" key is never sent: in a shared layer
  // it would remove the key on other machines.
  const localOnlyKeys = [...(options.localOnlyKeys ?? []), REMOVE_MARKER];

  const context: SplitContext = {
    states,
    arrayKeys,
    destinations: options.destinations ?? EMPTY_DESTINATIONS,
    hasRecord: options.hasRecord ?? false,
    newSettings: [],
  };
  diffValues(
    withoutTopLevelKeys(localValue, localOnlyKeys),
    withoutTopLevelKeys(merged, localOnlyKeys),
    [],
    context,
  );

  if (context.newSettings.length > 0) {
    return {
      ok: true,
      value: { changes: [], newSettings: context.newSettings },
    };
  }

  const changes: LayerChange[] = [];
  for (const state of states) {
    if (state.changed && state.value !== undefined) {
      changes.push({
        repoPath: state.repoPath,
        bytes: new TextEncoder().encode(
          writeJson(unkeyArrays(state.value, arrayKeys), "\n"),
        ),
      });
    }
  }
  return { ok: true, value: { changes, newSettings: context.newSettings } };
}
