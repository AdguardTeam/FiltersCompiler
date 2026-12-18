import {
    describe,
    it,
    expect,
} from 'vitest';

import { stripKnownUrlCredentials, stripUrlCredentials } from '@adguard/filters-downloader';

import {
    sanitizeError,
    sanitizeText,
    sanitizeUrl,
} from '../src/main/utils/webutils';

// The compiler relies on these guarantees of the dependency, so the test
// pins them when the dependency is updated.
describe('stripUrlCredentials', () => {
    it('removes a username and a password', () => {
        expect(stripUrlCredentials('https://user:pass@example.org/filter.txt'))
            .toBe('https://example.org/filter.txt');
    });

    it('removes a username without a password', () => {
        expect(stripUrlCredentials('https://user@example.org/filter.txt'))
            .toBe('https://example.org/filter.txt');
    });

    it('removes a percent-encoded password', () => {
        expect(stripUrlCredentials('https://user:p%40ss@example.org/filter.txt'))
            .toBe('https://example.org/filter.txt');
    });

    it('removes a password that starts with whitespace', () => {
        expect(stripUrlCredentials('https://user: pass@example.org/filter.txt', true))
            .toBe('https://example.org/filter.txt');
    });

    it('removes credentials from every path segment in scheme-less mode', () => {
        expect(stripUrlCredentials(
            'dir/user:pass@example.net/other/second:secret@example.com/filter.txt',
            true,
        )).toBe('dir/example.net/other/example.com/filter.txt');
    });

    it.each([
        {
            scheme: 'ftp',
            url: 'ftp:user:pass@example.org/filter.txt',
            expected: 'ftp:example.org/filter.txt',
        },
        {
            scheme: 'ws',
            url: 'ws:user:pass@example.org/filter.txt',
            expected: 'ws:example.org/filter.txt',
        },
        {
            scheme: 'wss',
            url: 'wss:user:pass@example.org/filter.txt',
            expected: 'wss:example.org/filter.txt',
        },
    ])('removes credentials from a $scheme URL without slashes', ({ url, expected }) => {
        expect(stripUrlCredentials(url, true)).toBe(expected);
        expect(stripUrlCredentials(url)).toBe(expected);
    });

    it('keeps @ characters in the path, query, and fragment', () => {
        const url = 'https://example.org/path@name?query=user@name#fragment@name';

        expect(stripUrlCredentials(url)).toBe(url);
    });

    it('keeps a relative path unchanged', () => {
        expect(stripUrlCredentials('./filters/common.txt')).toBe('./filters/common.txt');
    });

    it('removes credentials from malformed input', () => {
        // The dependency removes the userinfo even when the rest of the value
        // is not a valid URL. A leak is worse than an incomplete URL in a log.
        expect(stripUrlCredentials('https://user:pass@')).toBe('https://');
        // A port outside the valid range makes `new URL()` throw, and a space
        // in the host is not valid either. The helper must not return the
        // original value, because that value is the one that produces the
        // download error being debugged.
        expect(stripUrlCredentials('https://user:pass@example.org:99999/f.txt'))
            .toBe('https://example.org:99999/f.txt');
        expect(stripUrlCredentials('https://user:pass@exa mple.org/f.txt'))
            .toBe('https://exa mple.org/f.txt');
    });

    it('removes a password that starts with digits and then contains #', () => {
        // The WHATWG parser accepts this value as a host with a port and an at
        // sign in the fragment, so only the display-text redaction recognizes
        // the credentials.
        expect(stripUrlCredentials('https://admin:2024#Secret1@example.org/filter.txt'))
            .toBe('https://example.org/filter.txt');
    });

    it('removes a password that starts with digits and then contains ?', () => {
        expect(stripUrlCredentials('https://admin:2024?Secret1@example.org/filter.txt'))
            .toBe('https://example.org/filter.txt');
    });

    it('removes a digit-first password without a username', () => {
        expect(stripUrlCredentials('https://:2024#Se/cret@example.org'))
            .toBe('https://example.org');
    });

    it('removes a digit-first password that contains a slash', () => {
        expect(stripUrlCredentials('https://admin:2024#Se/cret@example.org/f.txt'))
            .toBe('https://example.org/f.txt');
    });

    it('removes a digit-first password that contains an at sign', () => {
        expect(stripUrlCredentials('https://admin:2024#Se@cret@example.org/f.txt'))
            .toBe('https://example.org/f.txt');
    });

    it('keeps a valid url with a path after a single-label host and a port', () => {
        // The redaction reads the digit-first form only when the query or
        // fragment follows the port directly. A path after the port stays.
        const url = 'https://myhost:8080/path?email=user@example.com';

        expect(stripUrlCredentials(url)).toBe(url);
    });

    it('keeps a URL without credentials unchanged', () => {
        const url = 'https://example.org/filter.txt';

        expect(stripUrlCredentials(url)).toBe(url);
    });
});

