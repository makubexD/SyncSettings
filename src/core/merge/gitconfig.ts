import { escapeControl } from "../answer.ts";
import type { Result } from "../config/types.ts";
import type { JsonValue } from "../json/value.ts";
import type { LayerName } from "../layers/select.ts";
import {
  BYTE_ORDER_MARK,
  parseGitConfig,
  printGitConfig,
  sameSection,
  sectionPath,
} from "./gitconfig-text.ts";
import type {
  GitHeaderLine,
  GitParseResult,
  GitKeyLine,
  GitLine,
  GitRemoveLine,
  GitSection,
} from "./gitconfig-text.ts";
import type { JsonLayer } from "./json.ts";
import type {
  LayerChange,
  LayerFile,
  MergeStrategy,
  NewSetting,
  SplitContext,
  SplitResult,
} from "./types.ts";

const NO_LAYER = "no layer holds the file";

const NOT_GIT_CONFIG = "not valid git config";

const LINE_BREAK = /\r?\n/g;

const LF = "\n";

/** A key's values in file order, keyed by `keyPath`. */
export type GitKeys = ReadonlyMap<string, readonly (string | true)[]>;

/**
 * A key's path as a change line shows it: `core.editor`,
 * `credential "https://github.com".helper`.
 */
export function keyPath(section: GitSection, name: string): string {
  return `${sectionPath(section)}.${name}`;
}

const NOT_UTF8 = "not valid UTF-8";

/**
 * The lines of a git config text. Decoding keeps a byte order mark and refuses
 * invalid UTF-8, so the parser's round trip stays byte for byte.
 */
