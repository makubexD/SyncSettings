/**
 * The Linux package adapter (contract "Package drift"): reads what each
 * manager has installed, the `packages/linux/` list texts and
 * `drift-ignore.txt`, so `core/drift.ts` can compare them.
 *
 * Every tool call goes through an injectable `run` and every filesystem read
 * takes the home and root folders as parameters, so a test never reaches a
 * real manager or the real machine. The readers mirror the bash drift helpers
 * in `scripts/linux/sync.sh`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Os } from "../core/config/types.ts";
import { driftLines, parsePackageLists } from "../core/drift.ts";
import type {
  AptResult,
  Installed,
  ManagerResult,
  PackageFile,
  PackageListTexts,
  SkippedTool,
} from "../core/drift.ts";
import { decode, run as runProcess } from "./process.ts";

/** One tool run: its stdout when it exited 0, or why it did not succeed. */
export type RunResult =
  | { readonly kind: "ok"; readonly stdout: string }
  | { readonly kind: "missing" }
  | { readonly kind: "failed" };

/** One tool call: the command, its arguments, and what it printed. Async, so
 * the managers' calls can run at the same time (`readInstalled`). */
export type Run = (cmd: string, args: readonly string[]) => Promise<RunResult>;

/** Where the installed side is read: the user's home, the `DRIFT_ROOT`
 * prefix, and the tool runner (the real one by default). */
export interface InstalledInput {
  readonly home: string;
  readonly root: string;
  readonly run?: Run;
}

/** `dpkg-query`'s format: the package's status, a space, then its name. */
const DPKG_FORMAT = '-f=${db:Status-Status} ${Package}\\n';

/** `apt-mark` names carry `:arch`; bash keeps only the part before the colon. */
const ARCH_SEPARATOR = ":";

/** `snap list` rows whose `Notes` name one of these are infrastructure. */
const SNAP_INFRASTRUCTURE = /(^|,)(base|snapd)(,|$)/;

/** `snap connections` names a content interface `content` or `content[<tag>]`. */
const CONTENT_INTERFACE = /^content(\[.*\])?$/;

/** The list files under `packages/linux/`, keyed as `PackageListTexts` names them. */
const LIST_TEXTS = [
  ["apt", "apt.txt"],
  ["deb", "deb.txt"],
  ["snap", "snap.txt"],
  ["npm", "npm.txt"],
  ["pipx", "pipx.txt"],
  ["vscode", "vscode-extensions.txt"],
  ["font", "fonts.txt"],
  ["extension", "gnome-extensions.txt"],
] as const;

type ListTextField = (typeof LIST_TEXTS)[number][0];

/** The repo files `drift_source_names <dir> lists` reaches. */
const SOURCE_EXTENSIONS = [".sources", ".list"] as const;

/** The repo file extension `drift_apt_key` reaches. */
const KEY_EXTENSION = ".gpg";

/** The font folder the contract's font manager reads. */
const FONT_FOLDER = [".local", "share", "fonts", "NerdFonts"] as const;

/** The extension folder the contract's extension manager reads. */
const EXTENSION_FOLDER = [".local", "share", "gnome-shell", "extensions"] as const;

/** The system folders apt sources and keys live in, under `<root>`. */
const SOURCES_FOLDER = ["etc", "apt", "sources.list.d"] as const;

const SHARED_KEYRINGS = ["usr", "share", "keyrings"] as const;

const LOCAL_KEYRINGS = ["etc", "apt", "keyrings"] as const;

/** The nvm folder whose version folders `sort -V` picks from. */
const NVM_VERSIONS = [".nvm", "versions", "node"] as const;

const encoder = new TextEncoder();

/**
 * How long one package manager may run: a wedged `snapd` or a `code` whose
 * server is gone must not hang a preview or a push. A timeout is `failed`,
 * so the manager's row becomes a `SKIPPED` line (contract "Package drift").
 */
const MANAGER_TIMEOUT_MS = 20_000;

