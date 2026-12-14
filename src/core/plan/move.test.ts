import { describe, expect, test } from "bun:test";
import type { Profile, Reach } from "../config/profile.ts";
import type { ConfigV2, ConfigV2Entry } from "../config/types.ts";
import { jsonEqual } from "../json/value.ts";
import type { JsonValue } from "../json/value.ts";
import type { LayerName } from "../layers/select.ts";
import type { MachineRecord } from "../machine/record.ts";
import { mergeJsonValues, parseJsonBytes } from "../merge/json.ts";
import type { JsonLayer } from "../merge/json.ts";
import { formatLine } from "../status.ts";
import { changeLines, changeMoveSources } from "./changes.ts";
import {
  applyMove,
  keepInProfile,
  keepSharedRemovals,
  moveJsonChange,
  narrowToProfile,
  moveWholeFile,
  plannedBytes,
  sharedRemovalId,
  sharedRemovals,
} from "./move.ts";
import type {
  Action,
  LocalEntry,
  RemoveRepoAction,
  RunPlan,
  Snapshot,
  WriteRepoAction,
} from "./types.ts";

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
const EOL = "\n";
const WRITE_ITEM: JsonValue = { kind: "string", value: "write" };

function slot(name: LayerName, text: string | undefined): JsonLayer {
  return {
    name,
    repoPath: `dotfiles/${name}/settings.json`,
    bytes: text === undefined ? undefined : ENCODER.encode(text),
  };
}

function textOf(layer: JsonLayer | undefined): string | undefined {
  return layer?.bytes === undefined ? undefined : DECODER.decode(layer.bytes);
}

function layerNamed(
  slots: readonly JsonLayer[],
  name: LayerName,
): JsonLayer | undefined {
  return slots.find((layer) => layer.name === name);
}

/** The merge of the slots that hold a file, which a move must not change. */
function mergedValues(slots: readonly JsonLayer[]): JsonValue {
  const values = slots
    .map((layer) =>
      layer.bytes === undefined ? undefined : parseJsonBytes(layer.bytes),
    )
    .filter((value): value is JsonValue => value !== undefined);
  const merged = mergeJsonValues(values);
  if (!merged.ok) {
    throw new Error(`expected a merge, got ${merged.error}`);
  }
  return merged.value;
}

function expectSameMerge(
  before: readonly JsonLayer[],
  after: readonly JsonLayer[],
): void {
  expect(jsonEqual(mergedValues(before), mergedValues(after))).toBe(true);
}

