import type { MergeType, Result } from "../config/types.ts";
import { DCONF } from "./dconf.ts";
import { GITCONFIG_MERGE } from "./gitconfig.ts";
import {
  importBlockLayers,
  keptSideText,
  mergeImport,
  splitImport,
} from "./import.ts";
import type { ImportLayer } from "./import.ts";
import { mergeJson, splitJson } from "./json.ts";
import type { JsonLayer } from "./json.ts";
import type {
  LayerFile,
  LayerSlot,
  MergeStrategy,
  SideFile,
  SplitContext,
  SplitResult,
} from "./types.ts";
import { WHOLE } from "./whole.ts";

const IMPORT_NAME_NOTE = "needs {layer} in importName";

const IMPORT_BLOCK_NOTE = "import block is written by mksync, edit not pushed";

const LAYER_PLACEHOLDER = "{layer}";


function importLayers(layers: readonly LayerFile[]): readonly ImportLayer[] {
  return layers.map((layer) => ({
    label: layer.label ?? "",
    repoPath: layer.repoPath,
    // A plan that has values puts them back before it asks for a merge or a
    // split, so this is what the layer needs.
    bytes: layer.hydrated ?? layer.bytes,
  }));
}

/** The import layers over every slot when the context has them (a slot
 * with no file has no bytes), else over the layers that hold a file. */
function importSlotLayers(
  layers: readonly LayerFile[],
  slots: readonly LayerSlot[] | undefined,
): readonly ImportLayer[] {
  if (slots === undefined) {
    return importLayers(layers);
  }
  const held = new Map(importLayers(layers).map((layer) => [layer.repoPath, layer]));
  return slots.map((slot) => ({
    label: slot.label ?? held.get(slot.repoPath)?.label ?? "",
    repoPath: slot.repoPath,
    bytes: held.get(slot.repoPath)?.bytes,
  }));
}

function sideFiles(
  layers: readonly ImportLayer[],
  importName: string,
  context: SplitContext,
): readonly SideFile[] {
  return importBlockLayers(layers, context.importLines).map((layer) => ({
    repoPath: layer.repoPath,
    name: importName.replaceAll(LAYER_PLACEHOLDER, layer.label),
    inLayer: layer.bytes !== undefined,
  }));
}

/**
 * Contract "Layers (program only)", json: a merge merges the layers' values; a
 * split diffs the local file against them, over every slot so a destination can
 * create a layer file, and returns the new settings no layer could take.
 */
const JSON_MERGE: MergeStrategy = {
  merge(layers, context) {
    return mergeJson(
      layers,
      context.eol,
      { bytes: context.local, localOnlyKeys: context.localOnlyKeys ?? [] },
      context.arrayKeys ?? {},
    );
  },

  split(local, layers, context) {
    const existing = new Map(
      layers.map((layer) => [
        layer.repoPath,
        layer.hydrated ?? layer.bytes,
      ]),
    );
    const slots: JsonLayer[] = (context.slots ?? []).map((slot) => ({
      name: slot.name,
      repoPath: slot.repoPath,
      bytes: existing.get(slot.repoPath),
    }));
    const split = splitJson(local, slots, {
      ...(context.destinations !== undefined
        ? { destinations: context.destinations }
        : {}),
      localOnlyKeys: context.localOnlyKeys ?? [],
      arrayKeys: context.arrayKeys ?? {},
      hasRecord: context.hasRecord ?? false,
    });
    if (!split.ok) {
      return split;
    }
    const value: SplitResult = {
      changes: split.value.changes,
      newSettings: split.value.newSettings,
      sideFiles: [],
      label: context.writeRepoPath,
    };
    return { ok: true, value };
  },
};

/**
 * Contract "Layers (program only)", import: a merge builds the local file from
 * the base text and the later layers' side files; a split takes the text above
 * the marker as base text, names each later layer's side file, and notes an
 * edited block.
 */
const IMPORT_MERGE: MergeStrategy = {
  merge(layers, context) {
    const importName = context.importName;
    if (importName === undefined) {
      return { ok: false, error: IMPORT_NAME_NOTE };
    }
    const merged = mergeImport(
      importSlotLayers(layers, context.slots),
      importName,
      context.eol,
      context.importLines,
    );
    return merged.ok ? { ok: true, value: merged.value.local } : merged;
  },

  split(local, layers, context) {
    const importName = context.importName;
    if (importName === undefined) {
      return { ok: false, error: IMPORT_NAME_NOTE };
    }
    const slotLayers = importSlotLayers(layers, context.slots);
    const split = splitImport(local, slotLayers, importName, context.importLines);
    const label = layers[0]?.repoPath ?? context.writeRepoPath;
    const keep = context.keepAddedIn;
    let keptNote: string | undefined;
    let changes: SplitResult["changes"] =
      split.base === undefined
        ? []
        : [{ repoPath: label, bytes: split.base }];
    if (split.base !== undefined && keep !== undefined && keep.repoPath !== label) {
      const baseLayer = slotLayers.find((layer) => layer.repoPath === label);
      const baseText =
        baseLayer?.bytes === undefined
          ? ""
          : new TextDecoder().decode(baseLayer.bytes).replaceAll("\r\n", "\n");
      const kept = keptSideText(baseText, new TextDecoder().decode(split.base), keep.text);
      if (!kept.ok) {
        return kept;
      }
      changes =
        kept.value === undefined
          ? []
          : [{ repoPath: keep.repoPath, bytes: new TextEncoder().encode(kept.value) }];
      keptNote = `added lines kept in profile ${keep.profile}`;
    }
    const value: SplitResult = {
      changes,
      newSettings: [],
      sideFiles: sideFiles(slotLayers, importName, context),
      label,
      ...(split.blockEdited ? { note: IMPORT_BLOCK_NOTE } : {}),
      ...(keptNote !== undefined ? { keptNote } : {}),
    };
    return { ok: true, value };
  },
};

/**
 * The strategy for a merge type. `dir` stays with the plans (phase 8), so it
 * has no strategy yet.
 */
export function strategyFor(merge: MergeType): MergeStrategy | undefined {
  switch (merge) {
    case "whole":
      return WHOLE;
    case "json":
      return JSON_MERGE;
    case "import":
      return IMPORT_MERGE;
    case "dconf":
      return DCONF;
    case "gitconfig":
      return GITCONFIG_MERGE;
    case "dir":
      return undefined;
    default: {
      const unhandled: never = merge;
      throw new Error(`Unhandled merge type: ${String(unhandled)}`);
    }
  }
}
