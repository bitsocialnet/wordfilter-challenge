import type {
  ChallengeFileInput,
  ChallengeInput,
  ChallengeResultInput,
  CommunityChallengeSetting,
  GetChallengeArgsInput,
  PublicationWithCommunityAuthorFromDecryptedChallengeRequest
} from "./types.js";
import {
  containsSrc,
  DEFAULT_FIELD_NAMES,
  equalsFolded,
  isWellFormed,
  MAX_RULES,
  utf8Length,
  WORDFILTER_V1_FIELD_NAMES_OPTION,
  WORDFILTER_V1_RULES_OPTION,
  type WordfilterRule
} from "./apply-wordfilters.js";

// In UTF-8 bytes, the unit every BSIP measures lengths in. 384 is what the earlier limit of 128 UTF-16 code
// units allowed at most, so no rule set valid under it stops validating.
const MAX_RULE_STRING_BYTES = 384;

const DEFAULT_ERROR =
  "This community replaces certain words. Please repost with the replacements applied.";

const description =
  "Publications must already have the community's word replacements applied. The community does not rewrite text, it only rejects text that still contains a filtered word.";

const type: ChallengeInput["type"] = "text/plain";

const optionInputs: NonNullable<ChallengeFileInput["optionInputs"]> = [
  {
    option: WORDFILTER_V1_RULES_OPTION,
    label: "Wordfilters",
    default: "[]",
    description:
      "JSON array of {src, dst} replacements, applied in array order, cascading. Matched literally and case-insensitively. Must be listed in publicOptions so publishing clients can read and apply it. The key names the wordfilter/v1 contract rather than this package, so a client written against it works with any implementation.",
    placeholder: '[{"src":"cloud","dst":"butt"},{"src":"spamword","dst":""}]',
    required: true
  },
  {
    option: WORDFILTER_V1_FIELD_NAMES_OPTION,
    label: "Field Names",
    default: JSON.stringify(DEFAULT_FIELD_NAMES),
    description:
      "JSON array of dot-notation paths to check, each starting with the publication type: comment.content, commentEdit.reason, commentModeration.commentModeration.reason and so on. Must be listed in publicOptions when set. Defaults to the text of comments and comment edits plus author.displayName on comments, comment edits and votes.",
    placeholder: JSON.stringify(DEFAULT_FIELD_NAMES)
  },
  {
    // Not namespaced, unlike the two above: the wordfilter/v1 namespace covers exactly what a publishing
    // client has to read, and no client ever reads this. It comes back in the rejection itself, so an
    // implementation is free to name or shape it differently.
    option: "error",
    label: "Error",
    default: DEFAULT_ERROR,
    description: "The error to display to the author when a publication still contains a filtered word.",
    placeholder: DEFAULT_ERROR
  }
];

const publicationFieldNames = [
  "comment",
  "vote",
  "commentEdit",
  "commentModeration",
  "communityEdit"
] as const;

type PublicationType = (typeof publicationFieldNames)[number];
type Publications = Partial<Record<PublicationType, PublicationWithCommunityAuthorFromDecryptedChallengeRequest>>;

// The object field paths are resolved against: the challenge request's publication map, keyed by type. A
// request carries exactly one of these, so `comment.content` is absent, and passes, on a comment edit.
const derivePublicationsFromChallengeRequest = (
  challengeRequestMessage: GetChallengeArgsInput["challengeRequestMessage"]
): Publications | undefined => {
  const publications: Publications = {};
  for (const fieldName of publicationFieldNames) {
    const publication = challengeRequestMessage[fieldName];
    if (publication) {
      publications[fieldName] = publication;
    }
  }

  return Object.keys(publications).length ? publications : undefined;
};