describe("moveJsonChange", () => {
  test("key narrowed to profile: both layers hold it and the profile overrides", () => {
    const before = [
      slot("base", '{"editor.fontSize": 14}'),
      slot("os", undefined),
      slot("profile", '{"editor.fontSize": 15}'),
      slot("machine", undefined),
    ];
    const result = moveJsonChange(
      before,
      "editor.fontSize",
      ["editor.fontSize"],
      "key",
      "base",
      "profile",
      EOL,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expectSameMerge(before, result.value);
    // The source layer's bytes stay as they are.
    expect(textOf(layerNamed(result.value, "base"))).toBe(
      '{"editor.fontSize": 14}',
    );
    expect(textOf(layerNamed(result.value, "profile"))).toBe(
      '{\n  "editor.fontSize": 15\n}\n',
    );
  });

  test("key widened to base: base holds it and profile no longer does", () => {
    const before = [
      slot("base", '{"editor.tabSize": 2}'),
      slot("os", undefined),
      slot("profile", '{"editor.fontSize": 14}'),
    ];
    const result = moveJsonChange(
      before,
      "editor.fontSize",
      ["editor.fontSize"],
      "key",
      "profile",
      "base",
      EOL,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expectSameMerge(before, result.value);
    expect(textOf(layerNamed(result.value, "base"))).toBe(
      '{\n  "editor.tabSize": 2,\n  "editor.fontSize": 14\n}\n',
    );
    expect(textOf(layerNamed(result.value, "profile"))).toBe("{}\n");
  });

  test("key widened to base with the os layer setting it: profile keeps it", () => {
    const before = [
      slot("base", '{"editor.tabSize": 2}'),
      slot("os", '{"editor.fontSize": 13}'),
      slot("profile", '{"editor.fontSize": 14}'),
    ];
    const result = moveJsonChange(
      before,
      "editor.fontSize",
      ["editor.fontSize"],
      "key",
      "profile",
      "base",
      EOL,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expectSameMerge(before, result.value);
    expect(textOf(layerNamed(result.value, "base"))).toBe(
      '{\n  "editor.tabSize": 2,\n  "editor.fontSize": 14\n}\n',
    );
    // The intermediate os layer sets the path, so the profile keeps it.
    expect(textOf(layerNamed(result.value, "profile"))).toBe(
      '{"editor.fontSize": 14}',
    );
  });

  test("array item widened from profile to base", () => {
    const before = [
      slot("base", '{"permissions": {"allow": ["read"]}}'),
      slot("os", undefined),
      slot("profile", '{"permissions": {"allow": ["write", "edit"]}}'),
    ];
    const result = moveJsonChange(
      before,
      "permissions.allow[]",
      ["permissions", "allow"],
      "item",
      "profile",
      "base",
      EOL,
      WRITE_ITEM,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expectSameMerge(before, result.value);
    expect(textOf(layerNamed(result.value, "base"))).toBe(
      '{\n  "permissions": {\n    "allow": [\n      "read",\n      "write"\n    ]\n  }\n}\n',
    );
    expect(textOf(layerNamed(result.value, "profile"))).toBe(
      '{\n  "permissions": {\n    "allow": [\n      "edit"\n    ]\n  }\n}\n',
    );
  });

  test("an item move without the item is an error", () => {
    const before = [
      slot("base", '{"allow": ["read"]}'),
      slot("profile", '{"allow": ["write"]}'),
    ];
    const result = moveJsonChange(
      before,
      "allow[]",
      ["allow"],
      "item",
      "profile",
      "base",
      EOL,
    );
    expect(result.ok).toBe(false);
  });

  test("an object key widened to base keeps the keys only base held", () => {
    const before = [
      slot("base", '{"editor": {"tabSize": 2, "wrap": true}}'),
      slot("os", undefined),
      slot("profile", '{"editor": {"tabSize": 4}}'),
    ];
    const result = moveJsonChange(
      before,
      "editor",
      ["editor"],
      "key",
      "profile",
      "base",
      EOL,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expectSameMerge(before, result.value);
    expect(textOf(layerNamed(result.value, "base"))).toBe(
      '{\n  "editor": {\n    "tabSize": 4,\n    "wrap": true\n  }\n}\n',
    );
  });

  test("a target slot with no file yet gets one", () => {
    const before = [
      slot("base", '{"editor.fontSize": 14}'),
      slot("profile", undefined),
    ];
    const result = moveJsonChange(
      before,
      "editor.fontSize",
      ["editor.fontSize"],
      "key",
      "base",
      "profile",
      EOL,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expectSameMerge(before, result.value);
    expect(textOf(layerNamed(result.value, "base"))).toBe(
      '{"editor.fontSize": 14}',
    );
    expect(textOf(layerNamed(result.value, "profile"))).toBe(
      '{\n  "editor.fontSize": 14\n}\n',
    );
  });

  test("a nested key whose name has a dot moves to machine", () => {
    const before = [
      slot("base", '{"[python]": {"editor.formatOnSave": true}}'),
      slot("os", undefined),
      slot("profile", undefined),
      slot("machine", undefined),
    ];
    const result = moveJsonChange(
      before,
      "[python].editor.formatOnSave",
      ["[python]", "editor.formatOnSave"],
      "key",
      "base",
      "machine",
      EOL,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expectSameMerge(before, result.value);
    expect(textOf(layerNamed(result.value, "machine"))).toBe(
      '{\n  "[python]": {\n    "editor.formatOnSave": true\n  }\n}\n',
    );
    // Narrower: base is left as the repo holds it.
    expect(textOf(layerNamed(result.value, "base"))).toBe(
      '{"[python]": {"editor.formatOnSave": true}}',
    );
  });

  test("the same layer leaves the slots unchanged", () => {
    const before = [
      slot("base", '{"editor.fontSize": 14}'),
      slot("profile", '{"editor.fontSize": 15}'),
    ];
    const result = moveJsonChange(
      before,
      "editor.fontSize",
      ["editor.fontSize"],
      "key",
      "profile",
      "profile",
      EOL,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value).toBe(before);
    expectSameMerge(before, result.value);
  });

  test("a path the source doesn't hold is an error", () => {
    const before = [
      slot("base", '{"editor.fontSize": 14}'),
      slot("profile", undefined),
    ];
    const result = moveJsonChange(
      before,
      "editor.tabSize",
      ["editor.tabSize"],
      "key",
      "base",
      "profile",
      EOL,
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error).toContain("editor.tabSize");
  });

  test("a slot that isn't valid JSON is an error", () => {
    const before = [
      slot("base", '{"editor.fontSize": 14}'),
      slot("profile", "{oops"),
    ];
    const result = moveJsonChange(
      before,
      "editor.fontSize",
      ["editor.fontSize"],
      "key",
      "base",
      "profile",
      EOL,
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error).toBe("not valid JSON: dotfiles/profile/settings.json");
  });

  test("a wider move that would reveal a layer between is refused", () => {
    const before = [
      slot("base", '{"a": {"b": 1}, "c": 5}'),
      slot("os", '{"a": 7}'),
      slot("profile", undefined),
      slot("machine", '{"a": {"b": 2}}'),
    ];
    const result = moveJsonChange(
      before,
      "a.b",
      ["a", "b"],
      "key",
      "machine",
      "base",
      EOL,
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error).toContain("would change the merged result");
  });

  test("a narrower move past a layer that sets the key is refused", () => {
    const before = [
      slot("base", '{"k": 1}'),
      slot("os", '{"k": 2}'),
      slot("profile", undefined),
      slot("machine", undefined),
    ];
    const result = moveJsonChange(
      before,
      "k",
      ["k"],
      "key",
      "base",
      "machine",
      EOL,
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error).toContain("would change the merged result");
  });

  test("a wider move prunes the empty parent object it leaves", () => {
    const before = [
      slot("base", "{}"),
      slot("os", undefined),
      slot("profile", undefined),
      slot("machine", '{"a": {"b": 1}, "z": 0}'),
    ];
    const result = moveJsonChange(
      before,
      "a.b",
      ["a", "b"],
      "key",
      "machine",
      "base",
      EOL,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expectSameMerge(before, result.value);
    expect(textOf(layerNamed(result.value, "base"))).toBe(
      '{\n  "a": {\n    "b": 1\n  }\n}\n',
    );
    expect(textOf(layerNamed(result.value, "machine"))).toBe(
      '{\n  "z": 0\n}\n',
    );
  });
});

describe("moveWholeFile", () => {
  test("the whole file moves from base to machine", () => {
    const before = [slot("base", '{"a": 1}'), slot("machine", undefined)];
    const result = moveWholeFile(before, "base", "machine");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expectSameMerge(before, result.value);
    expect(layerNamed(result.value, "base")?.bytes).toBeUndefined();
    // A whole file moves as its bytes are, without a rewrite.
    expect(textOf(layerNamed(result.value, "machine"))).toBe('{"a": 1}');
  });

  test("a wider move keeps the source when a layer between has the file", () => {
    const before = [
      slot("base", undefined),
      slot("os", '{"a": 2}'),
      slot("machine", '{"a": 3}'),
    ];
    const result = moveWholeFile(before, "machine", "base");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expectSameMerge(before, result.value);
    expect(textOf(layerNamed(result.value, "machine"))).toBe('{"a": 3}');
  });

  test("a narrower move past a layer that has the file is an error", () => {
    const before = [
      slot("base", '{"a": 1}'),
      slot("os", '{"a": 2}'),
      slot("machine", undefined),
    ];
    const result = moveWholeFile(before, "base", "machine");
    expect(result.ok).toBe(false);
  });
});

const HOME = "/home/user";

const PROFILE_NAME = "work-1";

const MACHINE_NAME = "work-1";

const MODE = 0o644;

const BASE_JSON = "dotfiles/common/parity/settings.json";

const OS_JSON = "dotfiles/linux/parity/settings.json";

const PROFILE_JSON = `profiles/${PROFILE_NAME}/parity/settings.json`;

const PROFILE_JSON_FOLDER = `profiles/${PROFILE_NAME}/parity`;

const BASE_BASHRC = "dotfiles/common/shell/bashrc";

const PROFILE_BASHRC = `profiles/${PROFILE_NAME}/shell/bashrc`;

const MACHINE_BASHRC = `machines/${MACHINE_NAME}/shell/bashrc`;

const ORPHAN_PATH = "dotfiles/common/stray.txt";

const ORPHAN_NOTE = "no entry in sync-config.json; git rm it or add an entry";

const JSON_ENTRY: ConfigV2Entry = {
  file: "parity/settings.json",
  module: "parity",
  merge: "json",
  localPath: "~/.config/parity/settings.json",
  description: "Parity JSON settings",
};

const BASHRC_ENTRY: ConfigV2Entry = {
  file: "shell/bashrc",
  module: "shell",
  merge: "whole",
  localPath: "~/.config/parity/bashrc",
  description: "Shell start-up file",
};

const BASE_GITCONFIG = "dotfiles/common/git/gitconfig";

const OS_GITCONFIG = "dotfiles/linux/git/gitconfig";

const ALIAS_STATUS = "[user]\n\tname = A\n[alias]\n\tst = status\n";

const ALIAS_STATUS_SB = "[user]\n\tname = A\n[alias]\n\tst = status -sb\n";

const PROFILE_GITCONFIG = `profiles/${PROFILE_NAME}/git/gitconfig`;

const GITCONFIG_ENTRY: ConfigV2Entry = {
  file: "git/gitconfig",
  module: "parity",
  merge: "gitconfig",
  localPath: "~/.config/parity/gitconfig",
  description: "Parity git config",
};

const HELPER_OS =
  '[credential "https://github.com"]\n\thelper = manager\n[core]\n\teditor = vim\n';

const HELPER_GONE =
  '[credential "https://github.com"]\n[core]\n\teditor = vim\n';

const PROFILE: Profile = {
  name: PROFILE_NAME,
  modules: ["parity", "shell"],
  values: {},
  destinations: {},
  reach: "profile",
  retired: false,
};

interface Fixture {
  readonly config: ConfigV2;
  readonly repo?: Readonly<Record<string, string>>;
  readonly local?: Readonly<Record<string, string>>;
  readonly profile?: Profile;
  readonly machine?: string;
}

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function configOf(entries: readonly ConfigV2Entry[]): ConfigV2 {
  return {
    schemaVersion: 2,
    modules: {
      parity: { description: "Parity case files" },
      shell: { description: "Shell start-up files" },
    },
    entries,
  };
}

function snapshotOf(fixture: Fixture): Snapshot {
  const repoFiles = new Map<string, Uint8Array>();
  for (const [path, text] of Object.entries(fixture.repo ?? {})) {
    repoFiles.set(path, bytes(text));
  }
  const localFiles = new Map<string, LocalEntry>();
  for (const [path, text] of Object.entries(fixture.local ?? {})) {
    localFiles.set(path, {
      kind: "file",
      path,
      bytes: bytes(text),
      mode: MODE,
    });
  }
  return {
    config: fixture.config,
    os: "linux",
    home: HOME,
    cwd: HOME,
    repoFiles,
    localFiles,
    localDirs: new Set(),
    values: {},
    env: {},
    only: [],
    ...(fixture.profile !== undefined ? { profile: fixture.profile } : {}),
    ...(fixture.machine !== undefined ? { machine: fixture.machine } : {}),
  };
}

function planOf(...steps: readonly (readonly Action[])[]): RunPlan {
  return {
    steps: steps.map((actions, index) => ({
      label: `step ${index}`,
      line: index,
      counted: true,
      actions: actions.map((action) => ({ action, failure: "failed" })),
    })),
    finish: [],
    lines: [],
    summary: { kind: "none" },
    code: 0,
  };
}

function writeRepo(path: string, text: string): Action {
  return { kind: "writeRepo", path, bytes: bytes(text) };
}

interface PlannedStep {
  /** The index of the step's status line in `RunPlan.lines`. */
  readonly line: number;
  readonly actions: readonly Action[];
}

/** A plan with the status lines and step lines an export plan has. */
function planWithLines(
  lines: readonly string[],
  steps: readonly PlannedStep[],
): RunPlan {
  return {
    steps: steps.map((step) => {
      const pathAction = step.actions.find(
        (action): action is WriteRepoAction | RemoveRepoAction =>
          action.kind === "writeRepo" || action.kind === "removeRepo",
      );
      return {
        label: pathAction?.path ?? "",
        line: step.line,
        counted: true,
        actions: step.actions.map((action) => ({ action, failure: "failed" })),
      };
    }),
    finish: [],
    lines: [...lines],
    summary: { kind: "none" },
    code: 0,
  };
}

/** Every step's line is the plan line its label is printed on. */
function expectStepsOnTheirLines(plan: RunPlan): void {
  for (const step of plan.steps) {
    expect(plan.lines[step.line]?.includes(step.label)).toBe(true);
  }
}

describe("changeMoveSources", () => {
  test("names each json key line's layer, path and action", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"alpha":0}' },
    });
    const plan = planOf([
      writeRepo(BASE_JSON, '{"alpha":1,"bravo":"new value"}'),
    ]);

    const sources = changeMoveSources(plan, snapshot);

    expect(sources).toHaveLength(changeLines(plan, snapshot).length);
    expect(sources.map((source) => source.kind)).toEqual(["key", "key"]);
    expect(sources.map((source) => source.path)).toEqual(["alpha", "bravo"]);
    expect(sources[0]?.layer).toBe("base");
    expect(sources[0]?.repoPath).toBe(BASE_JSON);
    expect(sources[0]?.entry.entry.module).toBe("parity");
  });

  test("names an added array item line with its item", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: {
        [BASE_JSON]: '{"baseKey":1,"delta":["x"]}',
        [OS_JSON]: '{"osKey":"linux"}',
      },
      profile: PROFILE,
    });
    const plan = planOf([
      writeRepo(OS_JSON, '{"osKey":"linux","delta":["new item"]}'),
    ]);

    const sources = changeMoveSources(plan, snapshot);

    expect(sources).toHaveLength(changeLines(plan, snapshot).length);
    expect(sources).toHaveLength(1);
    expect(sources[0]?.kind).toBe("item");
    expect(sources[0]?.path).toBe("delta[]");
    expect(sources[0]?.layer).toBe("os");
    expect(sources[0]?.item).toEqual({ kind: "string", value: "new item" });
  });

  test("names a whole file line as a whole move", () => {
    const snapshot = snapshotOf({
      config: configOf([BASHRC_ENTRY]),
      repo: { [BASE_BASHRC]: "one\n" },
    });
    const plan = planOf([writeRepo(BASE_BASHRC, "two\n")]);

    const sources = changeMoveSources(plan, snapshot);

    expect(sources).toHaveLength(changeLines(plan, snapshot).length);
    expect(sources).toHaveLength(1);
    expect(sources[0]?.kind).toBe("whole");
    expect(sources[0]?.layer).toBe("base");
    expect(sources[0]?.repoPath).toBe(BASE_BASHRC);
    expect(sources[0]?.path).toBeUndefined();
  });

  test("keeps the block's order across files", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY, BASHRC_ENTRY]),
      repo: {
        [BASE_JSON]: '{"list":["old"]}',
        [BASE_BASHRC]: "one\n",
      },
    });
    const plan = planOf(
      [writeRepo(BASE_JSON, '{"list":["new"]}')],
      [writeRepo(BASE_BASHRC, "two\n")],
    );

    const sources = changeMoveSources(plan, snapshot);

    expect(sources).toHaveLength(changeLines(plan, snapshot).length);
    expect(sources.map((source) => source.kind)).toEqual([
      "item",
      "item",
      "whole",
    ]);
  });

  test("names an item added to an existing array with its item", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"list":["old"]}' },
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"list":["old","new"]}')]);

    const sources = changeMoveSources(plan, snapshot);

    expect(sources).toHaveLength(1);
    expect(sources[0]?.kind).toBe("item");
    expect(sources[0]?.path).toBe("list[]");
    expect(sources[0]?.item).toEqual({ kind: "string", value: "new" });
  });
});

