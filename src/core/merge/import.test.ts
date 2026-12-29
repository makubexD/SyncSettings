import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  IMPORT_MARKER,
  SHELL_IMPORT_MARKER,
  addedLines,
  keptSideText,
  importStyleLines,
  importUnchanged,
  mergeImport,
  splitImport,
} from "./import.ts";
import type { ImportLayer, ImportStyleLines } from "./import.ts";

const LF = "\n";
const CRLF = "\r\n";

const IMPORT_NAME = "CLAUDE.{layer}.md";
const BASE_LABEL = "base";
const LINUX_LABEL = "linux";
const MACOS_LABEL = "macos";
const WORK_PROFILE_LABEL = "work-1";

const BASE_REPO_PATH = "dotfiles/common/claude/CLAUDE.md";
const LINUX_REPO_PATH = "dotfiles/linux/claude/CLAUDE.md";
const MACOS_REPO_PATH = "dotfiles/macos/claude/CLAUDE.md";
const PROFILE_REPO_PATH = "profiles/work-1/claude/CLAUDE.md";

const BASE_TEXT = "# Base\n@RTK.md\n";
const EDITED_BASE_TEXT = "# Base2\n@RTK.md\n";
const LINUX_TEXT = "# Linux\n";
const LINUX_CRLF_TEXT = "# Linux\r\n";
const PROFILE_TEXT = "# Work\n";
const BASE_NO_NEWLINE_TEXT = "# Base";

const BLOCK_LOCAL_TEXT = `${BASE_TEXT}${IMPORT_MARKER}\n@CLAUDE.linux.md\n`;
const EDITED_BLOCK_LINE_TEXT = `${BASE_TEXT}${IMPORT_MARKER}\n@CLAUDE.other.md\n`;
const DELETED_BLOCK_LINE_TEXT = `${BASE_TEXT}${IMPORT_MARKER}\n`;
const EDITED_BASE_AND_BLOCK_TEXT = `${EDITED_BASE_TEXT}${IMPORT_MARKER}\n@CLAUDE.other.md\n`;
const CRLF_EDITED_BASE_TEXT = `${EDITED_BASE_TEXT.replaceAll("\n", "\r\n")}${IMPORT_MARKER}\r\n@CLAUDE.linux.md\r\n`;
const QUOTED_MARKER_BASE_TEXT = `# Base\n${IMPORT_MARKER}\n# still base\n`;
const QUOTED_MARKER_LOCAL_TEXT = `${QUOTED_MARKER_BASE_TEXT}${IMPORT_MARKER}\n@CLAUDE.linux.md\n`;
const MARKER_BEFORE_BASE_TEXT = `${BASE_TEXT}${IMPORT_MARKER}\n# trailing base\n`;

const NO_LAYER = { ok: false, error: "no layer holds the file" } as const;

const BASE_LAYER: ImportLayer = {
  label: BASE_LABEL,
  repoPath: BASE_REPO_PATH,
  bytes: bytes(BASE_TEXT),
};

const LINUX_LAYER: ImportLayer = {
  label: LINUX_LABEL,
  repoPath: LINUX_REPO_PATH,
  bytes: bytes(LINUX_TEXT),
};

const LINUX_CRLF_LAYER: ImportLayer = {
  label: LINUX_LABEL,
  repoPath: LINUX_REPO_PATH,
  bytes: bytes(LINUX_CRLF_TEXT),
};

const PROFILE_LAYER: ImportLayer = {
  label: WORK_PROFILE_LABEL,
  repoPath: PROFILE_REPO_PATH,
  bytes: bytes(PROFILE_TEXT),
};

const ABSENT_BASE_LAYER: ImportLayer = {
  label: BASE_LABEL,
  repoPath: BASE_REPO_PATH,
  bytes: undefined,
};

const ABSENT_MACOS_LAYER: ImportLayer = {
  label: MACOS_LABEL,
  repoPath: MACOS_REPO_PATH,
  bytes: undefined,
};

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function text(value: Uint8Array): string {
  return new TextDecoder().decode(value);
}

