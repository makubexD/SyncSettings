import { describe, expect, test } from "bun:test";
import { changeAnswer, runSteps } from "./engine.ts";
import type {
  Next,
  Place,
  Prompter,
  Question,
  Reply,
  Step,
  Table,
} from "./engine.ts";

interface Nums {
  readonly a?: number;
  readonly b?: number;
  readonly c?: number;
  readonly d?: number;
  /** Answers row `b` without asking. */
  readonly givenB?: number;
}

type Key = "a" | "b" | "c" | "d";

interface Options {
  readonly group?: string;
  readonly given?: (state: Nums) => Next<Nums, string> | undefined;
  readonly atEnd?: (state: Nums) => Next<Nums, string>;
}

/** A row taking a digit 1-9 into `key`; `0` stops, anything else retries. */
function row(key: Key, options: Options = {}): Step<Nums, string> {
  return {
    id: key,
    kind: "choice",
    flag: `--${key}`,
    question: (): Question => ({
      asks: `${key}? `,
      title: key,
      hint: `pick ${key}`,
      group: options.group ?? "main",
    }),
    given: options.given ?? ((): undefined => undefined),
    read: (text, state) => {
      if (text === "0") {
        return { stop: `stopped at ${key}` };
      }
      return /^[1-9]$/.test(text)
        ? { next: { ...state, [key]: Number(text) } }
        : { retry: "Pick 1 to 9." };
    },
    atEnd: options.atEnd ?? ((state) => ({ next: { ...state, [key]: 1 } })),
  };
}

/** `a`, `b` (dropped when a is 9), `c`; `d` appears after `a` when a is 5. */
function nums(
  options: Partial<Record<Key, Options>> = {},
): Table<Nums, string> {
  return (state) => {
    const rows = [row("a", options.a)];
    if (state.a === 5) {
      rows.push(row("d", options.d));
    }
    if (state.a !== 9) {
      rows.push(row("b", options.b));
    }
    rows.push(row("c", options.c));
    return Promise.resolve(rows);
  };
}

/** `nums()`, but `b` stops on 3 once `a` is 7, as keep does after pull-only. */
const B_STOPS_AFTER_7: Table<Nums, string> = async (state) =>
  (await nums()(state)).map((step) =>
    step.id === "b"
      ? {
          ...step,
          read: (text, current) =>
            current.a === 7 && text === "3"
              ? { stop: "b 3 can't follow a 7" }
              : step.read(text, current),
        }
      : step,
  );

interface Call {
  readonly id: string;
  readonly place: Place;
}

/** Replies in order; records every ask, retry, group end and note. */
function scripted(replies: readonly Reply[]): {
  readonly prompter: Prompter;
  readonly calls: Call[];
  readonly log: string[];
} {
  const queue = [...replies];
  const calls: Call[] = [];
  const log: string[] = [];
  return {
    calls,
    log,
    prompter: {
      ask: (question, place) => {
        calls.push({ id: question.title, place });
        log.push(`ask ${question.title}`);
        return Promise.resolve(queue.shift() ?? { kind: "end" });
      },
      retry: (line) => {
        log.push(`retry ${line}`);
      },
      endGroup: (group) => {
        log.push(`end ${group}`);
      },
      note: (line) => {
        log.push(`note ${line}`);
      },
    },
  };
}

const say = (text: string): Reply => ({ kind: "answer", text });
const BACK: Reply = { kind: "back" };

