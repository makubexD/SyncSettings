import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { PassThrough } from "node:stream";
import {
  decode,
  type EntryKind,
  isCommandEntry,
  type StatAnswer,
  isSpawnable,
  lineReader,
  run,
  runSync,
  searchFolders,
  stdinLines,
  which,
} from "./process.ts";

/** One command that writes to both streams and fails, so a run shows all three. */
const PRINT_AND_FAIL = "printf out; printf err >&2; exit 3";

const EXIT_CODE_THREE = 3;

const EXIT_CODE_FOUR = 4;

const STDIN_TEXT = "a\nb\n";

const STDIN_BYTES = new TextEncoder().encode(STDIN_TEXT);

const MISSING_COMMAND = "no-such-cmd-xyz";

/** The byte order mark PowerShell may pipe before its text. */
const BOM = "\uFEFF";

const MISSING_CODE = 127;

const TIMEOUT_CODE = 124;

const TIMEOUT_MS = 100;

/** A run that respects its deadline must finish well inside this. */
const TIMEOUT_LIMIT_MS = 2_000;

const SLEEP_SECONDS = "5";

/** A command name no system has, written as a script by `fakeCommand`. */
const FAKE_COMMAND = "mk-fake-cmd";

const FAKE_OUTPUT = "fake ran";

/** A relative PATH entry, which the search must skip. */
const RELATIVE_FOLDER = ".";

const EXECUTABLE_MODE = 0o755;

/** The test process's own folder, restored after a test that moves into
 * another, since `which` resolves a relative PATH entry against it. */
const ORIGINAL_CWD = process.cwd();

const WINDOWS_FOLDER = "C:\\Program Files\\Git\\cmd";

const OTHER_WINDOWS_FOLDER = "C:\\Tools";

const tempFolders: string[] = [];

function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "mksync-process-"));
  tempFolders.push(folder);
  return folder;
}

/** A folder holding an executable `FAKE_COMMAND` that prints `FAKE_OUTPUT`. */
function fakeCommandFolder(): string {
  const folder = tempFolder();
  const file = join(folder, FAKE_COMMAND);
  writeFileSync(file, `#!/bin/sh\nprintf '${FAKE_OUTPUT}'\n`);
  chmodSync(file, EXECUTABLE_MODE);
  return folder;
}

afterEach(() => {
  process.chdir(ORIGINAL_CWD);
  while (tempFolders.length > 0) {
    const folder = tempFolders.pop();
    if (folder !== undefined) {
      rmSync(folder, { recursive: true, force: true });
    }
  }
});

