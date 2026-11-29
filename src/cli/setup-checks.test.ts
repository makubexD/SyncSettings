import { describe, expect, test } from "bun:test";
import {
  checkMachineName,
  checkPlace,
  checkProfileName,
  checkValue,
} from "./setup-checks.ts";

describe("checkValue", () => {
  test("takes a plain value", () => {
    expect(checkValue("Jane Doe")).toBeUndefined();
  });

  test("takes an empty value: emptiness is the caller's", () => {
    expect(checkValue("")).toBeUndefined();
  });

  test("refuses placeholder text", () => {
    expect(checkValue("<HOME>/x")).toBe("holds placeholder text");
  });

  test("refuses a tab and an escape character", () => {
    expect(checkValue("a\tb")).toBe("holds a control character");
    expect(checkValue("a\u001bb")).toBe("holds a control character");
  });

  test("names placeholder text first when both are there", () => {
    expect(checkValue("<HOME>\t")).toBe("holds placeholder text");
  });
});

describe("checkProfileName and checkMachineName", () => {
  test("take a-z, 0-9 and -", () => {
    expect(checkProfileName("work-1")).toBeUndefined();
    expect(checkMachineName("wk1-laptop")).toBeUndefined();
  });

  test("refuse capitals and underscores", () => {
    expect(checkProfileName("Bad_Name")).toBe("uses a-z, 0-9 and - only");
    expect(checkMachineName("Laptop")).toBe("uses a-z, 0-9 and - only");
  });

  test("refuse an empty name", () => {
    expect(checkProfileName("")).toBe("uses a-z, 0-9 and - only");
  });

  test("refuse a reserved name", () => {
    expect(checkProfileName("base")).toBe("is a reserved name");
  });
});

describe("checkPlace", () => {
  test("takes 1, 2 and empty", () => {
    expect(checkPlace("1")).toBeUndefined();
    expect(checkPlace("2")).toBeUndefined();
    expect(checkPlace("")).toBeUndefined();
  });

  test("refuses anything else", () => {
    expect(checkPlace("x")).toBe("is not 1 or 2");
    expect(checkPlace("3")).toBe("is not 1 or 2");
    expect(checkPlace("02")).toBe("is not 1 or 2");
  });
});
