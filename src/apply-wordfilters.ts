// The client side of the `wordfilter/v1` contract. A community can only accept or reject, so the
// replacement has to happen on the side holding the signing key. This file is the loop that side has to
// run, kept free of any pkc-js import so it can be pulled into a browser bundle on its own.
//
// Most frontends will never install this package: they discover the contract through
// `community.challenges[i].publicOptions` and have no reason to know which package produced it, or that
// this one exists. The README carries this same loop as a copy-pasteable snippet for them, and that
// snippet is the contract. This export exists for the minority that does bundle the package, and must
// stay behaviourally identical to the README's version.

/**
 * The option key carrying the rules, and the only thing a client keys off to recognise the contract.
 *
 * Namespaced by contract rather than by package on purpose. A client that matched on the package name,
 * or on a generic `wordfilters` key, would lock every other implementation of the same behaviour out of
 * every UI. Anything that publishes this key claims to implement `wordfilter/v1`, whoever wrote it.
 */
export const WORDFILTER_V1_RULES_OPTION = "wordfilter/v1/rules";

/** The option key carrying the fields to filter. Optional, and defaults to {@link DEFAULT_FIELD_NAMES}. */
export const WORDFILTER_V1_FIELD_NAMES_OPTION = "wordfilter/v1/fieldNames";

export interface WordfilterRule {
  /** The literal string to look for. Never a regex, and matched under Unicode simple case folding. */
  src: string;
  /** What to replace it with. May be empty, which deletes the match. */
  dst: string;
}

// The free-text fields an ordinary author publishes. Paths are rooted at the challenge request's
// publication map, so the first segment is the publication type (comment, vote, commentEdit,
// commentModeration, communityEdit) and the rest is the path inside that publication as it is on the wire.
// Naming the type keeps `content` on a comment and `content` on a comment edit separately addressable, in
// case they ever diverge. Moderator and owner text (commentModeration.commentModeration.reason,
// communityEdit.communityEdit.title, ...) is opt-in through wordfilter/v1/fieldNames, not default. This
// list is part of the wordfilter/v1 contract: a client filtering fewer fields than a community checks gets
// rejected, so the README client snippet carries the same list.
export const DEFAULT_FIELD_NAMES: readonly string[] = [
  "comment.content",
  "comment.title",
  "comment.author.displayName",
  "commentEdit.content",
  "commentEdit.reason",
  "commentEdit.author.displayName",
  "vote.author.displayName"
];

/**
 * The default cap on the length of the text `applyWordfilters` produces, in UTF-16 code units. Far beyond
 * anything a publication can carry, so it never rejects legitimate text, but it stops a hostile rule set from
 * growing the text without bound before the pass limit is reached.
 */
export const DEFAULT_MAX_OUTPUT_LENGTH = 1024 * 1024;

/**
 * The default cap on the total work `applyWordfilters` does: the sum, over every pass, of the text's length
 * plus {@link PASS_OVERHEAD}, times the number of rules, which is what a pass costs. Around 67 million character comparisons, a fraction
 * of a second.
 *
 * Work, not passes. The number of passes a text needs depends on the text (`ab -> a` on `"a" + "b".repeat(n)`
 * needs n passes, and a valid `c -> bbbb...` grows the text so it needs passes its input never counted), so
 * any pass limit tied to the input rejects legitimate text. A pass limit tied to the output instead rises as
 * fast as a text that grows every pass, which leaves only the length cap and quadratic work: a hostile rule
 * set would freeze the client for minutes. A work budget lets a settling text take as many passes as it
 * needs, stops a growing or cycling one quickly, and costs the same whether the text grows or not.
 */
export const DEFAULT_MAX_WORK = 64 * 1024 * 1024;

/**
 * What a pass costs per rule beyond the characters it scans, in the same units: the `replace` call itself.
 * Without it a short text that cycles (`x -> y -> z -> x`, from two challenges' rules merged) costs almost
 * nothing per pass and runs tens of millions of passes before the budget notices.
 */
