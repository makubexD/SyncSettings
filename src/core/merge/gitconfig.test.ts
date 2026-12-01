import { describe, expect, test } from "bun:test";
import type { LayerName } from "../layers/select.ts";
import {
  GITCONFIG_MERGE,
  addGitRemoval,
  decodedGitText,
  gitConfigJson,
  moveGitKey,
  restoreGitKey,
  revertGitKey,
  sameGitConfig,
  setsNoGitKey,
} from "./gitconfig.ts";
import type { JsonLayer } from "./json.ts";
import { strategyFor } from "./strategy.ts";
import type {
  LayerFile,
  LayerSlot,
  MergeContext,
  SplitContext,
  SplitResult,
} from "./types.ts";

const LF: MergeContext = { eol: "\n" };

const CRLF: MergeContext = { eol: "\r\n" };

const BASE_PATH = "dotfiles/common/git/gitconfig";

const OS_PATH = "dotfiles/linux/git/gitconfig";

const PROFILE_PATH = "profiles/work-1/git/gitconfig";

const SLOTS: readonly LayerSlot[] = [
  { name: "base", repoPath: BASE_PATH },
  { name: "os", repoPath: OS_PATH },
  { name: "profile", repoPath: PROFILE_PATH },
];

const EDITOR_VIM = "[user]\n\tname = A\n[core]\n\teditor = vim\n";

const HELPER_BASE =
  '[credential "https://github.com"]\n\thelper = \n\thelper = !gh auth git-credential\n\tusername = u\n';

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function text(value: Uint8Array): string {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(value);
}

function layer(repoPath: string, content: string): LayerFile {
  return { repoPath, bytes: bytes(content) };
}

function merged(
  layers: readonly LayerFile[],
  context: MergeContext = LF,
): string {
  const result = GITCONFIG_MERGE.merge(layers, context);
  if (!result.ok) {
    throw new Error(`expected a merge: ${result.error}`);
  }
  return text(result.value);
}

function splitContext(overrides: Partial<SplitContext> = {}): SplitContext {
  return {
    writeRepoPath: BASE_PATH,
    slots: SLOTS,
    hasRecord: true,
    ...overrides,
  };
}

function split(
  local: string,
  layers: readonly LayerFile[],
  context: SplitContext = splitContext(),
): SplitResult {
  const result = GITCONFIG_MERGE.split(bytes(local), layers, context);
  if (!result.ok) {
    throw new Error(`expected a split: ${result.error}`);
  }
  return result.value;
}

function changedTexts(result: SplitResult): Readonly<Record<string, string>> {
  return Object.fromEntries(
    result.changes.map((change) => [change.repoPath, text(change.bytes)]),
  );
}

