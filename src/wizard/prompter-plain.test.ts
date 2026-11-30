import { describe, expect, test } from "bun:test";
import type { Place, Question } from "./engine.ts";
import { plainPrompter } from "./prompter-plain.ts";
import type { SetupIo } from "./setup.ts";

const QUESTION: Question = {
  asks: "2/4 Claude here? 1) none  2) Claude only [2] ",
  title: "Claude",
  hint: "Claude Code's settings come along when you pick it.",
  choices: [{ label: "none" }, { label: "Claude only" }],
  suggestion: "2",
  group: "questions",
};

const PLACE: Place = { index: 2, total: 4, canGoBack: true };

/** An io that answers from `lines`, then ends, and keeps what was written. */
function fakeIo(lines: readonly string[]): {
  readonly io: SetupIo;
  readonly written: () => string;
} {
  const queue = [...lines];
  let out = "";
  return {
    written: () => out,
    io: {
      write: (text) => {
        out += text;
      },
      readLine: () => Promise.resolve(queue.shift()),
    },
  };
}

describe("plainPrompter", () => {
  test("should write the plain prompt only when asking", async () => {
    const { io, written } = fakeIo(["  3 "]);
    const reply = await plainPrompter(io).ask(QUESTION, PLACE);
    expect(written()).toBe(QUESTION.asks);
    expect(reply).toEqual({ kind: "answer", text: "3" });
  });

  test("should return an empty answer when the line is empty", async () => {
    const { io } = fakeIo([""]);
    expect(await plainPrompter(io).ask(QUESTION, PLACE)).toEqual({
      kind: "answer",
      text: "",
    });
  });

  test("should return end when input ends", async () => {
    const { io } = fakeIo([]);
    expect(await plainPrompter(io).ask(QUESTION, PLACE)).toEqual({
      kind: "end",
    });
  });

  test("should return < as an answer when typed", async () => {
    const { io } = fakeIo(["<"]);
    expect(await plainPrompter(io).ask(QUESTION, PLACE)).toEqual({
      kind: "answer",
      text: "<",
    });
  });

  test("should write the line and a newline when retrying", () => {
    const { io, written } = fakeIo([]);
    plainPrompter(io).retry("Pick 1 to 3.");
    expect(written()).toBe("Pick 1 to 3.\n");
  });

  test("should write one blank line when a group ends", () => {
    const { io, written } = fakeIo([]);
    plainPrompter(io).endGroup("questions");
    expect(written()).toBe("\n");
  });

  test("should write the line and a newline for a note", () => {
    const { io, written } = fakeIo([]);
    plainPrompter(io).note("3 files differ.");
    expect(written()).toBe("3 files differ.\n");
  });

  test("should never write the hint when asking", async () => {
    const { io, written } = fakeIo(["1"]);
    await plainPrompter(io).ask(QUESTION, PLACE);
    expect(written()).not.toContain(QUESTION.hint);
  });
});
