import { describe, expect, test } from "bun:test";
import type { Profile } from "../config/profile.ts";
import type { ConfigV2, Os } from "../config/types.ts";
import type { MachineRecord } from "./record.ts";
import { machineScope, machineValues, moduleAllowsProfile } from "./scope.ts";

const CONFIG: ConfigV2 = {
  schemaVersion: 2,
  modules: {
    git: { description: "Git settings" },
    shell: { description: "Shell settings" },
    gnome: { description: "GNOME desktop", os: ["linux"] },
    vscode: { description: "VS Code settings", os: ["linux", "macos"] },
    claude: { description: "Claude config" },
    "claude-worker": { description: "Claude worker config" },
    other: { description: "Other settings" },
  },
  entries: [],
};

const PROFILE: Profile = {
  name: "work-1",
  modules: ["git", "shell"],
  values: {},
  destinations: {},
  reach: "profile",
  retired: false,
};

const RECORD: MachineRecord = {
  name: "wk1-laptop",
  profile: "work-1",
  os: "linux",
  hostname: "wk1-laptop",
  domain: null,
  claude: "claude-deepseek",
  pullOnly: false,
  modules: { add: [], remove: [] },
  values: {},
  replaced: [],
  retired: false,
};

function profileWith(modules: readonly string[]): Profile {
  return { ...PROFILE, modules };
}

function recordWith(overrides: Partial<MachineRecord>): MachineRecord {
  return { ...RECORD, ...overrides };
}

function scopeOn(
  modules: readonly string[],
  record: MachineRecord | undefined,
  os: Os = "linux",
) {
  return machineScope(CONFIG, profileWith(modules), record, os);
}

describe("machineScope", () => {
  test("takes the profile's modules when the record adds nothing", () => {
    // Act
    const scope = scopeOn(["git", "shell"], RECORD);

    // Assert
    expect(scope).toEqual({ on: ["git", "shell"], off: [] });
  });

  test("appends the record's add after the profile's modules", () => {
    // Arrange
    const record = recordWith({ modules: { add: ["other"], remove: [] } });

    // Act
    const scope = scopeOn(["git"], record);

    // Assert
    expect(scope).toEqual({ on: ["git", "other"], off: [] });
  });

  test("lists a module the profile and add both name once", () => {
    // Arrange
    const record = recordWith({
      modules: { add: ["git", "other"], remove: [] },
    });

    // Act
    const scope = scopeOn(["git"], record);

    // Assert
    expect(scope).toEqual({ on: ["git", "other"], off: [] });
  });

  test("turns off a module the record removes", () => {
    // Arrange
    const record = recordWith({ modules: { add: [], remove: ["shell"] } });

    // Act
    const scope = scopeOn(["git", "shell"], record);

    // Assert
    expect(scope).toEqual({
      on: ["git"],
      off: [{ module: "shell", reason: "shell off on this machine" }],
    });
  });

  test("turns off both Claude modules when the mode is none", () => {
    // Arrange
    const record = recordWith({ claude: "none" });

    // Act
    const scope = scopeOn(["claude", "claude-worker"], record);

    // Assert
    expect(scope).toEqual({
      on: [],
      off: [
        { module: "claude", reason: "claude off by the Claude mode" },
        {
          module: "claude-worker",
          reason: "claude-worker off by the Claude mode",
        },
      ],
    });
  });

  test("turns off only the worker when the mode is claude", () => {
    // Arrange
    const record = recordWith({ claude: "claude" });

    // Act
    const scope = scopeOn(["claude", "claude-worker"], record);

    // Assert
    expect(scope).toEqual({
      on: ["claude"],
      off: [
        {
          module: "claude-worker",
          reason: "claude-worker off by the Claude mode",
        },
      ],
    });
  });

  test("turns nothing off when the mode is claude-deepseek", () => {
    // Arrange
    const record = recordWith({ claude: "claude-deepseek" });

    // Act
    const scope = scopeOn(["claude", "claude-worker"], record);

    // Assert
    expect(scope).toEqual({ on: ["claude", "claude-worker"], off: [] });
  });

  test("turns off a profile module limited to another OS", () => {
    // Act
    const scope = scopeOn(["vscode"], RECORD, "windows");

    // Assert
    expect(scope).toEqual({
      on: [],
      off: [{ module: "vscode", reason: "vscode off, linux or macos only" }],
    });
  });

  test("turns off an added module limited to another OS", () => {
    // Arrange
    const record = recordWith({ modules: { add: ["gnome"], remove: [] } });

    // Act
    const scope = scopeOn([], record, "windows");

    // Assert
    expect(scope).toEqual({
      on: [],
      off: [{ module: "gnome", reason: "gnome off, linux only" }],
    });
  });

  test("gives the remove reason when the OS also excludes the module", () => {
    // Arrange
    const record = recordWith({ modules: { add: [], remove: ["vscode"] } });

    // Act
    const scope = scopeOn(["vscode"], record, "windows");

    // Assert
    expect(scope).toEqual({
      on: [],
      off: [{ module: "vscode", reason: "vscode off on this machine" }],
    });
  });

  test("takes every config module in config order with no profile or record", () => {
    // Act
    const scope = machineScope(CONFIG, undefined, undefined, "windows");

    // Assert
    expect(scope).toEqual({
      on: ["git", "shell", "claude", "claude-worker", "other"],
      off: [
        { module: "gnome", reason: "gnome off, linux only" },
        { module: "vscode", reason: "vscode off, linux or macos only" },
      ],
    });
  });
});