describe('stripKnownUrlCredentials', () => {
    it('removes credentials from a URL path', () => {
        expect(stripKnownUrlCredentials('https://example.org/dir/user:pass@example.net/missing.txt'))
            .toBe('https://example.org/dir/example.net/missing.txt');
    });

    it('removes a password that starts with whitespace', () => {
        expect(stripKnownUrlCredentials('user: pass@example.org/filter.txt'))
            .toBe('example.org/filter.txt');
    });
});

describe('stripUrlCredentials in text', () => {
    it('removes credentials from an include directive line', () => {
        const line = '@include "https://user:pass@example.org/filter.txt" /ignoreTrustLevel';

        expect(stripUrlCredentials(line))
            .toBe('@include "https://example.org/filter.txt" /ignoreTrustLevel');
    });

    it('removes credentials from a curl error message', () => {
        const message = 'Command failed: curl --fail --silent -L https://user:pass@example.org/filter.txt';

        expect(stripUrlCredentials(message))
            .toBe('Command failed: curl --fail --silent -L https://example.org/filter.txt');
    });

    it('keeps @ characters outside the userinfo component', () => {
        const text = 'Included https://example.org/path@name?query=user@name#fragment@name';

        expect(stripUrlCredentials(text)).toBe(text);
    });

    it('removes a digit-first password from a curl error message', () => {
        const message = 'Downloading https://admin:2024#Secret1@example.org/filter.txt';

        expect(stripUrlCredentials(message))
            .toBe('Downloading https://example.org/filter.txt');
    });
});

