import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardFirstRead, NoTerminalStop, noTerminalLine, replayFirst } from "./terminal.ts";
import type { SetupTerminal } from "./terminal.ts";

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

/** How long a child may take to exit once it stops reading; far below the
 * time its input stays open. */
const EXIT_WITHIN_MS = 3000;
/** How long the parent keeps the child's input open. */
const INPUT_OPEN_MS = 8000;

describe("setupTerminal", () => {
  test("should let the program exit when it stops reading and its input is still open", async () => {
    // Arrange: a child reads one answer through setupTerminal, closes it and
    // ends, while this test keeps the child's stdin open (as a terminal does).
    const folder = mkdtempSync(join(tmpdir(), "mksync-terminal-"));
    const script = join(folder, "child.ts");
    const terminal = join(import.meta.dir, "terminal.ts").replaceAll("\\", "/");
    writeFileSync(
      script,
      `import { setupTerminal } from "${terminal}";
const t = setupTerminal();
await t.io.readLine();
t.close();
`,
    );
    const child = Bun.spawn([process.execPath, script], {
      stdin: "pipe",
      stdout: "ignore",
      stderr: "ignore",
    });
    child.stdin.write("y\n");
    child.stdin.flush();
    const started = Date.now();

    // Act
    const exited = await Promise.race([
      child.exited.then(() => true),
      Bun.sleep(INPUT_OPEN_MS).then(() => false),
    ]);
    const tookMs = Date.now() - started;
    child.stdin.end();
    child.kill();
    rmSync(folder, { recursive: true, force: true });

    // Assert
    expect(exited).toBe(true);
    expect(tookMs).toBeLessThan(EXIT_WITHIN_MS);
  }, 15000);
});

describe("noTerminalLine", () => {
  test.each([
    ["a command with --yes not given", "pull", true, "ERROR: pull needs a terminal or --yes."],
    ["--yes already given or no such flag", "import", false, "ERROR: import needs a terminal."],
  ])("should offer --yes only where it helps: %s", (_label, command, offerYes, expected) => {
    expect(noTerminalLine(command, offerYes)).toBe(expected);
  });
});

describe("replayFirst", () => {
  /** A terminal whose reads give `lines`, then end. */
  function fakeTerminal(lines: readonly string[]): SetupTerminal {
    const queue = [...lines];
    return {
      io: { write: () => {}, readLine: () => Promise.resolve(queue.shift()) },
      closeInput: () => {},
      close: () => {},
    };
  }

  test("should give the probed line first, then the terminal's lines", async () => {
    // Arrange
    const terminal = replayFirst(fakeTerminal(["b"]), "a");

    // Act
    const read = [await terminal.io.readLine(), await terminal.io.readLine(), await terminal.io.readLine()];

    // Assert
    expect(read).toEqual(["a", "b", undefined]);
  });

  test("should read the terminal straight away when nothing was probed", async () => {
    // Arrange
    const terminal = replayFirst(fakeTerminal(["b"]), undefined);

    // Act / Assert
    expect(await terminal.io.readLine()).toBe("b");
  });
});
