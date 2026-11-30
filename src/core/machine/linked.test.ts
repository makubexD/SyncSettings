import { describe, expect, test } from "bun:test";
import type { LinkedEntry } from "./linked.ts";
import {
  formatSize,
  homeForm,
  linkedFolderKey,
  linkedFolders,
  linkedQuestion,
  linkedStatusLine,
  linkedSuggestionNumber,
  MAX_LINKED_BYTES,
  MAX_LINKED_FILES,
  suggestLinked,
  unaskedFolders,
} from "./linked.ts";

const HOME = "/home/user";
const WINDOWS_HOME = "C:\\Users\\user";

function existing(paths: readonly string[]): (path: string) => boolean {
  const present = new Set(paths);
  return (path) => present.has(path);
}

function dirEntry(localPath: string): LinkedEntry {
  return { merge: "dir", localPath };
}

function alwaysExists(): boolean {
  return true;
}

describe("linkedFolders", () => {
  test("finds an MSYS-style drive folder", () => {
    // Arrange
    const text = "source /c/tools/scripts";

    // Act
    const result = linkedFolders(text, HOME);

    // Assert
    expect(result).toEqual(["/c/tools/scripts"]);
  });

  test("strips a glob suffix from an MSYS-style folder", () => {
    // Arrange
    const text = "alias ll='ls /c/tools/*.sh'";

    // Act
    const result = linkedFolders(text, HOME);

    // Assert
    expect(result).toEqual(["/c/tools"]);
  });

  test("finds a Windows drive folder without its trailing backslash", () => {
    // Arrange
    const text = 'export PATH="C:\\Tools\\bin\\:$PATH"';

    // Act
    const result = linkedFolders(text, WINDOWS_HOME);

    // Assert
    expect(result).toEqual(["C:\\Tools\\bin"]);
  });

  test("expands a ~ folder against the home", () => {
    // Arrange
    const text = "source ~/work-tool-1-scripts";

    // Act
    const result = linkedFolders(text, HOME);

    // Assert
    expect(result).toEqual([`${HOME}/work-tool-1-scripts`]);
  });

  test("expands a $HOME folder against the home", () => {
    // Arrange
    const text = 'PATH="$HOME/tools/bin:$PATH"';

    // Act
    const result = linkedFolders(text, HOME);

    // Assert
    expect(result).toEqual([`${HOME}/tools/bin`]);
  });

  test("expands a %USERPROFILE% folder with the reference's separator", () => {
    // Arrange
    const text = "set PATH=%USERPROFILE%\\tools\\bin;%PATH%";

    // Act
    const result = linkedFolders(text, WINDOWS_HOME);

    // Assert
    expect(result).toEqual(["C:\\Users\\user\\tools\\bin"]);
  });

  test("trims a trailing separator from a home folder", () => {
    // Arrange
    const text = "cd ~/tools/";

    // Act
    const result = linkedFolders(text, HOME);

    // Assert
    expect(result).toEqual([`${HOME}/tools`]);
  });

  test("removes duplicate folders", () => {
    // Arrange
    const text = "source ~/tools\necho ~/tools";

    // Act
    const result = linkedFolders(text, HOME);

    // Assert
    expect(result).toEqual([`${HOME}/tools`]);
  });

  test("keeps folders in first-seen order across pattern kinds", () => {
    // Arrange
    const text = "C:\\Tools ~/scripts /c/bin";

    // Act
    const result = linkedFolders(text, HOME);

    // Assert
    expect(result).toEqual(["C:\\Tools", `${HOME}/scripts`, "/c/bin"]);
  });

  test("returns nothing for text without folder references", () => {
    // Arrange
    const text = "echo hello";

    // Act
    const result = linkedFolders(text, HOME);

    // Assert
    expect(result).toEqual([]);
  });
});

