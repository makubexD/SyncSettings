import type { ImportStyle, Result } from "../config/types.ts";

const NO_LAYER = "no layer holds the file";

const LAYER_PLACEHOLDER = "{layer}";

/** The line that starts the import block: everything below it is the engine's. */
export const IMPORT_MARKER =
  "<!-- mksync: layers below are written by mksync pull -->";

/** The shell style's marker line (contract "import entries", importStyle). */
export const SHELL_IMPORT_MARKER =
  "# mksync: layers below are written by mksync pull";

/** A line the shell style writes for one layer's side file. */
const SHELL_LINE_RE =
  /^if \[ -f "\$HOME\/[^"]*" \]; then \. "\$HOME\/[^"]*"; fi$/;

/**
 * How an `import` entry's block lines are written (contract "import
 * entries", importStyle): `markdown` writes `@<name>` for each layer that holds
 * a file; `shell` writes a guarded `.` line for every later slot, with the
 * side file's path under `$HOME` (`homeFolder` is the local file's folder
 * under `~/`, empty for `~` itself).
 */
export type ImportStyleLines =
  | { readonly style: "markdown" }
  | { readonly style: "shell"; readonly homeFolder: string };

const MARKDOWN: ImportStyleLines = { style: "markdown" };

/**
 * One layer's slot for an `import` entry, in layer order (base first). The
 * label is what replaces `{layer}` in the import name; the base text's label is
 * never used. `bytes` undefined means the layer holds no file.
 */
export interface ImportLayer {
  readonly label: string;
  readonly repoPath: string;
  readonly bytes: Uint8Array | undefined;
}

interface ImportSideFile {
  readonly name: string;
  readonly repoPath: string;
  readonly bytes: Uint8Array;
}

/** The local file read as its parts: the text above the marker, the block
 * (marker, import lines and blank lines) and the lines after it. */
interface LocalParts {
  readonly above: string;
  readonly block: string;
  readonly below: string;
  readonly hasMarker: boolean;
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function foldEol(text: string): string {
  return text.replaceAll("\r\n", "\n");
}

function toEol(text: string, eol: "\n" | "\r\n"): string {
  return eol === "\n" ? text : text.replaceAll("\n", "\r\n");
}

function isPresent(
  layer: ImportLayer,
): layer is ImportLayer & { readonly bytes: Uint8Array } {
  return layer.bytes !== undefined;
}

/** Where the base text's layer sits: the first slot that holds the file. */
function baseIndex(layers: readonly ImportLayer[]): number {
  return layers.findIndex(isPresent);
}

/** The layers the block names, after the base text's: every slot for shell,
 * only those that hold a file for markdown (an `@` line can't be guarded). */
function blockLayers(
  layers: readonly ImportLayer[],
  lines: ImportStyleLines,
): readonly ImportLayer[] {
  const later = layers.slice(baseIndex(layers) + 1);
  return lines.style === "shell" ? later : later.filter(isPresent);
}

/** The layers an import block names, in layer order (side files for those
 * that hold one); markdown when `lines` is absent. */
export function importBlockLayers(
  layers: readonly ImportLayer[],
  lines: ImportStyleLines = MARKDOWN,
): readonly ImportLayer[] {
  return blockLayers(layers, lines);
}

/**
 * An entry's block style: its `importStyle`, with the shell lines' folder
 * taken from the local path as `sync-config.json` writes it (`~/.bashrc`
 * gives "", `~/.config/x/rc` gives `.config/x`).
 */
export function importStyleLines(
  style: ImportStyle | undefined,
  configuredLocalPath: string,
): ImportStyleLines {
  if (style !== "shell") {
    return MARKDOWN;
  }
  const underHome = configuredLocalPath.replace(/^~\//, "");
  const slash = underHome.lastIndexOf("/");
  return { style: "shell", homeFolder: slash === -1 ? "" : underHome.slice(0, slash) };
}

function sideName(importName: string, label: string): string {
  return importName.replaceAll(LAYER_PLACEHOLDER, label);
}

function markerOf(lines: ImportStyleLines): string {
  return lines.style === "shell" ? SHELL_IMPORT_MARKER : IMPORT_MARKER;
}

function importLine(lines: ImportStyleLines, name: string): string {
  if (lines.style === "markdown") {
    return `@${name}`;
  }
  const path = lines.homeFolder === "" ? name : `${lines.homeFolder}/${name}`;
  return `if [ -f "$HOME/${path}" ]; then . "$HOME/${path}"; fi`;
}

function isImportLine(lines: ImportStyleLines, line: string): boolean {
  return lines.style === "shell"
    ? SHELL_LINE_RE.test(line)
    : line.startsWith("@");
}

/** The block's lines, in layer order; none when it names no layer. */
function blockLines(
  layers: readonly ImportLayer[],
  importName: string,
  lines: ImportStyleLines,
): readonly string[] {
  const named = blockLayers(layers, lines);
  return named.length === 0
    ? []
    : [
        markerOf(lines),
        ...named.map((layer) =>
          importLine(lines, sideName(importName, layer.label)),
        ),
      ];
}

/** A block without its trailing newlines, so blank lines after it and a
 * missing final newline don't count as an edit. */
function trimBlock(block: string): string {
  return block.replace(/\n+$/, "");
}

/**
 * Splits LF text into its parts. The marker that counts is the last marker
 * line whose next non-blank line is an import line or the end of the file; a
 * marker quoted inside the base text stays base text. The block runs over the
 * import and blank lines after it; the rest is base text below the block.
 */
function localParts(text: string, lines: ImportStyleLines): LocalParts {
  const rows = text.split("\n");
  const marker = markerOf(lines);
  let markerRow = -1;
  for (let row = 0; row < rows.length; row += 1) {
    if (rows[row] !== marker) {
      continue;
    }
    const next = rows.slice(row + 1).find((line) => line !== "");
    if (next === undefined || isImportLine(lines, next)) {
      markerRow = row;
    }
  }
  if (markerRow === -1) {
    return { above: text, block: "", below: "", hasMarker: false };
  }
  let end = markerRow + 1;
  while (
    end < rows.length &&
    ((rows[end] ?? "") === "" || isImportLine(lines, rows[end] ?? ""))
  ) {
    end += 1;
  }
  const join = (from: number, to: number): string =>
    rows.slice(from, to).join("\n");
  const above = markerRow === 0 ? "" : `${join(0, markerRow)}\n`;
  const block = join(markerRow, end);
  const rest = join(end, rows.length);
  // A line below the block is a line: it ends with a newline.
  const below = rest === "" || rest.endsWith("\n") ? rest : `${rest}\n`;
  return { above, block, below, hasMarker: true };
}

/**
 * Pulls an `import` entry: the base text (the first layer that holds the
 * file), then, when the block names a layer, the marker line and one import
 * line per such layer; side files for the layers that hold one, written beside
 * the local file.
 */
export function mergeImport(
  layers: readonly ImportLayer[],
  importName: string,
  eol: "\n" | "\r\n",
  lines: ImportStyleLines = MARKDOWN,
): Result<
  {
    readonly local: Uint8Array;
    readonly sideFiles: readonly ImportSideFile[];
  },
  string
> {
  const base = layers[baseIndex(layers)];
  if (base === undefined || base.bytes === undefined) {
    return { ok: false, error: NO_LAYER };
  }

  const block = blockLines(layers, importName, lines);

  let text = foldEol(decode(base.bytes));
  if (block.length > 0) {
    if (!text.endsWith("\n")) {
      text += "\n";
    }
    text += block.map((line) => `${line}\n`).join("");
  }

  const sideFiles = blockLayers(layers, lines)
    .filter(isPresent)
    .map((layer) => ({
      name: sideName(importName, layer.label),
      repoPath: layer.repoPath,
      bytes: encode(toEol(foldEol(decode(layer.bytes)), eol)),
    }));

  return { ok: true, value: { local: encode(toEol(text, eol)), sideFiles } };
}

/**
 * Pushes an `import` entry: the text above the marker and the lines below the
 * block are base text; the block is the engine's and is never stored. Side
 * files are exported by the caller as whole files. `base` is undefined when
 * the base text is what the base layer holds.
 */
export function splitImport(
  local: Uint8Array,
  layers: readonly ImportLayer[],
  importName: string,
  lines: ImportStyleLines = MARKDOWN,
): { readonly base: Uint8Array | undefined; readonly blockEdited: boolean } {
  const parts = localParts(foldEol(decode(local)), lines);
  const baseText = `${parts.above}${parts.below}`;

  const baseLayer = layers[baseIndex(layers)];
  const baseLayerText =
    baseLayer?.bytes === undefined ? "" : foldEol(decode(baseLayer.bytes));
  // Pull ends a base without a trailing newline with one before the block.
  const pulledBaseText =
    parts.hasMarker && parts.below === "" && !baseLayerText.endsWith("\n")
      ? `${baseLayerText}\n`
      : baseLayerText;
  const base = baseText === pulledBaseText ? undefined : encode(baseText);

  const expectedBlock = blockLines(layers, importName, lines).join("\n");

  return {
    base,
    blockEdited: trimBlock(parts.block) !== trimBlock(expectedBlock),
  };
}

/**
 * Whether the local file is what pull would write, read by parts (contract
 * "import entries"): lines below the block that the base layer holds, blank
 * lines after the block and a missing final newline are no change.
 */
export function importUnchanged(
  local: Uint8Array,
  layers: readonly ImportLayer[],
  importName: string,
  lines: ImportStyleLines = MARKDOWN,
): boolean {
  const split = splitImport(local, layers, importName, lines);
  return split.base === undefined && !split.blockEdited;
}

/** The note a work profile's push gives a base text that lost or changed a
 * line (contract "import entries"). */
export const KEEP_ADDED_NOTE =
  "a work profile keeps only added lines; undo the shared change or push it from personal";

/**
 * Contract "import entries", a work profile's push: the profile side file's
 * text with the lines the base text gained appended as one run, blank lines
 * included; `undefined` when nothing is added (none gained, or the side file
 * already ends with exactly that run); an error when a shared line was removed
 * or changed. All three texts are LF.
 */
export function keptSideText(
  baseLayerText: string,
  editedBaseText: string,
  sideText: string,
): Result<string | undefined, string> {
  const added = addedLines(baseLayerText, editedBaseText);
  if (added === undefined) {
    return { ok: false, error: KEEP_ADDED_NOTE };
  }
  const repeated = sideText === added || sideText.endsWith(`\n${added}`);
  if (added === "" || repeated) {
    return { ok: true, value: undefined };
  }
  const start = sideText === "" || sideText.endsWith("\n") ? sideText : `${sideText}\n`;
  return { ok: true, value: `${start}${added}` };
}

/**
 * The lines `edited` adds to `original`, in order, when every line of
 * `original` is still there in order (contract "import entries", a work
 * profile's push); undefined when a line was removed or changed. Both are LF.
 */
export function addedLines(
  original: string,
  edited: string,
): string | undefined {
  const rows = (text: string): readonly string[] =>
    text === "" ? [] : text.replace(/\n$/, "").split("\n");
  const kept = rows(original);
  const added: string[] = [];
  let next = 0;
  for (const line of rows(edited)) {
    if (next < kept.length && line === kept[next]) {
      next += 1;
    } else {
      added.push(line);
    }
  }
  if (next < kept.length) {
    return undefined;
  }
  return added.map((line) => `${line}\n`).join("");
}