describe("applyMove", () => {
  test("moves a base key to the profile and lists it there", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"editor.fontSize":14}' },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"editor.fontSize":15}')]);

    const moved = applyMove(plan, snapshot, 1, "profile");

    expect(moved.ok).toBe(true);
    if (!moved.ok) {
      return;
    }
    const lines = changeLines(moved.value, snapshot);
    expect(lines.filter((line) => line.layer === "profile")).toEqual([
      {
        layer: "profile",
        kind: "+",
        module: "parity",
        file: "settings.json",
        what: "editor.fontSize: 15",
      },
    ]);
    // Base is left as the repo holds it: other machines don't receive it.
    expect(lines.some((line) => line.layer === "base")).toBe(false);
  });

  test("a narrowed new key leaves base without it", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"alpha":0}' },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"alpha":1,"bravo":2}')]);

    const moved = applyMove(plan, snapshot, 2, "profile");

    expect(moved.ok).toBe(true);
    if (!moved.ok) {
      return;
    }
    expect(
      changeLines(moved.value, snapshot).map((line) => [line.layer, line.what]),
    ).toEqual([
      ["base", "alpha: 0 -> 1"],
      ["profile", "bravo: 2"],
    ]);
  });

  test("a removed setting can't move", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"alpha":0}' },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_JSON, "{}")]);

    expect(applyMove(plan, snapshot, 1, "profile").ok).toBe(false);
  });

  test("moves a profile key to base and removes it from the profile", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: {
        [BASE_JSON]: '{"editor.tabSize":2}',
        [PROFILE_JSON]: '{"editor.fontSize":14}',
      },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(PROFILE_JSON, '{"editor.fontSize":15}')]);

    const moved = applyMove(plan, snapshot, 1, "base");

    expect(moved.ok).toBe(true);
    if (!moved.ok) {
      return;
    }
    const lines = changeLines(moved.value, snapshot);
    expect(lines.filter((line) => line.layer === "profile")).toEqual([
      {
        layer: "profile",
        kind: "-",
        module: "parity",
        file: "settings.json",
        what: "editor.fontSize: 14",
      },
    ]);
    expect(lines.some((line) => line.layer === "base")).toBe(true);
  });

  test("moves a whole file from base to the machine layer", () => {
    const snapshot = snapshotOf({
      config: configOf([BASHRC_ENTRY]),
      repo: { [BASE_BASHRC]: "one\n" },
      machine: MACHINE_NAME,
    });
    const plan = planOf([writeRepo(BASE_BASHRC, "two\n")]);

    const moved = applyMove(plan, snapshot, 1, "machine");

    expect(moved.ok).toBe(true);
    if (!moved.ok) {
      return;
    }
    // Base stays as the repo holds it, so other machines keep the old file.
    expect(changeLines(moved.value, snapshot)).toEqual([
      {
        layer: "machine",
        kind: "+",
        module: "shell",
        file: "bashrc",
        what: "new file, 1 line(s)",
      },
    ]);
  });

  test("an out-of-range line is an error", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"alpha":0}' },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"alpha":1}')]);

    expect(applyMove(plan, snapshot, 0, "profile").ok).toBe(false);
    expect(applyMove(plan, snapshot, 2, "profile").ok).toBe(false);
  });

  test("a layer the entry has no slot for is an error", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"alpha":0}' },
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"alpha":1}')]);

    expect(applyMove(plan, snapshot, 1, "profile").ok).toBe(false);
  });

  test("the same layer leaves the plan as it is", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"alpha":0}' },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"alpha":1}')]);

    const moved = applyMove(plan, snapshot, 1, "base");

    expect(moved.ok).toBe(true);
    if (!moved.ok) {
      return;
    }
    expect(moved.value).toBe(plan);
  });

  test("a rewrite of a slot the plan already writes keeps its line", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: {
        [BASE_JSON]: '{"seed":0}',
        [PROFILE_JSON]: '{"alpha":1}',
      },
      profile: PROFILE,
    });
    const lines = [
      formatLine("MODIFIED", BASE_JSON),
      formatLine("MODIFIED", PROFILE_JSON),
    ];
    const plan = planWithLines(lines, [
      { line: 0, actions: [writeRepo(BASE_JSON, '{"seed":1}')] },
      {
        line: 1,
        actions: [writeRepo(PROFILE_JSON, '{"alpha":1,"bravo":2,"charlie":3}')],
      },
    ]);

    // Change 2 is bravo, added by the profile write; widen it to base.
    const moved = applyMove(plan, snapshot, 2, "base");

    expect(moved.ok).toBe(true);
    if (!moved.ok) {
      return;
    }
    expect(moved.value.lines).toEqual(lines);
    expect(moved.value.steps.map((step) => step.line)).toEqual([0, 1]);
    expectStepsOnTheirLines(moved.value);
  });

  test("a whole-file move that empties a planned slot turns its line into REMOVED in place", () => {
    const snapshot = snapshotOf({
      config: configOf([BASHRC_ENTRY]),
      repo: { [PROFILE_BASHRC]: "one\n" },
      profile: PROFILE,
    });
    const plan = planWithLines(
      [formatLine("MODIFIED", PROFILE_BASHRC)],
      [{ line: 0, actions: [writeRepo(PROFILE_BASHRC, "two\n")] }],
    );

    const moved = applyMove(plan, snapshot, 1, "base");

    expect(moved.ok).toBe(true);
    if (!moved.ok) {
      return;
    }
    expect(moved.value.lines).toEqual([
      formatLine("REMOVED", PROFILE_BASHRC),
      formatLine("ADDED", BASE_BASHRC),
    ]);
    expect(moved.value.steps.map((step) => step.line)).toEqual([0, 1]);
    expectStepsOnTheirLines(moved.value);
  });

  test("a move that puts the repo's bytes back drops its line and later lines shift up", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY, BASHRC_ENTRY]),
      repo: {
        [BASE_BASHRC]: "one\n",
        [BASE_JSON]: '{"alpha":0}',
      },
      profile: PROFILE,
      machine: MACHINE_NAME,
    });
    const lines = [
      formatLine("MODIFIED", BASE_BASHRC),
      formatLine("MODIFIED", BASE_JSON),
    ];
    const plan = planWithLines(lines, [
      { line: 0, actions: [writeRepo(BASE_BASHRC, "two\n")] },
      { line: 1, actions: [writeRepo(BASE_JSON, '{"alpha":1}')] },
    ]);

    const moved = applyMove(plan, snapshot, 1, "machine");

    expect(moved.ok).toBe(true);
    if (!moved.ok) {
      return;
    }
    // The second line shifts up; the machine file the move creates goes last.
    expect(moved.value.lines).toEqual([
      formatLine("MODIFIED", BASE_JSON),
      formatLine("ADDED", MACHINE_BASHRC),
    ]);
    expect(moved.value.steps.map((step) => step.line)).toEqual([0, 1]);
    expectStepsOnTheirLines(moved.value);
  });

  test("a new layer file's line goes before the orphan report", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: {
        [BASE_JSON]: '{"seed":0}',
        [PROFILE_JSON]: '{"alpha":1}',
      },
      profile: PROFILE,
    });
    const lines = [
      formatLine("MODIFIED", PROFILE_JSON),
      formatLine("ORPHAN", ORPHAN_PATH, ORPHAN_NOTE),
    ];
    const plan = planWithLines(lines, [
      {
        line: 0,
        actions: [writeRepo(PROFILE_JSON, '{"alpha":1,"bravo":2,"charlie":3}')],
      },
    ]);

    // Change 1 is bravo, added by the profile write; widen it to base.
    const moved = applyMove(plan, snapshot, 1, "base");

    expect(moved.ok).toBe(true);
    if (!moved.ok) {
      return;
    }
    expect(moved.value.lines).toEqual([
      formatLine("MODIFIED", PROFILE_JSON),
      formatLine("MODIFIED", BASE_JSON),
      formatLine("ORPHAN", ORPHAN_PATH, ORPHAN_NOTE),
    ]);
    expect(moved.value.steps.map((step) => step.line)).toEqual([0, 1]);
    expectStepsOnTheirLines(moved.value);
  });

  test("a new layer file's line goes before the orphan report with no entry step left", () => {
    const snapshot = snapshotOf({
      config: configOf([BASHRC_ENTRY]),
      repo: { [BASE_BASHRC]: "one\n" },
      profile: PROFILE,
      machine: MACHINE_NAME,
    });
    const lines = [
      formatLine("MODIFIED", BASE_BASHRC),
      formatLine("ORPHAN", ORPHAN_PATH, ORPHAN_NOTE),
    ];
    const plan = planWithLines(lines, [
      { line: 0, actions: [writeRepo(BASE_BASHRC, "two\n")] },
    ]);

    const moved = applyMove(plan, snapshot, 1, "machine");

    expect(moved.ok).toBe(true);
    if (!moved.ok) {
      return;
    }
    expect(moved.value.lines).toEqual([
      formatLine("ADDED", MACHINE_BASHRC),
      formatLine("ORPHAN", ORPHAN_PATH, ORPHAN_NOTE),
    ]);
    expect(moved.value.steps.map((step) => step.line)).toEqual([0]);
    expectStepsOnTheirLines(moved.value);
  });

  test("should move a changed base gitconfig key to the profile and leave base as the repo holds it", () => {
    const snapshot = snapshotOf({
      config: configOf([GITCONFIG_ENTRY]),
      repo: { [BASE_GITCONFIG]: ALIAS_STATUS },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_GITCONFIG, ALIAS_STATUS_SB)]);

    const moved = applyMove(plan, snapshot, 1, "profile");

    expect(moved.ok && writtenPaths(moved.value)).toEqual([PROFILE_GITCONFIG]);
    expect(
      moved.ok ? writtenText(moved.value, PROFILE_GITCONFIG) : undefined,
    ).toBe("[alias]\n\tst = status -sb\n");
  });

  test("should move a changed OS gitconfig key to base and take it out of the OS layer", () => {
    const snapshot = snapshotOf({
      config: configOf([GITCONFIG_ENTRY]),
      repo: {
        [BASE_GITCONFIG]: "[user]\n\tname = A\n",
        [OS_GITCONFIG]: "[core]\n\teditor = vim\n[alias]\n\tco = checkout\n",
      },
      profile: PROFILE,
    });
    const plan = planOf([
      writeRepo(
        OS_GITCONFIG,
        "[core]\n\teditor = vim\n[alias]\n\tco = switch\n",
      ),
    ]);

    const moved = applyMove(plan, snapshot, 1, "base");

    expect(
      moved.ok
        ? [
            writtenText(moved.value, BASE_GITCONFIG),
            writtenText(moved.value, OS_GITCONFIG),
          ]
        : [],
    ).toEqual([
      "[user]\n\tname = A\n[alias]\n\tco = switch\n",
      "[core]\n\teditor = vim\n",
    ]);
  });
});

