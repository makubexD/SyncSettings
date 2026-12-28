/**
 * `mksync setting list` (contract "mksync setting", `mksync setting list`):
 * every setting a layer above the base sets, with a cell per layer that sets
 * it. Pure: the selected entries and the layer bytes in, the rows and the
 * listing's lines out.
 */

import { escapeControl } from "../answer.ts";
import type { Os } from "../config/types.ts";
import { keyArrays, keyedPathText } from "../json/keyed.ts";
import type { ArrayKeys } from "../json/keyed.ts";
import { parseJson } from "../json/value.ts";
import type { JsonValue } from "../json/value.ts";
import type { Layer, SelectedEntry } from "../layers/select.ts";
import {
  keyPath as gitKeyPath,
  parseText,
  readKeys,
} from "../merge/gitconfig.ts";
import type { GitKeys } from "../merge/gitconfig.ts";
import { readRemovals, REMOVE_MARKER } from "../merge/json.ts";
import {
  formsFor,
  placeholdersByLength,
  placeholderToken,
} from "../values/sanitize.ts";
import type { Values } from "../values/sanitize.ts";
import {
  arrayKeyPath,
  compactJson,
  countLines,
  exportFileLabel,
  fileLabel,
} from "./changes.ts";
import { layerWords } from "./newsettings.ts";
import type { RepoFiles } from "./types.ts";

/** A value longer than this is cut (decision 2). */
const VALUE_LIMIT = 40;

/** How much of a cut value is kept before the ellipsis. */
const KEPT_VALUE_LENGTH = 37;

const ELLIPSIS = "...";

const WHOLE_FILE = "(whole file)";

const NOTHING_LISTED = "(none)";

const REMOVED = "removed";

const BARE_KEY = "true";

const PUBLIC_LAST_LINE = "Other profiles: unknown while the repo is public.";

const INDENT = "  ";

const COLUMN_GAP = "  ";

/** One layer's part of a row: its group words and what it holds there. */
export interface SettingCell {
  readonly group: string;
  readonly text: string;
}

/**
 * One listed setting: a json or gitconfig key path, or a whole file when `key`
 * is absent.
 * `file` is the name the listing prints under the module: the entry's file
 * without its first folder, a `dir` entry's `<file>/<name inside>`, or an
 * `import` side file's resolved name.
 */
export interface SettingRow {
  readonly module: string;
  readonly file: string;
  readonly key?: string;
  readonly cells: readonly SettingCell[];
}

/** Whose settings the listing shows, for its header. */
export type SettingListTarget =
  | {
      readonly kind: "record";
      readonly machine: string;
      readonly profile: string;
    }
  | { readonly kind: "profile"; readonly profile: string }
  | { readonly kind: "none" };

/** While the repo is public, no other machine's profile is known here. */
export type RepoVisibility = "public" | "private";

/** A json key path a layer sets, with how to find it. */
export interface ListedPath {
  /** The object keys that lead to the value. */
  readonly keyPath: readonly string[];
  /** The path names an array, whose items are counted. */
  readonly array: boolean;
  /** The path names a whole keyed item, printed as its value. */
  readonly item?: boolean;
}

/** One layer's file, parsed when the entry is json. */
interface LayerFile {
  readonly layer: Layer;
  readonly bytes: Uint8Array;
}

