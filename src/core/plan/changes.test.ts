import { describe, expect, test } from "bun:test";
import type { Profile } from "../config/profile.ts";
import type { ConfigV2, ConfigV2Entry } from "../config/types.ts";
import {
  changeLines,
  droppedLines,
  dropsMachineChanges,
  importChangeLines,
} from "./changes.ts";
import type {
  Action,
  ChangeLine,
  LocalEntry,
  MachineChanges,
  RunPlan,
  Snapshot,
} from "./types.ts";

const HOME = "/home/user";

const PROFILE_NAME = "work-1";

const MODE = 0o644;

const BASE_JSON = "dotfiles/common/parity/settings.json";

const OS_JSON = "dotfiles/linux/parity/settings.json";

const PROFILE_JSON = `profiles/${PROFILE_NAME}/parity/settings.json`;

const LOCAL_JSON = "/home/user/.config/parity/settings.json";

const BASE_BASHRC = "dotfiles/common/shell/bashrc";

const BASE_CLAUDE = "dotfiles/common/claude/CLAUDE.md";

const PROFILE_CLAUDE = `profiles/${PROFILE_NAME}/claude/CLAUDE.md`;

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

const CLAUDE_ENTRY: ConfigV2Entry = {
  file: "claude/CLAUDE.md",
  module: "claude",
  merge: "import",
  localPath: "~/.config/claude/CLAUDE.md",
  importName: "CLAUDE.{layer}.md",
  description: "Claude notes with side files",
};