/** The repo paths a plan writes. */
/** The actions of the step labelled `label`, as `<kind> <path>`. */
function actionKinds(plan: RunPlan, label: string): readonly string[] {
  return plan.steps
    .filter((step) => step.label === label)
    .flatMap((step) =>
      step.actions.map((item) =>
        "path" in item.action
          ? `${item.action.kind} ${item.action.path}`
          : item.action.kind,
      ),
    );
}

function writtenPaths(plan: RunPlan): readonly string[] {
  return plan.steps.flatMap((step) =>
    step.actions.flatMap((item) =>
      item.action.kind === "writeRepo" ? [item.action.path] : [],
    ),
  );
}

/** The bytes a plan writes to `path`, as text. */
function writtenText(plan: RunPlan, path: string): string | undefined {
  for (const step of plan.steps) {
    for (const item of step.actions) {
      if (item.action.kind === "writeRepo" && item.action.path === path) {
        return DECODER.decode(item.action.bytes);
      }
    }
  }
  return undefined;
}

const JSON_SNAPSHOT_REPO = '{"a":1,"b":1,"c":[1]}';

describe("keepInProfile", () => {
  test("should keep a changed gitconfig key in the profile and undo a removal when the base holds both", () => {
    // Arrange
    const snapshot = snapshotOf({
      config: configOf([GITCONFIG_ENTRY]),
      repo: { [BASE_GITCONFIG]: ALIAS_STATUS },
      profile: PROFILE,
    });
    const plan = planOf([
      writeRepo(BASE_GITCONFIG, "[alias]\n\tst = status -sb\n"),
    ]);

    // Act
    const kept = keepInProfile(plan, snapshot, BASE_GITCONFIG);

    // Assert
    expect(kept.ok).toBe(true);
    if (!kept.ok) {
      return;
    }
    expect([kept.value.kept, kept.value.added]).toEqual([1, 1]);
    expect(writtenPaths(kept.value.plan)).toEqual([PROFILE_GITCONFIG]);
    expect(writtenText(kept.value.plan, PROFILE_GITCONFIG)).toBe(
      "[alias]\n\tst = status -sb\n",
    );
  });

  test("should keep a changed base key in the profile and leave the base as the repo holds it", () => {
    // Arrange
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: JSON_SNAPSHOT_REPO },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"a":2,"b":1,"c":[1]}')]);

    // Act
    const kept = keepInProfile(plan, snapshot, BASE_JSON);

    // Assert
    expect(kept.ok).toBe(true);
    if (!kept.ok) {
      return;
    }
    expect([kept.value.kept, kept.value.added]).toEqual([1, 0]);
    expect(writtenPaths(kept.value.plan)).toEqual([PROFILE_JSON]);
    expect(writtenText(kept.value.plan, PROFILE_JSON)).toBe('{\n  "a": 2\n}\n');
  });

  test("should create the profile layer's folder before writing a new layer file", () => {
    // Arrange
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: JSON_SNAPSHOT_REPO },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"a":2,"b":1,"c":[1]}')]);

    // Act
    const kept = keepInProfile(plan, snapshot, BASE_JSON);

    // Assert
    expect(kept.ok).toBe(true);
    if (!kept.ok) {
      return;
    }
    expect(actionKinds(kept.value.plan, PROFILE_JSON)).toEqual([
      `mkdir ${PROFILE_JSON_FOLDER}`,
      `writeRepo ${PROFILE_JSON}`,
    ]);
  });

  test("should keep a new key in the profile", () => {
    // Arrange
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: JSON_SNAPSHOT_REPO },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"a":1,"b":1,"c":[1],"d":1}')]);

    // Act
    const kept = keepInProfile(plan, snapshot, BASE_JSON);

    // Assert
    expect(kept.ok).toBe(true);
    if (!kept.ok) {
      return;
    }
    expect([kept.value.kept, kept.value.added]).toEqual([1, 0]);
    expect(writtenPaths(kept.value.plan)).toEqual([PROFILE_JSON]);
    expect(writtenText(kept.value.plan, PROFILE_JSON)).toBe('{\n  "d": 1\n}\n');
  });

  test("should keep a new array item in the profile", () => {
    // Arrange
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: JSON_SNAPSHOT_REPO },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"a":1,"b":1,"c":[1,2]}')]);

    // Act
    const kept = keepInProfile(plan, snapshot, BASE_JSON);

    // Assert
    expect(kept.ok).toBe(true);
    if (!kept.ok) {
      return;
    }
    expect([kept.value.kept, kept.value.added]).toEqual([1, 0]);
    expect(writtenPaths(kept.value.plan)).toEqual([PROFILE_JSON]);
    expect(
      changeLines(kept.value.plan, snapshot).map((line) => [
        line.layer,
        line.what,
      ]),
    ).toEqual([["profile", "c[]: 2"]]);
  });

  test("should remove no base key the local file lacks and count it as added", () => {
    // Arrange
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: JSON_SNAPSHOT_REPO },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"a":1,"c":[1]}')]);

    // Act
    const kept = keepInProfile(plan, snapshot, BASE_JSON);

    // Assert
    expect(kept.ok).toBe(true);
    if (!kept.ok) {
      return;
    }
    expect([kept.value.kept, kept.value.added]).toEqual([0, 1]);
    expect(writtenPaths(kept.value.plan)).toEqual([]);
  });

  test("should remove no base array item the local file lacks and count it as added", () => {
    // Arrange
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"c":[1,3]}' },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"c":[1]}')]);

    // Act
    const kept = keepInProfile(plan, snapshot, BASE_JSON);

    // Assert
    expect(kept.ok).toBe(true);
    if (!kept.ok) {
      return;
    }
    expect([kept.value.kept, kept.value.added]).toEqual([0, 1]);
    expect(writtenPaths(kept.value.plan)).toEqual([]);
  });

  test("should put a base array item the local file lacks back in its place, writing no base", () => {
    // Arrange
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"c":[1,2,3]}' },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"c":[1,3]}')]);

    // Act
    const kept = keepInProfile(plan, snapshot, BASE_JSON);

    // Assert
    expect(kept.ok).toBe(true);
    if (!kept.ok) {
      return;
    }
    expect([kept.value.kept, kept.value.added]).toEqual([0, 1]);
    expect(writtenPaths(kept.value.plan)).toEqual([]);
  });

  test("should keep a new item in the profile and restore a lacking middle item in the base", () => {
    // Arrange
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"c":[1,2,3]}' },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"c":[1,3,4]}')]);

    // Act
    const kept = keepInProfile(plan, snapshot, BASE_JSON);

    // Assert
    expect(kept.ok).toBe(true);
    if (!kept.ok) {
      return;
    }
    expect([kept.value.kept, kept.value.added]).toEqual([1, 1]);
    expect(writtenPaths(kept.value.plan)).toEqual([PROFILE_JSON]);
  });

  test("should make the local whole file the profile's copy and leave the base", () => {
    // Arrange
    const snapshot = snapshotOf({
      config: configOf([BASHRC_ENTRY]),
      repo: { [BASE_BASHRC]: "one\n" },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_BASHRC, "two\n")]);

    // Act
    const kept = keepInProfile(plan, snapshot, BASE_BASHRC);

    // Assert
    expect(kept.ok).toBe(true);
    if (!kept.ok) {
      return;
    }
    expect([kept.value.kept, kept.value.added]).toEqual([1, 0]);
    expect(writtenPaths(kept.value.plan)).toEqual([PROFILE_BASHRC]);
    expect(writtenText(kept.value.plan, PROFILE_BASHRC)).toBe("two\n");
  });

  test("should leave the plan as it is when the file has no changes", () => {
    // Arrange
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: JSON_SNAPSHOT_REPO },
      profile: PROFILE,
    });
    const plan = planOf();

    // Act
    const kept = keepInProfile(plan, snapshot, BASE_JSON);

    // Assert
    expect(kept.ok).toBe(true);
    if (!kept.ok) {
      return;
    }
    expect([kept.value.kept, kept.value.added]).toEqual([0, 0]);
    expect(kept.value.plan).toBe(plan);
  });
});

