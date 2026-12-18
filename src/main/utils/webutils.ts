import { createRequire } from 'module';

import {
    redactErrorCredentials,
    stripKnownUrlCredentials,
    stripUrlCredentials,
} from '@adguard/filters-downloader';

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
 * Matches a URL that has a protocol-relative prefix or a scheme followed by a
 * slash or a backslash, with optional leading whitespace. Examples are
 * `https://`, `https:/`, `https:\`, and `//`.
 *
 * The `stripKnownUrlCredentials()` call in {@link sanitizeUrl} handles a value
 * such as `user:pass@example.org`, which has a colon but no slash after it. A
 * real URL can contain a `name:value@` segment in its path, so the call must
 * not run on it: the sanitized value is logged and put into the error, and it
 * must name the URL that was requested.
 */
const SCHEME_WITH_SLASHES_REGEXP = /^\s*(?:[a-z][a-z0-9+.-]+:[\\/]|\/\/)/i;

/**
 * Checks whether a value is a URL with an authority component.
 *
 * WHATWG URL parsing also accepts a special scheme without slashes, for
 * example `https:example.org/path`. Such a value has a host, so it is a real
 * URL even when `SCHEME_WITH_SLASHES_REGEXP` does not match it. A scheme-less
 * credential form such as `user:pass@example.org` has no host, so it must keep
 * the scheme-less pass.
 *
 * @param value Value to check.
 *
 * @returns `true` if the value is a URL with an authority component.
 */
const isUrlWithAuthority = (value: string): boolean => {
    if (SCHEME_WITH_SLASHES_REGEXP.test(value)) {
        return true;
    }

    try {
        return new URL(value).host !== '';
    } catch {
        return false;
    }
};

/**
 * Matches quote and punctuation characters that an error message can put
 * around a URL token.
 */