const PROFILE: Profile = {
  name: PROFILE_NAME,
  modules: ["parity", "shell", "claude"],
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
  readonly values?: Readonly<Record<string, string>>;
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
      claude: { description: "Claude notes" },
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
    values: fixture.values ?? {},
    env: {},
    only: [],
    ...(fixture.profile !== undefined ? { profile: fixture.profile } : {}),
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

function writeLocal(path: string, text: string): Action {
  return { kind: "writeLocal", path, bytes: bytes(text) };
}

function removeRepo(path: string): Action {
  return { kind: "removeRepo", path };
}

function layersOf(lines: readonly ChangeLine[]): readonly string[] {
  return lines.map((line) => line.layer);
}

describe("changeLines", () => {
  test("prints a changed, an added and a removed key", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"alpha":0,"charlie":"remove me"}' },
    });
    const plan = planOf([
      writeRepo(BASE_JSON, '{"alpha":1,"bravo":"new value"}'),
    ]);

    expect(changeLines(plan, snapshot)).toEqual([
      {
        layer: "base",
        kind: "M",
        module: "parity",
        file: "settings.json",
        what: "alpha: 0 -> 1",
      },
      {
        layer: "base",
        kind: "+",
        module: "parity",
        file: "settings.json",
        what: 'bravo: "new value"',
      },
      {
        layer: "base",
        kind: "-",
        module: "parity",
        file: "settings.json",
        what: 'charlie: "remove me"',
      },
    ]);
  });

  test("joins nested keys with a dot", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"editor":{"fontSize":14,"tabSize":2}}' },
    });
    const plan = planOf([
      writeRepo(BASE_JSON, '{"editor":{"fontSize":15,"tabSize":2}}'),
    ]);

    expect(changeLines(plan, snapshot)).toEqual([
      {
        layer: "base",
        kind: "M",
        module: "parity",
        file: "settings.json",
        what: "editor.fontSize: 14 -> 15",
      },
    ]);
  });

  test("prints a removed and an added array item with - before +", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"allow":["keep","old"]}' },
    });
    const plan = planOf([
      writeRepo(BASE_JSON, '{"allow":["keep","new"]}'),
    ]);

    expect(changeLines(plan, snapshot)).toEqual([
      {
        layer: "base",
        kind: "-",
        module: "parity",
        file: "settings.json",
        what: 'allow[]: "old"',
      },
      {
        layer: "base",
        kind: "+",
        module: "parity",
        file: "settings.json",
        what: 'allow[]: "new"',
      },
    ]);
  });

  test("prints an added array's items when another layer holds its key path", () => {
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

    expect(changeLines(plan, snapshot)).toEqual([
      {
        layer: "os",
        kind: "+",
        module: "parity",
        file: "settings.json",
        what: 'delta[]: "new item"',
      },
    ]);
  });

  test("prints a new array key no other layer holds as one line", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: "{}" },
    });
    const plan = planOf([
      writeRepo(BASE_JSON, '{"list":["one","two"]}'),
    ]);

    expect(changeLines(plan, snapshot)).toEqual([
      {
        layer: "base",
        kind: "+",
        module: "parity",
        file: "settings.json",
        what: 'list: ["one","two"]',
      },
    ]);
  });

  test("does not cut a value of exactly 60 characters", () => {
    const value = "x".repeat(58);
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: "{}" },
    });
    const plan = planOf([writeRepo(BASE_JSON, `{"key":"${value}"}`)]);

    expect(changeLines(plan, snapshot)).toEqual([
      {
        layer: "base",
        kind: "+",
        module: "parity",
        file: "settings.json",
        what: `key: "${value}"`,
      },
    ]);
  });

  test("cuts a value of 61 characters to 57 and three dots", () => {
    const value = "x".repeat(59);
    const cut = `"${"x".repeat(56)}...`;
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: "{}" },
    });
    const plan = planOf([writeRepo(BASE_JSON, `{"key":"${value}"}`)]);

    expect(changeLines(plan, snapshot)).toEqual([
      {
        layer: "base",
        kind: "+",
        module: "parity",
        file: "settings.json",
        what: `key: ${cut}`,
      },
    ]);
  });

  test("prints a sanitized value as its placeholder", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: { [BASE_JSON]: '{"email":"old@example.com"}' },
    });
    const plan = planOf([writeRepo(BASE_JSON, '{"email":"<YOUR_EMAIL>"}')]);

    expect(changeLines(plan, snapshot)).toEqual([
      {
        layer: "base",
        kind: "M",
        module: "parity",
        file: "settings.json",
        what: 'email: "old@example.com" -> "<YOUR_EMAIL>"',
      },
    ]);
  });

  test("gives base, OS and profile writes their own layer", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: {
        [BASE_JSON]: '{"baseKey":1}',
        [OS_JSON]: '{"osKey":"a"}',
        [PROFILE_JSON]: '{"profileKey":true}',
      },
      profile: PROFILE,
    });
    const plan = planOf([
      writeRepo(BASE_JSON, '{"baseKey":2}'),
      writeRepo(OS_JSON, '{"osKey":"b"}'),
      writeRepo(PROFILE_JSON, '{"profileKey":false}'),
    ]);

    expect(layersOf(changeLines(plan, snapshot))).toEqual([
      "base",
      "os",
      "profile",
    ]);
  });

  test("describes a changed whole file by its line diff", () => {
    const snapshot = snapshotOf({
      config: configOf([BASHRC_ENTRY]),
      repo: { [BASE_BASHRC]: "one\ntwo\nthree\n" },
    });
    const plan = planOf([
      writeRepo(BASE_BASHRC, "four\nfive\nsix\n"),
    ]);

    expect(changeLines(plan, snapshot)).toEqual([
      {
        layer: "base",
        kind: "M",
        module: "shell",
        file: "bashrc",
        what: "3 line(s) changed",
      },
    ]);
  });

  test("counts the removed lines when more were removed than added", () => {
    const snapshot = snapshotOf({
      config: configOf([BASHRC_ENTRY]),
      repo: { [BASE_BASHRC]: "one\ntwo\nthree\n" },
    });
    const plan = planOf([writeRepo(BASE_BASHRC, "one\n")]);

    expect(changeLines(plan, snapshot)).toEqual([
      {
        layer: "base",
        kind: "M",
        module: "shell",
        file: "bashrc",
        what: "2 line(s) changed",
      },
    ]);
  });

  test("describes a file new to its layer as a new file", () => {
    const snapshot = snapshotOf({ config: configOf([BASHRC_ENTRY]) });
    const plan = planOf([writeRepo(BASE_BASHRC, "one\ntwo\n")]);

    expect(changeLines(plan, snapshot)).toEqual([
      {
        layer: "base",
        kind: "+",
        module: "shell",
        file: "bashrc",
        what: "new file, 2 line(s)",
      },
    ]);
  });

  test("labels an import side file with its resolved importName", () => {
    const snapshot = snapshotOf({
      config: configOf([CLAUDE_ENTRY]),
      repo: {
        [BASE_CLAUDE]: "base\n",
        [PROFILE_CLAUDE]: "old\n",
      },
      profile: PROFILE,
    });
    const plan = planOf([writeRepo(PROFILE_CLAUDE, "new\n")]);

    expect(changeLines(plan, snapshot)).toEqual([
      {
        layer: "profile",
        kind: "M",
        module: "claude",
        file: "CLAUDE.work-1.md",
        what: "1 line(s) changed",
      },
    ]);
  });

  test("keeps entry order across files and sorts within one", () => {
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
    const lines = changeLines(plan, snapshot);

    expect(lines.map((line) => `${line.kind} ${line.file}`)).toEqual([
      "- settings.json",
      "+ settings.json",
      "M bashrc",
    ]);
  });

  test("leaves out an action no selected entry layer owns", () => {
    const snapshot = snapshotOf({ config: configOf([JSON_ENTRY]) });
    const plan = planOf([writeRepo("dotfiles/common/orphan/file", "text\n")]);

    expect(changeLines(plan, snapshot)).toEqual([]);
  });

  test("describes a removed dir file by its old line count", () => {
    const dirEntry: ConfigV2Entry = {
      file: "notes",
      module: "shell",
      merge: "dir",
      localPath: "~/.config/parity/notes",
      description: "Notes folder",
    };
    const snapshot = snapshotOf({
      config: configOf([dirEntry]),
      repo: { "dotfiles/common/notes/a.txt": "one\ntwo\n" },
    });
    const plan = planOf([removeRepo("dotfiles/common/notes/a.txt")]);

    expect(changeLines(plan, snapshot)).toEqual([
      {
        layer: "base",
        kind: "-",
        module: "shell",
        file: "notes/a.txt",
        what: "2 line(s) changed",
      },
    ]);
  });
});

