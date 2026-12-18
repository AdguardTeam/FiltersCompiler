# AGENTS.md

Instructions for LLM agents and human contributors working on this project.

- [Project Overview](#project-overview)
- [Technical Context](#technical-context)
- [Project Structure](#project-structure)
- [Build And Test Commands](#build-and-test-commands)
- [Contribution Instructions](#contribution-instructions)
- [Code Guidelines](#code-guidelines)
    - [System Design](#system-design)
    - [Architecture](#architecture)
    - [Code Quality](#code-quality)
    - [Testing](#testing)
    - [Dependency Management](#dependency-management)
    - [Configuration & Documentation](#configuration--documentation)
    - [Markdown Formatting](#markdown-formatting)

## Project Overview

AdGuard Filters Compiler — a Node.js library that compiles ad-blocking filter
lists into platform-specific formats. It is consumed by [FiltersRegistry]
to produce production filter builds for AdGuard products across all supported
platforms (extensions and apps).

The library exposes a small public API: `compile`, `validateJSONSchema`,
`validateLocales`, `localOptimizationStatistics`, `OptimizationStatsError`,
and the platform configuration API (`platformsConfig`,
`platformConfigPatterns`, `mergePlatformsConfig`, and
`PlatformsConfigError`).

## Technical Context

- **Language**: JavaScript (ES2022 modules), Node.js ^22.23.5 || ^24.22.3 || >=26.13.1
- **Package Manager**: pnpm >=12.26.0 <13
- **Bundler**: Rollup (single ESM output; `require()` relies on Node.js
  `require(ESM)`, enabled by default since Node.js 22.12)
- **Testing**: Vitest (node environment, `test/**/*.test.{js,ts}`)
- **Code Linting**: ESLint 10, native flat config (`eslint.config.js`) — a
  one-time port of the project's former ESLint 8 + airbnb-base rule set, no
  airbnb dependency (4-space indent, 120 char max line length). See
  [DEVELOPMENT.md — ESLint Configuration](DEVELOPMENT.md#eslint-configuration).
- **Type Checking**: TypeScript 6 (`strict` mode, new `.ts` files only)
- **Markdown Linting**: markdownlint (120 char line length, dash ul-style)
- **Target Platform**: Node.js (library)
- **Project Type**: Single package
- **Key Dependencies**:
    - `@adguard/agtree` — AST-based rule parsing, conversion, and generation
    - `@adguard/tsurlfilter` — `NetworkRule`, `CosmeticRule`, `RuleFactory`
      (bundles `@adguard/scriptlets`)
    - `@adguard/filters-downloader` — resolving `!#include` preprocessor
      directives
    - `@adguard/logger` — base logging infrastructure
    - `@adguard/ecss-tree` — CSS parsing for validation
    - `@adguard/extended-css` — CSS selector validation
    - `ajv` — JSON schema validation for built filter metadata

## Project Structure

```text
├── src/
│   ├── index.js                       # Public API entry point
│   ├── index.d.ts                     # Hand-written type declarations
│   └── main/
│       ├── builder.js                 # Core compilation pipeline orchestrator
│       ├── converter.js               # Rule format conversion (AGF ↔ uBO)
│       ├── validator.js               # Filter rule validation
│       ├── optimization.ts            # Hit-count-based rule optimization
│       ├── platforms-config.ts        # Platform definitions and configuration
│       ├── filters-i18n-schema.ts     # Runtime filters_i18n schema generation
│       ├── json-validator.js          # JSON schema validation for built filters
│       ├── locales-validator.js       # Locale files completeness validation
│       ├── platforms/
│       │   ├── generator.js           # Platform-specific filter generation
│       │   └── filter.js              # Per-platform rule cleanup
│       ├── rule/
│       │   └── rule-masks.js          # Rule mask string constants
│       └── utils/
│           ├── log.ts                 # CompilerLogger (wraps @adguard/logger)
│           ├── locale-messages.ts     # Locale file parsing shared by generator and schema
│           ├── metadata-file-names.ts  # Metadata output file names
│           ├── read-json.ts           # JSON file reading with parse error context
│           ├── report.js              # Compilation report builder
│           ├── rule-exclusions.ts     # Trust-level rule exclusions shared by builder and generator
│           ├── builder-utils.js       # Helper functions (domain optimization)
│           ├── deferred-include-marker.ts  # Deferred include/group markers shared with rule exclusions
│           ├── include-resolver.ts    # Preprocessor !#include resolution and deferred conditional includes
│           ├── include-options.ts     # @include option handling shared by builder and generator
│           ├── extended-css-validator.js  # CSS selector validation
│           ├── concurrent.ts          # Bounded-concurrency task runner
│           ├── revision.ts            # Revision hash and version maintenance
│           ├── deep-freeze.ts         # Recursive freeze helper (internal)
│           ├── version.ts             # Version parsing and incrementing
│           ├── webutils.ts            # HTTP download via curl
│           ├── workaround.js          # Platform-specific hacks and workarounds
│           ├── utils.js               # General utility functions
│           └── trust-levels/          # Filter-list trust-level exclusion files
├── test/                              # Test files (Vitest)
│   ├── resources/                     # Test fixtures and filter data
│   └── utils/                         # Test utilities
├── schemas/                           # JSON schemas for validating built filters
│   ├── filters.schema.json            # Filters metadata schema (generated)
│   ├── mac/                           # Legacy macOS v1 schemas (do not modify)
│   └── mac_v2/                        # macOS v2 schemas (do not modify)
├── tasks/
│   └── build-schemas/                 # filters.schema.json generation scripts
├── .github/
│   └── workflows/                     # GitHub Actions CI/CD pipelines
├── package.json                       # Project metadata and scripts
├── pnpm-workspace.yaml                # Workspace and pnpm settings
├── rollup.config.js                   # Rollup bundler configuration
├── vitest.config.js                   # Vitest test configuration
├── tsconfig.json                      # TypeScript configuration
├── eslint.config.js                   # ESLint flat config
├── .markdownlint.json                 # Markdownlint configuration
├── Dockerfile                         # Multi-stage Docker build
├── AGENTS.md                          # AI agent instructions (this file)
├── CHANGELOG.md                       # Version history
├── DEPLOYMENT.md                      # Release pipeline documentation
├── DEVELOPMENT.md                     # Development environment setup guide
└── README.md                          # Project overview and usage
```

## Build And Test Commands

| Command              | Description                                           |
| -------------------- | ----------------------------------------------------- |
| `pnpm install`       | Install dependencies                                  |
| `pnpm run ci`        | Run the full CI check set: lint, build, and test      |
| `pnpm build`         | Build the library (Rollup → `dist/`)                  |
| `pnpm test`          | Run all tests (Vitest)                                |
| `pnpm lint`          | Run ESLint, TypeScript type checker, and markdownlint |
| `pnpm lint:code`     | Run ESLint                                            |
| `pnpm lint:types`    | Run TypeScript type checker (`tsc --noEmit`)          |
| `pnpm lint:md`       | Lint markdown files                                   |
| `pnpm build-schemas` | Regenerate filters schema from `tasks/build-schemas/` |
| `pnpm tgz`           | Pack release tarball (`filters-compiler.tgz`)         |

`pnpm run ci` is the single definition of the CI check set: the Docker
`test-output` stage and the Node.js version matrix job in `ci.yml` both call
it. Use `pnpm run ci`, not `pnpm ci` — `ci` is pnpm's own command for a clean
install.

`pnpm tgz` requires a `version` field in `package.json`, which is
intentionally absent — set a temporary one first
(`npm pkg set version=0.0.0-dev`, revert with `git checkout package.json`)
or use the Docker build with the `VERSION` build arg (see DEPLOYMENT.md).

## Contribution Instructions

- You MUST verify your changes with the linter, formatter, and type checker
  before completing a task.

  Use the following commands:
    - `pnpm lint` to run all linters (ESLint + TypeScript + markdownlint)
    - `pnpm lint:code` to run ESLint only
    - `pnpm lint:types` to run TypeScript type checking (`tsc --noEmit`)
    - `pnpm lint:md` to lint markdown files

- You MUST update the unit tests for changed code. When modifying existing
  behaviour, update the relevant test files in `test/` and add new test cases
  for new functionality.

- You MUST run `pnpm test` to verify that your changes do not break existing
  functionality. Both `pnpm lint` and `pnpm test` are enforced by the Husky
  pre-commit hook.

- When the task changes code in `src/`, update `CHANGELOG.md` in the
  `Unreleased` section. Add entries to the appropriate subsection (`Added`,
  `Changed`, or `Fixed`); do not create duplicate subsections. An internal
  change with no effect a user can observe, such as a rename of a private
  function, needs no entry. Documentation-only changes (e.g., `AGENTS.md`,
  `DEVELOPMENT.md`, `README.md`) do NOT belong in the changelog.

- Write each `CHANGELOG.md` entry for a user: one or two sentences about what
  changes for them, about as long as the neighboring entries, one bullet per
  user-visible effect. Do not narrate the old behavior or what did not change,
  and leave out internal mechanics and follow-up tickets. When an example needs
  a domain, use `example.com` or `example.org`.

- When adding an `## [Unreleased]` section to `CHANGELOG.md`, always add the
  corresponding link reference immediately after the section's last entry,
  pointing to `HEAD` from the latest released version, e.g.:

  ```markdown
  [Unreleased]: https://github.com/AdguardTeam/FiltersCompiler/compare/vX.Y.Z...HEAD
  ```

  where `vX.Y.Z` is the latest versioned tag in the changelog.

- When making changes to the project structure, ensure the Project Structure
  section in `AGENTS.md` is updated to reflect the current layout.

- If the prompt asks you to refactor or improve existing code, check if you can
  phrase it as a code guideline. If so, add it to the relevant Code Guidelines
  subsection in `AGENTS.md`.

- After completing a task, verify that the code you've written follows the Code
  Guidelines in this file.

- **Never edit `schemas/filters.schema.json` manually.** Edit the generation
  scripts in `tasks/build-schemas/` and run `pnpm build-schemas` to regenerate.

- `schemas/filters_i18n.schema.json` does not exist in the repository. For
  non-legacy platforms, `validateJSONSchema()` generates the `filters_i18n`
  schema at runtime from the platform's `filters.json` and the FiltersRegistry
  `locales` directory. Do not add hardcoded filter, group, or tag text to the
  compiler.

- Legacy schemas in `schemas/mac/` and `schemas/mac_v2/` must not be changed.

- No new metadata fields should be added for old `mac` and current `mac_v2`
  platforms — see `src/main/platforms/generator.js` for details.

- When updating scriptlets/redirects support, update `@adguard/tsurlfilter`
  (which bundles updated `@adguard/scriptlets`). For fixing scriptlets
  converting or validation, update `@adguard/scriptlets` directly.

## Code Guidelines

### System Design

Design for a library:

- The library is consumed by other code — never access the filesystem, network,
  or environment unless the caller explicitly opts in. Keep side effects out of
  the default code path.
- Export a stable public API; internal functions and types MUST be explicitly
  marked as private or internal.
- Keep the dependency footprint minimal — every transitive dependency becomes
  a burden on consumers. Prefer built-in APIs over adding packages.
- Do not mutate global state (environment variables, process listeners, shared
  singletons) — the consumer may use the library in a long-running process
  alongside other code.
- Provide complete type definitions so the library is usable with static type
  checking and editor autocompletion out of the box.
- Document every public function, class, and type with doc comments — consumers
  should not need to read source code to use the library.
- Handle errors by throwing specific, documented error classes — let the
  consumer decide how to recover.

### Architecture

The following universal principles apply to the codebase:

- **Separation of Concerns** — each module handles one aspect of the system
  (e.g., conversion, validation, optimization).
- **Single Responsibility Principle** — every file, class, or function has one
  reason to change.
- **Dependency Direction** — dependencies point inward / downward; never from
  lower layers to higher ones.
- **Explicit Boundaries** — module interfaces are intentional; no reaching into
  internals. The public API surface is explicitly limited to the exports listed
  in [Project Overview](#project-overview).
- **Data Flow Clarity** — data moves through the system in a predictable,
  traceable path (template → compiled rules → platform output).
- **Minimize Coupling, Maximize Cohesion** — modules are self-contained and
  interact through narrow interfaces.
- **Make Invalid States Impossible** — use types and validation to prevent
  illegal combinations at compile time.
- **Observability Built-in** — logging and compilation reports are first-class
  concerns, not afterthoughts.
- **Keep It Boring** — prefer well-understood patterns (pipeline, accumulator
  arrays) over clever or novel solutions.

The easiest way to achieve these principles is **layered architecture**. This
project's layers, from top to bottom:

<!-- markdownlint-disable MD060 -->
| Layer | Responsibility | Key Files |
| --- | --- | --- |
| Public API | Entry point, export surface | `src/index.js` |
| Core Pipeline | Compilation orchestration, include resolution | `src/main/builder.js` |
| Include Resolution | Local and remote `!#include` resolution, deferred include and group markers, same-origin validation, and shared `@include` options | `src/main/utils/include-resolver.ts`, `src/main/utils/deferred-include-marker.ts`, `src/main/utils/include-options.ts` |
| Platform Generator | Platform-specific output, `!#if` resolution, and deferred include group option, exclusion, and validation processing | `src/main/platforms/generator.js` |
| Supporting Modules | Rule conversion, validation, optimization | `converter.js`, `validator.js`, `optimization.ts`, etc. |
| Utilities | Logging, reporting, versioning, workarounds | `src/main/utils/*` |
<!-- markdownlint-enable MD060 -->

Dependency flow:

```text
src/index.js (Public API)
     ↓
src/main/builder.js (Core Compilation Pipeline)
     ↓           ↓           ↓           ↓
converter.js  validator.js  optimization.ts  platforms/generator.js
     ↓           ↓                             ↓
  workaround  extended-css                  platforms/filter.js
  rule-masks  validator                     workaround

src/main/builder.js / platforms/generator.js
     ↓
utils/include-resolver.ts  utils/include-options.ts
     ↓
utils/deferred-include-marker.ts  (also used by utils/rule-exclusions.ts)
```

Lower layers may never import from higher layers. No layer may import from the
Public API layer.

**Known exclusions** (architecture debt to be fixed):

- `src/main/builder.js` is a god object — it handles file I/O, include
  directive resolution, conversion orchestration, validation, and the main
  build loop. Should be split into focused modules.
- `src/main/utils/workaround.js` mixes platform-specific hacks with core
  compilation logic (header rewriting, EasyList filtering, rule filtering).
  Violates Single Responsibility Principle.
- Global mutable state in `src/main/platforms/generator.js` and
  `src/main/optimization.ts` — module-level variables set by `init()` make the
  code non-reentrant-safe. The TODO in `generator.js` confirms this is known.
- Synchronous I/O throughout (`readFileSync`, `writeFileSync`,
  `execFileSync`) — acceptable for a build tool, but prevents use in
  long-running server processes.

### Code Quality

- **Indentation**: 4 spaces. Configured in ESLint (`indent` rule).
- **Line length**: 120 characters maximum (code and comments). Configured in
  ESLint (`max-len` rule) and markdownlint.
- **Semicolons**: Required (ported from the project's former airbnb-base
  config).
- **String quotes**: Single quotes preferred (ported from airbnb-base).
- **Trailing commas**: Required for multi-line objects and arrays (ported from
  airbnb-base).
- **Unused variables**: Forbidden. ESLint enforces `no-unused-vars` (JS) and
  `@typescript-eslint/no-unused-vars` (TS).
- **Import extensions**: Omitted for local imports in `.js` files (`.js`, `.ts`
  extensions must not be specified; `import-x/extensions` reports either one).
  `.ts` files are exempt: the rule is off there.
- **Downloader helpers**: Use public `@adguard/filters-downloader` helpers for
  URL credential redaction and include-path containment instead of duplicating
  their logic. Keep compiler-specific handling for deferred includes.
- **Useless escape characters**: Not flagged.
- **Param reassignment**: Permitted.
- **Prefer destructuring**: Encouraged for objects in variable declarations,
  arrays in assignment expressions.
- **Default exports**: Not required.
- **AdGuard JavaScript Code Guidelines**: Follow for conventions not covered by
  the linter (see [style guide][code-guidelines]).
- **ES module syntax**: Always use `import`/`export` (`"type": "module"` in
  `package.json`).
- **Platform rule patterns**: When a platform supports none of a rule
  category, match its single anchored prefix (for example `^\[\$` for the
  non-basic modifier list) instead of enumerating member names. An enumeration
  misses variants that the parser accepts, such as whitespace around `=`.
- **Shared regex fragments**: One fragment, one constant. Define a reused
  fragment once as a named constant and interpolate it everywhere.
- **TypeScript for new code**: New source files should be written in TypeScript
  (`.ts`) under `src/`. Existing `.js` files are migrated only when a change
  explicitly does so, as with `src/main/platforms-config.ts`.

### Testing

- **Framework**: Vitest with `node` environment.
- **Test file placement**: All tests live in `test/`. The test runner includes
  `test/**/*.test.{js,ts}`, so tests may live in subdirectories such as
  `test/utils/`.
- **Test resources**: Place test fixtures in `test/resources/` (filter files,
  platform configs, expected outputs). Some resources are gitignored (generated
  during tests).
- **Portable file names**: Never commit a path that native Windows cannot
  check out — a component that ends with a space or a dot, contains any of
  `\ < > : " | ? *`, or matches a reserved device name (`CON`, `PRN`, `AUX`,
  `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`). Such paths break `git clone` and
  `git checkout` there with `error: invalid path`, so a Windows contributor
  cannot even get a working copy. Do not rely on paths that differ only by
  case either, because Windows and macOS file systems are case-insensitive.
  Create such names at runtime instead — see
  [Test Resources](DEVELOPMENT.md#test-resources) for the temp-directory
  pattern used by `withTempLocale` in `test/locales-validator.test.js`.
- **Coverage**: Not currently enforced by CI. Tests must cover changed code.
- **Mocking**: External network requests are mocked or use local fixtures. The
  `@adguard/filters-downloader` dependency is tested with local filter data.
- **Pre-commit enforcement**: `pnpm lint` and `pnpm test` run via Husky
  pre-commit hook. Both must pass before commits are allowed.

### Dependency Management

- **Pin all dependency versions explicitly** — do not use version ranges that
  allow automatic upgrades to untested versions. All dependencies in
  `package.json` use exact versions (e.g., `4.0.5` not `^4.0.5`).
- **No `packageManager` field** — do not add a `packageManager` field to
  `package.json`. The `engines.pnpm` version range is enough to declare the
  supported pnpm version.
- **Prefer vanilla solutions** — use Node.js built-in APIs when they
  adequately solve the problem. Only add a dependency when it provides
  significant value over a vanilla implementation.
- **Reputable sources only** — dependencies MUST come from well-established,
  actively maintained projects. The `@adguard/*` scope is managed by the
  AdGuard team.
- **Avoid unpopular libraries** — do NOT add niche or obscure packages with
  limited community adoption. These pose security risks and may become
  unmaintained.
- **Minimize dependency count** — each new dependency increases attack surface,
  bundle size, and maintenance burden. Justify every addition.
- **Use the latest stable version** — when adding a new dependency, explicitly
  check the package registry for the latest stable release and use it. Do not
  copy outdated version numbers from memory, training data, or existing lock
  files of other projects.

**Rationale**: Fewer, well-vetted dependencies reduce security vulnerabilities,
supply chain risks, and long-term maintenance costs.

**Known exclusions** (to be fixed in the future):

- `child_process` (1.0.2) — duplicates Node.js built-in `child_process`
  module. Should be removed.
- `utf8` (3.0.0) — Node.js provides `TextEncoder` / `TextDecoder` natively.
  Should be removed.
- `md5` (2.3.0) — Node.js `crypto` module provides MD5 hashing. Should be
  replaced.
- `jsdom` (21.1.2) — heavy dependency for CSS selector validation. Keep for
  now but evaluate lighter alternatives.

### Configuration & Documentation

- **Runtime configuration**: The library is configured at compile time via
  the `platformsConfigPatch` parameter passed to `compile()`. There is no
  runtime config file. The library reads `TLS`, and Node.js reads
  `NODE_USE_ENV_PROXY` for remote `!#include` downloads.
- **Platform definitions**: Static configuration is defined in
  `src/main/platforms-config.ts`. This file defines the platform
  configurations with their `removeRulePatterns`, `defines`, and metadata.
  The defaults and the regex pattern groups are frozen.
- **Frozen platform defaults**: Customize a platform with
  `mergePlatformsConfig()`, never by mutation. The exported readonly
  configuration and pattern types are frozen; the draft and patch types are
  mutable. See
  [Platform configuration patches](README.md#platform-configuration-patches)
  for the merge rules and the `PlatformsConfigError` cases.
- **Schema generation**: `schemas/filters.schema.json` is generated by scripts
  in `tasks/build-schemas/`. Never edit it directly — modify the generation
  scripts and run `pnpm build-schemas`. For non-legacy platforms, the
  `filters_i18n` schema is generated at runtime by `validateJSONSchema()` from
  FiltersRegistry data; it is not a repository file.
- **Legacy schemas**: `schemas/mac/` and `schemas/mac_v2/` are legacy and must
  not be modified. No new metadata fields should be added for these platforms.
- **Documentation files that MUST be updated when code changes**:
    - `AGENTS.md` — project structure, commands, code guidelines
    - `CHANGELOG.md` — version history under `Unreleased`, except for an
      internal change with no effect a user can observe
    - `DEVELOPMENT.md` — setup instructions (when build steps change)
    - `DEPLOYMENT.md` — release pipeline (when deployment process changes)
    - `README.md` — usage examples (when the public API changes)
- **Hardcoded values**: Avoid hardcoding URLs, platform names, or filter IDs
  deep in business logic. Centralize them in configuration constants.

### Markdown Formatting

All Markdown files MUST follow these formatting rules. `.markdownlint.json`
is authoritative: if this section and the linter ever disagree, the linter
wins and this section MUST be fixed.

- **Line length**: Keep prose lines at most 80 characters. 80 is a
  readability target, not the lint limit: the hard lint limit is 120
  characters (MD013, `line_length`). MD013 also checks fenced code blocks
  (`code_blocks` is `true`), so wrap a long sample or disable the rule around
  it — see the `@include` example in README.md. Table rows are exempt
  (`tables` is `false`). Long lines without spaces, such as a bare URL, are
  exempt (`stern` is `true`). Do not wrap lines artificially short just to
  hit 80; keep them close to 80 where possible.
- **Fenced code blocks**: Always specify a language (MD040).
- **Unordered lists**: Use dashes (`-`) for bullet points (MD004). Indent
  nested list items by 4 spaces (MD007).
- **Continuation lines**: When a list item wraps to the next line, align the
  continuation with the first character of the item text, not the list
  marker. This applies to all list types (ordered and unordered). The linter
  does not check this alignment, but MD005 and MD007 enforce list
  indentation.
- **Emphasis**: Use asterisks (`*`) for emphasis (`*italic*`, `**bold**`).
  Do NOT use underscores. MD049 and MD050 require one consistent style per
  file.
- **Headings**: Duplicate heading names are allowed only among sibling
  headings (same parent level) (MD024, `siblings_only`). Avoid duplicates
  across different levels.
- **Inline HTML**: Avoid raw HTML in Markdown. `<a>` is the only permitted
  element (MD033, `allowed_elements`), because the repository uses it for
  explicit anchors, e.g. `<a name="include-directive"></a>` in README.md.
  All other elements fail the linter.
- **Trailing spaces**: Do NOT leave trailing whitespace on any line (MD009).
  Do NOT use two-space line breaks — use a blank line instead.
- **Bare URLs**: Bare URLs are permitted and do not need to be wrapped in
  angle brackets (MD034 is disabled, `no-bare-urls`).
- **Table formatting**: Align table columns with padding (MD060, `style` is
  `aligned`). Every row, including the separator row, must use the same pipe
  positions, so the separator cells span the column width: `| ------ |`
  matching the header, and never a short `|--|` or `| --- |` in a wider
  column. If a table is too wide to align readably, wrap it in
  `<!-- markdownlint-disable MD060 -->` and
  `<!-- markdownlint-enable MD060 -->` comments; the linter skips MD060
  inside that block. See the Layers table in "Architecture" for an example.

  Example of correct layout:

  ```markdown
  | Col1   | Col2   |
  | ------ | ------ |
  | Value1 | Value2 |
  ```

**Rationale**: Uniform Markdown formatting improves readability for both
humans and AI agents that consume project documentation. The project's
markdownlint configuration (`.markdownlint.json`) is the source of truth and
`pnpm lint:md` enforces it in CI.

[code-guidelines]: https://github.com/AdguardTeam/CodeGuidelines/blob/master/JavaScript/Javascript.md
[FiltersRegistry]: https://github.com/AdguardTeam/FiltersRegistry/
