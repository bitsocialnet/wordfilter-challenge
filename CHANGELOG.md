# Changelog

## [0.5.4](https://github.com/bitsocialnet/wordfilter-challenge/compare/v0.5.3...v0.5.4) (2026-12-19)

## [0.5.3](https://github.com/bitsocialnet/wordfilter-challenge/compare/v0.5.2...v0.5.3) (2026-12-13)

## [0.5.2](https://github.com/bitsocialnet/wordfilter-challenge/compare/v0.5.1...v0.5.2) (2026-12-13)

## [0.5.1](https://github.com/bitsocialnet/wordfilter-challenge/compare/v0.5.0...v0.5.1) (2026-12-10)

### Bug Fixes

* stop only on a pass with no replacement, measure length in UTF-8 bytes, require well-formed Unicode ([#17](https://github.com/bitsocialnet/wordfilter-challenge/issues/17)) ([75f372d](https://github.com/bitsocialnet/wordfilter-challenge/commit/75f372dfe825064b0197d80fe82876a1f12d7202))

## [0.5.0](https://github.com/bitsocialnet/wordfilter-challenge/compare/v0.4.0...v0.5.0) (2026-12-09)

### ⚠ BREAKING CHANGES

* DEFAULT_MAX_PASSES is removed; MAX_RULES (256),
MAX_PASSES (32), MAX_OUTPUT_LENGTH (80,000) and MAX_REPLACEMENTS
(250,000) are added. applyWordfilters takes (text, rules, maxPasses,
maxLength, maxReplacements). Validation now rejects a community whose
wordfilter challenges publish more than 256 rules in total, and accepts
a single challenge with 65 to 256 rules.

### Bug Fixes

* case-fold with Unicode simple folding on both sides, fixed contract limits ([#16](https://github.com/bitsocialnet/wordfilter-challenge/issues/16)) ([3ef8286](https://github.com/bitsocialnet/wordfilter-challenge/commit/3ef82866cb1ce96e217b9e33dcdd6d918fd7e85e)), closes [#14](https://github.com/bitsocialnet/wordfilter-challenge/issues/14) [#15](https://github.com/bitsocialnet/wordfilter-challenge/issues/15)

## [0.4.0](https://github.com/bitsocialnet/wordfilter-challenge/compare/v0.3.3...v0.4.0) (2026-12-03)

### ⚠ BREAKING CHANGES

* the optional peer range on @pkcprotocol/pkc-js is now
>=0.0.171, the release whose hooks this package is written against. The
wordfilter/v1 contract is unchanged, and publishing clients are unaffected.

### Features

* log rejections through the log pkc-js passes and require pkc-js 0.0.171 ([#13](https://github.com/bitsocialnet/wordfilter-challenge/issues/13)) ([9f68ae6](https://github.com/bitsocialnet/wordfilter-challenge/commit/9f68ae612a6179038b69382135dcb20d55aa21c3)), closes [#10](https://github.com/bitsocialnet/wordfilter-challenge/issues/10) [#11](https://github.com/bitsocialnet/wordfilter-challenge/issues/11)

## [0.3.3](https://github.com/bitsocialnet/wordfilter-challenge/compare/v0.3.2...v0.3.3) (2026-12-03)

### Bug Fixes

* **challenge:** support pkc-js 0.0.171 in Wordfilter ([ce64ba7](https://github.com/bitsocialnet/wordfilter-challenge/commit/ce64ba7101652dff8f9ce206f29cb432a3cb99b2))

## [0.3.2](https://github.com/bitsocialnet/wordfilter-challenge/compare/v0.3.1...v0.3.2) (2026-11-26)

### Bug Fixes

* **deps:** upgrade @pkcprotocol/pkc-js 0.0.96 -> 0.0.163 ([#9](https://github.com/bitsocialnet/wordfilter-challenge/issues/9)) ([05a9c5b](https://github.com/bitsocialnet/wordfilter-challenge/commit/05a9c5b617dae2a90cfd005d000c02c8389fa117))

## [0.3.1](https://github.com/bitsocialnet/wordfilter-challenge/compare/v0.3.0...v0.3.1) (2026-10-18)

## [0.3.0](https://github.com/bitsocialnet/wordfilter-challenge/compare/v0.2.0...v0.3.0) (2026-08-22)

### ⚠ BREAKING CHANGES

* wordfilter/v1/fieldNames paths must start with the publication
type. Bare paths such as "content" are rejected. The default field list changed
to comment.content, comment.title, comment.author.displayName,
commentEdit.content, commentEdit.reason, commentEdit.author.displayName and
vote.author.displayName. Clients hardcoding the old defaults must update.

### Features

* prefix wordfilter/v1 field paths with the publication type ([3daefc4](https://github.com/bitsocialnet/wordfilter-challenge/commit/3daefc48f13096729234f83421d8b0e020cfc57b)), closes [#3](https://github.com/bitsocialnet/wordfilter-challenge/issues/3)

## [0.2.0](https://github.com/bitsocialnet/wordfilter-challenge/compare/v0.1.2...v0.2.0) (2026-08-21)

### ⚠ BREAKING CHANGES

* the `wordfilters` and `fieldNames` options are renamed to
`wordfilter/v1/rules` and `wordfilter/v1/fieldNames`, in both `options` and
`publicOptions`. There is no fallback to the old names: a wordfilter that
quietly stops filtering is the failure this package exists to prevent, so an
unmigrated community fails loudly at startup with
ERR_CHALLENGE_OPTION_NOT_DECLARED_IN_OPTION_INPUTS instead. Clients need the
same rename in whatever they copied from the README.

### Features

* key clients off the wordfilter/v1 contract instead of this package ([916f5bf](https://github.com/bitsocialnet/wordfilter-challenge/commit/916f5bf63f5b4ef8f730be0e7a3ac42e93b20bec)), closes [#1](https://github.com/bitsocialnet/wordfilter-challenge/issues/1)

## [0.1.2](https://github.com/bitsocialnet/wordfilter-challenge/compare/v0.1.1...v0.1.2) (2026-08-21)

### Bug Fixes

* use a recognisable wordfilter example in the docs and option placeholder ([3b44c45](https://github.com/bitsocialnet/wordfilter-challenge/commit/3b44c453c929a574fc074a863eabbe9f201ca48e))

## 0.1.1 (2026-08-21)

### Features

* implement the wordfilter challenge and its client-side apply loop ([a936c47](https://github.com/bitsocialnet/wordfilter-challenge/commit/a936c4736df9d40ce0632f97c7c551d5fd199a03))