describe("GITCONFIG_MERGE.merge", () => {
  test("should be the strategy for merge gitconfig", () => {
    expect(strategyFor("gitconfig")).toBe(GITCONFIG_MERGE);
  });

  test("should give a one-layer entry that layer's bytes", () => {
    expect(merged([layer(BASE_PATH, HELPER_BASE)])).toBe(HELPER_BASE);
  });

  test("should replace a key in place when a later layer sets it", () => {
    const result = merged([
      layer(BASE_PATH, EDITOR_VIM),
      layer(OS_PATH, "[core]\n\teditor = code\n"),
    ]);

    expect(result).toBe("[user]\n\tname = A\n[core]\n\teditor = code\n");
  });

  test("should replace every line of a key when a later layer sets it once", () => {
    const result = merged([
      layer(BASE_PATH, HELPER_BASE),
      layer(
        PROFILE_PATH,
        '[credential "https://github.com"]\n\thelper = manager\n',
      ),
    ]);

    expect(result).toBe(
      '[credential "https://github.com"]\n\thelper = manager\n\tusername = u\n',
    );
  });

  test("should take every line of a key out when a later layer removes it", () => {
    const result = merged([
      layer(BASE_PATH, HELPER_BASE),
      layer(
        PROFILE_PATH,
        '[credential "https://github.com"]\n\t#mksync:remove helper\n',
      ),
    ]);

    expect(result).toBe('[credential "https://github.com"]\n\tusername = u\n');
  });

  test("should add a new key at the end of its section, before the next section's comments", () => {
    const result = merged([
      layer(
        BASE_PATH,
        "[core]\n\teditor = vim\n\n# ===== USER =====\n[user]\n\tname = A\n",
      ),
      layer(OS_PATH, "[core]\n\tautocrlf = input\n"),
    ]);

    expect(result).toBe(
      "[core]\n\teditor = vim\n\tautocrlf = input\n\n# ===== USER =====\n[user]\n\tname = A\n",
    );
  });

  test("should add a new section with its comments at the end and drop the layer's other comments", () => {
    const result = merged([
      layer(BASE_PATH, "[core]\n\teditor = vim\n"),
      layer(
        OS_PATH,
        "# os layer\n[core]\n\teditor = code ; mine\n# ===== PULL =====\n[pull]\n\trebase = true\n",
      ),
    ]);

    expect(result).toBe(
      "[core]\n\teditor = code ; mine\n# ===== PULL =====\n[pull]\n\trebase = true\n",
    );
  });

  test("should keep the last layer's value when two later layers set one key", () => {
    const result = merged([
      layer(BASE_PATH, "[core]\n\teditor = vim\n"),
      layer(OS_PATH, "[core]\n\teditor = code\n"),
      layer(PROFILE_PATH, "[core]\n\teditor = nano\n"),
    ]);

    expect(result).toBe("[core]\n\teditor = nano\n");
  });

  test("should write CRLF on Windows", () => {
    expect(merged([layer(BASE_PATH, "[core]\n\teditor = vim\n")], CRLF)).toBe(
      "[core]\r\n\teditor = vim\r\n",
    );
  });

  test("should stop with the layer and line when a layer isn't git config", () => {
    const result = GITCONFIG_MERGE.merge([layer(OS_PATH, "k = v\n")], LF);

    expect(result).toEqual({
      ok: false,
      error: `not valid git config ${OS_PATH}: line 1: a key comes before any section header`,
    });
  });
});

describe("sameGitConfig", () => {
  test("should be true when files differ only in comments, blank lines and spacing", () => {
    const local =
      "# my machine\n[user]\n    name=A\n\n[core]\n\teditor = vim   ; the default\n";

    expect(sameGitConfig(bytes(local), bytes(EDITOR_VIM))).toBe(true);
  });

  test("should be false when a key's value differs", () => {
    const local = "[user]\n\tname = A\n[core]\n\teditor = code\n";

    expect(sameGitConfig(bytes(local), bytes(EDITOR_VIM))).toBe(false);
  });
});

describe("sameGitConfig markers", () => {
  const WITH_MARKER = `${EDITOR_VIM}[user]\n\t#mksync:remove name\n`;

  test("should be false when only a #mksync:remove line differs", () => {
    expect(sameGitConfig(bytes(WITH_MARKER), bytes(EDITOR_VIM))).toBe(false);
  });

  test("should be true when the same markers sit in another order or place", () => {
    const other = `[user]\n\t#mksync:remove name\n${EDITOR_VIM}`;

    expect(sameGitConfig(bytes(WITH_MARKER), bytes(other))).toBe(true);
  });
});

describe("gitConfigJson", () => {
  test("should give one value per key line and an array for a repeated key", () => {
    const value = gitConfigJson(bytes(`${HELPER_BASE}[core]\n\tbare\n`));

    expect(value).toEqual({
      kind: "object",
      entries: new Map([
        [
          'credential "https://github.com".helper',
          {
            kind: "array",
            items: [
              { kind: "string", value: "" },
              { kind: "string", value: "!gh auth git-credential" },
            ],
          },
        ],
        [
          'credential "https://github.com".username',
          { kind: "string", value: "u" },
        ],
        ["core.bare", { kind: "bool", value: true }],
      ]),
    });
  });
});

