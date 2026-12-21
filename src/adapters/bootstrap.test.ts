import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootstrapTexts, runBuiltInBootstrap } from "./bootstrap.ts";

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
