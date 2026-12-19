/**
 * What a hold does to one entry's bytes (contract "mksync setting hold and
 * mksync setting unhold", "What a hold does"): a held key keeps one side's
 * value whatever the other side holds. Pull keeps the local value in the
 * merged file; push puts the layers' value in the local file before the
 * split, so no layer changes there.
 */

import type { MergeType } from "../config/types.ts";
import type { JsonValue } from "../json/value.ts";
import { writeJson } from "../json/value.ts";
import type { HeldItem } from "../machine/record.ts";
import { revertGitKey } from "../merge/gitconfig.ts";
import { parseJsonBytes } from "../merge/json.ts";
import { listedPaths } from "./settings.ts";

/** One entry's part of the hold list. */
export interface EntryHolds {
  readonly whole: boolean;
  readonly keys: readonly string[];
}

const ARRAY_SUFFIX = "[]";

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
): readonly string[] {
  for (const value of values) {
    const listed = listedPaths(value).get(path);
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
): Uint8Array | undefined {
  const targetValue = parseJsonBytes(target);
  const sourceValue =
    source === undefined ? undefined : parseJsonBytes(source);
  if (targetValue === undefined || (source !== undefined && !sourceValue)) {
    return undefined;
  }
  let result = targetValue;
  for (const key of keys) {
    const keyPath = keyPathOf(
      key,
      sourceValue === undefined ? [targetValue] : [targetValue, sourceValue],
    );
    const next =
      sourceValue === undefined ? undefined : valueAt(sourceValue, keyPath);
    result = withValueAt(result, keyPath, next);
  }
  return new TextEncoder().encode(writeJson(result, eol));
}

/**
 * `target` with every held key as `source` holds it, or without it where
 * `source` lacks it (no `source`: every held key removed). `json` and
 * `gitconfig` only; any other kind, and no key, give `target` back.
 * Undefined when either text can't be read.
 */
export function withHeldKeys(
  merge: MergeType,
  target: Uint8Array,
  source: Uint8Array | undefined,
  keys: readonly string[],
  eol: "\n" | "\r\n",
): Uint8Array | undefined {
  if (keys.length === 0) {
    return target;
  }
  if (merge === "json") {
    return heldJson(target, source, keys, eol);
  }
  if (merge !== "gitconfig") {
    return target;
  }
  let result: Uint8Array | undefined = target;
  for (const key of keys) {
    result =
      result === undefined ? undefined : revertGitKey(result, source, key);
  }
  return result;
}
