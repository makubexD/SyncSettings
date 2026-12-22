import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { leakScanText } from "./leakscan.ts";
import { loadConfig } from "./snapshot.ts";
import {
  LEAK_SCAN_WORKFLOW,
  leakScanState,
  leakScanWorkflow,
  refreshLeakScan,
  starterFiles,
  starterTexts,
  STARTER_PATHS,
} from "./starter.ts";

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

describe("leakScanState and refreshLeakScan", () => {
  const VERSION = "9.9.9";
  const OLD = "name: leak-scan (an older mksync's)" + String.fromCharCode(10);
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  function repoWith(workflow: string | undefined): string {
    const root = mkdtempSync(join(tmpdir(), "mksync-starter-"));
    roots.push(root);
    if (workflow !== undefined) {
      mkdirSync(dirname(join(root, LEAK_SCAN_WORKFLOW)), { recursive: true });
      writeFileSync(join(root, LEAK_SCAN_WORKFLOW), workflow);
    }
    return root;
  }

  test("should say nothing and write nothing when the repo has no workflow", async () => {
    const root = repoWith(undefined);

    expect(await leakScanState(root, VERSION)).toBeUndefined();
    expect(await refreshLeakScan(root, VERSION)).toBe(false);
  });

  test("should call this version's workflow current, with CRLF line endings too", async () => {
    const lf = await leakScanWorkflow(VERSION);
    const crlf = lf.split(String.fromCharCode(10)).join(String.fromCharCode(13, 10));

    expect(await leakScanState(repoWith(lf), VERSION)).toBe("current");
    expect(await leakScanState(repoWith(crlf), VERSION)).toBe("current");
    expect(await refreshLeakScan(repoWith(crlf), VERSION)).toBe(false);
  });

  test("should write this version's workflow over an older one", async () => {
    // Arrange
    const root = repoWith(OLD);

    // Act
    const wrote = await refreshLeakScan(root, VERSION);

    // Assert
    expect(wrote).toBe(true);
    expect(readFileSync(join(root, LEAK_SCAN_WORKFLOW), "utf8")).toBe(await leakScanWorkflow(VERSION));
    expect(await leakScanState(root, VERSION)).toBe("current");
  });
});
