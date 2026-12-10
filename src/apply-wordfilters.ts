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
 * The most rules a community may publish across all its `wordfilter/v1` challenges together. Part of the
 * contract: a community MUST NOT publish more, and a client skips a community that does. A total rather than
 * a per-challenge limit, because a client merges every challenge's rules and a hostile community could
 * otherwise add challenges without end.
 */
export const MAX_RULES = 256;

/**
 * The most passes a client makes before giving up. Part of the contract, so every client agrees on which
 * texts can be posted: real rule sets settle in one pass, or two or three when replacements join up, and a
 * text that has not settled by now is not published.
 */
export const MAX_PASSES = 32;

/**
 * The longest text a replacement may produce, in UTF-8 bytes, the unit every BSIP measures lengths in: BSIP-4's
 * limit on a whole pubsub message. The point is the loop's memory, not the publication: within MAX_PASSES a
 * hostile rule like `a -> <128 chars>` multiplies the length every pass, long before pkc-js sees the result.
 * The cost is that a text which grows past it partway through and would have shrunk again cannot be posted.
 */
export const MAX_OUTPUT_LENGTH = 80_000;

/**
 * The most replacements a client makes across all passes before giving up. Part of the contract. Passes and
 * rules alone bound the work too loosely: 256 one-character rules forming a cycle, ordered so each pass
 * rewrites every character 128 times, cost 32 x 128 x 80,000 replacements, about 15 s. Real text needs at most
 * a few full rewrites of the largest post (80,000 replacements each), so this is three of those.
 */
export const MAX_REPLACEMENTS = 250_000;

export const escapeRegExp = (str: string): string => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether `text` is well-formed Unicode: no lone surrogate. `/\p{Cs}/u` matches only an unpaired surrogate,
 * because a paired one is read as the code point it encodes. `String.prototype.isWellFormed` says the same, but
 * is newer than this regex in browsers. Part of the contract: a rule set with an ill-formed `src` or `dst` is
 * malformed, and the loop refuses ill-formed text, which BSIP-4 forbids in a publication anyway.
 */
export const isWellFormed = (text: string): boolean => !/\p{Cs}/u.test(text);

/**
 * The UTF-8 byte length of `text`, as `Buffer.byteLength(text, "utf8")` and `TextEncoder` give it, without
 * allocating. A lone surrogate counts 3 bytes, the U+FFFD it is encoded as.
 */
export const utf8Length = (text: string): number => {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit < 0xdc00 && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
};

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
  dstBytes: number;
}

interface LoopState {
  /** The text's UTF-8 length, kept up to date by every replacement rather than recounted per rule. */
  bytes: number;
  /** Replacements made so far. Counted up, not down from the budget, which an Infinity budget never leaves. */
  replacements: number;
}

// `String.replace` with a global regex starts at 0 and resets `lastIndex`, so one compiled pattern per rule is
// safe to reuse across passes, and building it once keeps the fixed cost of a pass down.
// The text changes only through replacements, so adding each replacement's difference keeps `state.bytes`
// exact without rescanning the text. That needs well-formed text and rules: a `u` regex never matches half a
// surrogate pair, so replacing never pairs up two lone surrogates, which would make the count run high.
const applyOnce = (
  text: string,
  rules: readonly CompiledRule[],
  maxLength: number,
  maxReplacements: number,
  state: LoopState
): string =>
  rules.reduce(
    (acc, { pattern, dst, dstBytes }) =>
      // The `() => dst` replacer, not a plain `dst`: `String.replace` reads `$&` and friends out of a string
      // replacement, and rules are literal on both sides.
      acc.replace(pattern, (match) => {
        // Checked per replacement, not per pass: one pass of `a -> <128 chars>` multiplies the length by 128.
        state.bytes += dstBytes - utf8Length(match);
        if (state.bytes > maxLength) throw new Error("wordfilter output exceeded the maximum length");
        if (++state.replacements > maxReplacements) throw new Error("wordfilter rules made too many replacements");
        return dst;
      }),
    text
  );

/**
 * Apply `rules` to `text` until a pass makes no replacement.
 *
 * A single pass is not enough: a replacement can join with the text around it to create a new match,
 * so `[{src: "ab", dst: "c"}, {src: "x", dst: "b"}]` turns `"ax"` into `"ab"` in one pass, which the
 * community still rejects. A pass in which no rule matched proves no `src` is left, which is exactly what
 * the community checks for. A pass that leaves the text unchanged does not: `aa -> ab` then `bb -> ab` turn
 * `aab` into `abb` and back, and `aab` still contains `aa`.
 *
 * @throws if `text` or a rule is not well-formed Unicode ({@link isWellFormed}).
 * @throws if the `maxPasses`th pass ({@link MAX_PASSES}) still replaces something, or a replacement grows the
 * output past `maxLength` UTF-8 bytes ({@link MAX_OUTPUT_LENGTH}), or they make more than `maxReplacements`
 * ({@link MAX_REPLACEMENTS}) replacements in total. All three protect the client from a hostile rule set, and
 * all three are part of the contract so every client agrees on which texts can be posted. A caller that
 * catches the throw must not publish the text.
 * `validateChallengeSettings` rejects the rule sets that loop on every text (no `dst` may contain any `src` of
 * a challenge covering the same field), but a client cannot know which implementation published the rules it
 * is applying. Rules it accepts can still cycle on some texts, as `aa -> ab`, `bb -> ab` does on `aab`.
 *
 * Two challenges on the same community can undo each other. This package's validator rejects that when both
 * cover a field, but a client cannot rely on every implementation doing so.
 * The README's client snippet merges the rules of every challenge covering a field into one call so the
 * loop sees the interaction, and throws on it: the board is misconfigured.
 */
export function applyWordfilters(
  text: string,
  rules: readonly WordfilterRule[],
  maxPasses: number = MAX_PASSES,
  maxLength: number = MAX_OUTPUT_LENGTH,
  maxReplacements: number = MAX_REPLACEMENTS
): string {
  // An absent field passes through: clients call this on fields a publication may not have, such as a vote's
  // display name, and the community lets an absent field pass too.
  if (typeof text !== "string") return text;
  if (!isWellFormed(text) || !rules.every(({ src, dst }) => isWellFormed(src) && isWellFormed(dst))) {
    throw new Error("wordfilter text and rules must be well-formed Unicode");
  }
  const compiled = rules.map(({ src, dst }) => ({ pattern: srcRegExp(src, "giu"), dst, dstBytes: utf8Length(dst) }));
  const state: LoopState = { bytes: utf8Length(text), replacements: 0 };
  let out = text;
  for (let pass = 0; pass < maxPasses; pass++) {
    const replacementsBefore = state.replacements;
    out = applyOnce(out, compiled, maxLength, maxReplacements, state);
    if (state.replacements === replacementsBefore) return out;
  }
  throw new Error("wordfilter rules did not stabilise");
}
