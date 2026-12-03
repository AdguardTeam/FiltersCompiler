/**
 * @file Type-checks the published declarations from a consumer's point of view.
 *
 * This file is checked by its own tsconfig, which resolves modules with
 * `node16` like a real consumer of the package. The repository tsconfig
 * excludes this directory because it resolves modules with `bundler`.
 *
 * If a value export disappears from the published declarations, or the
 * declarations lose their `node16` resolution, or the readonly view becomes
 * mutable, the compiler test fails.
 */
import {
    mergePlatformsConfig,
    platformConfigPatterns,
    platformsConfig,
} from '@adguard/filters-compiler';
import type {
    PlatformConfigPatterns,
    PlatformsConfigPatch,
    ReadonlyPlatformsConfig,
} from '@adguard/filters-compiler';

// Value exports must survive in the published declarations.
const config: ReadonlyPlatformsConfig = platformsConfig;
const patterns: PlatformConfigPatterns = platformConfigPatterns;
const patch: PlatformsConfigPatch = {};

const merged: ReadonlyPlatformsConfig = mergePlatformsConfig(config, patch);

export {
    config,
    merged,
    patterns,
};

// The readonly view must be enforced, not only declared. If the type becomes
// mutable, the compiler reports an unused `@ts-expect-error` directive.
// @ts-expect-error the merged configuration is deeply readonly
merged.WINDOWS.platform = 'example';
