import {
    describe,
    it,
    expect,
    vi,
} from 'vitest';
import { optimizeDomainBlockingRules } from '../../src/main/utils/builder-utils';

vi.mock('../../src/main/utils/log');

describe('optimizeDomainBlockingRules options of include directive', () => {
    it('Properly removes redundant rules', async () => {
        const lines = [
            '||example.com^',
            '||sub.example.com^',
            '||sub2.sub.example.com^',
            '||anotherexample.com^',
        ];
        const expectedOutput = ['||example.com^', '||anotherexample.com^'];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('Returns all rules if there are no redundant rules', async () => {
        const lines = [
            '||example.com^',
            '||anotherexample.com^',
        ];
        const expectedOutput = ['||example.com^', '||anotherexample.com^'];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('Skips rules that should not be optimized', async () => {
        const lines = [
            '||example.com^',
            '||sub.example.com^',
            '||sub2.sub.example.com^',
            '||some.anotherexample.com^',
            '||anotherexample.com^$image',
            'host.com',
        ];
        const expectedOutput = [
            '||example.com^',
            '||some.anotherexample.com^',
            '||anotherexample.com^$image',
            'host.com',
        ];
        const result = await optimizeDomainBlockingRules(lines);
        expectedOutput.forEach((rule) => {
            expect(result.includes(rule)).toBeTruthy();
        });
    });

    it('Repeats the given order', async () => {
        const lines = [
            '! comment',
            '||example.com^',
            '! comment',
            '||sub.example.com^',
            '||sub2.sub.example.com^',
            '||some.anotherexample.com^',
            '! comment',
            '||anotherexample.com^$image',
            '! comment',
            'host.com',
        ];
        const expectedOutput = [
            '! comment',
            '||example.com^',
            '! comment',
            '||some.anotherexample.com^',
            '! comment',
            '||anotherexample.com^$image',
            '! comment',
            'host.com',
        ];
        const result = await optimizeDomainBlockingRules(lines);
        expectedOutput.forEach((rule) => {
            expect(result.includes(rule)).toBeTruthy();
        });
    });

    it('Drops a hinted rule covered by an unhinted wider rule', async () => {
        const lines = [
            '!+ PLATFORM(ios)',
            '||sub.example.com^',
            '||example.com^',
        ];
        const expectedOutput = ['||example.com^'];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('Still optimizes unhinted rules after a hinted rule', async () => {
        const lines = [
            '!+ PLATFORM(ios)',
            '||example.com^',
            '||sub.anotherexample.com^',
            '||anotherexample.com^',
        ];
        const expectedOutput = [
            '!+ PLATFORM(ios)',
            '||example.com^',
            '||anotherexample.com^',
        ];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('Does not drop an unhinted rule covered by a hinted wider rule', async () => {
        const lines = [
            '!+ PLATFORM(ios)',
            '||example.com^',
            '||sub.example.com^',
        ];
        const expectedOutput = [...lines];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('Applies only the last hint line of a run', async () => {
        const withNotOptimizedLast = [
            '||example.com^',
            '!+ PLATFORM(ios)',
            '!+ NOT_OPTIMIZED',
            '||sub.example.com^',
        ];
        const expectedWithNotOptimizedLast = [
            '||example.com^',
            '!+ PLATFORM(ios)',
            '!+ NOT_OPTIMIZED',
            '||sub.example.com^',
        ];
        expect(await optimizeDomainBlockingRules(withNotOptimizedLast))
            .toEqual(expectedWithNotOptimizedLast);

        const withPlatformLast = [
            '||example.com^',
            '!+ NOT_OPTIMIZED',
            '!+ PLATFORM(ios)',
            '||sub.example.com^',
        ];
        const expectedWithPlatformLast = ['||example.com^'];
        expect(await optimizeDomainBlockingRules(withPlatformLast))
            .toEqual(expectedWithPlatformLast);
    });

    it('Keeps a trailing hint line at the end of the input', async () => {
        const lines = [
            '||example.com^',
            '!+ PLATFORM(ios)',
        ];
        const expectedOutput = [...lines];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('Keeps hints attached to retained rules', async () => {
        const lines = [
            '!+ PLATFORM(ios)',
            '||example.com^',
        ];
        const expectedOutput = [...lines];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('Does not let a hinted rule keep an identical unhinted rule', async () => {
        const lines = [
            '||example.com^',
            '||sub.example.com^',
            '!+ PLATFORM(ios)',
            '||sub.example.com^',
        ];
        const expectedOutput = [lines[0]];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('Does not compare a hinted rule with a wider domain from another TLD group', async () => {
        const lines = [
            '||example.com^',
            '!+ PLATFORM(ios)',
            '||cdn.example.org/proxy/pixel.example.com^',
            '||ads.example.org^',
        ];
        const expectedOutput = [
            '||example.com^',
            '!+ PLATFORM(ios)',
            '||cdn.example.org/proxy/pixel.example.com^',
            '||ads.example.org^',
        ];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('Keeps an unhinted rule from another TLD group', async () => {
        const lines = [
            '||example.com^',
            '||cdn.example.org/proxy/pixel.example.com^',
        ];
        const expectedOutput = [
            '||example.com^',
            '||cdn.example.org/proxy/pixel.example.com^',
        ];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('Keeps a ^ inside the path when stripping the base markers', async () => {
        const lines = [
            '||example.com/a^b^',
            '||sub.example.com/ab^^',
        ];
        const expectedOutput = [...lines];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('Drops a hinted rule covered by an unhinted wider rule with a NOT_VALIDATE hint', async () => {
        const lines = [
            '||example.com^',
            '!+ NOT_VALIDATE',
            '||sub.example.com^',
        ];
        const expectedOutput = [lines[0]];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('Keeps a NOT_OPTIMIZED rule covered by an unhinted wider rule', async () => {
        const lines = [
            '||example.com^',
            '!+ NOT_OPTIMIZED',
            '||sub.example.com^',
        ];
        const expectedOutput = [...lines];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('Drops an unhinted duplicate of a NOT_OPTIMIZED rule', async () => {
        const lines = [
            '||example.com^',
            '!+ NOT_OPTIMIZED',
            '||sub.example.com^',
            '||sub.example.com^',
        ];
        const expectedOutput = [
            '||example.com^',
            '!+ NOT_OPTIMIZED',
            '||sub.example.com^',
        ];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('Does not treat a rule after a blank line as hinted', async () => {
        const lines = [
            '!+ PLATFORM(ios)',
            '',
            '||example.com^',
            '||sub.example.com^',
        ];
        const expectedOutput = [
            '!+ PLATFORM(ios)',
            '',
            '||example.com^',
        ];
        const result = await optimizeDomainBlockingRules(lines);
        expect(result).toEqual(expectedOutput);
    });

    it('one more test', async () => {
        const lines = [
            '||0031.lookinews.com^',
            '||0021.lookinews.com^',
            '||1.lookinews.com^',
            '||0051.lookinews.com^',
            '||0071.lookinews.com^',
            '||4189.freshalldaynews.com^',
            '||9.freshalldaynews.com^',
            '||4179.freshalldaynews.com^',
            '||39.freshalldaynews.com^',
            '||pl02.owen.prolitteris.ch^',
            '||1und1.met.vgwort.de^',
            '||express.met.vgwort.de^',
            '||focus.met.vgwort.de^',
            '||golem.met.vgwort.de^',
            '||handelsblatt.met.vgwort.de^',
            '||kr.met.vgwort.de^',
            '||ksta.met.vgwort.de^',
            '||merkur.met.vgwort.de^',
            '||ssl-express.met.vgwort.de^',
            '||met.vgwort.de^',
            '||intense.vgwort.de^',
        ];
        const expectedOutput = [
            '||0031.lookinews.com^',
            '||0021.lookinews.com^',
            '||1.lookinews.com^',
            '||0051.lookinews.com^',
            '||0071.lookinews.com^',
            '||4189.freshalldaynews.com^',
            '||9.freshalldaynews.com^',
            '||4179.freshalldaynews.com^',
            '||39.freshalldaynews.com^',
            '||pl02.owen.prolitteris.ch^',
            '||met.vgwort.de^',
            '||intense.vgwort.de^',
        ];

        const output = await optimizeDomainBlockingRules(lines);
        expect(output).toEqual(expectedOutput);
    });
});
