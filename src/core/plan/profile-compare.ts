/**
 * `mksync profile compare` (contract "mksync profile compare"): what the
 * compared profiles could move to a shared layer. Pure: the config, the
 * profiles with their OSes, and every layer's bytes in, the report's lines
 * out. It suggests only; nothing here plans a write.
 */

import type { ConfigV2, Os } from "../config/types.ts";
import type { Profile } from "../config/profile.ts";
import { parseJson } from "../json/value.ts";
import type { JsonValue } from "../json/value.ts";
import { selectEntries } from "../layers/select.ts";
import type { Layer, SelectedEntry } from "../layers/select.ts";
import { machineScope } from "../machine/scope.ts";
import { parseText, readKeys } from "../merge/gitconfig.ts";
import type { GitKeys } from "../merge/gitconfig.ts";
import { REMOVE_MARKER } from "../merge/json.ts";
import type { Values } from "../values/sanitize.ts";
import { compactJson, fileLabel } from "./changes.ts";
import { OS_TITLES } from "./groups.ts";
import {
  gitCellValue,
  gitListedKey,
  jsonCellText,
  listedPaths,
  valueAt,
} from "./settings.ts";
import type { RepoVisibility } from "./settings.ts";
import type { RepoFiles } from "./types.ts";

/** The OSes in the order the report names them. */
const OS_ORDER: readonly Os[] = ["linux", "windows", "macos"];

const WHOLE_FILE = "(whole file)";

const NOTHING_LISTED = "  (none)";

const COMMAND_INDENT = "    ";

const RUN_HINT =
  "Run each command on a machine of each profile named; drop --dry-run to move.";

const PUBLIC_LAST_LINE = "Other profiles: unknown while the repo is public.";

/** A key path that needs no quotes on the suggested command line. */
const PLAIN_KEY = /^[A-Za-z0-9._\-[\]]+$/u;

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

/** One profile's value of one setting. */
interface HeldValue {
  /** What two profiles compare by. */
  readonly same: string;
  /** The value as the line prints it, with the profile's values hidden. */
  readonly shown: string;
}

/** One setting: a key path of an entry, or one of its whole files. */
interface Setting {
  readonly entryIndex: number;
  readonly module: string;
  /** The name the line prints after the module. */
  readonly file: string;
  /** The `<file>` the suggested `setting move` takes. */
  readonly moveFile: string;
  readonly key?: string;
  /** The id the entry's reader keys this setting by. */
  readonly readerId: string;
  readonly held: Map<string, HeldValue>;
}

/** One printed suggestion. */
interface Suggestion {
  readonly setting: Setting;
  readonly profile?: string;
  readonly target: Target;
  readonly shown: string;
}

/** How a kind of entry reads its settings from one layer's bytes. */
type Reader = (
  entry: SelectedEntry,
  layer: Layer,
  files: RepoFiles,
) => ReadonlyMap<string, LayerSetting>;

