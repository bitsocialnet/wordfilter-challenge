import Logger, { createLogger } from "@pkcprotocol/pkc-logger";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import wordfilterChallenge, {
  description,
  optionInputs,
  validateChallengeSettings
} from "../src/wordfilter-challenge.js";
import {
  applyWordfilters,
  DEFAULT_FIELD_NAMES,
  WORDFILTER_V1_FIELD_NAMES_OPTION,
  WORDFILTER_V1_RULES_OPTION,
  type WordfilterRule
} from "../src/apply-wordfilters.js";
import type {
  ChallengeResultInput,
  CommunityChallengeSetting,
  GetChallengeArgsInput
} from "../src/types.js";

const log = Logger({ namespace: "wordfilter-challenge:test" });

const DEFAULT_RULES: WordfilterRule[] = [
  { src: "cloud", dst: "butt" },
  { src: "spamword", dst: "" }
];

const DEFAULT_ERROR =
  "This community replaces certain words. Please repost with the replacements applied.";

const buildSettings = (params: {
  wordfilters?: string;
  fieldNames?: string;
  error?: string;
  publicOptions?: string[];
}): CommunityChallengeSetting => {
  const options: Record<string, string> = {};
  if (params.wordfilters !== undefined) options[WORDFILTER_V1_RULES_OPTION] = params.wordfilters;
  if (params.fieldNames !== undefined) options[WORDFILTER_V1_FIELD_NAMES_OPTION] = params.fieldNames;
  if (params.error !== undefined) options["error"] = params.error;

  return {
    name: "wordfilter",
    options,
    publicOptions: params.publicOptions ?? [WORDFILTER_V1_RULES_OPTION]
  } as CommunityChallengeSetting;
};

type ChallengeRequestMessage = GetChallengeArgsInput["challengeRequestMessage"];
type PublicationType = "comment" | "vote" | "commentEdit" | "commentModeration" | "communityEdit";
type Publication<K extends PublicationType> = NonNullable<ChallengeRequestMessage[K]>;

// The fixtures below are typed against pkc-js's own challenge-time publication types, so tsc rejects a
// field that does not exist on the wire (a `content` on a commentModeration, say) instead of the test
// quietly passing against a shape no client can send.
const COMMENT_CID = "QmbWqxBEKC3P8tqsKc98xmWNzrzDtRLMiMPL8wBuTGsMnR";

const buildAuthor = (
  overrides: Partial<Publication<"comment">["author"]> = {}
): Publication<"comment">["author"] => ({
  address: "author.bso",
  publicKey: "authorPublicKey",
  ...overrides
});

// Sign nothing, but shape the signature the way pkc-js does: every other property on the publication
// is a signed property.
const withSignature = <T extends object>(unsigned: T) => ({
  ...unsigned,
  signature: {
    type: "ed25519",
    signature: "signature",
    publicKey: "authorPublicKey",
    signedPropertyNames: Object.keys(unsigned)
  }
});

const PUBLICATION_BASE = {
  communityName: "community.bso",
  communityPublicKey: "communityPublicKey",
  protocolVersion: "1.0.0",
  timestamp: 1_700_000_000
};

const buildComment = (overrides: Partial<Publication<"comment">> = {}): Publication<"comment"> =>
  withSignature({ ...PUBLICATION_BASE, author: buildAuthor(), ...overrides });

const buildCommentEdit = (overrides: Partial<Publication<"commentEdit">> = {}): Publication<"commentEdit"> =>
  withSignature({ ...PUBLICATION_BASE, author: buildAuthor(), commentCid: COMMENT_CID, ...overrides });

const buildVote = (overrides: Partial<Publication<"vote">> = {}): Publication<"vote"> =>
  withSignature({ ...PUBLICATION_BASE, author: buildAuthor(), commentCid: COMMENT_CID, vote: 1, ...overrides });

const buildCommentModeration = (
  overrides: Partial<Publication<"commentModeration">> = {}
): Publication<"commentModeration"> =>
  withSignature({
    ...PUBLICATION_BASE,
    author: buildAuthor(),
    commentCid: COMMENT_CID,
    commentModeration: { removed: true },
    ...overrides
  });

const buildCommunityEdit = (
  overrides: Partial<Publication<"communityEdit">> = {}
): Publication<"communityEdit"> =>
  withSignature({ ...PUBLICATION_BASE, author: buildAuthor(), communityEdit: {}, ...overrides });

const runChallenge = async <K extends PublicationType>(params: {
  settings: CommunityChallengeSetting;
  publicationType: K;
  publication: Publication<K>;
  log?: GetChallengeArgsInput["log"];
}): Promise<Extract<ChallengeResultInput, { success: boolean }>> => {
  const challengeFile = wordfilterChallenge({ challengeSettings: params.settings });

  const result = await challengeFile.getChallenge({
    challengeRequestMessage: {
      [params.publicationType]: params.publication
    } as unknown as ChallengeRequestMessage,
    challengeIndex: 0,
    community: {} as unknown as GetChallengeArgsInput["community"],
    log: params.log ?? log
  });

  if (!("success" in result)) {
    throw new Error("Expected a challenge result");
  }

  return result;
};

