import { createRequire } from 'module';

import { redactErrorCredentials, stripUrlCredentials } from '@adguard/filters-downloader';

import { logger } from './log';

const require = createRequire(import.meta.url);

/**
 * Some sources require proper user-agents and forbid downloading without.
 */
const USER_AGENT = 'Mozilla/5.0 (Linux; Android 6.0; Nexus 5 Build/MRA58N) AppleWebKit/537.36 (KHTML, like Gecko)'
    + 'Chrome/63.0.3239.132 Mobile Safari/537.36';

/**
 * Escapes a value for a double-quoted parameter of a curl config file.
 *
 * Curl reads a backslash as the start of an escape sequence in a quoted
 * value, so a backslash and a double quote in the URL must be escaped.
 *
 * @param value Value to escape.
 *
 * @returns Escaped value.
 */
const escapeCurlConfigValue = (value: string): string => value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/\v/g, '\\v');

/**
 * Builds the curl config that carries the download URL.
 *
 * @param url URL of the file to download.
 *
 * @returns Content of the curl config.
 */
const buildCurlConfig = (url: string): string => `url = "${escapeCurlConfigValue(url)}"\n`;

/**
 * Downloads file from url.
 *
 * The URL goes to curl in a config that the child process reads from standard
 * input, which `-K -` names, so the userinfo component of the URL is not
 * visible in the process metadata and is not written to disk.
 *
 * @param url URL of the file to download.
 * @param retryNum number of times to retry downloading, defaults to 0
 *
 * @returns raw content of the file
 */
const tryDownloadFile = async function (url: string, retryNum = 0) {
    let args = ['--fail', '--silent', '--user-agent', USER_AGENT, '-L', '-K', '-'];
    if (retryNum) {
        args.push('--retry');
        args.push(String(retryNum));
    }
    const options = {
        encoding: 'utf8' as const,
        maxBuffer: Infinity,
        input: buildCurlConfig(url),
    };
    const tlsCheck = process.env.TLS;
    if (tlsCheck === 'insecure') {
        args = ['--insecure'].concat(args);
    }
    return require('child_process')
        .execFileSync('curl', args, options) as string;
};

/**
 * Matches a URL that starts with a scheme and a slash or a backslash, for
 * example `https://`, `https:/`, or `https:\`.
 *
 * The scheme-less fallback in {@link sanitizeUrl} handles a value such as
 * `user:pass@example.org`, which has a colon but no slash after it. A real URL
 * can contain a `name:value@` segment in a path or a query, so the fallback
 * must not run on it: the sanitized value is logged and put into the error,
 * and it must name the URL that was requested.
 */
const SCHEME_WITH_SLASHES_REGEXP = /^[a-z][a-z0-9+.-]+:[\\/]/i;

/**
 * Placeholder scheme for the dependency helper.
 *
 * The custom fallback handles a known download source whose password starts
 * with whitespace. General scheme-less text redaction intentionally leaves
 * that form unchanged. The fallback parses each candidate with this
 * placeholder scheme, then removes the placeholder from the result.
 */
const PLACEHOLDER_SCHEME = 'http://';

/**
 * Checks that a value can start with a userinfo component.
 *
 * A userinfo component has a colon between the username and the password. A
 * scheme-less value can be a local path whose file name contains an at sign,
 * for example `filters/user@example.txt`. The dependency helper removes that
 * at sign as a username when a scheme is present, so the fallback must not try
 * such a value.
 *
 * @param value Value that the dependency helper parses with a placeholder
 * scheme.
 *
 * @returns `true` if a colon precedes an at sign.
 */
const startsWithUserinfo = (value: string): boolean => {
    const colonIndex = value.indexOf(':');
    const atSignIndex = value.indexOf('@');

    return colonIndex !== -1 && atSignIndex !== -1 && colonIndex < atSignIndex;
};

/**
 * Returns the offsets at which a userinfo component can start in a value
 * without a scheme.
 *
 * The value can start with the userinfo, as in
 * `user:pass@example.org/filter.txt`, or a path can precede it, as in
 * `sub/user:pass@example.org/filter.txt`. A password cannot contain a slash in
 * a URL with a scheme, but a malformed password can, for example
 * `admin:2024#Se/cret@example.org/filter.txt`, so a match that stops at a
 * path separator misses it. The offsets are the start and every position after
 * a slash or a backslash, and the dependency helper decides whether a suffix
 * has userinfo.
 *
 * @param url URL without a scheme.
 *
 * @returns Offsets from the start to the end of the value.
 */
