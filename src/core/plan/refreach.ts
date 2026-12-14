/**
 * Which machines get a file a setting names, and which of a new setting's
 * groups every one of their machines gets it on (contract "New settings", A
 * setting that names a file). Pure: reads the config, never the disk.
 */
import { escapeControl } from "../answer.ts";
import type { ConfigV2, ConfigV2Entry, Os } from "../config/types.ts";
import type { LayerName } from "../layers/select.ts";
import { effectiveOs } from "../layers/select.ts";
import { entriesByLocalPath } from "../refs/find.ts";
import { OS_TITLES } from "./groups.ts";

/** A set of machines: the OSes and, when limited, the profiles. `profiles`
 * absent means every profile. */
export interface Machines {
  readonly oses: readonly Os[];
  readonly profiles?: readonly string[];
}

/** A file a setting names: the machines that get it and the module of the
 * entry that names its path first, or `undefined` machines when no entry
 * names the path (decision D4). */
export interface FileReach {
  readonly ref: string;
  readonly module?: string;
  readonly machines?: Machines;
}

/** The setting's own entry, as far as its groups need it: the OSes it runs on
 * and its module. */
export interface SettingHome {
  readonly oses: readonly Os[];
  readonly module: string;
}

/** The layers in the question's order, widest first. */
const QUESTION_ORDER: readonly LayerName[] = [
  "base",
  "os",
  "profile",
  "machine",
];

/**
 * The machines that get the file at `ref`: for each entry that names the
 * path, its OSes (only those whose `localPaths` name it, when the entry has
 * per-OS paths) on its module's profiles, joined over the entries.
 */
export function fileReach(config: ConfigV2, ref: string): FileReach {
  const owners = entriesByLocalPath(config).get(ref);
  const [first] = owners ?? [];
  if (owners === undefined || first === undefined) {
    return { ref };
  }
  const oses = new Set<Os>();
  const profiles = new Set<string>();
  let everyProfile = false;
  for (const owner of owners) {
    for (const os of ownerOses(config, owner, ref)) {
      oses.add(os);
    }
    const limit = config.modules[owner.module]?.profiles;
    if (limit === undefined) {
      everyProfile = true;
    } else {
      for (const profile of limit) {
        profiles.add(profile);
      }
    }
  }
  return {
    ref,
    module: first.module,
    machines: everyProfile
      ? { oses: [...oses] }
      : { oses: [...oses], profiles: [...profiles] },
  };
}

function ownerOses(
  config: ConfigV2,
  owner: ConfigV2Entry,
  ref: string,
): readonly Os[] {
  const oses = effectiveOs(config, owner);
  if (owner.localPath === ref) {
    return oses;
  }
  return oses.filter((os) => owner.localPaths?.[os] === ref);
}

/**
 * The machines a group of the question reaches from this machine, or
 * `undefined` for `this machine`, which every file on it fits: `all
 * machines` is the setting's OSes on every profile its module is on for,
 * `<OS> machines` this OS on those profiles, `profile <p>` the setting's OSes
 * on profile `p`.
 */
export function groupMachines(
  config: ConfigV2,
  home: SettingHome,
  layer: LayerName,
  os: Os,
  profile: string,
): Machines | undefined {
  const limit = config.modules[home.module]?.profiles;
  switch (layer) {
    case "base":
      return limit === undefined
        ? { oses: home.oses }
        : { oses: home.oses, profiles: limit };
    case "os":
      return limit === undefined
        ? { oses: [os] }
        : { oses: [os], profiles: limit };
    case "profile":
      return { oses: home.oses, profiles: [profile] };
    case "machine":
      return undefined;
    default: {
      const unhandled: never = layer;
      throw new Error(`Unhandled layer: ${String(unhandled)}`);
    }
  }
}

/** Whether every machine of `group` gets the file. A file no entry names
 * fits only this machine. */
export function fits(group: Machines | undefined, file: FileReach): boolean {
  if (group === undefined) {
    return true;
  }
  const machines = file.machines;
  if (machines === undefined) {
    return false;
  }
  if (!group.oses.every((os) => machines.oses.includes(os))) {
    return false;
  }
  if (machines.profiles === undefined) {
    return true;
  }
  const limit = machines.profiles;
  return (
    group.profiles !== undefined &&
    group.profiles.every((profile) => limit.includes(profile))
  );
}

/** The layers of the question every file fits, in the question's order. */
export function fittingLayers(
  config: ConfigV2,
  home: SettingHome,
  files: readonly FileReach[],
  os: Os,
  profile: string,
): readonly LayerName[] {
  return QUESTION_ORDER.filter((layer) => {
    const group = groupMachines(config, home, layer, os, profile);
    return files.every((file) => fits(group, file));
  });
}

/**
 * A file's machines in words: `Linux machines`, `profile personal`, `profile
 * personal on Linux or macOS machines`; OSes and profiles joined with `or`.
 */
export function machinesWords(machines: Machines): string {
  const oses = `${machines.oses.map((os) => OS_TITLES[os]).join(" or ")} machines`;
  if (machines.profiles === undefined) {
    return oses;
  }
  const profiles = `profile ${machines.profiles.join(" or ")}`;
  return everyOs(machines.oses) ? profiles : `${profiles} on ${oses}`;
}

function everyOs(oses: readonly Os[]): boolean {
  return (Object.keys(OS_TITLES) as Os[]).every((os) => oses.includes(os));
}

/**
 * The note a new setting prints for a file it names, or `undefined` when
 * `all machines` fits it: `names <path> (<module>: <machines> only)`, or
 * `names <path>, which mksync doesn't sync`.
 */
export function referenceNote(
  file: FileReach,
  allMachines: Machines | undefined,
): string | undefined {
  const path = escapeControl(file.ref);
  if (file.machines === undefined) {
    return `names ${path}, which mksync doesn't sync`;
  }
  if (fits(allMachines, file)) {
    return undefined;
  }
  return `names ${path} (${file.module ?? ""}: ${machinesWords(file.machines)} only)`;
}
