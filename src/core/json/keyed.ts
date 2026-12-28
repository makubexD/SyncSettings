/**
 * Item keys for `json` arrays (contract "json entries, item keys"): an entry's
 * `arrayKeys` names arrays whose items are matched by one field. Inside the
 * engine such an array is an object keyed by that field's value, so the
 * object rules merge, split, remove, hold and move its items; it becomes an
 * array again before anything is written.
 */

import type { Result } from "../config/types.ts";
import type { JsonValue } from "./value.ts";

/** An entry's `arrayKeys`: an array's key path (object keys joined with `.`)
 * to the field that names its items. */
export type ArrayKeys = Readonly<Record<string, string>>;

const PATH_SEPARATOR = ".";

/** The note a keyed array that can't be keyed gets. */
export function badItemsNote(path: string, field: string): string {
  return `${path}: needs an array of items, each with its own "${field}"`;
}

/** `value` with the value at `segments` replaced by `change`'s answer; a
 * missing key on the way leaves `value` as it is. */
function changeAt(
  value: JsonValue,
  segments: readonly string[],
  change: (found: JsonValue) => Result<JsonValue, string>,
): Result<JsonValue, string> {
  const [first, ...rest] = segments;
  if (first === undefined) {
    return change(value);
  }
  if (value.kind !== "object") {
    return { ok: true, value };
  }
  const child = value.entries.get(first);
  if (child === undefined) {
    return { ok: true, value };
  }
  const changed = changeAt(child, rest, change);
  if (!changed.ok) {
    return changed;
  }
  const entries = new Map(value.entries);
  entries.set(first, changed.value);
  return { ok: true, value: { kind: "object", entries } };
}

function keyedObject(
  found: JsonValue,
  path: string,
  field: string,
): Result<JsonValue, string> {
  const refused = { ok: false, error: badItemsNote(path, field) } as const;
  if (found.kind !== "array") {
    return refused;
  }
  const entries = new Map<string, JsonValue>();
  for (const item of found.items) {
    const name = item.kind === "object" ? item.entries.get(field) : undefined;
    if (name?.kind !== "string" || entries.has(name.value)) {
      return refused;
    }
    entries.set(name.value, item);
  }
  return { ok: true, value: { kind: "object", entries } };
}

/**
 * `value` with each keyed array turned into an object keyed by its items'
 * field, in item order. A keyed path whose value isn't an array, or an item
 * that isn't an object, lacks the field, holds a non-string there or repeats
 * another item's value, is refused with `badItemsNote`.
 */
export function keyArrays(
  value: JsonValue,
  keys: ArrayKeys,
): Result<JsonValue, string> {
  let current = value;
  for (const [path, field] of Object.entries(keys)) {
    const keyed = changeAt(current, path.split(PATH_SEPARATOR), (found) =>
      keyedObject(found, path, field),
    );
    if (!keyed.ok) {
      return keyed;
    }
    current = keyed.value;
  }
  return { ok: true, value: current };
}

/** An item as the array holds it: an object that lacks its key field (a
 * layer that sets only some of its fields) gets the field first. */
function itemWithKey(name: string, item: JsonValue, field: string): JsonValue {
  if (item.kind !== "object" || item.entries.has(field)) {
    return item;
  }
  return {
    kind: "object",
    entries: new Map([
      [field, { kind: "string", value: name }],
      ...item.entries,
    ]),
  };
}

/** `value` with each keyed object `keyArrays` made turned back into an array
 * of its items, in key order, each holding its key field. */
export function unkeyArrays(value: JsonValue, keys: ArrayKeys): JsonValue {
  let current = value;
  for (const [path, field] of Object.entries(keys)) {
    const unkeyed = changeAt(current, path.split(PATH_SEPARATOR), (found) => ({
      ok: true,
      value:
        found.kind === "object"
          ? {
              kind: "array",
              items: [...found.entries].map(([name, item]) =>
                itemWithKey(name, item, field),
              ),
            }
          : found,
    }));
    if (unkeyed.ok) {
      current = unkeyed.value;
    }
  }
  return current;
}

/**
 * A key path as every output prints it: keys joined with `.`, and a keyed
 * item as `[<field>=<value>]` right after its array.
 */
export function keyedPathText(
  segments: readonly string[],
  keys: ArrayKeys,
): string {
  let text = "";
  segments.forEach((segment, index) => {
    const field = keys[segments.slice(0, index).join(PATH_SEPARATOR)];
    if (index > 0 && field !== undefined) {
      // shortcut: a value holding `]` or `=` prints as it is; Windows
      // Terminal's guids, names and key chords don't.
      text += `[${field}=${segment}]`;
    } else {
      text += index === 0 ? segment : `${PATH_SEPARATOR}${segment}`;
    }
  });
  return text;
}
