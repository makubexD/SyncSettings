/**
 * `mksync profile compare` (contract "mksync profile compare"): what the
 * compared profiles could move to a shared layer. Pure: the config, the
 * profiles with their OSes, and every layer's bytes in, the report's lines
 * out. It suggests only; nothing here plans a write.
 */

import { escapeControl } from "../answer.ts";
import type { ConfigV2, ConfigV2Entry, Os } from "../config/types.ts";
import type { Profile } from "../config/profile.ts";
import { keyArrays } from "../json/keyed.ts";
import type { ArrayKeys } from "../json/keyed.ts";
import { parseJson } from "../json/value.ts";
import type { JsonValue } from "../json/value.ts";
import { selectEntries } from "../layers/select.ts";
import type { Layer, LayerName, SelectedEntry } from "../layers/select.ts";
import { machineScope } from "../machine/scope.ts";
import { parseText, readKeys } from "../merge/gitconfig.ts";
import { REMOVE_MARKER } from "../merge/json.ts";
import { strategyFor } from "../merge/strategy.ts";
import type { Values } from "../values/sanitize.ts";
import { compactJson, fileLabel } from "./changes.ts";
import { OS_TITLES } from "./groups.ts";
import { cutValue, hideValues, listedPaths, valueAt } from "./settings.ts";
import type { RepoVisibility } from "./settings.ts";
import type { RepoFiles } from "./types.ts";

/** The OSes in the order the report names them. */
const OS_ORDER: readonly Os[] = ["linux", "windows", "macos"];

/** The kinds the report compares: those `setting move` can name. */
const COMPARED_KINDS: ReadonlySet<ConfigV2Entry["merge"]> = new Set([
  "json",
  "gitconfig",
  "whole",
]);

const WHOLE_FILE = "(whole file)";

const NOTHING_LISTED = "  (none)";

const COMMAND_INDENT = "    ";

const RUN_HINT =
  "Run each command on a machine of each profile named; drop --dry-run to move.";

const PUBLIC_LAST_LINE = "Other profiles: unknown while the repo is public.";

/** A key the suggested command line can carry as it is. */
const PLAIN_KEY = /^[A-Za-z0-9._\-[\]]+$/u;