describe("run", () => {
  test("should report the exit code and both streams when the command writes and fails", async () => {
    // Act
    const result = await run(["sh", "-c", PRINT_AND_FAIL]);

    // Assert
    expect(result.code).toBe(EXIT_CODE_THREE);
    expect(decode(result.stdout)).toBe("out");
    expect(decode(result.stderr)).toBe("err");
    expect(result.missing).toBeUndefined();
    expect(result.timedOut).toBeUndefined();
  });

  test("should feed a string input to stdin when input is a string", async () => {
    // Act
    const result = await run(["cat"], { input: STDIN_TEXT });

    // Assert
    expect(result.code).toBe(0);
    expect(decode(result.stdout)).toBe(STDIN_TEXT);
  });

  test("should feed byte input to stdin when input is bytes", async () => {
    // Act
    const result = await run(["cat"], { input: STDIN_BYTES });

    // Assert
    expect(result.code).toBe(0);
    expect(decode(result.stdout)).toBe(STDIN_TEXT);
  });

  test("should report a missing command without throwing when it is not on PATH", async () => {
    // Act
    const result = await run([MISSING_COMMAND]);

    // Assert
    expect(result.missing).toBe(true);
    expect(result.code).toBe(MISSING_CODE);
    expect(result.stdout.length).toBe(0);
    expect(result.stderr.length).toBe(0);
  });

  test("should kill the child and report a timeout when it runs past timeoutMs", async () => {
    // Arrange
    const startedAt = Date.now();

    // Act
    const result = await run(["sleep", SLEEP_SECONDS], {
      timeoutMs: TIMEOUT_MS,
    });
    const elapsedMs = Date.now() - startedAt;

    // Assert
    expect(result.timedOut).toBe(true);
    expect(result.code).toBe(TIMEOUT_CODE);
    expect(elapsedMs).toBeLessThan(TIMEOUT_LIMIT_MS);
  });

  test("should settle on timeout when a grandchild holds the pipes", async () => {
    // Arrange
    const startedAt = Date.now();
    const holdPipes = `sleep ${SLEEP_SECONDS} & exit 0`;

    // Act
    const result = await run(["sh", "-c", holdPipes], {
      timeoutMs: TIMEOUT_MS,
    });
    const elapsedMs = Date.now() - startedAt;

    // Assert
    expect(result.timedOut).toBe(true);
    expect(elapsedMs).toBeLessThan(TIMEOUT_LIMIT_MS);
  });

  test("should kill the child and settle when the signal aborts", async () => {
    // Arrange
    const controller = new AbortController();
    const startedAt = Date.now();
    setTimeout(() => controller.abort(), TIMEOUT_MS);

    // Act
    const result = await run(["sleep", SLEEP_SECONDS], {
      signal: controller.signal,
    });
    const elapsedMs = Date.now() - startedAt;

    // Assert
    expect(result.timedOut).toBe(true);
    expect(elapsedMs).toBeLessThan(TIMEOUT_LIMIT_MS);
  });

  test("should mark a missing command as not started", async () => {
    // Act
    const result = await run(["no-such-cmd-xyz"]);

    // Assert
    expect(result.notStarted).toBe(true);
  });

  test("should give empty stdout when stdout is ignored", async () => {
    // Act
    const result = await run(["sh", "-c", PRINT_AND_FAIL], {
      stdout: "ignore",
    });

    // Assert
    expect(result.stdout.length).toBe(0);
    expect(decode(result.stderr)).toBe("err");
    expect(result.code).toBe(EXIT_CODE_THREE);
  });

  test("should run with the given env as the whole environment", async () => {
    // Act
    const result = await run(["sh", "-c", 'printf %s "$FOO"'], {
      env: { PATH: process.env.PATH, FOO: "bar" },
    });

    // Assert
    expect(result.code).toBe(0);
    expect(decode(result.stdout)).toBe("bar");
  });

  test("should report the exit code with no captured streams when inherit is set", async () => {
    // Act
    const result = await run(["sh", "-c", "exit 4"], { inherit: true });

    // Assert
    expect(result.code).toBe(EXIT_CODE_FOUR);
    expect(result.stdout.length).toBe(0);
    expect(result.stderr.length).toBe(0);
  });

  test.skipIf(process.platform === "win32")(
    "should run in the given cwd when cwd is set",
    async () => {
      // Arrange
      const folder = tempFolder();

      // Act
      const result = await run(["pwd"], { cwd: folder });

      // Assert
      expect(realpathSync(decode(result.stdout).trim())).toBe(
        realpathSync(folder),
      );
    },
  );
});

describe("runSync", () => {
  test("should report the exit code and both streams when the command writes and fails", () => {
    // Act
    const result = runSync(["sh", "-c", PRINT_AND_FAIL]);

    // Assert
    expect(result.code).toBe(EXIT_CODE_THREE);
    expect(decode(result.stdout)).toBe("out");
    expect(decode(result.stderr)).toBe("err");
  });

  test("should feed the input to stdin when input is given", () => {
    // Act
    const fromString = runSync(["cat"], { input: STDIN_TEXT });
    const fromBytes = runSync(["cat"], { input: STDIN_BYTES });

    // Assert
    expect(decode(fromString.stdout)).toBe(STDIN_TEXT);
    expect(decode(fromBytes.stdout)).toBe(STDIN_TEXT);
  });

  test("should report a missing command without throwing when it is not on PATH", () => {
    // Act
    const result = runSync([MISSING_COMMAND]);

    // Assert
    expect(result.missing).toBe(true);
    expect(result.code).toBe(MISSING_CODE);
    expect(result.stdout.length).toBe(0);
  });
});

describe("which", () => {
  test("should return an absolute path when the command is on PATH", () => {
    // Act
    const found = which("sh");

    // Assert
    expect(found).not.toBeNull();
    expect(isAbsolute(found ?? "")).toBe(true);
  });

  test("should return null when no command matches", () => {
    // Act
    const found = which(MISSING_COMMAND);

    // Assert
    expect(found).toBeNull();
  });
});

