import { describe, expect, it } from "vitest";
import {
  applyWordfilters,
  containsSrc,
  MAX_OUTPUT_LENGTH,
  MAX_PASSES,
  MAX_REPLACEMENTS,
  escapeRegExp,
  isWellFormed,
  utf8Length,
  type WordfilterRule
} from "../src/apply-wordfilters.js";

describe("escapeRegExp", () => {
  it("escapes regex metacharacters so rules stay literal", () => {
    expect(escapeRegExp("a.b*c")).toBe("a\\.b\\*c");
    expect(new RegExp(escapeRegExp("a.c")).test("abc")).toBe(false);
    expect(new RegExp(escapeRegExp("a.c")).test("a.c")).toBe(true);
  });
});

describe("applyWordfilters", () => {
  const rules: WordfilterRule[] = [{ src: "cloud", dst: "butt" }];

  it("replaces every occurrence", () => {
    expect(applyWordfilters("cloud and cloud", rules)).toBe("butt and butt");
  });

  it("replaces case-insensitively without preserving casing", () => {
    expect(applyWordfilters("Cloud CLOUD cloud", rules)).toBe("butt butt butt");
  });

  it("deletes the match when dst is empty", () => {
    expect(applyWordfilters("a spamword b", [{ src: "spamword", dst: "" }])).toBe("a  b");
  });

  it("treats src literally, never as a regex", () => {
    expect(applyWordfilters("abc", [{ src: "a.c", dst: "x" }])).toBe("abc");
    expect(applyWordfilters("a.c", [{ src: "a.c", dst: "x" }])).toBe("x");
  });

  it("treats dst literally, so a $& in a replacement is not a backreference", () => {
    expect(applyWordfilters("hi bob", [{ src: "bob", dst: "[$&]" }])).toBe("hi [$&]");
  });

  it("loops until stable, catching a match created by an earlier replacement", () => {
    const cascading: WordfilterRule[] = [
      { src: "ab", dst: "c" },
      { src: "x", dst: "b" }
    ];
    // One pass turns "ax" into "ab", which still contains a filtered word.
    expect(applyWordfilters("ax", cascading)).toBe("c");
  });

  it("applies rules in array order, cascading", () => {
    const cascading: WordfilterRule[] = [
      { src: "one", dst: "two" },
      { src: "two", dst: "three" }
    ];
    expect(applyWordfilters("one", cascading)).toBe("three");
  });

  it("handles two challenges' rules in one call, as the README's client snippet merges them", () => {
    // Challenge A alone turns "baz" into nothing it rejects, but challenge B's replacement reintroduces
    // A's src. Applied one challenge at a time the text ends as "foo" and A rejects it; concatenated
    // into one call the loop carries on to "bar", which both accept.
    const challengeA: WordfilterRule[] = [{ src: "foo", dst: "bar" }];
    const challengeB: WordfilterRule[] = [{ src: "baz", dst: "foo" }];
    expect(applyWordfilters(applyWordfilters("baz", challengeA), challengeB)).toBe("foo");
    expect(applyWordfilters("baz", [...challengeA, ...challengeB])).toBe("bar");
  });

  it("throws when two challenges undo each other, rather than return text one of them rejects", () => {
    // Another implementation's validator may not look across challenges. A pass that replaces and then undoes
    // the replacement leaves the string unchanged, but it still made replacements, so the loop carries on
    // until the pass limit instead of returning "foo", which challenge A rejects.
    const challengeA: WordfilterRule[] = [{ src: "foo", dst: "bar" }];
    const challengeB: WordfilterRule[] = [{ src: "bar", dst: "foo" }];
    expect(() => applyWordfilters("foo", [...challengeA, ...challengeB])).toThrow("wordfilter rules did not stabilise");
    expect(() => applyWordfilters("bar", [...challengeA, ...challengeB])).toThrow("wordfilter rules did not stabilise");
  });

  // Review on BSIPs#90: an unchanged pass is not proof that no src is left. These rules pass validation,
  // since neither dst contains a src, yet one pass turns "aab" into "abb" and back into "aab".
  it("stops only on a pass with no replacement, so it never returns text containing a src", () => {
    const rules: WordfilterRule[] = [
      { src: "aa", dst: "ab" },
      { src: "bb", dst: "ab" }
    ];
    expect(() => applyWordfilters("aab", rules)).toThrow("wordfilter rules did not stabilise");
    // Texts these rules do settle are unaffected.
    expect(applyWordfilters("aa", rules)).toBe("ab");
  });

  it("refuses text or rules that are not well-formed Unicode", () => {
    expect(() => applyWordfilters("a\uD800", [{ src: "a", dst: "b" }])).toThrow(
      "wordfilter text and rules must be well-formed Unicode"
    );
    expect(() => applyWordfilters("a", [{ src: "\uDC00", dst: "b" }])).toThrow(
      "wordfilter text and rules must be well-formed Unicode"
    );
    // The overcount this prevents: deleting x would join two lone surrogates into one 4-byte code point.
    expect(() => applyWordfilters("ab", [{ src: "a", dst: "\uD83D" }, { src: "b", dst: "\uDE42" }])).toThrow(
      "wordfilter text and rules must be well-formed Unicode"
    );
    expect(applyWordfilters("a🙂", [{ src: "a", dst: "🙂" }])).toBe("🙂🙂");
  });

  it("tells a lone surrogate from a pair", () => {
    expect(isWellFormed("a🙂é一")).toBe(true);
    expect(isWellFormed("")).toBe(true);
    for (const text of ["\uD800", "x\uDC00y", "\uDE42\uD83D", "\uD83D\uD83D\uDE42"]) {
      expect(isWellFormed(text)).toBe(false);
    }
  });

  it("returns the input untouched when no rule matches", () => {
    expect(applyWordfilters("nothing here", rules)).toBe("nothing here");
  });

  it("returns the input untouched when there are no rules", () => {
    expect(applyWordfilters("cloud", [])).toBe("cloud");
  });

  // The README's snippets call it on fields a publication may not have, such as a vote's display name.
  it("passes an absent field through, with or without rules", () => {
    // @ts-expect-error a JavaScript client passes whatever the field holds
    expect(applyWordfilters(undefined, [])).toBeUndefined();
    // @ts-expect-error a JavaScript client passes whatever the field holds
    expect(applyWordfilters(undefined, rules)).toBeUndefined();
  });

  it("throws when the rules never stabilise", () => {
    // The rule set validateChallengeSettings exists to reject: dst contains src. Matches double every pass,
    // so the length cap stops it before the pass limit.
    expect(() => applyWordfilters("lol", [{ src: "lol", dst: "lolol" }])).toThrow(
      "wordfilter output exceeded the maximum length"
    );
  });

  it("respects a custom maxPasses", () => {
    const cascading: WordfilterRule[] = [
      { src: "a", dst: "b" },
      { src: "b", dst: "c" },
      { src: "c", dst: "d" }
    ];
    expect(applyWordfilters("a", cascading, 2)).toBe("d");
    expect(() => applyWordfilters("lol", [{ src: "lol", dst: "lolol" }], 1)).toThrow(
      "wordfilter rules did not stabilise"
    );
  });

  it("folds case with Unicode simple case folding", () => {
    // KELVIN SIGN folds to k: a plain `i` regex left it alone (issue #14).
    expect(applyWordfilters("\u212Aat", [{ src: "kat", dst: "dog" }])).toBe("dog");
    expect(applyWordfilters("\u017Fpam", [{ src: "spam", dst: "ham" }])).toBe("ham");
    // LATIN CAPITAL I WITH DOT has no simple folding, so it is not an i.
    expect(applyWordfilters("\u0130stanbul", [{ src: "i", dst: "1" }])).toBe("\u0130stanbul");
  });

  // Issue #15: a text can need more passes than any constant, under a valid rule set.
  // The pass limit is part of the contract: every client gives up at the same point.
  it("gives up after MAX_PASSES passes, and not before", () => {
    const rules: WordfilterRule[] = [{ src: "ab", dst: "a" }];
    // Each pass removes one b, so n b's need n passes.
    expect(applyWordfilters("a" + "b".repeat(MAX_PASSES - 1), rules)).toBe("a");
    expect(() => applyWordfilters("a" + "b".repeat(MAX_PASSES + 1), rules)).toThrow(
      "wordfilter rules did not stabilise"
    );
  });

  it("lets text that grows and then settles finish within MAX_PASSES", () => {
    expect(applyWordfilters("ac", [{ src: "ab", dst: "a" }, { src: "c", dst: "b".repeat(20) }])).toBe("a");
  });

  // Two challenges' rules, each valid alone, merged into one call: the text cycles x -> y -> z -> x.
  it("stops a cycling text at MAX_PASSES, quickly", () => {
    const merged: WordfilterRule[] = [
      { src: "x", dst: "y" },
      { src: "z", dst: "x" },
      { src: "y", dst: "z" }
    ];
    const started = Date.now();
    expect(() => applyWordfilters("x".repeat(100), merged)).toThrow("wordfilter rules did not stabilise");
    expect(() => applyWordfilters("x".repeat(MAX_OUTPUT_LENGTH), merged)).toThrow(
      "wordfilter rules made too many replacements"
    );
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  // Review on #16: 256 one-character rules in a cycle, interleaved so each pass rewrites every character 128
  // times, cost 32 x 128 x 80,000 replacements (~15 s) under the pass and rule limits alone.
  it("stops a worst-case 256-rule cycle at MAX_REPLACEMENTS, quickly", () => {
    const symbols = Array.from({ length: 256 }, (_, index) => String.fromCodePoint(0x4e00 + index));
    const cycle: WordfilterRule[] = symbols.map((src, index) => ({ src, dst: symbols[(index + 1) % 256]! }));
    const interleaved = Array.from({ length: 128 }, (_, index) => [cycle[index]!, cycle[index + 128]!]).flat();
    const started = Date.now();
    // Each symbol is 3 UTF-8 bytes, so this is the longest text of them the length limit lets through.
    expect(() => applyWordfilters(symbols[0]!.repeat(Math.floor(MAX_OUTPUT_LENGTH / 3)), interleaved)).toThrow(
      "wordfilter rules made too many replacements"
    );
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("allows MAX_REPLACEMENTS replacements, and not one more", () => {
    const rules: WordfilterRule[] = [{ src: "a", dst: "b" }];
    expect(applyWordfilters("a".repeat(10), rules, MAX_PASSES, MAX_OUTPUT_LENGTH, 10)).toBe("b".repeat(10));
    expect(() => applyWordfilters("a".repeat(11), rules, MAX_PASSES, MAX_OUTPUT_LENGTH, 10)).toThrow(
      "wordfilter rules made too many replacements"
    );
    // A full rewrite of the largest post, cascaded through three rules, fits.
    const cascade: WordfilterRule[] = [
      { src: "a", dst: "b" },
      { src: "b", dst: "c" },
      { src: "c", dst: "d" }
    ];
    expect(3 * MAX_OUTPUT_LENGTH).toBeLessThanOrEqual(MAX_REPLACEMENTS);
    expect(applyWordfilters("a".repeat(MAX_OUTPUT_LENGTH), cascade)).toBe("d".repeat(MAX_OUTPUT_LENGTH));
  });

  // Infinity - 1 is Infinity, so a loop that looked for a change in the remaining budget stopped after a pass
  // that did replace something.
  it("keeps looping under a budget too large to count down", () => {
    const rules: WordfilterRule[] = [
      { src: "ab", dst: "c" },
      { src: "x", dst: "b" }
    ];
    expect(applyWordfilters("ax", rules, MAX_PASSES, MAX_OUTPUT_LENGTH, Infinity)).toBe("c");
    expect(applyWordfilters("ax", rules, MAX_PASSES, MAX_OUTPUT_LENGTH, 1e20)).toBe("c");
  });

  // Within MAX_PASSES a growing rule multiplies the length every pass; the cap stops it mid-pass.
  it("throws once a replacement grows the output past MAX_OUTPUT_LENGTH", () => {
    expect(() => applyWordfilters("a".repeat(1000), [{ src: "a", dst: "b".repeat(128) }])).toThrow(
      "wordfilter output exceeded the maximum length"
    );
    // Checked per replacement: one pass may not overshoot.
    expect(() => applyWordfilters("aaaa", [{ src: "a", dst: "xxxxxxxx" }], 8, 20)).toThrow(
      "wordfilter output exceeded the maximum length"
    );
    expect(applyWordfilters("aa", [{ src: "a", dst: "xxxxxxxx" }], 8, 16)).toBe("x".repeat(16));
  });

  // The length limit is in UTF-8 bytes, the unit BSIP-1 uses for size limits, not UTF-16 code units.
  it("measures the length limit in UTF-8 bytes", () => {
    // é is 2 bytes, 🙂 is 4 (and 2 UTF-16 units).
    expect(applyWordfilters("aa", [{ src: "a", dst: "é".repeat(8) }], 8, 32)).toBe("é".repeat(16));
    expect(() => applyWordfilters("aa", [{ src: "a", dst: "é".repeat(8) }], 8, 31)).toThrow(
      "wordfilter output exceeded the maximum length"
    );
    expect(applyWordfilters("ab", [{ src: "a", dst: "🙂" }], 8, 5)).toBe("🙂b");
    expect(() => applyWordfilters("ab", [{ src: "a", dst: "🙂" }], 8, 4)).toThrow(
      "wordfilter output exceeded the maximum length"
    );
    // 26,667 three-byte characters are 80,001 bytes, though only 26,667 UTF-16 units.
    expect(() => applyWordfilters("一".repeat(26_666) + "x", [{ src: "x", dst: "二" }])).toThrow(
      "wordfilter output exceeded the maximum length"
    );
    // Shrinking a multi-byte match is counted too: 3 bytes out, 1 in, so 6 bytes become 4, then 2.
    expect(applyWordfilters("一一", [{ src: "一", dst: "a" }], 8, 4)).toBe("aa");
    expect(() => applyWordfilters("一一", [{ src: "一", dst: "a" }], 8, 3)).toThrow(
      "wordfilter output exceeded the maximum length"
    );
  });

  it("counts UTF-8 bytes exactly as Buffer.byteLength does", () => {
    for (const text of ["", "abc", "é", "一", "🙂", "a🙂é一", "\uD800", "x\uDC00y", "\uD83D\uD83D\uDE42"]) {
      expect(utf8Length(text)).toBe(Buffer.byteLength(text, "utf8"));
    }
  });

  it("produces output the community accepts, containing no src", () => {
    const filtered = applyWordfilters("Cloud is cloud", rules);
    for (const { src } of rules) {
      expect(containsSrc(filtered, src)).toBe(false);
    }
  });
});
