import {
    describe,
    it,
    expect,
    vi,
    beforeAll,
    beforeEach,
} from 'vitest';

import { downloadFile, RETRY_NUM } from '../src/main/utils/webutils';

vi.mock('../src/main/utils/log');

const { execFileSync } = vi.hoisted(() => ({
    execFileSync: vi.fn(),
}));

// webutils.ts resolves `child_process` via `createRequire(import.meta.url)`,
// which bypasses Vite's static import graph, so `vi.mock('child_process', ...)`
// alone would never intercept it. Stubbing `createRequire` itself is what
// actually reaches the call site.
vi.mock('module', async (importOriginal) => {
    const actual = await importOriginal<typeof import('module')>();
    return {
        ...actual,
        createRequire: () => (id: string) => {
            if (id === 'child_process') {
                return { execFileSync };
            }
            return actual.createRequire(import.meta.url)(id);
        },
    };
});

describe('downloadFile', () => {
    const EXPECT_CONTENT = 'raw content';
    let result: string;

    beforeAll(async () => {
        execFileSync
            .mockImplementationOnce(() => {
                throw new Error('curl failed');
            })
            .mockImplementationOnce(() => EXPECT_CONTENT);

        result = await downloadFile('https://filters.adtidy.org/extension/chromium/filter.txt');
    });

    it('should have been called twice', async () => {
        expect(result).toBe(EXPECT_CONTENT);
        expect(execFileSync).toHaveBeenCalledTimes(2);
    });

    it('first call should not have --retry', async () => {
        const [command, args] = execFileSync.mock.calls[0];
        expect(command).toBe('curl');
        expect(args).not.toContain('--retry');
    });

    it('second call should have --retry 5', async () => {
        const [command, args] = execFileSync.mock.calls[1];
        expect(command).toBe('curl');
        expect(args).toContain('--retry');
        expect(args).toContain(String(RETRY_NUM));
    });
});