const OS_BASHRC = "dotfiles/linux/shell/bashrc";

const PERSONAL_NAME = "personal";

function recordFor(profile: string): MachineRecord {
  return {
    name: MACHINE_NAME,
    profile,
    os: "linux",
    hostname: MACHINE_NAME,
    domain: null,
    claude: "none",
    pullOnly: false,
    modules: { add: [], remove: [] },
    values: {},
    replaced: [],
    retired: false,
  };
}

function withRecord(snapshot: Snapshot, profile: string): Snapshot {
  return { ...snapshot, record: recordFor(profile) };
}

const BASE_FONT_SIZE_14 = '{"editor.fontSize":14}';
const BASE_FONT_SIZE_15 = '{"editor.fontSize":15}';

describe("narrowToProfile", () => {
  test("should move a changed base key to the profile when the profile is a work one", () => {
    // Arrange
    const snapshot = withRecord(
      snapshotOf({
        config: configOf([JSON_ENTRY]),
        repo: { [BASE_JSON]: BASE_FONT_SIZE_14 },
        profile: PROFILE,
      }),
      PROFILE_NAME,
    );
    const plan = planOf([writeRepo(BASE_JSON, BASE_FONT_SIZE_15)]);

    // Act
    const narrowed = narrowToProfile(plan, snapshot);

    // Assert
    expect(narrowed.ok && narrowed.value.moved).toBe(1);
    const layers = narrowed.ok
      ? changeLines(narrowed.value.plan, snapshot).map((line) => line.layer)
      : [];
    expect(layers).toEqual(["profile"]);
  });

  test("should move a changed OS whole file to a profile copy when the profile is a work one", () => {
    // Arrange
    const snapshot = withRecord(
      snapshotOf({
        config: configOf([BASHRC_ENTRY]),
        repo: { [BASE_BASHRC]: "base\n", [OS_BASHRC]: "old\n" },
        profile: PROFILE,
      }),
      PROFILE_NAME,
    );
    const plan = planOf([writeRepo(OS_BASHRC, "new\n")]);

    // Act
    const narrowed = narrowToProfile(plan, snapshot);

    // Assert
    expect(narrowed.ok && narrowed.value.moved).toBe(1);
    const written = narrowed.ok
      ? narrowed.value.plan.steps
          .flatMap((step) => step.actions)
          .map(({ action }) => action)
          .filter(
            (action): action is WriteRepoAction => action.kind === "writeRepo",
          )
          .map((action) => action.path)
      : [];
    expect(written).toEqual([PROFILE_BASHRC]);
  });

  test("should leave a removal in its layer when the profile is a work one", () => {
    // Arrange
    const snapshot = withRecord(
      snapshotOf({
        config: configOf([JSON_ENTRY]),
        repo: { [BASE_JSON]: '{"alpha":0,"bravo":1}' },
        profile: PROFILE,
      }),
      PROFILE_NAME,
    );
    const plan = planOf([writeRepo(BASE_JSON, '{"alpha":0}')]);

    // Act
    const narrowed = narrowToProfile(plan, snapshot);

    // Assert
    expect(narrowed).toEqual({ ok: true, value: { plan, moved: 0 } });
  });

  test("should leave the plan as it is when the profile is personal", () => {
    // Arrange
    const snapshot = withRecord(
      snapshotOf({
        config: configOf([JSON_ENTRY]),
        repo: { [BASE_JSON]: BASE_FONT_SIZE_14 },
      }),
      PERSONAL_NAME,
    );
    const plan = planOf([writeRepo(BASE_JSON, BASE_FONT_SIZE_15)]);

    // Act
    const narrowed = narrowToProfile(plan, snapshot);

    // Assert
    expect(narrowed).toEqual({ ok: true, value: { plan, moved: 0 } });
  });

  test("should leave the plan as it is when the machine has no record", () => {
    // Arrange
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: BASE_FONT_SIZE_14 },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(BASE_JSON, BASE_FONT_SIZE_15)]);

    // Act
    const narrowed = narrowToProfile(plan, snapshot);

    // Assert
    expect(narrowed).toEqual({ ok: true, value: { plan, moved: 0 } });
  });

  test("should move a changed base gitconfig key to the profile and count it when the profile is a work one", () => {
    // Arrange
    const snapshot = withRecord(
      snapshotOf({
        config: configOf([GITCONFIG_ENTRY]),
        repo: { [BASE_GITCONFIG]: ALIAS_STATUS },
        profile: PROFILE,
      }),
      PROFILE_NAME,
    );
    const plan = planOf([writeRepo(BASE_GITCONFIG, ALIAS_STATUS_SB)]);

    // Act
    const narrowed = narrowToProfile(plan, snapshot);

    // Assert
    expect(narrowed.ok && narrowed.value.moved).toBe(1);
    expect(narrowed.ok && writtenPaths(narrowed.value.plan)).toEqual([
      PROFILE_GITCONFIG,
    ]);
  });

  test("should leave a gitconfig removal in its layer when the profile is a work one", () => {
    // Arrange
    const snapshot = withRecord(
      snapshotOf({
        config: configOf([GITCONFIG_ENTRY]),
        repo: { [BASE_GITCONFIG]: ALIAS_STATUS },
        profile: PROFILE,
      }),
      PROFILE_NAME,
    );
    const plan = planOf([writeRepo(BASE_GITCONFIG, "[user]\n\tname = A\n")]);

    // Act
    const narrowed = narrowToProfile(plan, snapshot);

    // Assert
    expect(narrowed).toEqual({ ok: true, value: { plan, moved: 0 } });
  });
});