const LEADING_URL_TOKEN_DECORATION_REGEXP = /^["'([{<]+/;
const TRAILING_URL_TOKEN_DECORATION_REGEXP = /["')\]}>.,;:!?]+$/;

/**
 * Checks whether a whitespace-separated token from text is a URL with an
 * authority component, including a URL inside quotes or punctuation.
 *
 * @param token Token from text.
 *
 * @returns `true` if the token is a URL with an authority component.
 */
const isUrlToken = (token: string): boolean => isUrlWithAuthority(
    token
        .replace(LEADING_URL_TOKEN_DECORATION_REGEXP, '')
        .replace(TRAILING_URL_TOKEN_DECORATION_REGEXP, ''),
);

/**
 * Returns a placeholder prefix that is not present in the text.
 *
 * @param text Text that will receive URL placeholders.
 *
 * @returns Prefix that can mark a URL placeholder.
 */
const createUrlPlaceholderPrefix = (text: string): string => {
    let prefix = '__filters_compiler_url_';
    while (text.includes(prefix)) {
        prefix += '_';
    }
    return prefix;
};

/**
 * Removes the userinfo component from a URL, including a URL without a scheme.
 *
 * The dependency's scheme-less mode handles ordinary values, a path prefix,
 * and a malformed password, for example
 * `admin:2024#Se/cret@example.org/filter.txt`. A known download source can
 * also have a password that starts with whitespace, which the text pass
 * intentionally leaves unchanged; `stripKnownUrlCredentials()` redacts that
 * form.
 *
 * @param url URL that may contain a username and a password.
 *
 * @returns URL without the userinfo component.
 */
export const sanitizeUrl = (url: string): string => {
    if (!url.includes('@')) {
        return url;
    }

    if (isUrlWithAuthority(url)) {
        // A real URL can contain `name:value@` in a path, and a scheme-less
        // pass or `stripKnownUrlCredentials()` rewrites such a path segment.
        // The sanitized value is logged and put into the error, so it must
        // name the URL that was requested. The default pass removes only the
        // userinfo of the URL authority.
        return stripUrlCredentials(url);
    }

    const sanitizedUrl = stripUrlCredentials(url, true);

    if (sanitizedUrl !== url) {
        return sanitizedUrl;
    }

    return stripKnownUrlCredentials(url);
};

/**
 * Removes credentials from URLs and scheme-less download sources in text.
 *
 * The scheme-aware pass removes credentials from real URLs and keeps
 * `name:value@` path data in them. The dependency's scheme-less mode covers
 * path prefixes and passwords with whitespace, but it can also rewrite path
 * data of a URL with an authority component, such as
 * `https:example.org/2024:12@v/f.txt`. The text pass therefore protects each
 * URL token with a placeholder before the scheme-less pass and restores the
 * token after.
 *
 * @param text Text that may contain URLs with credentials.
 *
 * @returns Text without credentials.
 */
export const sanitizeText = (text: string): string => {
    if (!text.includes('@')) {
        return text;
    }

    const sanitizedText = stripUrlCredentials(text);

    if (!sanitizedText.includes('@')) {
        return sanitizedText;
    }

    const placeholderPrefix = createUrlPlaceholderPrefix(sanitizedText);
    const urlTokens: string[] = [];

    const textWithPlaceholders = sanitizedText.split(/(\s+)/).map((part) => {
        if (part.trim() === '' || !isUrlToken(part)) {
            return part;
        }

        // The slashes keep the dependency's scheme-less pass from scanning
        // across the placeholder during its whitespace-password pass.
        const placeholder = `/${placeholderPrefix}${urlTokens.length}__/`;
        urlTokens.push(part);

        return placeholder;
    }).join('');

    if (!textWithPlaceholders.includes('@')) {
        return sanitizedText;
    }

    const strippedText = stripUrlCredentials(textWithPlaceholders, true);

    // A function replacer keeps `$` replacement patterns in the URL token literal.
    return urlTokens.reduce(
        (result, token, index) => result.replace(`/${placeholderPrefix}${index}__/`, () => token),
        strippedText,
    );
};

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
 * Copies an error into a mutable object with the same prototype.
 *
 * The dependency redacts a frozen error that contains credentials by
 * returning a mutable copy, but it leaves a frozen error unchanged when its
 * text has no known credentials. The compiler text pass is broader, so it can
 * still need to change such an error and must not write to a frozen object.
 * Own properties keep their enumerability, and the copy stays an instance of
 * the same error class.
 *
 * @param error Error that cannot be changed in place.
 *
 * @returns Mutable copy of the error.
 */
const copyError = (error: Error): Error => {
    const copy = Object.create(Object.getPrototypeOf(error)) as Error;

    const define = (property: string, value: unknown): void => {
        Object.defineProperty(copy, property, {
            value,
            writable: true,
            configurable: true,
            enumerable: Object.prototype.propertyIsEnumerable.call(error, property),
        });
    };

    define('message', error.message);
    if (error.stack !== undefined) {
        define('stack', error.stack);
    }

    Object.keys(error).forEach((property) => {
        define(property, (error as unknown as Record<string, unknown>)[property]);
    });

    if (Object.prototype.hasOwnProperty.call(error, 'cause')) {
        define('cause', error.cause);
    }

    if (error instanceof AggregateError) {
        define('errors', error.errors);
    }

    return copy;
};

/**
 * Rewrites the slots of an error, an array, or a plain object.
 *
 * A frozen container that needs a change becomes a mutable copy, because a
 * write to a frozen object throws in an ES module. The redacted value of the
 * container goes to the map, so a reference that is reached again can reuse
 * it. The change checks use `Object.is`, so a `NaN` value does not count as
 * changed on every pass.
 *
 * @param value Container to rewrite.
 * @param seen Redacted value of each processed object.
 * @param rewriteSlot Returns the rewritten value of a container slot.
 *
 * @returns Rewritten container.
 */
const rewriteContainer = (
    value: object,
    seen: WeakMap<object, unknown>,
    rewriteSlot: (slot: unknown) => unknown,
): unknown => {
    if (value instanceof Error) {
        const message = rewriteSlot(value.message) as string;
        const stack = value.stack === undefined ? undefined : rewriteSlot(value.stack) as string;
        const properties = value as unknown as Record<string, unknown>;

        const sanitizedProperties = new Map<string, unknown>();
        Object.keys(value).forEach((property) => {
            sanitizedProperties.set(property, rewriteSlot(properties[property]));
        });

        const cause = value.cause === undefined
            ? undefined
            : rewriteSlot(value.cause);

        const errors = value instanceof AggregateError ? value.errors : undefined;
        const sanitizedErrors = errors?.map((nestedError) => rewriteSlot(nestedError));

        const isChanged = !Object.is(message, value.message)
            || !Object.is(stack, value.stack)
            || !Object.is(cause, value.cause)
            || (errors !== undefined
                && sanitizedErrors !== undefined
                && sanitizedErrors.some((nestedError, index) => !Object.is(nestedError, errors[index])))
            || [...sanitizedProperties].some(
                ([property, sanitizedValue]) => !Object.is(sanitizedValue, properties[property]),
            );

        // A frozen error without a change is returned as is, because a write
        // would throw in an ES module.
        if (!isChanged) {
            return value;
        }

        const target = Object.isFrozen(value) ? copyError(value) : value;
        const targetProperties = target as unknown as Record<string, unknown>;

        seen.set(value, target);

        if (!Object.is(target.message, message)) {
            target.message = message;
        }

        if (!Object.is(target.stack, stack)) {
            target.stack = stack;
        }

        sanitizedProperties.forEach((sanitizedValue, property) => {
            if (!Object.is(targetProperties[property], sanitizedValue)) {
                targetProperties[property] = sanitizedValue;
            }
        });

        if (!Object.is(target.cause, cause)) {
            target.cause = cause;
        }

        if (target instanceof AggregateError && sanitizedErrors !== undefined) {
            target.errors = sanitizedErrors;
        }

        return target;
    }

    if (Array.isArray(value)) {
        const elements: unknown[] = value;
        const sanitizedElements = elements.map((element) => rewriteSlot(element));
        const isChanged = sanitizedElements.some(
            (sanitizedElement, index) => !Object.is(sanitizedElement, elements[index]),
        );

        if (!isChanged) {
            return value;
        }

        // A write to a frozen array throws in an ES module, so a changed
        // frozen array becomes a mutable copy.
        const target: unknown[] = Object.isFrozen(elements) ? [...elements] : elements;

        seen.set(value, target);

        sanitizedElements.forEach((sanitizedElement, index) => {
            if (!Object.is(target[index], sanitizedElement)) {
                target[index] = sanitizedElement;
            }
        });

        return target;
    }

    if (isPlainObject(value)) {
        const sanitizedProperties = new Map<string, unknown>();
        Object.keys(value).forEach((property) => {
            sanitizedProperties.set(property, rewriteSlot(value[property]));
        });

        const isChanged = [...sanitizedProperties].some(
            ([property, sanitizedValue]) => !Object.is(sanitizedValue, value[property]),
        );

        if (!isChanged) {
            return value;
        }

        // A write to a frozen object throws in an ES module, so a changed
        // frozen object becomes a mutable copy that keeps its prototype.
        const target: Record<string, unknown> = Object.isFrozen(value)
            ? Object.assign(
                Object.create(Object.getPrototypeOf(value)) as Record<string, unknown>,
                value,
            )
            : value;

        seen.set(value, target);

        sanitizedProperties.forEach((sanitizedValue, property) => {
            if (!Object.is(target[property], sanitizedValue)) {
                target[property] = sanitizedValue;
            }
        });

        return target;
    }

    return value;
};

/**
 * Removes credentials from an error message, stack, own enumerable
 * properties, cause, and `AggregateError` entries.
 *
 * The console prints these properties when it inspects an error, so the
 * `stdout`, `stderr`, and `output` properties of an `execFileSync` error must
 * not keep the userinfo component. Plain objects and arrays are redacted
 * recursively. The map keeps the redacted value of each processed object, so a
 * repeated or cyclic reference sees the same redacted value. A frozen container
 * that needs a change becomes a mutable copy, like a frozen error does.
 *
 * @param value Value to sanitize.
 * @param seen Redacted value of each processed object.
 *
 * @returns Sanitized value.
 */
const sanitizeErrorValue = (value: unknown, seen: WeakMap<object, unknown>): unknown => {
    if (typeof value === 'string') {
        return sanitizeText(value);
    }

    if (typeof value !== 'object' || value === null) {
        return value;
    }

    if (seen.has(value)) {
        return seen.get(value);
    }

    // Register the original before the recursion, so a cycle that leads back
    // to it ends here instead of overflowing the stack. A redacted copy
    // replaces this entry once it is created.
    seen.set(value, value);

    return rewriteContainer(value, seen, (slot) => sanitizeErrorValue(slot, seen));
};

/**
 * State of a relinking pass over a sanitized error graph.
 */
type RelinkState = {
    /**
     * Whether the current pass changed a reference.
     */
    isChanged: boolean;
};

/**
 * Points the references of a sanitized value at redacted values.
 *
 * A reference that resolves to a different object marks the pass as changed,
 * so the caller repeats the pass until every reference is final.
 *
 * @param value Value to relink.
 * @param seen Redacted value of each processed object.
 * @param state Relinking pass state.
 * @param visited Objects already visited in the current pass.
 *
 * @returns Value with every reference pointing at a redacted value.
 */
const relinkSanitizedValue = (
    value: unknown,
    seen: WeakMap<object, unknown>,
    state: RelinkState,
    visited: WeakSet<object>,
): unknown => {
    if (typeof value !== 'object' || value === null) {
        return value;
    }

    const redacted = seen.has(value) ? seen.get(value) as unknown : value;

    if (typeof redacted !== 'object' || redacted === null || visited.has(redacted)) {
        return redacted;
    }

    visited.add(redacted);

    return rewriteContainer(redacted, seen, (slot) => {
        const sanitizedSlot = relinkSanitizedValue(slot, seen, state, visited);

        // `Object.is` treats two `NaN` values as equal, so a `NaN` slot does
        // not keep the relinking loop running.
        if (!Object.is(sanitizedSlot, slot)) {
            state.isChanged = true;
        }

        return sanitizedSlot;
    });
};

/**
 * Points every reference in a sanitized graph at the redacted value of its
 * target.
 *
 * The sanitizing pass can reach a reference to a container before it knows
 * that the container must be copied: a reference in a cycle is processed
 * before the redacted value of the target exists, and a container can need a
 * copy only because a nested reference changed. The pass repeats until no
 * reference changes, because a changed reference can make a frozen container
 * need a copy too.
 *
 * @param value Sanitized graph.
 * @param seen Redacted value of each processed object.
 *
 * @returns Sanitized graph with every reference pointing at a redacted value.
 */
const relinkSanitizedGraph = (value: unknown, seen: WeakMap<object, unknown>): unknown => {
    let root = value;
    const state: RelinkState = { isChanged: true };

    while (state.isChanged) {
        state.isChanged = false;

        root = relinkSanitizedValue(root, seen, state, new WeakSet());
    }

    return root;
};

/**
 * Removes URL credentials from an error message, stack, and properties.
 *
 * The dependency handles nested errors, frozen properties, and a known download
 * URL. The compiler's text pass then covers unknown scheme-less values too. A
 * non-`Error` value stays unchanged: `execFileSync` throws only `Error`
 * instances. A frozen container that needs no change keeps its identity, and
 * one that does becomes a mutable copy; a reference that points back into the
 * graph is moved to the copy, so a cycle cannot keep a reference to an
 * original with credentials.
 *
 * A known URL with an authority component can contain `name:value@` as path
 * data, so it does not go through the known-URL path scan. The text pass
 * removes its authority credentials and keeps the path data.
 *
 * @param error Error to sanitize.
 * @param knownUrl Download URL whose credentials can contain any character.
 *
 * @returns Sanitized error or the original value when it is not an `Error`.
 */
export const sanitizeError = (error: unknown, knownUrl?: string): unknown => {
    if (!(error instanceof Error)) {
        return error;
    }

    const knownUrlForRedaction = knownUrl !== undefined && !isUrlWithAuthority(knownUrl)
        ? knownUrl
        : undefined;
    const seen = new WeakMap<object, unknown>();
    const sanitized = sanitizeErrorValue(redactErrorCredentials(error, knownUrlForRedaction), seen);

    return relinkSanitizedGraph(sanitized, seen);
};

/**
 * Sanitizes an error from a download.
 *
 * A scheme-less source needs the known-URL pass for passwords with leading
 * whitespace. A URL with a scheme can contain `name:value@` as path data, so
 * the known-URL path scan must not change it.
 *
 * @param url Download URL.
 * @param error Error thrown by the download.
 *
 * @returns Sanitized error.
 */
const sanitizeDownloadError = (url: string, error: unknown): unknown => sanitizeError(
    error,
    isUrlWithAuthority(url) ? undefined : url,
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