describe("GITCONFIG_MERGE.split", () => {
  test("should change nothing when the local file differs only in comments", () => {
    const local =
      "# my machine\n[user]\n    name=A\n[core]\n\teditor = vim ; x\n";

    expect(split(local, [layer(BASE_PATH, EDITOR_VIM)]).changes).toEqual([]);
  });

  test("should send a changed key to the layer that holds it, in place", () => {
    const result = split("[user]\n\tname = A\n[core]\n\teditor = code\n", [
      layer(BASE_PATH, EDITOR_VIM),
    ]);

    expect(changedTexts(result)).toEqual({
      [BASE_PATH]: "[user]\n\tname = A\n[core]\n\teditor = code\n",
    });
  });

  test("should send a changed key to the latest layer that sets it", () => {
    const result = split("[core]\n\teditor = nano\n", [
      layer(BASE_PATH, "[core]\n\teditor = vim\n"),
      layer(OS_PATH, "[core]\n\teditor = code\n"),
    ]);

    expect(changedTexts(result)).toEqual({
      [OS_PATH]: "[core]\n\teditor = nano\n",
    });
  });

  test("should send a new key to its destination's layer, with its section header", () => {
    const destinations = new Map<string, LayerName>([
      ["pull.rebase", "profile"],
    ]);

    const result = split(
      "[core]\n\teditor = vim\n[pull]\n\trebase = true\n",
      [layer(BASE_PATH, "[core]\n\teditor = vim\n")],
      splitContext({ destinations }),
    );

    expect(changedTexts(result)).toEqual({
      [PROFILE_PATH]: "[pull]\n\trebase = true\n",
    });
  });

  test("should send a new key to the one layer when the machine has no record", () => {
    const result = split(
      "[core]\n\teditor = vim\n\tautocrlf = input\n",
      [layer(BASE_PATH, "[core]\n\teditor = vim\n")],
      splitContext({ hasRecord: false }),
    );

    expect(changedTexts(result)).toEqual({
      [BASE_PATH]: "[core]\n\teditor = vim\n\tautocrlf = input\n",
    });
  });

  test("should give a new setting and change nothing when a new key has no destination", () => {
    const result = split("[core]\n\teditor = code\n[pull]\n\trebase = true\n", [
      layer(BASE_PATH, "[core]\n\teditor = vim\n"),
    ]);

    expect(result.changes).toEqual([]);
    expect(result.newSettings).toEqual([
      { path: "pull.rebase", value: { kind: "string", value: "true" } },
    ]);
  });

  test("should take a removed key out of the layer holding it on personal", () => {
    const result = split(
      "[user]\n\tname = A\n",
      [layer(BASE_PATH, EDITOR_VIM)],
      splitContext({ slots: [{ name: "base", repoPath: BASE_PATH }] }),
    );

    expect(changedTexts(result)).toEqual({
      [BASE_PATH]: "[user]\n\tname = A\n[core]\n",
    });
  });

  test("should give a work profile's removal as a change to the shared layer for push to ask about", () => {
    const result = split(
      '[credential "https://github.com"]\n\tusername = u\n[core]\n\teditor = vim\n',
      [
        layer(BASE_PATH, HELPER_BASE),
        layer(PROFILE_PATH, "[core]\n\teditor = vim\n"),
      ],
    );

    expect(changedTexts(result)).toEqual({
      [BASE_PATH]: '[credential "https://github.com"]\n\tusername = u\n',
    });
  });

  test("should send a key a marker removed, set again, to the marker's layer and drop the marker", () => {
    const result = split(
      '[credential "https://github.com"]\n\thelper = manager\n\tusername = u\n',
      [
        layer(BASE_PATH, HELPER_BASE),
        layer(
          PROFILE_PATH,
          '[credential "https://github.com"]\n\t#mksync:remove helper\n',
        ),
      ],
    );

    expect(changedTexts(result)).toEqual({
      [PROFILE_PATH]: '[credential "https://github.com"]\n\thelper = manager\n',
    });
  });

  test("should write a whole new file when no layer holds one", () => {
    const result = split("[core]\n\teditor = vim\n", []);

    expect(changedTexts(result)).toEqual({
      [BASE_PATH]: "[core]\n\teditor = vim\n",
    });
  });

  test("should compare the sanitized local file with the layers", () => {
    const sanitize = (local: Uint8Array): Uint8Array =>
      bytes(text(local).replace("Real Name", "<YOUR_NAME>"));

    const result = split(
      "[user]\n\tname = Real Name\n",
      [layer(BASE_PATH, "[user]\n\tname = <YOUR_NAME>\n")],
      splitContext({ sanitize }),
    );

    expect(result.changes).toEqual([]);
  });
});

const HELPER_PATH = 'credential "https://github.com".helper';