function configWithWorker(
  profiles: readonly string[],
  os?: readonly Os[],
): ConfigV2 {
  const worker =
    os === undefined
      ? { description: "Worker", profiles }
      : { description: "Worker", profiles, os };
  return { ...CONFIG, modules: { ...CONFIG.modules, worker } };
}

const PERSONAL: Profile = { ...PROFILE, name: "personal" };

describe("machineScope with a module's profiles", () => {
  test("should turn a module off when its profiles leave out the profile that lists it", () => {
    // Act
    const scope = machineScope(
      configWithWorker(["personal"]),
      profileWith(["git", "worker"]),
      RECORD,
      "linux",
    );

    // Assert
    expect(scope).toEqual({
      on: ["git"],
      off: [{ module: "worker", reason: "worker off, profile personal only" }],
    });
  });

  test("should keep a module on when its profiles name the machine's profile", () => {
    // Arrange
    const profile = { ...PERSONAL, modules: ["git", "worker"] };
    const record = recordWith({ profile: "personal" });

    // Act
    const scope = machineScope(
      configWithWorker(["personal"]),
      profile,
      record,
      "linux",
    );

    // Assert
    expect(scope).toEqual({ on: ["git", "worker"], off: [] });
  });

  test("should join several profile names with or when the module is off", () => {
    // Act
    const scope = machineScope(
      configWithWorker(["personal", "home-2"]),
      profileWith(["worker"]),
      RECORD,
      "linux",
    );

    // Assert
    expect(scope.off).toEqual([
      {
        module: "worker",
        reason: "worker off, profile personal or home-2 only",
      },
    ]);
  });

  test("should turn off a module the record adds when its profiles leave out the profile", () => {
    // Arrange
    const record = recordWith({ modules: { add: ["worker"], remove: [] } });

    // Act
    const scope = machineScope(
      configWithWorker(["personal"]),
      profileWith(["git"]),
      record,
      "linux",
    );

    // Assert
    expect(scope).toEqual({
      on: ["git"],
      off: [{ module: "worker", reason: "worker off, profile personal only" }],
    });
  });

  test("should give the remove reason when remove and profiles both apply", () => {
    // Arrange
    const record = recordWith({ modules: { add: [], remove: ["worker"] } });

    // Act
    const scope = machineScope(
      configWithWorker(["personal"]),
      profileWith(["worker"]),
      record,
      "linux",
    );

    // Assert
    expect(scope.off).toEqual([
      { module: "worker", reason: "worker off on this machine" },
    ]);
  });

  test("should give the OS reason when the module's os and profiles both apply", () => {
    // Act
    const scope = machineScope(
      configWithWorker(["personal"], ["windows"]),
      profileWith(["worker"]),
      RECORD,
      "linux",
    );

    // Assert
    expect(scope.off).toEqual([
      { module: "worker", reason: "worker off, windows only" },
    ]);
  });

  test("should keep every module on when there is no record and no profile", () => {
    // Act
    const scope = machineScope(
      configWithWorker(["personal"]),
      undefined,
      undefined,
      "linux",
    );

    // Assert
    expect(scope.on).toContain("worker");
    expect(scope.off).toEqual([]);
  });

  test("should give the Claude mode reason on a profile the module names", () => {
    // Arrange
    const config: ConfigV2 = {
      ...CONFIG,
      modules: {
        ...CONFIG.modules,
        "claude-worker": {
          description: "Claude worker config",
          profiles: ["personal"],
        },
      },
    };
    const profile = { ...PERSONAL, modules: ["claude", "claude-worker"] };
    const record = recordWith({ profile: "personal", claude: "claude" });

    // Act
    const scope = machineScope(config, profile, record, "linux");

    // Assert
    expect(scope).toEqual({
      on: ["claude"],
      off: [
        {
          module: "claude-worker",
          reason: "claude-worker off by the Claude mode",
        },
      ],
    });
  });
});

