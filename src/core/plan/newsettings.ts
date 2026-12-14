import type { Profile } from "../config/profile.ts";
import type { ConfigV2, Os } from "../config/types.ts";
import type { LayerName } from "../layers/select.ts";
import { OS_TITLES } from "./groups.ts";
import {
  fileReach,
  fittingLayers,
  groupMachines,
  referenceNote,
} from "./refreach.ts";
import type { SettingHome } from "./refreach.ts";
import type { NewSettingLine } from "./types.ts";

/** Every layer name a stored destination may hold. */
const LAYER_NAMES: readonly LayerName[] = ["base", "os", "profile", "machine"];

/** One numbered answer to "Where does it go?" (contract "New settings"). */
export interface NewSettingChoice {
  readonly number: 1 | 2 | 3 | 4;
  readonly layer: LayerName;
  readonly words: string;
}

/** The four choices and the one an empty answer takes. */
export interface NewSettingQuestion {
  readonly choices: readonly NewSettingChoice[];
  readonly suggestion: NewSettingChoice;
}

/** A layer's group words, as the questions and `mksync setting list` print
 * them: `all machines`, `<OS> machines`, `profile <p>`, `this machine`. */
export function layerWords(layer: LayerName, os: Os, profile: string): string {
  switch (layer) {
    case "base":
      return "all machines";
    case "os":
      return `${OS_TITLES[os]} machines`;
    case "profile":
      return `profile ${profile}`;
    case "machine":
      return "this machine";
    default: {
      const unhandled: never = layer;
      throw new Error(`Unhandled layer: ${String(unhandled)}`);
    }
  }
}

/**
 * The question a new setting asks with a record: the four layers in order and
 * the profile as the suggestion on every profile, whatever its reach (contract
 * "New settings", decision D1 of `docs/plan-profile-reach.md`): a new key is
 * where private text and machine-only paths arrive. Without a record there is
 * no profile or machine layer, so there is no question.
 */
export function newSettingChoices(
  record: { readonly profile: string } | undefined,
  os: Os,
): NewSettingQuestion | undefined {
  if (record === undefined) {
    return undefined;
  }
  const allMachines: NewSettingChoice = {
    number: 1,
    layer: "base",
    words: layerWords("base", os, record.profile),
  };
  const osMachines: NewSettingChoice = {
    number: 2,
    layer: "os",
    words: layerWords("os", os, record.profile),
  };
  const profileLayer: NewSettingChoice = {
    number: 3,
    layer: "profile",
    words: layerWords("profile", os, record.profile),
  };
  const thisMachine: NewSettingChoice = {
    number: 4,
    layer: "machine",
    words: layerWords("machine", os, record.profile),
  };
  return {
    choices: [allMachines, osMachines, profileLayer, thisMachine],
    suggestion: profileLayer,
  };
}

/**
 * A destination's key: the module, the entry's file after its module folder,
 * and the key path, so the same path in two files is two destinations
 * (contract "New settings (program only)", The answer is stored).
 */
export function destinationKey(
  module: string,
  file: string,
  path: string,
): string {
  return `${module} ${file}: ${path}`;
}

/** The destination key one new setting is stored and looked up by. */
export function settingKey(setting: NewSettingLine): string {
  return destinationKey(setting.module, setting.file, setting.path);
}

/**
 * The new settings grouped by destination key, in the order each key first
 * appears; each group holds the indices of the settings that share it, so a
 * path's items are asked once and one answer covers them all.
 */
export function settingGroups(
  settings: readonly NewSettingLine[],
): readonly (readonly number[])[] {
  const byKey = new Map<string, number[]>();
  settings.forEach((setting, index) => {
    const key = settingKey(setting);
    const group = byKey.get(key);
    if (group === undefined) {
      byKey.set(key, [index]);
      return;
    }
    group.push(index);
  });
  return [...byKey.values()];
}

/** The answers a list of choices gives, destination key to layer slot. The
 * lists run parallel to the new settings; a group's answer repeats for each of
 * its settings and stores the one key. */
export function answersOf(
  settings: readonly NewSettingLine[],
  choices: readonly NewSettingChoice[],
): ReadonlyMap<string, LayerName> {
  const answers = new Map<string, LayerName>();
  settings.forEach((setting, index) => {
    const choice = choices[index];
    if (choice !== undefined) {
      answers.set(settingKey(setting), choice.layer);
    }
  });
  return answers;
}