const getUserinfoStartOffsets = (url: string): number[] => {
    const offsets = [0];

    for (let index = 0; index < url.length; index += 1) {
        if (url[index] === '/' || url[index] === '\\') {
            offsets.push(index + 1);
        }
    }

    return offsets;
};

/**
 * Removes the userinfo component from a value without a scheme at the given
 * offset.
 *
 * @param url Value without a scheme.
 * @param offset Offset at which a userinfo component can start.
 *
 * @returns Value without the userinfo component, or `undefined` if the offset
 * has no userinfo.
 */
const sanitizeUserinfoAt = (url: string, offset: number): string | undefined => {
    const candidate = url.slice(offset);

    if (!startsWithUserinfo(candidate)) {
        return undefined;
    }

    const valueWithPlaceholder = `${PLACEHOLDER_SCHEME}${candidate}`;
    const sanitizedValue = stripUrlCredentials(valueWithPlaceholder);

    if (sanitizedValue === valueWithPlaceholder) {
        return undefined;
    }

    return `${url.slice(0, offset)}${sanitizedValue.slice(PLACEHOLDER_SCHEME.length)}`;
};

/**
 * Removes the userinfo component from a URL, including a URL without a scheme.
 *
 * The dependency's scheme-less mode handles ordinary values. The custom
 * fallback also covers a known download source whose password starts with
 * whitespace. It parses each candidate with a placeholder scheme, then removes
 * the placeholder.
 *
 * A value can start with a path prefix, for example
 * `sub/user:pass@example.org/filter.txt`, or contain a malformed password, for
 * example `admin:2024#Se/cret@example.org/filter.txt`. The fallback tries every
 * position after a path separator, so the prefix stays as it is and the
 * dependency helper finds the userinfo.
 *
 * @param url URL that may contain a username and a password.
 *
 * @returns URL without the userinfo component.
 */
export const sanitizeUrl = (url: string): string => {
    if (!url.includes('@')) {
        return url;
    }

    const sanitizedUrl = stripUrlCredentials(url, true);

    if (sanitizedUrl !== url) {
        return sanitizedUrl;
    }

    if (SCHEME_WITH_SLASHES_REGEXP.test(url)) {
        // The scheme-less fallback handles a value such as
        // `user:pass@example.org`, which has no slash after the colon. A value
        // with one keeps the result the dependency helper produced. Without
        // this guard the fallback rewrites a real URL whose path or query
        // happens to contain `name:value@`.
        return sanitizedUrl;
    }

    const offsets = getUserinfoStartOffsets(url);

    for (let index = 0; index < offsets.length; index += 1) {
        const sanitizedValue = sanitizeUserinfoAt(url, offsets[index]);

        if (sanitizedValue !== undefined) {
            return sanitizedValue;
        }
    }

    return sanitizedUrl;
};

/**
 * Removes credentials from URLs and scheme-less download sources in text.
 *
 * The dependency's scheme-less mode covers path prefixes and passwords with
 * whitespace.
 *
 * @param text Text that may contain URLs with credentials.
 *
 * @returns Text without credentials.
 */
export const sanitizeText = (text: string): string => stripUrlCredentials(text, true);

/**
 * Checks that a value is a plain object.
 *
 * @param value Value to check.
 *
 * @returns `true` if the value is a plain object.
 */
const isPlainObject = (value: unknown): value is Record<string, unknown> => {
    if (typeof value !== 'object' || value === null) {
        return false;
    }

    const prototype = Object.getPrototypeOf(value);

    return prototype === Object.prototype || prototype === null;
};

/**
 * Removes credentials from an error message, stack, own enumerable
 * properties, and cause.
 *
 * The console prints these properties when it inspects an error, so the
 * `stdout`, `stderr`, and `output` properties of an `execFileSync` error must
 * not keep the userinfo component. Plain objects and arrays are redacted
 * recursively, and a `seen` set stops on cycles.
 *
 * @param value Value to sanitize.
 * @param seen Objects that are already processed.
 *
 * @returns Sanitized value.
 */