export function parseText(bytes: Uint8Array): GitParseResult {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch (error) {
    if (error instanceof TypeError) {
      return { ok: false, error: NOT_UTF8 };
    }
    throw error;
  }
  return parseGitConfig(text);
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function parseBytes(
  bytes: Uint8Array,
  label: string | undefined,
): Result<GitLine[], string> {
  const parsed = parseText(bytes);
  if (!parsed.ok) {
    const where = label === undefined ? "" : ` ${label}`;
    return { ok: false, error: `${NOT_GIT_CONFIG}${where}: ${parsed.error}` };
  }
  return { ok: true, value: [...parsed.lines] };
}

/**
 * The keys git reads from the lines: comments, blank lines, spacing and the
 * order of different keys don't count, as for a `json` entry.
 */
export function readKeys(lines: readonly GitLine[]): GitKeys {
  const keys = new Map<string, (string | true)[]>();
  for (const line of lines) {
    if (line.kind !== "key") {
      continue;
    }
    const path = keyPath(line.section, line.name);
    const values = keys.get(path) ?? [];
    values.push(line.value);
    keys.set(path, values);
  }
  return keys;
}

/**
 * A git config text as git reads it: one line per key value, `<key path> =
 * <value>`, or the bare path for a key with no value. Adjacent quoted parts,
 * continued lines and a backslash in a subsection name are already decoded,
 * and comments are left out; a header and a remove marker add a row of their
 * own, so a section with no key is still searched. A text git can't read comes back as it is, so a
 * search over it still sees the raw bytes.
 */
export function decodedGitText(text: string): string {
  const parsed = parseText(new TextEncoder().encode(text));
  if (!parsed.ok) {
    return text;
  }
  const rows: string[] = [];
  // A header with no key, and a `#mksync:remove` line, still name text git
  // reads: a subsection can hold a value or a path.
  for (const line of parsed.lines) {
    if (line.kind === "header") {
      rows.push(sectionPath(line.section));
    } else if (line.kind === "remove") {
      rows.push(`${keyPath(line.section, line.name)} (removed)`);
    }
  }
  for (const [path, values] of readKeys(parsed.lines)) {
    for (const value of values) {
      rows.push(value === true ? path : `${path} = ${value}`);
    }
  }
  return rows.join(LF);
}
function sameValues(
  left: readonly (string | true)[],
  right: readonly (string | true)[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function sameKeys(left: GitKeys, right: GitKeys): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const [path, values] of left) {
    const other = right.get(path);
    if (other === undefined || !sameValues(values, other)) {
      return false;
    }
  }
  return true;
}

/** The key paths a text's `#mksync:remove` markers name, sorted. */
function markerPaths(lines: readonly GitLine[]): readonly string[] {
  return lines
    .flatMap((line) =>
      line.kind === "remove" ? [keyPath(line.section, line.name)] : [],
    )
    .sort();
}

/**
 * Whether two git config texts set the same keys to the same values and carry
 * the same `#mksync:remove` markers. A text git can't read is the same only as
 * the same bytes.
 */
export function sameGitConfig(left: Uint8Array, right: Uint8Array): boolean {
  const leftParsed = parseText(left);
  const rightParsed = parseText(right);
  if (!leftParsed.ok || !rightParsed.ok) {
    return Buffer.compare(left, right) === 0;
  }
  return (
    sameKeys(readKeys(leftParsed.lines), readKeys(rightParsed.lines)) &&
    markerPaths(leftParsed.lines).join("\0") ===
      markerPaths(rightParsed.lines).join("\0")
  );
}

/**
 * A git config text as one flat JSON object, a key path to its value, so a
 * change block diffs it as it diffs a `json` file; undefined when git can't
 * read the text.
 */
export function gitConfigJson(bytes: Uint8Array): JsonValue | undefined {
  const parsed = parseText(bytes);
  if (!parsed.ok) {
    return undefined;
  }
  const entries = new Map<string, JsonValue>();
  for (const [path, values] of readKeys(parsed.lines)) {
    entries.set(path, asJsonValue(values));
  }
  return { kind: "object", entries };
}

function isKeyOf(
  line: GitLine,
  section: GitSection,
  name: string,
): line is GitKeyLine {
  return (
    line.kind === "key" &&
    line.name === name &&
    sameSection(line.section, section)
  );
}

function hasSection(lines: readonly GitLine[], section: GitSection): boolean {
  return lines.some(
    (line) => line.kind === "header" && sameSection(line.section, section),
  );
}

/** Where a new key or marker of `section` goes: after the section's last
 * header, key or marker, so the comments before the next section stay with it
 * and markers keep the order they were added in. */
function sectionEnd(lines: readonly GitLine[], section: GitSection): number {
  let end = -1;
  lines.forEach((line, index) => {
    if (
      (line.kind === "header" ||
        line.kind === "key" ||
        line.kind === "remove") &&
      sameSection(line.section, section)
    ) {
      end = index;
    }
  });
  return end + 1;
}

/** Take every line of a key out. */
function removeKey(
  lines: GitLine[],
  section: GitSection,
  name: string,
): boolean {
  const kept = lines.filter((line) => !isKeyOf(line, section, name));
  const removed = kept.length !== lines.length;
  lines.splice(0, lines.length, ...kept);
  return removed;
}

/**
 * Put `keyLines` in place of every line of their key: at the key's first line
 * when the lines hold it, else at the end of its section, else in a new
 * section at the end, with `header` (and the comments before it) first.
 */
function setKey(
  lines: GitLine[],
  section: GitSection,
  name: string,
  keyLines: readonly GitLine[],
  header: readonly GitLine[],
): void {
  const first = lines.findIndex((line) => isKeyOf(line, section, name));
  if (first !== -1) {
    removeKey(lines, section, name);
    lines.splice(first, 0, ...keyLines);
    return;
  }
  if (hasSection(lines, section)) {
    lines.splice(sectionEnd(lines, section), 0, ...keyLines);
    return;
  }
  lines.push(...header, ...keyLines);
}

/** The comment lines right above a line, which a new section brings along. */
function commentsAbove(lines: readonly GitLine[], index: number): GitLine[] {
  let start = index;
  while (start > 0 && lines[start - 1]?.kind === "comment") {
    start -= 1;
  }
  return lines.slice(start, index);
}

/** A later layer's key: its lines, in the order the layer writes them. */
interface LayerKey {
  readonly section: GitSection;
  readonly name: string;
  readonly lines: readonly GitKeyLine[];
}

function layerKeys(lines: readonly GitLine[]): readonly LayerKey[] {
  const keys = new Map<
    string,
    { section: GitSection; name: string; lines: GitKeyLine[] }
  >();
  for (const line of lines) {
    if (line.kind !== "key") {
      continue;
    }
    const path = keyPath(line.section, line.name);
    const key = keys.get(path) ?? {
      section: line.section,
      name: line.name,
      lines: [],
    };
    key.lines.push(line);
    keys.set(path, key);
  }
  return [...keys.values()];
}

/** The first header of `section` and the comments right above it, to copy into
 * another text: a byte order mark the file's first line holds stays behind,
 * since git refuses one anywhere but at the start of a file. */
function sectionHeader(
  lines: readonly GitLine[],
  section: GitSection,
): GitLine[] {
  const index = lines.findIndex(
    (line) => line.kind === "header" && sameSection(line.section, section),
  );
  const header = lines[index];
  if (header === undefined) {
    return [];
  }
  return [...commentsAbove(lines, index), header].map((line) =>
    line.text.startsWith(BYTE_ORDER_MARK)
      ? { ...line, text: line.text.slice(BYTE_ORDER_MARK.length) }
      : line,
  );
}

/**
 * Lay a later layer over the merged lines: its removals take keys out, then
 * each of its keys replaces every line of that key. Its other comments are
 * dropped, except those that come with a new section.
 */
function applyLayer(merged: GitLine[], layer: readonly GitLine[]): void {
  for (const line of layer) {
    if (line.kind === "remove") {
      removeKey(merged, line.section, line.name);
    }
  }
  for (const key of layerKeys(layer)) {
    setKey(
      merged,
      key.section,
      key.name,
      key.lines,
      sectionHeader(layer, key.section),
    );
  }
}

/** Every line ends with `eol`, a continued key's inner breaks too; a last
 * line with no ending keeps none. */
function withEol(lines: readonly GitLine[], eol: string): GitLine[] {
  return lines.map((line, index) => ({
    ...line,
    text: line.text.replace(LINE_BREAK, eol),
    eol: index === lines.length - 1 && line.eol === "" ? "" : eol,
  }));
}

function mergeLines(
  layers: readonly (readonly GitLine[])[],
): GitLine[] | undefined {
  const [base, ...later] = layers;
  if (base === undefined) {
    return undefined;
  }
  const merged = [...base];
  for (const layer of later) {
    applyLayer(merged, layer);
  }
  return merged;
}

function parseLayers(
  layers: readonly LayerFile[],
): Result<GitLine[][], string> {
  const parsed: GitLine[][] = [];
  for (const layer of layers) {
    const lines = parseBytes(layer.bytes, layer.repoPath);
    if (!lines.ok) {
      return lines;
    }
    parsed.push(lines.value);
  }
  return { ok: true, value: parsed };
}

/** A split's working copy of one layer slot. */
interface SplitState {
  readonly name: LayerName | undefined;
  readonly repoPath: string;
  readonly present: boolean;
  lines: GitLine[];
  changed: boolean;
}

/** The line ending a layer writes: its first line's, LF when it has none. */
function layerEol(lines: readonly GitLine[]): string {
  return lines.find((line) => line.eol !== "")?.eol ?? LF;
}

function asJsonValue(values: readonly (string | true)[]): JsonValue {
  const items: JsonValue[] = values.map((value) =>
    value === true ? { kind: "bool", value: true } : { kind: "string", value },
  );
  const [only] = items;
  return items.length === 1 && only !== undefined
    ? only
    : { kind: "array", items };
}

/** The local file's lines for one key, plus its first header and the comments
 * above it, for a layer that lacks the section. */
interface LocalKey {
  readonly section: GitSection;
  readonly name: string;
  readonly lines: readonly GitKeyLine[];
  readonly header: readonly GitLine[];
}

function localKeys(lines: readonly GitLine[]): ReadonlyMap<string, LocalKey> {
  const keys = new Map<string, LocalKey>();
  for (const key of layerKeys(lines)) {
    keys.set(keyPath(key.section, key.name), {
      ...key,
      header: sectionHeader(lines, key.section).filter(
        (line): line is GitHeaderLine => line.kind === "header",
      ),
    });
  }
  return keys;
}

/** A copy of the lines whose last line ends with `eol`, so more can follow. */
function openEnded(lines: readonly GitLine[], eol: string): GitLine[] {
  const copy = [...lines];
  const last = copy[copy.length - 1];
  if (last !== undefined && last.eol === "") {
    copy[copy.length - 1] = { ...last, eol };
  }
  return copy;
}

/** Every line ends with `eol`, the last one too: lines going into the middle
 * of a text, where a missing ending would join them to the next line. */
function allEnded(lines: readonly GitLine[], eol: string): GitLine[] {
  return lines.map((line) => ({
    ...line,
    text: line.text.replace(LINE_BREAK, eol),
    eol,
  }));
}

/** `lines` with a key's lines set, in the lines' own line ending. */
function withKey(lines: readonly GitLine[], key: LocalKey): GitLine[] {
  const eol = layerEol(lines);
  const result = openEnded(lines, eol);
  setKey(
    result,
    key.section,
    key.name,
    allEnded(key.lines, eol),
    allEnded(key.header, eol),
  );
  return result;
}

/** Write a key's local lines into a layer, in the layer's line ending. */
function writeKey(state: SplitState, key: LocalKey): void {
  state.lines = withKey(state.lines, key);
  state.changed = true;
}

/** The latest layer whose `#mksync:remove` takes the key out: the one whose
 * removal took effect in the merge. */
function latestRemovalLayer(
  states: readonly SplitState[],
  section: GitSection,
  name: string,
): SplitState | undefined {
  return [...states]
    .reverse()
    .find((state) => hasRemoval(state.lines, section, name));
}

/** Whether the lines hold a `#mksync:remove` for the key. */
function hasRemoval(
  lines: readonly GitLine[],
  section: GitSection,
  name: string,
): boolean {
  return lines.some(
    (line) =>
      line.kind === "remove" &&
      line.name === name &&
      sameSection(line.section, section),
  );
}

function dropRemoval(
  state: SplitState,
  section: GitSection,
  name: string,
): void {
  state.lines = state.lines.filter(
    (line) =>
      !(
        line.kind === "remove" &&
        line.name === name &&
        sameSection(line.section, section)
      ),
  );
}

/** The slot a new key goes to, as for a `json` entry: its destination's slot,
 * else, only on a machine with no record, the one present layer. */
function newKeyTarget(
  path: string,
  states: readonly SplitState[],
  context: SplitContext,
): SplitState | undefined {
  const destination = context.destinations?.get(path);
  if (destination !== undefined) {
    const named = states.find((state) => state.name === destination);
    if (named !== undefined) {
      return named;
    }
  }
  if (context.hasRecord === true) {
    return undefined;
  }
  const present = states.filter((state) => state.present);
  return present.length === 1 ? present[0] : undefined;
}

function splitStates(
  layers: readonly LayerFile[],
  parsed: readonly GitLine[][],
  context: SplitContext,
): SplitState[] {
  const byPath = new Map(
    layers.map((layer, index) => [layer.repoPath, parsed[index] ?? []]),
  );
  const slots =
    context.slots ??
    layers.map((layer) => ({ name: undefined, repoPath: layer.repoPath }));
  return slots.map((slot) => {
    const lines = byPath.get(slot.repoPath);
    return {
      name: slot.name,
      repoPath: slot.repoPath,
      present: lines !== undefined,
      lines: lines === undefined ? [] : [...lines],
      changed: false,
    };
  });
}

/**
 * Send each difference between the local keys and the merged ones to one
 * layer: a removed key leaves every layer, a changed key goes to the latest
 * layer that sets it, a new key to the layer whose marker removed it, else to
 * its destination; with none, it is a new setting and nothing changes.
 */
function splitKeys(
  local: readonly GitLine[],
  states: SplitState[],
  context: SplitContext,
): readonly NewSetting[] {
  const merged =
    mergeLines(
      states.filter((state) => state.present).map((state) => state.lines),
    ) ?? [];
  const mergedKeys = readKeys(merged);
  const locals = localKeys(local);
  const newSettings: NewSetting[] = [];

  for (const line of merged) {
    if (line.kind !== "key" || locals.has(keyPath(line.section, line.name))) {
      continue;
    }
    // The layers up to the latest marker removing the key don't reach this
    // machine, and other machines may still read them: leave them alone.
    const marked = latestRemovalLayer(states, line.section, line.name);
    const first = marked === undefined ? 0 : states.indexOf(marked) + 1;
    for (const state of states.slice(first)) {
      if (removeKey(state.lines, line.section, line.name)) {
        state.changed = true;
      }
    }
  }

  for (const [path, key] of locals) {
    const values = key.lines.map((line) => line.value);
    const mergedValues = mergedKeys.get(path);
    if (mergedValues !== undefined) {
      if (!sameValues(values, mergedValues)) {
        const holder = [...states]
          .reverse()
          .find((state) =>
            state.lines.some((line) => isKeyOf(line, key.section, key.name)),
          );
        if (holder !== undefined) {
          writeKey(holder, key);
        }
      }
      continue;
    }
    const marked = latestRemovalLayer(states, key.section, key.name);
    if (marked !== undefined) {
      dropRemoval(marked, key.section, key.name);
      writeKey(marked, key);
      continue;
    }
    const target = newKeyTarget(path, states, context);
    if (target === undefined) {
      newSettings.push({ path, value: asJsonValue(values) });
      continue;
    }
    writeKey(target, key);
  }
  return newSettings;
}

const REMOVE_MARKER_PREFIX = "\t#mksync:remove ";

/** The key the change path `path` names, as `original` holds it. */
function originalKey(original: Uint8Array, path: string): LocalKey | undefined {
  const parsed = parseText(original);
  return parsed.ok ? localKeys(parsed.lines).get(path) : undefined;
}

/**
 * Contract "Move a change", a removal kept for the profile: `current`, a
 * layer's planned text, with the key `path` names put back as `original`, the
 * repo's text, holds it. Undefined when git can't read either text or
 * `original` lacks the key.
 */
export function restoreGitKey(
  current: Uint8Array,
  original: Uint8Array,
  path: string,
): Uint8Array | undefined {
  const key = originalKey(original, path);
  const parsed = parseText(current);
  if (key === undefined || !parsed.ok) {
    return undefined;
  }
  return encode(printGitConfig(withKey(parsed.lines, key)));
}

/**
 * Contract "Move a change", a narrower move's source: `current`, a layer's
 * planned text, with the key `path` names as `original`, the repo's text,
 * holds it, or without it (and a header that leaves with no key) when the
 * repo has no file or lacks the key. Undefined when git can't read either
 * text.
 */
export function revertGitKey(
  current: Uint8Array,
  original: Uint8Array | undefined,
  path: string,
): Uint8Array | undefined {
  const parsed = parseText(current);
  const repo = original === undefined ? undefined : parseText(original);
  if (!parsed.ok || (repo !== undefined && !repo.ok)) {
    return undefined;
  }
  const key = repo === undefined ? undefined : localKeys(repo.lines).get(path);
  const held = localKeys(parsed.lines).get(path);
  let lines: readonly GitLine[] = parsed.lines;
  if (key !== undefined) {
    lines = withKey(lines, key);
  } else if (held !== undefined) {
    lines = withoutKey(lines, held.section, held.name);
  }
  const marker =
    repo === undefined
      ? undefined
      : repo.lines.find(
          (line): line is GitRemoveLine =>
            line.kind === "remove" && keyPath(line.section, line.name) === path,
        );
  if (
    repo !== undefined &&
    marker !== undefined &&
    !hasRemoval(lines, marker.section, marker.name)
  ) {
    // The split drops a removal with the change it belonged to; the layer
    // is left as the repo holds it, marker included.
    lines = withRemoval(
      lines,
      marker,
      sectionHeader(repo.lines, marker.section),
    );
  }
  return lines === parsed.lines ? current : encode(printGitConfig([...lines]));
}

/**
 * Decided 7 of profile-isolation phase 3: `layer`, a profile layer's text
 * (undefined: no file yet), with `#mksync:remove <name>` for the key `path`
 * names, at the end of its section; a layer without the section gets the
 * header as `original` writes it. A layer that already removes the key comes
 * back unchanged. Undefined when git can't read either text or `original`
 * lacks the key.
 */
export function addGitRemoval(
  layer: Uint8Array | undefined,
  original: Uint8Array,
  path: string,
): Uint8Array | undefined {
  const key = originalKey(original, path);
  const parsed = layer === undefined ? parseGitConfig("") : parseText(layer);
  if (key === undefined || !parsed.ok) {
    return undefined;
  }
  if (hasRemoval(parsed.lines, key.section, key.name)) {
    return encode(printGitConfig(parsed.lines));
  }
  const marker: GitRemoveLine = {
    kind: "remove",
    section: key.section,
    name: key.name,
    text: `${REMOVE_MARKER_PREFIX}${key.name}`,
    eol: "",
  };
  return encode(printGitConfig(withRemoval(parsed.lines, marker, key.header)));
}

/** `lines` with `marker` at the end of its section; a text without the section
 * gets `header` first. The text keeps its own line ending. */
function withRemoval(
  lines: readonly GitLine[],
  marker: GitRemoveLine,
  header: readonly GitLine[],
): GitLine[] {
  const eol = layerEol(lines);
  const result = openEnded(lines, eol);
  const placed: GitLine = { ...marker, eol };
  if (hasSection(result, marker.section)) {
    result.splice(sectionEnd(result, marker.section), 0, placed);
  } else {
    result.push(...allEnded(header, eol), placed);
  }
  return result;
}

/**
 * Whether a git config text sets no key and no removal, so a layer file that
 * only the plan created and a move emptied isn't worth writing. Comments and
 * blank lines don't count. A text git can't read is not empty.
 */
export function setsNoGitKey(bytes: Uint8Array): boolean {
  const parsed = parseText(bytes);
  return (
    parsed.ok &&
    !parsed.lines.some((line) => line.kind === "key" || line.kind === "remove")
  );
}

/** `lines` without the key's lines; a header of its section whose part of the
 * file the removal leaves with no key or marker goes too, as an emptied JSON
 * object does, while its comment and blank lines stay. */
function withoutKey(
  lines: readonly GitLine[],
  section: GitSection,
  name: string,
): GitLine[] {
  const result: GitLine[] = [];
  let header: GitLine | undefined;
  let held = false;
  let removed = false;
  let span: GitLine[] = [];
  const flush = (): void => {
    if (header !== undefined && (held || !removed)) {
      result.push(header);
    }
    result.push(...span);
    header = undefined;
    held = false;
    removed = false;
    span = [];
  };
  for (const line of lines) {
    if (line.kind === "header" && sameSection(line.section, section)) {
      flush();
      header = line;
      continue;
    }
    if (line.kind === "header") {
      flush();
      result.push(line);
      continue;
    }
    if (line.kind === "key" || line.kind === "remove") {
      if (isKeyOf(line, section, name)) {
        removed = true;
        continue;
      }
      held = true;
    }
    (header === undefined ? result : span).push(line);
  }
  flush();
  // A dropped first header takes the file's byte order mark with it: the next
  // kept line starts the file now.
  const [first] = lines;
  const [kept] = result;
  if (
    first?.text.startsWith(BYTE_ORDER_MARK) &&
    kept !== undefined &&
    !kept.text.startsWith(BYTE_ORDER_MARK)
  ) {
    result[0] = { ...kept, text: `${BYTE_ORDER_MARK}${kept.text}` };
  }
  return result;
}

/** Contract "Move a change", the merged-result rule: the keys of the slots
 * that hold a file, merged in layer order. */
function mergedSlotKeys(lines: readonly (GitLine[] | undefined)[]): GitKeys {
  const present = lines.filter(
    (layer): layer is GitLine[] => layer !== undefined,
  );
  return readKeys(mergeLines(present) ?? []);
}

/**
 * Contract "Move a change", a gitconfig change moves key by key: every line of
 * the key `path` names leaves the `from` slot for the `to` slot. The target's
 * lines for the key are replaced at its first one, else the lines go at the
 * end of the key's section, else after a new header, written as the source
 * writes it, at the end of the file; a `#mksync:remove` for the key in the
 * target goes. A wider move takes the key out of the source, with a header
 * left with no key, unless a slot between the two sets it. Slots are in layer
 * order; one with no file can take the key and gets the file. A missing layer
 * or key, a slot git can't read, or a merged result the move would change is
 * an error; the same layer leaves the slots as they are. The errors name the key
 * as `label`, by default `path` with its control characters escaped.
 */
export function moveGitKey(
  slots: readonly JsonLayer[],
  path: string,
  from: LayerName,
  to: LayerName,
  label: string = escapeControl(path),
): Result<readonly JsonLayer[], string> {
  const fromIndex = slots.findIndex((slot) => slot.name === from);
  const toIndex = slots.findIndex((slot) => slot.name === to);
  if (fromIndex < 0) {
    return { ok: false, error: `no layer ${from}` };
  }
  if (toIndex < 0) {
    return { ok: false, error: `no layer ${to}` };
  }
  const before: (GitLine[] | undefined)[] = [];
  for (const slot of slots) {
    if (slot.bytes === undefined) {
      before.push(undefined);
      continue;
    }
    const parsed = parseText(slot.bytes);
    if (!parsed.ok) {
      return { ok: false, error: `${NOT_GIT_CONFIG}: ${slot.repoPath}` };
    }
    before.push([...parsed.lines]);
  }
  if (fromIndex === toIndex) {
    return { ok: true, value: slots };
  }
  const source = before[fromIndex] ?? [];
  const key = localKeys(source).get(path);
  if (key === undefined) {
    return { ok: false, error: `no value at ${label}` };
  }

  const after = [...before];
  const target = before[toIndex] ?? [];
  const eol = layerEol(target.length > 0 ? target : source);
  const written = openEnded(
    target.filter(
      (line) =>
        !(
          line.kind === "remove" &&
          line.name === key.name &&
          sameSection(line.section, key.section)
        ),
    ),
    eol,
  );
  setKey(
    written,
    key.section,
    key.name,
    allEnded(key.lines, eol),
    allEnded(key.header, eol),
  );
  after[toIndex] = written;
  const wider = toIndex < fromIndex;
  const betweenSets = before
    .slice(toIndex + 1, fromIndex)
    .some((lines) =>
      (lines ?? []).some((line) => isKeyOf(line, key.section, key.name)),
    );
  if (wider && !betweenSets) {
    after[fromIndex] = withoutKey(source, key.section, key.name);
  }

  if (!sameKeys(mergedSlotKeys(before), mergedSlotKeys(after))) {
    return {
      ok: false,
      error: `moving ${label} to ${to} would change the merged result`,
    };
  }
  return {
    ok: true,
    value: slots.map((slot, index) => {
      const lines = after[index];
      return lines === before[index] || lines === undefined
        ? slot
        : { ...slot, bytes: encode(printGitConfig(lines)) };
    }),
  };
}

/**
 * Contract "Layers (program only)", gitconfig: a merge starts from the base's
 * text and lays each later layer over it key by key; a split compares parsed
 * keys and sends each difference to one layer, as a `json` split does.
 * Values are compared and written as the repo holds them: the split works on
 * the sanitized local file, and the plan hydrates a merge's result.
 */
export const GITCONFIG_MERGE: MergeStrategy = {
  merge(layers, context) {
    const parsed = parseLayers(layers);
    if (!parsed.ok) {
      return parsed;
    }
    const merged = mergeLines(parsed.value);
    if (merged === undefined) {
      return { ok: false, error: NO_LAYER };
    }
    // The result ends as the base does: with a line ending when it has one,
    // whichever layer's line comes last.
    const baseEnded = parsed.value[0]?.at(-1)?.eol !== "";
    const lines = baseEnded
      ? allEnded(merged, context.eol)
      : withEol(merged, context.eol);
    return { ok: true, value: encode(printGitConfig(lines)) };
  },

  split(local, layers, context) {
    const compared =
      context.sanitize === undefined ? local : context.sanitize(local);
    const localLines = parseBytes(compared, undefined);
    if (!localLines.ok) {
      return localLines;
    }
    if (layers.length === 0) {
      const value: SplitResult = {
        changes: [{ repoPath: context.writeRepoPath, bytes: local }],
        newSettings: [],
        sideFiles: [],
        label: context.writeRepoPath,
      };
      return { ok: true, value };
    }
    const parsed = parseLayers(layers);
    if (!parsed.ok) {
      return parsed;
    }
    const states = splitStates(layers, parsed.value, context);
    const newSettings = splitKeys(localLines.value, states, context);
    const changes: LayerChange[] =
      newSettings.length > 0
        ? []
        : states
            .filter((state) => state.changed)
            .map((state) => ({
              repoPath: state.repoPath,
              bytes: encode(printGitConfig(state.lines)),
            }));
    const value: SplitResult = {
      changes,
      newSettings,
      sideFiles: [],
      label: context.writeRepoPath,
    };
    return { ok: true, value };
  },
};
