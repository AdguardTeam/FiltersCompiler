/**
 * @vitest-environment jsdom
 */
import {
    describe,
    it,
    expect,
    beforeAll,
    afterAll,
    beforeEach,
    afterEach,
    vi,
} from 'vitest';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { build, include } from '../src/main/builder';
import { createDeferredIncludeMarker, parseDeferredIncludeMarker } from '../src/main/utils/include-resolver';
import { disableOptimization } from '../src/main/optimization';
import { downloadFile } from '../src/main/utils/webutils';

vi.mock('../src/main/utils/webutils', async (importOriginal) => {
    const actual = await importOriginal();

    return {
        ...actual,
        downloadFile: vi.fn(),
    };
});

disableOptimization();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const REMOTE_RULE = '||remote.example^';
const CHANGED_REMOTE_RULE = '||changed.example^';
const UBO_HTML_RULE = 'example.com##^script:has-text(ad)';
const CONVERTED_HTML_RULE = 'example.com$$script:contains(ad)';
const SCRIPTLET_RULE = "example.com#%#//scriptlet('set-cookie', 'name', 'value')";
const UBO_SCRIPTLET_RULE = 'example.com##+js(set-cookie, name, value)';
const CSS_INJECTION_RULE = 'example.com#$#.banner { display: none; }';
const INVALID_CONVERSION_RULE = 'example.com#$#selector:style()';
const INVALID_SELECTOR_RULE = 'example.com##div[class"ads-article"]';
const MISSING_INCLUDE_PATH = '/missing.txt';
const PROTECTED_INCLUDE_PATH = '/protected.txt';
const REDIRECT_INCLUDE_PATH = '/redirect.txt';
const REDIRECT_TARGET_PATH = '/redirect-target.txt';
const EMPTY_INCLUDE_PATH = '/empty.txt';
const USERNAME = 'user';
const PASSWORD = 'pass';
const BASIC_AUTH = `Basic ${Buffer.from(`${USERNAME}:${PASSWORD}`).toString('base64')}`;

describe('remote !#include in an @include body', () => {
    let server;
    let remoteBaseUrl;
    let remotePort;
    let parentUrl;
    const requestedPaths = [];

    beforeAll(async () => {
        server = http.createServer((req, res) => {
            requestedPaths.push(req.url);

            if (req.url === '/remote.txt') {
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end(REMOTE_RULE);
                return;
            }

            if (req.url === REDIRECT_INCLUDE_PATH) {
                res.writeHead(302, { Location: `${remoteBaseUrl}${REDIRECT_TARGET_PATH}` });
                res.end();
                return;
            }

            if (req.url === REDIRECT_TARGET_PATH) {
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end(REMOTE_RULE);
                return;
            }

            if (req.url === EMPTY_INCLUDE_PATH) {
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end();
                return;
            }

            if (req.url === PROTECTED_INCLUDE_PATH) {
                if (req.headers.authorization === BASIC_AUTH) {
                    res.writeHead(200, { 'Content-Type': 'text/plain' });
                    res.end(REMOTE_RULE);
                    return;
                }

                res.writeHead(401, { 'Content-Type': 'text/plain' });
                res.end('Unauthorized');
                return;
            }

            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('Not Found');
        });

        await new Promise((resolve) => {
            server.listen(0, '127.0.0.1', resolve);
        });

        const { port } = server.address();
        remotePort = port;
        remoteBaseUrl = `http://127.0.0.1:${port}`;
        parentUrl = `${remoteBaseUrl}/parent.txt`;
    });

    afterAll(async () => {
        await new Promise((resolve) => {
            server.close(resolve);
        });
    });

    beforeEach(() => {
        downloadFile.mockReset();
        requestedPaths.length = 0;
    });

    it('resolves an absolute nested !#include with fetch', async () => {
        downloadFile.mockResolvedValue(`!#include ${remoteBaseUrl}/remote.txt`);

        const { includedLines } = await include(__dirname, `@include "${parentUrl}"`, [], true);

        expect(includedLines).toContain(REMOTE_RULE);
    });

    it('resolves a relative nested !#include against the parent origin', async () => {
        downloadFile.mockResolvedValue('!#include remote.txt');

        const { includedLines } = await include(__dirname, `@include "${parentUrl}"`, []);

        expect(includedLines).toContain(REMOTE_RULE);
    });

    it('defers a conditional relative nested !#include with its origin', async () => {
        downloadFile.mockResolvedValue([
            '!#if adguard_ext_safari',
            '!#include remote.txt',
            '!#endif',
        ].join('\n'));

        const { includedLines } = await include(__dirname, `@include "${parentUrl}"`, [], true);

        const marker = includedLines.find((line) => line.startsWith('! [FiltersCompilerDeferredInclude] '));

        expect(includedLines).toContain('!#include remote.txt');
        expect(marker).toContain(`"origin":"${remoteBaseUrl}"`);
        expect(downloadFile).toHaveBeenCalledTimes(1);
    });

    it('rejects when a nested !#include returns 404', async () => {
        downloadFile.mockResolvedValue(`!#include ${remoteBaseUrl}${MISSING_INCLUDE_PATH}`);

        await expect(include(__dirname, `@include "${parentUrl}"`, []))
            .rejects
            .toThrow(/Failed to resolve the include directive.*\b404\b/s);
    });

    it('sends the parent URL credentials to a relative nested !#include', async () => {
        downloadFile.mockResolvedValue('!#include protected.txt');

        const parentWithCredentials = `http://${USERNAME}:${PASSWORD}@127.0.0.1:${remotePort}/parent.txt`;

        const { includedLines } = await include(__dirname, `@include "${parentWithCredentials}"`, []);

        expect(includedLines).toContain(REMOTE_RULE);
    });

    it('rejects a relative nested !#include when the parent URL has no credentials', async () => {
        downloadFile.mockResolvedValue('!#include protected.txt');

        await expect(include(__dirname, `@include "${parentUrl}"`, []))
            .rejects
            .toThrow(/Failed to resolve the include directive.*\b401\b/s);
    });

    it('rejects an absolute nested !#include from another origin', async () => {
        downloadFile.mockResolvedValue('!#include http://other.example/rules.txt');

        await expect(include(__dirname, `@include "${parentUrl}"`, []))
            .rejects
            .toThrow(/Include url is rejected with origin/);
    });

    it('rejects a cross-origin nested !#include when the parent URL has no path', async () => {
        downloadFile.mockResolvedValue('!#include http://other.example/rules.txt');

        await expect(include(__dirname, '@include "https://example.org"', []))
            .rejects
            .toThrow(/Include url is rejected with origin/);
    });

    it('follows a redirect of a nested !#include', async () => {
        downloadFile.mockResolvedValue(`!#include ${remoteBaseUrl}${REDIRECT_INCLUDE_PATH}`);

        const { includedLines } = await include(__dirname, `@include "${parentUrl}"`, []);

        expect(includedLines).toContain(REMOTE_RULE);
        expect(requestedPaths).toEqual([REDIRECT_INCLUDE_PATH, REDIRECT_TARGET_PATH]);
    });

    it('resolves a nested !#include with an empty body to no rules', async () => {
        const includeUrl = `${remoteBaseUrl}${EMPTY_INCLUDE_PATH}`;
        downloadFile.mockResolvedValue(`!#include ${includeUrl}`);

        const { includedLines } = await include(__dirname, `@include "${parentUrl}"`, []);

        // @adguard/filters-downloader allows a nested included filter to be
        // empty, so it does not raise its "Response is empty" error here.
        expect(includedLines.filter((line) => line.trim() !== '')).toEqual([]);
        expect(requestedPaths).toEqual([EMPTY_INCLUDE_PATH]);
    });

    it.each([
        { label: 'empty', body: '' },
        { label: 'whitespace-only', body: '\n' },
    ])('rejects a direct @include with an $label remote body', async ({ body }) => {
        downloadFile.mockResolvedValue(body);

        await expect(include(__dirname, `@include "${parentUrl}"`, []))
            .rejects
            .toThrow(`Error handling include from: ${parentUrl}`);
    });
});

