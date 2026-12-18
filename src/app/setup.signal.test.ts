/**
 * Contract "mksync setup", Cancel and interrupt: the shared runners can't send
 * a signal, so Ctrl-C is covered here by spawning the compiled program in a
 * throwaway repo with an origin and a temporary HOME, as the shared cases
 * build them, with a `gh` stub so nothing reaches the real one. The program is compiled from this
 * tree first, since `bun test src` runs before `bun run build` (tests/all.sh,
 * CI) and an old `dist/mksync` would test old code.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const REPO = join(import.meta.dir, "..", "..");
const BUILD_MS = 60_000;
const CANCELLED = "Cancelled: nothing was written.\n";
/** Every question and the confirm end with their default in brackets. */
const WAITING = /\] $/;
const QUESTION_1 = "1/4 ";
const SUMMARY = "Same as: ";
/** Flags that answer every question, so the next read is the confirm. */
const ALL_ANSWERS = [
  "--profile",
  "personal",
  "--reach",
  "all",
  "--claude",
  "none",
  "--mode",
  "push",
  "--existing",
  "backup",
  "--no-bootstrap",
] as const;
const WAIT_MS = 20_000;
/** One JSON entry, as the shared cases' config. */
const CONFIG = {
  schemaVersion: 2,
  excludePatterns: ["*.bak"],
  modules: { parity: { description: "Parity case files" } },
  entries: [
    {
      file: "parity/settings.json",
      module: "parity",
      merge: "json",
      localPath: "~/.config/parity/settings.json",
      description: "Parity JSON settings",
    },
  ],
};
/** The shared cases' `gh` stub: prints nothing, exits 0. */
const GH_STUB = "#!/bin/sh\nexit 0\n";
const CANCELLED_CODE = 130;

interface Sandbox {
  readonly root: string;
  readonly home: string;
  readonly clone: string;
  /** Holds the `gh` stub, first on `PATH`. */
  readonly bin: string;
}

let sandbox: Sandbox;
let built: { readonly dir: string; readonly program: string };

beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), "mksync-signal-build-"));
  const program = join(dir, "mksync");
  const build = Bun.spawnSync(
    [
      process.execPath,
      "build",
      "--compile",
      join(REPO, "src", "main.ts"),
      "--outfile",
      program,
    ],
    { cwd: REPO },
  );
  if (build.exitCode !== 0) {
    throw new Error(`build failed: ${build.stderr.toString()}`);
  }
  built = { dir, program };
}, BUILD_MS);

/** Windows can still hold the fresh program open for a moment (a virus
 * scan), so the removal waits and tries again on a busy file. */
const REMOVE_ATTEMPTS = 10;

const REMOVE_RETRY_DELAY_MS = 200;

function isBusy(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EBUSY";
}

afterAll(() => {
  for (let attempt = 1; ; attempt++) {
    try {
      rmSync(built.dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!isBusy(error) || attempt === REMOVE_ATTEMPTS) {
        throw error;
      }
      Bun.sleepSync(REMOVE_RETRY_DELAY_MS);
    }
  }
});

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "mksync-signal-"));
  const home = join(root, "home");
  const clone = join(root, "repo");
  const bin = join(root, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), GH_STUB);
  chmodSync(join(bin, "gh"), 0o755);
  mkdirSync(join(clone, "dotfiles", "linux", "parity"), { recursive: true });
  writeFileSync(
    join(clone, "sync-config.json"),
    `${JSON.stringify(CONFIG, null, 2)}\n`,
  );
  writeFileSync(
    join(clone, "dotfiles", "linux", "parity", "settings.json"),
    '{\n  "theme": "dark"\n}\n',
  );
  const origin = join(root, "origin.git");
  git(clone, ["init", "-q", "-b", "master"]);
  git(clone, ["add", "-A"]);
  git(clone, ["commit", "-q", "-m", "signal case"]);
  git(root, ["init", "-q", "--bare", "-b", "master", origin]);
  git(clone, ["remote", "add", "origin", origin]);
  git(clone, ["push", "-q", "-u", "origin", "master"]);
  sandbox = { root, home, clone, bin };
});

afterEach(() => {
  rmSync(sandbox.root, { recursive: true, force: true });
});

