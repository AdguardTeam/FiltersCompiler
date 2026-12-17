import fs from 'node:fs';
import path from 'node:path';
import {
    describe,
    it,
    expect,
} from 'vitest';

import { exclude } from '../src/main/utils/rule-exclusions';
import { withTempDir } from './utils/fixtures';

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
