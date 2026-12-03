/**
 * @file Smoke tests for verifying the npm package bundle includes all required files.
 *
 * These tests ensure that critical files like trust-level exclusions
 * are properly bundled in the dist folder and will be available
 * when the package is published to npm.
 */
import {
    describe,
    it,
    expect,
} from 'vitest';
import path from 'path';
import os from 'os';
import {
    existsSync,
    readdirSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'fs';
import { createRequire } from 'module';
import { spawnSync } from 'node:child_process';

import { LEGACY_PLATFORM_PATHS } from '../src/main/platforms-config';

const __dirname = path.dirname(new URL(import.meta.url).pathname);
const distDir = path.join(__dirname, '../dist');
const requireCjs = createRequire(import.meta.url);

// Use the resolved compiler instead of `node_modules/.bin/tsc` so the test
// also works on Windows.
const tscPath = requireCjs.resolve('typescript/lib/tsc.js');
const typesConsumerDir = path.join(__dirname, 'resources', 'types-consumer');

// Directory names of the legacy macOS platform builds.
const legacyPlatformDirs = LEGACY_PLATFORM_PATHS;

const collectFiles = (dir) => {
    const entries = readdirSync(dir, { withFileTypes: true });
    return entries.flatMap((entry) => {
        const entryPath = path.join(dir, entry.name);
        return entry.isDirectory() ? collectFiles(entryPath) : [entryPath];
    });
};

const resolveDeclarationImport = (fromFile, specifier) => {
    const target = path.resolve(path.dirname(fromFile), specifier);
    return [target, `${target}.d.ts`, target.replace(/\.js$/, '.d.ts')]
        .find((candidate) => existsSync(candidate));
};

describe('Bundle smoke tests', () => {
    describe('Trust-level exclusion files', () => {
        const trustLevelsDir = path.join(distDir, 'utils/trust-levels');

        const trustLevelFiles = [
            'exclusions-low.txt',
            'exclusions-high.txt',
            'exclusions-full.txt',
        ];

        it('trust-levels directory should exist in dist', () => {
            expect(existsSync(trustLevelsDir)).toBe(true);
        });

        trustLevelFiles.forEach((filename) => {
            describe(`${filename}`, () => {
                const filePath = path.join(trustLevelsDir, filename);

                it('should exist', () => {
                    expect(existsSync(filePath)).toBe(true);
                });

                it('should not be empty', () => {
                    const content = readFileSync(filePath, 'utf-8');
                    expect(content.length).toBeGreaterThan(0);
                });
            });
        });

        it('exclusions-low.txt should contain #$# exclusion pattern', () => {
            const filePath = path.join(trustLevelsDir, 'exclusions-low.txt');
            const content = readFileSync(filePath, 'utf-8');
            // #$# is a CSS injection rule marker that should be excluded for low trust level
            expect(content).toContain('#$#');
        });

        it('exclusions-low.txt should contain #%# exclusion pattern', () => {
            const filePath = path.join(trustLevelsDir, 'exclusions-low.txt');
            const content = readFileSync(filePath, 'utf-8');
            // #%# is a JS injection rule marker that should be excluded for low trust level
            expect(content).toContain('#%#');
        });

        it('exclusions-low.txt should contain $replace exclusion pattern', () => {
            const filePath = path.join(trustLevelsDir, 'exclusions-low.txt');
            const content = readFileSync(filePath, 'utf-8');
            // $replace modifier should be excluded for low trust level
            expect(content).toContain('$replace');
        });

        it('applies trust-level exclusions when the package is loaded from dist', async () => {
            const root = mkdtempSync(path.join(os.tmpdir(), 'bundle-trust-level-'));
            const filterDir = path.join(root, 'filter_1_BundleTrustLevel');
            mkdirSync(filterDir);

            const rule = "example.com#%#//scriptlet('set-cookie', 'name', 'value')";

            writeFileSync(path.join(filterDir, 'template.txt'), [
                '! Title: Bundle Trust Level Test',
                rule,
                '||example.com^',
            ].join('\n'));
            writeFileSync(path.join(filterDir, 'metadata.json'), JSON.stringify({
                filterId: 1,
                name: 'Bundle Trust Level Test',
                description: 'Bundle trust level test filter',
                timeAdded: 1404115015843,
                homepage: 'https://example.org/',
                expires: '2 days',
                displayNumber: 101,
                groupId: 2,
                subscriptionUrl: 'https://example.org/filter.txt',
                tags: ['purpose:ads'],
                trustLevel: 'low',
            }));

            try {
                const { compile } = requireCjs('@adguard/filters-compiler');

                await compile(root, undefined, undefined, null, [1], null);

                const filterContent = readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
                expect(filterContent).not.toContain(rule);
                expect(filterContent).toContain('||example.com^');
            } finally {
                rmSync(root, { recursive: true, force: true });
            }
        }, 15000);
    });

    describe('Schema files', () => {
        const schemasDir = path.join(distDir, 'schemas');

        it('schemas directory should exist in dist', () => {
            expect(existsSync(schemasDir)).toBe(true);
        });

        it('filters.schema.json should exist', () => {
            const filePath = path.join(schemasDir, 'filters.schema.json');
            expect(existsSync(filePath)).toBe(true);
        });

        it('filters_i18n.schema.json should not be bundled', () => {
            const filePath = path.join(schemasDir, 'filters_i18n.schema.json');
            expect(existsSync(filePath)).toBe(false);
        });

        legacyPlatformDirs.forEach((platform) => {
            describe(`${platform} legacy schemas`, () => {
                const platformDir = path.join(schemasDir, platform);

                it('directory should exist', () => {
                    expect(existsSync(platformDir)).toBe(true);
                });

                it('filters.schema.json should exist', () => {
                    expect(existsSync(path.join(platformDir, 'filters.schema.json'))).toBe(true);
                });

                it('filters_i18n.schema.json should exist', () => {
                    expect(existsSync(path.join(platformDir, 'filters_i18n.schema.json'))).toBe(true);
                });
            });
        });
    });

    describe('Main entry points', () => {
        it('dist/index.js (ESM) should exist', () => {
            const filePath = path.join(distDir, 'index.js');
            expect(existsSync(filePath)).toBe(true);
        });

        it('should resolve require() to the single ESM entry point', () => {
            expect(requireCjs.resolve('@adguard/filters-compiler')).toBe(path.join(distDir, 'index.js'));
        });

        it('should load the package via require() and expose the public API', () => {
            // Loading the package pulls in the whole compiler. Under a full
            // parallel run that can exceed the 5 s default.
            const api = requireCjs('@adguard/filters-compiler');

            expect(Object.keys(api).sort()).toEqual([
                'OptimizationStatsError',
                'PlatformsConfigError',
                'compile',
                'localOptimizationStatistics',
                'mergePlatformsConfig',
                'platformConfigPatterns',
                'platformsConfig',
                'validateJSONSchema',
                'validateLocales',
            ]);
            expect(typeof api.compile).toBe('function');
            expect(typeof api.validateJSONSchema).toBe('function');
            expect(typeof api.validateLocales).toBe('function');
            expect(typeof api.localOptimizationStatistics).toBe('object');
            expect(typeof api.OptimizationStatsError).toBe('function');
            expect(typeof api.PlatformsConfigError).toBe('function');
            expect(typeof api.mergePlatformsConfig).toBe('function');
            expect(typeof api.platformConfigPatterns).toBe('object');
            expect(typeof api.platformsConfig).toBe('object');
        }, 15000);
    });

    describe('Type declarations', () => {
        it('test declarations should not be bundled', () => {
            const filePath = path.join(distDir, 'types', 'test');
            expect(existsSync(filePath)).toBe(false);
        });

        it('mirrors declarations used by src/index.d.ts', () => {
            const optimizationPath = path.join(distDir, 'main', 'optimization.d.ts');
            const platformsConfigPath = path.join(distDir, 'main', 'platforms-config.d.ts');
            expect(existsSync(optimizationPath)).toBe(true);
            expect(existsSync(platformsConfigPath)).toBe(true);
        });

        it('type-checks a consumer against the published declarations', () => {
            const tsconfigPath = path.join(typesConsumerDir, 'tsconfig.json');
            const result = spawnSync(process.execPath, [tscPath, '-p', tsconfigPath], {
                encoding: 'utf-8',
            });

            expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
        }, 30000);

        it('resolves every relative declaration import', () => {
            const declarations = collectFiles(distDir).filter((file) => file.endsWith('.d.ts'));
            declarations.forEach((file) => {
                const source = readFileSync(file, 'utf-8');
                const specifiers = [...source.matchAll(/from\s+['"](\.[^'"]+)['"]/g)]
                    .map((match) => match[1]);
                specifiers.forEach((specifier) => {
                    expect(
                        resolveDeclarationImport(file, specifier),
                        `${file} imports ${specifier}`,
                    ).toBeDefined();
                });
            });
        });
    });
});