function textOf(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

/** A value's compact text, cut past the listing's 40 characters. */
export function cutValue(text: string): string {
  return text.length > VALUE_LIMIT
    ? `${text.slice(0, KEPT_VALUE_LENGTH)}${ELLIPSIS}`
    : text;
}

function groupOf(layer: Layer, os: Os): string {
  return layerWords(layer.name, os, layer.label);
}

/** The field a keyed item at `keyPath` is named by, when `keyPath` ends at
 * an item of a keyed array; that field is no setting of its own. */
function itemField(
  keyPath: readonly string[],
  arrayKeys: ArrayKeys,
): string | undefined {
  return keyPath.length < 2
    ? undefined
    : arrayKeys[keyPath.slice(0, -1).join(".")];
}

/**
 * Every key path `value` sets, as the block prints it: an object's keys one by
 * one, an array as one `[]` path, any other value (an empty object included)
 * as its own path. The root itself is no setting: a layer file that is `{}`,
 * as a wider move can leave it, sets nothing. A keyed item's keys print by
 * its keyed path, leaving out the field that names it.
 */
function collectPaths(
  value: JsonValue,
  keyPath: readonly string[],
  paths: Map<string, ListedPath>,
  arrayKeys: ArrayKeys,
): void {
  if (value.kind === "object" && value.entries.size > 0) {
    const field = itemField(keyPath, arrayKeys);
    for (const [key, child] of value.entries) {
      if (key !== field) {
        collectPaths(child, [...keyPath, key], paths, arrayKeys);
      }
    }
    return;
  }
  if (keyPath.length === 0) {
    return;
  }
  const path = keyedPathText(keyPath, arrayKeys);
  const printed = value.kind === "array" ? arrayKeyPath(path) : path;
  // shortcut: a key holding a `.` and a nested path can print the same; the
  // first one found is listed, as the block can't tell them apart either.
  if (!paths.has(printed)) {
    paths.set(printed, { keyPath, array: value.kind === "array" });
  }
}

export function valueAt(
  value: JsonValue,
  keyPath: readonly string[],
): JsonValue | undefined {
  let current: JsonValue | undefined = value;
  for (const key of keyPath) {
    if (current?.kind !== "object") {
      return undefined;
    }
    current = current.entries.get(key);
  }
  return current;
}

/** Every key path `value` sets, keyed as the listing prints it. A value
 * with keyed arrays is read keyed, as `keyArrays` gives it. */
export function listedPaths(
  value: JsonValue,
  arrayKeys: ArrayKeys = {},
): ReadonlyMap<string, ListedPath> {
  const paths = new Map<string, ListedPath>();
  collectPaths(value, [], paths, arrayKeys);
  return paths;
}

/**
 * The key paths a typed `<key>` can name in `value`: every listed path, and
 * each whole keyed item by the path the change block prints for it
 * (`profiles.list[guid={a}]`), which the listing leaves out.
 */
export function keyPathsOf(
  value: JsonValue,
  arrayKeys: ArrayKeys = {},
): ReadonlyMap<string, ListedPath> {
  const paths = new Map(listedPaths(value, arrayKeys));
  for (const arrayPath of Object.keys(arrayKeys)) {
    const segments = arrayPath.split(".");
    const keyed = valueAt(value, segments);
    if (keyed?.kind !== "object") {
      continue;
    }
    for (const name of keyed.entries.keys()) {
      const keyPath = [...segments, name];
      const printed = keyedPathText(keyPath, arrayKeys);
      if (!paths.has(printed)) {
        paths.set(printed, { keyPath, array: false, item: true });
      }
    }
  }
  return paths;
}

/**
 * `text` with every non-empty value of `values` replaced with its
 * placeholder, longest value first, in the forms export's sanitize replaces
 * (contract "mksync setting list": values are never printed).
 */
export function hideValues(text: string, values: Values): string {
  const rules = Object.keys(values).map((placeholder) => ({
    placeholder,
    prompt: "",
  }));
  const placeholders = placeholdersByLength(rules, values);
  let result = text;
  for (const [index, placeholder] of placeholders.entries()) {
    const value = values[placeholder];
    if (value === undefined) {
      continue;
    }
    const token = textOf(placeholderToken(index));
    for (const form of formsFor(value, true)) {
      result = result.replace(caseBlind(form), () => token);
    }
  }
  return placeholders.reduce(
    (hidden, placeholder, index) =>
      hidden.replaceAll(textOf(placeholderToken(index)), placeholder),
    result,
  );
}

/** Every occurrence of `form`, in any case, as the refusal search folds it. */
function caseBlind(form: string): RegExp {
  return new RegExp(form.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "giu");
}

/**
 * What one layer holds at `listed`, or nothing when it doesn't set it: the
 * compact JSON with `values` hidden, then cut.
 */
export function jsonCellText(
  value: JsonValue,
  listed: ListedPath,
  values: Values,
): string | undefined {
  const found = valueAt(value, listed.keyPath);
  if (found === undefined) {
    return undefined;
  }
  if (listed.array) {
    return found.kind === "array" ? `${found.items.length} item(s)` : undefined;
  }
  if (found.kind === "object" && found.entries.size > 0 && !listed.item) {
    return undefined;
  }
  return cutValue(hideValues(compactJson(found), values));
}

function parseLayer(
  bytes: Uint8Array,
  arrayKeys: ArrayKeys,
): JsonValue | undefined {
  const parsed = parseJson(textOf(bytes));
  if (!parsed.ok) {
    return undefined;
  }
  const keyed = keyArrays(parsed.value, arrayKeys);
  return keyed.ok ? keyed.value : undefined;
}

/** A parsed json layer: its settings, and the key paths its marker removes. */
interface ListedLayer {
  readonly layer: Layer;
  readonly value: JsonValue;
  readonly removed: ReadonlyMap<string, readonly string[]>;
}

/** A row's cells, base first: one per layer that has text for it. */
function cellsOf(
  groups: readonly string[],
  slots: readonly (string | undefined)[],
): readonly SettingCell[] {
  return groups.flatMap((group, index) => {
    const text = slots[index];
    return text === undefined ? [] : [{ group, text }];
  });
}

/**
 * Splits a layer's `mksync:remove` marker from its settings, as the merge
 * reads it: the marker is no setting, and each key item names a removed key.
 * A marker the merge refuses names nothing here.
 */
function splitMarker(
  layer: Layer,
  value: JsonValue,
  arrayKeys: ArrayKeys,
): ListedLayer {
  const read = readRemovals(value);
  if (!read.ok) {
    const entries =
      value.kind === "object"
        ? new Map([...value.entries].filter(([key]) => key !== REMOVE_MARKER))
        : new Map<string, JsonValue>();
    return {
      layer,
      value: value.kind === "object" ? { kind: "object", entries } : value,
      removed: new Map(),
    };
  }
  const removed = new Map<string, readonly string[]>();
  for (const removal of read.value.removals) {
    if (removal.item === undefined) {
      removed.set(keyedPathText(removal.key, arrayKeys), removal.key);
    }
  }
  return { layer, value: read.value.value, removed };
}

/**
 * A json entry's rows: one per printed key path a layer above the base sets or
 * removes. The path prints with the values hidden and control characters
 * escaped, as a gitconfig key does.
 */
function jsonRows(
  entry: SelectedEntry,
  files: readonly LayerFile[],
  os: Os,
  values: Values,
): readonly SettingRow[] {
  // shortcut: a layer that isn't valid JSON, or whose keyed array can't be
  // keyed, adds no path and no cell; the import check and the export name it.
  const arrayKeys = entry.entry.arrayKeys ?? {};
  const parsed = files.flatMap((file) => {
    const value = parseLayer(file.bytes, arrayKeys);
    return value === undefined
      ? []
      : [splitMarker(file.layer, value, arrayKeys)];
  });
  const paths = new Map<string, ListedPath>();
  for (const { layer, value, removed } of parsed) {
    if (layer.name !== "base") {
      collectPaths(value, [], paths, arrayKeys);
      for (const [path, keyPath] of removed) {
        if (!paths.has(path)) {
          paths.set(path, { keyPath, array: false });
        }
      }
    }
  }
  const module = entry.entry.module;
  const file = fileLabel(entry.entry.file);
  const rows = new Map<string, (string | undefined)[]>();
  for (const [key, listed] of paths) {
    const printed = gitListedKey(key, values);
    const slots = rows.get(printed) ?? [];
    for (const [index, { value, removed }] of parsed.entries()) {
      slots[index] ??=
        jsonCellText(value, listed, values) ??
        (removed.has(key) ? REMOVED : undefined);
    }
    rows.set(printed, slots);
  }
  const groups = parsed.map(({ layer }) => groupOf(layer, os));
  return [...rows.keys()].sort(compareText).map((key) => ({
    module,
    file,
    key,
    cells: cellsOf(groups, rows.get(key) ?? []),
  }));
}

/** What one gitconfig layer does to each key it names. */
interface GitLayerKeys {
  readonly layer: Layer;
  readonly keys: GitKeys;
  /** The keys a `#mksync:remove` marker names. */
  readonly removed: ReadonlySet<string>;
}

function parseGitLayer(file: LayerFile): GitLayerKeys | undefined {
  const parsed = parseText(file.bytes);
  if (!parsed.ok) {
    return undefined;
  }
  const removed = parsed.lines.flatMap((line) =>
    line.kind === "remove" ? [gitKeyPath(line.section, line.name)] : [],
  );
  return {
    layer: file.layer,
    keys: readKeys(parsed.lines),
    removed: new Set(removed),
  };
}

/**
 * A gitconfig key path as the listing prints it: the values hidden as in a
 * cell, and each control or format character written as `\u{<hex>}`, since a
 * subsection can hold a host, a path or an escape sequence.
 */
export function gitListedKey(path: string, values: Values): string {
  return escapeControl(hideValues(path, values));
}

/** One value as `jsonCellText` prints it, without the JSON quotes. */
function gitValueText(value: string, values: Values): string {
  const escaped = compactJson({ kind: "string", value }).slice(1, -1);
  return cutValue(hideValues(escaped, values));
}

/**
 * What one layer does to `key`, or nothing when it doesn't name it. A layer's
 * own values win over its marker, which only drops the wider layers' values.
 */
function gitCellText(
  held: GitLayerKeys,
  key: string,
  values: Values,
): string | undefined {
  const found = held.keys.get(key);
  if (found === undefined) {
    return held.removed.has(key) ? REMOVED : undefined;
  }
  return gitCellValue(found, values);
}

/** A gitconfig key's values in one layer, as its cell prints them. */
export function gitCellValue(
  found: readonly (string | true)[],
  values: Values,
): string {
  const [first] = found;
  if (found.length > 1 || first === undefined) {
    return `${found.length} value(s)`;
  }
  return first === true ? BARE_KEY : gitValueText(first, values);
}

/**
 * A gitconfig entry's rows: one per key a layer above the base sets or
 * removes. Nothing when git can't read a layer, as its keys are unknown.
 */
function gitRows(
  entry: SelectedEntry,
  files: readonly LayerFile[],
  os: Os,
  values: Values,
): readonly SettingRow[] | undefined {
  const parsed: GitLayerKeys[] = [];
  for (const file of files) {
    const held = parseGitLayer(file);
    if (held === undefined) {
      return undefined;
    }
    parsed.push(held);
  }
  const keys = new Set(
    parsed
      .filter((held) => held.layer.name !== "base")
      .flatMap((held) => [...held.keys.keys(), ...held.removed]),
  );
  const module = entry.entry.module;
  const file = fileLabel(entry.entry.file);
  // Two raw keys that print the same once hidden are one row; the first
  // key a layer holds gives its cell.
  const rows = new Map<string, (string | undefined)[]>();
  for (const key of [...keys].sort(compareText)) {
    const printed = gitListedKey(key, values);
    const slots = rows.get(printed) ?? [];
    for (const [index, held] of parsed.entries()) {
      slots[index] ??= gitCellText(held, key, values);
    }
    rows.set(printed, slots);
  }
  const groups = parsed.map(({ layer }) => groupOf(layer, os));
  return [...rows.keys()].sort(compareText).map((key) => ({
    module,
    file,
    key,
    cells: cellsOf(groups, rows.get(key) ?? []),
  }));
}

/** A whole file's cells: its line count, or the wider layer its bytes equal. */
function wholeCells(
  files: readonly LayerFile[],
  os: Os,
): readonly SettingCell[] {
  return files.map((file, index) => {
    const wider = files
      .slice(0, index)
      .find((other) => sameBytes(other.bytes, file.bytes));
    return {
      group: groupOf(file.layer, os),
      text:
        wider === undefined
          ? `${countLines(file.bytes)} line(s)`
          : `same as ${groupOf(wider.layer, os)}`,
    };
  });
}

/**
 * Every other kind's rows: one `(whole file)` row per printed name, so a `dir`
 * entry lists each file inside and an `import` entry each side file under its
 * resolved name. A name only the base holds isn't listed.
 */
function wholeRows(
  entry: SelectedEntry,
  files: RepoFiles,
  os: Os,
): readonly SettingRow[] {
  const byName = new Map<string, LayerFile[]>();
  for (const layer of entry.layers) {
    for (const [path, bytes] of layerPaths(entry, layer, files)) {
      const name = exportFileLabel(entry, layer, path);
      if (name === undefined) {
        continue;
      }
      const held = byName.get(name) ?? [];
      held.push({ layer, bytes });
      byName.set(name, held);
    }
  }
  const module = entry.entry.module;
  return [...byName.keys()].sort(compareText).flatMap((file) => {
    const held = byName.get(file) ?? [];
    if (held.every((item) => item.layer.name === "base")) {
      return [];
    }
    return [{ module, file, cells: wholeCells(held, os) }];
  });
}

/** The files a layer holds for the entry: its one file, or for a `dir` entry
 * every file under its folder, in path order. */
function layerPaths(
  entry: SelectedEntry,
  layer: Layer,
  files: RepoFiles,
): readonly (readonly [string, Uint8Array])[] {
  if (entry.entry.merge !== "dir") {
    const bytes = files.get(layer.repoPath);
    return bytes === undefined ? [] : [[layer.repoPath, bytes]];
  }
  const prefix = `${layer.repoPath}/`;
  return [...files.entries()]
    .filter(([path]) => path.startsWith(prefix))
    .sort(([left], [right]) => compareText(left, right));
}

/**
 * The entry files the profile layer holds, as `profile show` prints them
 * (contract "mksync profile show"): in the config's entry order, an entry's
 * `file`, or a `dir` entry's `<file>/<name inside>` in path order.
 */
export function profileLayerFiles(
  selected: readonly SelectedEntry[],
  files: RepoFiles,
): readonly string[] {
  return selected.flatMap((entry) => {
    const layer = entry.layers.find((held) => held.name === "profile");
    if (layer === undefined) {
      return [];
    }
    if (entry.entry.merge !== "dir") {
      return [entry.entry.file];
    }
    const prefix = `${layer.repoPath}/`;
    return layerPaths(entry, layer, files).map(
      ([path]) => `${entry.entry.file}/${path.slice(prefix.length)}`,
    );
  });
}

/** The bytes of each layer that holds a one-file entry. */
function layerFilesOf(
  entry: SelectedEntry,
  files: RepoFiles,
): readonly LayerFile[] {
  return entry.layers.flatMap((layer) => {
    const bytes = files.get(layer.repoPath);
    return bytes === undefined ? [] : [{ layer, bytes }];
  });
}

/**
 * The listing's rows, in the config's entry order, then by key path or name in
 * code-unit order. `files` holds every layer's bytes, keyed by the repo path
 * the snapshot uses. A json or gitconfig value prints with every non-empty value of
 * `values` (the profile's and the record's) as its placeholder.
 */
export function settingRows(
  selected: readonly SelectedEntry[],
  files: RepoFiles,
  os: Os,
  values: Values,
): readonly SettingRow[] {
  return selected.flatMap((entry) => {
    if (!entry.layers.some((layer) => layer.name !== "base")) {
      return [];
    }
    if (entry.entry.merge === "json") {
      return jsonRows(entry, layerFilesOf(entry, files), os, values);
    }
    if (entry.entry.merge === "gitconfig") {
      const rows = gitRows(entry, layerFilesOf(entry, files), os, values);
      if (rows !== undefined) {
        return rows;
      }
    }
    return wholeRows(entry, files, os);
  });
}

/** The listing's first line (contract "mksync setting list"). */
export function settingListHeader(target: SettingListTarget): string {
  switch (target.kind) {
    case "record":
      return `Settings above the base on ${target.machine} (profile ${target.profile}):`;
    case "profile":
      return `Settings above the base in profile ${target.profile}:`;
    case "none":
      return "Settings above the base on this machine:";
    default: {
      const unhandled: never = target;
      throw new Error(`Unhandled target: ${String(unhandled)}`);
    }
  }
}

function widest(texts: readonly string[]): number {
  return texts.reduce((width, text) => Math.max(width, text.length), 0);
}

/**
 * The listing's lines: the header, a blank line, each module and file with its
 * settings under it, and while the repo is public a blank line and the line
 * that other profiles are unknown. Module and key are padded to the widest.
 */
/** One row of the listing's held group: a key, or a whole file when `key`
 * is undefined (contract "mksync setting hold and mksync setting unhold"). */
export interface HeldRow {
  readonly module: string;
  readonly file: string;
  readonly key: string | undefined;
}

const HELD_HEADER = "Held on this machine:";

export function renderSettingList(
  header: string,
  rows: readonly SettingRow[],
  visibility: RepoVisibility,
  held: readonly HeldRow[] = [],
): readonly string[] {
  const lines = [header, ""];
  if (rows.length === 0) {
    lines.push(NOTHING_LISTED);
  }
  const moduleWidth = widest(rows.map((row) => row.module));
  const keyWidth = widest(rows.map((row) => row.key ?? WHOLE_FILE));
  let previous: SettingRow | undefined;
  for (const row of rows) {
    if (previous?.module !== row.module || previous.file !== row.file) {
      lines.push(`${row.module.padEnd(moduleWidth)}${COLUMN_GAP}${row.file}`);
    }
    const cells = row.cells
      .map((cell) => `${cell.group}: ${cell.text}`)
      .join(COLUMN_GAP);
    const key = (row.key ?? WHOLE_FILE).padEnd(keyWidth);
    lines.push(`${INDENT}${key}${COLUMN_GAP}${cells}`);
    previous = row;
  }
  if (held.length > 0) {
    const heldModuleWidth = widest(held.map((row) => row.module));
    const heldFileWidth = widest(held.map((row) => row.file));
    lines.push("", HELD_HEADER);
    for (const row of held) {
      lines.push(
        `${INDENT}${row.module.padEnd(heldModuleWidth)}${COLUMN_GAP}${row.file.padEnd(heldFileWidth)}${COLUMN_GAP}${row.key ?? WHOLE_FILE}`,
      );
    }
  }
  if (visibility === "public") {
    lines.push("", PUBLIC_LAST_LINE);
  }
  return lines;
}

/** A gitconfig key's values in one text, as its cell prints them; nothing
 * when the text doesn't set the key or git can't read it. */
export function gitKeyCell(
  bytes: Uint8Array,
  key: string,
  values: Values,
): string | undefined {
  const parsed = parseText(bytes);
  if (!parsed.ok) {
    return undefined;
  }
  const found = readKeys(parsed.lines).get(key);
  return found === undefined ? undefined : gitCellValue(found, values);
}