describe("unaskedFolders", () => {
  test("returns an existing folder no entry syncs and nobody answered", () => {
    // Arrange
    const found = [`${HOME}/tools`];

    // Act
    const result = unaskedFolders(
      found,
      [dirEntry(`${HOME}/other`)],
      {},
      existing(found),
    );

    // Assert
    expect(result).toEqual(found);
  });

  test("drops a folder that does not exist", () => {
    // Arrange
    const found = [`${HOME}/missing`];

    // Act
    const result = unaskedFolders(found, [], {}, existing([]));

    // Assert
    expect(result).toEqual([]);
  });

  test("drops a folder a dir entry syncs exactly", () => {
    // Arrange
    const found = [`${HOME}/tools`];

    // Act
    const result = unaskedFolders(
      found,
      [dirEntry(`${HOME}/tools`)],
      {},
      alwaysExists,
    );

    // Assert
    expect(result).toEqual([]);
  });

  test("drops a folder inside a dir entry's local path", () => {
    // Arrange
    const found = [`${HOME}/tools/scripts`];

    // Act
    const result = unaskedFolders(
      found,
      [dirEntry(`${HOME}/tools`)],
      {},
      alwaysExists,
    );

    // Assert
    expect(result).toEqual([]);
  });

  test("compares local paths with either separator style", () => {
    // Arrange
    const found = ["C:\\Users\\user\\tools\\scripts"];

    // Act
    const result = unaskedFolders(
      found,
      [dirEntry("C:\\Users\\user\\tools")],
      {},
      alwaysExists,
    );

    // Assert
    expect(result).toEqual([]);
  });

  test("keeps a folder whose local path only a file entry names", () => {
    // Arrange
    const found = [`${HOME}/tools`];
    const entries: readonly LinkedEntry[] = [
      { merge: "whole", localPath: `${HOME}/tools` },
    ];

    // Act
    const result = unaskedFolders(found, entries, {}, alwaysExists);

    // Assert
    expect(result).toEqual(found);
  });

  test("drops a folder the profile answered linked: no", () => {
    // Arrange
    const folder = `${HOME}/tools`;
    const destinations = { [`linked: ${folder}`]: "no" };

    // Act
    const result = unaskedFolders([folder], [], destinations, alwaysExists);

    // Assert
    expect(result).toEqual([]);
  });

  test("keeps a folder answered under another key", () => {
    // Arrange
    const folder = `${HOME}/tools`;
    const destinations = { [`linked: ${HOME}/other`]: "no" };

    // Act
    const result = unaskedFolders([folder], [], destinations, alwaysExists);

    // Assert
    expect(result).toEqual([folder]);
  });

  test("keeps the found order", () => {
    // Arrange
    const found = [`${HOME}/b`, `${HOME}/a`];

    // Act
    const result = unaskedFolders(found, [], {}, alwaysExists);

    // Assert
    expect(result).toEqual(found);
  });
});

const SCRIPTS_NAME = "scripts";

/** `~/.nvm` as work #2 found it: small enough, but a tool's install. */
const NVM_NAME = ".nvm";

const CARGO_BIN_PATH = "~/.cargo/bin";

const CONFIG_SCRIPTS_PATH = "~/.config/parity/scripts";

const NVM_FILES = 458;

const NVM_BYTES = 2 * 1024 * 1024;

describe("suggestLinked", () => {
  test("suggests the profile for a small folder under the home", () => {
    // Act
    const result = suggestLinked(12, 40 * 1024, true, SCRIPTS_NAME);

    // Assert
    expect(result).toBe("profile");
  });

  test("suggests nothing at the file limit", () => {
    // Act
    const result = suggestLinked(MAX_LINKED_FILES, 0, true, SCRIPTS_NAME);

    // Assert
    expect(result).toBe("no");
  });

  test("suggests the profile just below the file limit", () => {
    // Act
    const result = suggestLinked(MAX_LINKED_FILES - 1, 0, true, SCRIPTS_NAME);

    // Assert
    expect(result).toBe("profile");
  });

  test("suggests nothing at the byte limit", () => {
    // Act
    const result = suggestLinked(0, MAX_LINKED_BYTES, true, SCRIPTS_NAME);

    // Assert
    expect(result).toBe("no");
  });

  test("suggests the profile just below the byte limit", () => {
    // Act
    const result = suggestLinked(0, MAX_LINKED_BYTES - 1, true, SCRIPTS_NAME);

    // Assert
    expect(result).toBe("profile");
  });

  test("suggests nothing for a hidden tool folder under the home", () => {
    // Act
    const result = suggestLinked(NVM_FILES, NVM_BYTES, true, NVM_NAME);

    // Assert
    expect(result).toBe("no");
  });

  test("suggests nothing for a folder under a hidden one", () => {
    // Act
    const result = suggestLinked(1, 1, true, CARGO_BIN_PATH);

    // Assert
    expect(result).toBe("no");
  });

  test("suggests the profile for a small folder under ~/.config", () => {
    // Act
    const result = suggestLinked(1, 1, true, CONFIG_SCRIPTS_PATH);

    // Assert
    expect(result).toBe("profile");
  });

  test("suggests nothing outside the home", () => {
    // Act
    const result = suggestLinked(1, 1, false, SCRIPTS_NAME);

    // Assert
    expect(result).toBe("no");
  });
});

