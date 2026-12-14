import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { RunCommand } from "../cli/parse.ts";
import type { ConfigV2, ConfigV2Entry } from "../core/config/types.ts";
import type { MachineRecord } from "../core/machine/record.ts";
import type { RepoFiles, Snapshot } from "../core/plan/types.ts";
import { readSnapshot } from "./fs.ts";
import type { StoreLocation } from "./store.ts";
import {
  buildSnapshot,
  findRepoRoot,
  loadConfig,
  loadLayers,
  previewWorkingTree,
  V1_CONFIG,
  V2_CONFIG,
} from "./snapshot.ts";
import type { Layers } from "./snapshot.ts";

const V1_TEXT = '{"files":[]}\n';

const V2_TEXT =
  '{"schemaVersion":2,"modules":{"base":{"description":"Base"}},"entries":[]}\n';

const V2_NEWER_TEXT =
  '{"schemaVersion":3,"modules":{"base":{"description":"Base"}},"entries":[]}\n';

/** An old v1 config, as a clone from before the cut-over still holds it. */
const OLD_CONFIG_TEXT =
  '{"version":1,"entries":[{"repoPath":"dotfiles/linux/parity/a.conf","localPath":"~/.config/parity/a.conf","platform":"linux"}]}\n';

const REPO_FILE = "dotfiles/common/parity/a.conf";

const CONFIG_BYTES = Uint8Array.from([0x7b, 0x7d, 0x0a]);

const PROFILE_NAME = "work-1";

const MACHINE_NAME = "wk1-laptop";

const BAD_PROFILE_NAME = "Work 1";

const PROFILE_TEXT = '{"modules":["base"]}\n';

/** The record a first backup leaves in local state once its files are in the clone. */
const POINTER_TEXT = `{"name":"${MACHINE_NAME}","home":"repo"}\n`;

const PROFILE_LAYER_FILE = `profiles/${PROFILE_NAME}/parity/settings.json`;

const MACHINE_LAYER_FILE = `machines/${MACHINE_NAME}/parity/settings.json`;

const LAYER_BYTES = '{"a":3}\n';

/** The dconf folder a Linux snapshot dumps. */
const DCONF_FOLDER = "/org/gnome/parity/";

/** A dconf entry on Linux, so `buildSnapshot` dumps and looks the home up. */
const DCONF_ENTRY: ConfigV2Entry = {
  file: "parity/dconf.ini",
  module: "base",
  merge: "dconf",
  dconfPath: DCONF_FOLDER,
  os: ["linux"],
};

/** A `$USER` the uid lookup must not use. */
const OTHER_USER = "someone-else";

const PASSWD_LINE = "tester:x:1000:1000:tester:/home/tester:/bin/sh";

const LOGIN_HOME = "/home/tester";

/** `sh` lives here; the stub folder is the only other PATH entry. */
const SYSTEM_PATH = "/usr/bin:/bin";

const tempFolders: string[] = [];

function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "mksync-snapshot-"));
  tempFolders.push(folder);
  return folder;
}