// Dot-notation lookup, the same convention publication-match uses for `propertyName`, except that the
// first segment names the publication type.
const getValueAtPath = (publication: unknown, path: string): unknown => {
  let current: unknown = publication;
  for (const segment of path.split(".")) {
    if (typeof current !== "object" || current === null) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
};

const parseRules = (rules: string | undefined): WordfilterRule[] => {
  // Only an absent option means "no rules". An empty string satisfies core's `required` check but is not
  // valid JSON, so it falls through to the parse error rather than silently disabling the filter.
  if (rules === undefined) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(rules);
  } catch (e) {
    throw new Error(`${WORDFILTER_V1_RULES_OPTION} is not valid JSON: ${(e as Error).message}`);
  }

  if (!Array.isArray(parsed)) {
    throw new Error(`${WORDFILTER_V1_RULES_OPTION} must be a JSON array of {src, dst} objects`);
  }

  return parsed.map((rule, index): WordfilterRule => {
    if (typeof rule !== "object" || rule === null || Array.isArray(rule)) {
      throw new Error(`${WORDFILTER_V1_RULES_OPTION}[${index}] must be an object with src and dst`);
    }
    const { src, dst } = <Partial<WordfilterRule>>rule;
    if (typeof src !== "string") {
      throw new Error(`${WORDFILTER_V1_RULES_OPTION}[${index}].src must be a string`);
    }
    if (typeof dst !== "string") {
      throw new Error(`${WORDFILTER_V1_RULES_OPTION}[${index}].dst must be a string`);
    }
    return { src, dst };
  });
};

const parseFieldNames = (fieldNames: string | undefined): string[] => {
  if (fieldNames === undefined) return [...DEFAULT_FIELD_NAMES];

  let parsed: unknown;
  try {
    parsed = JSON.parse(fieldNames);
  } catch (e) {
    throw new Error(`${WORDFILTER_V1_FIELD_NAMES_OPTION} is not valid JSON: ${(e as Error).message}`);
  }

  if (!Array.isArray(parsed)) {
    throw new Error(`${WORDFILTER_V1_FIELD_NAMES_OPTION} must be a JSON array of dot-notation property paths`);
  }

  return parsed.map((fieldName, index): string => {
    if (typeof fieldName !== "string" || !fieldName) {
      throw new Error(`${WORDFILTER_V1_FIELD_NAMES_OPTION}[${index}] must be a non-empty string`);
    }
    // A path that names no publication type resolves to nothing on every request, which is a wordfilter
    // that has quietly stopped filtering. That is the failure this package exists to prevent, so it is
    // rejected here and, for a config that predates this check, by getChallenge.
    const publicationType = fieldName.split(".")[0] ?? "";
    if (!(publicationFieldNames as readonly string[]).includes(publicationType)) {
      throw new Error(
        `${WORDFILTER_V1_FIELD_NAMES_OPTION}[${index}] must start with a publication type (${publicationFieldNames.join(", ")}), got "${fieldName}"`
      );
    }
    return fieldName;
  });
};

const getChallenge = async ({
  challengeSettings,
  challengeRequestMessage,
  log
}: GetChallengeArgsInput & { challengeSettings: CommunityChallengeSetting }): Promise<ChallengeResultInput> => {
  const publications = derivePublicationsFromChallengeRequest(challengeRequestMessage);
  if (!publications) {
    const error = "Could not derive publication from challenge request.";
    log(error);
    return { success: false, error };
  }

  // validateChallengeSettings rejects an unparseable config at edit time, so reaching this catch means a
  // config that predates the hook. Fail loudly rather than passing everything: a wordfilter that silently
  // stops filtering is worse than one that visibly breaks.
  let rules: WordfilterRule[];
  let fieldNames: string[];
  try {
    rules = parseRules(challengeSettings?.options?.[WORDFILTER_V1_RULES_OPTION]);
    fieldNames = parseFieldNames(challengeSettings?.options?.[WORDFILTER_V1_FIELD_NAMES_OPTION]);
  } catch (e) {
    const error = `Invalid wordfilter challenge settings: ${(e as Error).message}`;
    log.error("%s", error);
    return { success: false, error };
  }

  if (!rules.length) {
    return { success: true };
  }

  const error = challengeSettings?.options?.["error"] || DEFAULT_ERROR;

  for (const fieldName of fieldNames) {
    const value = getValueAtPath(publications, fieldName);

    // Absent fields pass cleanly. A vote has no content, and every path that names another publication
    // type is absent on this request. Neither is a failure. publication-match treats a missing property as
    // a failure, which would reject every vote. Do not copy that.
    if (typeof value !== "string") {
      continue;
    }

    // The same comparison the client's replacement uses (Unicode simple case folding). `toLowerCase()` here
    // once rejected text no client could fix: it maps the Kelvin sign to `k`, which a plain `i` regex does not.
    for (const [ruleIndex, rule] of rules.entries()) {
      if (containsSrc(value, rule.src)) {
        // Every RPC client of the node can read this log, so it names the rule, which is public by
        // requirement, and never the field's value. Arguments rather than a template, because the first
        // argument is a format string and an owner's src may contain a `%`.
        log('rejected: %s matches %s[%s] ("%s")', fieldName, WORDFILTER_V1_RULES_OPTION, ruleIndex, rule.src);
        return { success: false, error };
      }
    }
  }

  return { success: true };
};