function mergeOk(
  layers: readonly ImportLayer[],
  eol: "\n" | "\r\n" = LF,
): { readonly local: Uint8Array; readonly sideFiles: readonly { readonly name: string; readonly repoPath: string; readonly bytes: Uint8Array }[] } {
  const result = mergeImport(layers, IMPORT_NAME, eol);
  if (!result.ok) {
    throw new Error(`expected a merge, got ${result.error}`);
  }
  return result.value;
}

describe("mergeImport", () => {
  test("a base only writes the base text and no marker", () => {
    // Act
    const merged = mergeOk([BASE_LAYER]);

    // Assert
    expect(text(merged.local)).toBe(BASE_TEXT);
    expect(merged.sideFiles).toEqual([]);
  });

  test("one later layer writes the marker, its @ line and its side file", () => {
    // Act
    const merged = mergeOk([BASE_LAYER, LINUX_LAYER]);

    // Assert
    expect(text(merged.local)).toBe(BLOCK_LOCAL_TEXT);
    expect(merged.sideFiles).toEqual([
      {
        name: "CLAUDE.linux.md",
        repoPath: LINUX_REPO_PATH,
        bytes: bytes(LINUX_TEXT),
      },
    ]);
  });

  test("two later layers give two @ lines and side files in layer order", () => {
    // Act
    const merged = mergeOk([BASE_LAYER, LINUX_LAYER, PROFILE_LAYER]);

    // Assert
    expect(text(merged.local)).toBe(
      `${BASE_TEXT}${IMPORT_MARKER}\n@CLAUDE.linux.md\n@CLAUDE.work-1.md\n`,
    );
    expect(merged.sideFiles.map((file) => file.name)).toEqual([
      "CLAUDE.linux.md",
      "CLAUDE.work-1.md",
    ]);
  });

  test("a layer with no file gets no @ line and no side file", () => {
    // Act
    const merged = mergeOk([BASE_LAYER, ABSENT_MACOS_LAYER, LINUX_LAYER]);

    // Assert
    expect(text(merged.local)).toBe(BLOCK_LOCAL_TEXT);
    expect(merged.sideFiles.map((file) => file.name)).toEqual([
      "CLAUDE.linux.md",
    ]);
  });

  test("a base without a final newline gets one before the block", () => {
    // Arrange
    const baseNoNewline: ImportLayer = {
      label: BASE_LABEL,
      repoPath: BASE_REPO_PATH,
      bytes: bytes(BASE_NO_NEWLINE_TEXT),
    };

    // Act
    const merged = mergeOk([baseNoNewline, LINUX_LAYER]);

    // Assert
    expect(text(merged.local)).toBe(
      `${BASE_NO_NEWLINE_TEXT}\n${IMPORT_MARKER}\n@CLAUDE.linux.md\n`,
    );
  });

  test("should take the first layer that holds the file as the base text when the base slot has none", () => {
    // Act
    const merged = mergeOk([ABSENT_BASE_LAYER, LINUX_LAYER, PROFILE_LAYER]);

    // Assert
    expect(text(merged.local)).toBe(`${LINUX_TEXT}${IMPORT_MARKER}\n@CLAUDE.work-1.md\n`);
    expect(merged.sideFiles.map((side) => side.repoPath)).toEqual([PROFILE_REPO_PATH]);
  });

  test("a base slot with no file and no later file is an error", () => {
    // Act
    const result = mergeImport([ABSENT_BASE_LAYER, ABSENT_MACOS_LAYER], IMPORT_NAME, LF);

    // Assert
    expect(result).toEqual(NO_LAYER);
  });

  test("no layers at all is an error", () => {
    // Act
    const result = mergeImport([], IMPORT_NAME, LF);

    // Assert
    expect(result).toEqual(NO_LAYER);
  });

  test("eol CRLF writes CRLF in the local file and the side file", () => {
    // Act
    const merged = mergeOk([BASE_LAYER, LINUX_CRLF_LAYER], CRLF);

    // Assert
    expect(text(merged.local)).toBe(
      `${BASE_TEXT.replaceAll("\n", "\r\n")}${IMPORT_MARKER}\r\n@CLAUDE.linux.md\r\n`,
    );
    expect(text(merged.sideFiles[0]?.bytes ?? bytes(""))).toBe(
      "# Linux\r\n",
    );
  });

  test("eol LF folds a side file's CRLF to LF", () => {
    // Act
    const merged = mergeOk([BASE_LAYER, LINUX_CRLF_LAYER], LF);

    // Assert
    expect(text(merged.sideFiles[0]?.bytes ?? bytes(""))).toBe(LINUX_TEXT);
  });

  test("every {layer} in the import name is replaced", () => {
    // Arrange
    const repeatedName = "CLAUDE.{layer}.{layer}.md";

    // Act
    const result = mergeImport([BASE_LAYER, LINUX_LAYER], repeatedName, LF);

    // Assert
    expect(result.ok && result.value.sideFiles[0]?.name).toBe(
      "CLAUDE.linux.linux.md",
    );
  });
});