const HELPER_MARKER =
  '[credential "https://github.com"]\n\t#mksync:remove helper\n';

describe("addGitRemoval", () => {
  test("should write the section header and the marker when the layer has no file", () => {
    // Act
    const marked = addGitRemoval(undefined, bytes(HELPER_BASE), HELPER_PATH);

    // Assert
    expect(marked === undefined ? undefined : text(marked)).toBe(HELPER_MARKER);
  });

  test("should put the marker at the end of a section the layer has", () => {
    // Arrange
    const layer = bytes(
      '[credential "https://github.com"]\r\n\tusername = w\r\n[core]\r\n\teditor = code',
    );

    // Act
    const marked = addGitRemoval(layer, bytes(HELPER_BASE), HELPER_PATH);

    // Assert
    expect(marked === undefined ? undefined : text(marked)).toBe(
      '[credential "https://github.com"]\r\n\tusername = w\r\n\t#mksync:remove helper\r\n[core]\r\n\teditor = code\r\n',
    );
  });

  test("should leave the layer as it is when it already removes the key", () => {
    // Act
    const marked = addGitRemoval(
      bytes(HELPER_MARKER),
      bytes(HELPER_BASE),
      HELPER_PATH,
    );

    // Assert
    expect(marked === undefined ? undefined : text(marked)).toBe(HELPER_MARKER);
  });

  test("should give nothing when the repo's text lacks the key", () => {
    // Act
    const marked = addGitRemoval(undefined, bytes(EDITOR_VIM), HELPER_PATH);

    // Assert
    expect(marked).toBeUndefined();
  });
});

describe("restoreGitKey", () => {
  test("should put every line of the key back in its section", () => {
    // Arrange
    const current = bytes(
      '[credential "https://github.com"]\n\tusername = u\n',
    );

    // Act
    const restored = restoreGitKey(current, bytes(HELPER_BASE), HELPER_PATH);

    // Assert
    expect(restored === undefined ? undefined : text(restored)).toBe(
      '[credential "https://github.com"]\n\tusername = u\n\thelper = \n\thelper = !gh auth git-credential\n',
    );
  });

  test("should bring the section back when the layer lost it", () => {
    // Act
    const restored = restoreGitKey(
      bytes(EDITOR_VIM),
      bytes(HELPER_BASE),
      HELPER_PATH,
    );

    // Assert
    expect(restored === undefined ? undefined : text(restored)).toBe(
      `${EDITOR_VIM}[credential "https://github.com"]\n\thelper = \n\thelper = !gh auth git-credential\n`,
    );
  });

  test("should give nothing when the layer isn't git config", () => {
    // Act
    const restored = restoreGitKey(
      bytes("not git config\n"),
      bytes(HELPER_BASE),
      HELPER_PATH,
    );

    // Assert
    expect(restored).toBeUndefined();
  });
});

describe("GITCONFIG_MERGE review fixes", () => {
  test("should end an inserted key with a line ending when the local file has none", () => {
    // Arrange
    const layers = [layer(BASE_PATH, "[s]\n\tk = 0\n\tz = 3\n")];

    // Act
    const result = split("[s]\n\tz = 3\n\tk = 1", layers);

    // Assert
    expect(changedTexts(result)).toEqual({
      [BASE_PATH]: "[s]\n\tk = 1\n\tz = 3\n",
    });
  });

  test("should leave a later layer's byte order mark behind when its section moves", () => {
    // Act
    const result = merged([
      layer(BASE_PATH, "[a]\n\tx = 1\n"),
      layer(OS_PATH, "\uFEFF[b]\n\ty = 2\n"),
    ]);

    // Assert
    expect(result).toBe("[a]\n\tx = 1\n[b]\n\ty = 2\n");
  });

  test("should end with a line ending when the base does and a later layer doesn't", () => {
    // Act
    const result = merged([
      layer(BASE_PATH, "[a]\n\tx = 1\n"),
      layer(OS_PATH, "[b]\n\ty = 2"),
    ]);

    // Assert
    expect(result).toBe("[a]\n\tx = 1\n[b]\n\ty = 2\n");
  });

  test("should refuse a layer that isn't valid UTF-8", () => {
    // Arrange
    const latin1 = new Uint8Array([
      ...bytes("[user]\n\tname = Jos"),
      0xe9,
      0x0a,
    ]);

    // Act
    const result = GITCONFIG_MERGE.merge(
      [{ repoPath: BASE_PATH, bytes: latin1 }],
      LF,
    );

    // Assert
    expect(result).toEqual({
      ok: false,
      error: `not valid git config ${BASE_PATH}: not valid UTF-8`,
    });
  });

  test("should leave a value a later marker hides when the local file drops the key", () => {
    // Arrange
    const layers = [
      layer(BASE_PATH, "[a]\n\ty = 0\n\tx = 1\n"),
      layer(OS_PATH, "[a]\n\t#mksync:remove x\n"),
      layer(PROFILE_PATH, "[a]\n\tx = 2\n"),
    ];

    // Act
    const result = split("[a]\n\ty = 0\n", layers);

    // Assert
    expect(changedTexts(result)).toEqual({ [PROFILE_PATH]: "[a]\n" });
  });

  test("should add a second marker after the first", () => {
    // Arrange
    const original = bytes("[u]\n\ta = 1\n\tb = 2\n");
    const first = addGitRemoval(undefined, original, "u.a");

    // Act
    const second =
      first === undefined ? undefined : addGitRemoval(first, original, "u.b");

    // Assert
    expect(second === undefined ? undefined : text(second)).toBe(
      "[u]\n\t#mksync:remove a\n\t#mksync:remove b\n",
    );
  });
});