// Everything here is a mistake that would otherwise surface as every author being rejected, long after the
// owner saved the config. Sync and no network, per docs/protocol/challenge-authoring.md.
// The rules of every challenge on the community carrying `wordfilter/v1/rules`, whichever implementation it
// is, from the settings pkc-js passes the validator. A client merges all of them into one call, so limits and
// loop checks have to see the whole community. Another challenge's unparseable rules count as none here; its
// own validator rejects them. Undefined when called without a community.
const communityRuleSets = (
  community: unknown
): { challengeIndex: number; rules: WordfilterRule[]; fieldNames: string[] }[] | undefined => {
  const challenges = (community as { settings?: { challenges?: readonly CommunityChallengeSetting[] } } | undefined)
    ?.settings?.challenges;
  if (!Array.isArray(challenges)) return undefined;
  return challenges.flatMap((challenge, challengeIndex) => {
    const raw = challenge?.options?.[WORDFILTER_V1_RULES_OPTION];
    if (raw === undefined) return [];
    let rules: WordfilterRule[];
    try {
      rules = parseRules(raw);
    } catch {
      return [];
    }
    // Unparseable fieldNames: its own validator rejects them; assume the defaults here.
    let fieldNames: string[];
    try {
      fieldNames = parseFieldNames(challenge.options?.[WORDFILTER_V1_FIELD_NAMES_OPTION]);
    } catch {
      fieldNames = [...DEFAULT_FIELD_NAMES];
    }
    return [{ challengeIndex, rules, fieldNames }];
  });
};