describe("importChangeLines", () => {
  test("prints a changed sanitized key as its placeholder on both sides", () => {
    const sanitizedEntry: ConfigV2Entry = {
      file: "parity/settings.json",
      module: "parity",
      merge: "json",
      localPath: "~/.config/parity/settings.json",
      description: "Parity JSON settings with a sanitized value",
      sanitize: [
        { placeholder: "<YOUR_EMAIL>", prompt: "Email for git commits" },
      ],
    };
    const snapshot = snapshotOf({
      config: configOf([sanitizedEntry]),
      repo: { [BASE_JSON]: '{"email":"<YOUR_EMAIL>"}' },
      local: { [LOCAL_JSON]: '{"email":"old@example.com"}' },
      values: { "<YOUR_EMAIL>": "new@example.com" },
    });
    const plan = planOf([
      writeLocal(LOCAL_JSON, '{"email":"new@example.com"}'),
    ]);

    const lines = importChangeLines(plan, snapshot);

    expect(lines).toEqual([
      {
        layer: "base",
        kind: "M",
        module: "parity",
        file: "settings.json",
        what: 'email: "<YOUR_EMAIL>" -> "<YOUR_EMAIL>"',
      },
    ]);
    expect(JSON.stringify(lines)).not.toContain("new@example.com");
    expect(JSON.stringify(lines)).not.toContain("old@example.com");
  });

  test("prints a long string's email past the cut as its placeholder", () => {
    const sanitizedEntry: ConfigV2Entry = {
      file: "parity/settings.json",
      module: "parity",
      merge: "json",
      localPath: "~/.config/parity/settings.json",
      description: "Parity JSON settings with a sanitized value",
      sanitize: [
        { placeholder: "<YOUR_EMAIL>", prompt: "Email for git commits" },
      ],
    };
    const valuePrefix = "a".repeat(49);
    const oldEmail = "old.doe@example.com";
    const newEmail = "jane.doe@example.com";
    const snapshot = snapshotOf({
      config: configOf([sanitizedEntry]),
      repo: { [BASE_JSON]: `{"note":"${valuePrefix}<YOUR_EMAIL>"}` },
      local: { [LOCAL_JSON]: `{"note":"${valuePrefix}${oldEmail}"}` },
      values: { "<YOUR_EMAIL>": newEmail },
    });
    const plan = planOf([
      writeLocal(LOCAL_JSON, `{"note":"${valuePrefix}${newEmail}"}`),
    ]);

    const lines = importChangeLines(plan, snapshot);

    expect(lines).toHaveLength(1);
    expect(lines[0]?.what).toContain("<YOUR_");
    expect(lines[0]?.what).toContain("...");
    expect(lines[0]?.what).not.toContain("jane.");
    expect(lines[0]?.what).not.toContain("old.");
    expect(JSON.stringify(lines)).not.toContain(newEmail);
    expect(JSON.stringify(lines)).not.toContain(oldEmail);
  });

  test("prints an object's email past the cut as its placeholder", () => {
    const sanitizedEntry: ConfigV2Entry = {
      file: "parity/settings.json",
      module: "parity",
      merge: "json",
      localPath: "~/.config/parity/settings.json",
      description: "Parity JSON settings with a sanitized value",
      sanitize: [
        { placeholder: "<YOUR_EMAIL>", prompt: "Email for git commits" },
      ],
    };
    const name = "a long display name for the team";
    const newEmail = "jane.doe@example.com";
    const snapshot = snapshotOf({
      config: configOf([sanitizedEntry]),
      repo: {
        [BASE_JSON]: `{"profile":{"name":"${name}","email":"<YOUR_EMAIL>"}}`,
      },
      local: { [LOCAL_JSON]: '{"profile":"none"}' },
      values: { "<YOUR_EMAIL>": newEmail },
    });
    const plan = planOf([
      writeLocal(
        LOCAL_JSON,
        `{"profile":{"name":"${name}","email":"${newEmail}"}}`,
      ),
    ]);

    const lines = importChangeLines(plan, snapshot);

    expect(lines).toHaveLength(1);
    expect(lines[0]?.what).toContain("<YOUR");
    expect(lines[0]?.what).toContain("...");
    expect(lines[0]?.what).not.toContain("jane.");
    expect(JSON.stringify(lines)).not.toContain(newEmail);
  });

  test("gives a changed key the latest layer that sets it", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: {
        [BASE_JSON]: '{"baseKey":0}',
        [PROFILE_JSON]: '{"profileKey":"new"}',
      },
      local: {
        [LOCAL_JSON]: '{"baseKey":0,"profileKey":"old","gone":true}',
      },
      profile: PROFILE,
    });
    const plan = planOf([
      writeLocal(LOCAL_JSON, '{"baseKey":0,"profileKey":"new"}'),
    ]);

    expect(importChangeLines(plan, snapshot)).toEqual([
      {
        layer: "profile",
        kind: "-",
        module: "parity",
        file: "settings.json",
        what: "gone: true",
      },
      {
        layer: "profile",
        kind: "M",
        module: "parity",
        file: "settings.json",
        what: 'profileKey: "old" -> "new"',
      },
    ]);
  });

  test("gives a dropped array item the entry's latest layer", () => {
    const snapshot = snapshotOf({
      config: configOf([JSON_ENTRY]),
      repo: {
        [BASE_JSON]: '{"allow":["keep","old"]}',
        [PROFILE_JSON]: '{"other":1}',
      },
      local: {
        [LOCAL_JSON]: '{"allow":["keep","old","extra"],"other":1}',
      },
      profile: PROFILE,
    });
    const plan = planOf([
      writeLocal(LOCAL_JSON, '{"allow":["keep","old"],"other":1}'),
    ]);

    expect(importChangeLines(plan, snapshot)).toEqual([
      {
        layer: "profile",
        kind: "-",
        module: "parity",
        file: "settings.json",
        what: 'allow[]: "extra"',
      },
    ]);
  });

  test("labels an import side file with that layer's name", () => {
    const snapshot = snapshotOf({
      config: configOf([CLAUDE_ENTRY]),
      repo: {
        [BASE_CLAUDE]: "base\n",
        [PROFILE_CLAUDE]: "new\n",
      },
      local: {
        "/home/user/.config/claude/CLAUDE.md": "base\n",
        "/home/user/.config/claude/CLAUDE.work-1.md": "old\n",
      },
      profile: PROFILE,
    });
    const plan = planOf([
      writeLocal("/home/user/.config/claude/CLAUDE.work-1.md", "new\n"),
    ]);

    expect(importChangeLines(plan, snapshot)).toEqual([
      {
        layer: "profile",
        kind: "M",
        module: "claude",
        file: "CLAUDE.work-1.md",
        what: "1 line(s) changed",
      },
    ]);
  });

  test("describes a whole file new to the machine", () => {
    const snapshot = snapshotOf({
      config: configOf([BASHRC_ENTRY]),
      repo: { [BASE_BASHRC]: "one\ntwo\n" },
    });
    const plan = planOf([
      writeLocal("/home/user/.config/parity/bashrc", "one\ntwo\n"),
    ]);

    expect(importChangeLines(plan, snapshot)).toEqual([
      {
        layer: "base",
        kind: "+",
        module: "shell",
        file: "bashrc",
        what: "new file, 2 line(s)",
      },
    ]);
  });
});