describe('downloadFile transport', () => {
    const USERNAME = 'adg-user';
    // Distinctive enough that an option cannot contain it by accident, unlike a
    // word such as `pass`.
    const PASSWORD = 'adg-s3cr3t-9f4c';
    const URL_WITH_CREDENTIALS = `https://${USERNAME}:${PASSWORD}@example.org/filter.txt`;
    const CONTENT = 'raw content';

    beforeEach(() => {
        execFileSync.mockReset();
    });

    /**
     * Returns the value after `-K` in the arguments of a curl call.
     *
     * @param args Arguments of the curl call.
     *
     * @returns Value after `-K`.
     */
    const getConfigSource = (args: string[]): string => {
        const optionIndex = args.indexOf('-K');
        expect(optionIndex).toBeGreaterThan(-1);

        return args[optionIndex + 1];
    };

    /**
     * Returns the curl config from the options of a curl call.
     *
     * @param options Options of the curl call.
     *
     * @returns Content of the curl config.
     */
    const getConfig = (options: { input?: string }): string => {
        expect(options.input).toEqual(expect.any(String));

        return options.input as string;
    };

    it('keeps the URL and the password out of the curl arguments', async () => {
        execFileSync.mockImplementationOnce(() => CONTENT);

        await expect(downloadFile(URL_WITH_CREDENTIALS)).resolves.toBe(CONTENT);

        const [command, args] = execFileSync.mock.calls[0];
        const serializedArgs = JSON.stringify(args);

        expect(command).toBe('curl');
        expect(serializedArgs).not.toContain(URL_WITH_CREDENTIALS);
        expect(serializedArgs).not.toContain(PASSWORD);
        expect(serializedArgs).not.toContain(USERNAME);
    });

    it('passes the URL to curl through standard input', async () => {
        execFileSync.mockImplementationOnce(() => CONTENT);

        await downloadFile(URL_WITH_CREDENTIALS);

        const [, args, options] = execFileSync.mock.calls[0];

        // `-K -` makes curl read the config from standard input, so the URL
        // reaches neither a file nor the process argument list.
        expect(getConfigSource(args)).toBe('-');
        expect(getConfig(options)).toBe(`url = "${URL_WITH_CREDENTIALS}"\n`);
    });

    it('escapes characters that are special in a curl config file', async () => {
        const rawUrl = 'https://adg-user:p"a\\ss word@example.org/fi\nlter.txt';

        execFileSync.mockImplementationOnce(() => CONTENT);

        await downloadFile(rawUrl);

        const config = getConfig(execFileSync.mock.calls[0][2]);

        // The backslash must be escaped before the double quote. Otherwise the
        // quote escape would produce a real closing quote and the rest of the
        // URL would become a second config line.
        expect(config).toBe('url = "https://adg-user:p\\"a\\\\ss word@example.org/fi\\nlter.txt"\n');
        expect(config.split('\n')).toHaveLength(2);
    });

    it('names the sanitized download URL in the final error', async () => {
        // The curl error can echo the URL, and an older transport put it into
        // the command line. Neither the wrapper message, the stack, nor the
        // cause may keep the password.
        execFileSync.mockImplementation(() => {
            throw new Error(`Command failed: curl ${URL_WITH_CREDENTIALS}`);
        });

        const error = await downloadFile(URL_WITH_CREDENTIALS).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(Error);
        const downloadError = error as Error;
        expect(downloadError.message).toBe(
            'Cannot download https://example.org/filter.txt: Command failed: curl https://example.org/filter.txt',
        );
        expect(downloadError.cause).toBeInstanceOf(Error);
        expect(downloadError.message).not.toContain(USERNAME);
        expect(downloadError.message).not.toContain(PASSWORD);
        expect(String(downloadError.stack)).not.toContain(USERNAME);
        expect(String(downloadError.stack)).not.toContain(PASSWORD);

        const cause = downloadError.cause as Error;
        expect(cause.message).not.toContain(USERNAME);
        expect(cause.message).not.toContain(PASSWORD);
        expect(String(cause.stack)).not.toContain(USERNAME);
        expect(String(cause.stack)).not.toContain(PASSWORD);
        expect(execFileSync).toHaveBeenCalledTimes(2);
    });

    it('redacts leading-whitespace credentials from a known scheme-less URL', async () => {
        const rawUrl = 'user: pa ss@example.org/f.txt';
        execFileSync.mockImplementation(() => {
            throw new Error(`Command failed: ${rawUrl}`);
        });

        const error = await downloadFile(rawUrl).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe(
            'Cannot download example.org/f.txt: Command failed: example.org/f.txt',
        );
    });

    it('keeps a colon and at sign in an absolute URL path', async () => {
        const rawUrl = 'https://example.org/2024:12@v/f.txt';
        execFileSync.mockImplementation(() => {
            throw new Error(`Command failed: ${rawUrl}`);
        });

        const error = await downloadFile(rawUrl).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe(`Cannot download ${rawUrl}: Command failed: ${rawUrl}`);
    });

    it('keeps a colon and at sign in a scheme-without-slash URL path', async () => {
        const rawUrl = 'https:example.org/2024:12@v/f.txt';
        execFileSync.mockImplementation(() => {
            throw new Error(`Command failed: curl ${rawUrl}`);
        });

        const error = await downloadFile(rawUrl).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe(
            `Cannot download ${rawUrl}: Command failed: curl ${rawUrl}`,
        );
    });

    it('removes credentials from a scheme-without-slash URL and keeps the path data', async () => {
        const rawUrl = `https:${USERNAME}:${PASSWORD}@example.org/2024:12@v/f.txt`;
        const sanitizedUrl = 'https:example.org/2024:12@v/f.txt';
        execFileSync.mockImplementation(() => {
            throw new Error(`Command failed: curl ${rawUrl}`);
        });

        const error = await downloadFile(rawUrl).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe(
            `Cannot download ${sanitizedUrl}: Command failed: curl ${sanitizedUrl}`,
        );
        expect((error as Error).message).not.toContain(USERNAME);
        expect((error as Error).message).not.toContain(PASSWORD);
    });

    it('keeps the TLS=insecure handling and the retry argument', async () => {
        const originalTls = process.env.TLS;
        const calls: string[][] = [];
        process.env.TLS = 'insecure';

        try {
            execFileSync
                .mockImplementationOnce((_command: string, args: string[]) => {
                    calls.push(args);

                    throw new Error('curl failed');
                })
                .mockImplementationOnce((_command: string, args: string[]) => {
                    calls.push(args);

                    return CONTENT;
                });

            await expect(downloadFile(URL_WITH_CREDENTIALS)).resolves.toBe(CONTENT);

            expect(calls).toHaveLength(2);
            calls.forEach((args) => {
                expect(args[0]).toBe('--insecure');
                expect(args).toContain('--fail');
                expect(args).toContain('--silent');
                expect(args).toContain('--user-agent');
                expect(args).toContain('-L');
                expect(getConfigSource(args)).toBe('-');
            });
            expect(calls[0]).not.toContain('--retry');
            expect(calls[1]).toContain('--retry');
            expect(calls[1]).toContain(String(RETRY_NUM));
        } finally {
            if (originalTls === undefined) {
                delete process.env.TLS;
            } else {
                process.env.TLS = originalTls;
            }
        }
    });
});