describe("PATH only", () => {
  test("should not run a command from the working folder when run is given a bare name", async () => {
    // Arrange
    const folder = fakeCommandFolder();

    // Act
    const result = await run([FAKE_COMMAND], { cwd: folder });

    // Assert
    expect(result.code).toBe(MISSING_CODE);
    expect(result.missing).toBe(true);
  });

  test("should not run a command from the working folder when runSync is given a bare name", () => {
    // Arrange
    const folder = fakeCommandFolder();

    // Act
    const result = runSync([FAKE_COMMAND], { cwd: folder });

    // Assert
    expect(result.code).toBe(MISSING_CODE);
    expect(result.missing).toBe(true);
  });

  test("should skip a relative PATH folder when it names the working folder", async () => {
    // Arrange
    const folder = fakeCommandFolder();
    process.chdir(folder);

    // Act
    const result = await run([FAKE_COMMAND], {
      cwd: folder,
      env: { PATH: RELATIVE_FOLDER },
    });

    // Assert
    expect(result.code).toBe(MISSING_CODE);
  });

  test("should skip an empty PATH entry when the working folder holds the command", () => {
    // Arrange
    const folder = fakeCommandFolder();
    process.chdir(folder);
    const emptyEntryFirst = ["", "/nonexistent-folder"].join(delimiter);

    // Act
    const found = which(FAKE_COMMAND, { PATH: emptyEntryFirst });

    // Assert
    expect(found).toBeNull();
  });

  test.skipIf(process.platform === "win32")(
    "should run the command when an absolute PATH folder holds it",
    async () => {
      // Arrange
      const folder = fakeCommandFolder();

      // Act
      const result = await run([FAKE_COMMAND], { env: { PATH: folder } });

      // Assert
      expect(result.code).toBe(0);
      expect(decode(result.stdout)).toBe(FAKE_OUTPUT);
    },
  );

  test.skipIf(process.platform === "win32")(
    "should return only the absolute folder's match when PATH also holds a relative one",
    () => {
      // Arrange
      const folder = fakeCommandFolder();
      const path = [RELATIVE_FOLDER, folder].join(delimiter);

      // Act
      const found = which(FAKE_COMMAND, { PATH: path });

      // Assert
      expect(found).toBe(join(folder, FAKE_COMMAND));
    },
  );

  test.skipIf(process.platform === "win32")(
    "should run a name holding a path separator as given when it is not on PATH",
    async () => {
      // Arrange
      const folder = fakeCommandFolder();

      // Act
      const result = await run([join(folder, FAKE_COMMAND)], {
        env: { PATH: "" },
      });

      // Assert
      expect(result.code).toBe(0);
      expect(decode(result.stdout)).toBe(FAKE_OUTPUT);
    },
  );
});

describe("searchFolders", () => {
  test("should drop one pair of quotes around a Windows folder when PATH quotes it", () => {
    // Arrange
    const env = { PATH: `"${WINDOWS_FOLDER}";${OTHER_WINDOWS_FOLDER}` };

    // Act
    const folders = searchFolders(env, true);

    // Assert
    expect(folders).toEqual([WINDOWS_FOLDER, OTHER_WINDOWS_FOLDER]);
  });

  test("should read the exact PATH key on Windows when the env also holds Path", () => {
    // Arrange
    const env = { Path: OTHER_WINDOWS_FOLDER, PATH: WINDOWS_FOLDER };

    // Act
    const folders = searchFolders(env, true);

    // Assert
    expect(folders).toEqual([WINDOWS_FOLDER]);
  });

  test("should read Path on Windows when the env holds no PATH key", () => {
    // Arrange
    const env = { Path: OTHER_WINDOWS_FOLDER };

    // Act
    const folders = searchFolders(env, true);

    // Assert
    expect(folders).toEqual([OTHER_WINDOWS_FOLDER]);
  });

  test("should ignore Path when not on Windows", () => {
    // Arrange
    const env = { Path: "/usr/bin" };

    // Act
    const folders = searchFolders(env, false);

    // Assert
    expect(folders).toEqual([]);
  });
});

/** A `stat` answer that found an entry of one kind, as `isCommandEntry` reads it. */
function found(kind: "file" | "folder" | "link"): StatAnswer {
  const entry: EntryKind = {
    isFile: () => kind === "file",
    isDirectory: () => kind === "folder",
    isSymbolicLink: () => kind === "link",
  };
  return { entry };
}

const FILE = found("file");
const FOLDER = found("folder");
const LINK = found("link");
/** What Bun's `statSync` throws on an app execution alias. */
const ALIAS_DENIED: StatAnswer = { code: "EACCES" };
/** What `statSync` throws on a link whose target is gone. */
const TARGET_GONE: StatAnswer = { code: "ENOENT" };
const PARENT_NOT_FOLDER: StatAnswer = { code: "ENOTDIR" };
const NOT_ASKED = undefined;

