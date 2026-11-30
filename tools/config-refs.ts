// Dev-only: the config check's reference rule (docs/configuration.md, "References").
// A base or OS layer reaches every profile on its systems, so a reference in it
// must name a file every one of those machines gets.
import type { ConfigV2, ConfigV2Entry, Os } from "../src/core/config/types.ts";
import { effectiveOs } from "../src/core/layers/select.ts";
import { entriesByLocalPath, findRefs } from "../src/core/refs/find.ts";

const BASE_ROOT = "dotfiles/common/";

interface SharedLayer {
  readonly name: string;
  readonly root: string;
  readonly reaches: readonly Os[];
}

/** The base layer and each OS layer of an entry, with the systems each reaches. */
function sharedLayers(os: readonly Os[]): readonly SharedLayer[] {
  return [
    { name: "base", root: BASE_ROOT, reaches: os },
    ...os.map((system) => ({
      name: system,
      root: `dotfiles/${system}/`,
      reaches: [system],
    })),
  ];
}

/** Whether every machine on `reaches` gets `owner`: no `profiles` limit, and
 * its systems cover them all. */
function reachesEveryMachine(
  config: ConfigV2,
  owner: ConfigV2Entry,
  reaches: readonly Os[],
): boolean {
  if (config.modules[owner.module]?.profiles !== undefined) {
    return false;
  }
  const ownerOs = effectiveOs(config, owner);
  return reaches.every((system) => ownerOs.includes(system));
}

/**
 * One `ERROR` line for each reference a shared layer's file holds to an entry
 * not every machine it reaches has. `readFile` gives a repo file's text, or
 * `undefined` when the repo hasn't it.
 */
export function sharedRefErrors(
  config: ConfigV2,
  readFile: (repoPath: string) => string | undefined,
): readonly string[] {
  const byPath = entriesByLocalPath(config);
  const errors: string[] = [];
  for (const entry of config.entries) {
    if (entry.merge !== "json" && entry.merge !== "import") {
      continue;
    }
    for (const layer of sharedLayers(effectiveOs(config, entry))) {
      const repoPath = `${layer.root}${entry.file}`;
      const text = readFile(repoPath);
      if (text === undefined) {
        continue;
      }
      for (const ref of findRefs(entry, text)) {
        const owners = byPath.get(ref);
        const [first] = owners ?? [];
        if (
          owners === undefined ||
          first === undefined ||
          owners.some((owner) =>
            reachesEveryMachine(config, owner, layer.reaches),
          )
        ) {
          continue;
        }
        errors.push(
          `ERROR ${repoPath}: ${ref} is in module ${first.module}, which not every machine the ${layer.name} layer reaches has.`,
        );
      }
    }
  }
  return errors;
}