const runWithRules = (
  comment: Partial<Publication<"comment">>,
  rules: WordfilterRule[] = DEFAULT_RULES,
  extra: { fieldNames?: string; error?: string } = {}
) =>
  runChallenge({
    settings: buildSettings({ wordfilters: JSON.stringify(rules), ...extra }),
    publicationType: "comment",
    publication: buildComment(comment)
  });

describe("the challenge file", () => {
  it("returns the hooks pkc-js expects", () => {
    const challengeFile = wordfilterChallenge({
      challengeSettings: buildSettings({ wordfilters: JSON.stringify(DEFAULT_RULES) })
    });

    expect(challengeFile.type).toBe("text/plain");
    expect(challengeFile.description).toBe(description);
    expect(challengeFile.optionInputs).toBe(optionInputs);
    expect(typeof challengeFile.getChallenge).toBe("function");
    expect(typeof challengeFile.validateChallengeSettings).toBe("function");
  });

  it("declares every option the README documents, with the rules required", () => {
    const declared = optionInputs.map((input) => input.option);
    expect(declared).toEqual(["wordfilter/v1/rules", "wordfilter/v1/fieldNames", "error"]);
    expect(optionInputs.find((input) => input.option === WORDFILTER_V1_RULES_OPTION)?.required).toBe(
      true
    );
  });

  // These two strings are the wire contract. Clients recognise wordfilter/v1 by the presence of the rules
  // key in a community's publicOptions, and most of them never install this package, so renaming either
  // constant silently stops every such client from filtering. Asserting the literals here makes a rename
  // a test failure rather than a field report.
  it("pins the contract option keys", () => {
    expect(WORDFILTER_V1_RULES_OPTION).toBe("wordfilter/v1/rules");
    expect(WORDFILTER_V1_FIELD_NAMES_OPTION).toBe("wordfilter/v1/fieldNames");
  });

  // The default field list is contract too: a client that filters the defaults and a community that checks
  // them have to agree without either reading wordfilter/v1/fieldNames. The README client snippet carries
  // the same literal list.
  it("pins the default field names", () => {
    expect(DEFAULT_FIELD_NAMES).toEqual([
      "comment.content",
      "comment.title",
      "comment.author.displayName",
      "commentEdit.content",
      "commentEdit.reason",
      "commentEdit.author.displayName",
      "vote.author.displayName"
    ]);
  });

  // The factory runs on load as well as on edit, so a throw here fails community startup rather than the
  // offending edit.
  it("does not throw on a config validateChallengeSettings would reject", () => {
    expect(() =>
      wordfilterChallenge({ challengeSettings: buildSettings({ wordfilters: "not json" }) })
    ).not.toThrow();
  });
});