describe('sanitizeUrl', () => {
    it('removes credentials from a scheme-less url', () => {
        // `@include` treats a value with a colon as an external url, so a
        // scheme-less credential form reaches the compiler log.
        expect(sanitizeUrl('user:pass@example.org/filter.txt'))
            .toBe('example.org/filter.txt');
    });

    it('removes credentials from a scheme-less url with a port', () => {
        expect(sanitizeUrl('user:pass@127.0.0.1:8080/filter.txt'))
            .toBe('127.0.0.1:8080/filter.txt');
    });

    it('removes a whole scheme-less userinfo component', () => {
        expect(sanitizeUrl('user:pass@')).toBe('');
    });

    it('keeps a local path with an at sign unchanged', () => {
        expect(sanitizeUrl('filters/user@example.txt')).toBe('filters/user@example.txt');
    });

    it('keeps a windows path with an at sign unchanged', () => {
        expect(sanitizeUrl('C:\\filters\\user@example.txt')).toBe('C:\\filters\\user@example.txt');
    });

    it('removes credentials from a UNC path', () => {
        expect(sanitizeUrl('\\\\server\\share\\user:pass@example.org\\f.txt'))
            .toBe('\\\\server\\share\\example.org\\f.txt');
    });

    it('removes credentials from a url with a scheme', () => {
        expect(sanitizeUrl('https://user:pass@example.org/filter.txt'))
            .toBe('https://example.org/filter.txt');
    });

    it('keeps a url with a scheme and a colon in the path', () => {
        // `stripKnownUrlCredentials()` rewrites a `name:value@` path segment,
        // so the scheme guard must skip it for a real URL. The sanitized value
        // is logged and put into the error, so it must name the URL that was
        // requested.
        expect(sanitizeUrl('https://example.org/2024:12@v/f.txt'))
            .toBe('https://example.org/2024:12@v/f.txt');
    });

    it('keeps a url with a scheme and a colon in the path after leading whitespace', () => {
        const url = ' https://example.org/2024:12@v/f.txt';

        expect(sanitizeUrl(url)).toBe(url);
    });

    it('keeps a scheme-without-slash url with a colon in the path', () => {
        const url = 'https:example.org/2024:12@v/f.txt';

        expect(sanitizeUrl(url)).toBe(url);
    });

    it('removes credentials from a scheme-without-slash url and keeps path data', () => {
        expect(sanitizeUrl('https:user:pass@example.org/2024:12@v/f.txt'))
            .toBe('https:example.org/2024:12@v/f.txt');
    });

    it('keeps a protocol-relative url with a colon in the path', () => {
        const url = '//example.org/2024:12@v/f.txt';

        expect(sanitizeUrl(url)).toBe(url);
    });

    it('removes credentials from a url with a scheme after leading whitespace', () => {
        expect(sanitizeUrl(' https://user:pass@example.org/filter.txt'))
            .toBe(' https://example.org/filter.txt');
    });

    it('removes credentials from a protocol-relative url', () => {
        expect(sanitizeUrl('//user:pass@example.org/filter.txt'))
            .toBe('//example.org/filter.txt');
    });

    it('removes credentials from a protocol-relative url and keeps path data', () => {
        expect(sanitizeUrl('//user:pass@example.org/2024:12@v/f.txt'))
            .toBe('//example.org/2024:12@v/f.txt');
    });

    it('keeps credentials in a url path unchanged', () => {
        const url = 'https://example.org/dir/user:pass@example.net/missing.txt';

        expect(sanitizeUrl(url)).toBe(url);
    });

    it('keeps a url with a scheme and a colon in the query', () => {
        // The known-URL pass scans only the path, so the query stays unchanged
        // even without the scheme guard.
        expect(sanitizeUrl('https://example.org/filter.txt?email=user:pass@example.com'))
            .toBe('https://example.org/filter.txt?email=user:pass@example.com');
    });

    it('removes a scheme-less digit-first password', () => {
        expect(sanitizeUrl('admin:2024#Secret1@example.org/filter.txt'))
            .toBe('example.org/filter.txt');
    });

    it('removes a scheme-less digit-first password without a username', () => {
        expect(sanitizeUrl(':2024#Se/cret@example.org')).toBe('example.org');
    });

    it('removes a scheme-less password with leading whitespace from a known URL', () => {
        expect(sanitizeUrl('user: pa ss@example.org/f.txt')).toBe('example.org/f.txt');
    });

    it('removes a scheme-less password that starts with whitespace', () => {
        expect(sanitizeUrl('user: pass@example.org/f.txt')).toBe('example.org/f.txt');
    });

    it.each([
        {
            scheme: 'ftp',
            url: 'ftp:user:pass@example.org/filter.txt',
            expected: 'ftp:example.org/filter.txt',
        },
        {
            scheme: 'ws',
            url: 'ws:user:pass@example.org/filter.txt',
            expected: 'ws:example.org/filter.txt',
        },
        {
            scheme: 'wss',
            url: 'wss:user:pass@example.org/filter.txt',
            expected: 'wss:example.org/filter.txt',
        },
    ])('removes credentials from a $scheme URL without slashes', ({ url, expected }) => {
        expect(sanitizeUrl(url)).toBe(expected);
    });

    it.each([
        {
            name: 'a relative path',
            url: './user:pass@example.org/filter.txt',
            expected: './example.org/filter.txt',
        },
        {
            name: 'an absolute path',
            url: '/user:pass@example.org/filter.txt',
            expected: '/example.org/filter.txt',
        },
        {
            name: 'a path prefix',
            url: 'sub/user:pass@example.org/f.txt',
            expected: 'sub/example.org/f.txt',
        },
        {
            name: 'a path prefix and a digit-first password',
            url: 'sub/admin:2024#Se/cret@example.org/f.txt',
            expected: 'sub/example.org/f.txt',
        },
        {
            name: 'a windows path prefix and a digit-first password',
            url: 'C:\\filters\\admin:2024#Se/cret@example.org\\f.txt',
            expected: 'C:\\filters\\example.org\\f.txt',
        },
    ])('removes credentials from a scheme-less url after $name', ({ url, expected }) => {
        // `@include` treats any value with a colon as an external url, so a
        // path prefix does not stop the scheme-less credential form from
        // reaching the rejection error.
        expect(sanitizeUrl(url)).toBe(expected);
    });
});

