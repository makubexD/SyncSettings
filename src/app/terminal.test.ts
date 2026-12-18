import { describe, expect, test } from "bun:test";
import { guardFirstRead, NoTerminalStop } from "./terminal.ts";

/** A reader that hands out the given lines, then end of input. */
function linesReader(lines: readonly (string | undefined)[]): () => Promise<string | undefined> {
  const left = [...lines];
  return async () => left.shift();
}

describe("guardFirstRead", () => {
  test("should stop when the first read ends with no terminal", async () => {
    const read = guardFirstRead(linesReader([]), false, () => false);
    await expect(read()).rejects.toBeInstanceOf(NoTerminalStop);
  });

  test("should keep end of input after an answer was read", async () => {
    const read = guardFirstRead(linesReader(["y"]), false, () => false);
    expect(await read()).toBe("y");
    expect(await read()).toBeUndefined();
  });

  test("should count a piped empty line as an answer", async () => {
    const read = guardFirstRead(linesReader([""]), false, () => false);
    expect(await read()).toBe("");
    expect(await read()).toBeUndefined();
  });

  test("should keep end of input at a terminal", async () => {
    const read = guardFirstRead(linesReader([]), true, () => false);
    expect(await read()).toBeUndefined();
  });

  test("should keep end of input after an interrupt", async () => {
    const read = guardFirstRead(linesReader([]), false, () => true);
    expect(await read()).toBeUndefined();
  });
});