describe("isCommandEntry", () => {
  test.each([
    ["a file on Linux", FILE, NOT_ASKED, false, true],
    ["a file on Windows", FILE, NOT_ASKED, true, true],
    ["a folder on Linux", FOLDER, NOT_ASKED, false, false],
    ["a folder on Windows, even with a link lstat", FOLDER, LINK, true, false],
    ["an alias stat can't follow on Windows", ALIAS_DENIED, LINK, true, true],
    ["an alias stat reports as a link on Windows", LINK, LINK, true, true],
    ["a link stat reports as a link on Linux", LINK, NOT_ASKED, false, false],
    ["a denied link on Linux", ALIAS_DENIED, LINK, false, false],
    ["a dangling link on Windows", TARGET_GONE, LINK, true, false],
    ["a link under a file on Windows", PARENT_NOT_FOLDER, LINK, true, false],
    ["nothing on Windows", TARGET_GONE, TARGET_GONE, true, false],
    [
      "a plain file lstat after a denied stat on Windows",
      ALIAS_DENIED,
      FILE,
      true,
      false,
    ],
  ])("should answer %s", (_label, followed, linked, windows, expected) => {
    // Act
    const isCommand = isCommandEntry(followed, linked, windows);

    // Assert
    expect(isCommand).toBe(expected);
  });
});

describe("isSpawnable", () => {
  test.each([
    ["C:\\bin\\gh.exe", true],
    ["C:\\bin\\GH.EXE", true],
    ["C:\\bin\\tool.com", true],
    ["C:\\bin\\gh.cmd", false],
    ["C:\\bin\\gh.BAT", false],
    ["C:\\bin\\gh", false],
  ])("should answer %s as %p on Windows", (file, expected) => {
    // Act
    const spawnable = isSpawnable(file, true);

    // Assert
    expect(spawnable).toBe(expected);
  });

  test("should accept any file when not on Windows", () => {
    // Act
    const spawnable = isSpawnable("/usr/local/bin/gh.cmd", false);

    // Assert
    expect(spawnable).toBe(true);
  });
});

describe("lineReader", () => {
  test("should pause and unpipe the input when released before it ends", () => {
    // Arrange
    const input = new PassThrough();
    const { release } = lineReader(input);
    input.write("first\n");

    // Act
    release();

    // Assert: the input no longer flows into the reader, so a child that
    // inherits it (the bootstrap script) gets every byte typed after.
    expect(input.isPaused()).toBe(true);
    expect(input.listenerCount("data")).toBe(0);
  });
});

describe("stdinLines", () => {
  test("should pause the input when the reader stops before it ends", async () => {
    // Arrange
    const input = new PassThrough();
    input.write("first\nsecond\n");

    // Act
    for await (const _line of stdinLines(input)) {
      break;
    }

    // Assert
    expect(input.isPaused()).toBe(true);
  });

  test("should yield every line without its line ending when the input has CRLF and a final unterminated line", async () => {
    // Arrange
    const stream = new PassThrough();
    stream.end("x\r\ny\nz");

    // Act
    const lines: string[] = [];
    for await (const line of stdinLines(stream)) {
      lines.push(line);
    }

    // Assert
    expect(lines).toEqual(["x", "y", "z"]);
  });

  test("should drop a byte order mark before the first line only when PowerShell pipes one", async () => {
    // Arrange
    const stream = new PassThrough();
    stream.end(`${BOM}\r\n${BOM}y\n`);

    // Act
    const lines: string[] = [];
    for await (const line of stdinLines(stream)) {
      lines.push(line);
    }

    // Assert
    expect(lines).toEqual(["", `${BOM}y`]);
  });

  test.each([
    ["only a byte order mark", [Buffer.from([0xef, 0xbb, 0xbf])], []],
    ["a byte order mark split over chunks", [Buffer.from([0xef]), Buffer.from([0xbb, 0xbf])], []],
    ["a byte order mark and a newline", [Buffer.from([0xef, 0xbb, 0xbf, 0x0a])], [""]],
    ["a byte order mark split before text", [Buffer.from([0xef, 0xbb]), Buffer.from([0xbf, 0x79, 0x0a])], ["y"]],
  ])("should read %s as PowerShell pipes it", async (_label, chunks, expected) => {
    // Arrange: PowerShell 5.1 writes a byte order mark even when it pipes nothing.
    const stream = new PassThrough();
    for (const chunk of chunks) {
      stream.write(chunk);
    }
    stream.end();

    // Act
    const lines: string[] = [];
    for await (const line of stdinLines(stream)) {
      lines.push(line);
    }

    // Assert
    expect(lines).toEqual(expected);
  });

  test("should wait for the next line when the previous one has been yielded and no more has arrived", async () => {
    // Arrange
    const stream = new PassThrough();
    const lines = stdinLines(stream);
    stream.write("first\n");

    // Act
    const first = await lines.next();
    let secondSettled = false;
    const second = lines.next().then((result) => {
      secondSettled = true;
      return result;
    });
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    stream.write("second\n");
    stream.end();

    // Assert
    expect(first).toEqual({ value: "first", done: false });
    expect(secondSettled).toBe(false);
    expect(await second).toEqual({ value: "second", done: false });
    expect(await lines.next()).toEqual({ value: undefined, done: true });
  });
});

