import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootstrapTexts, isUbuntu, runBuiltInBootstrap } from "./bootstrap.ts";

const SOURCE_ROOT = join(import.meta.dir, "..", "..");

const SETTINGS_FOLDER = "/settings";

const tempFolders: string[] = [];

function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "mksync-bootstrap-"));
  tempFolders.push(folder);
  return folder;
}

/** A stand-in bootstrap that logs its arguments and exits with `code`. */
function stubScript(code: number): { script: string; log: string } {
  const folder = tempFolder();
  const log = join(folder, "args.log");
  const script = join(folder, "stub.sh");
  writeFileSync(script, `printf '%s\\n' "$*" > '${log}'\nexit ${code}\n`);
  return { script, log };
}

afterEach(() => {
  while (tempFolders.length > 0) {
    const folder = tempFolders.pop();
    if (folder !== undefined) {
      rmSync(folder, { recursive: true, force: true });
    }
  }
});

describe("bootstrapTexts", () => {
  test("should carry bootstrap/linux.sh byte for byte", async () => {
    // Arrange
    const source = readFileSync(join(SOURCE_ROOT, "bootstrap", "linux.sh"), "utf8");

    // Act
    const texts = await bootstrapTexts();

    // Assert
    expect(texts["linux.sh"]).toBe(source);
  });

  test("should carry scripts/ci/check-packages.sh byte for byte", async () => {
    // Arrange
    const source = readFileSync(
      join(SOURCE_ROOT, "scripts", "ci", "check-packages.sh"),
      "utf8",
    );

    // Act
    const texts = await bootstrapTexts();

    // Assert
    expect(texts["check-packages.sh"]).toBe(source);
  });
});

describe("runBuiltInBootstrap", () => {
  test.skipIf(process.platform === "win32")(
    "should run SYNC_BOOTSTRAP_SCRIPT with the settings folder when it is set",
    async () => {
      // Arrange
      const { script, log } = stubScript(0);

      // Act
      const code = await runBuiltInBootstrap(SETTINGS_FOLDER, ["--dry-run"], {
        ...process.env,
        SYNC_BOOTSTRAP_SCRIPT: script,
      });

      // Assert
      expect(code).toBe(0);
      expect(readFileSync(log, "utf8")).toBe(`${SETTINGS_FOLDER} --dry-run\n`);
    },
  );

  test.skipIf(process.platform === "win32")(
    "should end with the script's own exit code",
    async () => {
      // Arrange
      const { script } = stubScript(3);

      // Act
      const code = await runBuiltInBootstrap(SETTINGS_FOLDER, [], {
        ...process.env,
        SYNC_BOOTSTRAP_SCRIPT: script,
      });

      // Assert
      expect(code).toBe(3);
    },
  );
});

describe("isUbuntu", () => {
  /** An os-release file with `ID=<id>`, for SYNC_OS_RELEASE to name. */
  function osRelease(id: string): string {
    const file = join(tempFolder(), "os-release");
    writeFileSync(file, `PRETTY_NAME="Test"\nID=${id}\n`);
    return file;
  }

  test("should be true on Linux when os-release says ubuntu", () => {
    expect(isUbuntu("linux", { SYNC_OS_RELEASE: osRelease("ubuntu") })).toBe(true);
  });

  test("should be false on Linux when os-release names another distro", () => {
    expect(isUbuntu("linux", { SYNC_OS_RELEASE: osRelease("fedora") })).toBe(false);
  });

  test("should be false on Linux when os-release can't be read", () => {
    expect(isUbuntu("linux", { SYNC_OS_RELEASE: join(tempFolder(), "none") })).toBe(false);
  });

  test.each(["windows", "macos"] as const)(
    "should be false on %s whatever os-release says",
    (os) => {
      expect(isUbuntu(os, { SYNC_OS_RELEASE: osRelease("ubuntu") })).toBe(false);
    },
  );
});