describe("sharedRemovals", () => {
  function removalSnapshot(profile: string, reach: Reach = "profile"): Snapshot {
    return withRecord(
      snapshotOf({
        config: configOf([JSON_ENTRY]),
        repo: { [BASE_JSON]: '{"alpha":0,"bravo":1}' },
        profile: { ...PROFILE, name: profile, reach },
      }),
      profile,
    );
  }

  test("should name a base key removal when the profile is a work one", () => {
    // Arrange
    const snapshot = removalSnapshot(PROFILE_NAME);
    const plan = planOf([writeRepo(BASE_JSON, '{"alpha":0}')]);

    // Act
    const removals = sharedRemovals(plan, snapshot);

    // Assert
    expect(
      removals.map(({ at, layer, path }) => ({ at, layer, path })),
    ).toEqual([{ at: 0, layer: "base", path: "bravo" }]);
  });

  test("should name a gitconfig key removal from the OS layer when the profile is a work one", () => {
    // Arrange
    const snapshot = withRecord(
      snapshotOf({
        config: configOf([GITCONFIG_ENTRY]),
        repo: { [OS_GITCONFIG]: HELPER_OS },
        profile: PROFILE,
      }),
      PROFILE_NAME,
    );
    const plan = planOf([writeRepo(OS_GITCONFIG, HELPER_GONE)]);

    // Act
    const removals = sharedRemovals(plan, snapshot);

    // Assert
    expect(
      removals.map(({ at, layer, path }) => ({ at, layer, path })),
    ).toEqual([
      { at: 0, layer: "os", path: 'credential "https://github.com".helper' },
    ]);
  });

  test("should name nothing when the change only edits a key", () => {
    // Arrange
    const snapshot = removalSnapshot(PROFILE_NAME);
    const plan = planOf([writeRepo(BASE_JSON, '{"alpha":5,"bravo":1}')]);

    // Act
    const removals = sharedRemovals(plan, snapshot);

    // Assert
    expect(removals).toEqual([]);
  });

  test("should name nothing when the profile's reach is all", () => {
    // Arrange
    const snapshot = removalSnapshot(PERSONAL_NAME, "all");
    const plan = planOf([writeRepo(BASE_JSON, '{"alpha":0}')]);

    // Act
    const removals = sharedRemovals(plan, snapshot);

    // Assert
    expect(removals).toEqual([]);
  });
});