/** A key that single quotes can't carry, or that `setting list` escapes. */
const UNQUOTABLE_KEY = /['\p{Cc}\p{Cf}]/u;

/** One profile the report compares, with the OSes its records run. */
export interface ComparedProfile {
  readonly profile: Profile;
  readonly oses: readonly Os[];
}

/** What `profileCompare` reads. */
export interface CompareInput {
  readonly config: ConfigV2;
  readonly profiles: readonly ComparedProfile[];
  /** Profiles left out because no record names them, by name. */
  readonly notCompared: readonly string[];
  /** Every layer's bytes, keyed by repo path, every profile's layer included. */
  readonly files: RepoFiles;
  /** This machine's record's values, hidden in every printed value. */
  readonly recordValues: Values;
  readonly visibility: RepoVisibility;
}

/** The layer a suggestion moves a setting to. */
type Target = "base" | "os";

/** One setting a file holds: what two copies compare by, and how it prints
 * before any value is hidden. */
interface HeldSetting {
  readonly same: string;
  readonly text: string;
}

/** One setting: a key path of an entry, or the entry's whole file. */
interface Setting {
  readonly entryIndex: number;
  readonly module: string;
  readonly file: string;
  readonly moveFile: string;
  /** The key as the entry's reader names it; absent for a whole file. */
  readonly key?: string;
  /** Per profile name, what its layer holds. */
  readonly held: Map<string, HeldSetting>;
}

/** One printed suggestion. */
interface Suggestion {
  readonly setting: Setting;
  readonly profile?: string;
  readonly target: Target;
  readonly text: string;
}

/** The sections' suggestions, for the renderer. */
interface Sections {
  readonly everyProfile: readonly Suggestion[];
  readonly osTitles: readonly Os[];
  readonly perOs: ReadonlyMap<Os, readonly Suggestion[]>;
  readonly below: readonly Suggestion[];
}

function textOf(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

/** A json file's settings, keyed by the path `setting list` prints. A
 * `mksync:remove` marker is no setting. */
function jsonSettings(
  bytes: Uint8Array,
  arrayKeys: ArrayKeys,
): ReadonlyMap<string, HeldSetting> {
  const read = new Map<string, HeldSetting>();
  const parsed = parseJson(textOf(bytes));
  const keyed = parsed.ok ? keyArrays(parsed.value, arrayKeys) : parsed;
  if (!keyed.ok || keyed.value.kind !== "object") {
    return read;
  }
  const value: JsonValue = {
    kind: "object",
    entries: new Map(
      [...keyed.value.entries].filter(([key]) => key !== REMOVE_MARKER),
    ),
  };
  for (const [path, listed] of listedPaths(value, arrayKeys)) {
    const found = valueAt(value, listed.keyPath);
    if (found === undefined) {
      continue;
    }
    if (listed.array && found.kind === "array") {
      read.set(path, {
        same: found.items.map(compactJson).sort().join("\n"),
        text: `${found.items.length} item(s)`,
      });
    } else {
      read.set(path, { same: compactJson(found), text: compactJson(found) });
    }
  }
  return read;
}

/** A gitconfig file's keys, each by its values in order; `undefined` when git
 * can't read it. */
function gitSettings(
  bytes: Uint8Array,
): ReadonlyMap<string, HeldSetting> | undefined {
  const parsed = parseText(bytes);
  if (!parsed.ok) {
    return undefined;
  }
  const read = new Map<string, HeldSetting>();
  for (const [key, found] of readKeys(parsed.lines)) {
    const [first] = found;
    let text = `${found.length} value(s)`;
    if (found.length === 1 && first !== undefined) {
      text =
        first === true
          ? "true"
          : compactJson({ kind: "string", value: first }).slice(1, -1);
    }
    read.set(key, { same: JSON.stringify(found), text });
  }
  return read;
}

/** A file's settings by the entry's kind: a whole file is one setting keyed
 * by the entry's `file`. */
function settingsOf(
  entry: ConfigV2Entry,
  bytes: Uint8Array | undefined,
): ReadonlyMap<string, HeldSetting> {
  if (bytes === undefined) {
    return new Map();
  }
  if (entry.merge === "json") {
    return jsonSettings(bytes, entry.arrayKeys ?? {});
  }
  if (entry.merge === "gitconfig") {
    // shortcut: a gitconfig layer git can't read has no keys to compare.
    return gitSettings(bytes) ?? new Map();
  }
  return new Map([[entry.file, { same: textOf(bytes), text: WHOLE_FILE }]]);
}

/** The merged bytes of the named layers, as an import merges them. */
function mergedOf(
  entry: SelectedEntry,
  names: readonly LayerName[],
  files: RepoFiles,
): Uint8Array | undefined {
  const layers = entry.layers.flatMap((layer: Layer) => {
    const bytes = files.get(layer.repoPath);
    return names.includes(layer.name) && bytes !== undefined
      ? [{ repoPath: layer.repoPath, bytes, label: layer.label }]
      : [];
  });
  if (layers.length === 0) {
    return undefined;
  }
  const merged = strategyFor(entry.entry.merge)?.merge(layers, {
    eol: "\n",
    localOnlyKeys: [],
    arrayKeys: entry.entry.arrayKeys ?? {},
  });
  return merged?.ok === true ? merged.value : undefined;
}

/**
 * Whether the layers below the profile already give its setting `key` on this
 * OS: the merge with the profile and the merge without it hold the same value
 * there, removal markers included. The base when the base alone gives it,
 * else the OS layer; `undefined` when the profile's copy changes the result.
 */
function givenBelow(
  entry: SelectedEntry,
  key: string,
  files: RepoFiles,
): Target | undefined {
  const settingIn = (names: readonly LayerName[]): HeldSetting | undefined =>
    settingsOf(entry.entry, mergedOf(entry, names, files)).get(key);
  const below = settingIn(["base", "os"]);
  if (below === undefined) {
    return undefined;
  }
  if (settingIn(["base", "os", "profile"])?.same !== below.same) {
    return undefined;
  }
  return settingIn(["base"])?.same === below.same ? "base" : "os";
}

/** The entries one profile gets on one OS, by config index. A linked folder
 * the profile adds isn't a config entry, and a `dir`, `import` or `dconf`
 * entry isn't a kind `setting move` names, so neither is compared. */
function entriesOn(
  config: ConfigV2,
  profile: Profile,
  os: Os,
  files: RepoFiles,
): ReadonlyMap<number, SelectedEntry> {
  const selected = selectEntries(
    config,
    { os, profile, modules: machineScope(config, profile, undefined, os).on },
    new Set(files.keys()),
  );
  const byIndex = new Map<number, SelectedEntry>();
  if (!selected.ok) {
    return byIndex;
  }
  for (const entry of selected.value) {
    const index = config.entries.indexOf(entry.entry);
    if (index !== -1 && COMPARED_KINDS.has(entry.entry.merge)) {
      byIndex.set(index, entry);
    }
  }
  return byIndex;
}

function settingId(entryIndex: number, key: string): string {
  return `${entryIndex}\u0000${key}`;
}

/** `text` with every value of the record and of every compared profile
 * hidden: one profile's values can sit in another profile's file. */
function hideAll(text: string, hiders: readonly Values[]): string {
  return hiders.reduce(hideValues, text);
}

/** Every setting the compared profiles' layers hold, in the config's entry
 * order, then by key in code-unit order. */
function collectSettings(
  compared: readonly ComparedProfile[],
  gets: ReadonlyMap<
    string,
    ReadonlyMap<Os, ReadonlyMap<number, SelectedEntry>>
  >,
  files: RepoFiles,
): readonly (readonly [string, Setting])[] {
  const settings = new Map<string, Setting>();
  for (const { profile, oses } of compared) {
    const read = new Set<number>();
    for (const os of oses) {
      const entries: ReadonlyMap<number, SelectedEntry> =
        gets.get(profile.name)?.get(os) ?? new Map();
      for (const [entryIndex, entry] of entries) {
        if (read.has(entryIndex)) {
          continue;
        }
        read.add(entryIndex);
        const layer = entry.layers.find((held) => held.name === "profile");
        if (layer === undefined) {
          continue;
        }
        const whole = entry.entry.merge === "whole";
        for (const [key, value] of settingsOf(
          entry.entry,
          files.get(layer.repoPath),
        )) {
          const id = settingId(entryIndex, key);
          const setting = settings.get(id) ?? {
            entryIndex,
            module: entry.entry.module,
            file: fileLabel(entry.entry.file),
            moveFile: entry.entry.file,
            ...(whole ? {} : { key }),
            held: new Map<string, HeldSetting>(),
          };
          setting.held.set(profile.name, value);
          settings.set(id, setting);
        }
      }
    }
  }
  return [...settings.entries()].sort(([, left], [, right]) =>
    left.entryIndex === right.entryIndex
      ? compareText(left.key ?? "", right.key ?? "")
      : left.entryIndex - right.entryIndex,
  );
}

/** The report's lines (contract "mksync profile compare"). */
export function profileCompare(input: CompareInput): readonly string[] {
  const { config, files } = input;
  const compared = [...input.profiles].sort((left, right) =>
    compareText(left.profile.name, right.profile.name),
  );
  const hiders = [
    input.recordValues,
    ...compared.map(({ profile }) => profile.values),
  ];
  const gets = new Map<string, Map<Os, ReadonlyMap<number, SelectedEntry>>>();
  for (const { profile, oses } of compared) {
    gets.set(
      profile.name,
      new Map(
        oses.map((os) => [os, entriesOn(config, profile, os, files)] as const),
      ),
    );
  }
  const ordered = collectSettings(compared, gets, files);

  /** The compared profiles that get the entry, on `os` when given. */
  const getters = (entryIndex: number, os?: Os): readonly ComparedProfile[] =>
    compared.filter(({ profile, oses }) =>
      oses.some(
        (held) =>
          (os === undefined || held === os) &&
          gets.get(profile.name)?.get(held)?.has(entryIndex) === true,
      ),
    );

  const allAlike = (
    setting: Setting,
    who: readonly ComparedProfile[],
  ): boolean => {
    const first = setting.held.get(who[0]?.profile.name ?? "");
    return (
      who.length >= 2 &&
      first !== undefined &&
      who.every(
        ({ profile }) => setting.held.get(profile.name)?.same === first.same,
      )
    );
  };

  const shownFor = (setting: Setting, name: string): string =>
    cutValue(hideAll(setting.held.get(name)?.text ?? "", hiders));

  // A key a command line can't carry is counted, never suggested.
  const usable = ordered.filter(
    ([, setting]) =>
      setting.key === undefined ||
      !UNQUOTABLE_KEY.test(hideAll(setting.key, hiders)),
  );

  const everyProfile: Suggestion[] = [];
  const osTitles = OS_ORDER.filter(
    (os) => compared.filter(({ oses }) => oses.includes(os)).length >= 2,
  );
  const perOs = new Map<Os, Suggestion[]>(osTitles.map((os) => [os, []]));
  const below: Suggestion[] = [];
  const listed = new Set<string>();
  // The profiles sections 1 and 2 already cover, per setting.
  const covered = new Map<string, ReadonlySet<string>>();

  for (const [id, setting] of usable) {
    const all = getters(setting.entryIndex);
    if (compared.length >= 2 && allAlike(setting, all)) {
      everyProfile.push({
        setting,
        target: "base",
        text: shownFor(setting, all[0]?.profile.name ?? ""),
      });
      listed.add(id);
      covered.set(id, new Set(all.map(({ profile }) => profile.name)));
      continue;
    }
    // An OS move takes the setting out of the profile layer, which every OS
    // of the profile reads: only profiles on that one OS qualify.
    const os = osTitles.find((held) => {
      const who = getters(setting.entryIndex, held);
      return (
        who.every(({ oses }) => oses.length === 1) && allAlike(setting, who)
      );
    });
    if (os !== undefined) {
      const who = getters(setting.entryIndex, os);
      perOs.get(os)?.push({
        setting,
        target: "os",
        text: shownFor(setting, who[0]?.profile.name ?? ""),
      });
      listed.add(id);
      covered.set(id, new Set(who.map(({ profile }) => profile.name)));
    }
  }

  for (const { profile, oses } of compared) {
    for (const [id, setting] of usable) {
      if (
        covered.get(id)?.has(profile.name) === true ||
        !setting.held.has(profile.name)
      ) {
        continue;
      }
      const key = setting.key ?? setting.moveFile;
      const targets = oses.flatMap((os) => {
        const entry = gets.get(profile.name)?.get(os)?.get(setting.entryIndex);
        return entry === undefined ? [] : [givenBelow(entry, key, files)];
      });
      if (targets.length === 0 || targets.includes(undefined)) {
        continue;
      }
      below.push({
        setting,
        profile: profile.name,
        target: targets.every((target) => target === "base") ? "base" : "os",
        text: shownFor(setting, profile.name),
      });
      listed.add(id);
    }
  }

  const different = ordered.filter(([id]) => !listed.has(id)).length;
  return renderCompare(
    input,
    compared,
    hiders,
    { everyProfile, osTitles, perOs, below },
    different,
  );
}

function suggestionLines(
  suggestion: Suggestion,
  hiders: readonly Values[],
): readonly string[] {
  const { setting } = suggestion;
  const who = suggestion.profile === undefined ? "" : `${suggestion.profile}  `;
  const key =
    setting.key === undefined
      ? undefined
      : escapeControl(hideAll(setting.key, hiders));
  const what = key === undefined ? WHOLE_FILE : `${key}: ${suggestion.text}`;
  let argument = "";
  if (key !== undefined) {
    argument = PLAIN_KEY.test(key) ? ` ${key}` : ` '${key}'`;
  }
  return [
    `  ${who}${setting.module}  ${setting.file}  ${what}`,
    `${COMMAND_INDENT}mksync setting move ${setting.moveFile}${argument} --to ${suggestion.target} --dry-run`,
  ];
}

function sectionLines(
  header: string,
  suggestions: readonly Suggestion[],
  hiders: readonly Values[],
): readonly string[] {
  return [
    header,
    ...(suggestions.length === 0
      ? [NOTHING_LISTED]
      : suggestions.flatMap((held) => suggestionLines(held, hiders))),
    "",
  ];
}

function renderCompare(
  input: CompareInput,
  compared: readonly ComparedProfile[],
  hiders: readonly Values[],
  sections: Sections,
  different: number,
): readonly string[] {
  const names = compared.map(({ profile }) => profile.name);
  const lines: string[] = [
    compared.length === 0
      ? "Profiles compared: none"
      : `Profiles compared: ${compared
          .map(({ profile, oses }) => `${profile.name} (${oses.join(", ")})`)
          .join(", ")}`,
  ];
  if (input.notCompared.length > 0) {
    lines.push(
      `Not compared (no machine record here): ${[...input.notCompared].sort(compareText).join(", ")}`,
    );
  }
  if (compared.length > 0) {
    lines.push("");
  }
  if (compared.length >= 2) {
    lines.push(
      ...sectionLines(
        `Same in every profile (${names.join(", ")}):`,
        sections.everyProfile,
        hiders,
      ),
    );
  }
  for (const os of sections.osTitles) {
    const onOs = compared
      .filter(({ oses }) => oses.includes(os))
      .map(({ profile }) => profile.name);
    lines.push(
      ...sectionLines(
        `Same in every ${OS_TITLES[os]} profile (${onOs.join(", ")}):`,
        sections.perOs.get(os) ?? [],
        hiders,
      ),
    );
  }
  if (compared.length > 0) {
    lines.push(
      ...sectionLines("Same as the layers below:", sections.below, hiders),
      `Different per profile: ${different} setting(s), kept as they are.`,
    );
  }
  const anything =
    sections.everyProfile.length > 0 ||
    sections.below.length > 0 ||
    [...sections.perOs.values()].some((list) => list.length > 0);
  if (anything) {
    lines.push("", RUN_HINT);
  }
  if (input.visibility === "public") {
    lines.push("", PUBLIC_LAST_LINE);
  }
  return lines;
}