function writeFixture(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Write an executable `#!/bin/sh` stub named `name` into `bin`. */
function writeStub(bin: string, name: string, script: string): void {
  const path = join(bin, name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
}

afterEach(() => {
  while (tempFolders.length > 0) {
    const folder = tempFolders.pop();
    if (folder !== undefined) {
      rmSync(folder, { recursive: true, force: true });
    }
  }
});

function expectBytes(
  actual: Uint8Array | undefined,
  expected: Uint8Array,
): void {
  expect(Array.from(actual ?? new Uint8Array())).toEqual(Array.from(expected));
}

function textOfBytes(bytes: Uint8Array | undefined): string {
  return new TextDecoder().decode(bytes ?? new Uint8Array());
}

describe("findRepoRoot", () => {
  test("should find the folder holding sync-config.json from a nested subfolder", () => {
    // Arrange
    const root = tempFolder();
    writeFixture(join(root, V1_CONFIG), V1_TEXT);
    const nested = join(root, "a", "b");
    mkdirSync(nested, { recursive: true });

    // Act
    const found = findRepoRoot(nested);

    // Assert
    expect(found).toBe(root);
  });

  test("should return undefined when no config sits in the folder or its parents", () => {
    // Arrange
    const root = tempFolder();
    const nested = join(root, "a", "b");
    mkdirSync(nested, { recursive: true });

    // Act
    const found = findRepoRoot(nested);

    // Assert
    expect(found).toBeUndefined();
  });
});

describe("loadConfig", () => {
  test("should prefer sync-config.v2.json when both configs exist", () => {
    // Arrange
    const root = tempFolder();
    writeFixture(join(root, V1_CONFIG), V1_TEXT);
    writeFixture(join(root, V2_CONFIG), V2_TEXT);

    // Act
    const loaded = loadConfig(root);

    // Assert
    expect(loaded).toEqual({ ok: true, value: JSON.parse(V2_TEXT) });
  });

  test("should load a v2 config stored as sync-config.json", () => {
    // Arrange
    const root = tempFolder();
    writeFixture(join(root, V1_CONFIG), V2_TEXT);

    // Act
    const loaded = loadConfig(root);

    // Assert
    expect(loaded).toEqual({ ok: true, value: JSON.parse(V2_TEXT) });
  });

  test("should refuse an old sync-config.json with no schemaVersion, exit 2", () => {
    // Arrange
    const root = tempFolder();
    writeFixture(join(root, V1_CONFIG), OLD_CONFIG_TEXT);

    // Act
    const loaded = loadConfig(root);

    // Assert
    expect(loaded).toEqual({
      ok: false,
      error: {
        message:
          "ERROR: sync-config.json: needs schemaVersion 2; this is an old config.",
        code: 2,
      },
    });
  });

  test("should report a sync-config.json that is not JSON as invalid, not as old", () => {
    // Arrange
    const root = tempFolder();
    writeFixture(join(root, V1_CONFIG), "{not json\n");

    // Act
    const loaded = loadConfig(root);

    // Assert
    expect(loaded).toEqual({
      ok: false,
      error: { message: "ERROR: sync-config.json: invalid JSON.", code: 1 },
    });
  });

  test("should stop a sync-config.json that needs a newer mksync with exit 2", () => {
    // Arrange
    const root = tempFolder();
    writeFixture(join(root, V1_CONFIG), V2_NEWER_TEXT);

    // Act
    const loaded = loadConfig(root);

    // Assert
    expect(loaded).toEqual({
      ok: false,
      error: {
        message:
          "ERROR: sync-config.json: this config needs a newer mksync: run mksync update.",
        code: 2,
      },
    });
  });

  test("should report cannot read sync-config.json when neither config exists", () => {
    // Arrange
    const root = tempFolder();

    // Act
    const loaded = loadConfig(root);

    // Assert
    expect(loaded).toEqual({
      ok: false,
      error: { message: "ERROR: cannot read sync-config.json.", code: 1 },
    });
  });
});

describe("previewWorkingTree", () => {
  test("should add sync-config.json's bytes when it is in the working tree", () => {
    // Arrange
    const root = tempFolder();
    const configPath = join(root, V1_CONFIG);
    writeFileSync(configPath, CONFIG_BYTES);
    const repoFiles: RepoFiles = new Map([
      [REPO_FILE, Uint8Array.from([0x41])],
    ]);

    // Act
    const tree = previewWorkingTree(root, repoFiles);

    // Assert
    expectBytes(tree.get(V1_CONFIG), new Uint8Array(readFileSync(configPath)));
    expectBytes(tree.get(REPO_FILE), Uint8Array.from([0x41]));
  });

  test("should leave the map unchanged when sync-config.json is absent", () => {
    // Arrange
    const root = tempFolder();
    const repoFiles: RepoFiles = new Map([
      [REPO_FILE, Uint8Array.from([0x41])],
    ]);

    // Act
    const tree = previewWorkingTree(root, repoFiles);

    // Assert
    expect(Array.from(tree.keys())).toEqual(Array.from(repoFiles.keys()));
  });
});

function baseConfig(): ConfigV2 {
  return {
    schemaVersion: 2,
    modules: { base: { description: "Base" } },
    entries: [],
  };
}

interface StateFixture {
  readonly home: string;
  readonly repo: string;
  readonly state: string;
}

/** A throwaway home, repo and state folder, never the real one. */
function stateFixture(): StateFixture {
  const root = tempFolder();
  const home = join(root, "home", "user");
  const repo = join(root, "repo");
  const state = join(root, "state");
  for (const folder of [home, repo, state]) {
    mkdirSync(folder, { recursive: true });
  }
  return { home, repo, state };
}

/** A full record in the contract's field set, redacted. */
function machineRecord(name: string, profile: string): MachineRecord {
  return {
    name,
    profile,
    os: "linux",
    hostname: name,
    domain: null,
    claude: "claude",
    pullOnly: false,
    modules: { add: [], remove: [] },
    values: {},
    replaced: [],
    retired: false,
  };
}

function recordText(name: string, profile: string): string {
  return JSON.stringify(machineRecord(name, profile));
}

/** The fixture's layers, or a failure when they cannot be loaded. */
function layersOf(fixture: StateFixture): Layers {
  const layers = loadLayers(fixture.state, fixture.repo, baseConfig());
  if (!layers.ok) {
    throw new Error(
      `the fixture's layers did not load: ${layers.error.message}`,
    );
  }
  return layers.value;
}

function snapshotOf(fixture: StateFixture, layers: Layers): Snapshot {
  return readSnapshot({
    repoRoot: fixture.repo,
    config: baseConfig(),
    os: "linux",
    home: fixture.home,
    cwd: fixture.home,
    values: {},
    env: {},
    only: [],
    location: layers.location,
    ...(layers.profile !== undefined ? { profile: layers.profile } : {}),
    ...(layers.machine !== undefined ? { machine: layers.machine } : {}),
    ...(layers.record !== undefined ? { record: layers.record } : {}),
  });
}

/** An `export` run, so `buildSnapshot` stops before the git reads. */
function exportCommand(): RunCommand {
  return {
    kind: "run",
    command: "export",
    force: false,
    preview: false,
    check: false,
    resetValues: false,
    yes: false,
    only: [],
  };
}

/** An `export` run that leaves `skip` alone, so `buildSnapshot` stops before
 * the git reads. */
function exportCommandSkipping(skip: readonly string[]): RunCommand {
  return { ...exportCommand(), skip };
}

/** The local store's paths, as `readStore` reports them. */
function stateLocation(fixture: StateFixture): StoreLocation {
  return {
    recordFile: join(fixture.state, "machine.json"),
    profilesFolder: join(fixture.state, "profiles"),
    privateFiles: true,
  };
}

/** The clone's paths, for a record rewritten as the `{"name", "home": "repo"}`
 * pointer. */
function repoLocation(fixture: StateFixture): StoreLocation {
  return {
    recordFile: join(fixture.repo, "machines", `${MACHINE_NAME}.json`),
    profilesFolder: join(fixture.repo, "profiles"),
    privateFiles: false,
  };
}

describe("loadLayers", () => {
  test("should give no layers when there is no record", () => {
    // Arrange
    const fixture = stateFixture();

    // Act
    const layers = loadLayers(fixture.state, fixture.repo, baseConfig());

    // Assert
    expect(layers).toEqual({
      ok: true,
      value: { location: stateLocation(fixture) },
    });
  });

  test("should give the record's profile, its machine name and the record", () => {
    // Arrange
    const fixture = stateFixture();
    writeFixture(
      join(fixture.state, "machine.json"),
      recordText(MACHINE_NAME, PROFILE_NAME),
    );
    writeFixture(
      join(fixture.state, "profiles", `${PROFILE_NAME}.json`),
      PROFILE_TEXT,
    );

    // Act
    const layers = loadLayers(fixture.state, fixture.repo, baseConfig());

    // Assert
    expect(layers).toEqual({
      ok: true,
      value: {
        location: stateLocation(fixture),
        profile: {
          name: PROFILE_NAME,
          modules: ["base"],
          values: {},
          destinations: {},
          reach: "profile",
          retired: false,
        },
        machine: MACHINE_NAME,
        record: machineRecord(MACHINE_NAME, PROFILE_NAME),
      },
    });
  });

  test("should report a bad record with exit code 2", () => {
    // Arrange
    const fixture = stateFixture();
    writeFixture(
      join(fixture.state, "machine.json"),
      recordText(MACHINE_NAME, BAD_PROFILE_NAME),
    );

    // Act
    const layers = loadLayers(fixture.state, fixture.repo, baseConfig());

    // Assert
    expect(layers).toEqual({
      ok: false,
      error: {
        message: `ERROR: machine record (machine.json in the state folder): profile must be lowercase letters, digits and -; this is ${BAD_PROFILE_NAME}.`,
        code: 2,
      },
    });
  });
});

describe("readSnapshot with layers", () => {
  test("should leave layer files out when no record is set", () => {
    // Arrange
    const fixture = stateFixture();
    writeFixture(join(fixture.state, PROFILE_LAYER_FILE), LAYER_BYTES);
    const layers = layersOf(fixture);

    // Act
    const snapshot = snapshotOf(fixture, layers);

    // Assert
    expect([...snapshot.repoFiles.keys()]).toEqual([]);
  });

  test("should add a record's profile layer file under profiles/<name>/", () => {
    // Arrange
    const fixture = stateFixture();
    writeFixture(
      join(fixture.state, "machine.json"),
      recordText(MACHINE_NAME, PROFILE_NAME),
    );
    writeFixture(
      join(fixture.state, "profiles", `${PROFILE_NAME}.json`),
      PROFILE_TEXT,
    );
    writeFixture(join(fixture.state, PROFILE_LAYER_FILE), LAYER_BYTES);
    const layers = layersOf(fixture);

    // Act
    const snapshot = snapshotOf(fixture, layers);

    // Assert
    expect(textOfBytes(snapshot.repoFiles.get(PROFILE_LAYER_FILE))).toBe(
      LAYER_BYTES,
    );
  });

  test.skipIf(process.platform === "win32")(
    "should add a record's machine layer file under machines/<name>/",
    () => {
      // Arrange
      const fixture = stateFixture();
      writeFixture(
        join(fixture.state, "machine.json"),
        recordText(MACHINE_NAME, PROFILE_NAME),
      );
      writeFixture(
        join(fixture.state, "profiles", `${PROFILE_NAME}.json`),
        PROFILE_TEXT,
      );
      writeFixture(join(fixture.state, MACHINE_LAYER_FILE), LAYER_BYTES);
      const layers = layersOf(fixture);

      // Act
      const snapshot = snapshotOf(fixture, layers);

      // Assert
      expect(textOfBytes(snapshot.repoFiles.get(MACHINE_LAYER_FILE))).toBe(
        LAYER_BYTES,
      );
    },
  );

  test("should carry the record into the snapshot", () => {
    // Arrange
    const fixture = stateFixture();
    writeFixture(
      join(fixture.state, "machine.json"),
      recordText(MACHINE_NAME, PROFILE_NAME),
    );
    writeFixture(
      join(fixture.state, "profiles", `${PROFILE_NAME}.json`),
      PROFILE_TEXT,
    );
    const layers = layersOf(fixture);

    // Act
    const snapshot = snapshotOf(fixture, layers);

    // Assert
    expect(snapshot.record?.name).toBe(MACHINE_NAME);
  });

  test.skipIf(process.platform === "win32")(
    "should read a pointer's layer files from the clone",
    () => {
      // Arrange
      const fixture = stateFixture();
      writeFixture(join(fixture.state, "machine.json"), POINTER_TEXT);
      writeFixture(
        join(fixture.repo, "machines", `${MACHINE_NAME}.json`),
        recordText(MACHINE_NAME, PROFILE_NAME),
      );
      writeFixture(
        join(fixture.repo, "profiles", `${PROFILE_NAME}.json`),
        PROFILE_TEXT,
      );
      writeFixture(join(fixture.repo, PROFILE_LAYER_FILE), LAYER_BYTES);
      writeFixture(join(fixture.repo, MACHINE_LAYER_FILE), LAYER_BYTES);
      const layers = layersOf(fixture);

      // Act
      const snapshot = snapshotOf(fixture, layers);

      // Assert
      expect(layers.location).toEqual(repoLocation(fixture));
      expect(textOfBytes(snapshot.repoFiles.get(PROFILE_LAYER_FILE))).toBe(
        LAYER_BYTES,
      );
      expect(textOfBytes(snapshot.repoFiles.get(MACHINE_LAYER_FILE))).toBe(
        LAYER_BYTES,
      );
    },
  );
});

describe("buildSnapshot's skip list", () => {
  test("should carry a command's skip into the snapshot", async () => {
    // Arrange
    const fixture = stateFixture();

    // Act
    const snapshot = await buildSnapshot(
      fixture.repo,
      baseConfig(),
      "linux",
      fixture.home,
      exportCommandSkipping([REPO_FILE]),
      fixture.home,
      {},
      { location: stateLocation(fixture) },
    );

    // Assert
    expect(snapshot.skip).toEqual([REPO_FILE]);
  });

  test("should leave no skip key when the command has none", async () => {
    // Arrange
    const fixture = stateFixture();

    // Act
    const snapshot = await buildSnapshot(
      fixture.repo,
      baseConfig(),
      "linux",
      fixture.home,
      exportCommand(),
      fixture.home,
      {},
      { location: stateLocation(fixture) },
    );

    // Assert
    expect("skip" in snapshot).toBe(false);
  });
});

describe("buildSnapshot's dconf login home", () => {
  test.skipIf(process.getuid === undefined)(
    "should look the login home up by uid, not $USER",
    async () => {
      // Arrange
      const fixture = stateFixture();
      const bin = tempFolder();
      const keyFile = join(tempFolder(), "key");
      writeStub(
        bin,
        "getent",
        `printf '%s\\n' "$2" > '${keyFile}'\nprintf '%s\\n' '${PASSWD_LINE}'`,
      );
      writeStub(bin, "dconf", "printf '%s\\n' '[/]'");
      const config: ConfigV2 = {
        schemaVersion: 2,
        modules: { base: { description: "Base" } },
        entries: [DCONF_ENTRY],
      };
      const env = { PATH: `${bin}:${SYSTEM_PATH}`, USER: OTHER_USER };

      // Act
      const snapshot = await buildSnapshot(
        fixture.repo,
        config,
        "linux",
        fixture.home,
        exportCommand(),
        fixture.home,
        env,
        { location: stateLocation(fixture) },
      );

      // Assert
      expect(readFileSync(keyFile, "utf8").trim()).toBe(
        String(process.getuid?.()),
      );
      expect(snapshot.loginHome).toBe(LOGIN_HOME);
    },
  );
});