/** One setting a layer holds: its compare text and how it prints. */
interface LayerSetting {
  readonly same: string;
  readonly shown: (values: Values) => string;
  /** An array's items, by compact JSON, for the "already below" check. */
  readonly items?: readonly string[];
  readonly name: string;
  readonly moveFile: string;
  readonly key?: string;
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

function withoutMarker(value: JsonValue): JsonValue {
  if (value.kind !== "object") {
    return value;
  }
  const entries = new Map(
    [...value.entries].filter(([key]) => key !== REMOVE_MARKER),
  );
  return { kind: "object", entries };
}

function jsonLayer(bytes: Uint8Array | undefined): JsonValue | undefined {
  if (bytes === undefined) {
    return undefined;
  }
  const parsed = parseJson(textOf(bytes));
  return parsed.ok ? withoutMarker(parsed.value) : undefined;
}

function itemsOf(value: JsonValue): readonly string[] {
  return value.kind === "array" ? value.items.map(compactJson) : [];
}

/** A json layer's settings: each key path `setting list` names. */
const readJson: Reader = (entry, layer, files) => {
  const value = jsonLayer(files.get(layer.repoPath));
  const read = new Map<string, LayerSetting>();
  if (value === undefined) {
    return read;
  }
  for (const [path, listed] of listedPaths(value)) {
    const found = valueAt(value, listed.keyPath);
    if (found === undefined) {
      continue;
    }
    const items = listed.array ? itemsOf(found) : undefined;
    read.set(path, {
      same:
        items === undefined ? compactJson(found) : [...items].sort().join("\n"),
      shown: (values) => jsonCellText(value, listed, values) ?? "",
      ...(items === undefined ? {} : { items }),
      name: fileLabel(entry.entry.file),
      moveFile: entry.entry.file,
      key: path,
    });
  }
  return read;
};

function gitKeys(bytes: Uint8Array | undefined): GitKeys | undefined {
  if (bytes === undefined) {
    return undefined;
  }
  const parsed = parseText(bytes);
  return parsed.ok ? readKeys(parsed.lines) : undefined;
}

/** A gitconfig layer's settings: each key, its values in order. */
const readGit: Reader = (entry, layer, files) => {
  const keys = gitKeys(files.get(layer.repoPath));
  const read = new Map<string, LayerSetting>();
  for (const [key, found] of keys ?? []) {
    read.set(key, {
      same: JSON.stringify(found),
      shown: (values) => gitCellValue(found, values),
      name: fileLabel(entry.entry.file),
      moveFile: entry.entry.file,
      key,
    });
  }
  return read;
};

/** Every other kind: each file the layer holds, by its bytes. */
const readWhole: Reader = (entry, layer, files) => {
  const read = new Map<string, LayerSetting>();
  const paths =
    entry.entry.merge === "dir"
      ? [...files.keys()].filter((path) =>
          path.startsWith(`${layer.repoPath}/`),
        )
      : [layer.repoPath];
  for (const path of paths) {
    const bytes = files.get(path);
    if (bytes === undefined) {
      continue;
    }
    const moveFile = path.slice(layer.root.length);
    read.set(moveFile, {
      same: textOf(bytes),
      shown: () => "",
      name: fileLabel(moveFile),
      moveFile,
    });
  }
  return read;
};

function readerFor(entry: SelectedEntry, files: RepoFiles): Reader {
  if (entry.entry.merge === "json") {
    return readJson;
  }
  if (entry.entry.merge === "gitconfig") {
    const profile = entry.layers.find((layer) => layer.name === "profile");
    const bytes =
      profile === undefined ? undefined : files.get(profile.repoPath);
    // shortcut: a gitconfig layer git can't read compares as a whole file.
    if (bytes === undefined || gitKeys(bytes) !== undefined) {
      return readGit;
    }
  }
  return readWhole;
}

/** The entries one profile gets on one OS, by config index. */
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
    byIndex.set(config.entries.indexOf(entry.entry), entry);
  }
  return byIndex;
}

/** Whether the layers below the profile already give `held`, and from which:
 * the base alone, or only with the OS layer. */
function givenBelow(
  entry: SelectedEntry,
  id: string,
  held: LayerSetting,
  files: RepoFiles,
): Target | undefined {
  const reader = readerFor(entry, files);
  const below = entry.layers.filter(
    (layer) => layer.name === "base" || layer.name === "os",
  );
  const base = below.find((layer) => layer.name === "base");
  const os = below.find((layer) => layer.name === "os");
  const fromBase =
    base === undefined ? undefined : reader(entry, base, files).get(id);
  const fromOs =
    os === undefined ? undefined : reader(entry, os, files).get(id);
  if (held.items !== undefined) {
    const baseItems = new Set(fromBase?.items ?? []);
    if (held.items.every((item) => baseItems.has(item))) {
      return "base";
    }
    const allItems = new Set([...baseItems, ...(fromOs?.items ?? [])]);
    return held.items.every((item) => allItems.has(item)) ? "os" : undefined;
  }
  // The OS layer wins over the base, as the merge reads them.
  const merged = fromOs ?? fromBase;
  if (merged?.same !== held.same) {
    return undefined;
  }
  return fromOs === undefined ? "base" : "os";
}