const validateChallengeSettings = ({
  challengeSettings,
  community,
  challengeIndex
}: {
  challengeSettings: CommunityChallengeSetting;
  /** This challenge's index in the community's challenges, as pkc-js passes it. */
  challengeIndex?: number;
  /** What pkc-js passes: the community as the edit would leave it, including every challenge's settings. */
  community?: unknown;
}): void => {
  // A client that cannot read the rules cannot satisfy them, so publication is required rather than the
  // owner's call. See "Require publication when clients need to read it" in challenge-authoring.md.
  if (!challengeSettings.publicOptions?.includes(WORDFILTER_V1_RULES_OPTION)) {
    throw new Error(
      `${WORDFILTER_V1_RULES_OPTION} must be listed in publicOptions: publishing clients apply the replacements before signing, and a client that cannot read the rules cannot satisfy them`
    );
  }

  const rules = parseRules(challengeSettings.options?.[WORDFILTER_V1_RULES_OPTION]);

  if (rules.length > MAX_RULES) {
    throw new Error(`${WORDFILTER_V1_RULES_OPTION} has ${rules.length} rules, the maximum is ${MAX_RULES}`);
  }

  // A client merges every wordfilter challenge's rules into one call, so the limit is on the total; a
  // per-challenge limit alone would be bypassed by adding challenges. Clients skip a community over it.
  const ruleSets = communityRuleSets(community);
  const communityRules = ruleSets?.reduce((total, set) => total + set.rules.length, 0);
  if (communityRules !== undefined && communityRules > MAX_RULES) {
    throw new Error(
      `the community's wordfilter challenges publish ${communityRules} ${WORDFILTER_V1_RULES_OPTION} in total, the maximum is ${MAX_RULES}: clients merge them and skip a community over the limit`
    );
  }

  for (const [index, { src, dst }] of rules.entries()) {
    if (!src) {
      throw new Error(`${WORDFILTER_V1_RULES_OPTION}[${index}].src must not be empty`);
    }
    // A lone surrogate would make the client's byte count drift, and clients skip such a rule set.
    for (const [name, value] of [["src", src], ["dst", dst]] as const) {
      if (!isWellFormed(value)) {
        throw new Error(`${WORDFILTER_V1_RULES_OPTION}[${index}].${name} is not well-formed Unicode: it has a lone surrogate`);
      }
      if (utf8Length(value) > MAX_RULE_STRING_BYTES) {
        throw new Error(
          `${WORDFILTER_V1_RULES_OPTION}[${index}].${name} is ${utf8Length(value)} UTF-8 bytes, the maximum is ${MAX_RULE_STRING_BYTES}`
        );
      }
    }

    // Matching uses Unicode simple case folding, so "AB" and "ab" are the same rule and the same no-op.
    if (equalsFolded(src, dst)) {
      throw new Error(`${WORDFILTER_V1_RULES_OPTION}[${index}].src and dst are both '${src}', which replaces nothing`);
    }

    // Pairwise rather than a Map keyed on a folded string: JavaScript has no simple-case-folding function,
    // and the regex comparison is the one that has to agree with the client. At most MAX_RULES squared.
    const firstIndex = rules.findIndex((other, otherIndex) => otherIndex < index && equalsFolded(other.src, src));
    if (firstIndex !== -1) {
      throw new Error(
        `${WORDFILTER_V1_RULES_OPTION}[${index}].src ('${src}') is already the src of rule ${firstIndex}: the second rule can never match`
      );
    }
  }

  // Rejects rules that can never settle: lol -> lolol puts lol back with every replacement, so no post
  // containing the word could ever pass. Cross-rule, because rule A's dst is fed to rule B on the next pass.
  // It does not make every text settle. Replacements can still join up with the text around them and cycle,
  // as aa -> ab with bb -> ab does on aab. The client then hits the pass limit and does not publish (#6).
  for (const [index, { dst }] of rules.entries()) {
    for (const [otherIndex, { src }] of rules.entries()) {
      if (containsSrc(dst, src)) {
        throw new Error(
          `${WORDFILTER_V1_RULES_OPTION}[${index}].dst ('${dst}') contains rule ${otherIndex}'s src ('${src}'): the replacement would itself be filtered, so no text could ever pass`
        );
      }
    }
  }

  // The same check across challenges: the client merges them, so x -> y in one challenge and y -> x in
  // another loop as surely as within one. Both directions, because the other challenge may be another
  // implementation whose validator does not look at ours.
  // Only challenges that share a field: a client merges rules per field, so rules on disjoint fields never
  // meet and cannot loop.
  const ownFieldNames = parseFieldNames(challengeSettings.options?.[WORDFILTER_V1_FIELD_NAMES_OPTION]);
  for (const { challengeIndex: otherIndex, rules: otherRules, fieldNames: otherFieldNames } of ruleSets ?? []) {
    if (otherIndex === challengeIndex) continue;
    if (!otherFieldNames.some((fieldName) => ownFieldNames.includes(fieldName))) continue;
    for (const own of rules) {
      for (const other of otherRules) {
        const [from, into] = containsSrc(own.dst, other.src)
          ? [own.dst, other.src]
          : containsSrc(other.dst, own.src)
            ? [other.dst, own.src]
            : [];
        if (from !== undefined) {
          throw new Error(
            `dst '${from}' contains src '${into}' across this challenge and challenge ${otherIndex}: clients merge every wordfilter challenge's rules, so the replacement would itself be filtered`
          );
        }
      }
    }
  }

  // Same reasoning as the rules: a client that checks the default fields while the community checks a
  // different set rejects every author, with nothing in the record explaining why.
  if (challengeSettings.options?.[WORDFILTER_V1_FIELD_NAMES_OPTION] !== undefined) {
    parseFieldNames(challengeSettings.options[WORDFILTER_V1_FIELD_NAMES_OPTION]);
    if (!challengeSettings.publicOptions?.includes(WORDFILTER_V1_FIELD_NAMES_OPTION)) {
      throw new Error(
        `${WORDFILTER_V1_FIELD_NAMES_OPTION} must be listed in publicOptions when it is set: a client filtering the default fields cannot satisfy a community checking different ones`
      );
    }
  }
};

function ChallengeFileFactory({ challengeSettings }: {
  challengeSettings: CommunityChallengeSetting;
}): ChallengeFileInput {
  // Deliberately cheap and non-throwing: the factory runs on load as well as on edit, so throwing here
  // would fail community startup rather than the offending edit.
  return {
    getChallenge: (args) => getChallenge({ ...args, challengeSettings }),
    optionInputs,
    type,
    description,
    validateChallengeSettings: (args) => validateChallengeSettings({ ...args, challengeSettings })
  };
}

export { description, optionInputs, getChallenge, validateChallengeSettings };
export default ChallengeFileFactory;
