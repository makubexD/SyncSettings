/**
 * `mksync update` (contract "Update", decision 5): find the latest release,
 * download and check it, and replace the running program with it. The pure
 * decision (asset name, version order, checksum match) lives in
 * `core/update/update.ts`; this flow owns the I/O and the order of the checks.
 *
 * Every effect is a dependency, so the flow is testable without the network,
 * a release or a real `gh`.
 */

import { createHash } from "node:crypto";
import { chmodSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { decode } from "../adapters/process.ts";
import {
  download,
  latestTag,
  releaseBase,
  useGh,
} from "../adapters/release.ts";
import {
  assetName,
  isNewer,
  parseSums,
  planUpdate,
} from "../core/update/update.ts";
import { failure } from "./export.ts";
import type { Result } from "./export.ts";

/** The file the program is written to before it replaces the running one. */
const NEW_SUFFIX = ".new";

/** The name a running Windows program is moved to before the replacement,
 * because the OS will not overwrite a file that is running. */
export const OLD_PROGRAM_NAME = "mksync.old.exe";

/** An installed program is executable by everyone, as `~/.local/bin/mksync`
 * is. */
const PROGRAM_MODE = 0o755;

/** The `SHA256SUMS` file every release carries. */
const SUMS_NAME = "SHA256SUMS";

/** The refusal when the program runs from the clone: `git pull` updates that
 * copy, and downloading over it would fight the clone. */
const LAUNCHER_ERROR =
  "ERROR: mksync runs from the clone here; update it with git pull.";

/** The program's own file names; any other `execPath` is a runtime (`bun`,
 * `node`) running the source, which an update must never overwrite. */
const PROGRAM_NAMES: readonly string[] = ["mksync", "mksync.exe"];

/** Whether `execPath` is the compiled program rather than the runtime that
 * runs the source. */
export function isInstalledProgram(execPath: string): boolean {
  return PROGRAM_NAMES.includes(basename(execPath).toLowerCase());
}

/** The release has no asset for this platform and CPU. */
function noAssetError(platform: string, arch: string): string {
  return `ERROR: no mksync release for ${platform}-${arch}.`;
}

/** Every failed lookup or download prints the same line, with the reason the
 * adapter gave. */
function cannotGet(error: string): Result {
  return failure(`ERROR: cannot get the mksync release: ${error}.`, 1);
}

/** The release is no newer than the running program. */
function upToDate(current: string): Result {
  return { code: 0, stdout: `mksync ${current} is up to date.\n`, stderr: "" };
}

/** Delete a file that may not be there, for the leftover of an earlier
 * Windows update. */
function removeIfPresent(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if (!isMissing(error)) {
      throw error;
    }
  }
}

/** Whether a caught fs error means the file was not there to begin with. */
function isMissing(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) {
    return false;
  }
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** The install folder refused the new program; the old one still runs. */
function cannotReplace(execPath: string, error: unknown): Result {
  const reason = error instanceof Error ? error.message : String(error);
  return failure(
    `ERROR: cannot replace ${execPath}: ${reason}; nothing changed.`,
    1,
  );
}

/**
 * Rename `newPath` over the running program, or `undefined` on success. On
 * Windows the running program moves to `mksync.old.exe` first and moves back
 * when the second rename fails, so a failure never leaves no program.
 */
function replaceProgram(
  newPath: string,
  execPath: string,
  platform: string,
): Result | undefined {
  const oldPath = join(dirname(execPath), OLD_PROGRAM_NAME);
  const isWindows = platform === "win32";
  try {
    if (isWindows) {
      removeIfPresent(oldPath);
      renameSync(execPath, oldPath);
    }
  } catch (error) {
    removeIfPresent(newPath);
    return cannotReplace(execPath, error);
  }
  try {
    renameSync(newPath, execPath);
  } catch (error) {
    if (isWindows) {
      renameSync(oldPath, execPath);
    }
    removeIfPresent(newPath);
    return cannotReplace(execPath, error);
  }
  return undefined;
}

/** What `mksync update` reads from the run: the running version and path, the
 * machine it runs on, and the environment. */
export interface UpdateDeps {
  /** The version the running program reports (`mksync --version`). */
  readonly current: string;
  /** The program's own path, which a successful update replaces. */
  readonly execPath: string;
  /** `process.platform`, so the release asset can be picked. */
  readonly platform: string;
  /** `process.arch`, so the release asset can be picked. */
  readonly arch: string;
  /** The environment `MKSYNC_RELEASE_URL` and `MKSYNC_LAUNCHER` are read
   * from. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Contract "Update", progress: told each step's line as the step ends.
   * Left out when stderr isn't a terminal, so nothing extra prints. */
  readonly progress?: (line: string) => void;
  /** Milliseconds for the progress times; `performance.now` by default. */
  readonly now?: () => number;
}

const MS_PER_SECOND = 1000;
const BYTES_PER_MB = 1_000_000;

