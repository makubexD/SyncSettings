import { describe, expect, test } from "bun:test";
import { diffView } from "./diff-view.ts";
import type { DiffViewInput, ViewFile } from "./diff-view.ts";

const HEADER = {
  lastSync: { short: "a410994", date: "2026-11-29" },
  repo: { ref: "origin/master" as const, short: "8eb91fe" },
};

const BODY = ["  @@ -1 +1 @@", "  -repo line", "  +machine line"];

function file(overrides: Partial<ViewFile>): ViewFile {
  return {
    label: "OUT",
    path: "dotfiles/common/git/.gitconfig",
    local: "~/.gitconfig",
    bodies: [{ layer: undefined, lines: BODY }],
    ...overrides,
  };
}

function input(overrides: Partial<DiffViewInput>): DiffViewInput {
  return {
    header: HEADER,
    files: [],
    skipped: [],
    onlyGiven: false,
    pullOnly: false,
    ...overrides,
  };
}

describe("diffView", () => {
  test("prints one OUT file under its heading, with its body and the commands", () => {
    const view = diffView(input({ files: [file({})] }));

    expect(view.exit).toBe(3);
    expect(view.lines).toEqual([
      "  Last sync  : a410994 (2026-11-29)",
      "  Repo       : origin/master 8eb91fe",
      "",
      "  Changed on this machine, not in the repo yet (1)   + is this machine's",
      "",
      "    ~/.gitconfig",
      "      @@ -1 +1 @@",
      "      -repo line",
      "      +machine line",
      "",
      "  --------------------------------------------------",
      "",
      "  What you can do",
      "    mksync push                       send this machine's changes to the repo (opens a PR)",
      "    mksync pull --force ~/.gitconfig  put the repo's version back here (keeps a .bak)",
      "",
    ]);
  });

  test("prints the groups in order: repo, this machine, both, no sync", () => {
    const view = diffView(
      input({
        files: [
          file({ label: "?", path: "d/4", local: "~/4" }),
          file({ label: "BOTH", path: "d/3", local: "~/3" }),
          file({ label: "IN", path: "d/1", local: "~/1" }),
          file({ label: "OUT", path: "d/2", local: "~/2" }),
        ],
      }),
    );

    const headings = view.lines.filter((line) => /^ {2}[A-Z]/.test(line));
    expect(headings.slice(2, 6)).toEqual([
      "  Changed in the repo, not on this machine yet (1)   + is the repo's",
      "  Changed on this machine, not in the repo yet (1)   + is this machine's",
      "  Changed on both sides; you decide (1)   + is this machine's",
      "  Different from the repo; no sync recorded here yet (1)   + is this machine's",
    ]);
  });

  test("names <file> when a command covers more than one file", () => {
    const view = diffView(
      input({
        files: [
          file({ path: "d/a", local: "~/a" }),
          file({ label: "?", path: "d/b", local: "~/b" }),
        ],
      }),
    );

    expect(view.lines).toContain(
      "    mksync pull --force <file>  put the repo's version back here (keeps a .bak)",
    );
  });

  test("never suggests a push on a pull-only machine", () => {
    const view = diffView(
      input({ files: [file({ label: "BOTH" })], pullOnly: true }),
    );

    expect(view.lines.some((line) => line.includes("mksync push"))).toBe(false);
    expect(view.lines).toContain(
      "    mksync pull --force ~/.gitconfig  put the repo's version back here (keeps a .bak)",
    );
  });

  test("names the layer above each body of a layered file", () => {
    const view = diffView(
      input({
        files: [
          file({
            bodies: [
              { layer: "all machines", lines: BODY },
              { layer: "Windows machines", lines: BODY },
            ],
          }),
        ],
      }),
    );

    expect(view.lines.filter((line) => line.endsWith("machines"))).toEqual([
      "      all machines",
      "      Windows machines",
    ]);
  });

  test("says a change only in a private layer isn't shown", () => {
    const view = diffView(input({ files: [file({ bodies: [] })] }));

    expect(view.lines).toContain(
      "      the change is in a layer kept on this machine; not shown",
    );
  });

  test("agrees with no groups and no commands when nothing differs", () => {
    const view = diffView(input({}));

    expect(view.exit).toBe(0);
    expect(view.lines.slice(3)).toEqual([
      "  --------------------------------------------------",
      "",
      "  This machine and the repo agree.",
      "",
    ]);
  });

  test("keeps the SKIPPED lines and their summary, exit 3", () => {
    const view = diffView(
      input({
        skipped: [
          { label: "dotfiles/common/a.conf", placeholder: "<EMAIL>" },
        ] as DiffViewInput["skipped"],
      }),
    );

    expect(view.exit).toBe(3);
    expect(view.lines.at(-2)).toBe(
      "  1 file(s) need a value first; mksync push or pull asks for it.",
    );
    expect(view.lines.some((line) => line.includes("SKIPPED"))).toBe(true);
    expect(view.lines).not.toContain("  What you can do");
  });
});