const MACHINE_PATH = "machines/wk1-laptop/git/gitconfig";

const ALIAS_CO = "[alias]\n\tco = checkout\n";

/** Move slots in layer order: base, os, profile, machine; undefined is a
 * slot with no file. */
function moveSlots(
  base?: string,
  os?: string,
  profile?: string,
  machine?: string,
): readonly JsonLayer[] {
  const slot = (
    name: LayerName,
    repoPath: string,
    content: string | undefined,
  ): JsonLayer => ({
    name,
    repoPath,
    bytes: content === undefined ? undefined : bytes(content),
  });
  return [
    slot("base", BASE_PATH, base),
    slot("os", OS_PATH, os),
    slot("profile", PROFILE_PATH, profile),
    slot("machine", MACHINE_PATH, machine),
  ];
}

/** Each slot's text after a move that must succeed; undefined: no file. */
function moved(
  slots: readonly JsonLayer[],
  path: string,
  from: LayerName,
  to: LayerName,
): readonly (string | undefined)[] {
  const result = moveGitKey(slots, path, from, to);
  if (!result.ok) {
    throw new Error(`expected a move: ${result.error}`);
  }
  return result.value.map((slot) =>
    slot.bytes === undefined ? undefined : text(slot.bytes),
  );
}

describe("moveGitKey", () => {
  test("should write the section header and the key when a narrower slot has no file", () => {
    const after = moved(
      moveSlots("[user]\n\tname = A\n[alias]\n\tst = status -sb\n"),
      "alias.st",
      "base",
      "profile",
    );

    expect(after).toEqual([
      "[user]\n\tname = A\n[alias]\n\tst = status -sb\n",
      undefined,
      "[alias]\n\tst = status -sb\n",
      undefined,
    ]);
  });

  test("should put the key at its section's end when the narrower slot has the section", () => {
    const after = moved(
      moveSlots(
        ALIAS_CO,
        undefined,
        "[alias]\n\tst = status\n# end\n[core]\n\teditor = vim\n",
      ),
      "alias.co",
      "base",
      "profile",
    );

    expect(after[2]).toBe(
      "[alias]\n\tst = status\n\tco = checkout\n# end\n[core]\n\teditor = vim\n",
    );
  });

  test("should drop the target's marker for the key when it moves narrower", () => {
    const after = moved(
      moveSlots(
        ALIAS_CO,
        undefined,
        "[alias]\n\t#mksync:remove co\n",
        "[alias]\n\tco = co\n",
      ),
      "alias.co",
      "base",
      "profile",
    );

    expect(after[2]).toBe(ALIAS_CO);
  });

  test("should replace the target's lines in place when it already sets the key", () => {
    const after = moved(
      moveSlots(
        ALIAS_CO,
        undefined,
        "[alias]\n\tco = old\n\tst = status\n",
        "[alias]\n\tco = co\n",
      ),
      "alias.co",
      "base",
      "profile",
    );

    expect(after[0]).toBe(ALIAS_CO);
    expect(after[2]).toBe("[alias]\n\tco = checkout\n\tst = status\n");
  });

  test("should take the key out of the source when it moves wider", () => {
    const after = moved(
      moveSlots(
        "[user]\n\tname = A\n[alias]\n\tst = status\n",
        "[alias]\n\tco = switch\n\tlg = log\n",
      ),
      "alias.co",
      "os",
      "base",
    );

    expect(after.slice(0, 2)).toEqual([
      "[user]\n\tname = A\n[alias]\n\tst = status\n\tco = switch\n",
      "[alias]\n\tlg = log\n",
    ]);
  });

  test("should drop an emptied section's header but keep its comments when it moves wider", () => {
    const after = moved(
      moveSlots(
        "[user]\n\tname = A\n",
        "[core]\n\teditor = vim\n[alias]\n\t# git co\n\tco = checkout\n",
      ),
      "alias.co",
      "os",
      "base",
    );

    expect(after.slice(0, 2)).toEqual([
      "[user]\n\tname = A\n[alias]\n\tco = checkout\n",
      "[core]\n\teditor = vim\n\t# git co\n",
    ]);
  });

  test("should keep the key in the source when a slot between sets it", () => {
    const after = moved(
      moveSlots("[user]\n\tname = A\n", ALIAS_CO, "[alias]\n\tco = switch\n"),
      "alias.co",
      "profile",
      "base",
    );

    expect(after.slice(0, 3)).toEqual([
      "[user]\n\tname = A\n[alias]\n\tco = switch\n",
      ALIAS_CO,
      "[alias]\n\tco = switch\n",
    ]);
  });

  test("should refuse when a slot between sets the key differently", () => {
    const result = moveGitKey(
      moveSlots(ALIAS_CO, "[alias]\n\tco = co\n", "[alias]\n\tco = switch\n"),
      "alias.co",
      "base",
      "profile",
    );

    expect(result).toEqual({
      ok: false,
      error: "moving alias.co to profile would change the merged result",
    });
  });

  test("should refuse when a slot between removes the key with a marker", () => {
    const result = moveGitKey(
      moveSlots(
        ALIAS_CO,
        "[alias]\n\t#mksync:remove co\n",
        "[alias]\n\tco = switch\n",
      ),
      "alias.co",
      "profile",
      "base",
    );

    expect(result).toEqual({
      ok: false,
      error: "moving alias.co to base would change the merged result",
    });
  });

  test("should move every line of a multi-value key", () => {
    const after = moved(
      moveSlots(undefined, HELPER_BASE),
      'credential "https://github.com".helper',
      "os",
      "base",
    );

    expect(after.slice(0, 2)).toEqual([
      '[credential "https://github.com"]\n\thelper = \n\thelper = !gh auth git-credential\n',
      '[credential "https://github.com"]\n\tusername = u\n',
    ]);
  });

  test("should refuse a slot git can't read", () => {
    const result = moveGitKey(
      moveSlots(ALIAS_CO, "[alias\n"),
      "alias.co",
      "base",
      "profile",
    );

    expect(result).toEqual({
      ok: false,
      error: `not valid git config: ${OS_PATH}`,
    });
  });

  test("should leave the slots as they are when the layer is the same", () => {
    const slots = moveSlots(ALIAS_CO);

    expect(moveGitKey(slots, "alias.co", "base", "base")).toEqual({
      ok: true,
      value: slots,
    });
  });
});

