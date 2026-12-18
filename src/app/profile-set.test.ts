import { describe, expect, test } from "bun:test";
import { oldFormWarning } from "./profile-set.ts";

describe("oldFormWarning", () => {
  test("should name the typed form and the new one when the old form was used", () => {
    expect(
      oldFormWarning({
        kind: "profile-set",
        target: "work-1",
        reach: "all",
        oldForm: true,
      }),
    ).toBe(
      "warning: 'mksync profile set work-1 reach all' is deprecated and will be removed. Use 'mksync profile set work-1 --reach all'.\n",
    );
  });

  test("should escape a control character in the name", () => {
    expect(
      oldFormWarning({
        kind: "profile-set",
        target: "w\u001b1",
        reach: "profile",
        oldForm: true,
      }),
    ).toContain("'mksync profile set w\\u{1b}1 reach profile'");
  });

  test("should say nothing when the new form was used", () => {
    expect(
      oldFormWarning({ kind: "profile-set", target: "work-1", reach: "all" }),
    ).toBe("");
  });
});
