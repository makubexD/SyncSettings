import { describe, expect, test } from "bun:test";
import { keyArrays, keyedPathText, unkeyArrays } from "./keyed.ts";
import type { ArrayKeys } from "./keyed.ts";
import { jsonEqual, parseJson, writeJson } from "./value.ts";
import type { JsonValue } from "./value.ts";

function json(text: string): JsonValue {
  const parsed = parseJson(text);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return parsed.value;
}

function compact(value: JsonValue): string {
  return JSON.stringify(JSON.parse(writeJson(value, "\n")));
}

const KEYS: ArrayKeys = { "profiles.list": "guid" };
const BAD_ITEMS = 'profiles.list: needs an array of items, each with its own "guid"';

describe("keyArrays", () => {
  test("should turn a keyed array into an object keyed by each item's field, in order", () => {
    // Arrange
    const value = json('{"profiles":{"list":[{"guid":"b","n":1},{"guid":"a"}]},"x":[1]}');

    // Act
    const keyed = keyArrays(value, KEYS);

    // Assert
    expect(keyed.ok).toBe(true);
    if (keyed.ok) {
      expect(compact(keyed.value)).toBe(
        '{"profiles":{"list":{"b":{"guid":"b","n":1},"a":{"guid":"a"}}},"x":[1]}',
      );
    }
  });

  test("should leave a value without the keyed path as it is", () => {
    const value = json('{"other":1}');
    const keyed = keyArrays(value, KEYS);
    expect(keyed.ok && jsonEqual(keyed.value, value)).toBe(true);
  });

  test.each([
    ["the path holds no array", '{"profiles":{"list":{"a":1}}}'],
    ["an item isn't an object", '{"profiles":{"list":["a"]}}'],
    ["an item lacks the field", '{"profiles":{"list":[{"name":"x"}]}}'],
    ["the field isn't a string", '{"profiles":{"list":[{"guid":1}]}}'],
    ["two items share a value", '{"profiles":{"list":[{"guid":"a"},{"guid":"a"}]}}'],
  ])("should refuse a value where %s", (_name, text) => {
    expect(keyArrays(json(text), KEYS)).toEqual({ ok: false, error: BAD_ITEMS });
  });
});

describe("unkeyArrays", () => {
  test("should give back the array keyArrays took, in the same order", () => {
    // Arrange
    const value = json('{"profiles":{"list":[{"guid":"b","n":1},{"guid":"a"}]}}');
    const keyed = keyArrays(value, KEYS);
    if (!keyed.ok) {
      throw new Error(keyed.error);
    }

    // Act / Assert
    expect(compact(unkeyArrays(keyed.value, KEYS))).toBe(compact(value));
  });
});

describe("unkeyArrays on a partial item", () => {
  test("should put the key field first in an item that lacks it", () => {
    // Arrange: a layer that only sets one field of item "a".
    const keyed = json('{"profiles":{"list":{"a":{"font":{"size":10}}}}}');

    // Act / Assert
    expect(compact(unkeyArrays(keyed, KEYS))).toBe(
      '{"profiles":{"list":[{"guid":"a","font":{"size":10}}]}}',
    );
  });
});

describe("keyedPathText", () => {
  test.each([
    [["profiles", "list", "{a}"], "profiles.list[guid={a}]"],
    [["profiles", "list", "{a}", "font", "size"], "profiles.list[guid={a}].font.size"],
    [["profiles", "defaults", "font"], "profiles.defaults.font"],
  ])("should print %j as %s", (segments, text) => {
    expect(keyedPathText(segments, KEYS)).toBe(text);
  });

  test("should join with dots when the entry keys nothing", () => {
    expect(keyedPathText(["profiles", "list", "a"], {})).toBe("profiles.list.a");
  });
});