describe("getChallenge", () => {
  it("rejects a publication that still contains a filtered word", async () => {
    const result = await runWithRules({ content: "I love the cloud" });
    expect(result).toEqual({ success: false, error: DEFAULT_ERROR });
  });

  it("accepts a publication with the replacements already applied", async () => {
    const content = applyWordfilters("I love the cloud", DEFAULT_RULES);
    const result = await runWithRules({ content });
    expect(result).toEqual({ success: true });
  });

  it("matches case-insensitively", async () => {
    for (const content of ["CLOUD", "Cloud", "cLoUd"]) {
      expect(await runWithRules({ content })).toEqual({ success: false, error: DEFAULT_ERROR });
    }
  });

  // Issue #14: the community and the client must agree on case-insensitivity, or some text can never pass.
  // Both use Unicode simple case folding.
  describe("case folding agrees with the client", () => {
    const cases: { rules: WordfilterRule[]; content: string }[] = [
      // KELVIN SIGN folds to k. toLowerCase() agreed, a plain `i` regex did not: rejected, unfixable.
      { rules: [{ src: "kat", dst: "dog" }], content: "a \u212Aat sat" },
      // LATIN CAPITAL I WITH DOT has no simple folding. toLowerCase() made it "i" + U+0307 and rejected it,
      // while no client regex could replace it.
      { rules: [{ src: "i", dst: "1" }], content: "\u0130stanbul" },
      // LONG S folds to s.
      { rules: [{ src: "spam", dst: "ham" }], content: "\u017Fpam" },
      { rules: [{ src: "\u03C3", dst: "s" }], content: "\u03A3\u03C3\u03C2" }
    ];

    for (const { rules, content } of cases) {
      it(`accepts the client's output for ${JSON.stringify(content)} under ${JSON.stringify(rules)}`, async () => {
        expect(await runWithRules({ content: applyWordfilters(content, rules) }, rules)).toEqual({ success: true });
      });
    }

    it("rejects the Kelvin sign spelling of a filtered word", async () => {
      expect(await runWithRules({ content: "\u212Aat" }, [{ src: "kat", dst: "dog" }])).toEqual({
        success: false,
        error: DEFAULT_ERROR
      });
    });

    it("accepts a dotted capital I that does not fold to i", async () => {
      expect(await runWithRules({ content: "\u0130stanbul" }, [{ src: "i", dst: "1" }])).toEqual({ success: true });
    });
  });

  it("matches a filtered word inside a larger word", async () => {
    const result = await runWithRules({ content: "cloudflare" });
    expect(result).toEqual({ success: false, error: DEFAULT_ERROR });
  });

  it("checks title and author.displayName by default", async () => {
    expect(await runWithRules({ title: "cloud good" })).toEqual({
      success: false,
      error: DEFAULT_ERROR
    });
    expect(await runWithRules({ author: buildAuthor({ displayName: "cloud fan" }) })).toEqual({
      success: false,
      error: DEFAULT_ERROR
    });
  });

  it("uses the owner's error message when set", async () => {
    const error = "This board replaces certain words.";
    const result = await runWithRules({ content: "cloud" }, DEFAULT_RULES, { error });
    expect(result).toEqual({ success: false, error });
  });

  it("checks only the configured fieldNames", async () => {
    const fieldNames = JSON.stringify(["comment.title"]);
    expect(await runWithRules({ content: "cloud" }, DEFAULT_RULES, { fieldNames })).toEqual({
      success: true
    });
    expect(await runWithRules({ title: "cloud" }, DEFAULT_RULES, { fieldNames })).toEqual({
      success: false,
      error: DEFAULT_ERROR
    });
  });

  it("resolves dot-notation paths of any depth", async () => {
    const fieldNames = JSON.stringify(["comment.author.displayName"]);
    expect(
      await runWithRules({ author: buildAuthor({ displayName: "cloud" }) }, DEFAULT_RULES, { fieldNames })
    ).toEqual({ success: false, error: DEFAULT_ERROR });
  });

  // publication-match treats a missing property as a failure, which would reject every vote.
  describe("absent fields pass cleanly", () => {
    it("passes when the whole parent object of a path is missing", async () => {
      expect(await runWithRules({ content: "clean" })).toEqual({ success: true });
    });

    // BSIP-25: a segment indexes into an array by its decimal form.
    it("resolves an array element by its decimal index", async () => {
      const fieldNames = JSON.stringify(["comment.flairs.1.text"]);
      const flairs = [{ text: "fine" }, { text: "cloud" }];
      expect(await runWithRules({ content: "clean", flairs }, DEFAULT_RULES, { fieldNames })).toEqual({
        success: false,
        error: DEFAULT_ERROR
      });
    });

    it("passes when a path resolves to a non-string", async () => {
      const fieldNames = JSON.stringify(["comment.author"]);
      expect(
        await runWithRules({ author: buildAuthor({ displayName: "cloud" }) }, DEFAULT_RULES, { fieldNames })
      ).toEqual({ success: true });
    });
  });

  // getChallenge derives the publication from whichever of these the challenge request carries and runs
  // the same field lookup on it. Each type gets its own test, with the shape that type actually has on
  // the wire, so a regression limited to one type fails the test that names it.
  describe("publication types", () => {
    const settings = buildSettings({ wordfilters: JSON.stringify(DEFAULT_RULES) });
    const nested = (fieldNames: string[]) =>
      buildSettings({ wordfilters: JSON.stringify(DEFAULT_RULES), fieldNames: JSON.stringify(fieldNames) });

    it("rejects a comment whose content contains a filtered word", async () => {
      const result = await runChallenge({
        settings,
        publicationType: "comment",
        publication: buildComment({ title: "hello", content: "I love the cloud" })
      });
      expect(result).toEqual({ success: false, error: DEFAULT_ERROR });
    });

    it("passes a link post, which has no content", async () => {
      const result = await runChallenge({
        settings,
        publicationType: "comment",
        publication: buildComment({ title: "a picture", link: "https://example.com/picture.png" })
      });
      expect(result).toEqual({ success: true });
    });

    it("rejects a comment edit whose new content contains a filtered word", async () => {
      const result = await runChallenge({
        settings,
        publicationType: "commentEdit",
        publication: buildCommentEdit({ content: "edited to mention the cloud" })
      });
      expect(result).toEqual({ success: false, error: DEFAULT_ERROR });
    });

    it("passes a comment edit whose new content is clean", async () => {
      const result = await runChallenge({
        settings,
        publicationType: "commentEdit",
        publication: buildCommentEdit({ content: applyWordfilters("edited to mention the cloud", DEFAULT_RULES) })
      });
      expect(result).toEqual({ success: true });
    });

    it("passes a comment edit that changes no text, such as a delete", async () => {
      const result = await runChallenge({
        settings,
        publicationType: "commentEdit",
        publication: buildCommentEdit({ deleted: true })
      });
      expect(result).toEqual({ success: true });
    });

    it("rejects a comment edit whose reason contains a filtered word", async () => {
      const result = await runChallenge({
        settings,
        publicationType: "commentEdit",
        publication: buildCommentEdit({ deleted: true, reason: "posted about the cloud" })
      });
      expect(result).toEqual({ success: false, error: DEFAULT_ERROR });
    });

    it("checks a comment edit's author.displayName by default", async () => {
      const result = await runChallenge({
        settings,
        publicationType: "commentEdit",
        publication: buildCommentEdit({ spoiler: true, author: buildAuthor({ displayName: "cloud fan" }) })
      });
      expect(result).toEqual({ success: false, error: DEFAULT_ERROR });
    });

    // publication-match treats a missing property as a failure, which would reject every vote.
    it("passes a vote, which has no content or title", async () => {
      const result = await runChallenge({
        settings,
        publicationType: "vote",
        publication: buildVote({ vote: -1 })
      });
      expect(result).toEqual({ success: true });
    });

    it("checks a vote's author.displayName by default", async () => {
      const result = await runChallenge({
        settings,
        publicationType: "vote",
        publication: buildVote({ author: buildAuthor({ displayName: "cloud voter" }) })
      });
      expect(result).toEqual({ success: false, error: DEFAULT_ERROR });
    });

    // The first path segment is the publication type, so a path scoped to one type never sees another.
    it("applies a path only to the publication type it names", async () => {
      const editsOnly = nested(["commentEdit.content"]);
      expect(
        await runChallenge({
          settings: editsOnly,
          publicationType: "comment",
          publication: buildComment({ content: "cloud" })
        })
      ).toEqual({ success: true });
      expect(
        await runChallenge({
          settings: editsOnly,
          publicationType: "commentEdit",
          publication: buildCommentEdit({ content: "cloud" })
        })
      ).toEqual({ success: false, error: DEFAULT_ERROR });
    });

    // Moderator text is not in the defaults. An owner who wants it filtered names the path, doubled
    // segment and all, because that is where pkc-js puts it on the wire.
    it("passes a comment moderation with the default fields, whatever its reason or displayName", async () => {
      const result = await runChallenge({
        settings,
        publicationType: "commentModeration",
        publication: buildCommentModeration({
          commentModeration: { removed: true, reason: "cloud talk" },
          author: buildAuthor({ displayName: "cloud mod" })
        })
      });
      expect(result).toEqual({ success: true });
    });

    it("rejects a comment moderation whose reason contains a filtered word, when the path is configured", async () => {
      const reason = nested(["commentModeration.commentModeration.reason"]);
      expect(
        await runChallenge({
          settings: reason,
          publicationType: "commentModeration",
          publication: buildCommentModeration({ commentModeration: { removed: true, reason: "cloud talk" } })
        })
      ).toEqual({ success: false, error: DEFAULT_ERROR });
      expect(
        await runChallenge({
          settings: reason,
          publicationType: "commentModeration",
          publication: buildCommentModeration({ commentModeration: { removed: true } })
        })
      ).toEqual({ success: true });
    });

    // Owner text is not in the defaults either.
    it("passes a community edit with the default fields, whatever its title or description", async () => {
      const result = await runChallenge({
        settings,
        publicationType: "communityEdit",
        publication: buildCommunityEdit({
          communityEdit: { title: "the cloud board", description: "all about the cloud" },
          author: buildAuthor({ displayName: "cloud owner" })
        })
      });
      expect(result).toEqual({ success: true });
    });

    it("rejects a community edit whose title or description contains a filtered word, when the paths are configured", async () => {
      const paths = nested(["communityEdit.communityEdit.title", "communityEdit.communityEdit.description"]);
      expect(
        await runChallenge({
          settings: paths,
          publicationType: "communityEdit",
          publication: buildCommunityEdit({ communityEdit: { title: "the cloud board" } })
        })
      ).toEqual({ success: false, error: DEFAULT_ERROR });
      expect(
        await runChallenge({
          settings: paths,
          publicationType: "communityEdit",
          publication: buildCommunityEdit({ communityEdit: { description: "all about the cloud" } })
        })
      ).toEqual({ success: false, error: DEFAULT_ERROR });
      expect(
        await runChallenge({
          settings: paths,
          publicationType: "communityEdit",
          publication: buildCommunityEdit({ communityEdit: { roles: { "mod.bso": { role: "moderator" } } } })
        })
      ).toEqual({ success: true });
    });
  });

  it("passes when the rule set is empty", async () => {
    expect(await runWithRules({ content: "cloud" }, [])).toEqual({ success: true });
  });

  it("passes when wordfilters is not set at all", async () => {
    const result = await runChallenge({
      settings: buildSettings({}),
      publicationType: "comment",
      publication: buildComment({ content: "cloud" })
    });
    expect(result).toEqual({ success: true });
  });

  it("fails loudly on a config that predates validateChallengeSettings", async () => {
    const result = await runChallenge({
      settings: buildSettings({ wordfilters: "not json" }),
      publicationType: "comment",
      publication: buildComment({ content: "anything" })
    });
    expect(result.success).toBe(false);
    expect((result as { error: string }).error).toContain("Invalid wordfilter challenge settings");
  });

  // A bare `content` resolves to nothing on the publication map, so without this it would pass everything:
  // a wordfilter that has quietly stopped filtering.
  it("fails loudly on a config whose paths predate the publication-type prefix", async () => {
    const result = await runChallenge({
      settings: buildSettings({ wordfilters: JSON.stringify(DEFAULT_RULES), fieldNames: '["content"]' }),
      publicationType: "comment",
      publication: buildComment({ content: "cloud" })
    });
    expect(result.success).toBe(false);
    expect((result as { error: string }).error).toContain("must start with a publication type");
  });

  it("reports a challenge request carrying no publication", async () => {
    const challengeFile = wordfilterChallenge({
      challengeSettings: buildSettings({ wordfilters: JSON.stringify(DEFAULT_RULES) })
    });
    const result = await challengeFile.getChallenge({
      challengeRequestMessage: {} as unknown as GetChallengeArgsInput["challengeRequestMessage"],
      challengeIndex: 0,
      community: {} as unknown as GetChallengeArgsInput["community"],
      log
    });
    expect(result).toEqual({
      success: false,
      error: "Could not derive publication from challenge request."
    });
  });

  it("accepts anything applyWordfilters produced, for a cascading rule set", async () => {
    const cascading: WordfilterRule[] = [
      { src: "ab", dst: "q" },
      { src: "x", dst: "b" }
    ];
    expect(await runWithRules({ content: "ax" }, cascading)).toEqual({
      success: false,
      error: DEFAULT_ERROR
    });
    expect(await runWithRules({ content: applyWordfilters("ax", cascading) }, cascading)).toEqual({
      success: true
    });
  });
});