describe("linkedFolderKey", () => {
  test.each([
    ["a ~ path", "~/scripts"],
    ["a ~ path with a trailing slash", "~/scripts/"],
    ["a $HOME path", "$HOME/scripts"],
    ["the home written out", `${HOME}/scripts`],
    ["the home written out with a trailing slash", `${HOME}/scripts/`],
  ])("should give ~/scripts for %s", (_label, path) => {
    expect(linkedFolderKey(path, HOME)).toBe("~/scripts");
  });

  test("should give ~/scripts for a %USERPROFILE% path on Windows", () => {
    expect(linkedFolderKey("%USERPROFILE%\\scripts", WINDOWS_HOME)).toBe(
      "~/scripts",
    );
  });

  test("should drop a drive folder's trailing slash", () => {
    expect(linkedFolderKey("/c/Tools/", HOME)).toBe("/c/Tools");
  });

  test("should give a path that reads as no folder as it is", () => {
    expect(linkedFolderKey("plain words", HOME)).toBe("plain words");
  });

  test("should read a home written out whose user has a one-letter name", () => {
    expect(linkedFolderKey("/home/u/scripts/", "/home/u")).toBe("~/scripts");
  });

  test.each([
    ["text after it", "~/scripts=old"],
    ["text before it", "junk ~/scripts"],
    ["a second path after it", "~/scripts\n~/other"],
  ])("should not read a folder out of a path with %s", (_label, path) => {
    expect(linkedFolderKey(path, HOME)).not.toBe("~/scripts");
  });
});

describe("homeForm", () => {
  test("should turn the home folder into ~", () => {
    // Act
    const result = homeForm(HOME, HOME);

    // Assert
    expect(result).toBe("~");
  });

  test("should turn a folder under the home into a ~ path", () => {
    // Act
    const result = homeForm(`${HOME}/scripts`, HOME);

    // Assert
    expect(result).toBe("~/scripts");
  });

  test("should normalize a Windows path under the home to /", () => {
    // Act
    const result = homeForm("C:\\Users\\user\\tools\\bin", WINDOWS_HOME);

    // Assert
    expect(result).toBe("~/tools/bin");
  });

  test("should keep a folder outside the home unchanged", () => {
    // Act
    const result = homeForm("/opt/tools", HOME);

    // Assert
    expect(result).toBe("/opt/tools");
  });

  test("should not treat a sibling of the home as under it", () => {
    // Act
    const result = homeForm("/home/user-tools", HOME);

    // Assert
    expect(result).toBe("/home/user-tools");
  });

  test("should ignore a trailing separator on the home", () => {
    // Act
    const result = homeForm(`${HOME}/tools`, `${HOME}/`);

    // Assert
    expect(result).toBe("~/tools");
  });
});

describe("formatSize", () => {
  test("should report bytes under a kilobyte", () => {
    // Act
    const result = formatSize(1023);

    // Assert
    expect(result).toBe("1023 B");
  });

  test("should round a kilobyte", () => {
    // Act
    const result = formatSize(1024);

    // Assert
    expect(result).toBe("1 KB");
  });

  test("should round fractional kilobytes", () => {
    // Act
    const result = formatSize(40 * 1024 + 512);

    // Assert
    expect(result).toBe("41 KB");
  });

  test("should report megabytes at a megabyte", () => {
    // Act
    const result = formatSize(1024 * 1024);

    // Assert
    expect(result).toBe("1 MB");
  });

  test("should round fractional megabytes", () => {
    // Act
    const result = formatSize(2 * 1024 * 1024 + 512 * 1024);

    // Assert
    expect(result).toBe("3 MB");
  });
});

describe("linkedQuestion", () => {
  test("should ask the contract's question with the profile and without the suggestion", () => {
    // Act
    const result = linkedQuestion(
      ".bashrc",
      "~/scripts",
      12,
      40 * 1024,
      "work-1",
    );

    // Assert
    expect(result).toBe(
      ".bashrc uses ~/scripts (12 files, 40 KB). Sync this folder too? " +
        "1) on every work-1 machine  2) only here  3) no",
    );
  });

  test("should say 1 file for a single file", () => {
    // Act
    const result = linkedQuestion(".bashrc", "~/scripts", 1, 5, "work-1");

    // Assert
    expect(result).toBe(
      ".bashrc uses ~/scripts (1 file, 5 B). Sync this folder too? " +
        "1) on every work-1 machine  2) only here  3) no",
    );
  });
});

describe("linkedSuggestionNumber", () => {
  test("should answer 1 for a profile suggestion", () => {
    // Act
    const result = linkedSuggestionNumber("profile");

    // Assert
    expect(result).toBe(1);
  });

  test("should answer 3 for no", () => {
    // Act
    const result = linkedSuggestionNumber("no");

    // Assert
    expect(result).toBe(3);
  });
});

describe("linkedStatusLine", () => {
  test("should name the folder and point at setup", () => {
    // Act
    const result = linkedStatusLine("~/scripts");

    // Assert
    expect(result).toBe(
      "Linked folder not synced: ~/scripts (mksync setup asks)",
    );
  });
});