/** Every new setting taking the suggestion, which is what `--yes` answers. */
export function suggestionAnswers(
  settings: readonly NewSettingLine[],
  asks: readonly SettingAsk[],
): ReadonlyMap<string, LayerName> {
  return answersOf(
    settings,
    asks.map((ask) => ask.question.suggestion),
  );
}

/** One new setting's question and the notes printed before it: one per file
 * its group names that not every machine gets. */
export interface SettingAsk {
  readonly question: NewSettingQuestion;
  readonly notes: readonly string[];
}

/** Where the asks read the config and this machine from. */
export interface AskScope {
  readonly config: ConfigV2;
  readonly os: Os;
  readonly profile: string;
}

/**
 * Each new setting's question (contract "New settings", A setting that names
 * a file): the settings of one destination key share one, built from every
 * file they name. The suggestion stays the profile when the profile fits each
 * file, else it is the widest group that fits; a file no entry names fits
 * only this machine. A setting that names no file asks `question` as it is.
 */
export function settingAsks(
  settings: readonly NewSettingLine[],
  question: NewSettingQuestion,
  scope: AskScope,
): readonly SettingAsk[] {
  const asks = new Array<SettingAsk>(settings.length);
  for (const group of settingGroups(settings)) {
    const members = group.flatMap((index) => settings[index] ?? []);
    const ask = groupAsk(members, question, scope);
    for (const index of group) {
      asks[index] = ask;
    }
  }
  return Array.from(asks, (ask) => ask ?? { question, notes: [] });
}

/** Each new setting's ask on this machine, or `undefined` when there is no
 * question (no record, or no new setting). */
export function newSettingAsks(
  settings: readonly NewSettingLine[],
  record: { readonly profile: string } | undefined,
  os: Os,
  config: ConfigV2,
): readonly SettingAsk[] | undefined {
  const question =
    settings.length > 0 ? newSettingChoices(record, os) : undefined;
  if (question === undefined || record === undefined) {
    return undefined;
  }
  return settingAsks(settings, question, {
    config,
    os,
    profile: record.profile,
  });
}

function groupAsk(
  members: readonly NewSettingLine[],
  question: NewSettingQuestion,
  scope: AskScope,
): SettingAsk {
  const [first] = members;
  const refs = [...new Set(members.flatMap((member) => member.refs ?? []))];
  if (first === undefined || refs.length === 0) {
    return { question, notes: [] };
  }
  const home: SettingHome = {
    oses: first.oses ?? [scope.os],
    module: first.module,
  };
  const files = refs.map((ref) => fileReach(scope.config, ref));
  const allMachines = groupMachines(
    scope.config,
    home,
    "base",
    scope.os,
    scope.profile,
  );
  const notes = files.flatMap((file) => referenceNote(file, allMachines) ?? []);
  const fitting = fittingLayers(
    scope.config,
    home,
    files,
    scope.os,
    scope.profile,
  );
  const layer =
    fitting.find((name) => name === question.suggestion.layer) ?? fitting[0];
  const suggestion =
    question.choices.find((choice) => choice.layer === layer) ??
    question.suggestion;
  return { question: { ...question, suggestion }, notes };
}

/**
 * The stored destinations that belong to one entry, keyed by bare key path: the
 * split looks one path up in the file it is splitting, so a destination stored
 * for another file's same path stays out.
 */
export function entryDestinations(
  destinations: ReadonlyMap<string, LayerName>,
  module: string,
  file: string,
): ReadonlyMap<string, LayerName> {
  const prefix = `${module} ${file}: `;
  const scoped = new Map<string, LayerName>();
  for (const [key, layer] of destinations) {
    if (key.startsWith(prefix)) {
      scoped.set(key.slice(prefix.length), layer);
    }
  }
  return scoped;
}

/**
 * The layer the profile's destinations stores for a destination key, if any. A
 * value that isn't a layer is treated as no destination.
 */
export function storedDestination(
  profile: Profile | undefined,
  key: string,
): LayerName | undefined {
  const stored = profile?.destinations[key];
  return LAYER_NAMES.find((layer) => layer === stored);
}

/**
 * The profile after answering where a new setting goes. An array item stores
 * its destination key in `destinations` so the next item there isn't asked; a
 * new key's answer isn't stored, since the key now has a layer. The input is
 * never mutated.
 */
export function storeDestination(
  profile: Profile,
  key: string,
  layer: LayerName,
  kind: "key" | "item",
): Profile {
  if (kind === "key") {
    return profile;
  }
  return {
    ...profile,
    destinations: { ...profile.destinations, [key]: layer },
  };
}