/**
 * The real runner: `cmd` with an argument array and no shell, like the dconf
 * adapter. A missing command is `missing`, a non-zero exit, a timeout or any
 * other spawn error is `failed`.
 */
export async function runCommand(
  cmd: string,
  args: readonly string[],
): Promise<RunResult> {
  const result = await runProcess([cmd, ...args], {
    stdout: "pipe",
    stderr: "ignore",
    timeoutMs: MANAGER_TIMEOUT_MS,
  });
  if (result.missing === true) {
    return { kind: "missing" };
  }
  if (result.notStarted === true || result.code !== 0) {
    return { kind: "failed" };
  }
  return { kind: "ok", stdout: decode(result.stdout) };
}

/**
 * `<root>` for the apt-source and apt-key lookups (contract "Package drift"):
 * `DRIFT_ROOT` when set and not empty, `/` otherwise. A test points it at a
 * temp folder; on a real machine the default reads the real `/etc` and
 * `/usr/share/keyrings`.
 */
export function driftRoot(
  env: Readonly<Record<string, string | undefined>>,
): string {
  const value = env.DRIFT_ROOT;
  return value === undefined || value === "" ? "/" : value;
}

/** `LC_ALL=C sort` order: UTF-8 bytes, not UTF-16 code units. */
function compareC(left: string, right: string): number {
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  const shared = Math.min(leftBytes.length, rightBytes.length);
  for (let i = 0; i < shared; i++) {
    const leftByte = leftBytes[i] ?? 0;
    const rightByte = rightBytes[i] ?? 0;
    if (leftByte !== rightByte) {
      return leftByte - rightByte;
    }
  }
  return leftBytes.length - rightBytes.length;
}

/** `sort -u`: empty names dropped, C-sorted, one copy each. */
function uniqueSorted(names: readonly string[]): string[] {
  const sorted = names.filter((name) => name !== "").sort(compareC);
  return sorted.filter(
    (name, index) => index === 0 || name !== sorted[index - 1],
  );
}

/** A manager that could not answer, with the contract's note. */
function skipped(note: string): SkippedTool {
  return { skipped: note };
}

/** The first whitespace-separated field of a line, as awk's `$1`. */
function firstWord(line: string): string {
  return line.trim().split(/\s+/)[0] ?? "";
}

/** `apt-mark`'s `:arch` suffix dropped, as `awk -F:` does. */
function withoutArch(name: string): string {
  const colon = name.indexOf(ARCH_SEPARATOR);
  return colon === -1 ? name : name.slice(0, colon);
}

/** Everything directly inside `dir`, or none when it is missing or unreadable. */
function namesIn(dir: string): readonly string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Entries directly inside `dir`, minus dotfiles, which the bash glob skips. */
function visibleNames(dir: string): readonly string[] {
  return namesIn(dir).filter((name) => !name.startsWith("."));
}

/** `[[ -d path ]]`, following symlinks as bash's test does. */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** `[[ -f path ]]`, following symlinks as bash's test does. */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** A file's bytes, or none when it cannot be read; the content check counts an
 * unreadable file as not installed. */