describe("getChallenge logging", () => {
  const namespace = "wordfilter-challenge:logging-test";

  // The buffer keeps only enabled namespaces, errors included.
  beforeAll(() => Logger.enable(`${namespace}*`));
  afterAll(() => Logger.disable());

  const linesFor = async (
    settings: CommunityChallengeSetting,
    comment: Partial<Publication<"comment">>
  ) => {
    const testLog = createLogger({ namespace });
    await runChallenge({
      settings,
      publicationType: "comment",
      publication: buildComment(comment),
      log: testLog
    });
    return testLog.getLogs().entries.map(({ level, msg }) => ({ level, msg }));
  };

  it("logs the field, rule index and src of a rejection, and not the field's value", async () => {
    const lines = await linesFor(buildSettings({ wordfilters: JSON.stringify(DEFAULT_RULES) }), {
      content: "private prose SPAMWORD more prose"
    });
    expect(lines).toEqual([
      { level: "log", msg: 'rejected: comment.content matches wordfilter/v1/rules[1] ("spamword")' }
    ]);
  });

  it("logs a src containing format specifiers verbatim", async () => {
    const lines = await linesFor(
      buildSettings({ wordfilters: JSON.stringify([{ src: "100%% %s", dst: "all" }]) }),
      { content: "100%% %s" }
    );
    expect(lines.map(({ msg }) => msg)).toEqual([
      'rejected: comment.content matches wordfilter/v1/rules[0] ("100%% %s")'
    ]);
  });

  it("logs nothing for a publication that passes", async () => {
    expect(
      await linesFor(buildSettings({ wordfilters: JSON.stringify(DEFAULT_RULES) }), { content: "butt" })
    ).toEqual([]);
  });

  it("logs unparseable settings as an error", async () => {
    const lines = await linesFor(buildSettings({ wordfilters: "not json" }), { content: "anything" });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.level).toBe("error");
    expect(lines[0]?.msg).toContain(
      "Invalid wordfilter challenge settings: wordfilter/v1/rules is not valid JSON"
    );
  });

  it("logs a challenge request carrying no publication", async () => {
    const testLog = createLogger({ namespace });
    await wordfilterChallenge({
      challengeSettings: buildSettings({ wordfilters: JSON.stringify(DEFAULT_RULES) })
    }).getChallenge({
      challengeRequestMessage: {} as unknown as GetChallengeArgsInput["challengeRequestMessage"],
      challengeIndex: 0,
      community: {} as unknown as GetChallengeArgsInput["community"],
      log: testLog
    });
    expect(testLog.getLogs().entries.map(({ level, msg }) => ({ level, msg }))).toEqual([
      { level: "log", msg: "Could not derive publication from challenge request." }
    ]);
  });
});

