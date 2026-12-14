import type { ConfigV2Entry, Os } from "../config/types.ts";
import { decodedGitText } from "../merge/gitconfig.ts";
import { selectEntries } from "../layers/select.ts";
import type { LayerName } from "../layers/select.ts";
import { formsFor } from "../values/sanitize.ts";
import type { Values } from "../values/sanitize.ts";
import { exportFileLabel, matchExportEntry } from "./changes.ts";
import { OS_TITLES, changeLineNumbers } from "./groups.ts";
import { isJsonEntry, scopeFor } from "./pick.ts";
import type { Profile } from "../config/profile.ts";
import type { ChangeLine, RunPlan, Snapshot } from "./types.ts";

/** One profile value found in a text bound for a shared layer: the change the
 * block numbers it under, the file it would reach, and the placeholder the
 * message names (contract "Profile values (program only)"). */
export interface ProfileValueHit {
  readonly change: number;
  readonly module: string;
  readonly file: string;
  readonly placeholder: string;
  readonly layer: "base" | "os";
}

/** The selection the search needs; injectable so a failed one can be tested. */
type EntrySelector = typeof selectEntries;

/** Every JSON string escape, read in one pass so `\\u0041` stays `\u0041`. */
const JSON_ESCAPE = /\\(["\\/bfnrt]|u[0-9A-Fa-f]{4})/g;

/** The characters JSON's one-letter escapes stand for. */
const JSON_SHORT_ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

/** Between a modified change line's old and new value. */
const CHANGE_ARROW = " -> ";

/** A character that continues a token: a value next to one is not a hit. */
const TOKEN_CHAR = /^[A-Za-z0-9]$/;

function continuesToken(char: string | undefined): boolean {
  return char !== undefined && TOKEN_CHAR.test(char);
}

/**
 * Whether `form` occurs in `text` as a whole token: the character just before
 * it and the one just after it, when there is one, are not ASCII letters or
 * digits (contract "Profile values"). Both are already folded.
 */
export function holdsToken(text: string, form: string): boolean {
  if (form === "") {
    return false;
  }
  for (
    let at = text.indexOf(form);
    at !== -1;
    at = text.indexOf(form, at + 1)
  ) {
    if (
      !continuesToken(text[at - 1]) &&
      !continuesToken(text[at + form.length])
    ) {
      return true;
    }
  }
  return false;
}

function textOf(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

/**
 * JSON text with its escapes read back to characters, so a value written as
 * `\uXXXX` or `\/`, or right after a `\n`, is still found as a whole token
 * (contract "Profile values (program only)").
 */
function decodedJsonText(text: string): string {
  return text.replace(JSON_ESCAPE, (_match: string, escape: string) =>
    escape.length > 1
      ? String.fromCharCode(Number.parseInt(escape.slice(1), 16))
      : (JSON_SHORT_ESCAPES[escape] ?? escape),
  );
}

/** The part of a change line that holds what the write brings: after the
 * arrow on an `M` line, the whole line on a `+` line, nothing on a `-` line. */
function broughtText(line: ChangeLine): string {
  if (line.kind === "-") {
    return "";
  }
  const arrow = line.what.indexOf(CHANGE_ARROW);
  return line.kind === "M" && arrow !== -1
    ? line.what.slice(arrow + CHANGE_ARROW.length)
    : line.what;
}

/**
 * Whether a value appears as a whole token in any layer text in one of the
 * forms the file can hold it in, ignoring case. `texts` is the raw text and, for a JSON entry, its
 * decoded form.
 */
function holdsValue(
  texts: readonly string[],
  value: string,
  json: boolean,
): boolean {
  const forms = formsFor(value, json).map((form) => form.toLowerCase());
  return texts.some((text) => {
    const folded = text.toLowerCase();
    return forms.some((form) => holdsToken(folded, form));
  });
}

/**
 * The number the block prints for the change of `layer`, `module` and `file`
 * that brings `value`, found as `holdsValue` finds it, else for the first
 * change of that file; undefined when the block prints none (contract
 * "Profile values (program only)").
 */
function numberOf(
  lines: readonly ChangeLine[],
  numbers: readonly number[],
  layer: "base" | "os",
  module: string,
  file: string,
  value: string,
  json: boolean,
): number | undefined {
  let first: number | undefined;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (
      line === undefined ||
      line.layer !== layer ||
      line.module !== module ||
      line.file !== file
    ) {
      continue;
    }
    const number = numbers[index];
    if (number === undefined || number === 0) {
      continue;
    }
    const brought = broughtText(line);
    if (holdsValue([brought, decodedJsonText(brought)], value, json)) {
      return number;
    }
    first ??= number;
  }
  return first;
}

function compareHits(left: ProfileValueHit, right: ProfileValueHit): number {
  if (left.change !== right.change) {
    return left.change - right.change;
  }
  if (left.placeholder < right.placeholder) {
    return -1;
  }
  return left.placeholder > right.placeholder ? 1 : 0;
}

/**
 * The profile as this run saves it: the `writeMachineValues` prepare action's,
 * which holds the values the run inferred, or undefined when the run saves no
 * profile value.
 */
function savedProfile(plan: RunPlan): Profile | undefined {
  for (const action of plan.prepare ?? []) {
    if (action.kind === "writeMachineValues" && action.profile !== undefined) {
      return action.profile;
    }
  }
  return undefined;
}

/** A repo write bound for the base or an OS layer: where it lands, the label
 * the messages print, and the text it brings (with its decoded form for a
 * JSON entry). */
export interface SharedWrite {
  readonly layer: "base" | "os";
  readonly module: string;
  readonly file: string;
  readonly json: boolean;
  readonly texts: readonly string[];
}

/** A repo write of any layer: a `SharedWrite` with its layer, its repo path
 * and the entry it belongs to. */
export interface LayerWrite extends Omit<SharedWrite, "layer"> {
  readonly layer: LayerName;
  readonly repoPath: string;
  readonly entry: ConfigV2Entry;
}

/**
 * Every `writeRepo` action of `plan` bound for the base or an OS layer, in
 * plan order. Profile and machine layer writes, and writes no entry matches,
 * are left out.
 */
export function sharedWrites(
  plan: RunPlan,
  snapshot: Snapshot,
  select: EntrySelector = selectEntries,
): readonly SharedWrite[] {
  const writes: SharedWrite[] = [];
  for (const write of layerWrites(plan, snapshot, select)) {
    const { layer, module, file, json, texts } = write;
    if (layer === "base" || layer === "os") {
      writes.push({ layer, module, file, json, texts });
    }
  }
  return writes;
}

/**
 * Every `writeRepo` action of `plan` that an entry matches, whatever its
 * layer, in plan order.
 */
export function layerWrites(
  plan: RunPlan,
  snapshot: Snapshot,
  select: EntrySelector = selectEntries,
): readonly LayerWrite[] {
  const selected = select(
    snapshot.config,
    scopeFor(snapshot),
    new Set(snapshot.repoFiles.keys()),
  );
  if (!selected.ok) {
    // The export plan selects the same entries and stops first, so this can't
    // happen: refuse loudly rather than report no hits.
    throw new Error(
      `profile values: entries can't be selected: ${selected.error.message}`,
    );
  }
  const writes: LayerWrite[] = [];
  for (const step of plan.steps) {
    for (const item of step.actions) {
      const action = item.action;
      if (action.kind !== "writeRepo") {
        continue;
      }
      const match = matchExportEntry(selected.value, action.path);
      if (match === undefined) {
        continue;
      }
      const layer = match.layer.name;
      // An import entry with no `importName` has no label to print; the write
      // still refuses, recorded under its repo path.
      const file =
        exportFileLabel(match.entry, match.layer, action.path) ?? action.path;
      const entry = match.entry.entry;
      const module = entry.module;
      const json = isJsonEntry(entry);
      const text = textOf(action.bytes);
      const texts = json
        ? [text, decodedJsonText(text)]
        : entry.merge === "gitconfig"
          ? [text, decodedGitText(text)]
          : [text];
      writes.push({
        layer,
        module,
        file,
        json,
        texts,
        repoPath: action.path,
        entry,
      });
    }
  }
  return writes;
}

/**
 * The placeholders of `profile` whose non-empty value one of `texts` holds as
 * a whole token, ignoring case, in the forms the file can hold it in
 * (contract "Profile values"), in the profile's order.
 */
export function heldProfileValues(
  texts: readonly string[],
  profile: Profile,
  json: boolean,
): readonly string[] {
  return heldValues(texts, profile.values, json);
}

/**
 * The placeholders of `values` whose non-empty value one of `texts` holds,
 * found as `heldProfileValues` finds a profile's, in the values' order.
 */
export function heldValues(
  texts: readonly string[],
  values: Values,
  json: boolean,
): readonly string[] {
  return Object.entries(values)
    .filter(([, value]) => value !== "" && holdsValue(texts, value, json))
    .map(([placeholder]) => placeholder);
}

/**
 * Contract "Profile values (program only)": every non-empty value of the run's
 * profile, with the values the run saves to it, found, ignoring case, in a repo text bound for the base or an OS
 * layer, with the number the block gives its change. Profile and machine layer
 * writes are not searched, and neither are machine values.
 */
export function profileValueHits(
  plan: RunPlan,
  snapshot: Snapshot,
  lines: readonly ChangeLine[],
  select: EntrySelector = selectEntries,
): readonly ProfileValueHit[] {
  const profile = savedProfile(plan) ?? snapshot.profile;
  if (profile === undefined) {
    return [];
  }
  const writes = sharedWrites(plan, snapshot, select);
  const numbers = changeLineNumbers(lines, snapshot.record, snapshot.os);
  const hits: ProfileValueHit[] = [];
  for (const { layer, module, file, json, texts } of writes) {
    for (const placeholder of heldProfileValues(texts, profile, json)) {
      const value = profile.values[placeholder] ?? "";
      // A write the block numbers no line for still refuses: dropping the hit
      // would let the value through. Change 0 marks it.
      const change =
        numberOf(lines, numbers, layer, module, file, value, json) ?? 0;
      hits.push({ change, module, file, placeholder, layer });
    }
  }
  return hits.sort(compareHits);
}

/** The group a shared layer's write reaches, in lower case, as `would reach`
 * names it: `all machines`, `linux machines`. */
export function reachedGroup(layer: "base" | "os", os: Os): string {
  return layer === "base"
    ? "all machines"
    : `${OS_TITLES[os].toLowerCase()} machines`;
}

/**
 * The two `refused:` lines a hit prints, naming the group it would reach in
 * lower case: `all machines`, `linux machines` (contract "Profile values
 * (program only)").
 */
export function refusedLines(
  hits: readonly ProfileValueHit[],
  profileName: string,
  os: Os,
): readonly string[] {
  const lines: string[] = [];
  for (const hit of hits) {
    const group = reachedGroup(hit.layer, os);
    lines.push(
      `refused: change ${hit.change} (${hit.module} ${hit.file}) holds a value of profile ${profileName} (${hit.placeholder}) and would reach ${group}.`,
      `Move it to "profile ${profileName}", or put ${hit.placeholder} in the file instead.`,
    );
  }
  return lines;
}
