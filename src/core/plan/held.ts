/**
 * What a hold does to one entry's bytes (contract "mksync setting hold and
 * mksync setting unhold", "What a hold does"): a held key keeps one side's
 * value whatever the other side holds. Pull keeps the local value in the
 * merged file; push puts the layers' value in the local file before the
 * split, so no layer changes there.
 */

import { foldCrlf, sameBytes } from "../compare.ts";
import type { MergeType } from "../config/types.ts";
import type { JsonValue } from "../json/value.ts";
import { jsonEqual, writeJson } from "../json/value.ts";
import { unkeyArrays } from "../json/keyed.ts";
import type { ArrayKeys } from "../json/keyed.ts";
import type { SelectedEntry } from "../layers/select.ts";
import type { HeldItem } from "../machine/record.ts";
import { strategyFor } from "../merge/strategy.ts";
import { sanitize } from "../values/sanitize.ts";
import { isJsonEntry, resolvedLocal } from "./pick.ts";
import type { Snapshot } from "./types.ts";
import { revertGitKey, sameGitConfig } from "../merge/gitconfig.ts";
import { parseKeyedBytes } from "../merge/json.ts";
import { listedPaths } from "./settings.ts";

/** One entry's part of the hold list. */
export interface EntryHolds {
  readonly whole: boolean;
  readonly keys: readonly string[];
}

const ARRAY_SUFFIX = "[]";

/** What a hold needs to know of its entry: the merge type and, for json,
 * the keyed arrays. A config entry is one. */
export interface HoldEntry {
  readonly merge: MergeType;
  readonly arrayKeys?: ArrayKeys;
}

/** The holds the record's list puts on the entry whose `file` this is. */
export function entryHolds(
  held: readonly HeldItem[] | undefined,
  file: string,
): EntryHolds {
  const own = (held ?? []).filter((item) => item.file === file);
  return {
    whole: own.some((item) => item.key === undefined),
    keys: own.flatMap((item) => (item.key === undefined ? [] : [item.key])),
  };
}

/** The object keys a held json path names, as the listing reads it in either
 * value; else the path as one top-level key. */
function keyPathOf(
  path: string,
  values: readonly JsonValue[],
  arrayKeys: ArrayKeys,
): readonly string[] {
  for (const value of values) {
    const listed = listedPaths(value, arrayKeys).get(path);
    if (listed !== undefined) {
      return listed.keyPath;
    }
  }
  const name = path.endsWith(ARRAY_SUFFIX)
    ? path.slice(0, -ARRAY_SUFFIX.length)
    : path;
  return [name];
}

function valueAt(
  value: JsonValue,
  keyPath: readonly string[],
): JsonValue | undefined {
  let current: JsonValue | undefined = value;
  for (const segment of keyPath) {
    if (current?.kind !== "object") {
      return undefined;
    }
    current = current.entries.get(segment);
  }
  return current;
}

/** `value` with `keyPath` set to `next`, or removed when `next` is undefined.
 * A missing object on the way is created only to set a value. */
function withValueAt(
  value: JsonValue,
  keyPath: readonly string[],
  next: JsonValue | undefined,
): JsonValue {
  const [segment, ...rest] = keyPath;
  if (segment === undefined) {
    return next ?? value;
  }
  if (value.kind !== "object") {
    return value;
  }
  const entries = new Map(value.entries);
  if (rest.length === 0) {
    if (next === undefined) {
      entries.delete(segment);
    } else {
      entries.set(segment, next);
    }
    return { kind: "object", entries };
  }
  const child = entries.get(segment);
  if (child === undefined) {
    if (next === undefined) {
      return value;
    }
    entries.set(
      segment,
      withValueAt({ kind: "object", entries: new Map() }, rest, next),
    );
    return { kind: "object", entries };
  }
  entries.set(segment, withValueAt(child, rest, next));
  return { kind: "object", entries };
}

function heldJson(
  target: Uint8Array,
  source: Uint8Array | undefined,
  keys: readonly string[],
  eol: "\n" | "\r\n",
  arrayKeys: ArrayKeys,
): Uint8Array | undefined {
  const targetValue = parseKeyedBytes(target, arrayKeys);
  const sourceValue =
    source === undefined ? undefined : parseKeyedBytes(source, arrayKeys);
  if (targetValue === undefined || (source !== undefined && !sourceValue)) {
    return undefined;
  }
  let result = targetValue;
  for (const key of keys) {
    const keyPath = keyPathOf(
      key,
      sourceValue === undefined ? [targetValue] : [targetValue, sourceValue],
      arrayKeys,
    );
    const next =
      sourceValue === undefined ? undefined : valueAt(sourceValue, keyPath);
    result = withValueAt(result, keyPath, next);
  }
  return new TextEncoder().encode(writeJson(unkeyArrays(result, arrayKeys), eol));
}

