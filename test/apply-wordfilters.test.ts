import { describe, expect, it } from "vitest";
import {
  applyWordfilters,
  containsSrc,
  MAX_OUTPUT_LENGTH,
  MAX_PASSES,
  MAX_REPLACEMENTS,
  escapeRegExp,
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

  it("settles on text one challenge still rejects when two challenges undo each other", () => {
    // Neither challenge's validateChallengeSettings can see the other, so this cannot be caught at edit
    // time. A pass that replaces and then undoes the replacement leaves the string unchanged, which the
    // loop reads as stable, so it returns rather than throws. The community rejects the result and the
    // owner has a misconfigured board to fix; the README says so.
    const challengeA: WordfilterRule[] = [{ src: "foo", dst: "bar" }];
    const challengeB: WordfilterRule[] = [{ src: "bar", dst: "foo" }];
    expect(applyWordfilters("foo", [...challengeA, ...challengeB])).toBe("foo");
    expect(applyWordfilters("bar", [...challengeA, ...challengeB])).toBe("foo");
  });

  it("returns the input untouched when no rule matches", () => {
    expect(applyWordfilters("nothing here", rules)).toBe("nothing here");
  });

  it("returns the input untouched when there are no rules", () => {
    expect(applyWordfilters("cloud", [])).toBe("cloud");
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
    expect(() => applyWordfilters(symbols[0]!.repeat(MAX_OUTPUT_LENGTH), interleaved)).toThrow(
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

  it("produces output the community accepts, containing no src", () => {
    const filtered = applyWordfilters("Cloud is cloud", rules);
    for (const { src } of rules) {
      expect(containsSrc(filtered, src)).toBe(false);
    }
  });
});