function settingId(entryIndex: number, id: string): string {
  return `${entryIndex}\u0000${id}`;
}

/** The report's lines (contract "mksync profile compare"). */
export function profileCompare(input: CompareInput): readonly string[] {
  const { config, files } = input;
  const compared = [...input.profiles].sort((left, right) =>
    compareText(left.profile.name, right.profile.name),
  );
  // Per profile and OS, the entries it gets there.
  const gets = new Map<string, Map<Os, ReadonlyMap<number, SelectedEntry>>>();
  for (const { profile, oses } of compared) {
    const byOs = new Map<Os, ReadonlyMap<number, SelectedEntry>>();
    for (const os of oses) {
      byOs.set(os, entriesOn(config, profile, os, files));
    }
    gets.set(profile.name, byOs);
  }

  const settings = new Map<string, Setting>();
  const layerSettings = new Map<string, Map<string, LayerSetting>>();
  for (const { profile, oses } of compared) {
    const values = { ...profile.values, ...input.recordValues };
    const seen = new Set<number>();
    for (const os of oses) {
      for (const [entryIndex, entry] of gets.get(profile.name)?.get(os) ?? []) {
        if (seen.has(entryIndex)) {
          continue;
        }
        seen.add(entryIndex);
        const layer = entry.layers.find((held) => held.name === "profile");
        if (layer === undefined) {
          continue;
        }
        for (const [id, held] of readerFor(entry, files)(entry, layer, files)) {
          const key = settingId(entryIndex, id);
          const setting = settings.get(key) ?? {
            entryIndex,
            module: entry.entry.module,
            file: held.name,
            moveFile: held.moveFile,
            readerId: id,
            ...(held.key === undefined
              ? {}
              : { key: gitListedKey(held.key, values) }),
            held: new Map<string, HeldValue>(),
          };
          setting.held.set(profile.name, {
            same: held.same,
            shown: held.shown(values),
          });
          settings.set(key, setting);
          const byProfile =
            layerSettings.get(key) ?? new Map<string, LayerSetting>();
          byProfile.set(profile.name, held);
          layerSettings.set(key, byProfile);
        }
      }
    }
  }

  const ordered = [...settings.entries()].sort(([, left], [, right]) =>
    left.entryIndex === right.entryIndex
      ? compareText(left.key ?? left.file, right.key ?? right.file)
      : left.entryIndex - right.entryIndex,
  );

  const getters = (entryIndex: number, os?: Os): readonly string[] =>
    compared
      .filter(({ profile, oses }) =>
        (os === undefined ? oses : oses.filter((held) => held === os)).some(
          (held) => gets.get(profile.name)?.get(held)?.has(entryIndex) === true,
        ),
      )
      .map(({ profile }) => profile.name);

  const allAlike = (setting: Setting, names: readonly string[]): boolean => {
    if (names.length < 2) {
      return false;
    }
    const first = setting.held.get(names[0] ?? "");
    return names.every(
      (name) =>
        setting.held.get(name)?.same === first?.same && first !== undefined,
    );
  };

  const listed = new Set<string>();
  // The profiles sections 1 and 2 already cover, per setting.
  const covered = new Map<string, ReadonlySet<string>>();
  const everyProfile: Suggestion[] = [];
  const osTitles = OS_ORDER.filter(
    (os) => compared.filter(({ oses }) => oses.includes(os)).length >= 2,
  );
  const perOs = new Map<Os, Suggestion[]>(osTitles.map((os) => [os, []]));
  const below: Suggestion[] = [];

  for (const [key, setting] of ordered) {
    const firstShown = (names: readonly string[]): string =>
      setting.held.get(names[0] ?? "")?.shown ?? "";
    if (compared.length >= 2) {
      const names = getters(setting.entryIndex);
      if (allAlike(setting, names)) {
        everyProfile.push({
          setting,
          target: "base",
          shown: firstShown(names),
        });
        listed.add(key);
        covered.set(key, new Set(names));
        continue;
      }
    }
    const os = osTitles.find((held) =>
      allAlike(setting, getters(setting.entryIndex, held)),
    );
    if (os !== undefined) {
      covered.set(key, new Set(getters(setting.entryIndex, os)));
      perOs.get(os)?.push({
        setting,
        target: "os",
        shown: firstShown(getters(setting.entryIndex, os)),
      });
      listed.add(key);
    }
  }

  // Section 3 reads only the profiles sections 1 and 2 didn't cover.
  for (const { profile, oses } of compared) {
    for (const [key, setting] of ordered) {
      if (covered.get(key)?.has(profile.name) === true) {
        continue;
      }
      const held = layerSettings.get(key)?.get(profile.name);
      const value = setting.held.get(profile.name);
      if (held === undefined || value === undefined) {
        continue;
      }
      const targets = oses.flatMap((os) => {
        const entry = gets.get(profile.name)?.get(os)?.get(setting.entryIndex);
        return entry === undefined
          ? []
          : [givenBelow(entry, setting.readerId, held, files)];
      });
      if (targets.length === 0 || targets.includes(undefined)) {
        continue;
      }
      below.push({
        setting,
        profile: profile.name,
        target: targets.every((target) => target === "base") ? "base" : "os",
        shown: value.shown,
      });
      listed.add(key);
    }
  }

  const different = ordered.filter(([key]) => !listed.has(key)).length;
  return renderCompare(
    input,
    compared,
    everyProfile,
    osTitles,
    perOs,
    below,
    different,
  );
}

