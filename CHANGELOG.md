# Filters Compiler Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

### Changed

- Updated [@adguard/filters-downloader] to v4.1.0.
- Scheme-less `!#include` targets with a `userinfo@host` shape now fail with
  a redacted error.
- **Breaking:** `engines.node` is now
  `^22.23.5 || ^24.22.3 || >=26.13.1`. Node.js 24.22.1–24.22.2 and
  26.12.1–26.13.0 are no longer supported.
- **Breaking:** `engines.pnpm` is now `>=12.26.0 <13`. pnpm 10 is no longer
  supported.

### Deprecated

### Removed

### Fixed

- URLs with a scheme but no slashes after the colon now keep a `name:value@` path
  segment in logs and error messages, for example
  `https:example.org/2024:12@v/f.txt`.
- A conditional `!#include` directly in a local or remote `@include` body now
  follows the platform conditions in platform builds, so a platform without
  the condition no longer downloads that nested include, while filter-only
  builds resolve it eagerly. When the `@include` URL or that conditional
  nested `!#include` target contains credentials, it resolves eagerly to keep
  credentials out of build files.
- Credential redaction now covers scheme-less passwords with multiple
  whitespace runs and leading whitespace in known download URLs.
- Error sanitization now covers `AggregateError` entries, frozen errors, and
  frozen arrays and plain objects in an error graph.
- The compiler now warns about indented, absolute `file:`, and directory-only
  `!#include` targets that the downloader drops.

### Security

- Credentials in a `! Redirect:` target and in a dropped `!#include` target
  are now removed from logs and error messages, including a scheme-less
  password that starts with a space.
- Credentials in a URL whose password starts with digits and then contains
  `?` or `#` are now removed from logs and error messages.
- A remote `!#include` that cannot be resolved no longer exposes its URL
  credentials when the build error is logged or inspected.

## [4.2.0] - 2026-12-08

### Fixed

- The `/optimizeDomainBlockingRules` option no longer drops a rule whose path
  contains `^` as redundant with a rule for a parent domain, e.g.
  `||sub.example.com/ab^^` is kept next to `||example.com/a^b^`.

## [4.2.0-beta.0] - 2026-12-07

### Added

- Added `platformsConfig`, `platformConfigPatterns`, `mergePlatformsConfig()`,
  and `PlatformsConfigError` as public exports, so a consumer can patch or add
  a platform configuration without a compiler release. The defaults and the
  merge result are frozen, except `RegExp` entries of `removeRulePatterns`,
  which stay mutable so a stateful pattern keeps working.
- Added the public platform configuration types, such as
  `PlatformsConfigPatch`, `PlatformEntry`, and `ReadonlyPlatformsConfig`.

### Changed

- HTML filtering rules (`$$`, `$@$`) are no longer kept for the Firefox
  extension. Firefox technically supports them, but they break some websites
  and older web extensions, so the exclusion removed in 4.1.0 is restored.
- Updated [@adguard/filters-downloader] to v3.1.0. The compiler now uses the
  package's `stripUrlCredentials()` for logs and error messages.
  **Breaking:** an `!#include` path that leaves the directory of
  the file containing the directive is now ignored, as in uBO. Move the
  included file into that directory. In a remote file, a same-origin absolute
  URL also works. The compiler logs a warning when it ignores such an
  `!#include` in a template or a local `@include` file.
- An external `@include` URL must now use HTTP or HTTPS. A scheme-less value
  such as `user:pass@example.org/filter.txt` is rejected with an error that
  does not contain the credentials.
- **BREAKING:** `compile()` now takes a `platformsConfigPatch` and merges it
  over the defaults. An entry for an existing platform no longer replaces it:
  omitted fields are inherited and `defines` merges flag by flag. Set a field
  to `null` to remove it, or `defines: null` to clear the map. An invalid patch
  throws `PlatformsConfigError`.
- **BREAKING:** `engines.node` is now
  `^22.23.5 || ^24.22.1 || >=26.12.1`, so supported runtimes include the
  fix for CVE-2026-111497 (Brotli out-of-bounds write). Node.js
  22.0–22.23.4, 24.0–24.22.0, 25.x and 26.0–26.12.0 are outside the
  supported range.

### Deprecated

- Deprecated `CustomPlatformsConfig` in favor of `PlatformsConfigPatch`.

### Removed

- **BREAKING:** Removed the `PlatformConfig` type. Use `PlatformEntry` for a
  full platform or `PlatformPatch` for a partial one.

### Fixed

- An empty local `@include` file is accepted and adds no rules. A remote
  `@include` that returns an empty or whitespace-only response stops the build:
  a missing remote section is more likely a broken source than an intentional
  empty list.
- A rule that follows a `!+` hint no longer makes other domain blocking rules
  redundant, so the `/optimizeDomainBlockingRules` option does not drop them.
- A rule marked `!+ NOT_OPTIMIZED` is now kept by the
  `/optimizeDomainBlockingRules` option.
- A remote `!#include` in a filter template now resolves. If a remote include
  cannot be resolved, the build fails with an error that names the include URL
  and the reason instead of silently dropping the directive.
- A remote `!#include` inside an `!#if` block is now resolved after the
  per-platform conditions, so an inactive branch is not fetched and does not
  stop the build for other platforms. Rules from such an include pass syntax
  conversion, trust-level exclusions, validation, and the filter's own
  exclusions like other included rules. Rules excluded or invalidated at this
  stage are added to `diff.txt` and the report.
- The filter revision now covers the content of a deferred remote `!#include`,
  so a change in the remote list increments `Version` and `TimeUpdated`.
- Indented preprocessor directives are now recognized the same way as trimmed
  directives.
- The `/ignoreTrustLevel` option of `@include` now rejects content with a remote
  `!#include`, so third-party rules cannot skip the trust-level exclusions.

### Security

- Removed credentials from `@include` URLs in log messages and error
  messages, including a scheme-less external include (with or without a path
  prefix), an invalid `@include` directive, a `! Redirect:` target, the
  `/ignoreTrustLevel` error with a remote `!#include`, and a `!#include` error
  that the downloader echoes. A scheme-less value whose password starts with
  digits and then contains `?` or `#`, for example
  `admin:2024#Secret1@example.org/filter.txt`, is not recognized by the
  dependency helper yet and can still appear in these messages; the library
  fix is tracked as AG-61940.
