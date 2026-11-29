import { describe, expect, test } from "bun:test";
import {
  DEFAULT_NO,
  escapeControl,
  trimAnswer,
  yesNoAnswer,
} from "./answer.ts";

/** A non-breaking space: Unicode whitespace `String.prototype.trim` drops. */
const NBSP = String.fromCharCode(0x00a0);

/** An argument holding a terminal colour sequence. */
const WITH_ESCAPE = "a\u001b[31mb";

/** A right-to-left override, a format character that reorders text. */
const RTL_OVERRIDE = "\u202e";

describe("escapeControl", () => {
  test.each([
    ["an escape character", WITH_ESCAPE, "a\\u{1b}[31mb"],
    ["a right-to-left override", RTL_OVERRIDE, "\\u{202e}"],
    ["a plain name", "plain-name", "plain-name"],
    [
      "several controls, DEL and a C1 control",
      "a\u0007b\u007fc\u0085",
      "a\\u{7}b\\u{7f}c\\u{85}",
    ],
    ["a soft hyphen and a word joiner", "a\u00adb\u2060", "a\\u{ad}b\\u{2060}"],
    ["a tag character", "x\u{e0041}", "x\\u{e0041}"],
    ["a typed backslash form", "\\u{1b}", "\\u{1b}"],
  ])("should echo %s as %p", (_label, text, expected) => {
    // Act
    const result = escapeControl(text);

    // Assert
    expect(result).toBe(expected);
  });
});

describe("trimAnswer", () => {
  test("should drop spaces, tabs and carriage returns at both ends", () => {
    // Arrange
    const raw = " a b \t\r";

    // Act
    const actual = trimAnswer(raw);

    // Assert
    expect(actual).toBe("a b");
  });

  test("should return an empty string for only spaces", () => {
    // Arrange
    const raw = "   ";

    // Act
    const actual = trimAnswer(raw);

    // Assert
    expect(actual).toBe("");
  });

  test("should return an empty string for a carriage return alone", () => {
    // Arrange
    const raw = "\r";

    // Act
    const actual = trimAnswer(raw);

    // Assert
    expect(actual).toBe("");
  });

  test("should keep non-breaking spaces at both ends", () => {
    // Arrange
    const raw = `${NBSP}x${NBSP}`;

    // Act
    const actual = trimAnswer(raw);

    // Assert
    expect(actual).toBe(`${NBSP}x${NBSP}`);
  });
});

describe("yesNoAnswer", () => {
  const YES_ON_EMPTY = { empty: true, end: false };

  test("should take an answer starting with y or Y as yes", () => {
    // Act / Assert
    expect(yesNoAnswer("y", DEFAULT_NO)).toBe(true);
    expect(yesNoAnswer(" Yes\r", DEFAULT_NO)).toBe(true);
  });

  test("should take any other answer as no, whatever the defaults", () => {
    // Act / Assert
    expect(yesNoAnswer("n", YES_ON_EMPTY)).toBe(false);
    expect(yesNoAnswer("x", YES_ON_EMPTY)).toBe(false);
  });

  test("should give an empty answer the empty default", () => {
    // Act / Assert
    expect(yesNoAnswer(" \t", YES_ON_EMPTY)).toBe(true);
    expect(yesNoAnswer("", DEFAULT_NO)).toBe(false);
  });

  test("should give end of input the end default, not the empty one", () => {
    // Act / Assert
    expect(yesNoAnswer(undefined, YES_ON_EMPTY)).toBe(false);
    expect(yesNoAnswer(undefined, { empty: false, end: true })).toBe(true);
  });
});