export const PASS_OVERHEAD = 64;

export const escapeRegExp = (str: string): string => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Case-insensitive means Unicode simple case folding, which is what the `u` + `i` flags give. The community
// check and the client replacement must use the same comparison, or some text can never pass: under plain `i`
// the client leaves the Kelvin sign alone while `toLowerCase()` turns it into `k` and the community rejects it.
// Simple folding maps every character to exactly one character, so any language can reproduce it.
const srcRegExp = (src: string, flags: "giu" | "iu"): RegExp => new RegExp(escapeRegExp(src), flags);

/** Whether `text` contains `src`, compared literally under Unicode simple case folding. */
export const containsSrc = (text: string, src: string): boolean => srcRegExp(src, "iu").test(text);

/** Whether `a` and `b` are the same string under Unicode simple case folding. */
export const equalsFolded = (a: string, b: string): boolean =>
  new RegExp(`^${escapeRegExp(a)}$`, "iu").test(b);

interface CompiledRule {
  pattern: RegExp;
  dst: string;
}

// `String.replace` with a global regex starts at 0 and resets `lastIndex`, so one compiled pattern per rule is
// safe to reuse across passes, and building it once keeps the fixed cost of a pass down.
const applyOnce = (text: string, rules: readonly CompiledRule[], maxLength: number): string =>
  rules.reduce((acc, { pattern, dst }) => {
    // Checked per replacement, not per pass: a single pass of `a -> <128 chars>` multiplies the length by 128.
    let length = acc.length;
    // The `() => dst` replacer, not a plain `dst`: `String.replace` reads `$&` and friends out of a string
    // replacement, and rules are literal on both sides.
    return acc.replace(pattern, (match) => {
      length += dst.length - match.length;
      if (length > maxLength) throw new Error("wordfilter output exceeded the maximum length");
      return dst;
    });
  }, text);

/**
 * Apply `rules` to `text` until the output stops changing.
 *
 * A single pass is not enough: a replacement can join with the text around it to create a new match,
 * so `[{src: "ab", dst: "c"}, {src: "x", dst: "b"}]` turns `"ax"` into `"ab"` in one pass, which the
 * community still rejects. Stable output contains no filtered word by definition, which is exactly what
 * the community checks for.
 *
 * @throws if the rules do not stabilise within `maxPasses` (unlimited by default) or within `maxWork` (see
 * {@link DEFAULT_MAX_WORK}), or the output grows past `maxLength`. These caps
 * exist to protect the client from a hostile rule set, not to define the contract: the community checks the
 * result and never sees the loop. A caller that catches the throw must not publish the text.
 * `validateChallengeSettings` rejects the rule sets that loop forever within one challenge (no `dst` may
 * contain any `src`), but a client cannot know which implementation published the rules it is applying.
 *
 * Two challenges on the same community can undo each other, which no per-challenge validator can see.
 * The README's client snippet merges the rules of every challenge covering a field into one call so the
 * loop sees the interaction; the result is then either this throw or a fixed point one challenge still
 * rejects, and either way the board is misconfigured.
 */
export function applyWordfilters(
  text: string,
  rules: readonly WordfilterRule[],
  maxPasses: number = Infinity,
  maxLength: number = Math.max(DEFAULT_MAX_OUTPUT_LENGTH, text.length),
  // At least a few passes over the input, so an input past the default budget still gets filtered.
  maxWork: number = Math.max(DEFAULT_MAX_WORK, 8 * text.length * rules.length)
): string {
  const compiled = rules.map(({ src, dst }) => ({ pattern: srcRegExp(src, "giu"), dst }));
  let out = text;
  let work = 0;
  for (let pass = 0; pass < maxPasses; pass++) {
    work += (out.length + PASS_OVERHEAD) * rules.length;
    if (work > maxWork) break;
    const next = applyOnce(out, compiled, maxLength);
    if (next === out) return out;
    out = next;
  }
  throw new Error("wordfilter rules did not stabilise");
}