describe("runSteps", () => {
  test("should ask every row in order when nothing answers them", async () => {
    const { prompter, calls } = scripted([say("2"), say("3"), say("4")]);
    const result = await runSteps(nums(), {}, prompter);
    expect(calls.map((call) => call.id)).toEqual(["a", "b", "c"]);
    expect(result).toMatchObject({
      kind: "done",
      state: { a: 2, b: 3, c: 4 },
    });
    if (result.kind === "done") {
      expect(result.asked.map((step) => step.id)).toEqual(["a", "b", "c"]);
    }
  });

  test("should skip a row and leave it out of asked when given answers it", async () => {
    const { prompter, calls } = scripted([say("2"), say("4")]);
    const result = await runSteps(
      nums({ b: { given: (state) => ({ next: { ...state, b: 7 } }) } }),
      {},
      prompter,
    );
    expect(calls.map((call) => call.id)).toEqual(["a", "c"]);
    expect(result).toMatchObject({ kind: "done", state: { b: 7 } });
    if (result.kind === "done") {
      expect(result.asked.map((step) => step.id)).toEqual(["a", "c"]);
    }
  });

  test("should print the retry and ask again when read refuses the answer", async () => {
    const { prompter, log } = scripted([
      say("x"),
      say("2"),
      say("3"),
      say("4"),
    ]);
    const result = await runSteps(nums(), {}, prompter);
    expect(log.slice(0, 3)).toEqual(["ask a", "retry Pick 1 to 9.", "ask a"]);
    expect(result).toMatchObject({ kind: "done", state: { a: 2 } });
  });

  test("should take atEnd when input ends", async () => {
    const { prompter } = scripted([say("2"), { kind: "end" }, say("4")]);
    const result = await runSteps(
      nums({ b: { atEnd: (state) => ({ next: { ...state, b: 8 } }) } }),
      {},
      prompter,
    );
    expect(result).toMatchObject({ kind: "done", state: { b: 8 } });
    if (result.kind === "done") {
      expect(result.asked[1]).toMatchObject({ id: "b", text: "" });
    }
  });

  test("should ask row 1 with its previous answer when back comes at row 2", async () => {
    const { prompter, calls } = scripted([
      say("2"),
      BACK,
      say("3"),
      say("4"),
      say("6"),
    ]);
    const result = await runSteps(nums(), {}, prompter);
    expect(calls.map((call) => call.id)).toEqual(["a", "b", "a", "b", "c"]);
    expect(calls[2]?.place.previous).toBe("2");
    expect(calls[2]?.place.index).toBe(1);
    expect(result).toMatchObject({
      kind: "done",
      state: { a: 3, b: 4, c: 6 },
    });
  });

  test("should not offer a previous answer when its check now stops", async () => {
    // b answered 3, back to b... back to a, a becomes 7: b's 3 now stops.
    const { prompter, calls } = scripted([
      say("2"),
      say("3"),
      BACK,
      BACK,
      say("7"),
      say("6"),
      say("4"),
    ]);
    const result = await runSteps(B_STOPS_AFTER_7, {}, prompter);
    expect(calls.map((call) => call.id)).toEqual([
      "a",
      "b",
      "c",
      "b",
      "a",
      "b",
      "c",
    ]);
    expect(calls[5]?.place.previous).toBeUndefined();
    expect(result).toMatchObject({
      kind: "done",
      state: { a: 7, b: 6, c: 4 },
    });
  });

  test("should ask row 1 again when back comes at row 1", async () => {
    const { prompter, calls } = scripted([BACK, say("2"), say("3"), say("4")]);
    const result = await runSteps(nums(), {}, prompter);
    expect(calls.map((call) => call.id)).toEqual(["a", "a", "b", "c"]);
    expect(calls[0]?.place.canGoBack).toBe(false);
    expect(result).toMatchObject({ kind: "done", state: { a: 2 } });
  });

  test("should drop a row and shrink the total when the table leaves it out", async () => {
    const { prompter, calls } = scripted([say("9"), say("4")]);
    const result = await runSteps(nums(), {}, prompter);
    expect(calls.map((call) => call.id)).toEqual(["a", "c"]);
    expect(calls[0]?.place.total).toBe(3);
    expect(calls[1]?.place).toMatchObject({ index: 2, total: 2 });
    expect(result).toMatchObject({ kind: "done", state: { a: 9, c: 4 } });
  });

  test("should not count a row in the total when given answers it", async () => {
    const { prompter, calls } = scripted([say("2"), say("4")]);
    await runSteps(
      nums({ b: { given: (state) => ({ next: { ...state, b: 7 } }) } }),
      {},
      prompter,
    );
    expect(calls[0]?.place).toMatchObject({ index: 1, total: 2 });
  });

  test("should end the group before returning when a row stops", async () => {
    const { prompter, log } = scripted([say("2"), say("0")]);
    const result = await runSteps(nums(), {}, prompter);
    expect(result).toEqual({ kind: "stop", stop: "stopped at b" });
    expect(log).toEqual(["ask a", "ask b", "end main"]);
  });

  test("should leave the group open when a stop keeps it", async () => {
    const { prompter, log } = scripted([say("2")]);
    const result = await runSteps(
      nums({
        b: { given: () => ({ stop: "kept", keepGroup: true }) },
      }),
      {},
      prompter,
    );
    expect(result).toEqual({ kind: "stop", stop: "kept" });
    expect(log).toEqual(["ask a"]);
  });

  test("should end a group only when a row in it was asked", async () => {
    const { prompter, log } = scripted([say("2"), say("4")]);
    await runSteps(
      nums({
        b: {
          group: "second",
          given: (state) => ({ next: { ...state, b: 7 } }),
        },
        c: { group: "third" },
      }),
      {},
      prompter,
    );
    expect(log).toEqual(["ask a", "end main", "ask c", "end third"]);
  });

  test("should cancel when input ends with the signal aborted", async () => {
    const controller = new AbortController();
    const { prompter } = scripted([say("2")]);
    const asking = prompter.ask.bind(prompter);
    prompter.ask = (question, place) => {
      if (question.title === "b") {
        controller.abort();
      }
      return asking(question, place);
    };
    const result = await runSteps(nums(), {}, prompter, controller.signal);
    expect(result).toEqual({ kind: "cancel" });
  });
});

