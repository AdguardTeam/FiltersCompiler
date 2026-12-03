/**
 * @file Type-checks the published declarations from a consumer's point of view.
 *
 * This file is checked by its own tsconfig, which resolves modules with
 * `node16` like a real consumer of the package. The repository tsconfig
 * excludes this directory because `pnpm lint:types` runs before `pnpm build`,
 * and this check resolves the package through `dist`, which may not exist yet.
 *
 * Every value export of the public API is referenced below. If one disappears
 * from the published declarations, or the declarations lose their `node16`
 * resolution, or the readonly view becomes mutable, the compiler test fails.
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
import type { PlatformsConfigPatch } from '@adguard/filters-compiler';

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
    localeCheck,
    merged,
    patch,
    patterns,
    pending,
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