/**
 * `target` with every held key as `source` holds it, or without it where
 * `source` lacks it (no `source`: every held key removed). `json` and
 * `gitconfig` only; any other kind, and no key, give `target` back.
 * Undefined when either text can't be read.
 */
export function withHeldKeys(
  entry: HoldEntry,
  target: Uint8Array,
  source: Uint8Array | undefined,
  keys: readonly string[],
  eol: "\n" | "\r\n",
): Uint8Array | undefined {
  if (keys.length === 0) {
    return target;
  }
  if (entry.merge === "json") {
    return heldJson(target, source, keys, eol, entry.arrayKeys ?? {});
  }
  if (entry.merge !== "gitconfig") {
    return target;
  }
  let result: Uint8Array | undefined = target;
  for (const key of keys) {
    result =
      result === undefined ? undefined : revertGitKey(result, source, key);
  }
  return result;
}

/** Whether two texts of one kind hold the same settings: json and gitconfig
 * by parsed value, any other kind byte for byte with CRLF folded. */
function sameSettings(
  entry: HoldEntry,
  left: Uint8Array | undefined,
  right: Uint8Array | undefined,
): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  if (entry.merge === "json") {
    const leftValue = parseKeyedBytes(left, entry.arrayKeys ?? {});
    const rightValue = parseKeyedBytes(right, entry.arrayKeys ?? {});
    return (
      leftValue !== undefined &&
      rightValue !== undefined &&
      jsonEqual(leftValue, rightValue)
    );
  }
  if (entry.merge === "gitconfig") {
    return sameGitConfig(left, right);
  }
  return sameBytes(foldCrlf(left), foldCrlf(right));
}

/**
 * How many of an entry's holds differ between the merged layers and the
 * local file (contract "What a hold does", the count line): a held whole
 * file counts once, else each held key whose value isn't the same.
 */
export function heldDiffers(
  entry: HoldEntry,
  merged: Uint8Array | undefined,
  local: Uint8Array | undefined,
  holds: EntryHolds,
): number {
  if (holds.whole) {
    return sameSettings(entry, merged, local) ? 0 : 1;
  }
  if (merged === undefined) {
    return local === undefined ? 0 : holds.keys.length;
  }
  return holds.keys.filter((key) => {
    const kept = withHeldKeys(entry, merged, local, [key], "\n");
    return !sameSettings(entry, kept, merged);
  }).length;
}

/** The kinds whose held differences the count line can see. */
const COUNTED_KINDS: readonly MergeType[] = ["whole", "json", "gitconfig"];

/**
 * How many held keys and files differ between this machine's files and the
 * merged layers, over every selected entry (contract "What a hold does", the
 * count line). The local file is compared in its sanitized form, as export
 * compares it. `dir`, `dconf` and `import` holds aren't counted.
 */
export function heldDifferenceCount(
  snapshot: Snapshot,
  selected: readonly SelectedEntry[],
): number {
  let count = 0;
  for (const { entry, layers } of selected) {
    const holds = entryHolds(snapshot.record?.held, entry.file);
    if (
      (!holds.whole && holds.keys.length === 0) ||
      !COUNTED_KINDS.includes(entry.merge)
    ) {
      continue;
    }
    const strategy = strategyFor(entry.merge);
    const files = layers.flatMap((layer) => {
      const bytes = snapshot.repoFiles.get(layer.repoPath);
      return bytes === undefined ? [] : [{ repoPath: layer.repoPath, bytes }];
    });
    const merged =
      strategy === undefined || files.length === 0
        ? undefined
        : strategy.merge(files, { eol: "\n", arrayKeys: entry.arrayKeys ?? {} });
    const local = snapshot.localFiles.get(
      resolvedLocal(entry, snapshot.os, snapshot.home),
    );
    const localBytes =
      local === undefined || local.kind !== "file"
        ? undefined
        : sanitize(local.bytes, entry.sanitize ?? [], snapshot.values, {
            json: isJsonEntry(entry),
          });
    count += heldDiffers(
      entry,
      merged?.ok === true ? merged.value : undefined,
      localBytes,
      holds,
    );
  }
  return count;
}

/** The count line, without its indent (contract "What a hold does"). */
export function heldCountLine(count: number): string {
  return `${count} setting(s) on hold here differ from the repo (mksync setting list shows the holds)`;
}

/** Whether `bytes` sets `key` (contract "mksync setting hold", the note on a
 * key nothing sets): taking the key out changes its settings. */
export function setsKey(
  entry: HoldEntry,
  bytes: Uint8Array | undefined,
  key: string,
): boolean {
  if (bytes === undefined) {
    return false;
  }
  const without = withHeldKeys(entry, bytes, undefined, [key], "\n");
  return without !== undefined && !sameSettings(entry, without, bytes);
}