/** git with the user's own configuration kept out, as the shared cases. */
function git(cwd: string, args: readonly string[]): string {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    env: {
      PATH: process.env.PATH ?? "",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Parity",
      GIT_AUTHOR_EMAIL: "parity@example.com",
      GIT_COMMITTER_NAME: "Parity",
      GIT_COMMITTER_EMAIL: "parity@example.com",
    },
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString();
}

/** Every file and folder under `dir`, as sorted relative paths. */
function tree(dir: string): string[] {
  const found: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      found.push(relative(dir, path));
      if (entry.isDirectory()) {
        walk(path);
      }
    }
  };
  walk(dir);
  return found.sort();
}

/** What a Ctrl-C test compares before and after the run. */
function snapshot(): { home: string[]; clone: string } {
  return {
    home: tree(sandbox.home),
    clone: git(sandbox.clone, ["status", "--porcelain", "--ignored"]),
  };
}

function spawnSetup(
  args: readonly string[],
): Bun.Subprocess<"pipe", "pipe", "pipe"> {
  return Bun.spawn([built.program, "setup", ...args], {
    cwd: sandbox.clone,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PATH: `${sandbox.bin}:${process.env.PATH ?? ""}`,
      HOME: sandbox.home,
      // Windows reads home and state from these, and passes the real ones
      // through when they are left out: keep both inside the sandbox's home,
      // so the "writes nothing" check sees any state file.
      USERPROFILE: sandbox.home,
      LOCALAPPDATA: join(sandbox.home, "AppData", "Local"),
      XDG_CACHE_HOME: join(sandbox.root, "xdg-cache"),
      GIT_CEILING_DIRECTORIES: sandbox.root,
      SYNC_HOSTNAME: "wk1-laptop",
      SYNC_DOMAIN: "",
      SYNC_TOOLS: "git",
    },
  });
}

/** Reads stdout until `ready` holds for what came so far, then sends
 * SIGINT and returns all of stdout and the exit code. */
async function interruptWhen(
  args: readonly string[],
  ready: (stdout: string) => boolean,
): Promise<{ stdout: string; code: number }> {
  const child = spawnSetup(args);
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let stdout = "";
  const deadline = AbortSignal.timeout(WAIT_MS);
  let sent = false;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) {
      break;
    }
    stdout += decoder.decode(chunk.value, { stream: true });
    if (!sent && ready(stdout)) {
      child.kill("SIGINT");
      sent = true;
    }
    if (deadline.aborted) {
      child.kill("SIGKILL");
      throw new Error(`setup never got ready; stdout so far:\n${stdout}`);
    }
  }
  return { stdout, code: await child.exited };
}

describe("mksync setup and Ctrl-C", () => {
  test.skipIf(process.platform === "win32")(
    "should cancel and write nothing when Ctrl-C comes at question 1",
    async () => {
      // Arrange
      const before = snapshot();

      // Act
      const { stdout, code } = await interruptWhen(
        [],
        (out) => out.includes(QUESTION_1) && WAITING.test(out),
      );

      // Assert
      expect(stdout).toEndWith(CANCELLED);
      expect(code).toBe(CANCELLED_CODE);
      expect(snapshot()).toEqual(before);
    },
  );

  test.skipIf(process.platform === "win32")(
    "should cancel and write nothing when Ctrl-C comes at the confirm",
    async () => {
      // Arrange
      const before = snapshot();

      // Act
      const { stdout, code } = await interruptWhen(
        ALL_ANSWERS,
        (out) => out.includes(SUMMARY) && WAITING.test(out),
      );

      // Assert
      expect(stdout).toContain(SUMMARY);
      expect(stdout).toEndWith(CANCELLED);
      expect(code).toBe(CANCELLED_CODE);
      expect(snapshot()).toEqual(before);
    },
  );

  test("should stop with the no-terminal line when piped input ends before any answer", async () => {
    // Arrange
    const child = spawnSetup(ALL_ANSWERS);

    // Act
    await child.stdin.end();
    const stdout = await new Response(child.stdout).text();
    const stderr = await new Response(child.stderr).text();
    const code = await child.exited;

    // Assert (contract "No terminal": the confirm is the first read)
    expect(stderr).toContain("ERROR: setup needs a terminal or --yes.\n");
    expect(stdout).not.toContain("Cancelled");
    expect(code).toBe(2);
  });
});
