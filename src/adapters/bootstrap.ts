/**
 * Contract "Settings repo": the Ubuntu bootstrap is built into the program.
 * `bootstrap/linux.sh` and the package check it runs first
 * (`scripts/ci/check-packages.sh`, found beside it) are written into one temp
 * folder and run as `bash <folder>/linux.sh <settings folder> [options]`, the
 * terminal handed over, as `mksync setup --bootstrap` and `mksync bootstrap`
 * need. `SYNC_BOOTSTRAP_SCRIPT`, when set, names a script to run instead: the
 * shared cases' stub, as `SYNC_OS_RELEASE` names their os-release.
 */

import type { Os } from "../core/config/types.ts";
import { readOsId } from "./osname.ts";
import { run } from "./process.ts";
import { builtInScript, withScriptFolder } from "./script-file.ts";

/** The built-in copy's file names, as the script finds its package check. */
const BOOTSTRAP_FILE = "linux.sh";
const CHECK_PACKAGES_FILE = "check-packages.sh";

/** The variable naming a script to run in place of the built-in one. */
const OVERRIDE_VARIABLE = "SYNC_BOOTSTRAP_SCRIPT";

/** Contract "Cancel and interrupt": 128 plus SIGINT's number. */
const INTERRUPTED_CODE = 130;

/** The os-release ID of the only machines the bootstrap runs on. */
const UBUNTU_ID = "ubuntu";

/** Whether the bootstrap can run here: Linux whose os-release (or the file
 * `SYNC_OS_RELEASE` names) has `ID=ubuntu`. */
export function isUbuntu(
  os: Os,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return os === "linux" && readOsId(env) === UBUNTU_ID;
}

/** The bootstrap's files by name, built into the program (`builtInScript`). */
export async function bootstrapTexts(): Promise<Record<string, string>> {
  const [bootstrap, checkPackages] = await Promise.all([
    builtInScript(
      () => import("../../bootstrap/linux.sh", { with: { type: "text" } }),
      new URL("../../bootstrap/linux.sh", import.meta.url),
    ),
    builtInScript(
      () =>
        import("../../scripts/ci/check-packages.sh", { with: { type: "text" } }),
      new URL("../../scripts/ci/check-packages.sh", import.meta.url),
    ),
  ]);
  return { [BOOTSTRAP_FILE]: bootstrap, [CHECK_PACKAGES_FILE]: checkPackages };
}

/**
 * Runs the bootstrap on `settingsFolder` with `args` after it, in `env` (the
 * child's whole environment), with the terminal inherited, and returns the
 * script's exit code. The built-in copy unless `env` names an override.
 * Ctrl-C reaches the script, which owns the terminal; mksync waits for it and
 * ends with its code (130). A Ctrl-C while the temp folder is written starts
 * no script and ends with 130 too. Either way the temp folder is removed.
 */
export async function runBuiltInBootstrap(
  settingsFolder: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<number> {
  let interrupted = false;
  const noteInterrupt = (): void => {
    // During the script it gets the same SIGINT and decides; mksync waits.
    interrupted = true;
  };
  const runScript = async (script: string): Promise<number> => {
    if (interrupted) {
      return INTERRUPTED_CODE;
    }
    const result = await run(["bash", script, settingsFolder, ...args], {
      inherit: true,
      env,
    });
    return result.code;
  };
  process.on("SIGINT", noteInterrupt);
  try {
    const override = env[OVERRIDE_VARIABLE];
    if (override !== undefined && override !== "") {
      return await runScript(override);
    }
    return await withScriptFolder(await bootstrapTexts(), (folder) =>
      runScript(`${folder}/${BOOTSTRAP_FILE}`),
    );
  } finally {
    process.off("SIGINT", noteInterrupt);
  }
}