describe("changeAnswer", () => {
  test("should re-apply later answers and ask a new row when an answer changes", async () => {
    const first = scripted([say("2"), say("3"), say("4")]);
    const done = await runSteps(nums(), {}, first.prompter);
    if (done.kind !== "done") {
      throw new Error("expected done");
    }
    // a becomes 5: d is new and asked, b and c keep their answers.
    const again = scripted([say("5"), say("6")]);
    const changed = await changeAnswer(nums(), done, "a", again.prompter);
    expect(again.calls.map((call) => call.id)).toEqual(["a", "d"]);
    expect(again.calls[0]?.place.previous).toBe("2");
    expect(changed).toMatchObject({
      kind: "done",
      state: { a: 5, d: 6, b: 3, c: 4 },
    });
    if (changed.kind === "done") {
      expect(changed.asked.map((step) => step.id)).toEqual([
        "a",
        "d",
        "b",
        "c",
      ]);
    }
  });

  test("should forget a row's answer when the change drops the row", async () => {
    const first = scripted([say("2"), say("3"), say("4")]);
    const done = await runSteps(nums(), {}, first.prompter);
    if (done.kind !== "done") {
      throw new Error("expected done");
    }
    const again = scripted([say("9")]);
    const changed = await changeAnswer(nums(), done, "a", again.prompter);
    expect(again.calls.map((call) => call.id)).toEqual(["a"]);
    expect(changed).toMatchObject({ kind: "done", state: { a: 9, c: 4 } });
    if (changed.kind === "done") {
      expect(changed.state.b).toBeUndefined();
      expect(changed.asked.map((step) => step.id)).toEqual(["a", "c"]);
    }
  });

  test("should ask a row again when its remembered answer now stops", async () => {
    const first = scripted([say("2"), say("3"), say("4")]);
    const done = await runSteps(B_STOPS_AFTER_7, {}, first.prompter);
    if (done.kind !== "done") {
      throw new Error("expected done");
    }
    // a becomes 7, where b's remembered 3 stops: b is asked, not stopped.
    const again = scripted([say("7"), say("6")]);
    const changed = await changeAnswer(
      B_STOPS_AFTER_7,
      done,
      "a",
      again.prompter,
    );
    expect(again.calls.map((call) => call.id)).toEqual(["a", "b"]);
    expect(changed).toMatchObject({
      kind: "done",
      state: { a: 7, b: 6, c: 4 },
    });
  });

  test("should return the answers unchanged when the id wasn't asked", async () => {
    const first = scripted([say("2"), say("3"), say("4")]);
    const done = await runSteps(nums(), {}, first.prompter);
    if (done.kind !== "done") {
      throw new Error("expected done");
    }
    const again = scripted([]);
    const changed = await changeAnswer(nums(), done, "d", again.prompter);
    expect(again.calls).toEqual([]);
    expect(changed).toEqual(done);
  });
});