describe('remote !#include in a filter template', () => {
    const FILTER_DIR_NAME = 'filter_1_RemoteInclude';
    const CREDENTIAL_PASSWORD = 'p@ss';

    let server;
    let remoteBaseUrl;
    let remotePort;
    let filtersDir;
    let filterDir;
    let platformsDir;
    let rulesResponse;
    const requestedPaths = [];

    const makePlatformsConfig = (defines) => ({
        TEST: {
            platform: 'test',
            path: 'test',
            configuration: {
                removeRulePatterns: false,
                ignoreRuleHints: false,
            },
            defines,
        },
    });

    const createFilter = (templateContent, metadataOverrides = {}) => {
        filtersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-'));
        filterDir = path.join(filtersDir, FILTER_DIR_NAME);
        fs.mkdirSync(filterDir);
        fs.writeFileSync(path.join(filterDir, 'template.txt'), templateContent);
        fs.writeFileSync(path.join(filterDir, 'metadata.json'), JSON.stringify({
            filterId: 1,
            name: 'Remote Include Test Filter',
            description: 'Remote include test filter',
            timeAdded: 1404115015843,
            homepage: 'https://example.org/',
            expires: '2 days',
            displayNumber: 101,
            groupId: 2,
            subscriptionUrl: 'https://example.org/filter.txt',
            tags: ['purpose:ads'],
            trustLevel: 'low',
            ...metadataOverrides,
        }));
    };

    const createConditionalFilter = (includePath, metadataOverrides) => createFilter([
        '! Title: Remote Include Test',
        '!#if adguard_ext_safari',
        `!#include ${remoteBaseUrl}${includePath}`,
        '!#endif',
        '',
    ].join('\n'), metadataOverrides);

    beforeAll(async () => {
        server = http.createServer((req, res) => {
            requestedPaths.push(req.url);

            if (req.url === '/rules.txt') {
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end(rulesResponse);
                return;
            }

            if (req.url === '/Diff-Path:/rules.txt') {
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end(rulesResponse);
                return;
            }

            if (req.url === '/processed.txt') {
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end([SCRIPTLET_RULE, UBO_SCRIPTLET_RULE, CSS_INJECTION_RULE, UBO_HTML_RULE].join('\n'));
                return;
            }

            if (req.url === '/invalid.txt') {
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end([INVALID_CONVERSION_RULE, INVALID_SELECTOR_RULE].join('\n'));
                return;
            }

            if (req.url === '/nested.txt') {
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end('!#include http://other.example/rules.txt');
                return;
            }

            if (req.url === '/conditional-parent.txt') {
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end([
                    '!#if adguard_ext_safari',
                    `!#include ${remoteBaseUrl}${MISSING_INCLUDE_PATH}`,
                    '!#endif',
                ].join('\n'));
                return;
            }

            if (req.url === '/relative-parent.txt') {
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end([
                    '!#if adguard_ext_safari',
                    '!#include rules.txt',
                    '!#endif',
                ].join('\n'));
                return;
            }

            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('Not Found');
        });

        // The large-include test can exceed Node's default five-second keep-alive
        // timeout. Keep pooled fetch connections valid for its full timeout.
        server.keepAliveTimeout = 30000;

        await new Promise((resolve) => {
            server.listen(0, '127.0.0.1', resolve);
        });

        const { port } = server.address();
        remotePort = port;
        remoteBaseUrl = `http://127.0.0.1:${port}`;
    });

    afterAll(async () => {
        await new Promise((resolve) => {
            server.close(resolve);
        });
    });

    beforeEach(() => {
        downloadFile.mockReset();
        rulesResponse = REMOTE_RULE;
        requestedPaths.length = 0;
    });

    afterEach(() => {
        if (filtersDir) {
            fs.rmSync(filtersDir, { recursive: true, force: true });
            filtersDir = undefined;
        }
        if (platformsDir) {
            fs.rmSync(platformsDir, { recursive: true, force: true });
            platformsDir = undefined;
        }
    });

    it('resolves an absolute remote !#include from template.txt', async () => {
        createFilter(`! Title: Remote Include Test\n!#include ${remoteBaseUrl}/rules.txt\n`);

        await build(filtersDir, null, null, null, {}, null, null);

        const filterContent = fs.readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
        expect(filterContent.split(/\r?\n/)).toContain(REMOTE_RULE);
    });

    it('builds a filter with an empty local @include', async () => {
        createFilter('! Title: Remote Include Test\n@include empty.txt\n');
        fs.copyFileSync(
            path.join(__dirname, 'resources', 'filters', 'empty.txt'),
            path.join(filterDir, 'empty.txt'),
        );

        await build(filtersDir, null, null, null, {}, null, null);

        const filterContent = fs.readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
        const filterLines = filterContent.split(/\r?\n/);

        expect(filterLines).toContain('! Title: Remote Include Test');
        expect(filterLines.filter((line) => line !== '' && !line.startsWith('!'))).toEqual([]);
    });

    it('resolves an absolute remote !#include in a local @include body', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt"\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), `!#include ${remoteBaseUrl}/rules.txt\n`);

        await build(filtersDir, null, null, null, {}, null, null);

        const filterContent = fs.readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
        expect(filterContent.split(/\r?\n/)).toContain(REMOTE_RULE);
    });

    it('rejects a remote !#include in an @include body with /ignoreTrustLevel', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt" /ignoreTrustLevel\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), `!#include ${remoteBaseUrl}/rules.txt\n`);

        await expect(build(filtersDir, null, null, null, {}, null, null))
            .rejects
            .toThrow(/Trust level ignoring option is not supported for an @include with a remote !#include/);
    });

    it('rejects when a remote !#include from template.txt returns 404', async () => {
        createFilter(`! Title: Remote Include Test\n!#include ${remoteBaseUrl}${MISSING_INCLUDE_PATH}\n`);

        await expect(build(filtersDir, null, null, null, {}, null, null))
            .rejects
            .toThrow(new RegExp(`${MISSING_INCLUDE_PATH}.*\\b404\\b`, 's'));
    });

    it('rejects a cross-origin nested !#include from a remote template include', async () => {
        createFilter(`! Title: Remote Include Test\n!#include ${remoteBaseUrl}/nested.txt\n`);

        await expect(build(filtersDir, null, null, null, {}, null, null))
            .rejects
            .toThrow(/Include url is rejected with origin/);
    });

    it('fails loudly for a protocol-relative remote !#include', async () => {
        createFilter('! Title: Remote Include Test\n!#include //other.example/rules.txt\n');

        await expect(build(filtersDir, null, null, null, {}, null, null))
            .rejects
            .toThrow(/Error resolving remote include.*\/\/other\.example\/rules\.txt.*Invalid url/s);
    });

    it('does not leak remote !#include credentials in the error message', async () => {
        const includeUrl = `http://${USERNAME}:${CREDENTIAL_PASSWORD}@127.0.0.1:${remotePort}${MISSING_INCLUDE_PATH}`;
        createFilter(`! Title: Remote Include Test\n!#include ${includeUrl}\n`);

        const error = await build(filtersDir, null, null, null, {}, null, null)
            .then(() => null, (e) => e);

        expect(error).toBeInstanceOf(Error);
        expect(error.message).not.toContain(CREDENTIAL_PASSWORD);
        expect(error.message).toContain(MISSING_INCLUDE_PATH);
    });

    it('leaves a remote !#include inside a condition for the per-platform build', async () => {
        createConditionalFilter('/rules.txt');

        await build(filtersDir, null, null, null, {}, null, null);

        const filterContent = fs.readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
        expect(filterContent).toContain(`!#include ${remoteBaseUrl}/rules.txt`);
        expect(filterContent.split(/\r?\n/)).not.toContain(REMOTE_RULE);
    });

    it('resolves a conditional remote !#include in the per-platform build', async () => {
        createConditionalFilter('/rules.txt');
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard: true, adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(platformContent.split(/\r?\n/)).toContain(REMOTE_RULE);
    });

    it('does not fetch a conditional remote !#include for a platform without the condition', async () => {
        createConditionalFilter(MISSING_INCLUDE_PATH);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(platformContent).not.toContain(MISSING_INCLUDE_PATH);
    });

    it('resolves a conditional remote !#include in an @include body in filter-only and platform builds', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt"\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '  !#if adguard_ext_safari',
            `  !#include ${remoteBaseUrl}/rules.txt`,
            '  !#endif',
            '',
        ].join('\n'));

        await build(filtersDir, null, null, null, {}, null, null);

        const filterContent = fs.readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
        expect(filterContent.split(/\r?\n/)).toContain(REMOTE_RULE);
        expect(filterContent).not.toContain('!#include');
        expect(requestedPaths).toContain('/rules.txt');

        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));
        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(platformContent.split(/\r?\n/)).toContain(REMOTE_RULE);
    });

    it('resolves a conditional !#include in a remote @include body in filter-only mode', async () => {
        downloadFile.mockResolvedValue([
            '!#if adguard_ext_safari',
            `!#include ${remoteBaseUrl}/rules.txt`,
            '!#endif',
        ].join('\n'));
        createFilter(`! Title: Remote Include Test\n@include "${remoteBaseUrl}/conditional-parent.txt"\n`);

        await build(filtersDir, null, null, null, {}, null, null);

        const filterContent = fs.readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
        expect(filterContent.split(/\r?\n/)).toContain(REMOTE_RULE);
        expect(filterContent).not.toContain('!#include');
        expect(requestedPaths).toContain('/rules.txt');
    });

    it('does not fetch a conditional remote !#include in an @include body for an inactive platform', async () => {
        downloadFile.mockResolvedValue([
            '!#if adguard_ext_safari',
            `!#include ${remoteBaseUrl}${MISSING_INCLUDE_PATH}`,
            '!#endif',
        ].join('\n'));
        createFilter(`! Title: Remote Include Test\n@include "${remoteBaseUrl}/conditional-parent.txt"\n`);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(platformContent).not.toContain(MISSING_INCLUDE_PATH);
        expect(requestedPaths).not.toContain(MISSING_INCLUDE_PATH);
    });

    it('rejects a missing conditional remote !#include in an @include body for an active platform', async () => {
        downloadFile.mockResolvedValue([
            '!#if adguard_ext_safari',
            `!#include ${remoteBaseUrl}${MISSING_INCLUDE_PATH}`,
            '!#endif',
        ].join('\n'));
        createFilter(`! Title: Remote Include Test\n@include "${remoteBaseUrl}/conditional-parent.txt"\n`, {
            filterId: 90,
        });
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await expect(build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard: true, adguard_ext_safari: true }),
            null,
            null,
        ))
            .rejects
            .toThrow(new RegExp(`${MISSING_INCLUDE_PATH}.*\\b404\\b`, 's'));
    });

    it('resolves a conditional relative !#include in a remote @include body', async () => {
        downloadFile.mockResolvedValue([
            '!#if adguard_ext_safari',
            '!#include rules.txt',
            '!#endif',
        ].join('\n'));
        createFilter(`! Title: Remote Include Test\n@include "${remoteBaseUrl}/relative-parent.txt"\n`);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(platformContent.split(/\r?\n/)).toContain(REMOTE_RULE);
        expect(requestedPaths).toContain('/rules.txt');
    });

    it('does not fetch a conditional local !#include in a local @include body', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt"\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include missing.txt',
            '!#endif',
            '',
        ].join('\n'));
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard: true }),
            null,
            null,
        );

        const filterContent = fs.readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
        expect(filterContent).toContain('!#include missing.txt');

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(platformContent).not.toContain('missing.txt');
    });

    it('rejects a missing conditional local !#include in a local @include body', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt"\n', { filterId: 91 });
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include missing.txt',
            '!#endif',
            '',
        ].join('\n'));
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await expect(build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard: true, adguard_ext_safari: true }),
            null,
            null,
        ))
            .rejects
            .toThrow(/missing\.txt/);
    });

    it('resolves a conditional local !#include from a nested @include body directory', async () => {
        createFilter('! Title: Remote Include Test\n@include "sub/body.txt"\n');
        fs.mkdirSync(path.join(filterDir, 'sub'));
        fs.writeFileSync(path.join(filterDir, 'sub', 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'sub', 'nested.txt'), REMOTE_RULE);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(platformContent.split(/\r?\n/)).toContain(REMOTE_RULE);
    });

    it('rejects an indented remote !#include in an @include body with /ignoreTrustLevel', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt" /ignoreTrustLevel\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), `  !#include ${remoteBaseUrl}/rules.txt\n`);

        await expect(build(filtersDir, null, null, null, {}, null, null))
            .rejects
            .toThrow(/Trust level ignoring option is not supported for an @include with a remote !#include/);
    });

    it('converts and excludes rules from a deferred remote !#include', async () => {
        createConditionalFilter('/processed.txt');
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        const platformLines = platformContent.split(/\r?\n/);

        expect(platformLines).toContain(CONVERTED_HTML_RULE);
        expect(platformLines).not.toContain(UBO_HTML_RULE);
        expect(platformLines).not.toContain(SCRIPTLET_RULE);
        expect(platformLines).not.toContain(UBO_SCRIPTLET_RULE);
        expect(platformLines).not.toContain(CSS_INJECTION_RULE);
    });

    it('validates rules from a deferred remote !#include', async () => {
        createConditionalFilter('/invalid.txt', { trustLevel: 'full' });
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        const platformLines = platformContent.split(/\r?\n/);

        expect(platformLines).not.toContain(INVALID_CONVERSION_RULE);
        expect(platformLines).not.toContain(INVALID_SELECTOR_RULE);
    });

    it('applies the filter exclude.txt to rules from a deferred remote !#include', async () => {
        createConditionalFilter('/rules.txt', { filterId: 2 });
        fs.writeFileSync(path.join(filterDir, 'exclude.txt'), REMOTE_RULE);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));
        const reportPath = path.join(filtersDir, 'report.txt');

        await build(
            filtersDir,
            null,
            reportPath,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '2.txt'), 'utf8');
        expect(platformContent.split(/\r?\n/)).not.toContain(REMOTE_RULE);

        const diffContent = fs.readFileSync(path.join(filterDir, 'diff.txt'), 'utf8');
        expect(diffContent).toContain(`${REMOTE_RULE} is excluded by "${REMOTE_RULE}" in exclude.txt`);
        expect(diffContent.split(/\r?\n/)).toContain(REMOTE_RULE);

        const reportContent = fs.readFileSync(reportPath, 'utf8');
        const reportEntry = reportContent.substring(reportContent.indexOf('Filter ID: 2'));
        expect(reportEntry).toContain('Excluded rules: 2');
        expect(reportEntry).toContain('All rules are valid.');
    });

    it('reports invalid rules from a deferred remote !#include', async () => {
        createConditionalFilter('/invalid.txt', { trustLevel: 'full', filterId: 3 });
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));
        const reportPath = path.join(filtersDir, 'report.txt');

        await build(
            filtersDir,
            null,
            reportPath,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const diffContent = fs.readFileSync(path.join(filterDir, 'diff.txt'), 'utf8');
        expect(diffContent).toContain(INVALID_CONVERSION_RULE);
        expect(diffContent).toContain(INVALID_SELECTOR_RULE);

        const reportContent = fs.readFileSync(reportPath, 'utf8');
        const reportEntry = reportContent.substring(reportContent.indexOf('Filter ID: 3'));
        expect(reportEntry).toContain('INVALID RULES:');
        expect(reportEntry).toContain(INVALID_CONVERSION_RULE);
        expect(reportEntry).toContain(INVALID_SELECTOR_RULE);
        expect(reportEntry).not.toContain('All rules are valid.');
    });

    it('handles a large deferred remote !#include', async () => {
        // Above the V8 limit for spread arguments (about 125k): passing the
        // fragment to `push()` as separate arguments would throw a RangeError.
        const LARGE_FRAGMENT_SIZE = 130000;
        rulesResponse = Array.from(
            { length: LARGE_FRAGMENT_SIZE },
            (_, index) => `! comment ${index}`,
        ).join('\n');
        createConditionalFilter('/rules.txt');
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(platformContent).toContain(`! comment ${LARGE_FRAGMENT_SIZE - 1}`);
    }, 30000);

    it('bumps the revision when a deferred remote !#include changes', async () => {
        createConditionalFilter('/rules.txt');
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));
        const platformsConfig = makePlatformsConfig({ adguard_ext_safari: true });
        const revisionPath = path.join(filterDir, 'revision.json');

        await build(filtersDir, null, null, platformsDir, platformsConfig, null, null);

        const firstRevision = JSON.parse(fs.readFileSync(revisionPath, 'utf8'));

        await build(filtersDir, null, null, platformsDir, platformsConfig, null, null);

        const unchangedRevision = JSON.parse(fs.readFileSync(revisionPath, 'utf8'));

        expect(unchangedRevision.version).toBe(firstRevision.version);
        expect(unchangedRevision.hash).toBe(firstRevision.hash);

        rulesResponse = CHANGED_REMOTE_RULE;

        await build(filtersDir, null, null, platformsDir, platformsConfig, null, null);

        const secondRevision = JSON.parse(fs.readFileSync(revisionPath, 'utf8'));
        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');

        expect(secondRevision.version).not.toBe(firstRevision.version);
        expect(secondRevision.hash).not.toBe(firstRevision.hash);
        expect(secondRevision.timeUpdated).toBeGreaterThanOrEqual(firstRevision.timeUpdated);
        expect(platformContent.split(/\r?\n/)).toContain(CHANGED_REMOTE_RULE);
        expect(platformContent.split(/\r?\n/)).not.toContain(REMOTE_RULE);
    });

    it('applies /ignoreTrustLevel to rules from a deferred conditional !#include', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt" /ignoreTrustLevel\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), SCRIPTLET_RULE);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(platformContent.split(/\r?\n/)).toContain(SCRIPTLET_RULE);
    });

    it('applies /exclude to rules from a deferred conditional !#include', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt" /exclude="nested-exclude.txt"\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), REMOTE_RULE);
        fs.writeFileSync(path.join(filterDir, 'nested-exclude.txt'), REMOTE_RULE);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(platformContent.split(/\r?\n/)).not.toContain(REMOTE_RULE);
    });

    it('rejects a conditional cross-origin absolute !#include in a remote @include body', async () => {
        downloadFile.mockResolvedValue([
            '!#if adguard_ext_safari',
            '!#include http://other.example/rules.txt',
            '!#endif',
        ].join('\n'));
        createFilter(`! Title: Remote Include Test\n@include "${remoteBaseUrl}/parent.txt"\n`, { filterId: 92 });
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await expect(build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        ))
            .rejects
            .toThrow(/Include url is rejected with origin/);
    });

    it('resolves a conditional local !#include in an @include body outside the filter directory', async () => {
        createFilter('! Title: Remote Include Test\n@include "../common/body.txt"\n');
        const commonDir = path.join(filtersDir, 'common');
        fs.mkdirSync(commonDir);
        fs.writeFileSync(path.join(commonDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include shared.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(commonDir, 'shared.txt'), REMOTE_RULE);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(platformContent.split(/\r?\n/)).toContain(REMOTE_RULE);
    });

    it('does not write @include URL credentials into filter.txt for a deferred !#include', async () => {
        downloadFile.mockResolvedValue([
            '!#if adguard_ext_safari',
            '!#include rules.txt',
            '!#endif',
        ].join('\n'));
        const credentialParent = `http://${USERNAME}:${PASSWORD}@127.0.0.1:${remotePort}/parent.txt`;
        createFilter(`! Title: Remote Include Test\n@include "${credentialParent}"\n`);

        await build(filtersDir, null, null, null, {}, null, null);

        const filterContent = fs.readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
        expect(filterContent).not.toContain(PASSWORD);
        expect(filterContent).not.toContain('!#include');
        expect(requestedPaths).toContain('/rules.txt');
    });

    it('rejects a conditional scheme-less userinfo !#include in a remote @include body', async () => {
        downloadFile.mockResolvedValue([
            '!#if adguard_ext_safari',
            '!#include /user:pass@example.org/x.txt',
            '!#endif',
        ].join('\n'));
        createFilter(`! Title: Remote Include Test\n@include "${remoteBaseUrl}/parent.txt"\n`, { filterId: 93 });

        await expect(build(filtersDir, null, null, null, {}, null, null))
            .rejects
            .toThrow(/scheme-less target cannot contain userinfo/);
    });

    it('still resolves a conditional !#include in a second-level nested file at compile time', async () => {
        // Pre-existing limitation: the deferral covers directives directly in
        // the @include body, not directives inside a nested included file.
        createFilter('! Title: Remote Include Test\n@include "body.txt"\n', { filterId: 94 });
        fs.writeFileSync(path.join(filterDir, 'body.txt'), '!#include nested.txt\n');
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), [
            '!#if adguard_ext_safari',
            '!#include missing.txt',
            '!#endif',
        ].join('\n'));

        await expect(build(filtersDir, null, null, null, {}, null, null))
            .rejects
            .toThrow(/missing\.txt/);
    });

    it('validates deferred include marker option entries', () => {
        const validMetadata = {
            origin: '.',
            remoteOrigin: false,
            options: [{ name: 'addModifiers', value: 'script' }],
        };

        expect(parseDeferredIncludeMarker(createDeferredIncludeMarker(validMetadata)))
            .toEqual(validMetadata);
        expect(parseDeferredIncludeMarker(
            '! [FiltersCompilerDeferredInclude] {"origin":".","remoteOrigin":false,"options":[null]}',
        )).toBeNull();
        expect(parseDeferredIncludeMarker(
            '! [FiltersCompilerDeferredInclude] {"origin":".","remoteOrigin":false,'
            + '"options":[{"name":1,"value":true}]}',
        )).toBeNull();
        expect(parseDeferredIncludeMarker(
            '! [FiltersCompilerDeferredInclude] {"origin":".","remoteOrigin":false,'
            + '"options":[{"name":"exclude","value":{}}]}',
        )).toBeNull();
        expect(parseDeferredIncludeMarker(
            '! [FiltersCompilerDeferredInclude] {"origin":1,"remoteOrigin":false,"options":[]}',
        )).toBeNull();
        expect(parseDeferredIncludeMarker(
            '! [FiltersCompilerDeferredInclude] {"origin":".","remoteOrigin":"no","options":[]}',
        )).toBeNull();
        expect(parseDeferredIncludeMarker(
            '! [FiltersCompilerDeferredInclude] {"origin":".","remoteOrigin":false,"options":[],"previousLine":1}',
        )).toBeNull();
        expect(parseDeferredIncludeMarker('! [FiltersCompilerDeferredInclude] not-json')).toBeNull();
        expect(parseDeferredIncludeMarker('! ordinary comment')).toBeNull();
    });

    it('strips a forged deferred marker from template.txt', async () => {
        createFilter([
            '! Title: Remote Include Test',
            '! [FiltersCompilerDeferredInclude] {"origin":"https://other.example",'
            + '"remoteOrigin":true,"options":[{"name":"ignoreTrustLevel","value":true}]}',
            '!#if adguard_ext_safari',
            `!#include ${remoteBaseUrl}/processed.txt`,
            '!#endif',
        ].join('\n'));

        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));
        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const filterContent = fs.readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        const platformLines = platformContent.split(/\r?\n/);

        expect(filterContent).not.toContain('FiltersCompilerDeferredInclude');
        expect(platformContent).not.toContain('FiltersCompilerDeferredInclude');
        expect(platformLines).not.toContain(SCRIPTLET_RULE);
        expect(platformLines).not.toContain(UBO_SCRIPTLET_RULE);
    });

    it('strips forged deferred markers from included bodies and resolved content', async () => {
        const forgedMarker = '! [FiltersCompilerDeferredInclude] {"origin":".","remoteOrigin":false,'
            + '"options":[{"name":"ignoreTrustLevel","value":true}]}';
        createFilter([
            '! Title: Remote Include Test',
            '@include "body.txt"',
            '!#if adguard_ext_safari',
            `!#include ${remoteBaseUrl}/processed.txt`,
            '!#endif',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), `${forgedMarker}\n`);
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#include nested.txt',
            forgedMarker,
            '',
        ].join('\n'));
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const filterContent = fs.readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        const platformLines = platformContent.split(/\r?\n/);

        expect(filterContent).not.toContain('FiltersCompilerDeferredInclude');
        expect(platformContent).not.toContain('FiltersCompilerDeferredInclude');
        expect(platformLines).not.toContain(SCRIPTLET_RULE);
        expect(platformLines).not.toContain(UBO_SCRIPTLET_RULE);
    });

    it('does not write credentials of a conditional remote !#include in a local body', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt"\n');
        const credentialUrl = `http://${USERNAME}:${PASSWORD}@127.0.0.1:${remotePort}/rules.txt`;
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            `!#include ${credentialUrl}`,
            '!#endif',
            '',
        ].join('\n'));

        await build(filtersDir, null, null, null, {}, null, null);

        const filterContent = fs.readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
        expect(filterContent).not.toContain(PASSWORD);
        expect(filterContent).not.toContain('!#include');
        expect(filterContent.split(/\r?\n/)).toContain(REMOTE_RULE);
        expect(requestedPaths).toContain('/rules.txt');
    });

    it('preserves deferred metadata when exclude.txt matches the body origin', async () => {
        downloadFile.mockResolvedValue([
            '!#if adguard_ext_safari',
            '!#include http://other.example/rules.txt',
            '!#endif',
        ].join('\n'));
        createFilter(`! Title: Remote Include Test\n@include "${remoteBaseUrl}/parent.txt"\n`, { filterId: 95 });
        fs.writeFileSync(path.join(filterDir, 'exclude.txt'), remoteBaseUrl);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await expect(build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        ))
            .rejects
            .toThrow(/Include url is rejected with origin/);
    });

    it('preserves deferred metadata through trust-level exclusions', async () => {
        createFilter('! Title: Remote Include Test\n@include "body#%#/body.txt"\n');
        const bodyDir = path.join(filterDir, 'body#%#');
        fs.mkdirSync(bodyDir);
        fs.writeFileSync(path.join(bodyDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(bodyDir, 'nested.txt'), REMOTE_RULE);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(platformContent.split(/\r?\n/)).toContain(REMOTE_RULE);
    });

    it('keeps deferral for a local body with an @ in a filename', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt"\n');
        fs.writeFileSync(path.join(filterDir, 'rules@2.txt'), REMOTE_RULE);
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#include rules@2.txt',
            '!#if adguard_ext_safari',
            '!#include missing.txt',
            '!#endif',
            '',
        ].join('\n'));
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(platformContent.split(/\r?\n/)).toContain(REMOTE_RULE);
        expect(platformContent).not.toContain('missing.txt');
    });

    it.each([
        {
            option: '/stripComments',
            nested: '! comment\n||example.com^',
            present: ['||example.com^'],
            absent: ['! comment'],
        },
        {
            option: '/notOptimized',
            nested: '||example.com^',
            present: ['!+ NOT_OPTIMIZED', '||example.com^'],
            absent: [],
        },
        {
            option: '/addModifiers="script"',
            nested: '||example.com^',
            present: ['||example.com^$script'],
            absent: ['||example.com^'],
        },
        {
            option: '/optimizeDomainBlockingRules',
            nested: '||example.com^\n||sub.example.com^',
            present: ['||example.com^'],
            absent: ['||sub.example.com^'],
        },
    ])('applies $option to rules from a deferred conditional !#include', async ({
        option,
        nested,
        present,
        absent,
    }) => {
        createFilter(`! Title: Remote Include Test\n@include "body.txt" ${option}\n`);
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), nested);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformLines = fs.readFileSync(
            path.join(platformsDir, 'test', 'filters', '1.txt'),
            'utf8',
        ).split(/\r?\n/);

        present.forEach((line) => expect(platformLines).toContain(line));
        absent.forEach((line) => expect(platformLines).not.toContain(line));
    });

    it('applies separate origins and options to two deferred includes in one filter', async () => {
        createFilter([
            '! Title: Remote Include Test',
            '@include "first/body.txt" /addModifiers="script"',
            '@include "second/body.txt" /addModifiers="important"',
            '',
        ].join('\n'));

        [
            { dir: 'first', rule: '||first.example^', modifier: 'script' },
            { dir: 'second', rule: '||second.example^', modifier: 'important' },
        ].forEach(({ dir, rule }) => {
            const bodyDir = path.join(filterDir, dir);
            fs.mkdirSync(bodyDir);
            fs.writeFileSync(path.join(bodyDir, 'body.txt'), [
                '!#if adguard_ext_safari',
                '!#include nested.txt',
                '!#endif',
                '',
            ].join('\n'));
            fs.writeFileSync(path.join(bodyDir, 'nested.txt'), rule);
        });
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformLines = fs.readFileSync(
            path.join(platformsDir, 'test', 'filters', '1.txt'),
            'utf8',
        ).split(/\r?\n/);

        expect(platformLines).toContain('||first.example^$script');
        expect(platformLines).toContain('||second.example^$important');
    });

    it.each([
        {
            label: 'local',
            template: '! Title: Remote Include Test\n@include "body.txt"\n',
        },
        {
            label: 'remote',
            template: null,
        },
    ])('rejects a leading-whitespace password target in a $label @include body', async ({ label, template }) => {
        const password = 'whitespace-secret';
        const directive = `!#include user: ${password}@example.org/rules.txt`;
        const body = [
            '!#if adguard_ext_safari',
            directive,
            '!#endif',
            '',
        ].join('\n');

        if (label === 'local') {
            createFilter(template);
            fs.writeFileSync(path.join(filterDir, 'body.txt'), body);
        } else {
            downloadFile.mockResolvedValue(body);
            createFilter(`! Title: Remote Include Test\n@include "${remoteBaseUrl}/parent.txt"\n`);
        }

        const error = await build(filtersDir, null, null, null, {}, null, null)
            .then(() => null, (e) => e);
        const filterPath = path.join(filterDir, 'filter.txt');
        const filterContent = fs.existsSync(filterPath) ? fs.readFileSync(filterPath, 'utf8') : '';

        expect(error).toBeInstanceOf(Error);
        expect(error.message).toContain('scheme-less target cannot contain userinfo');
        expect(error.message).not.toContain(password);
        expect(filterContent).not.toContain(password);
    });

    it('applies version workarounds to rules from a deferred conditional !#include', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt"\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), [
            '! Version: 11.9090.19.19',
            '[Adblock Plus 2.0]',
            '||example.com^',
            '',
        ].join('\n'));
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformLines = fs.readFileSync(
            path.join(platformsDir, 'test', 'filters', '1.txt'),
            'utf8',
        ).split(/\r?\n/);

        expect(platformLines).toContain('! OriginalVersion: 11.9090.19.19');
        expect(platformLines).not.toContain('! Version: 11.9090.19.19');
        expect(platformLines).not.toContain('[Adblock Plus 2.0]');
        expect(platformLines).toContain('||example.com^');
    });

    it('keeps a deferred directive when /exclude matches its target', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt" /exclude="nested-exclude.txt"\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), REMOTE_RULE);
        fs.writeFileSync(path.join(filterDir, 'nested-exclude.txt'), 'nested.txt');
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(platformContent.split(/\r?\n/)).toContain(REMOTE_RULE);
    });

    it('optimizes the parent body and a deferred include together', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt" /optimizeDomainBlockingRules\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '||example.com^',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), '||sub.example.com^');
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformLines = fs.readFileSync(
            path.join(platformsDir, 'test', 'filters', '1.txt'),
            'utf8',
        ).split(/\r?\n/);

        expect(platformLines).toContain('||example.com^');
        expect(platformLines).not.toContain('||sub.example.com^');
    });

    it('preserves a deferred marker whose origin contains Diff-Path:', async () => {
        downloadFile.mockResolvedValue([
            '!#if adguard_ext_safari',
            '!#include rules.txt',
            '!#endif',
            '',
        ].join('\n'));
        createFilter(`! Title: Remote Include Test\n@include "${remoteBaseUrl}/Diff-Path:/parent.txt"\n`);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const filterContent = fs.readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');

        expect(filterContent).toContain('Diff-Path:');
        expect(platformContent.split(/\r?\n/)).toContain(REMOTE_RULE);
        expect(requestedPaths).toContain('/Diff-Path:/rules.txt');
    });

    it('ignores trust level when /ignoreTrustLevel follows /optimizeDomainBlockingRules', async () => {
        createFilter(
            '! Title: Remote Include Test\n'
            + '@include "body.txt" /optimizeDomainBlockingRules /ignoreTrustLevel\n',
        );
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), SCRIPTLET_RULE);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformLines = fs.readFileSync(
            path.join(platformsDir, 'test', 'filters', '1.txt'),
            'utf8',
        ).split(/\r?\n/);

        expect(platformLines).toContain(SCRIPTLET_RULE);
    });

    it.each([
        { options: '/optimizeDomainBlockingRules /addModifiers="replace=x"' },
        { options: '/addModifiers="replace=x" /optimizeDomainBlockingRules' },
    ])('applies trust-level exclusions after group options: $options', async ({ options }) => {
        createFilter(`! Title: Remote Include Test\n@include "body.txt" ${options}\n`);
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '||example.com^',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), '||nested.example^');
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');

        expect(platformContent).not.toContain('$replace=x');
    });

    it.each([
        { options: '/optimizeDomainBlockingRules /exclude="ex.txt"' },
        { options: '/exclude="ex.txt" /optimizeDomainBlockingRules' },
    ])('applies group /exclude to raw rules: $options', async ({ options }) => {
        createFilter(`! Title: Remote Include Test\n@include "body.txt" ${options}\n`);
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            UBO_HTML_RULE,
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), '||nested.example^');
        fs.writeFileSync(path.join(filterDir, 'ex.txt'), '##^script');
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformLines = fs.readFileSync(
            path.join(platformsDir, 'test', 'filters', '1.txt'),
            'utf8',
        ).split(/\r?\n/);

        expect(platformLines).not.toContain(UBO_HTML_RULE);
        expect(platformLines).not.toContain(CONVERTED_HTML_RULE);
    });

    it('strips host-comment marker forgery before /addModifiers', async () => {
        createFilter(
            '! Title: Remote Include Test\n'
            + '@include "body.txt" /addModifiers="script" /optimizeDomainBlockingRules /exclude="ex.txt"\n',
        );
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '# [FiltersCompilerDeferredIncludeGroup] {"end":true,"options":[]}',
            '||forged.example^',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), '||nested.example^');
        fs.writeFileSync(path.join(filterDir, 'ex.txt'), 'forged.example');
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformContent = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        const platformLines = platformContent.split(/\r?\n/);

        expect(platformContent).not.toContain('FiltersCompilerDeferredInclude');
        expect(platformLines).not.toContain('||forged.example^$script');
        expect(platformLines).toContain('||nested.example^$script');
    });

    it('bumps the revision when a deferred /exclude file changes', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt" /exclude="ex.txt"\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), REMOTE_RULE);
        fs.writeFileSync(path.join(filterDir, 'ex.txt'), REMOTE_RULE);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));
        const platformsConfig = makePlatformsConfig({ adguard_ext_safari: true });
        const revisionPath = path.join(filterDir, 'revision.json');

        await build(filtersDir, null, null, platformsDir, platformsConfig, null, null);

        const firstRevision = JSON.parse(fs.readFileSync(revisionPath, 'utf8'));
        const firstPlatform = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');
        expect(firstPlatform.split(/\r?\n/)).not.toContain(REMOTE_RULE);

        fs.writeFileSync(path.join(filterDir, 'ex.txt'), '');

        await build(filtersDir, null, null, platformsDir, platformsConfig, null, null);

        const secondRevision = JSON.parse(fs.readFileSync(revisionPath, 'utf8'));
        const secondPlatform = fs.readFileSync(path.join(platformsDir, 'test', 'filters', '1.txt'), 'utf8');

        expect(secondRevision.version).not.toBe(firstRevision.version);
        expect(secondRevision.hash).not.toBe(firstRevision.hash);
        expect(secondPlatform.split(/\r?\n/)).toContain(REMOTE_RULE);
    });

    it('writes complete filter-only output for grouped deferred includes', async () => {
        createFilter(
            '! Title: Remote Include Test\n'
            + '@include "body.txt" /optimizeDomainBlockingRules /addModifiers="script"\n',
        );
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '||example.com^',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), '||sub.example.com^');

        await build(filtersDir, null, null, null, {}, null, null);

        const filterContent = fs.readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
        const filterLines = filterContent.split(/\r?\n/);

        expect(filterContent).not.toContain('FiltersCompilerDeferredInclude');
        expect(filterContent).not.toContain('!#include');
        expect(filterLines).toContain('||example.com^$script');
        expect(filterLines).not.toContain('||sub.example.com^$script');
    });

    it('writes complete filter-only output for deferred conditional includes', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt"\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), REMOTE_RULE);

        await build(filtersDir, null, null, null, {}, null, null);

        const filterContent = fs.readFileSync(path.join(filterDir, 'filter.txt'), 'utf8');
        const filterLines = filterContent.split(/\r?\n/);

        expect(filterContent).not.toContain('FiltersCompilerDeferredInclude');
        expect(filterContent).not.toContain('!#include');
        expect(filterLines).toContain(REMOTE_RULE);
    });

    it('honors NOT_CONVERT before a deferred conditional !#include', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt"\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!+ NOT_CONVERT',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), UBO_HTML_RULE);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformLines = fs.readFileSync(
            path.join(platformsDir, 'test', 'filters', '1.txt'),
            'utf8',
        ).split(/\r?\n/);

        expect(platformLines).toContain(UBO_HTML_RULE);
        expect(platformLines).not.toContain(CONVERTED_HTML_RULE);
    });

    it('honors NOT_VALIDATE before a deferred conditional !#include', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt"\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!+ NOT_VALIDATE',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), INVALID_SELECTOR_RULE);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformLines = fs.readFileSync(
            path.join(platformsDir, 'test', 'filters', '1.txt'),
            'utf8',
        ).split(/\r?\n/);

        expect(platformLines).toContain(INVALID_SELECTOR_RULE);
    });

    it('does not apply a hint before @include to a deferred included rule', async () => {
        createFilter('! Title: Remote Include Test\n!+ NOT_CONVERT\n@include "body.txt"\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), UBO_HTML_RULE);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformLines = fs.readFileSync(
            path.join(platformsDir, 'test', 'filters', '1.txt'),
            'utf8',
        ).split(/\r?\n/);

        expect(platformLines).toContain(CONVERTED_HTML_RULE);
        expect(platformLines).not.toContain(UBO_HTML_RULE);
    });

    it('does not apply a hint before !#if to a deferred included rule', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt"\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!+ NOT_CONVERT',
            '!#if adguard_ext_safari',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), UBO_HTML_RULE);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformLines = fs.readFileSync(
            path.join(platformsDir, 'test', 'filters', '1.txt'),
            'utf8',
        ).split(/\r?\n/);

        expect(platformLines).toContain(CONVERTED_HTML_RULE);
        expect(platformLines).not.toContain(UBO_HTML_RULE);
    });

    it('keeps the body hint when /notOptimized applies to a deferred include', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt" /notOptimized\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!+ NOT_CONVERT',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), UBO_HTML_RULE);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformLines = fs.readFileSync(
            path.join(platformsDir, 'test', 'filters', '1.txt'),
            'utf8',
        ).split(/\r?\n/);

        expect(platformLines).toContain(UBO_HTML_RULE);
        expect(platformLines).not.toContain(CONVERTED_HTML_RULE);
    });

    it('excludes a canonical rule form from a deferred NOT_CONVERT include', async () => {
        createFilter('! Title: Remote Include Test\n@include "body.txt"\n');
        fs.writeFileSync(path.join(filterDir, 'body.txt'), [
            '!#if adguard_ext_safari',
            '!+ NOT_CONVERT',
            '!#include nested.txt',
            '!#endif',
            '',
        ].join('\n'));
        fs.writeFileSync(path.join(filterDir, 'nested.txt'), UBO_HTML_RULE);
        fs.writeFileSync(path.join(filterDir, 'exclude.txt'), CONVERTED_HTML_RULE);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard_ext_safari: true }),
            null,
            null,
        );

        const platformLines = fs.readFileSync(
            path.join(platformsDir, 'test', 'filters', '1.txt'),
            'utf8',
        ).split(/\r?\n/);

        expect(platformLines).not.toContain(UBO_HTML_RULE);
        expect(platformLines).not.toContain(CONVERTED_HTML_RULE);
    });

    it('rejects a failing conditional remote !#include for a platform with the condition', async () => {
        createConditionalFilter(MISSING_INCLUDE_PATH);
        platformsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-includes-platforms-'));

        await expect(build(
            filtersDir,
            null,
            null,
            platformsDir,
            makePlatformsConfig({ adguard: true, adguard_ext_safari: true }),
            null,
            null,
        ))
            .rejects
            .toThrow(new RegExp(`${MISSING_INCLUDE_PATH}.*\\b404\\b`, 's'));
    });
});