describe("splitImport", () => {
  test("case 7: an edit above the marker goes to the base text", () => {
    // Arrange
    const local = bytes(`${EDITED_BASE_TEXT}${IMPORT_MARKER}\n@CLAUDE.linux.md\n`);

    // Act
    const split = splitImport(local, [BASE_LAYER, LINUX_LAYER], IMPORT_NAME);

    // Assert
    expect(split.base).toEqual(bytes(EDITED_BASE_TEXT));
    expect(split.blockEdited).toBe(false);
  });

  test("case 8: a changed block line is edited and nothing goes to the base", () => {
    // Arrange
    const local = bytes(EDITED_BLOCK_LINE_TEXT);

    // Act
    const split = splitImport(local, [BASE_LAYER, LINUX_LAYER], IMPORT_NAME);

    // Assert
    expect(split.base).toBeUndefined();
    expect(split.blockEdited).toBe(true);
  });

  test("case 8: a deleted block line is edited", () => {
    // Arrange
    const local = bytes(DELETED_BLOCK_LINE_TEXT);

    // Act
    const split = splitImport(local, [BASE_LAYER, LINUX_LAYER], IMPORT_NAME);

    // Assert
    expect(split.blockEdited).toBe(true);
  });

  test("a marker missing while a later layer holds the file is edited", () => {
    // Arrange
    const local = bytes(BASE_TEXT);

    // Act
    const split = splitImport(local, [BASE_LAYER, LINUX_LAYER], IMPORT_NAME);

    // Assert
    expect(split.base).toBeUndefined();
    expect(split.blockEdited).toBe(true);
  });

  test("a marker present while no later layer holds the file is edited", () => {
    // Arrange
    const local = bytes(BLOCK_LOCAL_TEXT);

    // Act
    const split = splitImport(local, [BASE_LAYER], IMPORT_NAME);

    // Assert
    expect(split.base).toBeUndefined();
    expect(split.blockEdited).toBe(true);
  });

  test("case 9: CRLF alone is no change", () => {
    // Arrange
    const local = bytes(
      `${BASE_TEXT.replaceAll("\n", "\r\n")}${IMPORT_MARKER}\r\n@CLAUDE.linux.md\r\n`,
    );

    // Act
    const split = splitImport(local, [BASE_LAYER, LINUX_LAYER], IMPORT_NAME);

    // Assert
    expect(split.base).toBeUndefined();
    expect(split.blockEdited).toBe(false);
  });

  test("a base-only pull splits back to no change", () => {
    // Arrange
    const local = bytes(BASE_TEXT);

    // Act
    const split = splitImport(local, [BASE_LAYER], IMPORT_NAME);

    // Assert
    expect(split.base).toBeUndefined();
    expect(split.blockEdited).toBe(false);
  });

  test("@RTK.md above the marker stays base text", () => {
    // Arrange
    const local = bytes(BLOCK_LOCAL_TEXT);

    // Act
    const split = splitImport(local, [BASE_LAYER, LINUX_LAYER], IMPORT_NAME);

    // Assert
    expect(split.base).toBeUndefined();
    expect(split.blockEdited).toBe(false);
  });

  test("a marker quoted in the base text stays base text", () => {
    // Arrange
    const local = bytes(QUOTED_MARKER_LOCAL_TEXT);

    // Act
    const split = splitImport(local, [BASE_LAYER, LINUX_LAYER], IMPORT_NAME);

    // Assert
    expect(split.base).toEqual(bytes(QUOTED_MARKER_BASE_TEXT));
    expect(split.blockEdited).toBe(false);
  });

  test("a marker followed by a non-@ line stays base text", () => {
    // Arrange
    const local = bytes(MARKER_BEFORE_BASE_TEXT);

    // Act
    const split = splitImport(local, [BASE_LAYER], IMPORT_NAME);

    // Assert
    expect(split.base).toEqual(bytes(MARKER_BEFORE_BASE_TEXT));
    expect(split.blockEdited).toBe(false);
  });

  test("blank lines after the block are no change", () => {
    // Arrange
    const local = bytes(`${BLOCK_LOCAL_TEXT}\n\n`);

    // Act
    const split = splitImport(local, [BASE_LAYER, LINUX_LAYER], IMPORT_NAME);

    // Assert
    expect(split.base).toBeUndefined();
    expect(split.blockEdited).toBe(false);
  });

  test("a block without its final newline is no change", () => {
    // Arrange
    const local = bytes(BLOCK_LOCAL_TEXT.replace(/\n$/, ""));

    // Act
    const split = splitImport(local, [BASE_LAYER, LINUX_LAYER], IMPORT_NAME);

    // Assert
    expect(split.base).toBeUndefined();
    expect(split.blockEdited).toBe(false);
  });

  test("case 7 and an edited block at once gives both", () => {
    // Arrange
    const local = bytes(EDITED_BASE_AND_BLOCK_TEXT);

    // Act
    const split = splitImport(local, [BASE_LAYER, LINUX_LAYER], IMPORT_NAME);

    // Assert
    expect(split.base).toEqual(bytes(EDITED_BASE_TEXT));
    expect(split.blockEdited).toBe(true);
  });

  test("pull after push is byte-exact for a CRLF local file", () => {
    // Arrange
    const local = bytes(CRLF_EDITED_BASE_TEXT);
    const split = splitImport(local, [BASE_LAYER, LINUX_LAYER], IMPORT_NAME);
    const applied: readonly ImportLayer[] = [
      { ...BASE_LAYER, bytes: split.base ?? BASE_LAYER.bytes },
      LINUX_LAYER,
    ];

    // Act
    const merged = mergeOk(applied, CRLF);

    // Assert
    expect(text(merged.local)).toBe(CRLF_EDITED_BASE_TEXT);
  });

  test("push right after pull of a base without a final newline is no change", () => {
    // Arrange
    const baseNoNewline: ImportLayer = {
      label: BASE_LABEL,
      repoPath: BASE_REPO_PATH,
      bytes: bytes(BASE_NO_NEWLINE_TEXT),
    };
    const pulled = mergeOk([baseNoNewline, LINUX_LAYER]);

    // Act
    const split = splitImport(
      pulled.local,
      [baseNoNewline, LINUX_LAYER],
      IMPORT_NAME,
    );

    // Assert
    expect(split).toEqual({ base: undefined, blockEdited: false });
  });
});

