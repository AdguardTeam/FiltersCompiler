import fs from 'node:fs';
import path from 'node:path';
import {
    describe,
    it,
    expect,
} from 'vitest';

import { compile } from '../src/main/builder.js';
import { exclude } from '../src/main/utils/rule-exclusions';
import { createTempDir, withTempDir } from './utils/fixtures';

const writeExclusions = (dir: string): string => {
    const exclusionsFile = path.join(dir, 'exclusions.txt');
    fs.writeFileSync(exclusionsFile, '$replace\n', 'utf8');
    return exclusionsFile;
};

describe('exclude', () => {
    it('drops the hint of an excluded rule', () => withTempDir('exclude-hint-', (dir) => {
        const exclusionsFile = writeExclusions(dir);
        const lines = [
            '!+ NOT_CONVERT',
            '||example.com^$replace=/a/b/',
            '||keep.example.com^',
        ];

        const result = exclude(lines, exclusionsFile, []);

        expect(result).not.toContain('!+ NOT_CONVERT');
        expect(result).toEqual([
            '! [excluded by $replace] ||example.com^$replace=/a/b/',
            '||keep.example.com^',
        ]);
    }));

    it('drops all hint lines before an excluded rule', () => withTempDir('exclude-hints-', (dir) => {
        const exclusionsFile = writeExclusions(dir);
        const lines = [
            '!+ NOT_CONVERT',
            '!+ PLATFORM(ios)',
            '||example.com^$replace=/a/b/',
            '||keep.example.com^',
        ];

        const result = exclude(lines, exclusionsFile, []);

        expect(result).toEqual([
            '! [excluded by $replace] ||example.com^$replace=/a/b/',
            '||keep.example.com^',
        ]);
    }));

    it('keeps the hint of a kept rule', () => withTempDir('exclude-keep-', (dir) => {
        const exclusionsFile = writeExclusions(dir);
        const lines = [
            '!+ NOT_CONVERT',
            '||example.com^',
        ];

        expect(exclude(lines, exclusionsFile, [])).toEqual(lines);
    }));

    it('reports an excluded rule with an inline previous hint', () => withTempDir('exclude-inline-', (dir) => {
        const exclusionsFile = writeExclusions(dir);

        const result = exclude(
            ['||example.com^$replace=/a/b/'],
            exclusionsFile,
            [],
            '!+ NOT_CONVERT',
        );

        expect(result).toEqual(['! [excluded by $replace] ||example.com^$replace=/a/b/']);
    }));
});

describe('compile with hints and excluded rules', () => {
    const RULE = 'test.com#$#abort-on-property-read adsShown; json-prune ad vinfo';
    const FIRST_CONVERTED_RULE = "test.com#%#//scriptlet('abp-abort-on-property-read', 'adsShown')";
    const SECOND_CONVERTED_RULE = "test.com#%#//scriptlet('abp-json-prune', 'ad', 'vinfo')";

    const compileWithExclusion = async (exclusion: string) => {
        const dir = createTempDir('compile-hints-');

        try {
            const exclusionsFile = path.join(dir, 'exclusions.txt');
            fs.writeFileSync(exclusionsFile, `${exclusion}\n`, 'utf8');
            return await compile(
                dir,
                'Test filter',
                `!+ PLATFORM(ios)\n${RULE}`,
                exclusionsFile,
            );
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    };

    it('keeps the hint when only a later converted rule is excluded', async () => {
        const result = await compileWithExclusion('abp-json-prune');

        expect(result.lines).toEqual([
            '!+ PLATFORM(ios)',
            FIRST_CONVERTED_RULE,
            `! [excluded by abp-json-prune] ${SECOND_CONVERTED_RULE}`,
        ]);
        expect(result.excluded).toContain(SECOND_CONVERTED_RULE);
    });

    it('drops the hint when the first converted rule is excluded', async () => {
        const result = await compileWithExclusion('abp-abort-on-property-read');

        expect(result.lines).toEqual([
            `! [excluded by abp-abort-on-property-read] ${FIRST_CONVERTED_RULE}`,
            '!+ PLATFORM(ios)',
            SECOND_CONVERTED_RULE,
        ]);
    });
});
