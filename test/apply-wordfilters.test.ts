import { describe, expect, it } from "vitest";
import {
  applyWordfilters,
  containsSrc,
  DEFAULT_MAX_OUTPUT_LENGTH,
  DEFAULT_MAX_WORK,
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
    // The rule set validateChallengeSettings exists to reject: dst contains src. The text grows every pass, so
    // the pass limit grows with it and the length cap is what stops it.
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
  it("has no default pass limit, so settling text takes the passes it needs", () => {
    const rules: WordfilterRule[] = [{ src: "ab", dst: "a" }];
    expect(applyWordfilters("a" + "b".repeat(20), rules)).toBe("a");
    expect(applyWordfilters("a" + "b".repeat(500), rules)).toBe("a");
  });

  // A valid rule set can grow the text, and the grown text needs passes the input length never counted.
  it("lets text that grows and then settles take the passes it needs", () => {
    expect(applyWordfilters("ac", [{ src: "ab", dst: "a" }, { src: "c", dst: "b".repeat(20) }])).toBe("a");
    const doubling: WordfilterRule[] = [{ src: "ab", dst: "bba" }];
    const out = applyWordfilters("aaaaab", doubling);
    expect(containsSrc(out, "ab")).toBe(false);
    expect(out).toBe(applyWordfilters("aaaaab", doubling, 10_000));
  });

  // Review on #16: a pass limit tied to the output let a text growing every pass run ~1M passes, quadratic.
  // Two challenges' rules, each valid alone, merged into one call.
  it("stops text that grows every pass within the work budget, quickly", () => {
    const merged: WordfilterRule[] = [
      { src: "x", dst: "y" },
      { src: "y", dst: "xz" }
    ];
    const started = Date.now();
    expect(() => applyWordfilters("x", merged)).toThrow("wordfilter rules did not stabilise");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(() => applyWordfilters("x", merged, Infinity, Infinity, 10_000)).toThrow(
      "wordfilter rules did not stabilise"
    );
  });

  // Review on #16: counting only scanned characters let a one-character cycle run ~22M passes (~20 s).
  it("stops a short cycling text quickly, charging each pass a fixed cost per rule", () => {
    // Challenge A: x -> y. Challenge B: z -> x, y -> z. Each valid alone; merged, "x" cycles x -> y -> z -> x.
    const merged: WordfilterRule[] = [
      { src: "x", dst: "y" },
      { src: "z", dst: "x" },
      { src: "y", dst: "z" }
    ];
    const started = Date.now();
    expect(() => applyWordfilters("x", merged)).toThrow("wordfilter rules did not stabilise");
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("gives an input past the default work budget a few passes", () => {
    // One pass over 600,000 characters with 128 rules is already past the default budget.
    const rules: WordfilterRule[] = [
      { src: "ab", dst: "c" },
      ...Array.from({ length: 127 }, (_, index) => ({ src: `unused${index}`, dst: "-" }))
    ];
    const long = "ab".repeat(300_000);
    expect(long.length * rules.length).toBeGreaterThan(DEFAULT_MAX_WORK);
    expect(applyWordfilters(long, rules)).toBe("c".repeat(300_000));
  });

  it("throws once the output grows past maxLength", () => {
    const growing: WordfilterRule[] = [{ src: "lol", dst: "lolol" }];
    expect(() => applyWordfilters("lol", growing, 1_000_000, 50)).toThrow(
      "wordfilter output exceeded the maximum length"
    );
    // Checked per replacement: one pass may not overshoot.
    expect(() => applyWordfilters("aaaa", [{ src: "a", dst: "xxxxxxxx" }], 8, 20)).toThrow(
      "wordfilter output exceeded the maximum length"
    );
    expect(applyWordfilters("aa", [{ src: "a", dst: "xxxxxxxx" }], 8, 16)).toBe("x".repeat(16));
  });

  it("never caps the output below the input's own length", () => {
    const long = "y".repeat(DEFAULT_MAX_OUTPUT_LENGTH + 10);
    expect(applyWordfilters(long, [{ src: "y", dst: "z" }])).toBe("z".repeat(long.length));
  });

  it("produces output the community accepts, containing no src", () => {
    const filtered = applyWordfilters("Cloud is cloud", rules);
    for (const { src } of rules) {
      expect(containsSrc(filtered, src)).toBe(false);
    }
  });
});
