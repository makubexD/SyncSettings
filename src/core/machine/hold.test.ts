import { describe, expect, test } from "bun:test";
import { addHeld, removeHeld } from "./hold.ts";
import type { HeldItem } from "./record.ts";

const WHOLE_GITCONFIG: HeldItem = { file: "git/.gitconfig" };
const ALIAS_CO: HeldItem = { file: "git/.gitconfig", key: "alias.co" };
const MODEL: HeldItem = { file: "claude/settings.json", key: "model" };

describe("addHeld", () => {
  test("should add a new item in the contract's order", () => {
    expect(addHeld([ALIAS_CO], MODEL)).toEqual({
      outcome: "added",
      held: [MODEL, ALIAS_CO],
    });
  });

  test("should report an item already held", () => {
    expect(addHeld([MODEL], MODEL)).toEqual({
      outcome: "already",
      held: [MODEL],
    });
  });

  test("should report a key its whole file already holds", () => {
    expect(addHeld([WHOLE_GITCONFIG], ALIAS_CO)).toEqual({
      outcome: "covered",
      held: [WHOLE_GITCONFIG],
    });
  });

  test("should keep a file's key holds when the whole file is held", () => {
    expect(addHeld([ALIAS_CO], WHOLE_GITCONFIG)).toEqual({
      outcome: "added",
      held: [WHOLE_GITCONFIG, ALIAS_CO],
    });
  });
});

describe("removeHeld", () => {
  test("should remove a held item", () => {
    expect(removeHeld([MODEL, ALIAS_CO], MODEL)).toEqual({
      outcome: "removed",
      held: [ALIAS_CO],
    });
  });

  test("should report an item that isn't held", () => {
    expect(removeHeld([MODEL], ALIAS_CO)).toEqual({
      outcome: "absent",
      held: [MODEL],
    });
  });

  test("should not remove a key that only its whole-file hold covers", () => {
    expect(removeHeld([WHOLE_GITCONFIG], ALIAS_CO)).toEqual({
      outcome: "absent",
      held: [WHOLE_GITCONFIG],
    });
  });
});
