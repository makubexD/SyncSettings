/**
 * Contract "Settings repo": the GitHub and folder work behind setup's repo
 * steps. The checks before the review only read (`gh repo view`, `gh api`);
 * a temp copy (the starter, committed, or a clone) serves setup's questions,
 * and only after the review's yes does the copy move into its folder and a new
 * repo get made on GitHub.
 */

import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ghBinary, runGh } from "./gh.ts";
import { run } from "./process.ts";
import { starterFiles } from "./starter.ts";

/** How long one GitHub check may take before it counts as failed. */
const CHECK_TIMEOUT_MS = 15_000;

/** How long a clone or a create with its push may take. */
const TRANSFER_TIMEOUT_MS = 300_000;

/** The raw-content header `gh api` reads a file with. */
const RAW_HEADER = "Accept: application/vnd.github.raw";

/** gh's message for a repo that isn't there (or isn't visible to you). */
const NOT_FOUND = "Could not resolve to a Repository";

/** The starter's one commit. */
export const STARTER_COMMIT = "Start from mksync's starter";

/** The temp copy's folder name prefix. */
const COPY_PREFIX = "mksync-settings-";

function ghSync(args: readonly string[]): { code: number; stdout: string; stderr: string } {
  const result = spawnSync(ghBinary(), [...args], {
    encoding: "utf8",
    timeout: CHECK_TIMEOUT_MS,
    windowsHide: true,
  });
  return {
    code: result.status ?? -1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

/** The signed-in account's login, or `undefined` when gh can't say. */
export function ghLogin(): string | undefined {
  const result = ghSync(["api", "user", "--jq", ".login"]);
  const login = result.stdout.trim();
  return result.code === 0 && login !== "" ? login : undefined;
}

/**
 * `<you>/<name>` for the name step: `taken` when it exists and has a commit,
 * `free` when it doesn't exist or is empty (setup pushes to an empty one), or
 * gh's error line when it couldn't tell.
 */
export function nameTaken(
  you: string,
  name: string,
): "free" | "taken" | { readonly error: string } {
  const repo = `${you}/${name}`;
  const result = ghSync(["repo", "view", repo, "--json", "isEmpty"]);
  if (result.code === 0) {
    return /"isEmpty"\s*:\s*true/.test(result.stdout) ? "free" : "taken";
  }
  if (result.stderr.includes(NOT_FOUND)) {
    return "free";
  }
  const reason = result.stderr.split(/\r?\n/)[0]?.trim() || "no answer";
  return { error: `ERROR: gh couldn't check ${repo}: ${reason}` };
}

/** True when `owner/name` can be read and holds a `sync-config.json`. */
export function readableSettingsRepo(which: string): boolean {
  return (
    ghSync(["repo", "view", which]).code === 0 &&
    ghSync(["api", "-H", RAW_HEADER, `repos/${which}/contents/sync-config.json`]).code === 0
  );
}

/** True when `path` exists and isn't an empty folder (a file counts). */
export function folderHasEntries(path: string): boolean {
  try {
    return !statSync(path).isDirectory() || readdirSync(path).length > 0;
  } catch {
    // Nothing there: the repo step may make it.
    return false;
  }
}

/** A finished temp copy, or why it couldn't be made. */
export type TempCopy =
  | { readonly ok: true; readonly root: string; readonly remove: () => void }
  | { readonly ok: false; readonly message: string };

function tempParent(): string {
  return mkdtempSync(join(tmpdir(), COPY_PREFIX));
}

async function git(cwd: string, args: readonly string[]): Promise<boolean> {
  const result = await run(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    timeoutMs: CHECK_TIMEOUT_MS,
  });
  return result.code === 0 && result.timedOut !== true && result.notStarted !== true;
}

/**
 * The starter, written and committed in a temp folder: one commit,
 * `Start from mksync's starter`. On a machine with no git identity yet the
 * commit is signed as the GitHub account (`<you>@users.noreply.github.com`).
 */
export async function starterCopy(version: string, you: string): Promise<TempCopy> {
  const parent = tempParent();
  const root = join(parent, "repo");
  const remove = (): void => {
    rmSync(parent, { recursive: true, force: true });
  };
  try {
    mkdirSync(root);
    for (const [path, text] of Object.entries(await starterFiles(version))) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const identity = [
      "-c",
      `user.name=${you}`,
      "-c",
      `user.email=${you}@users.noreply.github.com`,
    ];
    const hasIdentity = await git(root, ["config", "user.email"]);
    const made =
      (await git(root, ["init", "-q", "-b", "master"])) &&
      (await git(root, ["add", "-A"])) &&
      (await git(root, [...(hasIdentity ? [] : identity), "commit", "-q", "-m", STARTER_COMMIT]));
    if (!made) {
      remove();
      return { ok: false, message: "ERROR: mksync could not write its starter in a temp folder." };
    }
    return { ok: true, root, remove };
  } catch (error) {
    remove();
    throw error;
  }
}

/** The existing repo, cloned read-only into a temp folder. */
export async function cloneCopy(which: string): Promise<TempCopy> {
  const parent = tempParent();
  const root = join(parent, "repo");
  const cloned = await runGh(parent, ["repo", "clone", which, root], TRANSFER_TIMEOUT_MS);
  if (!cloned.ok) {
    rmSync(parent, { recursive: true, force: true });
    const reason = cloned.stderr.split(/\r?\n/)[0]?.trim() || "no answer";
    return { ok: false, message: `ERROR: gh couldn't clone ${which}: ${reason}` };
  }
  return { ok: true, root, remove: () => rmSync(parent, { recursive: true, force: true }) };
}

/**
 * Moves the temp copy into `folder` (made when missing, empty when there):
 * a rename, or a copy then a delete across drives.
 */
export function moveCopy(copy: Extract<TempCopy, { ok: true }>, folder: string): void {
  if (folderHasEntries(folder)) {
    throw new Error(`${folder} exists and isn't empty`);
  }
  mkdirSync(dirname(folder), { recursive: true });
  rmSync(folder, { recursive: true, force: true });
  try {
    renameSync(copy.root, folder);
  } catch (error) {
    // The temp folder is on another drive: copy, then drop the temp copy.
    if (!(error instanceof Error && "code" in error && error.code === "EXDEV")) {
      throw error;
    }
    cpSync(copy.root, folder, { recursive: true });
  }
  copy.remove();
}

/** `gh repo create <name> --private --source <folder> --push`. */
export async function createOnGitHub(
  name: string,
  folder: string,
): Promise<{ readonly ok: boolean; readonly stderr: string }> {
  const made = await runGh(
    folder,
    ["repo", "create", name, "--private", "--source", folder, "--push"],
    TRANSFER_TIMEOUT_MS,
  );
  return { ok: made.ok, stderr: made.stderr };
}
