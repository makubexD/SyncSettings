import { describe, expect, test } from "bun:test";
import type { Place, Question } from "./engine.ts";
import {
  changeList,
  reviewMenu,
  terminalPrompter,
} from "./prompter-terminal.ts";
import type { TerminalStyle } from "./prompter-terminal.ts";
import type { SetupIo } from "./setup.ts";

const PLAIN: TerminalStyle = { colour: false, unicode: false };
const FIRST: Place = { index: 1, total: 4, canGoBack: false };
const SECOND: Place = { index: 2, total: 4, canGoBack: true };
const CLAUDE: Question = {
  asks: "2/4 Claude here? 1) none  2) Claude only  3) Claude plus DeepSeek [2] ",
  title: "Claude",
  hint: "Claude Code's settings come along only if you use it here.",
  choices: [
    { label: "none" },
    { label: "Claude only" },
    { label: "Claude plus DeepSeek" },
  ],
  suggestion: "2",
  group: "questions",
  kind: "choice",
};
const NAME: Question = {
  asks: "  Full name for git commits (~/.gitconfig): ",
  title: "<YOUR_NAME>",
  hint: "Enter takes the value in brackets; this machine keeps what you type.",
  group: "values",
  kind: "value",
};
/** The profile question with a new profile suggested (WIZ-2). */
const NEW_GROUP: Question = {
  asks: "1/4 Which settings group should this machine use? [work1] ",
  title: "profile",
  hint: "Pick a number from the list, or type a new name to start a group of settings.",
  choices: [
    { label: "personal" },
    { label: "new: work1", answer: "work1", hint: "Enter starts this new group" },
  ],
  suggestion: "work1",
  group: "questions",
  kind: "choice",
};
const REFUSES_ALL = (): string => "holds placeholder text";

/** A scripted terminal: answers in order, then end of input. */
function scripted(answers: readonly string[]): {
  io: SetupIo;
  output: () => string;
} {
  let output = "";
  const queue = [...answers];
  return {
    io: {
      write: (text) => {
        output += text;
      },
      readLine: async () => queue.shift(),
    },
    output: () => output,
  };
}