/** Seconds to one decimal, as the progress lines print them. */
function seconds(ms: number): string {
  return `${(ms / MS_PER_SECOND).toFixed(1)}s`;
}

/** Contract "Update": the release notes' page for `tag`. */
export function whatsNewLine(base: string, tag: string): string {
  return `What's new: ${base.replace(/\/+$/, "")}/tag/${tag}`;
}

/** Contract "Update", progress: one step's line, two spaces in. */
export function progressLine(
  step:
    | { readonly kind: "latest"; readonly tag: string }
    | {
        readonly kind: "downloaded";
        readonly asset: string;
        readonly bytes: number;
      }
    | { readonly kind: "checksum" }
    | { readonly kind: "replaced"; readonly program: string },
  elapsedMs: number,
): string {
  const time = seconds(elapsedMs);
  switch (step.kind) {
    case "latest":
      return `  Latest release: ${step.tag} (${time})`;
    case "downloaded":
      return `  Downloaded ${step.asset}, ${(step.bytes / BYTES_PER_MB).toFixed(1)} MB (${time})`;
    case "checksum":
      return `  Checksum OK (${time})`;
    case "replaced":
      return `  Replaced ${step.program} (${time})`;
  }
}

/** Times the steps and reports each one's line; silent without `progress`. */
function stepClock(deps: UpdateDeps): {
  readonly done: (step: Parameters<typeof progressLine>[0]) => void;
} {
  const now = deps.now ?? (() => performance.now());
  let started = now();
  return {
    done: (step) => {
      const ended = now();
      deps.progress?.(progressLine(step, ended - started));
      started = ended;
    },
  };
}

/** The dependencies of a real run: the process facts. */
export function defaultUpdateDeps(version: string): UpdateDeps {
  return {
    current: version,
    execPath: process.execPath,
    platform: process.platform,
    arch: process.arch,
    env: process.env,
  };
}

/**
 * Fetch the latest release, check it against `SHA256SUMS` and, when it is
 * newer, write it beside the running program and rename it over. Nothing is
 * written before every check passes; a failure leaves the program as it was.
 */
export async function executeUpdate(deps: UpdateDeps): Promise<Result> {
  if (deps.env.MKSYNC_LAUNCHER === "1" || !isInstalledProgram(deps.execPath)) {
    return failure(LAUNCHER_ERROR, 2);
  }
  const asset = assetName(deps.platform, deps.arch);
  if (asset === undefined) {
    return failure(noAssetError(deps.platform, deps.arch), 1);
  }
  const base = releaseBase(deps.env);
  const clock = stepClock(deps);
  // Decided once, so the tag and both files come from the same source.
  const viaGh = await useGh(deps.env);
  const latest = await latestTag(base, viaGh);
  if (!latest.ok) {
    return cannotGet(latest.error);
  }
  clock.done({ kind: "latest", tag: latest.value });
  if (!isNewer(deps.current, latest.value)) {
    return upToDate(deps.current);
  }
  // The download is the slow step: say it started, not only when it ends.
  deps.progress?.(`  Downloading ${asset}...`);
  const sumsText = await download(base, latest.value, SUMS_NAME, viaGh);
  if (!sumsText.ok) {
    return cannotGet(sumsText.error);
  }
  const sums = parseSums(decode(sumsText.value));
  if (!sums.ok) {
    return failure(`ERROR: SHA256SUMS: ${sums.error}.`, 1);
  }
  const program = await download(base, latest.value, asset, viaGh);
  if (!program.ok) {
    return cannotGet(program.error);
  }
  clock.done({ kind: "downloaded", asset, bytes: program.value.byteLength });
  const downloadedSha = createHash("sha256")
    .update(program.value)
    .digest("hex");
  const plan = planUpdate({
    current: deps.current,
    latestTag: latest.value,
    expectedSha: sums.value.get(asset) ?? "",
    downloadedSha,
  });
  if (plan.kind === "mismatch") {
    return failure(
      `ERROR: ${asset}: checksum does not match SHA256SUMS; nothing changed.`,
      1,
    );
  }
  if (plan.kind === "up-to-date") {
    return upToDate(deps.current);
  }
  clock.done({ kind: "checksum" });
  const newPath = `${deps.execPath}${NEW_SUFFIX}`;
  try {
    writeFileSync(newPath, program.value);
    if (deps.platform !== "win32") {
      chmodSync(newPath, PROGRAM_MODE);
    }
  } catch (error) {
    removeIfPresent(newPath);
    return cannotReplace(deps.execPath, error);
  }
  const replaced = replaceProgram(newPath, deps.execPath, deps.platform);
  if (replaced !== undefined) {
    return replaced;
  }
  clock.done({ kind: "replaced", program: deps.execPath });
  return {
    code: 0,
    stdout: `mksync updated: ${plan.from} -> ${plan.to}.\n${whatsNewLine(base, latest.value)}\n`,
    stderr: "",
  };
}