describe("keepSharedRemovals", () => {
  function keepSnapshot(
    repo: Readonly<Record<string, string>>,
    entry: ConfigV2Entry = JSON_ENTRY,
  ): Snapshot {
    return withRecord(
      snapshotOf({ config: configOf([entry]), repo, profile: PROFILE }),
      PROFILE_NAME,
    );
  }

  function keepAll(plan: RunPlan, snapshot: Snapshot): RunPlan {
    const ids = new Set(
      sharedRemovals(plan, snapshot).map((removal) => sharedRemovalId(removal)),
    );
    const kept = keepSharedRemovals(plan, snapshot, [], ids);
    if (!kept.ok) {
      throw new Error(`expected a plan, got ${kept.error}`);
    }
    return kept.value;
  }

  function written(plan: RunPlan, path: string): string | undefined {
    const planned = plannedBytes(plan, path);
    return planned === undefined
      ? undefined
      : new TextDecoder().decode(planned);
  }

  test("should leave the base as it was and mark the key in the profile", () => {
    // Arrange
    const snapshot = keepSnapshot({ [BASE_JSON]: '{"alpha":0,"bravo":1}' });
    const plan = planOf([writeRepo(BASE_JSON, '{"alpha":0}')]);

    // Act
    const kept = keepAll(plan, snapshot);

    // Assert
    expect(written(kept, BASE_JSON)).toBeUndefined();
    expect(written(kept, PROFILE_JSON)).toBe(
      '{\n  "mksync:remove": [\n    {\n      "key": [\n        "bravo"\n      ]\n    }\n  ]\n}\n',
    );
    expect(kept.lines).toContain(formatLine("ADDED", PROFILE_JSON));
  });

  test("should keep the base's other changes", () => {
    // Arrange
    const snapshot = keepSnapshot({ [BASE_JSON]: '{"alpha":0,"bravo":1}' });
    const plan = planOf([writeRepo(BASE_JSON, '{"alpha":5}')]);

    // Act
    const kept = keepAll(plan, snapshot);

    // Assert
    expect(written(kept, BASE_JSON)).toBe(
      '{\n  "alpha": 5,\n  "bravo": 1\n}\n',
    );
  });

  test("should put an array item back at its place and mark the item", () => {
    // Arrange
    const snapshot = keepSnapshot({
      [BASE_JSON]: '{"list":["x","y","z"]}',
      [PROFILE_JSON]: '{"p":1}',
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"list":["x","z"]}')]);

    // Act
    const kept = keepAll(plan, snapshot);

    // Assert
    expect(written(kept, BASE_JSON)).toBeUndefined();
    expect(written(kept, PROFILE_JSON)).toBe(
      '{\n  "p": 1,\n  "mksync:remove": [\n    {\n      "key": [\n        "list"\n      ],\n      "item": "y"\n    }\n  ]\n}\n',
    );
    expect(kept.lines).toContain(formatLine("MODIFIED", PROFILE_JSON));
  });

  test("should leave a gitconfig layer as it was and mark the key in the profile", () => {
    // Arrange
    const snapshot = keepSnapshot(
      { [OS_GITCONFIG]: HELPER_OS },
      GITCONFIG_ENTRY,
    );
    const plan = planOf([writeRepo(OS_GITCONFIG, HELPER_GONE)]);

    // Act
    const kept = keepAll(plan, snapshot);

    // Assert
    expect(written(kept, OS_GITCONFIG)).toBeUndefined();
    expect(written(kept, PROFILE_GITCONFIG)).toBe(
      '[credential "https://github.com"]\n\t#mksync:remove helper\n',
    );
    expect(kept.lines).toContain(formatLine("ADDED", PROFILE_GITCONFIG));
  });

  test("should keep a gitconfig layer's other changes and add to the profile's section", () => {
    // Arrange
    const snapshot = keepSnapshot(
      {
        [OS_GITCONFIG]: HELPER_OS,
        [PROFILE_GITCONFIG]:
          '[credential "https://github.com"]\n\tusername = w\n',
      },
      GITCONFIG_ENTRY,
    );
    const plan = planOf([
      writeRepo(
        OS_GITCONFIG,
        '[credential "https://github.com"]\n[core]\n\teditor = code\n',
      ),
    ]);

    // Act
    const kept = keepAll(plan, snapshot);

    // Assert
    expect(written(kept, OS_GITCONFIG)).toBe(
      '[credential "https://github.com"]\n\thelper = manager\n[core]\n\teditor = code\n',
    );
    expect(written(kept, PROFILE_GITCONFIG)).toBe(
      '[credential "https://github.com"]\n\tusername = w\n\t#mksync:remove helper\n',
    );
    expect(kept.lines).toContain(formatLine("MODIFIED", PROFILE_GITCONFIG));
  });

  test("should refuse a whole file, which has no marker", () => {
    // Arrange
    const snapshot = keepSnapshot(
      { [BASE_BASHRC]: "alias ll='ls -l'\n" },
      BASHRC_ENTRY,
    );
    const plan = planOf([{ kind: "removeRepo", path: BASE_BASHRC }]);
    const ids = new Set(
      sharedRemovals(plan, snapshot).map((removal) => sharedRemovalId(removal)),
    );

    // Act
    const kept = keepSharedRemovals(plan, snapshot, [], ids);

    // Assert
    expect(ids.size).toBe(1);
    expect(kept.ok).toBe(false);
  });

  test("should leave the plan alone when no id is named", () => {
    // Arrange
    const snapshot = keepSnapshot({ [BASE_JSON]: '{"alpha":0,"bravo":1}' });
    const plan = planOf([writeRepo(BASE_JSON, '{"alpha":0}')]);

    // Act
    const kept = keepSharedRemovals(plan, snapshot, [], new Set());

    // Assert
    expect(kept).toEqual({ ok: true, value: plan });
  });
});
