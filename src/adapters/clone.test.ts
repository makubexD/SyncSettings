import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CLONE_FILE,
  goneClone,
  locateClone,
  readRecordedClone,
  recordClone,
  sameFolder,
  UNKNOWN_CLONE,
  unknownClone,
} from "./clone.ts";

let root: string;
let clone: string;
let state: string;
let elsewhere: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mksync-clone-"));
  clone = join(root, "SyncSettings");
  state = join(root, "state");
  elsewhere = join(root, "elsewhere");
  mkdirSync(clone);
  mkdirSync(elsewhere);
  writeFileSync(join(clone, "sync-config.json"), "{}\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("locateClone", () => {
  test("the working folder's clone wins, and the recorded one is reported", () => {
    recordClone(state, join(root, "other"), undefined);

    const found = locateClone(join(clone), state);

    expect(found).toEqual({
      ok: true,
      repoRoot: clone,
      fromWorkingFolder: true,
      recorded: resolve(join(root, "other")),
    });
  });

  test("outside a clone, the recorded clone is used", () => {
    recordClone(state, clone, undefined);

    const found = locateClone(elsewhere, state);

    expect(found.ok && found.repoRoot).toBe(resolve(clone));
    expect(found.ok && found.fromWorkingFolder).toBe(false);
  });

  test("outside a clone with nothing recorded, the error says what to do", () => {
    expect(locateClone(elsewhere, state)).toEqual({
      ok: false,
      message: UNKNOWN_CLONE,
      none: true,
    });
  });

  test("a recorded folder with no config is gone", () => {
    const moved = join(root, "moved");
    recordClone(state, moved, undefined);

    expect(locateClone(elsewhere, state)).toEqual({
      ok: false,
      message: goneClone(resolve(moved)),
      none: false,
    });
  });
  test("should name setup as the step when setup asks", () => {
    expect(locateClone(elsewhere, undefined, "setup")).toEqual({
      ok: false,
      message: unknownClone("setup"),
      none: true,
    });
    expect(unknownClone("setup")).toBe(
      "ERROR: mksync can't find your SyncSettings clone. Go to the clone's folder and run mksync setup there; mksync remembers it.",
    );
  });

  test("a recorded folder inside a clone (not the clone itself) is gone", () => {
    const inner = join(clone, "dotfiles");
    mkdirSync(inner);
    recordClone(state, inner, undefined);

    expect(locateClone(elsewhere, state).ok).toBe(false);
  });

  test("with no state folder only the working folder counts", () => {
    expect(locateClone(elsewhere, undefined)).toEqual({
      ok: false,
      message: UNKNOWN_CLONE,
      none: true,
    });
  });
});

describe("recordClone", () => {
  test("writes the absolute path and a newline, creating the state folder", () => {
    recordClone(state, clone, undefined);

    expect(readFileSync(join(state, CLONE_FILE), "utf8")).toBe(
      `${resolve(clone)}\n`,
    );
    expect(readRecordedClone(state)).toBe(resolve(clone));
  });

  test("leaves the file alone when it already names the clone", () => {
    mkdirSync(state);
    writeFileSync(join(state, CLONE_FILE), `${clone}\r\n`);

    recordClone(state, clone, readRecordedClone(state));

    expect(readFileSync(join(state, CLONE_FILE), "utf8")).toBe(`${clone}\r\n`);
  });

  test("a write that fails is dropped without a throw", () => {
    // A file where the state folder should be makes mkdir fail.
    const blocked = join(root, "blocked");
    writeFileSync(blocked, "");

    expect(() => recordClone(blocked, clone, undefined)).not.toThrow();
  });
});

describe("sameFolder", () => {
  test("Windows paths compare without case", () => {
    expect(sameFolder("C:/Users/Me/Repo", "c:/users/me/repo", "win32")).toBe(
      true,
    );
  });

  test("other systems compare with case", () => {
    expect(sameFolder("/home/Me/repo", "/home/me/repo", "linux")).toBe(false);
  });
});

describe("readRecordedClone", () => {
  test("an empty file records nothing", () => {
    mkdirSync(state);
    writeFileSync(join(state, CLONE_FILE), "\n");

    expect(readRecordedClone(state)).toBeUndefined();
  });
});
