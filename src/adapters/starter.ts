/**
 * The starter a new settings repo begins from (contract "Settings repo"): an
 * example `sync-config.json`, a `.gitignore` and a leak-scan workflow. The
 * program carries them, as it carries the leak scan; `starter/` in this repo
 * is where they are edited.
 */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { builtInScript } from "./script-file.ts";
import { leakScanText } from "./leakscan.ts";
import { RELEASE_REPO } from "./release.ts";

/** The starter's sources, as the program carries them. */
export interface StarterTexts {
  readonly config: string;
  readonly gitignore: string;
  /** The workflow template, before `starterFiles` fills it in. */
  readonly workflow: string;
}

const CRLF = "\r\n";
const LF = "\n";

/** Where the leak-scan workflow lives in a settings repo. */
export const LEAK_SCAN_WORKFLOW = ".github/workflows/leak-scan.yml";

/** The files a new settings repo starts with, in the order they are written. */
export const STARTER_PATHS = [
  "sync-config.json",
  ".gitignore",
  LEAK_SCAN_WORKFLOW,
] as const;

export type StarterPath = (typeof STARTER_PATHS)[number];

/** The template's fields, filled in by `starterFiles`. */
const FIELD = {
  version: "{{VERSION}}",
  programRepo: "{{PROGRAM_REPO}}",
  sha256: "{{SHA256}}",
} as const;

/** The starter's three sources, built into the program (`builtInScript`). */
export async function starterTexts(): Promise<StarterTexts> {
  const [config, gitignore, workflow] = await Promise.all([
    builtInScript(
      () => import("../../starter/sync-config.json", { with: { type: "text" } }),
      new URL("../../starter/sync-config.json", import.meta.url),
    ),
    builtInScript(
      () => import("../../starter/gitignore.txt", { with: { type: "text" } }),
      new URL("../../starter/gitignore.txt", import.meta.url),
    ),
    builtInScript(
      () => import("../../starter/leak-scan.yml", { with: { type: "text" } }),
      new URL("../../starter/leak-scan.yml", import.meta.url),
    ),
  ]);
  return { config, gitignore, workflow };
}

/**
 * The leak-scan workflow this mksync writes: it fetches `leak-scan.sh` from
 * the program repo at tag `v<version>` and checks the SHA-256 of the scan this
 * program carries, so a newer mksync means a newer workflow.
 */
export async function leakScanWorkflow(version: string): Promise<string> {
  const [{ workflow }, scan] = await Promise.all([starterTexts(), leakScanText()]);
  const sha256 = createHash("sha256").update(scan).digest("hex");
  return workflow
    .replaceAll(FIELD.version, version)
    .replaceAll(FIELD.programRepo, RELEASE_REPO)
    .replaceAll(FIELD.sha256, sha256);
}

/** The starter's files by their path in the settings repo, for `version`. */
export async function starterFiles(
  version: string,
): Promise<Readonly<Record<StarterPath, string>>> {
  const [texts, workflow] = await Promise.all([
    starterTexts(),
    leakScanWorkflow(version),
  ]);
  return {
    "sync-config.json": texts.config,
    ".gitignore": texts.gitignore,
    [LEAK_SCAN_WORKFLOW]: workflow,
  };
}

/** The repo's leak-scan workflow against this mksync's: `current`, `old`, or
 * `undefined` when the repo has none. Line endings aside. */
export type LeakScanState = "current" | "old" | undefined;

/** Contract "Settings repo": how the repo's leak-scan workflow compares with
 * the one `version` writes. */
export async function leakScanState(
  repoRoot: string,
  version: string,
): Promise<LeakScanState> {
  let text: string;
  try {
    text = readFileSync(join(repoRoot, LEAK_SCAN_WORKFLOW), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
  return withLf(text) === withLf(await leakScanWorkflow(version)) ? "current" : "old";
}

/** Contract "Settings repo": writes `version`'s workflow over an older one;
 * true when it wrote. A repo with none is left alone. */
export async function refreshLeakScan(repoRoot: string, version: string): Promise<boolean> {
  if ((await leakScanState(repoRoot, version)) !== "old") {
    return false;
  }
  writeFileSync(join(repoRoot, LEAK_SCAN_WORKFLOW), await leakScanWorkflow(version));
  return true;
}

function withLf(text: string): string {
  return text.replaceAll(CRLF, LF);
}