describe("moveGitKey byte order mark", () => {
  test("should keep the byte order mark when a wider move drops the first header", () => {
    const after = moved(
      moveSlots(
        "[user]\n\tname = A\n",
        "\uFEFF[alias]\n\tco = checkout\n[core]\n\teditor = vim\n",
      ),
      "alias.co",
      "os",
      "base",
    );

    expect(after[1]).toBe("\uFEFF[core]\n\teditor = vim\n");
  });
});

describe("revertGitKey", () => {
  const REPO_WITH_MARKER =
    "[alias]\n\t#mksync:remove co\n[core]\n\teditor = vim\n\tpager = less\n";
  const PLANNED = "[alias]\n\tco = checkout\n[core]\n\teditor = vim\n";

  function reverted(
    current: string,
    original: string | undefined,
    path: string,
  ): string | undefined {
    const result = revertGitKey(
      bytes(current),
      original === undefined ? undefined : bytes(original),
      path,
    );
    return result === undefined ? undefined : text(result);
  }

  test("should put back the repo's removal marker the split dropped", () => {
    const after = reverted(PLANNED, REPO_WITH_MARKER, "alias.co");

    expect(after).toBe(
      "[core]\n\teditor = vim\n[alias]\n\t#mksync:remove co\n",
    );
  });

  test("should put the marker in the section the layer already has", () => {
    const after = reverted(
      "[alias]\n\tst = status\n[core]\n\teditor = vim\n",
      REPO_WITH_MARKER,
      "alias.co",
    );

    expect(after).toBe(
      "[alias]\n\tst = status\n\t#mksync:remove co\n[core]\n\teditor = vim\n",
    );
  });

  test("should leave a layer that already has the marker as it is", () => {
    const after = reverted(REPO_WITH_MARKER, REPO_WITH_MARKER, "alias.co");

    expect(after).toBe(REPO_WITH_MARKER);
  });

  test("should take out a key the repo doesn't hold", () => {
    const after = reverted(PLANNED, "[core]\n\teditor = vim\n", "alias.co");

    expect(after).toBe("[core]\n\teditor = vim\n");
  });

  test("should take the key out of a layer the repo has no file for", () => {
    const after = reverted("[alias]\n\tco = checkout\n", undefined, "alias.co");

    expect(after).toBe("");
  });

  test("should restore the repo's value of a key", () => {
    const after = reverted(
      "[alias]\n\tco = switch\n",
      "[alias]\n\tco = checkout\n",
      "alias.co",
    );

    expect(after).toBe("[alias]\n\tco = checkout\n");
  });

  test("should answer nothing when git can't read a text", () => {
    expect(reverted("[alias\n", PLANNED, "alias.co")).toBeUndefined();
    expect(reverted(PLANNED, "[alias\n", "alias.co")).toBeUndefined();
  });
});

