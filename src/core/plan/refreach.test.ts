import { describe, expect, test } from "bun:test";
import type { ConfigV2, ConfigV2Entry } from "../config/types.ts";
import {
  fileReach,
  fits,
  fittingLayers,
  groupMachines,
  machinesWords,
  referenceNote,
} from "./refreach.ts";
import type { FileReach, SettingHome } from "./refreach.ts";

const HOOK = "~/.config/parity/hook.sh";
const EVERY_OS = ["windows", "linux", "macos"] as const;
const SETTINGS_HOME: SettingHome = { oses: EVERY_OS, module: "parity" };

function hookEntry(overrides: Partial<ConfigV2Entry> = {}): ConfigV2Entry {
  return {
    file: "parity/hook.sh",
    module: "parity",
    merge: "whole",
    localPath: HOOK,
    ...overrides,
  };
}

function configOf(
  entries: readonly ConfigV2Entry[],
  modules: ConfigV2["modules"] = {},
): ConfigV2 {
  return {
    schemaVersion: 2,
    modules: { parity: { description: "Parity" }, ...modules },
    entries,
  };
}

const WORKER_MODULES: ConfigV2["modules"] = {
  worker: { description: "Worker", profiles: ["personal"] },
};

describe("fileReach", () => {
  test("should give every OS and profile for an entry with no limits", () => {
    // Act
    const reach = fileReach(configOf([hookEntry()]), HOOK);

    // Assert
    expect(reach).toEqual({
      ref: HOOK,
      module: "parity",
      machines: { oses: [...EVERY_OS] },
    });
  });

  test("should take the entry's os and the module's profiles", () => {
    // Arrange
    const config = configOf(
      [hookEntry({ module: "worker", os: ["linux"] })],
      WORKER_MODULES,
    );

    // Act
    const reach = fileReach(config, HOOK);

    // Assert
    expect(reach.machines).toEqual({ oses: ["linux"], profiles: ["personal"] });
  });

  test("should keep only the OSes whose localPaths name the path", () => {
    // Arrange
    const entry: ConfigV2Entry = {
      file: "parity/hook.sh",
      module: "parity",
      merge: "whole",
      localPaths: { linux: HOOK, windows: "~/AppData/hook.sh" },
    };

    // Act
    const reach = fileReach(configOf([entry]), HOOK);

    // Assert
    expect(reach.machines).toEqual({ oses: ["linux"] });
  });

  test("should give no machines for a path no entry names", () => {
    // Act
    const reach = fileReach(configOf([hookEntry()]), "~/elsewhere.sh");

    // Assert
    expect(reach).toEqual({ ref: "~/elsewhere.sh" });
  });
});

describe("groupMachines", () => {
  const config = configOf([]);

  test.each([
    ["base", { oses: EVERY_OS }],
    ["os", { oses: ["linux"] }],
    ["profile", { oses: EVERY_OS, profiles: ["work-1"] }],
    ["machine", undefined],
  ] as const)("should give the machines of the %s group", (layer, want) => {
    // Act
    const machines = groupMachines(
      config,
      SETTINGS_HOME,
      layer,
      "linux",
      "work-1",
    );

    // Assert
    expect(machines).toEqual(want);
  });

  test("should limit the shared groups to the setting module's profiles", () => {
    // Arrange
    const limited = configOf([], WORKER_MODULES);

    // Act
    const machines = groupMachines(
      limited,
      { oses: EVERY_OS, module: "worker" },
      "os",
      "linux",
      "personal",
    );

    // Assert
    expect(machines).toEqual({ oses: ["linux"], profiles: ["personal"] });
  });
});

describe("fits", () => {
  const linuxOnly: FileReach = {
    ref: HOOK,
    module: "parity",
    machines: { oses: ["linux"] },
  };
  const personalOnly: FileReach = {
    ref: HOOK,
    module: "worker",
    machines: { oses: [...EVERY_OS], profiles: ["personal"] },
  };

  test("should fit a group whose OSes the file has", () => {
    expect(fits({ oses: ["linux"] }, linuxOnly)).toBe(true);
  });

  test("should not fit a group with an OS the file lacks", () => {
    expect(fits({ oses: ["linux", "windows"] }, linuxOnly)).toBe(false);
  });

  test("should not fit a group on every profile when the file has a list", () => {
    expect(fits({ oses: ["linux"] }, personalOnly)).toBe(false);
  });

  test("should fit a group of a profile the file's list names", () => {
    expect(
      fits({ oses: ["linux"], profiles: ["personal"] }, personalOnly),
    ).toBe(true);
  });

  test("should fit this machine with any file, an unsynced one included", () => {
    expect(fits(undefined, { ref: HOOK })).toBe(true);
  });

  test("should fit no shared group with a file no entry names", () => {
    expect(fits({ oses: ["linux"], profiles: ["work-1"] }, { ref: HOOK })).toBe(
      false,
    );
  });
});

describe("fittingLayers", () => {
  test("should keep the OS group and this machine for a linux-only file", () => {
    // Arrange
    const config = configOf([hookEntry({ os: ["linux"] })]);

    // Act
    const layers = fittingLayers(
      config,
      SETTINGS_HOME,
      [fileReach(config, HOOK)],
      "linux",
      "work-1",
    );

    // Assert
    expect(layers).toEqual(["os", "machine"]);
  });

  test("should keep the profile and this machine for a profile-only file", () => {
    // Arrange
    const config = configOf([hookEntry({ module: "worker" })], WORKER_MODULES);

    // Act
    const layers = fittingLayers(
      config,
      SETTINGS_HOME,
      [fileReach(config, HOOK)],
      "linux",
      "personal",
    );

    // Assert
    expect(layers).toEqual(["profile", "machine"]);
  });
});

describe("machinesWords", () => {
  test.each([
    [{ oses: ["linux"] }, "Linux machines"],
    [{ oses: ["linux", "macos"] }, "Linux or macOS machines"],
    [{ oses: EVERY_OS, profiles: ["personal"] }, "profile personal"],
    [
      { oses: ["linux"], profiles: ["personal", "home"] },
      "profile personal or home on Linux machines",
    ],
  ] as const)("should say %o as %s", (machines, want) => {
    expect(machinesWords(machines)).toBe(want);
  });
});

describe("referenceNote", () => {
  test("should name the module and the machines of a limited file", () => {
    // Act
    const note = referenceNote(
      { ref: HOOK, module: "parity", machines: { oses: ["linux"] } },
      { oses: EVERY_OS },
    );

    // Assert
    expect(note).toBe(`names ${HOOK} (parity: Linux machines only)`);
  });

  test("should say a path no entry names isn't synced", () => {
    expect(referenceNote({ ref: HOOK }, { oses: EVERY_OS })).toBe(
      `names ${HOOK}, which mksync doesn't sync`,
    );
  });

  test("should print nothing for a file every machine of the group gets", () => {
    // Act
    const note = referenceNote(
      { ref: HOOK, module: "parity", machines: { oses: [...EVERY_OS] } },
      { oses: EVERY_OS },
    );

    // Assert
    expect(note).toBeUndefined();
  });
});
