/**
 * Contract "Settings repo": the program carries its bash scripts (the leak
 * scan, the Ubuntu bootstrap) as text and runs each from a file of its own in
 * a fresh temp folder, removed when the run ends. The settings repo holds no
 * copy of them.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The temp folder's prefix, so a leftover one is easy to recognise. */
const SCRIPT_TMP_PREFIX = "mksync-script-";

/** Read and run by its owner only: bash reads it, nothing executes it. */
const SCRIPT_MODE = 0o600;

/**
 * Writes each of `files` (name to text) into one fresh temp folder, calls
 * `use` with that folder and removes it when `use` settles, whether it
 * returns or throws. The folder has forward slashes, so Git for Windows' bash
 * reads paths under it as written.
 */
export async function withScriptFolder<T>(
  files: Readonly<Record<string, string>>,
  use: (folder: string) => Promise<T>,
): Promise<T> {
  const folder = mkdtempSync(join(tmpdir(), SCRIPT_TMP_PREFIX));
  try {
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(folder, name), text, { mode: SCRIPT_MODE });
    }
    return await use(folder.replaceAll("\\", "/"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** `withScriptFolder` for one script: `use` gets the file's own path. */
export function withScriptFile<T>(
  text: string,
  name: string,
  use: (path: string) => Promise<T>,
): Promise<T> {
  return withScriptFolder({ [name]: text }, (folder) =>
    use(`${folder}/${name}`),
  );
}

/** What a text import of a script gives: its text as the default export. */
export interface TextModule {
  readonly default: unknown;
}

/**
 * A built-in script's text. Under Bun (`versions.bun` set: the compiled
 * program, or the clone run on Bun) `importText`, a `with { type: "text" }`
 * import the compiler builds into the program; under Node, which has no text
 * imports, the source file beside the code, since Node only runs the program
 * from a clone. Each caller passes its own import, as the compiler embeds
 * only a literal specifier.
 */
export async function builtInScript(
  importText: () => Promise<TextModule>,
  source: URL,
  versions: Readonly<{ bun?: string }> = process.versions,
): Promise<string> {
  if (versions.bun === undefined) {
    return readFileSync(source, "utf8");
  }
  const text = (await importText()).default;
  if (typeof text !== "string") {
    throw new TypeError(`${source.pathname} was not imported as text`);
  }
  return text;
}