describe("setsNoGitKey", () => {
  test.each([
    ["an empty text", "", true],
    ["comments and blank lines", "# note\n\n; more\n", true],
    ["a header alone", "[alias]\n", true],
    ["a key", "[alias]\n\tco = checkout\n", false],
    ["a removal marker", "[alias]\n\t#mksync:remove co\n", false],
    ["a text git can't read", "[alias\n", false],
  ])("should be %s: %s", (_label, content, expected) => {
    expect(setsNoGitKey(bytes(content))).toBe(expected);
  });
});

describe("decodedGitText", () => {
  test("should print one line per key with git's decoded value", () => {
    const text =
      '[alias]\n\tx = "a""b" # note\n\ty = c\\\nd\n\tz\n[url "h\\q/"]\n\tk = v\n';
    expect(decodedGitText(text)).toBe(
      [
        "alias",
        'url "hq/"',
        "alias.x = ab",
        "alias.y = cd",
        "alias.z",
        'url "hq/".k = v',
      ].join("\n"),
    );
  });

  test("should keep a header with no key and a remove marker in the text", () => {
    const text = '[url "gw.exa\\mple/"]\n[core]\n\t#mksync:remove editor\n';

    expect(decodedGitText(text)).toBe(
      ['url "gw.example/"', "core", "core.editor (removed)"].join("\n"),
    );
  });

  test("should return the text as it is when git can't read it", () => {
    expect(decodedGitText("[alias\n")).toBe("[alias\n");
  });
});

describe("moveGitKey errors", () => {
  test("should escape a control character in the path when no layer sets the key", () => {
    const result = moveGitKey(
      moveSlots("[user]\n\tname = A\n"),
      'x "a\u001bb".k',
      "base",
      "profile",
    );

    expect(result).toEqual({
      ok: false,
      error: 'no value at x "a\\u{1b}b".k',
    });
  });

  test("should name the key as the label when one is given", () => {
    const result = moveGitKey(
      moveSlots(ALIAS_CO, "[alias]\n\t#mksync:remove co\n"),
      "alias.co",
      "base",
      "profile",
      "LISTED",
    );

    expect(result.ok ? "" : result.error).toContain("LISTED");
  });
});