describe('sanitizeText', () => {
    it('removes a scheme-less credential form and keeps the line breaks', () => {
        const text = [
            "Failed to resolve the include directive '!#include adg-user:pass@example.org/missing.txt'",
            "URL: '/filters'",
            "\tENOENT: no such file or directory, open '/filters/adg-user:pass@example.org/missing.txt'",
        ].join('\n');

        expect(sanitizeText(text)).toBe([
            "Failed to resolve the include directive '!#include example.org/missing.txt'",
            "URL: '/filters'",
            "\tENOENT: no such file or directory, open '/filters/example.org/missing.txt'",
        ].join('\n'));
    });

    it('removes a url with a scheme and a password that contains a space', () => {
        expect(sanitizeText('Downloading http://user:pa ss@example.org/f.txt now'))
            .toBe('Downloading http://example.org/f.txt now');
    });

    it('removes a scheme-less password that contains a space', () => {
        expect(sanitizeText('! Redirect: adg-user:pa ss@example.org/next.txt'))
            .toBe('! Redirect: example.org/next.txt');
    });

    it('removes a scheme-less password with multiple whitespace runs', () => {
        expect(sanitizeText('! Redirect: adg-user:pa ss word@example.org/next.txt'))
            .toBe('! Redirect: example.org/next.txt');
    });

    it.each([
        {
            name: 'a relative path prefix',
            text: '! Redirect: sub/adg-user:pa ss@example.org/next.txt',
            expected: '! Redirect: sub/example.org/next.txt',
        },
        {
            name: 'a dot path prefix',
            text: '! Redirect: ./adg-user:pa ss@example.org/next.txt',
            expected: '! Redirect: ./example.org/next.txt',
        },
        {
            name: 'an absolute path prefix',
            text: "ENOENT: '/filters/adg-user:pa ss@example.org/x.txt'",
            expected: "ENOENT: '/filters/example.org/x.txt'",
        },
    ])('removes a scheme-less password with a space after $name', ({ text, expected }) => {
        expect(sanitizeText(text)).toBe(expected);
    });

    it('removes a digit-first password from a local path error', () => {
        expect(sanitizeText(
            "ENOENT: no such file or directory, open '/filters/admin:2024#Se/cret@example.org/x.txt'",
        )).toBe("ENOENT: no such file or directory, open '/filters/example.org/x.txt'");
    });

    it('removes a scheme-less digit-first password from a redirect error', () => {
        expect(sanitizeText('! Redirect: admin:2024#Secret1@example.org/next.txt'))
            .toBe('! Redirect: example.org/next.txt');
    });

    it('keeps a colon in prose before an email address', () => {
        expect(sanitizeText('Error: something happened at user@example.org'))
            .toBe('Error: something happened at user@example.org');
    });

    it('removes credentials from a quoted directive line', () => {
        expect(sanitizeText("Failed to resolve the include directive '!#include \"user:pass@example.org/x.txt\"'"))
            .toBe("Failed to resolve the include directive '!#include \"example.org/x.txt\"'");
    });

    it('keeps a text without credentials unchanged', () => {
        expect(sanitizeText('Applying inclusion from: ./local.txt'))
            .toBe('Applying inclusion from: ./local.txt');
    });

    it('keeps a scheme-without-slash url with a colon in the path', () => {
        const text = 'Command failed: curl https:example.org/2024:12@v/f.txt';

        expect(sanitizeText(text)).toBe(text);
    });

    it('removes credentials from a scheme-without-slash url and keeps path data', () => {
        expect(sanitizeText('Command failed: curl https:user:pass@example.org/2024:12@v/f.txt'))
            .toBe('Command failed: curl https:example.org/2024:12@v/f.txt');
    });

    it('keeps a protocol-relative url with a colon in the path', () => {
        const text = 'Command failed: curl //example.org/2024:12@v/f.txt';

        expect(sanitizeText(text)).toBe(text);
    });

    it('keeps a quoted scheme-without-slash url with a colon in the path', () => {
        const text = "Failed to resolve the include directive '!#include \"https:example.org/2024:12@v/f.txt\"'";

        expect(sanitizeText(text)).toBe(text);
    });

    it.each([
        'https:example.org/2024:12@v/$&.txt',
        "https:example.org/2024:12@v/$'.txt",
        'https:example.org/2024:12@v/$$.txt',
        'https:example.org/2024:12@v/$`.txt',
    ])('keeps a dollar replacement pattern in a protected url token: %s', (token) => {
        const text = `Command failed: curl ${token} user:pass@example.org`;

        expect(sanitizeText(text)).toBe(`Command failed: curl ${token} example.org`);
    });

    it('keeps a dollar replacement pattern in a quoted url token after @include', () => {
        const text = '@include "https:example.org/a$&b:1@v/f.txt" failed';

        expect(sanitizeText(text)).toBe(text);
    });
});