/** The variable that turns the run trace on. */
const TRACE_VARIABLE = "MKSYNC_TRACE";

const TRACE_FIELD_COUNT = 5;

const VERSION_ARGV = ["git", "--version"] as const;

const SECRET_ARGV = ["git", "commit", "-m", "secret"] as const;

/** A trace path under a regular file, so its append always fails. */
const UNWRITABLE_TRACE_NAME = "not-a-folder";

function traceLines(file: string): string[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "");
}

describe("MKSYNC_TRACE", () => {
  const savedTrace = process.env[TRACE_VARIABLE];

  afterEach(() => {
    if (savedTrace === undefined) {
      delete process.env[TRACE_VARIABLE];
    } else {
      process.env[TRACE_VARIABLE] = savedTrace;
    }
  });

  test("should write no file when the variable is unset", async () => {
    // Arrange
    const traceFile = join(tempFolder(), "trace.tsv");
    delete process.env[TRACE_VARIABLE];

    // Act
    await run(VERSION_ARGV);

    // Assert
    expect(existsSync(traceFile)).toBe(false);
  });

  test("should append one five-field line per run and runSync", async () => {
    // Arrange
    const traceFile = join(tempFolder(), "trace.tsv");
    process.env[TRACE_VARIABLE] = traceFile;

    // Act
    await run(VERSION_ARGV);
    runSync(VERSION_ARGV);

    // Assert
    const rows = traceLines(traceFile).map((line) => line.split("\t"));
    expect(rows.map((row) => row.length)).toEqual([
      TRACE_FIELD_COUNT,
      TRACE_FIELD_COUNT,
    ]);
    expect(rows.map((row) => [row[2], row[3], row[4]])).toEqual([
      ["0", "git", "--version"],
      ["0", "git", "--version"],
    ]);
    expect(rows.every((row) => /^\d+$/.test(row[0] ?? ""))).toBe(true);
    expect(rows.every((row) => /^\d+$/.test(row[1] ?? ""))).toBe(true);
  });

  test("should write only the first argument", async () => {
    // Arrange
    const traceFile = join(tempFolder(), "trace.tsv");
    process.env[TRACE_VARIABLE] = traceFile;

    // Act
    await run(SECRET_ARGV, { cwd: tempFolder() });

    // Assert
    const text = readFileSync(traceFile, "utf8");
    expect(text).toContain("\tgit\tcommit\n");
    expect(text).not.toContain("-m");
    expect(text).not.toContain("secret");
  });

  test("should mark a command that never started", async () => {
    // Arrange
    const traceFile = join(tempFolder(), "trace.tsv");
    process.env[TRACE_VARIABLE] = traceFile;

    // Act
    await run([MISSING_COMMAND]);

    // Assert
    expect(traceLines(traceFile)[0]?.split("\t").slice(2)).toEqual([
      "notStarted",
      MISSING_COMMAND,
      "",
    ]);
  });

  test("should return the real result when the trace can't be written", async () => {
    // Arrange
    const blocker = join(tempFolder(), UNWRITABLE_TRACE_NAME);
    writeFileSync(blocker, "");
    process.env[TRACE_VARIABLE] = join(blocker, "trace.tsv");

    // Act
    const asyncResult = await run(VERSION_ARGV);
    const syncResult = runSync(VERSION_ARGV);

    // Assert
    expect([asyncResult.code, syncResult.code]).toEqual([0, 0]);
    expect(decode(asyncResult.stdout)).toStartWith("git version");
  });
});