function quoteKey(key: string): string {
  return PLAIN_KEY.test(key) ? key : `'${key}'`;
}

function suggestionLines(suggestion: Suggestion): readonly string[] {
  const { setting } = suggestion;
  const who = suggestion.profile === undefined ? "" : `${suggestion.profile}  `;
  const what =
    setting.key === undefined
      ? WHOLE_FILE
      : `${setting.key}: ${suggestion.shown}`;
  const key = setting.key === undefined ? "" : ` ${quoteKey(setting.key)}`;
  return [
    `  ${who}${setting.module}  ${setting.file}  ${what}`,
    `${COMMAND_INDENT}mksync setting move ${setting.moveFile}${key} --to ${suggestion.target} --dry-run`,
  ];
}

function sectionLines(
  header: string,
  suggestions: readonly Suggestion[],
): readonly string[] {
  return [
    header,
    ...(suggestions.length === 0
      ? [NOTHING_LISTED]
      : suggestions.flatMap(suggestionLines)),
    "",
  ];
}

function renderCompare(
  input: CompareInput,
  compared: readonly ComparedProfile[],
  everyProfile: readonly Suggestion[],
  osTitles: readonly Os[],
  perOs: ReadonlyMap<Os, readonly Suggestion[]>,
  below: readonly Suggestion[],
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
        everyProfile,
      ),
    );
  }
  for (const os of osTitles) {
    const onOs = compared
      .filter(({ oses }) => oses.includes(os))
      .map(({ profile }) => profile.name);
    lines.push(
      ...sectionLines(
        `Same in every ${OS_TITLES[os]} profile (${onOs.join(", ")}):`,
        perOs.get(os) ?? [],
      ),
    );
  }
  if (compared.length > 0) {
    lines.push(...sectionLines("Same as the layers below:", below));
    lines.push(
      `Different per profile: ${different} setting(s), kept as they are.`,
    );
  }
  const anything =
    everyProfile.length > 0 ||
    below.length > 0 ||
    [...perOs.values()].some((list) => list.length > 0);
  if (anything) {
    lines.push("", RUN_HINT);
  }
  if (input.visibility === "public") {
    lines.push("", PUBLIC_LAST_LINE);
  }
  return lines;
}