const SHELL_NAME = "bashrc.{layer}";
const SHELL: ImportStyleLines = { style: "shell", homeFolder: ".config/parity" };
const SHELL_AT_HOME: ImportStyleLines = { style: "shell", homeFolder: "" };
const SHARED_TEXT = "shared one\n";
const NVM_LINE = "export NVM_DIR=x\n";

function shellLine(path: string): string {
  return `if [ -f "$HOME/${path}" ]; then . "$HOME/${path}"; fi`;
}

const SHELL_BLOCK = [
  SHELL_IMPORT_MARKER,
  shellLine(".config/parity/bashrc.linux"),
  shellLine(".config/parity/bashrc.work-1"),
]
  .map((line) => `${line}\n`)
  .join("");

const SHARED_LAYER: ImportLayer = { label: BASE_LABEL, repoPath: BASE_REPO_PATH, bytes: bytes(SHARED_TEXT) };
const ABSENT_LINUX_LAYER: ImportLayer = { label: LINUX_LABEL, repoPath: LINUX_REPO_PATH, bytes: undefined };
const WORK_LAYER: ImportLayer = { label: WORK_PROFILE_LABEL, repoPath: PROFILE_REPO_PATH, bytes: bytes(PROFILE_TEXT) };
const SHELL_LAYERS: readonly ImportLayer[] = [SHARED_LAYER, ABSENT_LINUX_LAYER, WORK_LAYER];

