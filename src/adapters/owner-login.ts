/**
 * Contract "Settings repo", the owner's GitHub login: the settings repo's own
 * git login for github.com, written into its `.git/config` only, so `pull` and
 * `push` sign in as the repo's owner while `gh`'s active account is another.
 * The token is never read here: git asks gh for it each time.
 */

import { join } from "node:path";
import { decode, run } from "./process.ts";

/** What the login step prints; it never fails setup. */
export interface LoginOutcome {
  readonly code: 0;
  readonly stdout: string;
  readonly stderr: string;
}

/** The git config key the login lives in. */
export const LOGIN_KEY = "credential.https://github.com.helper";

/** How long one `git config` write may take. */
const WRITE_TIMEOUT_MS = 15_000;

/** The reason a failed write gives when git printed none. */
const NO_REASON = "no answer";

/** One `git config` write: done, or git's first stderr line. */
type WriteResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/**
 * The helper git runs: gh's token for `owner`. No double quotes, which
 * PowerShell 5.1 strips.
 */
export function ownerLoginHelper(owner: string): string {
  return (
    `!f() { test $1 = get || return 0; t=$(gh auth token --hostname github.com --user ${owner})` +
    ` && test -n $t && echo username=${owner} && echo password=$t; }; f`
  );
}

async function gitConfig(folder: string, args: readonly string[]): Promise<WriteResult> {
  const result = await run(["git", "-C", folder, "config", "--local", ...args], {
    stdout: "ignore",
    stderr: "pipe",
    timeoutMs: WRITE_TIMEOUT_MS,
  });
  if (result.code === 0 && result.timedOut !== true && result.notStarted !== true) {
    return { ok: true };
  }
  const reason = decode(result.stderr).split(/\r?\n/)[0]?.trim().replace(/[.]$/, "");
  return { ok: false, reason: reason === undefined || reason === "" ? NO_REASON : reason };
}

/**
 * Writes the empty value and then the owner's helper (a rerun keeps exactly
 * those two), and names the owner. A failing write is a warning, never a
 * failure: the empty value alone would leave git with no helper, so it is
 * unset again when the second write fails.
 */
export async function writeOwnerLogin(folder: string, owner: string): Promise<LoginOutcome> {
  const emptied = await gitConfig(folder, ["--replace-all", LOGIN_KEY, ""]);
  const added = emptied.ok
    ? await gitConfig(folder, ["--add", LOGIN_KEY, ownerLoginHelper(owner)])
    : emptied;
  if (added.ok) {
    return { code: 0, stdout: `  Git signs in to github.com as ${owner} in ${folder}\n`, stderr: "" };
  }
  if (emptied.ok) {
    await gitConfig(folder, ["--unset-all", LOGIN_KEY]);
  }
  const file = join(folder, ".git", "config");
  return {
    code: 0,
    stdout: "",
    stderr: `WARNING: could not write the GitHub login to ${file}: ${added.reason}.\n`,
  };
}
