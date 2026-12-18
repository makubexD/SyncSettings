import { describe, expect, test } from "bun:test";
import { renderList } from "./list.ts";

const LIVE = (name: string): { name: string; retired: boolean } => ({
  name,
  retired: false,
});

describe("renderList", () => {
  test("should list live names in code-unit order when the store is the clone", () => {
    expect(
      renderList(
        [LIVE("work1"), LIVE("Alpha"), { name: "old", retired: true }, LIVE("alpha")],
        { home: "repo", unknownLine: "Others: unknown." },
      ),
    ).toEqual({ stdout: ["Alpha", "alpha", "work1"], stderr: [] });
  });

  test("should end with the unknown line on stderr when the store is the state folder", () => {
    expect(
      renderList([LIVE("wk1-laptop")], {
        home: "state",
        unknownLine: "Others: unknown.",
      }),
    ).toEqual({ stdout: ["wk1-laptop"], stderr: ["Others: unknown."] });
  });

  test("should print no name when every one is retired", () => {
    expect(
      renderList([{ name: "old", retired: true }], {
        home: "repo",
        unknownLine: "Others: unknown.",
      }),
    ).toEqual({ stdout: [], stderr: [] });
  });
});