describe("mergeImport with importStyle shell", () => {
  test("should name every later slot with a guarded line when a slot holds no file", () => {
    // Act
    const merged = mergeImport(SHELL_LAYERS, SHELL_NAME, LF, SHELL);

    // Assert
    expect(merged.ok && text(merged.value.local)).toBe(`${SHARED_TEXT}${SHELL_BLOCK}`);
  });

  test("should write a side file only for a layer that holds one", () => {
    // Act
    const merged = mergeImport(SHELL_LAYERS, SHELL_NAME, LF, SHELL);

    // Assert
    expect(merged.ok && merged.value.sideFiles.map((side) => side.name)).toEqual(["bashrc.work-1"]);
  });

  test("should write the side file's path straight under $HOME when the local file is in ~", () => {
    // Act
    const merged = mergeImport([SHARED_LAYER, WORK_LAYER], ".bashrc.{layer}", LF, SHELL_AT_HOME);

    // Assert
    expect(merged.ok && text(merged.value.local)).toBe(
      `${SHARED_TEXT}${SHELL_IMPORT_MARKER}\n${shellLine(".bashrc.work-1")}\n`,
    );
  });
});

describe("splitImport below the block", () => {
  test("should store lines below a shell block after the text above the marker", () => {
    // Arrange
    const local = bytes(`${SHARED_TEXT}${SHELL_BLOCK}\n${NVM_LINE}`);

    // Act
    const split = splitImport(local, SHELL_LAYERS, SHELL_NAME, SHELL);

    // Assert
    expect(split.base && text(split.base)).toBe(`${SHARED_TEXT}${NVM_LINE}`);
    expect(split.blockEdited).toBe(false);
  });

  test("should store a line below a markdown block as base text, not the block", () => {
    // Arrange
    const local = bytes(`${BLOCK_LOCAL_TEXT}added note\n`);

    // Act
    const split = splitImport(local, [BASE_LAYER, LINUX_LAYER], IMPORT_NAME);

    // Assert
    expect(split.base && text(split.base)).toBe(`${BASE_TEXT}added note\n`);
    expect(split.blockEdited).toBe(false);
  });

  test("should end a last line below the block with a newline when the file has none", () => {
    // Arrange
    const local = bytes(`${BLOCK_LOCAL_TEXT}added note`);

    // Act
    const split = splitImport(local, [BASE_LAYER, LINUX_LAYER], IMPORT_NAME);

    // Assert
    expect(split.base && text(split.base)).toBe(`${BASE_TEXT}added note\n`);
  });
});

describe("importUnchanged", () => {
  test("should be true when the base layer's last line sits below the block", () => {
    // Arrange
    const layers = [{ ...SHARED_LAYER, bytes: bytes(`${SHARED_TEXT}${NVM_LINE}`) }, ABSENT_LINUX_LAYER, WORK_LAYER];
    const local = bytes(`${SHARED_TEXT}${SHELL_BLOCK}${NVM_LINE}`.replaceAll("\n", "\r\n"));

    // Act
    const unchanged = importUnchanged(local, layers, SHELL_NAME, SHELL);

    // Assert
    expect(unchanged).toBe(true);
  });

  test("should be false when a line below the block is new", () => {
    // Arrange
    const local = bytes(`${SHARED_TEXT}${SHELL_BLOCK}${NVM_LINE}`);

    // Act
    const unchanged = importUnchanged(local, SHELL_LAYERS, SHELL_NAME, SHELL);

    // Assert
    expect(unchanged).toBe(false);
  });

  test("should be false when the block misses a slot's line", () => {
    // Arrange
    const local = bytes(`${SHARED_TEXT}${SHELL_IMPORT_MARKER}\n`);

    // Act
    const unchanged = importUnchanged(local, SHELL_LAYERS, SHELL_NAME, SHELL);

    // Assert
    expect(unchanged).toBe(false);
  });
});