describe('sanitizeError', () => {
    it('removes credentials from own enumerable properties', () => {
        // The console prints these properties when it inspects an error, so a
        // `curl` failure would expose the URL from `stderr`, `stdout`, or
        // `output` even though the message and the stack are sanitized.
        const error = new Error('Command failed: curl https://user:pass@example.org/f.txt');
        Object.assign(error, {
            stderr: 'curl https://user:pass@example.org/f.txt',
            stdout: ['https://user:pass@example.org/f.txt'],
            output: [{ text: 'https://user:pass@example.org/f.txt' }],
            status: 22,
        });

        sanitizeError(error);

        const properties = error as unknown as Record<string, unknown>;

        expect(error.message).toBe('Command failed: curl https://example.org/f.txt');
        expect(properties.stderr).toBe('curl https://example.org/f.txt');
        expect(properties.stdout).toEqual(['https://example.org/f.txt']);
        expect(properties.output).toEqual([{ text: 'https://example.org/f.txt' }]);
        expect(properties.status).toBe(22);
    });

    it('removes credentials from a cause error', () => {
        const cause = new Error('cause https://user:pass@example.org/f.txt');
        const error = new Error('outer', { cause });

        sanitizeError(error);

        expect((error.cause as Error).message)
            .toBe('cause https://example.org/f.txt');
    });

    it('removes credentials from errors in an AggregateError', () => {
        const error = new AggregateError([
            new Error('inner https://user:pass@example.org/f.txt'),
        ], 'aggregate');

        sanitizeError(error);

        expect(error.errors[0].message).toBe('inner https://example.org/f.txt');
    });

    it('removes scheme-less credentials from errors in an AggregateError', () => {
        // The dependency leaves a scheme-less value in its default pass, so
        // only the compiler traversal redacts this entry.
        const error = new AggregateError([
            new Error('inner user:pass@example.org/f.txt'),
        ], 'aggregate');

        sanitizeError(error);

        expect(error.errors[0].message).toBe('inner example.org/f.txt');
    });

    it('sanitizes a frozen error without throwing', () => {
        const error = Object.freeze(new Error('frozen https://user:pass@example.org/f.txt'));

        const sanitized = sanitizeError(error) as Error;

        expect(sanitized).not.toBe(error);
        expect(sanitized.message).toBe('frozen https://example.org/f.txt');
    });

    it('returns a frozen error without credentials unchanged', () => {
        // The dependency leaves such an error as it is, so the compiler pass
        // must not write to the frozen object and throw.
        const error = Object.freeze(new Error('frozen without credentials'));

        const sanitized = sanitizeError(error) as Error;

        expect(sanitized.message).toBe('frozen without credentials');
        expect(Object.isFrozen(error)).toBe(true);
    });

    it('returns a mutable copy of a frozen error that only the text pass redacts', () => {
        // A scheme-less value is not a URL for the dependency's default pass,
        // so the frozen error stays frozen until the compiler text pass.
        const error = Object.freeze(new Error('frozen user:pass@example.org/f.txt'));

        const sanitized = sanitizeError(error) as Error;

        expect(sanitized).not.toBe(error);
        expect(sanitized.message).toBe('frozen example.org/f.txt');
        expect(Object.isFrozen(sanitized)).toBe(false);
    });

    it('redacts one frozen error referenced twice', () => {
        // The second reference must see the redacted copy, not the original,
        // because the console prints both properties.
        const shared = Object.freeze(new Error('user:pass@example.org/f.txt'));
        const outer = new Error('outer');
        const properties = outer as unknown as Record<string, unknown>;
        properties.first = shared;
        properties.second = shared;

        sanitizeError(outer);

        expect((properties.first as Error).message).toBe('example.org/f.txt');
        expect(properties.second).toBe(properties.first);
    });

    it('redacts a cause of a frozen error that points to itself', () => {
        const error = new Error('user:pass@example.org/f.txt');
        error.cause = error;
        Object.freeze(error);

        const sanitized = sanitizeError(error) as Error;

        expect(sanitized).not.toBe(error);
        expect(sanitized.message).toBe('example.org/f.txt');
        expect(sanitized.cause).toBe(sanitized);
    });

    it('redacts an indirect cycle through a frozen error', () => {
        // The frozen parent becomes a copy only after the traversal reaches
        // the child, so the reference from the child back to the parent must
        // be moved to the copy too, or the console prints the raw message.
        const child = new Error('child');
        const error = new Error('user:pass@example.org/f.txt');
        const childProperties = child as unknown as Record<string, unknown>;
        const errorProperties = error as unknown as Record<string, unknown>;
        childProperties.parent = error;
        errorProperties.child = child;
        Object.freeze(error);

        const sanitized = sanitizeError(error) as Error;
        const sanitizedChild = (sanitized as unknown as Record<string, unknown>).child as Error;

        expect(sanitized.message).toBe('example.org/f.txt');
        expect(sanitizedChild.message).toBe('child');
        expect((sanitizedChild as unknown as Record<string, unknown>).parent).toBe(sanitized);
    });

    it('relinks a cycle when only the nested frozen error needs a redaction', () => {
        // The copy appears deeper than the reference back to it, so the
        // parent copy also has to point the child copy at itself.
        const outer = new Error('outer');
        const child = new Error('child user:pass@example.org/f.txt');
        const outerProperties = outer as unknown as Record<string, unknown>;
        const childProperties = child as unknown as Record<string, unknown>;
        outerProperties.child = child;
        childProperties.parent = outer;
        Object.freeze(outer);
        Object.freeze(child);

        const sanitized = sanitizeError(outer) as Error;
        const sanitizedChild = (sanitized as unknown as Record<string, unknown>).child as Error;
        const sanitizedChildProperties = sanitizedChild as unknown as Record<string, unknown>;

        expect(sanitizedChild.message).toBe('child example.org/f.txt');
        expect(sanitizedChildProperties.parent).toBe(sanitized);
    });

    it('copies a clean frozen error that references a redacted frozen error', () => {
        // The child has nothing to redact, but its reference to the parent
        // must point at the parent copy, so the child cannot stay unchanged.
        const error = new Error('user:pass@example.org/f.txt');
        const child = Object.freeze(Object.assign(new Error('child'), { parent: error }));
        (error as unknown as Record<string, unknown>).child = child;
        Object.freeze(error);

        const sanitized = sanitizeError(error) as Error;
        const sanitizedChild = (sanitized as unknown as Record<string, unknown>).child as Error;

        expect(sanitizedChild).not.toBe(child);
        expect(sanitizedChild.message).toBe('child');
        expect((sanitizedChild as unknown as Record<string, unknown>).parent).toBe(sanitized);
    });

    it('redacts a frozen array that points back to a frozen error', () => {
        // The array needs no redaction, but its reference to the copied error
        // must move to the copy, so the relinking pass copies the frozen
        // array.
        const output: unknown[] = [];
        const error = new Error('user:pass@example.org/f.txt');
        const properties = error as unknown as Record<string, unknown>;
        properties.output = output;
        output.push(error);
        Object.freeze(output);
        Object.freeze(error);

        const sanitized = sanitizeError(error) as unknown as Record<string, unknown>;
        const sanitizedOutput = sanitized.output as unknown[];

        expect((sanitized as unknown as Error).message).toBe('example.org/f.txt');
        expect(sanitizedOutput[0]).toBe(sanitized);
        expect(Object.isFrozen(sanitizedOutput)).toBe(false);
    });

    it('redacts a frozen plain object that points back to a frozen error', () => {
        // The object needs no redaction, but its reference to the copied
        // error must move to the copy, so the relinking pass copies the
        // frozen object.
        const details: Record<string, unknown> = {};
        const error = new Error('user:pass@example.org/f.txt');
        const properties = error as unknown as Record<string, unknown>;
        properties.details = details;
        details.parent = error;
        Object.freeze(details);
        Object.freeze(error);

        const sanitized = sanitizeError(error) as unknown as Record<string, unknown>;
        const sanitizedDetails = sanitized.details as Record<string, unknown>;

        expect((sanitized as unknown as Error).message).toBe('example.org/f.txt');
        expect(sanitizedDetails).not.toBe(details);
        expect(sanitizedDetails.parent).toBe(sanitized);
        expect(Object.isFrozen(sanitizedDetails)).toBe(false);
    });

    it('redacts a frozen array that needs a redaction', () => {
        const error = new Error('x');
        const properties = error as unknown as Record<string, unknown>;
        properties.output = Object.freeze(['user:pass@example.org/f.txt']);

        const sanitized = sanitizeError(error) as unknown as Record<string, unknown>;

        expect(sanitized.output).toEqual(['example.org/f.txt']);
        expect(Object.isFrozen(sanitized.output)).toBe(false);
    });

    it('redacts a frozen plain object that needs a redaction', () => {
        const error = new Error('x');
        const properties = error as unknown as Record<string, unknown>;
        properties.details = Object.freeze({ command: 'user:pass@example.org/f.txt' });

        const sanitized = sanitizeError(error) as unknown as Record<string, unknown>;

        expect(sanitized.details).toEqual({ command: 'example.org/f.txt' });
        expect(Object.isFrozen(sanitized.details)).toBe(false);
    });

    it('redacts a frozen container nested in another frozen container', () => {
        const error = new Error('x');
        const properties = error as unknown as Record<string, unknown>;
        properties.output = Object.freeze([
            Object.freeze({ command: 'user:pass@example.org/f.txt' }),
        ]);

        const sanitized = sanitizeError(error) as unknown as Record<string, unknown>;

        expect(sanitized.output).toEqual([{ command: 'example.org/f.txt' }]);
    });

    it('keeps a self reference in a frozen array pointing at the copy', () => {
        const output: unknown[] = ['user:pass@example.org/f.txt'];
        output.push(output);
        Object.freeze(output);

        const error = new Error('x');
        (error as unknown as Record<string, unknown>).output = output;

        const sanitized = sanitizeError(error) as unknown as Record<string, unknown>;
        const sanitizedOutput = sanitized.output as unknown[];

        expect(sanitizedOutput[0]).toBe('example.org/f.txt');
        expect(sanitizedOutput[1]).toBe(sanitizedOutput);
    });

    it('returns a frozen array and a frozen plain object unchanged when nothing changes', () => {
        const output = Object.freeze(['clean']);
        const details = Object.freeze({ command: 'clean' });
        const error = new Error('x');
        const properties = error as unknown as Record<string, unknown>;
        properties.output = output;
        properties.details = details;

        const sanitized = sanitizeError(error) as unknown as Record<string, unknown>;

        expect(sanitized.output).toBe(output);
        expect(sanitized.details).toBe(details);
    });

    it('keeps NaN values without looping in the relinking pass', () => {
        // `NaN !== NaN`, so a change check that uses `!==` reports a change on
        // every pass and the relinking loop never ends. `Object.is` treats two
        // `NaN` values as equal.
        const error = new Error('x');
        error.cause = NaN;
        const properties = error as unknown as Record<string, unknown>;
        properties.metric = NaN;
        properties.output = [NaN];
        properties.details = { metric: NaN };

        const sanitized = sanitizeError(error) as unknown as Record<string, unknown>;

        expect(sanitized.metric).toBeNaN();
        expect((sanitized.output as number[])[0]).toBeNaN();
        expect((sanitized.details as Record<string, unknown>).metric).toBeNaN();
        expect(sanitized.cause).toBeNaN();
    });

    it('uses a known URL to redact a password with leading whitespace', () => {
        const knownUrl = 'user: pa ss@example.org/f.txt';
        const error = new Error(`Failed to download ${knownUrl}`);

        sanitizeError(error, knownUrl);

        expect(error.message).toBe('Failed to download example.org/f.txt');
    });

    it('keeps a colon and at sign in an authority URL path with a known URL', () => {
        const knownUrl = 'https://user:pass@example.org/2024:12@v/f.txt';
        const error = new Error(`Failed to download ${knownUrl}`);

        sanitizeError(error, knownUrl);

        expect(error.message).toBe('Failed to download https://example.org/2024:12@v/f.txt');
    });

    it('keeps authority URL path data when it redacts leading-whitespace credentials', () => {
        const knownUrl = 'https://user: pa ss@example.org/2024:12@v/f.txt';
        const error = new Error(`Failed to download ${knownUrl}`);

        sanitizeError(error, knownUrl);

        expect(error.message).toBe('Failed to download https://example.org/2024:12@v/f.txt');
    });
});