describe("terminalPrompter", () => {
  test("should show the step counter and title", async () => {
    const term = scripted([""]);
    await terminalPrompter(term.io, PLAIN).ask(CLAUDE, SECOND);
    expect(term.output()).toContain("\nStep 2 of 4: Claude\nClaude here?\n");
  });

  test("should list one choice per line with the suggestion marked", async () => {
    const term = scripted([""]);
    await terminalPrompter(term.io, PLAIN).ask(CLAUDE, FIRST);
    expect(term.output()).toContain(
      "  1) none\n> 2) Claude only\n  3) Claude plus DeepSeek\n",
    );
    expect(term.output()).toEndWith("Answer [2]: ");
  });

  test("should end the hint with the back hint when there is a step to go back to", async () => {
    const term = scripted([""]);
    await terminalPrompter(term.io, PLAIN).ask(CLAUDE, SECOND);
    expect(term.output()).toContain(`${CLAUDE.hint} (< goes back)\n`);
  });

  test("should show the hint alone at the first step", async () => {
    const term = scripted([""]);
    await terminalPrompter(term.io, PLAIN).ask(CLAUDE, FIRST);
    expect(term.output()).toContain(`${CLAUDE.hint}\n`);
    expect(term.output()).not.toContain("(< goes back)");
  });

  test("should show the hint alone at a value row when the value check takes <", async () => {
    const term = scripted([""]);
    await terminalPrompter(term.io, PLAIN).ask(NAME, SECOND);
    expect(term.output()).toContain(`${NAME.hint}\n`);
    expect(term.output()).not.toContain("(< goes back)");
  });

  test("should end a value row's hint with the back hint when the value check refuses <", async () => {
    const term = scripted([""]);
    await terminalPrompter(term.io, PLAIN, REFUSES_ALL).ask(NAME, SECOND);
    expect(term.output()).toContain(`${NAME.hint} (< goes back)\n`);
  });

  test("should mark a choice that answers the suggestion and answer with it when its number is typed", async () => {
    const term = scripted(["2"]);
    const reply = await terminalPrompter(term.io, PLAIN).ask(NEW_GROUP, FIRST);
    expect(term.output()).toContain(
      "  1) personal\n> 2) new: work1   Enter starts this new group\n",
    );
    expect(reply).toEqual({ kind: "answer", text: "work1" });
  });

  test("should keep a listed choice's number as the answer", async () => {
    const term = scripted(["1"]);
    const reply = await terminalPrompter(term.io, PLAIN).ask(NEW_GROUP, FIRST);
    expect(reply).toEqual({ kind: "answer", text: "1" });
  });

  test("should go back when < is typed at a choice", async () => {
    const term = scripted(["<"]);
    const reply = await terminalPrompter(term.io, PLAIN).ask(CLAUDE, SECOND);
    expect(reply).toEqual({ kind: "back" });
  });

  test("should keep < as an answer at the first step", async () => {
    const term = scripted(["<"]);
    const reply = await terminalPrompter(term.io, PLAIN).ask(CLAUDE, FIRST);
    expect(reply).toEqual({ kind: "answer", text: "<" });
  });

  test("should keep < as a value when the value check takes it", async () => {
    const term = scripted(["<"]);
    const reply = await terminalPrompter(term.io, PLAIN).ask(NAME, SECOND);
    expect(reply).toEqual({ kind: "answer", text: "<" });
  });

  test("should go back from a value when the value check refuses <", async () => {
    const term = scripted(["<"]);
    const reply = await terminalPrompter(term.io, PLAIN, REFUSES_ALL).ask(
      NAME,
      SECOND,
    );
    expect(reply).toEqual({ kind: "back" });
  });

  test("should ask again when a value with no suggestion gets an empty answer", async () => {
    const term = scripted(["", "Jane Doe"]);
    const reply = await terminalPrompter(term.io, PLAIN).ask(NAME, FIRST);
    expect(reply).toEqual({ kind: "answer", text: "Jane Doe" });
    expect(term.output()).toContain(
      "Answer: A value is needed here.\nAnswer: ",
    );
  });

  test("should keep the last answer on Enter after back", async () => {
    const term = scripted([""]);
    const reply = await terminalPrompter(term.io, PLAIN).ask(CLAUDE, {
      ...SECOND,
      previous: "3",
    });
    expect(reply).toEqual({ kind: "answer", text: "3" });
    expect(term.output()).toEndWith("Answer [3]: ");
  });

  test("should point at the last answer, not the suggestion, after back", async () => {
    const term = scripted([""]);
    await terminalPrompter(term.io, PLAIN).ask(CLAUDE, {
      ...SECOND,
      previous: "3",
    });
    expect(term.output()).toContain("> 3) ");
    expect(term.output()).not.toContain("> 2) ");
  });

  test("should escape control characters in the last answer", async () => {
    const term = scripted([""]);
    await terminalPrompter(term.io, PLAIN).ask(CLAUDE, {
      ...SECOND,
      previous: "n\u001b[2J",
    });
    expect(term.output()).not.toContain("\u001b");
  });

  test("should give end at end of input", async () => {
    const term = scripted([]);
    const reply = await terminalPrompter(term.io, PLAIN).ask(CLAUDE, FIRST);
    expect(reply).toEqual({ kind: "end" });
  });
});

describe("reviewMenu", () => {
  test("should default to Run", async () => {
    const term = scripted([""]);
    expect(await reviewMenu(term.io, PLAIN, false)).toBe("run");
    expect(term.output()).toBe(
      "> 1) Run\n  2) Back\n  3) Change an answer\n  4) Don't run\nAnswer [1]: ",
    );
  });

  test("should default to Don't run after a guard block", async () => {
    const term = scripted([""]);
    expect(await reviewMenu(term.io, PLAIN, true)).toBe("dont-run");
    expect(term.output()).toContain("> 4) Don't run\nAnswer [4]: ");
  });

  test("should ask again for a number outside the menu", async () => {
    const term = scripted(["9", "3"]);
    expect(await reviewMenu(term.io, PLAIN, false)).toBe("change");
    expect(term.output()).toContain("Pick 1 to 4.\n");
  });
});

describe("changeList", () => {
  const ASKED = [
    { title: "profile", text: "" },
    { title: "Claude", text: "3" },
  ];

  test("should list each asked step with its answer", async () => {
    const term = scripted(["2"]);
    expect(await changeList(term.io, PLAIN, ASKED)).toBe(1);
    expect(term.output()).toStartWith(
      "\n  1) profile: (Enter)\n  2) Claude: 3\n",
    );
  });

  test("should escape control characters in a listed answer", async () => {
    const term = scripted([""]);
    await changeList(term.io, PLAIN, [
      { title: "apps", text: "n\u001b]0;owned\u0007" },
    ]);
    expect(term.output()).not.toMatch(/[\u0007\u001b]/);
  });

  test("should go back to the review on an empty answer", async () => {
    const term = scripted([""]);
    expect(await changeList(term.io, PLAIN, ASKED)).toBeUndefined();
  });
});