describe("addedLines", () => {
  test("should give the lines the base text gained when every old line is still there in order", () => {
    // Act
    const added = addedLines("one\ntwo\n", "one\nnew a\ntwo\nnew b\n");

    // Assert
    expect(added).toBe("new a\nnew b\n");
  });

  test("should be undefined when a line was changed", () => {
    // Act
    const added = addedLines("one\ntwo\n", "one\n2\n");

    // Assert
    expect(added).toBeUndefined();
  });

  test("should be undefined when a line was removed", () => {
    // Act
    const added = addedLines("one\ntwo\n", "one\n");

    // Assert
    expect(added).toBeUndefined();
  });
});

interface RepoEntry {
  readonly file: string;
  readonly merge: string;
  readonly localPath?: string;
  readonly os?: readonly string[];
  readonly importName?: string;
  readonly importStyle?: "markdown" | "shell";
}

const REPO_CONFIG = JSON.parse(
  readFileSync(new URL("../../../sync-config.json", import.meta.url), "utf8"),
) as { readonly entries: readonly RepoEntry[] };

const SHELL_RC_ENTRIES = REPO_CONFIG.entries.filter(
  (entry) => entry.merge === "import" && entry.importStyle === "shell",
);

describe("the repo's shell rc entries", () => {
  test("should list the Linux and Windows .bashrc and the macOS .zshrc", () => {
    // Act
    const listed = SHELL_RC_ENTRIES.map((entry) => `${entry.os?.join(",")}:${entry.file}`);

    // Assert
    expect(listed.sort()).toEqual(["linux:shell/.bashrc", "macos:shell/.zshrc", "windows:shell/.bashrc"]);
  });

  test.each(SHELL_RC_ENTRIES.map((entry) => [`${entry.os?.join(",")} ${entry.file}`, entry] as const))(
    "should pull %s with a profile and machine block and push it back unchanged",
    (_label, entry) => {
      // Arrange
      const os = entry.os?.[0] ?? "";
      const repoPath = `dotfiles/${os}/${entry.file}`;
      const repoBytes = new Uint8Array(readFileSync(new URL(`../../../${repoPath}`, import.meta.url)));
      const layers: readonly ImportLayer[] = [
        { label: "base", repoPath: `dotfiles/common/${entry.file}`, bytes: undefined },
        { label: os, repoPath, bytes: repoBytes },
        { label: "work-1", repoPath: `profiles/work-1/${entry.file}`, bytes: undefined },
        { label: "wk1-laptop", repoPath: `machines/wk1-laptop/${entry.file}`, bytes: undefined },
      ];
      const lines = importStyleLines(entry.importStyle, entry.localPath ?? "");
      const importName = entry.importName ?? "";

      // Act
      const merged = mergeImport(layers, importName, os === "windows" ? CRLF : LF, lines);
      const local = merged.ok ? merged.value.local : new Uint8Array();

      // Assert
      expect(text(repoBytes)).not.toContain(SHELL_IMPORT_MARKER);
      expect(text(local)).toContain(`. "$HOME/${importName.replace("{layer}", "work-1")}"; fi`);
      expect(importUnchanged(local, layers, importName, lines)).toBe(true);
    },
  );
});

describe("keptSideText", () => {
  const SIDE = "if [ -d a ]; then\n  PATH=a:$PATH\nfi\n";
  const BLOCK = "\nif [ -d b ]; then\n  PATH=b:$PATH\nfi\n";

  test("should append the whole added run, blank line and closing fi included", () => {
    // Act
    const kept = keptSideText("shared\n", `shared\n${BLOCK}`, SIDE);

    // Assert
    expect(kept).toEqual({ ok: true, value: `${SIDE}${BLOCK}` });
  });

  test("should add nothing when the side file already ends with the added run", () => {
    // Act
    const kept = keptSideText("shared\n", `shared\n${BLOCK}`, `${SIDE}${BLOCK}`);

    // Assert
    expect(kept).toEqual({ ok: true, value: undefined });
  });

  test("should end a side file without a final newline before the added run", () => {
    // Act
    const kept = keptSideText("shared\n", "shared\nnvm\n", "old");

    // Assert
    expect(kept).toEqual({ ok: true, value: "old\nnvm\n" });
  });

  test("should refuse when a shared line was changed", () => {
    // Act
    const kept = keptSideText("shared\n", "changed\n", SIDE);

    // Assert
    expect(kept.ok).toBe(false);
  });
});
