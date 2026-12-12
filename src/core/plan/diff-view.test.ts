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
    bodies: [{ layer: undefined, lines: BODY, endingsDiffer: false }],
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
      "  Changed on this machine, not in the repo yet (1)   (+ this machine, - the repo)",
      "",
      "    ~/.gitconfig",
      "      @@ -1 +1 @@",
      "      -repo line",
      "      +machine line",
      "",
      "  --------------------------------------------------",
      "",
      "  What you can do",
      "    mksync push ~/.gitconfig          send this file to the repo (opens a PR)",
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
      "  Changed in the repo, not on this machine yet (1)   (+ the repo, - this machine)",
      "  Changed on this machine, not in the repo yet (1)   (+ this machine, - the repo)",
      "  Changed on both sides; you decide (1)   (+ this machine, - the repo)",
      "  Different from the repo; no sync recorded here yet (1)   (+ this machine, - the repo)",
    ]);
  });

  test("names each file in its own runnable row when a command covers several", () => {
    const view = diffView(
      input({
        files: [
          file({ path: "d/a", local: "~/a" }),
          file({ label: "?", path: "d/b", local: "~/b" }),
        ],
      }),
    );

    const width = "mksync pull --force ~/a".length + 2;
    expect(view.lines).toContain(
      `    ${"mksync push".padEnd(width)}send this machine's changes to the repo (opens a PR)`,
    );
    expect(view.lines).toContain(
      `    ${"mksync pull --force ~/a".padEnd(width)}put the repo's version back here (keeps a .bak)`,
    );
    expect(view.lines).toContain(
      `    ${"mksync pull --force ~/b".padEnd(width)}put the repo's version back here (keeps a .bak)`,
    );
    expect(view.lines.some((line) => line.includes("PATH"))).toBe(false);
  });

  test("names the repo's files to pull when another file blocks a plain pull", () => {
    const view = diffView(
      input({
        files: [
          file({ label: "IN", path: "dotfiles/common/a", local: "~/a" }),
          file({ label: "BOTH", path: "dotfiles/common/b", local: "~/b" }),
        ],
      }),
    );

    expect(view.lines).toContain(
      "    mksync pull ~/a          take this file from the repo",
    );
    expect(
      view.lines.some((line) => line.includes("take the repo's changes")),
    ).toBe(false);
  });

  test("says when lines differ only in their line endings", () => {
    const view = diffView(
      input({
        files: [
          file({
            bodies: [{ layer: undefined, lines: BODY, endingsDiffer: true }],
          }),
        ],
      }),
    );

    expect(view.lines).toContain(
      "      (some lines differ only in their line endings: Windows CRLF on one side, LF on the other)",
    );
  });

  test("uses PATH and explains it past the row limit", () => {
    const files = ["1", "2", "3", "4", "5", "6"].map((n) =>
      file({ path: `d/${n}`, local: `~/${n}` }),
    );

    const view = diffView(input({ files }));

    expect(view.lines.filter((line) => line.includes("pull --force"))).toEqual([
      "    mksync pull --force PATH  put the repo's version back here (keeps a .bak)",
    ]);
    expect(view.lines).toContain("    (PATH is one of the files listed above)");
  });

  test("quotes a path with a space in the commands", () => {
    const view = diffView(
      input({
        files: [
          file({
            local: "~/Library/Application Support/Code/User/settings.json",
          }),
        ],
      }),
    );

    expect(
      view.lines.some((line) =>
        line.includes(
          'mksync pull --force "~/Library/Application Support/Code/User/settings.json"',
        ),
      ),
    ).toBe(true);
  });

  test("puts the repo's version back before it offers to replace the repo's, for BOTH", () => {
    const view = diffView(input({ files: [file({ label: "BOTH" })] }));
    const pull = view.lines.findIndex((line) => line.includes("pull --force"));
    const push = view.lines.findIndex((line) => line.includes("push --force"));

    expect(pull).toBeGreaterThan(-1);
    expect(push).toBeGreaterThan(pull);
    expect(view.lines).toContain(
      "    To keep parts of both: edit the file by hand, then mksync push --force on it.",
    );
  });

  test("says the picked files match when picked paths agree", () => {
    const view = diffView(input({ onlyGiven: true }));

    expect(view.exit).toBe(0);
    expect(view.lines).toContain("  The picked file(s) match the repo.");
  });

  test("keeps the no-sync explanation when no sync is recorded", () => {
    const view = diffView(
      input({ header: { repo: HEADER.repo }, files: [file({ label: "?" })] }),
    );

    expect(view.lines.at(-2)).toBe(
      "  Run mksync pull or mksync push once to record one.",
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
    expect(view.lines).toContain(
      "    (this machine only takes changes from the repo; changes made here are not sent)",
    );
  });

  test("names the layer above each body of a layered file", () => {
    const view = diffView(
      input({
        files: [
          file({
            bodies: [
              { layer: "all machines", lines: BODY, endingsDiffer: false },
              { layer: "Windows machines", lines: BODY, endingsDiffer: false },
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
      "      the change is in a profile or machine layer; not shown",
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

  test("should list a file that needs a value under its own heading by its local path, exit 3", () => {
    const view = diffView(
      input({
        skipped: [
          {
            path: "dotfiles/common/a.conf",
            local: "~/.config/a.conf",
            placeholder: "<EMAIL>",
          },
        ],
      }),
    );

    expect(view.exit).toBe(3);
    expect(view.lines).toContain(
      "  Needs a value before it can sync (1)   (mksync push or pull asks for it)",
    );
    expect(view.lines).toContain("    ~/.config/a.conf  (needs <EMAIL>)");
    expect(view.lines.at(-2)).toBe(
      "  1 file(s) need a value first; mksync push or pull asks for it.",
    );
    expect(view.lines.some((line) => line.includes("SKIPPED"))).toBe(false);
    expect(view.lines).not.toContain("  What you can do");
  });
});

describe("diffView on a work machine", () => {
  test("should not promise a PR, and say push keeps shared changes in the profile here", () => {
    const view = diffView(
      input({
        files: [file({})],
        keptIn: { profile: "work-1", here: true },
      }),
    );

    expect(view.lines.join("\n")).not.toContain("opens a PR");
    expect(view.lines).toContain(
      "    mksync push ~/.gitconfig          save this file's changes",
    );
    expect(view.lines).toContain(
      "    (push keeps changes to shared settings in profile work-1; while the repo is public, it stays on this machine and no PR opens)",
    );
  });

  test("should say the PR changes only the profile when the profile is in the repo", () => {
    const view = diffView(
      input({
        files: [file({ label: "BOTH" })],
        keptIn: { profile: "work-1", here: false },
      }),
    );

    expect(view.lines).toContain(
      "    mksync push --force ~/.gitconfig  keep this machine's version over the repo's",
    );
    expect(view.lines).toContain(
      "    (push keeps changes to shared settings in profile work-1; its PR changes only that profile)",
    );
  });

  test("should print no profile note when only the repo changed", () => {
    const view = diffView(
      input({
        files: [file({ label: "IN" })],
        keptIn: { profile: "work-1", here: true },
      }),
    );

    expect(view.lines.join("\n")).not.toContain("profile work-1");
  });
});
