import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { leakScanText } from "./leakscan.ts";
import { loadConfig } from "./snapshot.ts";
import { starterFiles, starterTexts, STARTER_PATHS } from "./starter.ts";

const SOURCE_ROOT = join(import.meta.dir, "..", "..");

const VERSION = "1.2.3";

const tempFolders: string[] = [];

afterEach(() => {
  while (tempFolders.length > 0) {
    const folder = tempFolders.pop();
    if (folder !== undefined) {
      rmSync(folder, { recursive: true, force: true });
    }
  }
});

function source(name: string): string {
  return readFileSync(join(SOURCE_ROOT, "starter", name), "utf8");
}

describe("starterTexts", () => {
  test("should carry the three starter sources byte for byte", async () => {
    // Act
    const texts = await starterTexts();

    // Assert
    expect(texts.config).toBe(source("sync-config.json"));
    expect(texts.gitignore).toBe(source("gitignore.txt"));
    expect(texts.workflow).toBe(source("leak-scan.yml"));
  });
});

describe("starterFiles", () => {
  test("should name the config, the .gitignore and the leak-scan workflow", async () => {
    // Act
    const files = await starterFiles(VERSION);

    // Assert
    expect(Object.keys(files).sort()).toEqual([...STARTER_PATHS].sort());
    expect(STARTER_PATHS).toEqual([
      "sync-config.json",
      ".gitignore",
      ".github/workflows/leak-scan.yml",
    ]);
  });

  test("should pin the workflow to this version's tag and its scan's SHA-256", async () => {
    // Arrange
    const scanSha = createHash("sha256").update(await leakScanText()).digest("hex");

    // Act
    const workflow = (await starterFiles(VERSION))[".github/workflows/leak-scan.yml"];

    // Assert
    expect(workflow).toContain(
      `https://raw.githubusercontent.com/makubexD/SyncSettings/v${VERSION}/scripts/ci/leak-scan.sh`,
    );
    expect(workflow).toContain(`echo "${scanSha}  $RUNNER_TEMP/leak-scan.sh" | sha256sum -c -`);
    expect(workflow).toContain(`Written by mksync ${VERSION};`);
    expect(workflow).not.toContain("{{");
  });

  test("should give an example config that loads", async () => {
    // Arrange
    const files = await starterFiles(VERSION);
    const folder = mkdtempSync(join(tmpdir(), "mksync-starter-"));
    tempFolders.push(folder);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text);
    }

    // Act
    const loaded = loadConfig(folder);

    // Assert
    expect(loaded.ok).toBe(true);
  });
});