const sanitizeErrorValue = (value: unknown, seen: WeakSet<object>): unknown => {
    if (typeof value === 'string') {
        return sanitizeText(value);
    }

    if (typeof value !== 'object' || value === null || seen.has(value)) {
        return value;
    }

    seen.add(value);

    if (value instanceof Error) {
        value.message = sanitizeText(value.message);
        if (value.stack) {
            value.stack = sanitizeText(value.stack);
        }

        const properties = value as unknown as Record<string, unknown>;
        Object.keys(value).forEach((property) => {
            properties[property] = sanitizeErrorValue(properties[property], seen);
        });

        if (value.cause !== undefined) {
            value.cause = sanitizeErrorValue(value.cause, seen);
        }

        return value;
    }

    if (Array.isArray(value)) {
        value.forEach((element, index) => {
            value[index] = sanitizeErrorValue(element, seen);
        });

        return value;
    }

    if (isPlainObject(value)) {
        Object.keys(value).forEach((property) => {
            value[property] = sanitizeErrorValue(value[property], seen);
        });

        return value;
    }

    return value;
};

/**
 * Removes URL credentials from an error message, stack, and properties.
 *
 * The dependency handles nested errors, frozen properties, and a known download
 * URL. The compiler's text pass then covers unknown scheme-less values too. A
 * non-`Error` value stays unchanged: `execFileSync` throws only `Error`
 * instances.
 *
 * @param error Error to sanitize.
 * @param knownUrl Download URL whose credentials can contain any character.
 *
 * @returns Sanitized error or the original value when it is not an `Error`.
 */
export const sanitizeError = (error: unknown, knownUrl?: string): unknown => (error instanceof Error
    ? sanitizeErrorValue(redactErrorCredentials(error, knownUrl), new WeakSet())
    : error);

/**
 * Sanitizes an error from a download.
 *
 * A scheme-less source needs the known-URL pass for passwords with leading
 * whitespace. A URL with a scheme can contain `name:value@` as path or query
 * data, so the known-URL path scan must not change it.
 *
 * @param url Download URL.
 * @param error Error thrown by the download.
 *
 * @returns Sanitized error.
 */
const sanitizeDownloadError = (url: string, error: unknown): unknown => sanitizeError(
    error,
    SCHEME_WITH_SLASHES_REGEXP.test(url) ? undefined : url,
);

/**
 * Number of times to retry downloading after the first failed attempt for `downloadFile` function.
 */
export const RETRY_NUM = 5;

/**
 * Creates the error that `downloadFile` throws when both attempts fail.
 *
 * The curl error names the command line, and the URL is not part of it, so the
 * message adds the sanitized URL. The curl error becomes the cause, also
 * sanitized.
 *
 * @param url URL of the failed download.
 * @param error Error thrown by the last attempt.
 *
 * @returns Error that names the sanitized URL and keeps the curl error.
 */
const createDownloadError = (url: string, error: unknown): Error => {
    const cause = sanitizeDownloadError(url, error);
    const reason = cause instanceof Error ? cause.message : String(cause);

    return new Error(`Cannot download ${sanitizeUrl(url)}: ${reason}`, { cause });
};

/**
 * Downloads file from url with two attempts.
 *
 * @param url URL of the file to download.
 *
 * @throws {Error} When both attempts fail. The error message names the URL
 * without credentials, and the curl error is the cause.
 *
 * @returns raw content of the file
 */
export const downloadFile = async (url: string) => {
    logger.info(`Downloading: ${sanitizeUrl(url)}`);

    // 5 times to retry after first fail attempt:
    // 1 sec for first time, double for every forthcoming attempts
    // so it will take: 1 + 2 + 4 + 8 + 16 = 31 seconds
    // https://curl.se/docs/manpage.html#--retry

    try {
        return await tryDownloadFile(url);
    } catch (e) {
        logger.warn(sanitizeDownloadError(url, e));
        logger.warn(`Retry downloading: ${sanitizeUrl(url)}`);
        try {
            return await tryDownloadFile(url, RETRY_NUM);
        } catch (retryError) {
            throw createDownloadError(url, retryError);
        }
    }
};
