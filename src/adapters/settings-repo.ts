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
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { ghBinary, ghEnv, runGh } from "./gh.ts";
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

function ghSync(
  args: readonly string[],
  token?: string,
): { code: number; stdout: string; stderr: string } {
  const result = spawnSync(ghBinary(), [...args], {
    encoding: "utf8",
    timeout: CHECK_TIMEOUT_MS,
    windowsHide: true,
    ...(token === undefined ? {} : { env: ghEnv(token) }),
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

/** What the name step learns about `<you>/<name>`: `free` (no such repo),
 * `empty` (there, no commit: setup pushes to it), `taken`, or gh's error. */
export type NameState = "free" | "empty" | "taken" | { readonly error: string };

/** Reads `gh repo view <repo> --json isEmpty`'s answer. */
export function nameCheck(
  repo: string,
  result: { readonly code: number; readonly stdout: string; readonly stderr: string },
): NameState {
  if (result.code === 0) {
    return /"isEmpty"\s*:\s*true/.test(result.stdout) ? "empty" : "taken";
  }
  if (result.stderr.includes(NOT_FOUND)) {
    return "free";
  }
  const reason = result.stderr.split(/\r?\n/)[0]?.trim() || "no answer";
  return { error: `ERROR: gh couldn't check ${repo}: ${reason}` };
}

/** `<you>/<name>` for the name step. */
export function nameTaken(you: string, name: string): NameState {
  const repo = `${you}/${name}`;
  return nameCheck(repo, ghSync(["repo", "view", repo, "--json", "isEmpty"]));
}

/** The address a GitHub repo is cloned from and pushed to. */
export function githubUrl(repo: string): string {
  return `https://github.com/${repo}.git`;
}

/** Git's answer in `folder`, or `undefined` when it fails. */
function gitText(folder: string, args: readonly string[]): string | undefined {
  const result = spawnSync("git", ["-C", folder, ...args], {
    encoding: "utf8",
    timeout: CHECK_TIMEOUT_MS,
    windowsHide: true,
  });
  return result.status === 0 ? (result.stdout ?? "").trim() : undefined;
}

/** What the repo step aims at, for the rerun check. */
export type RepoTarget =
  | { readonly kind: "create"; readonly name: string }
  | { readonly kind: "clone"; readonly which: string };

/** Two paths name the same folder; git prints `/` on Windows too. */
function sameFolder(a: string, b: string): boolean {
  // The real path: Windows' temp folder can come as a short (8.3) name.
  const norm = (path: string): string => {
    const resolved = realpathSync.native(resolve(path)).split(sep).join("/");
    return process.platform === "linux" ? resolved : resolved.toLowerCase();
  };
  return norm(a) === norm(b);
}

/**
 * Contract "Settings repo", Rerun: a folder a half-done setup left. `reuse`
 * for the starter with no `origin`, or a clone of the same repo; `push` for
 * the starter whose `origin` is already `<you>/<name>`; `undefined` for
 * anything else. `origin` is read as configured, before any `insteadOf`.
 */
export function reusableFolder(
  folder: string,
  target: RepoTarget,
  /** The signed-in account; `undefined` before it is known, which takes any
   * owner's `<name>` (setup checks again once it knows). */
  you: string | undefined,
): "reuse" | "push" | undefined {
  const top = gitText(folder, ["rev-parse", "--show-toplevel"]);
  if (top === undefined || !sameFolder(top, folder)) {
    return undefined;
  }
  const origin = gitText(folder, ["config", "--get", "remote.origin.url"]);
  if (target.kind === "clone") {
    return origin === githubUrl(target.which) ? "reuse" : undefined;
  }
  if (gitText(folder, ["log", "--format=%s", "-n", "2"]) !== STARTER_COMMIT) {
    return undefined;
  }
  if (origin === undefined) {
    return "reuse";
  }
  const owner =
    you ?? /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/[^/]+\.git$/.exec(origin)?.[1];
  return owner !== undefined && origin === githubUrl(`${owner}/${target.name}`)
    ? "push"
    : undefined;
}

/**
 * Contract "Settings repo", Rerun: `folder` is a repo whose only commit is the
 * starter's and that was never pushed (no `origin/master`), as a half-done
 * create leaves it. Setup finishes it rather than taking it as a settings repo.
 */
export function halfDoneStarter(folder: string): boolean {
  const top = gitText(folder, ["rev-parse", "--show-toplevel"]);
  if (top === undefined || !sameFolder(top, folder)) {
    return false;
  }
  return (
    gitText(folder, ["log", "--format=%s", "-n", "2"]) === STARTER_COMMIT &&
    gitText(folder, ["rev-parse", "-q", "--verify", "refs/remotes/origin/master"]) === undefined
  );
}

/**
 * True when `owner/name` can be read and holds a `sync-config.json`; with the
 * owner's token, gh reads it as the owner.
 */
export function readableSettingsRepo(which: string, token?: string): boolean {
  return (
    ghSync(["repo", "view", which], token).code === 0 &&
    ghSync(["api", "-H", RAW_HEADER, `repos/${which}/contents/sync-config.json`], token).code === 0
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
  return gitIn(cwd, args, CHECK_TIMEOUT_MS);
}

async function gitIn(
  cwd: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<boolean> {
  const result = await run(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    timeoutMs,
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

/**
 * The existing repo, cloned read-only into a temp folder; with the owner's
 * token, as the owner.
 */
export async function cloneCopy(which: string, token?: string): Promise<TempCopy> {
  const parent = tempParent();
  const root = join(parent, "repo");
  const cloned = await runGh(
    parent,
    ["repo", "clone", which, root],
    TRANSFER_TIMEOUT_MS,
    token,
  );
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

/**
 * Contract "Settings repo", Running: an empty `<you>/<name>`, or the one the
 * starter's `origin` already names, gets `master` pushed; `origin` is added
 * first when the folder has none.
 */
export async function pushStarter(folder: string, repo: string): Promise<boolean> {
  const hasOrigin =
    gitText(folder, ["config", "--get", "remote.origin.url"]) !== undefined;
  const added =
    hasOrigin ||
    (await gitIn(folder, ["remote", "add", "origin", githubUrl(repo)], CHECK_TIMEOUT_MS));
  return (
    added &&
    (await gitIn(folder, ["push", "-q", "-u", "origin", "master"], TRANSFER_TIMEOUT_MS))
  );
}

/**
 * `gh repo create <name> --private --source <folder> --push`, then `origin`
 * set to `repo`'s HTTPS address whatever gh's `git_protocol` chose, so the
 * owner's login (contract "Settings repo") applies. GitHub has the repo by
 * then, so a failed set keeps gh's origin and the step still succeeds.
 */
export async function createOnGitHub(
  name: string,
  folder: string,
  repo: string,
): Promise<{ readonly ok: boolean; readonly stderr: string }> {
  const made = await runGh(
    folder,
    ["repo", "create", name, "--private", "--source", folder, "--push"],
    TRANSFER_TIMEOUT_MS,
  );
  if (made.ok) {
    await gitIn(folder, ["remote", "set-url", "origin", githubUrl(repo)], CHECK_TIMEOUT_MS);
  }
  return { ok: made.ok, stderr: made.stderr };
}