function readBytes(path: string): Uint8Array | undefined {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

/** A text file's content, or none when it is missing or unreadable. */
function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** A `PackageFile`; `content` is left out when the file cannot be read. */
function packageFile(path: string, name: string): PackageFile {
  const content = readBytes(path);
  return content === undefined ? { name } : { name, content };
}

/** The regular files directly in `dir` whose name `accept` keeps, C-sorted. */
function filesIn(
  dir: string,
  accept: (name: string) => boolean,
): PackageFile[] {
  return visibleNames(dir)
    .filter(accept)
    .filter((name) => isFile(join(dir, name)))
    .sort(compareC)
    .map((name) => packageFile(join(dir, name), name));
}

/** Folders directly inside `dir`, as `drift_folders` lists them. */
function folderNames(dir: string): string[] {
  return uniqueSorted(
    visibleNames(dir).filter((name) => isDirectory(join(dir, name))),
  );
}

/** `npm_packages`: one `@scope/name` per scoped package, one name per plain
 * package, and no dotfiles. npm itself is never called. */
function npmPackages(nodeDir: string): string[] {
  const packages: string[] = [];
  for (const name of visibleNames(nodeDir)) {
    const path = join(nodeDir, name);
    if (!isDirectory(path)) {
      continue;
    }
    if (!name.startsWith("@")) {
      packages.push(name);
      continue;
    }
    for (const sub of visibleNames(path)) {
      if (isDirectory(join(path, sub))) {
        packages.push(`${name}/${sub}`);
      }
    }
  }
  return uniqueSorted(packages);
}

/** Digit and non-digit runs, alternating from the start. */
function versionParts(value: string): string[] {
  return value.match(/\d+|\D+/g) ?? [];
}

/** Two digit runs by value, ignoring leading zeros. */
function compareNumbers(left: string, right: string): number {
  const a = left.replace(/^0+/, "") || "0";
  const b = right.replace(/^0+/, "") || "0";
  if (a.length !== b.length) {
    return a.length - b.length;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/** `sort -V`'s order: digit runs numerically, everything else by byte. */
function compareVersions(left: string, right: string): number {
  const leftParts = versionParts(left);
  const rightParts = versionParts(right);
  const shared = Math.min(leftParts.length, rightParts.length);
  for (let i = 0; i < shared; i++) {
    const a = leftParts[i] ?? "";
    const b = rightParts[i] ?? "";
    const aIsNumber = /^\d+$/.test(a);
    const bIsNumber = /^\d+$/.test(b);
    const difference =
      aIsNumber && bIsNumber ? compareNumbers(a, b) : compareC(a, b);
    if (difference !== 0) {
      return difference;
    }
  }
  return leftParts.length - rightParts.length;
}

/** `sort -V`'s order, with byte order breaking an exact tie. */
function versionOrder(left: string, right: string): number {
  const difference = compareVersions(left, right);
  return difference === 0 ? compareC(left, right) : difference;
}

/** The newest version folder, as `sort -V | tail -n 1` picks it. */
function newestVersion(dir: string): string | undefined {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  let newest: string | undefined;
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    if (newest === undefined || versionOrder(entry.name, newest) > 0) {
      newest = entry.name;
    }
  }
  return newest;
}

/** Two `dpkg-query` sources for apt: present from statuses, chosen from
 * `apt-mark showmanual`. The bash order is kept: a failed dpkg-query never
 * reaches apt-mark, and a failed apt-mark keeps the present set so the
 * missing lines still print. */
async function aptInstalled(run: Run): Promise<AptResult> {
  const query = await run("dpkg-query", ["-W", DPKG_FORMAT]);
  if (query.kind === "missing") {
    return skipped("dpkg-query not installed");
  }
  if (query.kind === "failed") {
    return skipped("dpkg-query failed");
  }
  const present = uniqueSorted(
    query.stdout.split("\n").flatMap((line) => {
      const fields = line.trim().split(/\s+/);
      const status = fields[0];
      const name = fields[1];
      return status === "installed" && name !== undefined ? [name] : [];
    }),
  );

  const manual = await run("apt-mark", ["showmanual"]);
  if (manual.kind === "missing") {
    return { present, chosen: skipped("apt-mark not installed") };
  }
  if (manual.kind === "failed") {
    return { present, chosen: skipped("apt-mark failed") };
  }
  const chosen = uniqueSorted(
    manual.stdout
      .split("\n")
      .map(firstWord)
      .filter((name) => name !== "")
      .map(withoutArch),
  );
  return { present, chosen };
}

/**
 * The snaps that lend a `content` slot to another snap, from
 * `snap connections`: shared runtimes such as GNOME or Mesa, installed for
 * the snap that plugs them. A failed or missing call names none, so chosen
 * stays as `snap list` gives it.
 */
function contentProviders(result: RunResult): ReadonlySet<string> {
  if (result.kind !== "ok") {
    return new Set();
  }
  const providers = new Set<string>();
  for (const line of result.stdout.split("\n").slice(1)) {
    const [iface, plug, slot] = line.trim().split(/\s+/);
    if (iface === undefined || plug === undefined || slot === undefined) {
      continue;
    }
    if (!CONTENT_INTERFACE.test(iface)) {
      continue;
    }
    const plugSnap = plug.split(":")[0];
    const slotSnap = slot.split(":")[0];
    if (slotSnap !== undefined && slotSnap !== "" && slotSnap !== plugSnap) {
      providers.add(slotSnap);
    }
  }
  return providers;
}

/** `snap list`, without the header and the base/snapd rows; chosen also
 * leaves out the content providers (`contentProviders`). */
async function snapInstalled(run: Run): Promise<ManagerResult> {
  const [result, connections] = await Promise.all([
    run("snap", ["list"]),
    run("snap", ["connections"]),
  ]);
  if (result.kind === "missing") {
    return skipped("snap not installed");
  }
  if (result.kind === "failed") {
    return skipped("snap failed");
  }
  const present = uniqueSorted(
    result.stdout.split("\n").flatMap((line, index) => {
      if (index === 0) {
        return [];
      }
      const fields = line.trim().split(/\s+/).filter((field) => field !== "");
      const notes = fields[fields.length - 1];
      const name = fields[0];
      if (name === undefined || notes === undefined) {
        return [];
      }
      return SNAP_INFRASTRUCTURE.test(notes) ? [] : [name];
    }),
  );
  const providers = contentProviders(connections);
  return { present, chosen: present.filter((name) => !providers.has(name)) };
}

/** The newest nvm version's `lib/node_modules` folders; a missing nvm folder
 * is `nvm not installed`, as bash reports it. */
function npmInstalled(home: string): ManagerResult {
  const versions = join(home, ...NVM_VERSIONS);
  const newest = newestVersion(versions);
  if (newest === undefined) {
    return skipped("nvm not installed");
  }
  const present = npmPackages(join(versions, newest, "lib", "node_modules"));
  return { present, chosen: present };
}

/** `pipx list --short`, first field of each line. */
async function pipxInstalled(run: Run): Promise<ManagerResult> {
  const result = await run("pipx", ["list", "--short"]);
  if (result.kind === "missing") {
    return skipped("pipx not installed");
  }
  if (result.kind === "failed") {
    return skipped("pipx failed");
  }
  const present = uniqueSorted(result.stdout.split("\n").map(firstWord));
  return { present, chosen: present };
}

/** `code --list-extensions`, one extension per line. */
async function vscodeInstalled(run: Run): Promise<ManagerResult> {
  const result = await run("code", ["--list-extensions"]);
  if (result.kind === "missing") {
    return skipped("code not installed");
  }
  if (result.kind === "failed") {
    return skipped("code failed");
  }
  const present = uniqueSorted(result.stdout.split("\n"));
  return { present, chosen: present };
}

/** A folder-backed manager: the folder names are both present and chosen, and
 * a missing folder means nothing is installed, not `SKIPPED`. */
function folderInstalled(dir: string): ManagerResult {
  const present = folderNames(dir);
  return { present, chosen: present };
}

/** A repo or system file is a source when its name has a source extension. */
function isSourceName(name: string): boolean {
  return SOURCE_EXTENSIONS.some((extension) => name.endsWith(extension));
}

/** The system keyrings, `usr/share/keyrings` before `etc/apt/keyrings`, so a
 * name in both keeps the copy bash finds first. */
function systemKeys(root: string): PackageFile[] {
  const seen = new Set<string>();
  const files: PackageFile[] = [];
  for (const folder of [SHARED_KEYRINGS, LOCAL_KEYRINGS]) {
    for (const file of filesIn(join(root, ...folder), (name) =>
      name.endsWith(KEY_EXTENSION),
    )) {
      if (seen.has(file.name)) {
        continue;
      }
      seen.add(file.name);
      files.push(file);
    }
  }
  return files.sort((left, right) => compareC(left.name, right.name));
}

/**
 * The contract's system side: what this machine's managers report. The apt
 * chain (`dpkg-query`, then `apt-mark`), `snap`, `pipx` and `code` start
 * together, since none reads what another writes; the result keeps the
 * contract's order (apt, snap, npm, pipx, vscode, font, extension, apt-source,
 * apt-key), so the drift lines don't depend on which answers first. A failing
 * tool only skips its own manager. `root` is `<root>` of the apt-source and
 * apt-key rows (`DRIFT_ROOT`).
 */
export async function readInstalled(input: InstalledInput): Promise<Installed> {
  const run = input.run ?? runCommand;
  const [apt, snap, pipx, vscode] = await Promise.all([
    aptInstalled(run),
    snapInstalled(run),
    pipxInstalled(run),
    vscodeInstalled(run),
  ]);
  return {
    apt,
    snap,
    npm: npmInstalled(input.home),
    pipx,
    vscode,
    font: folderInstalled(join(input.home, ...FONT_FOLDER)),
    extension: folderInstalled(join(input.home, ...EXTENSION_FOLDER)),
    "apt-source": {
      files: filesIn(join(input.root, ...SOURCES_FOLDER), () => true),
    },
    "apt-key": { files: systemKeys(input.root) },
  };
}

/**
 * The repo side: the text of each `packages/linux/` list and the content of
 * its `apt-sources/` and `keyrings/` files, in the shape `parsePackageLists`
 * reads. A missing or unreadable file is left out, as `package_names` treats
 * it as empty.
 */
export function readPackageLists(folder: string): PackageListTexts {
  const texts: { -readonly [K in ListTextField]?: string } & {
    sources?: readonly PackageFile[];
    keys?: readonly PackageFile[];
  } = {};
  for (const [field, file] of LIST_TEXTS) {
    const content = readText(join(folder, file));
    if (content !== undefined) {
      texts[field] = content;
    }
  }
  const sources = filesIn(join(folder, "apt-sources"), isSourceName);
  if (sources.length > 0) {
    texts.sources = sources;
  }
  const keys = filesIn(join(folder, "apt-sources", "keyrings"), (name) =>
    name.endsWith(KEY_EXTENSION),
  );
  if (keys.length > 0) {
    texts.keys = keys;
  }
  return texts;
}

/**
 * The lines of `packages/linux/drift-ignore.txt`: `<manager> <name>` entries.
 * The core parses them; blank lines are dropped and a missing file gives none.
 */
export function readDriftIgnore(folder: string): readonly string[] {
  const text = readText(join(folder, "drift-ignore.txt"));
  if (text === undefined) {
    return [];
  }
  return text.split("\n").filter((line) => line.trim() !== "");
}

/** The `packages/linux/` folder the report reads, under the repo root. */
const PACKAGES_FOLDER = ["packages", "linux"] as const;

/**
 * The drift report's lines (contract "Package drift"), the one reader export,
 * preview and `mksync doctor` share, so the doctor's count is what preview
 * prints. `undefined` when there is no report: not Linux, no `packages/linux/`
 * folder, or a read that threw.
 */
export async function readDriftReport(
  repoRoot: string,
  os: Os,
  home: string,
  env: Readonly<Record<string, string | undefined>>,
  run?: Run,
): Promise<readonly string[] | undefined> {
  if (os !== "linux") {
    return undefined;
  }
  const folder = join(repoRoot, ...PACKAGES_FOLDER);
  if (!isDirectory(folder)) {
    return undefined;
  }
  try {
    const lists = parsePackageLists(readPackageLists(folder));
    const installed = await readInstalled({
      home,
      root: driftRoot(env),
      ...(run !== undefined ? { run } : {}),
    });
    return driftLines(lists, installed, readDriftIgnore(folder));
  } catch (error) {
    // The report never changes a run's outcome (contract "Package drift"):
    // a folder that cannot be read is no report, not a failed push.
    if (error instanceof Error) {
      return undefined;
    }
    throw error;
  }
}