describe("machineScope profile name", () => {
  test("should take the record's profile when no profile is loaded", () => {
    // Act
    const scope = machineScope(
      configWithWorker(["personal"]),
      undefined,
      RECORD,
      "linux",
    );

    // Assert
    expect(scope.off).toContainEqual({
      module: "worker",
      reason: "worker off, profile personal only",
    });
  });

  test("should name a repeated profile once in the off reason", () => {
    // Act
    const scope = machineScope(
      configWithWorker(["personal", "personal"]),
      profileWith(["worker"]),
      RECORD,
      "linux",
    );

    // Assert
    expect(scope.off).toEqual([
      { module: "worker", reason: "worker off, profile personal only" },
    ]);
  });
});

describe("moduleAllowsProfile", () => {
  test.each([
    ["no profiles", CONFIG, "other", "work-1", true],
    [
      "a list naming the profile",
      configWithWorker(["personal"]),
      "worker",
      "personal",
      true,
    ],
    [
      "a list leaving the profile out",
      configWithWorker(["personal"]),
      "worker",
      "work-1",
      false,
    ],
  ])(
    "should answer for a module with %s",
    (_label, config, module, profile, allowed) => {
      // Act / Assert
      expect(moduleAllowsProfile(config, module, profile)).toBe(allowed);
    },
  );
});

describe("machineValues", () => {
  test("lets the record's value win", () => {
    // Arrange
    const profile: Profile = {
      ...PROFILE,
      values: { "<HOME>": "/home/user", "<YOUR_NAME>": "jane" },
    };
    const record = recordWith({ values: { "<HOME>": "C:\\Users\\user" } });

    // Act
    const values = machineValues(profile, record);

    // Assert
    expect(values).toEqual({
      "<HOME>": "C:\\Users\\user",
      "<YOUR_NAME>": "jane",
    });
  });

  test("takes the profile's values when the record has none", () => {
    // Arrange
    const profile: Profile = { ...PROFILE, values: { "<YOUR_NAME>": "jane" } };

    // Act
    const values = machineValues(profile, RECORD);

    // Assert
    expect(values).toEqual({ "<YOUR_NAME>": "jane" });
  });

  test("takes the record's values when the profile has none", () => {
    // Arrange
    const record = recordWith({ values: { "<HOME>": "/home/user" } });

    // Act
    const values = machineValues(PROFILE, record);

    // Assert
    expect(values).toEqual({ "<HOME>": "/home/user" });
  });

  test("gives an empty object with no profile or record", () => {
    // Act
    const values = machineValues(undefined, undefined);

    // Assert
    expect(values).toEqual({});
  });
});
