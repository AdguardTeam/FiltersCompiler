/**
 * @file Type-checks the published declarations from a consumer's point of view.
 *
 * This file is checked by its own tsconfig, which resolves modules with
 * `node16` like a real consumer of the package. The repository tsconfig
 * excludes this directory because `pnpm lint:types` runs before `pnpm build`,
 * and this check resolves the package through `dist`, which may not exist yet.
 *
 * Every value export and every exported type of the public API is referenced
 * below. If one disappears from the published declarations, or the
 * declarations lose their `node16` resolution, or the readonly view becomes
 * mutable, the compiler test fails.
 */
import {
    compile,
    localOptimizationStatistics,
    mergePlatformsConfig,
    OptimizationStatsError,
    platformConfigPatterns,
    platformsConfig,
    PlatformsConfigError,
    validateJSONSchema,
    validateLocales,
} from '@adguard/filters-compiler';
import type {
    CustomPlatformsConfig,
    LocalesLogFormat,
    PlatformConfiguration,
    PlatformConfigurationPatch,
    PlatformConfigPatterns,
    PlatformDefines,
    PlatformEntry,
    PlatformPatch,
    PlatformReplacement,
    PlatformsConfig,
    PlatformsConfigPatch,
    ReadonlyPlatformsConfig,
    ValidateJSONSchemaOptions,
    ValidateLocalesResult,
} from '@adguard/filters-compiler';

// Value exports must survive in the published declarations.
const config = platformsConfig;
const patterns = platformConfigPatterns;
const patch: PlatformsConfigPatch = {};

const merged = mergePlatformsConfig(config, patch);
const configError = new PlatformsConfigError('platformsConfigPatch.WINDOWS.path', 'must be relative');
const statsError = new OptimizationStatsError(1, 'filters/1/template.txt', 'retrieval');
const statistics = localOptimizationStatistics;
const schemaCheck = validateJSONSchema;
const localeCheck = validateLocales;

// A readonly entry must stay assignable to the mutable `PlatformEntry` shape.
const entry: PlatformEntry = config.WINDOWS;
const readonlyConfig: ReadonlyPlatformsConfig = merged;

// Every exported type must survive in the published declarations. Referencing
// each one here fails this file with TS2305 if a name is dropped from
// `dist/index.d.ts`.
export type PublishedTypes = {
    configuration: PlatformConfiguration;
    configurationPatch: PlatformConfigurationPatch;
    configPatterns: PlatformConfigPatterns;
    customPlatformsConfig: CustomPlatformsConfig;
    defines: PlatformDefines;
    entry: PlatformEntry;
    localesLogFormat: LocalesLogFormat;
    localesResult: ValidateLocalesResult;
    patch: PlatformPatch;
    platformsConfig: PlatformsConfig;
    platformsConfigPatch: PlatformsConfigPatch;
    readonlyPlatformsConfig: ReadonlyPlatformsConfig;
    replacement: PlatformReplacement;
    validateJSONSchemaOptions: ValidateJSONSchemaOptions;
};

// The seventh argument of `compile()` is the platform configuration patch.
const pending: Promise<void> = compile(
    'filter-lists',
    undefined,
    undefined,
    null,
    null,
    null,
    { WINDOWS: { configuration: { ignoreRuleHints: true } } },
);
// @ts-expect-error a patch cannot remove a required platform field
compile('filter-lists', undefined, undefined, null, null, null, { WINDOWS: { platform: null } });

export {
    config,
    configError,
    entry,
    localeCheck,
    merged,
    patch,
    patterns,
    pending,
    readonlyConfig,
    schemaCheck,
    statistics,
    statsError,
};

// The readonly view must be enforced, not only declared. If the type becomes
// mutable, the compiler reports an unused `@ts-expect-error` directive.
// @ts-expect-error the defaults are deeply readonly
platformsConfig.WINDOWS.platform = 'example';
// @ts-expect-error the merged configuration is deeply readonly
merged.WINDOWS.platform = 'example';
// @ts-expect-error the merged arrays are readonly
merged.MAC.configuration.removeRulePatterns?.push('^x');
// @ts-expect-error the pattern groups are readonly
platformConfigPatterns.ALL_MODIFIER_PATTERNS.push('^x');