describe("validateChallengeSettings", () => {
  // pkc-js passes the hook no challengeSettings (pkc-js#651), so the factory has to bind its own.
  it("validates the factory's settings when called the way pkc-js calls it", () => {
    const validateThroughFactory = (wordfilters: string) => {
      const args = {
        community: {},
        challengeIndex: 0,
        log
      } as unknown as Parameters<
        NonNullable<ReturnType<typeof wordfilterChallenge>["validateChallengeSettings"]>
      >[0];
      const challengeFile = wordfilterChallenge({ challengeSettings: buildSettings({ wordfilters }) });
      return challengeFile.validateChallengeSettings?.(args);
    };

    expect(() => validateThroughFactory(JSON.stringify(DEFAULT_RULES))).not.toThrow();
    expect(() => validateThroughFactory("not json")).toThrow(`${WORDFILTER_V1_RULES_OPTION} is not valid JSON`);
  });

  const expectValid = (settings: CommunityChallengeSetting) =>
    expect(() => validateChallengeSettings({ challengeSettings: settings })).not.toThrow();

  const expectRejected = (settings: CommunityChallengeSetting, message: string | RegExp) =>
    expect(() => validateChallengeSettings({ challengeSettings: settings })).toThrow(message);

  it("accepts the README's example config", () => {
    expectValid(
      buildSettings({
        wordfilters: JSON.stringify(DEFAULT_RULES),
        fieldNames: JSON.stringify(DEFAULT_FIELD_NAMES),
        error: "This board replaces certain words.",
        publicOptions: [WORDFILTER_V1_RULES_OPTION, WORDFILTER_V1_FIELD_NAMES_OPTION, "error"]
      })
    );
  });

  it("rejects wordfilters missing from publicOptions", () => {
    expectRejected(
      buildSettings({ wordfilters: JSON.stringify(DEFAULT_RULES), publicOptions: [] }),
      /wordfilter\/v1\/rules must be listed in publicOptions/
    );
    expectRejected(
      buildSettings({ wordfilters: JSON.stringify(DEFAULT_RULES), publicOptions: ["error"] }),
      /wordfilter\/v1\/rules must be listed in publicOptions/
    );
  });

  // The 0.1.x keys. A community that was never migrated must fail loudly: getChallenge reading no rules
  // would return success for everything, which is a wordfilter that has quietly stopped filtering. In a
  // live community core rejects the undeclared option before this hook is ever reached, so this is the
  // second of two guards, not the only one.
  it("rejects the pre-contract wordfilters and fieldNames keys", () => {
    const legacy = {
      name: "wordfilter",
      options: { wordfilters: JSON.stringify(DEFAULT_RULES), fieldNames: '["content"]' },
      publicOptions: ["wordfilters", "fieldNames"]
    } as CommunityChallengeSetting;

    expectRejected(legacy, /wordfilter\/v1\/rules must be listed in publicOptions/);
  });

  it("rejects unparseable wordfilters JSON", () => {
    expectRejected(buildSettings({ wordfilters: "{not json" }), /wordfilter\/v1\/rules is not valid JSON/);
  });

  it("rejects wordfilters that is not an array of objects", () => {
    expectRejected(buildSettings({ wordfilters: '{"src":"a","dst":"b"}' }), /must be a JSON array/);
    expectRejected(buildSettings({ wordfilters: '["cloud"]' }), /wordfilter\/v1\/rules\[0\] must be an object/);
    expectRejected(buildSettings({ wordfilters: '[{"dst":"b"}]' }), /wordfilter\/v1\/rules\[0\]\.src must be a string/);
    expectRejected(buildSettings({ wordfilters: '[{"src":"a"}]' }), /wordfilter\/v1\/rules\[0\]\.dst must be a string/);
  });

  it("rejects an empty src", () => {
    expectRejected(
      buildSettings({ wordfilters: JSON.stringify([{ src: "", dst: "x" }]) }),
      /wordfilter\/v1\/rules\[0\]\.src must not be empty/
    );
  });

  it("rejects src === dst, case-insensitively", () => {
    expectRejected(
      buildSettings({ wordfilters: JSON.stringify([{ src: "lol", dst: "lol" }]) }),
      /replaces nothing/
    );
    expectRejected(
      buildSettings({ wordfilters: JSON.stringify([{ src: "LOL", dst: "lol" }]) }),
      /replaces nothing/
    );
  });

  it("rejects the same src in more than one rule, case-insensitively", () => {
    expectRejected(
      buildSettings({
        wordfilters: JSON.stringify([
          { src: "a", dst: "b" },
          { src: "A", dst: "c" }
        ])
      }),
      /is already the src of rule 0/
    );
  });

  it("compares src and dst under Unicode simple case folding", () => {
    // KELVIN SIGN folds to k.
    expectRejected(
      buildSettings({ wordfilters: JSON.stringify([{ src: "k", dst: "\u212A" }]) }),
      /replaces nothing/
    );
    expectRejected(
      buildSettings({
        wordfilters: JSON.stringify([
          { src: "k", dst: "x" },
          { src: "\u212A", dst: "y" }
        ])
      }),
      /is already the src of rule 0/
    );
    expectRejected(
      buildSettings({ wordfilters: JSON.stringify([{ src: "k", dst: "o\u212A" }]) }),
      /contains rule 0's src/
    );
    // "i" + U+0307 is what toLowerCase() makes of U+0130, but under simple folding they differ.
    expectValid(buildSettings({ wordfilters: JSON.stringify([{ src: "i", dst: "\u0130" }]) }));
  });

  it("rejects a dst containing its own src, the rule that keeps the client loop terminating", () => {
    expectRejected(
      buildSettings({ wordfilters: JSON.stringify([{ src: "lol", dst: "lolol" }]) }),
      /contains rule 0's src/
    );
  });

  it("rejects a dst containing another rule's src", () => {
    expectRejected(
      buildSettings({
        wordfilters: JSON.stringify([
          { src: "a", dst: "zz" },
          { src: "z", dst: "y" }
        ])
      }),
      /contains rule 1's src/
    );
  });

  it("rejects a dst that contains a src case-insensitively", () => {
    expectRejected(
      buildSettings({ wordfilters: JSON.stringify([{ src: "lol", dst: "LOLOL" }]) }),
      /contains rule 0's src/
    );
  });

  const manyRules = (count: number, prefix = "src") =>
    Array.from({ length: count }, (_, index) => ({ src: `${prefix}${index}`, dst: `replacement${index}` }));

  it("rejects more than 256 rules in one challenge", () => {
    expectRejected(buildSettings({ wordfilters: JSON.stringify(manyRules(257)) }), /the maximum is 256/);
    expectValid(buildSettings({ wordfilters: JSON.stringify(manyRules(256)) }));
  });

  // Clients merge every wordfilter challenge's rules, so the limit is on the community's total.
  it("rejects more than 256 rules across the community's wordfilter challenges", () => {
    const own = buildSettings({ wordfilters: JSON.stringify(manyRules(200, "a")) });
    const validate = (others: CommunityChallengeSetting[]) =>
      validateChallengeSettings({
        challengeSettings: own,
        community: { settings: { challenges: [own, ...others] } }
      });

    expect(() => validate([buildSettings({ wordfilters: JSON.stringify(manyRules(57, "b")) })])).toThrow(
      /publish 257 wordfilter\/v1\/rules in total, the maximum is 256/
    );
    expect(() => validate([buildSettings({ wordfilters: JSON.stringify(manyRules(56, "b")) })])).not.toThrow();
    // Challenges without the rules key, and another challenge's unparseable rules, count as none.
    expect(() =>
      validate([
        { name: "captcha", options: {} } as CommunityChallengeSetting,
        buildSettings({ wordfilters: "not json" })
      ])
    ).not.toThrow();
  });

  // Clients merge every wordfilter challenge's rules, so a loop across challenges is a loop.
  it("rejects a dst containing another wordfilter challenge's src, in either direction", () => {
    const own = buildSettings({ wordfilters: JSON.stringify([{ src: "x", dst: "y" }]) });
    const validate = (other: WordfilterRule[]) =>
      validateChallengeSettings({
        challengeSettings: own,
        challengeIndex: 0,
        community: { settings: { challenges: [own, buildSettings({ wordfilters: JSON.stringify(other) })] } }
      });
    expect(() => validate([{ src: "Y", dst: "z" }])).toThrow(/dst 'y' contains src 'Y' across this challenge and challenge 1/);
    expect(() => validate([{ src: "z", dst: "oxo" }])).toThrow(/dst 'oxo' contains src 'x'/);
    expect(() => validate([{ src: "z", dst: "w" }])).not.toThrow();
  });

  // Clients merge rules per field, so challenges on disjoint fields never meet (review on #16).
  it("allows a dst containing another challenge's src when the two cover no field in common", () => {
    const names = buildSettings({
      wordfilters: JSON.stringify([{ src: "admin", dst: "user" }]),
      fieldNames: JSON.stringify(["comment.author.displayName"]),
      publicOptions: [WORDFILTER_V1_RULES_OPTION, WORDFILTER_V1_FIELD_NAMES_OPTION]
    });
    const content = buildSettings({
      wordfilters: JSON.stringify([{ src: "user", dst: "member" }]),
      fieldNames: JSON.stringify(["comment.content"]),
      publicOptions: [WORDFILTER_V1_RULES_OPTION, WORDFILTER_V1_FIELD_NAMES_OPTION]
    });
    const community = { settings: { challenges: [names, content] } };
    expect(() => validateChallengeSettings({ challengeSettings: names, challengeIndex: 0, community })).not.toThrow();
    expect(() => validateChallengeSettings({ challengeSettings: content, challengeIndex: 1, community })).not.toThrow();
    // Sharing a field (here, through the defaults) brings the check back.
    const defaults = buildSettings({ wordfilters: JSON.stringify([{ src: "user", dst: "member" }]) });
    expect(() =>
      validateChallengeSettings({
        challengeSettings: names,
        challengeIndex: 0,
        community: { settings: { challenges: [names, defaults] } }
      })
    ).toThrow(/dst 'user' contains src 'user'/);
  });

  it("rejects a src or dst longer than 384 UTF-8 bytes", () => {
    expectRejected(
      buildSettings({ wordfilters: JSON.stringify([{ src: "a".repeat(385), dst: "x" }]) }),
      /\.src is 385 UTF-8 bytes, the maximum is 384/
    );
    // 129 three-byte characters are 387 bytes.
    expectRejected(
      buildSettings({ wordfilters: JSON.stringify([{ src: "x", dst: "一".repeat(129) }]) }),
      /\.dst is 387 UTF-8 bytes, the maximum is 384/
    );
    expectValid(buildSettings({ wordfilters: JSON.stringify([{ src: "a".repeat(384), dst: "x" }]) }));
    // The most the earlier limit of 128 UTF-16 code units allowed still passes.
    expectValid(buildSettings({ wordfilters: JSON.stringify([{ src: "一".repeat(128), dst: "🙂".repeat(64) }]) }));
  });

  it("rejects a src or dst that is not well-formed Unicode", () => {
    expectRejected(
      buildSettings({ wordfilters: JSON.stringify([{ src: "a\uD800", dst: "x" }]) }),
      /\.src is not well-formed Unicode/
    );
    expectRejected(
      buildSettings({ wordfilters: JSON.stringify([{ src: "x", dst: "\uDE42" }]) }),
      /\.dst is not well-formed Unicode/
    );
  });

  it("accepts an empty dst, which deletes the match", () => {
    expectValid(buildSettings({ wordfilters: JSON.stringify([{ src: "spamword", dst: "" }]) }));
  });

  it("accepts an empty rule set", () => {
    expectValid(buildSettings({ wordfilters: "[]" }));
  });

  // An empty string satisfies core's `required` check, so the hook has to have an opinion on it.
  it("rejects an empty wordfilters string rather than silently disabling the filter", () => {
    expectRejected(buildSettings({ wordfilters: "" }), /wordfilter\/v1\/rules is not valid JSON/);
  });

  it("rejects an empty fieldNames string", () => {
    expectRejected(
      buildSettings({
        wordfilters: JSON.stringify(DEFAULT_RULES),
        fieldNames: "",
        publicOptions: [WORDFILTER_V1_RULES_OPTION, WORDFILTER_V1_FIELD_NAMES_OPTION]
      }),
      /wordfilter\/v1\/fieldNames is not valid JSON/
    );
  });

  it("rejects fieldNames that is set but not published", () => {
    expectRejected(
      buildSettings({
        wordfilters: JSON.stringify(DEFAULT_RULES),
        fieldNames: JSON.stringify(["comment.content"]),
        publicOptions: [WORDFILTER_V1_RULES_OPTION]
      }),
      /wordfilter\/v1\/fieldNames must be listed in publicOptions/
    );
  });

  it("rejects unparseable or malformed fieldNames", () => {
    expectRejected(
      buildSettings({
        wordfilters: JSON.stringify(DEFAULT_RULES),
        fieldNames: "not json",
        publicOptions: [WORDFILTER_V1_RULES_OPTION, WORDFILTER_V1_FIELD_NAMES_OPTION]
      }),
      /wordfilter\/v1\/fieldNames is not valid JSON/
    );
    expectRejected(
      buildSettings({
        wordfilters: JSON.stringify(DEFAULT_RULES),
        fieldNames: '["comment.content", ""]',
        publicOptions: [WORDFILTER_V1_RULES_OPTION, WORDFILTER_V1_FIELD_NAMES_OPTION]
      }),
      /wordfilter\/v1\/fieldNames\[1\] must be a non-empty string/
    );
  });

  it("rejects a path whose first segment is not a publication type", () => {
    for (const path of ["content", "author.displayName", "comments.content", ".content"]) {
      expectRejected(
        buildSettings({
          wordfilters: JSON.stringify(DEFAULT_RULES),
          fieldNames: JSON.stringify([path]),
          publicOptions: [WORDFILTER_V1_RULES_OPTION, WORDFILTER_V1_FIELD_NAMES_OPTION]
        }),
        /wordfilter\/v1\/fieldNames\[0\] must start with a publication type \(comment, vote, commentEdit, commentModeration, communityEdit\)/
      );
    }
    expectValid(
      buildSettings({
        wordfilters: JSON.stringify(DEFAULT_RULES),
        fieldNames: JSON.stringify(["comment.content", "vote.author.displayName", "communityEdit.communityEdit.rules"]),
        publicOptions: [WORDFILTER_V1_RULES_OPTION, WORDFILTER_V1_FIELD_NAMES_OPTION]
      })
    );
  });

  it("stays silent about an unset fieldNames", () => {
    expectValid(
      buildSettings({ wordfilters: JSON.stringify(DEFAULT_RULES), publicOptions: [WORDFILTER_V1_RULES_OPTION] })
    );
  });

  it("has no opinion on error being published", () => {
    expectValid(
      buildSettings({
        wordfilters: JSON.stringify(DEFAULT_RULES),
        error: "custom",
        publicOptions: [WORDFILTER_V1_RULES_OPTION]
      })
    );
  });

  it("returns undefined rather than a value, per the void hook contract", () => {
    expect(
      validateChallengeSettings({
        challengeSettings: buildSettings({ wordfilters: JSON.stringify(DEFAULT_RULES) })
      })
    ).toBeUndefined();
  });
});
