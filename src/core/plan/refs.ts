/**
 * The import check's reference warnings (contract "Import check"): a path a
 * settings file names that this machine doesn't get.
 */
import type { ConfigV2Entry } from "../config/types.ts";
import { effectiveOs, selectEntries } from "../layers/select.ts";
import type { SelectedEntry } from "../layers/select.ts";
import { machineScope } from "../machine/scope.ts";
import { strategyFor } from "../merge/strategy.ts";
import type { LayerFile } from "../merge/types.ts";
import { entriesByLocalPath, findRefs } from "../refs/find.ts";
import { scopeFor } from "./pick.ts";
import type { Snapshot } from "./types.ts";

const DECODER = new TextDecoder();

/** One `WARN` line per reference no in-scope entry names, in entry order and,
 * within an entry, in the order the merged text holds them. */
export function refWarnings(snapshot: Snapshot): readonly string[] {
  const selected = selectEntries(
    snapshot.config,
    scopeFor(snapshot),
    new Set(snapshot.repoFiles.keys()),
  );
  if (!selected.ok) {
    return [];
  }
  const inScope = new Set(selected.value.map(({ entry }) => entry));
  const byPath = entriesByLocalPath(snapshot.config);
  const lines: string[] = [];
  for (const chosen of selected.value) {
    const files = layerFiles(snapshot, chosen);
    const merged = mergedText(chosen.entry, files);
    if (merged === undefined) {
      continue;
    }
    for (const ref of findRefs(chosen.entry, merged)) {
      const owners = byPath.get(ref);
      if (owners === undefined || owners.some((owner) => inScope.has(owner))) {
        continue;
      }
      const [first] = owners;
      if (first === undefined) {
        continue;
      }
      lines.push(
        `  WARN ${holder(chosen.entry, files, ref)}: ${ref} isn't on this machine (${reason(snapshot, first)}).`,
      );
    }
  }
  return lines;
}

function layerFiles(
  snapshot: Snapshot,
  chosen: SelectedEntry,
): readonly LayerFile[] {
  const files: LayerFile[] = [];
  for (const layer of chosen.layers) {
    const bytes = snapshot.repoFiles.get(layer.repoPath);
    if (bytes !== undefined) {
      files.push({ repoPath: layer.repoPath, bytes, label: layer.label });
    }
  }
  return files;
}

/** The entry's merged text as the repo holds it (sanitized), or `undefined`
 * for an entry the finder doesn't read or one that doesn't merge. */
function mergedText(
  entry: ConfigV2Entry,
  files: readonly LayerFile[],
): string | undefined {
  if (
    (entry.merge !== "json" && entry.merge !== "import") ||
    files.length === 0
  ) {
    return undefined;
  }
  const strategy = strategyFor(entry.merge);
  const merged = strategy?.merge(files, {
    eol: "\n",
    localOnlyKeys: entry.localOnlyKeys ?? [],
    arrayKeys: entry.arrayKeys ?? {},
    ...(entry.importName !== undefined ? { importName: entry.importName } : {}),
  });
  return merged?.ok === true ? DECODER.decode(merged.value) : undefined;
}

/** The latest layer whose own file names the reference. */
function holder(
  entry: ConfigV2Entry,
  files: readonly LayerFile[],
  ref: string,
): string {
  for (let index = files.length - 1; index >= 0; index--) {
    const file = files[index];
    if (
      file !== undefined &&
      findRefs(entry, DECODER.decode(file.bytes)).includes(ref)
    ) {
      return file.repoPath;
    }
  }
  return files[files.length - 1]?.repoPath ?? entry.file;
}

/** The module's off reason from `mksync machine show`, else the entry's own
 * `os`. */
function reason(snapshot: Snapshot, owner: ConfigV2Entry): string {
  const off = machineScope(
    snapshot.config,
    snapshot.profile,
    snapshot.record,
    snapshot.os,
  ).off.find(({ module }) => module === owner.module);
  if (off !== undefined) {
    return off.reason;
  }
  return `${owner.file} is ${effectiveOs(snapshot.config, owner).join(" or ")} only`;
}
