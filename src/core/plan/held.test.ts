import { describe, expect, test } from "bun:test";
import { entryHolds, withHeldKeys } from "./held.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytes(text: string): Uint8Array {
  return encoder.encode(text);
}

function text(value: Uint8Array | undefined): string | undefined {
  return value === undefined ? undefined : decoder.decode(value);
}

describe("entryHolds", () => {
  test("should collect one file's keys and whether it is held whole", () => {
    const held = [
      { file: "a.json", key: "model" },
      { file: "a.json" },
      { file: "b.json", key: "x" },
    ];
    expect(entryHolds(held, "a.json")).toEqual({
      whole: true,
      keys: ["model"],
    });
    expect(entryHolds(held, "c.json")).toEqual({ whole: false, keys: [] });
  });

  test("should hold nothing when the record has no list", () => {
    expect(entryHolds(undefined, "a.json")).toEqual({ whole: false, keys: [] });
  });
});

describe("withHeldKeys", () => {
  test("should take a json key's value from the source", () => {
    const merged = bytes('{\n  "model": "opus",\n  "theme": "dark"\n}\n');
    const local = bytes('{\n  "model": "fable"\n}\n');
    expect(
      text(withHeldKeys("json", merged, local, ["model"], "\n")),
    ).toBe('{\n  "model": "fable",\n  "theme": "dark"\n}\n');
  });

  test("should drop a json key the source lacks", () => {
    const merged = bytes('{\n  "model": "opus",\n  "theme": "dark"\n}\n');
    const local = bytes('{\n  "theme": "light"\n}\n');
    expect(
      text(withHeldKeys("json", merged, local, ["model"], "\n")),
    ).toBe('{\n  "theme": "dark"\n}\n');
  });

  test("should hold a nested json path as the listing names it", () => {
    const merged = bytes('{\n  "a": {\n    "b": 1,\n    "c": 2\n  }\n}\n');
    const local = bytes('{\n  "a": {\n    "b": 5\n  }\n}\n');
    expect(text(withHeldKeys("json", merged, local, ["a.b"], "\n"))).toBe(
      '{\n  "a": {\n    "b": 5,\n    "c": 2\n  }\n}\n',
    );
  });

  test("should hold a json key whose name holds a dot", () => {
    const merged = bytes('{\n  "editor.fontSize": 14\n}\n');
    const local = bytes('{\n  "editor.fontSize": 16\n}\n');
    expect(
      text(withHeldKeys("json", merged, local, ["editor.fontSize"], "\n")),
    ).toBe('{\n  "editor.fontSize": 16\n}\n');
  });

  test("should keep a json array whole", () => {
    const merged = bytes('{\n  "allow": [\n    "a",\n    "b"\n  ]\n}\n');
    const local = bytes('{\n  "allow": [\n    "c"\n  ]\n}\n');
    expect(text(withHeldKeys("json", merged, local, ["allow[]"], "\n"))).toBe(
      '{\n  "allow": [\n    "c"\n  ]\n}\n',
    );
  });

  test("should take a gitconfig key's lines from the source", () => {
    const merged = bytes("[alias]\n\tst = status\n\tco = checkout\n");
    const local = bytes("[alias]\n\tco = commit\n");
    expect(text(withHeldKeys("gitconfig", merged, local, ["alias.co"], "\n")))
      .toBe("[alias]\n\tst = status\n\tco = commit\n");
  });

  test("should drop a gitconfig key the source lacks", () => {
    const merged = bytes("[alias]\n\tst = status\n\tco = checkout\n");
    const local = bytes("[alias]\n\tst = status\n");
    expect(text(withHeldKeys("gitconfig", merged, local, ["alias.co"], "\n")))
      .toBe("[alias]\n\tst = status\n");
  });

  test("should leave the target alone when nothing is held", () => {
    const merged = bytes('{"a":1}');
    expect(withHeldKeys("json", merged, bytes("{}"), [], "\n")).toBe(merged);
  });

  test("should give undefined when the source isn't valid json", () => {
    expect(
      withHeldKeys("json", bytes("{}"), bytes("{"), ["a"], "\n"),
    ).toBeUndefined();
  });
});