- The URL credentials of an external `@include` are no longer visible in
  the process metadata of the curl child process.

## [4.1.0] - 2026-11-16

## [4.1.0-beta.0] - 2026-11-16

### Added

- Support for the `!+ NOT_CONVERT` hint, which disables conversion to AdGuard
  syntax for the next rule. The hint applies only to the rule right after it,
  and a directive is not a rule: `!#include`, `!#if`, `!#else`, `!#endif`, and
  `@include` do not receive the hint, so the first rule of an included file is
  converted normally [#269].
- `adguard_corelibs` directive and `corelibs` hint alias matching all CoreLibs-based apps (Windows, Mac,
  Android and CLI) [#272]

[#269]: https://github.com/AdguardTeam/FiltersCompiler/issues/269
[#272]: https://github.com/AdguardTeam/FiltersCompiler/issues/272

### Changed

- The MV3 extension platforms now share `CHROMIUM_MV3_BASED_EXTENSION_PATTERNS`
  instead of repeating the same `removeRulePatterns`. No behaviour change.
- `cleanupAndOptimizeRules()` no longer inserts the comment pattern into the
  platform configuration, so the shared config is left untouched.
- Rule removal patterns are compiled once per platform cleanup instead of once
  per rule.
- The hint prefix and the `NOT_OPTIMIZED` token now live in `rule-masks.js`, so
  the builder and the platform stage no longer rebuild them. No behaviour
  change.

### Fixed

- Native `:has()` cosmetic rules (`##`) are no longer removed from the
  `ext_android_cb` platform [#233].
- The `@include` error for a missing local file now reports the include path
  instead of `undefined`.
- `!#include` directives inside a file pulled in by a local `@include` are now
  resolved relative to that file's directory instead of the filter directory.
- An `@include` directive with extra whitespace before its path is now
  accepted, and a directive without a target now fails with
  `Invalid include directive` instead of a `TypeError`.
- Hints no longer leak to the next rule when validation or
  `/optimizeDomainBlockingRules` drops the rule they modify, and `/notOptimized`
  appends `NOT_OPTIMIZED` to a hint that directly precedes a rule instead of
  inserting a line between them. When a blank line separates a hint from its
  rule, the rule gets its own `!+ NOT_OPTIMIZED` line and the hint stays
  detached, so the rule ships on every platform as before.
- Cosmetic rules with non-basic modifiers (`$app`, `$domain`, `$path`, `$url`)
  are no longer kept for the `ext_android_cb` platform, as AdGuard Content
  Blocker cannot enforce them. The check now matches the `[$` modifier list
  prefix, so it also catches variants such as `[$path =/x]e.com##.a`.
- Modifier patterns no longer mistake a `$url`-only modifier list for a rule
  modifier, so a rule like `[$url=||example.com/?app=1]##.ad` is no longer
  dropped.
- The non-basic modifier list guard is now tied to the `[$` prefix, so a
  network rule with `$domain=` and a later `]` is no longer mistaken for a
  cosmetic rule. Such rules are removed again on platforms that do not support
  their modifiers.
- A valueless non-basic modifier list such as `[$path]example.com##.content`
  is no longer treated as having no list, so the rule is not dropped by the
  modifier patterns that scan the rest of the line.
- Trusted scriptlets written with the uBO-compatible `ubo-` prefix (e.g.
  `#%#//scriptlet('ubo-trusted-set-cookie', ...)`) were not recognized as
  trusted: they passed the high trust-level exclusions and, on the `ext_ublock`
  platform, were converted to `##+js(trusted-set-cookie, ...)`. The prefix is
  now stripped before the trusted-scriptlet check, and `exclusions-high.txt`
  lists the `ubo-trusted-` spellings.
- `cap_html_filtering` directive not working: the define was missing from the platforms configuration,
  so rules inside `!#if (cap_html_filtering)` were dropped on every platform. It is now set for
  Windows, Mac v2, Mac v3, Android, CLI and Firefox [#270]. Firefox also keeps HTML filtering rules
  (`$$`, `$@$`) outside `!#if (cap_html_filtering)` now, while legacy Mac (v1) no longer gets them.
- Only the last `NOT_PLATFORM()` clause in a rule hint was applied, so
  `!+ NOT_PLATFORM(windows) NOT_PLATFORM(android)` still kept the rule on Windows. Every
  `NOT_PLATFORM()` clause in the hint is now honored.
- `PLATFORM()` clauses after a tab were ignored:
  `!+ PLATFORM(windows)\tPLATFORM(android)` did not apply the rule to Android.
  `NOT_PLATFORM()` hints were unaffected, so
  `!+ NOT_PLATFORM(windows)\tNOT_PLATFORM(android)` still dropped the rule on Android.
  Every clause of both hints is now honored, whatever separates them.

[#233]: https://github.com/AdguardTeam/FiltersCompiler/issues/233
[#270]: https://github.com/AdguardTeam/FiltersCompiler/issues/270

## [4.0.0] - 2026-11-06

## [4.0.0-beta.0] - 2026-11-06

### Added

- `validateJSONSchema()` now accepts a `ValidateJSONSchemaOptions` object with
  `localesPath`, `requiredLocales`, and `logPath`. Missing fields in existing
  locale objects are filled with the base (`en`) value and logged as warnings.
  With `logPath`, the warnings are appended to the specified file, which is
  closed when validation finishes.

### Changed

- **Breaking:** `validateJSONSchema()` drops the `requiredFiltersAmount`
  parameter. It only applied to `filters.json` files directly under
  `platformsPath`, and platform metadata always lives in subdirectories, so
  it was never enforced for real platform trees. The check did run when
  `platformsPath` pointed at a single platform directory: callers that used
  it that way need their own minimum-count check now. The FiltersRegistry
  caller no longer passes it.
- **Breaking:** `validateJSONSchema()` now requires the `options` argument.
  The `filters_i18n` schema is generated at runtime from the platform's
  `filters.json` and the FiltersRegistry `locales` directory instead of a
  bundled static schema. The required entity IDs now match the filters that
  the platform actually builds, and the required locales and English fallback
  strings come from FiltersRegistry. Every locale directory in `localesPath`
  is validated, even when `requiredLocales` contains a subset.
- Updated [@adguard/filters-downloader] to v3.0.1. This version
  removes the vulnerable `axios` dependency and uses native `fetch`.
- **BREAKING:** `engines.node` is now `^22.21.0 || >=24.0.0`. Node.js
  22.0–22.20 and 23.x are not supported.
- **BREAKING:** Remote `!#include` downloads now use native `fetch`, which
  changes transport behaviour:
    - `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY` are no longer used
      automatically. Set `NODE_USE_ENV_PROXY=1` to enable them.
    - `ALL_PROXY` is no longer used, even with `NODE_USE_ENV_PROXY=1`.
      Set `HTTP_PROXY` or `HTTPS_PROXY` instead.
- **BREAKING:** The package now ships a single ES module (`dist/index.js`)
  instead of dual ESM + CJS builds. The `require` export condition resolves to
  the ESM artifact via Node.js `require(ESM)`, and `dist/index.cjs` is no
  longer published.

### Removed

- `schemas/filters_i18n.schema.json` (4.3 MB), its generation scripts, and the
  hardcoded `filters-i18n-defaults.js` data. The npm package no longer contains
  the root `filters_i18n` schema. The frozen `mac` and `mac_v2` schemas are
  still shipped.
- Hardcoded `SUPPORTED_LOCALES` and `NON_REQUIRED_FILTER_IDS` lists from the
  schema generation scripts.

### Fixed

- `require('@adguard/filters-compiler')` failing with `MODULE_NOT_FOUND`.
  Both `import` and `require` now load the same ESM artifact.
- Stale and missing English defaults in the generated `filters_i18n` schema.
  Groups, tags, and filters now use the current `locales/en` strings. Filters
  25, 26, and 27 are now validated for non-legacy platforms; the frozen
  `mac`/`mac_v2` schemas are unchanged.
- For non-legacy platforms, `filters_i18n.json` now keeps only the filters
  listed in `filters.json`: localizations without matching metadata are
  dropped. The generator cannot add a missing localization, so a filter in
  `filters.json` without a `filters_i18n.json` entry still fails validation.
  The legacy `mac` and `mac_v2` platforms keep their current output.
- Validation errors written to `logPath` are formatted as text instead of
  `[object Object]`.
- The validation log file is closed when `validateJSONSchema()` finishes, so a
  later call without `logPath` does not append to it. The compiler logger also
  closes the file when `initialize()` is called without a path.
- `validateJSONSchema()` reports the path of a malformed JSON file instead of a
  bare JSON parse error.
- `validateJSONSchema()` logs a failed platform directory read as an error, not
  as information.
- The platform generator reports the path of a malformed locale file instead of
  a bare JSON parse error, and names the file when its contents are not an
  array of message objects.
- The npm package no longer ships TypeScript declarations for the test suite
  (`dist/types/test`).
- The compiler no longer fails with `TypeError: filter.trim is not a function`
  when a remote `!#include` response body looks like JSON. The downloader keeps
  such a body as text, for example `[]` or `{"a":1}`.
- The package no longer installs a global `unhandledRejection` process
  listener on import. The listener leaked into the host process and could
  crash it. Removing it is safe because Node.js already treats unhandled
  rejections as uncaught exceptions by default.

## [3.4.3] - 2026-10-21

### Changed

- Migrated ESLint from v8 to v10, porting the project's effective ESLint 8 rule
  set into native flat config (`eslint.config.js`). No consumer-facing effect —
  the `engines.node` floor is unchanged. See
  [DEVELOPMENT.md](DEVELOPMENT.md#eslint-configuration) for details.
- Named the repeated platform id literals in `generator.js` and removed a dead
  condition in `createDir`. No behaviour change.
- `assertValidStats` now validates only the structure of optimization stats.
  Treating an empty `groups` array as absent stats is owned solely by
  `getOptimizationStatistics`, so that policy lives in one place. No behaviour
  change.

### Fixed

- The compiler no longer fails the whole build when a filter's optimization
  stats have an empty `groups` array (no hit data collected yet). Such stats
  are treated as absent: a warning names the filter and the stats source, and
  the filter is built without optimization. Other malformed stats still throw
  `OptimizationStatsError`.
- `pnpm build-schemas` failing with `ERR_MODULE_NOT_FOUND` because of a stale
  `log.js` import, and the out-of-date tags in
  `schemas/filters_i18n.schema.json` that went unnoticed as a result.

## [3.4.2] - 2026-10-21

## [3.4.2-beta.1] - 2026-10-19

### Added

- `percentPath` option for `localOptimizationStatistics.use()` and
  `localOptimizationStatistics.download()` to load `percent.json` from a local
  file (an array of `{ filterId }` entries) instead of fetching it remotely.
  The parsed file is read once and cached.

## [3.4.1] - 2026-10-15

### Changed

- HTML filtering rules with deprecated special attribute selectors
  `[min-length]` / `[max-length]` are now converted to the `:contains()`
  pseudo-class during AdGuard syntax conversion [tsurlfilter#96].
- HTML filtering rules with unbalanced `:contains()` pseudo-class arguments
  are now kept as-is during conversion (CoreLibs parity),
  `:contains()` arguments are treated as raw text.
- Removed the temporary workaround that kept HTML filtering rules with
  pseudo-classes as-is.
- Updated [@adguard/agtree] to v4.3.0.
- Updated [@adguard/tsurlfilter] to v6.0.4.

### Fixed

- HTML filtering rules with `[min-length]` / `[max-length]` values exceeding
  `65535` are kept as-is with a warning in `diff.txt`, because the converted
  `:contains()` regexp quantifier would silently fail in CoreLibs apps
  as not supported. The oversized-value detection is AST-based, so it covers
  whitespace and non-decimal integer spellings in attribute selectors and
  does not misfire on `[min-length]`-like substrings inside quoted
  `:contains()` arguments.
- HTML filtering rules kept as-is by the converter are now forgiven by the
  validator only for body syntax errors (`AdblockSyntaxError`) — other
  validation errors still discard the rule. Because `CosmeticRule` throws
  the body error before validating the domain list, the domains of such
  rules are now validated explicitly before forgiving the body error (e.g.
  `bad..domain$$script[tag-content="unterminated]` is discarded). A warning
  is logged for each forgiven rule.
- Converted HTML filtering rules no longer produce `:contains()` chains
  that CoreLibs rejects or mis-parses: combinations of deprecated
  special attribute selectors that cannot be represented as separate
  `:contains()` pseudo-classes (an unbalanced `[tag-content]` value
  chained with a length regexp, two regex `:contains()` from
  `[wildcard]` + `[min-length]`/`[max-length]`, multiple
  `[tag-content]` or `[wildcard]` values, etc.) are now merged into a
  single regex `:contains()` built from lookaheads, e.g.
  `aces.gg$$script[tag-content="$('#alert').on('click'"][max-length="250"]`
  converts to
  `aces.gg$$script:contains(/^(?=.{0,250}$)(?=.*\$\('#alert'\)\.on\('click').*/s)`
  (via the updated `@adguard/agtree`). Legacy `""` quote doubling in a
  `[tag-content]` / `[wildcard]` value is now also handled correctly
  when the attribute selector follows another quoted one, so such
  rules (e.g. the `msn.com` triple-quoted rule that was previously
  dropped with a parse error) are converted instead of being excluded.

## [3.4.0] - 2026-09-21

### Added

- Support of `ext_edge_mv3` platform.

### Changed

- `OptimizationStatsError`
    - **BREAKING:** Its constructor now takes a required third positional
      parameter, `reason: 'retrieval' | 'validation'`, before `options`.
      Update call sites to `new OptimizationStatsError(filterId,
sourcePath, 'retrieval', { cause })` (or `'validation'`).
    - `getOptimizationStatistics()` now throws it for validation failures
      too, not only retrieval failures, carrying `filterId` and `sourcePath`
      either way. Its `code` is `OPTIMIZATION_STATS_INVALID` for validation
      failures and `OPTIMIZATION_STATS_UNAVAILABLE` for retrieval failures,
      so callers can branch on the failure kind.
    - Its `message` now folds in `cause.message` when the cause is an
      `Error`, so the specific reason survives for callers that log only
      `error.message` and never walk the `cause` chain.
- `assertValidStats()` now throws a `TypeError` (previously a bare `Error`),
  built through a single shared helper so every check — non-object stats,
  missing/empty `groups`, and malformed group entries — gets the same
  message shape: `"Optimization stats for <id>: <defect>, but got <value>"`.
  Previously the `groups`/group-entry checks buried the offending value in
  an untyped `{ groups }`/`{ group }` payload nested two levels deep in
  `error.cause.cause`, which no consumer could safely read; it's now folded
  directly into the message instead.

### Fixed

- `assertValidStats()` now also rejects a `groups` entry that is missing a
  `rules` object or a numeric `config.hits`, instead of letting it through to
  crash `skipRuleWithOptimization()` later with an undecorated `TypeError`
  that `instanceof OptimizationStatsError` can't catch.

## [3.3.2-beta.0] - 2026-09-15

### Added

- `validateLocales` accepts an optional `logFormat` argument (`'text'` or
  `'markdown'`) that controls the format of the returned `log` field, so the
  validation report can be embedded into GitHub issues or PR comments as
  markdown. Translation content and locale names are wrapped in inline-code
  spans whose backtick delimiters are longer than any backtick run in the
  content, and line endings are collapsed to spaces, so the report cannot
  break out of code spans or headings.

## [3.3.1] - 2026-09-09

### Changed

- `extension/android-content-blocker` platform metadata (`filters.json` /
  `filters.js`) now references optimized filter builds (`_optimized.txt`)
  instead of the full builds.

## [3.3.0] - 2026-08-26

### Added

- Support of `$urltransform` modifier [tsurlfilter#111].

### Changed

- Replaced to `date-fns` from `moment` for date formatting, since `moment` is in
  maintenance mode and no longer recommended for new code.
- Updated [@adguard/agtree] to v4.2.1.
- Updated [@adguard/extended-css] to v2.2.0.
- Updated [@adguard/scriptlets] to v2.5.1.
- Updated [@adguard/tsurlfilter] to v6.0.3

### Fixed

- `timeUpdated`/`timeAdded` metadata fields and the `! TimeUpdated:` filter header
  now stay in UTC instead of shifting to the local time zone during local builds.
- Conversion of `redirect-rule` modifier rule with `googletagmanager-gtm` [#159].

### Security

[#159]: https://github.com/AdguardTeam/FiltersCompiler/issues/159
[tsurlfilter#111]: https://github.com/AdguardTeam/tsurlfilter/issues/111

## [3.3.0-beta.1] - 2026-08-20

### Changed

- `localOptimizationStatistics.download(basePath: string, includedFilterIds, excludedFilterIds)`:
  Allow both `includedFilterIds` and `excludedFilterIds` to be used at once.
- `localOptimizationStatistics.download(basePath)`: Clear the `basePath` directory before downloading statistics.

## [3.2.12] - 2026-08-10

### Added

- Ability to compile filters using local optimization statistics (`localOptimizationStatistics`).

### Changed

- `compile()` type declaration: `whitelist`/`blacklist` now accept `null`/`undefined`.
- `getOptimizationStatistics` deduplicates concurrent `percent.json` fetches via promise singleton.

## [3.2.11] - 2026-07-24

### Changed

- Updated [@adguard/agtree] to v4.1.2.

### Fixed

- Incorrect UBO → AdGuard conversion of `json-prune-fetch-response` and
  `json-prune-xhr-response` scriptlets with UBO's `propsToMatch`
  and `stackToMatch` key/value args syntax [#250].

[#250]: https://github.com/AdguardTeam/FiltersCompiler/issues/250

## [3.2.10] - 2026-07-21

## [3.2.10-beta.0] - 2026-07-21

### Added

- TypeScript toolchain for incremental adoption.

### Changed

- Updated [@adguard/filters-downloader] to v2.4.4.

### Fixed

- Corrected the public type declarations for validation function return values.

## [3.2.9] - 2026-04-21

### Changed

- Updated [@adguard/agtree] to v4.1.0-beta.0, which adds conversion of the
  `google-ima3` scriptlet to its uBO-compatible `google-ima` counterpart
  [#274].

[#274]: https://github.com/AdguardTeam/FiltersCompiler/issues/274
[3.2.9]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.2.8...v3.2.9

## [3.2.8] - 2026-03-26

### Changed

- Updated [@adguard/agtree] to v4.0.4.
- Updated [@adguard/tsurlfilter] to v4.0.5.

[3.2.8]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.2.7...v3.2.8

## [3.2.7] - 2026-03-25

### Fixed

- Skip conversion of `[min-length]` / `[max-length]` HTML filtering rule
  attribute selectors to `:contains(/regex/)` to prevent CoreLibs regexp
  quantifier overflow (PCRE2 limit of 65535).

[3.2.7]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.2.6...v3.2.7

## [3.2.6] - 2026-03-24

### Changed

- Updated [@adguard/agtree] to v4.0.3.
- Updated [@adguard/scriptlets] to v2.3.1.
- Updated [@adguard/tsurlfilter] to v4.0.4.

[3.2.6]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.2.5...v3.2.6

## [3.2.5] - 2026-03-19

### Changed

- Updated [@adguard/agtree] to v4.0.2.
- Updated [@adguard/scriptlets] to v2.3.0.
- Updated [@adguard/tsurlfilter] to v4.0.3.

[3.2.5]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.2.4...v3.2.5

## [3.2.4] - 2025-12-16

### Changed

- Updated [@adguard/agtree] to v3.4.3.
- Updated [@adguard/scriptlets] to v2.2.14.
- Updated [@adguard/tsurlfilter] to v3.5.2.

### Fixed

- Conversion of `googlesyndication.com/adsbygoogle.js` redirect.

[3.2.4]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.2.3...v3.2.4

## [3.2.3] - 2025-12-12

### Fixed

- Exclude `$redirect-rule` instead of `$redirect` from filters for MV3 extensions [#231].

[3.2.3]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.2.2...v3.2.3

## [3.2.2] - 2025-11-28

### Fixed

- Build on Windows due to incorrect path handling.

[3.2.2]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.2.1...v3.2.2

## [3.2.1] - 2025-11-27

### Fixed

- Applying of trust-level exclusions.

[3.2.1]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.2.0...v3.2.1

## [3.2.0] - 2025-11-27

### Added

- `@adguard/css-tokenizer` and `@eslint/css-tree` as direct dependencies
  since [@adguard/ecss-tree] v2 marks them as external.

### Changed

- Updated [@adguard/agtree] to v3.3.1.
- Updated [@adguard/ecss-tree] to v2.0.1.
- Updated [@adguard/scriptlets] to v2.2.13.
- Updated [@adguard/tsurlfilter] to v3.5.1.

### Fixed

- Fixed parsing of network rules with regex patterns containing commas in quantifiers.

[3.2.0]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.1.4...v3.2.0

## [3.1.4] - 2025-11-12

### Changed

- Updated [@adguard/agtree] to v3.2.5.
- Updated [@adguard/scriptlets] to v2.2.12.
- Updated [@adguard/tsurlfilter] to v3.2.8.

[3.1.4]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.1.3...v3.1.4

## [3.1.3] - 2025-10-24

### Fixed

- Collect invalid rules in the report file during filter conversion.
- HTML filtering rules in AdGuard syntax with pseudo-classes are not converted.

[3.1.3]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.1.2...v3.1.3

## [3.1.2] - 2025-10-21

### Changed

- Updated [@adguard/agtree] to v3.2.4.
- Updated [@adguard/scriptlets] to v2.2.11.
- Updated [@adguard/tsurlfilter] to v3.2.7.

[3.1.2]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.1.1...v3.1.2

## [3.1.1] - 2025-09-04

### Fixed

- `log.txt` file.

[3.1.1]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.1.0...v3.1.1

## [3.1.0] - 2025-08-06

### Added

- Support of `ext_opera_mv3` platform.

[3.1.0]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.0.2...v3.1.0

## [3.0.2] - 2025-07-31

### Added

- Remove `setLogger` function.

[3.0.2]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.0.1...v3.0.2

## [3.0.1] - 2025-07-31

### Added

- Deploy to `npmjs`.

[3.0.1]: https://github.com/AdguardTeam/FiltersCompiler/compare/v2.0.6...v3.0.1

## [2.0.6] - 2025-07-21

### Added

- CJS build for better compatibility.

[2.0.6]: https://github.com/AdguardTeam/FiltersCompiler/compare/v2.0.5...v2.0.6

## [2.0.5] - 2025-07-09

### Added

- [@adguard/logger] v2.0.0 for logging.

### Changed

- Updated [@adguard/scriptlets] to v2.1.8.
- Updated [@adguard/agtree] to v3.2.2.
- Updated [@adguard/tsurlfilter] to v3.2.4.

[2.0.5]: https://github.com/AdguardTeam/FiltersCompiler/compare/v2.0.4...v2.0.5

## [2.0.4] - 2025-06-26

### Added

- [@adguard/agtree] v3.2.1 for rules conversion and validation.
- [@adguard/ecss-tree] v1.1.0 for selector lists validation.

### Changed

- Updated [@adguard/extended-css] to v2.1.1.
- Updated [@adguard/filters-downloader] to v2.4.0.
- Updated [@adguard/scriptlets] to v2.1.7.
- Updated [@adguard/tsurlfilter] to v3.2.2.

### Fixed

- Issue with invalid selector [#242].
- Issue with regex in `$domain` modifier [#241].
- Issue with regex in `$url` modifier [#237].

[2.0.4]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.2.8...v2.0.4
[#242]: https://github.com/AdguardTeam/FiltersCompiler/issues/242
[#241]: https://github.com/AdguardTeam/FiltersCompiler/issues/241
[#237]: https://github.com/AdguardTeam/FiltersCompiler/issues/237

## [1.2.8] - 2025-06-06

### Fixed

- Removing obsolete filters from `filters.json` and `filters_i18n.json` metadata
  for `mac_v2` platform.

[1.2.8]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.2.7...v1.2.8

## [1.2.7] - 2025-05-28

### Added

- Patterns for `:matches-property()` and generic CSS rules.

### Changed

- Exclude `$removeheader`, `:matches-property()` and generic CSS rules from uBO filter lists.

### Fixed

- Patterns for CSS rules.

[1.2.7]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.2.6...v1.2.7

## [1.2.6] - 2025-04-29

### Added

- Support of a new `cli` platform for AdGuard for Linux [#248].

[1.2.6]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.2.5...v1.2.6
[#248]: https://github.com/AdguardTeam/FiltersCompiler/issues/248

## [1.2.5] - 2025-04-23

### Added

- Support of `hi`, `hy`, `lt`, `ms`, `th` locales as required in `filters_i18n` schema [#246].

[1.2.5]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.2.4...v1.2.5
[#246]: https://github.com/AdguardTeam/FiltersCompiler/issues/246

## [1.2.4] - 2025-04-22

### Added

- Support of a new `mac_v3` platform [#247].

[1.2.4]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.2.3...v1.2.4
[#247]: https://github.com/AdguardTeam/FiltersCompiler/issues/247

## [1.2.3] - 2025-04-21

### Changed

- Removed `groupDescriptions` for `mac_v2` platform in `filters.json` metadata.

[1.2.3]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.2.2...v1.2.3

## [1.2.2] - 2025-04-18

### Fixed

- Metadata building for old `mac` platform.

[1.2.2]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.2.1...v1.2.2

## [1.2.1] - 2025-04-17

### Added

- Required properties for groups:
    - `groupDescription` in `filters` schema;
    - `description` in `filters_i18n` schema.

### Changed

- Unified list of required locales in `filters_i18n` schema for filters, groups, and tags.

[1.2.1]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.154...v1.2.1

## [1.1.154] - 2025-03-24

### Added

- Support for `!+ NOT_VALIDATE` hint [#245]

[1.1.154]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.153...v1.1.154
[#245]: https://github.com/AdguardTeam/FiltersCompiler/issues/245

## [1.1.153] - 2025-03-14

### Changed

- Improved performance of the `@include` directive's `/optimizeDomainBlockingRules` option [#243].

[1.1.153]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.149...v1.1.153
[#243]: https://github.com/AdguardTeam/FiltersCompiler/issues/243

## [1.1.149] - 2024-12-10

### Changed

- Print more details when build failed because of invalid directives [#213]
- Updated [@adguard/filters-downloader] to v2.2.4

[1.1.149]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.148...v1.1.149
[#213]: https://github.com/AdguardTeam/FiltersCompiler/issues/213

## [1.1.148] - 2024-10-02

### Changed

- Exclude `$redirect-rule` from filters for MV3 extension [#231]

[1.1.148]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.146...v1.1.148
[#231]: https://github.com/AdguardTeam/FiltersCompiler/issues/231

## [1.1.146] - 2024-08-29

### Added

- `deprecated` property to the built filters metadata

[1.1.146]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.144...v1.1.146

## [1.1.144] - 2024-08-14

### Fixed

- Removing `Diff-Path` filter header tag [#225]

[1.1.144]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.142...v1.1.144
[#225]: https://github.com/AdguardTeam/FiltersCompiler/issues/225

## [1.1.143] - 2024-08-01

### Changed

- Updated [@adguard/scriptlets] to v1.11.16
- Updated [@adguard/tsurlfilter] to v2.2.23

[1.1.143]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.142...v1.1.143

## [1.1.142] - 2024-07-12

### Changed

- Used `adguard_ext_chromium_mv3` for `ext_chromium_mv3` platform in the platforms configuration
  instead of `adguard_ext_chromium`
- Updated [@adguard/filters-downloader] to v2.2.2
- Updated [@adguard/scriptlets] to v1.11.6
- Updated [@adguard/tsurlfilter] to v2.2.21

[1.1.142]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.141...v1.1.142

## [1.1.141] - 2024-07-02

### Changed

- Updated [@adguard/scriptlets] to v1.11.1
- Updated [@adguard/tsurlfilter] to v2.2.20

[1.1.141]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.140...v1.1.141

## [1.1.140] - 2024-07-01

### Fixed

- Adding filters i18n metadata due to `platformsIncluded` and `platformsExcluded`

[1.1.140]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.139...v1.1.140

## [1.1.139] - 2024-06-21

### Added

- Support of `ext_chromium_mv3` platform

### Fixed

- Do not build filters due to `platformsIncluded` and `platformsExcluded`
  if limited list of filters are specified to build

[1.1.139]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.138...v1.1.139

## [1.1.138] - 2024-06-21

### Added

- `downloadUrl` to generated filters metadata

### Fixed

- Return the rules in their original order after applying the `@include`
  directive option `/optimizeDomainBlockingRules` [#217]

[1.1.138]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.136...v1.1.138

## [1.1.136] - 2024-05-22

### Changed

- Updated [@adguard/filters-downloader] to v2.2.1

[1.1.136]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.135...v1.1.136

## [1.1.135] - 2024-05-20

### Added

- New `@include` directive option `/optimizeDomainBlockingRules` [#217]

### Removed

- `fs-extra` from package dependencies

### Fixed

- Filtering of duplicates modifiers during the `@include` directive's `/addModifiers` option applying [#218]

[1.1.135]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.131...v1.1.135
[#217]: https://github.com/AdguardTeam/FiltersCompiler/issues/217
[#218]: https://github.com/AdguardTeam/FiltersCompiler/issues/218

## [1.1.131] - 2024-04-05

### Fixes

- Ensure report file is created before writing to it

[1.1.131]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.130...v1.1.131

## [1.1.130] - 2024-04-04

### Changed

- Improved report file logging

[1.1.130]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.129...v1.1.130

## [1.1.129] - 2024-04-03

### Changed

- Updated [@adguard/tsurlfilter] to v2.2.19:
    - validation of `$header` modifier

### Fixed

- Error during large filter list compiling

[1.1.129]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.127...v1.1.129

## [1.1.127] - 2024-03-29

### Changed

- Updated [@adguard/scriptlets] to v1.10.25
- Updated [@adguard/tsurlfilter] to v2.2.17

### Fixed

- UBO→ADG conversion of `$remove$` scriptlet param [#205]

[1.1.127]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.123...v1.1.127
[#205]: https://github.com/AdguardTeam/FiltersCompiler/issues/205

## [1.1.123] - 2024-02-13

### Changed

- Updated [@adguard/scriptlets] to v1.10.1
- Updated [@adguard/tsurlfilter] to v2.2.13

## Fixed

- Issue with excluding CSS rules and rules with the `$removeparam` modifier
  if its value contains part of the other modifier

[1.1.123]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.121...v1.1.123

## [1.1.121] - 2023-12-15

### Added

- New `@include` directive option `/ignoreTrustLevel` [#202]

## Changed

- Sort filters by filterId in `filters.json` and `filters.js` [#195]

[1.1.121]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.119...v1.1.121
[#202]: https://github.com/AdguardTeam/FiltersCompiler/issues/202
[#195]: https://github.com/AdguardTeam/FiltersCompiler/issues/195

## [1.1.119] - 2023-12-06

### Added

- FiltersCompiler ignore uBO exception rules with $important modifier [#200]

### Changed

- Updated [@adguard/extended-css] to v2.0.56
- Updated [@adguard/tsurlfilter] to v2.2.7
- Updated [@adguard/scriptlets] to v1.9.101

[1.1.119]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.115...v1.1.119
[#200]: https://github.com/AdguardTeam/FiltersCompiler/issues/200

## [1.1.115] - 2023-11-21

### Added

- Ability to override metadata's expires value for specific platforms [#198]
- Default expires value "12 hours" for `mac_v2` and `windows`

### Changed

- Exclude `#@%#` scripts exceptions from uBO filter lists [#199]
- Exclude unsupported modifiers for `ext_safari`, `ios`, and `ext_android_cb` platforms [#201]

[1.1.115]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.107...v1.1.115
[#198]: https://github.com/AdguardTeam/FiltersCompiler/issues/198
[#199]: https://github.com/AdguardTeam/FiltersCompiler/issues/199
[#201]: https://github.com/AdguardTeam/FiltersCompiler/issues/201

## [1.1.107] - 2023-11-13

### Changed

- Updated [@adguard/filters-downloader] to v1.1.23
- Updated [@adguard/tsurlfilter] to v2.2.5
- Updated [@adguard/scriptlets] to v1.9.91

### Fixed

- Filtering of empty lines during the `@include` directive's `/addModifiers` option applying

[1.1.107]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.105...v1.1.107

## [1.1.105] - 2023-11-10

### Added

- New `@include` directive option `/addModifiers` [#190]

### Changed

- Implemented the ability to apply modifiers based on their sequential order in the line.

[1.1.105]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.104...v1.1.105
[#190]: https://github.com/AdguardTeam/FiltersCompiler/issues/190

## [1.1.104] - 2023-11-08

### Changed

- Updated [@adguard/tsurlfilter] to v2.2.4

[1.1.104]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.102...v1.1.104

## [1.1.102] - 2023-11-03

### Changed

- Updated [@adguard/tsurlfilter] to v2.2.3
- Updated [@adguard/scriptlets] to v1.9.83

[1.1.102]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.101...v1.1.102

## [1.1.101] - 2023-10-20

### Changed

- Updated [@adguard/filters-downloader] to v1.1.21.

[1.1.101]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.100...v1.1.101

## [1.1.100] - 2023-10-11

### Changed

- Updated [@adguard/filters-downloader] to v1.1.20.

[1.1.100]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.96...v1.1.100

## [1.1.96] - 2023-08-25

### Changed

- Updated [@adguard/tsurlfilter] to v2.1.11
- Updated [@adguard/scriptlets] to v1.9.72

[1.1.96]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.94...v1.1.96

## [1.1.94] - 2023-08-22

### Changed

- Updated [@adguard/tsurlfilter] to v2.1.10
- Updated [@adguard/scriptlets] to v1.9.70

[1.1.94]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.93...v1.1.94

## [1.1.93] - 2023-07-27

### Changed

- Updated [@adguard/scriptlets] to v1.9.58

[1.1.93]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.92...v1.1.93

## [1.1.92] - 2023-07-21

### Changed

- Updated [@adguard/tsurlfilter] to v2.1.5
- Updated [@adguard/scriptlets] to v1.9.57

[1.1.92]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.90...v1.1.92

## [1.1.90] - 2023-07-11

### Changed

- Throw an error during ADG→UBO conversion of scriptlets rule with `$path` modifier

[1.1.90]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.88...v1.1.90

## [1.1.88] - 2023-06-26

### Changed

- Updated `platforms.json` and added `adguard_ext_chromium` into `defines` for `EXTENSION_EDGE` and `EXTENSION_OPERA`.
- Updated [@adguard/tsurlfilter] to v2.1.3

[1.1.88]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.86...v1.1.88

## [1.1.86] - 2023-06-15

### Changed

- Updated [@adguard/tsurlfilter] to v2.1.2

[1.1.86]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.85...v1.1.86

## [1.1.85] - 2023-06-15

### Changed

- Updated [@adguard/scriptlets] to v1.9.37
- Updated [@adguard/tsurlfilter] to v2.0.7

[1.1.85]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.82...v1.1.85

## [1.1.82] - 2023-04-21

### Changed

- Updated [@adguard/extended-css] to v2.0.52
- Updated [@adguard/scriptlets] to v1.9.7
- Updated [@adguard/tsurlfilter] to v2.0.3

[1.1.82]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.79...v1.1.82

## [1.1.79] - 2023-03-09

### Added

- Locales validation `filters_i18n` schema for filter 23

[1.1.79]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.77...v1.1.79

## [1.1.77] - 2023-03-01

### Added

- Build .js copies of `filters.json` and `filters_i18n.json`

[1.1.77]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.76...v1.1.77

## [1.1.76] - 2023-02-01

### Changed

- Updated [@adguard/extended-css] to v2.0.45
- Updated [@adguard/tsurlfilter] to 1.0.73

[1.1.76]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.75...v1.1.76

## [1.1.75] - 2023-01-19

### Changed

- Updated [@adguard/scriptlets] to v1.8.2
- Updated [@adguard/tsurlfilter] to 1.0.72

[1.1.75]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.73...v1.1.75

## [1.1.73] - 2022-12-28

### Changed

- Updated [@adguard/tsurlfilter] to v1.0.68:
    - validation of `$hls` modifier

[1.1.73]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.72...v1.1.73

## [1.1.72] - 2022-12-27

### Changed

- Updated [@adguard/tsurlfilter] to v1.0.67:
    - validation of `$jsonprune` modifier

[1.1.72]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.71...v1.1.72

## [1.1.71] - 2022-12-23

### Changed

- Updated [@adguard/extended-css] to v2.0.33:
    - `:not()` and `:is()` pseudo-classes with no extended selector arg
      are considered as standard — top DOM node limitation [[1]] [[2]]
    - validation of CSS selectors due to related third-party bugs [nwsapi#55] and [nwsapi#71]
- Updated [@adguard/scriptlets] to v1.7.19
- Updated [@adguard/tsurlfilter] to 1.0.66

### Added

- Conversion for `google-ima3` redirect [#167]

### Removed

- Support of `$webrtc` modifier

[1.1.71]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.69...v1.1.71
[1]: https://github.com/AdguardTeam/ExtendedCSS/#extended-css-not-limitations
[2]: https://github.com/AdguardTeam/ExtendedCSS/#extended-css-is-limitations
[nwsapi#55]: https://github.com/dperini/nwsapi/issues/55
[nwsapi#71]: https://github.com/dperini/nwsapi/issues/71
[#167]: https://github.com/AdguardTeam/FiltersCompiler/issues/167

## [1.1.69] - 2022-12-19

### Changed

- Updated [@adguard/scriptlets] to v1.7.14
- Updated [@adguard/tsurlfilter] to 1.0.64

[1.1.69]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.68...v1.1.69

## [1.1.68] - 2022-12-14

### Changed

- Updated [@adguard/scriptlets] to v1.7.13
- Updated [@adguard/tsurlfilter] to 1.0.63

[1.1.68]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.67...v1.1.68

## [1.1.67] - 2022-12-06

### Changed

- Updated [@adguard/extended-css] to v2.0.24
- Updated [@adguard/scriptlets] to v1.7.10
- Updated [@adguard/tsurlfilter] to 1.0.57

[1.1.67]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.66...v1.1.67

## [1.1.66] - 2022-12-01

### Changed

- Updated [@adguard/extended-css] to v2.0.18

[1.1.66]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.65...v1.1.66

## [1.1.65] - 2022-11-29

### Changed

- Updated [@adguard/extended-css] to v2.0.15

[1.1.65]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.64...v1.1.65

## [1.1.64] - 2022-11-28

### Changed

- Updated [@adguard/extended-css] to v2.0.12

[1.1.64]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.63...v1.1.64

## [1.1.63] - 2022-11-22

### Added

- Support of Trusted scriptlets and their exclusion from list which trust-level is not `full`

### Changed

- Updated [@adguard/tsurlfilter] to v1.0.51
- Updated [@adguard/scriptlets] to v1.7.3

[1.1.63]: https://github.com/AdguardTeam/FiltersCompiler/compare/v1.1.61...v1.1.63
[@adguard/agtree]: https://github.com/AdguardTeam/tsurlfilter/blob/master/packages/agtree/CHANGELOG.md
[@adguard/ecss-tree]: https://github.com/AdguardTeam/ecsstree/blob/master/CHANGELOG.md
[@adguard/extended-css]: https://github.com/AdguardTeam/ExtendedCss/blob/master/CHANGELOG.md
[@adguard/filters-downloader]: https://github.com/AdguardTeam/FiltersDownloader/blob/master/CHANGELOG.md
[@adguard/scriptlets]: https://github.com/AdguardTeam/Scriptlets/blob/master/CHANGELOG.md
[@adguard/tsurlfilter]: https://github.com/AdguardTeam/tsurlfilter/blob/master/packages/tsurlfilter/CHANGELOG.md
[@adguard/logger]: https://github.com/AdguardTeam/tsurlfilter/blob/master/packages/logger/CHANGELOG.md
[Unreleased]: https://github.com/AdguardTeam/FiltersCompiler/compare/v4.2.0...HEAD
[4.2.0]: https://github.com/AdguardTeam/FiltersCompiler/compare/v4.2.0-beta.0...v4.2.0
[4.2.0-beta.0]: https://github.com/AdguardTeam/FiltersCompiler/compare/v4.1.0...v4.2.0-beta.0
[4.1.0]: https://github.com/AdguardTeam/FiltersCompiler/compare/v4.1.0-beta.0...v4.1.0
[4.1.0-beta.0]: https://github.com/AdguardTeam/FiltersCompiler/compare/v4.0.0...v4.1.0-beta.0
[4.0.0]: https://github.com/AdguardTeam/FiltersCompiler/compare/v4.0.0-beta.0...v4.0.0
[4.0.0-beta.0]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.4.3...v4.0.0-beta.0
[3.4.3]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.4.2...v3.4.3
[3.4.2]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.4.2-beta.1...v3.4.2
[3.4.2-beta.1]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.4.1...v3.4.2-beta.1
[3.4.1]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.4.0...v3.4.1
[3.4.0]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.3.1...v3.4.0
[3.3.2-beta.0]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.3.1...v3.3.2-beta.0
[3.3.1]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.3.0...v3.3.1
[3.3.0]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.3.0-beta.1...v3.3.0
[3.3.0-beta.1]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.2.12...v3.3.0-beta.1
[3.2.12]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.2.11...v3.2.12
[3.2.11]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.2.10...v3.2.11
[3.2.10]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.2.10-beta.0...v3.2.10
[3.2.10-beta.0]: https://github.com/AdguardTeam/FiltersCompiler/compare/v3.2.9...v3.2.10-beta.0
[tsurlfilter#96]: https://github.com/AdguardTeam/tsurlfilter/issues/96