describe("droppedLines", () => {
  const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

  test.each([
    { name: "a replaced line", before: "a\nb\n", after: "a\nc\n", count: 1 },
    { name: "two extra lines", before: "a\nx\ny\nb\n", after: "a\nb\n", count: 2 },
    { name: "only added lines", before: "a\n", after: "a\nb\n", count: 0 },
    { name: "the same text in CRLF", before: "a\r\nb\r\n", after: "a\nb\n", count: 0 },
    { name: "an emptied file", before: "a\nb\n", after: "", count: 2 },
  ])("should count $count line(s) for $name", ({ before, after, count }) => {
    // Act
    const dropped = droppedLines(encode(before), encode(after));

    // Assert
    expect(dropped).toBe(count);
  });
});

describe("dropsMachineChanges", () => {
  const paths = [BASE_JSON, OS_JSON];

  test.each<{
    name: string;
    changes: MachineChanges | undefined;
    drops: boolean;
  }>([
    { name: "no diff ran", changes: undefined, drops: false },
    { name: "the diff could not tell", changes: "all", drops: true },
    { name: "the diff named another layer", changes: [OS_JSON], drops: true },
    { name: "the diff named another file", changes: [BASE_BASHRC], drops: false },
    { name: "the diff named nothing", changes: [], drops: false },
  ])("should give $drops when $name", ({ changes, drops }) => {
    // Act
    const result = dropsMachineChanges(changes, paths);

    // Assert
    expect(result).toBe(drops);
  });
});
