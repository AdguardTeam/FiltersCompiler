import path from 'node:path';

import {
    FiltersDownloader,
    resolveIncludePath,
    stripUrlCredentials,
    type DefinedExpressions,
} from '@adguard/filters-downloader';

/**
 * Preprocessor include directive prefix.
 */
const INCLUDE_DIRECTIVE = '!#include';

/**
 * Preprocessor conditional directive prefixes.
 */
const CONDITION_START_DIRECTIVE = '!#if';
const CONDITION_END_DIRECTIVE = '!#endif';

/**
 * Absolute external URL, including protocol-relative URLs. `file://` URLs are
 * excluded because they have no usable URL origin.
 */
const ABSOLUTE_EXTERNAL_URL = /^(?!file)(?:[a-z]+:)?\/\//i;

/**
 * Absolute URL with a scheme. Used to detect a remote default origin.
 */
const ABSOLUTE_URL = /^[a-z]+:\/\//i;

/**
 * Error thrown when a remote preprocessor `!#include` cannot be resolved.
 */
export class RemoteIncludeError extends Error {
    /**
     * Redacted URL of the include directive that failed to resolve.
     *
     * The error becomes the `cause` of the build error, and a console
     * inspection prints the own properties of a cause, so the userinfo
     * component must not stay here.
     */
    public readonly url: string;

    /**
     * Creates a remote include error.
     *
     * @param url URL of the include directive that failed to resolve.
     * @param cause Underlying error.
     */
    constructor(url: string, cause: unknown) {
        const sanitizedUrl = stripUrlCredentials(url);
        const reason = cause instanceof Error ? cause.message : String(cause);
        super(`Error resolving remote include '${sanitizedUrl}': ${reason}`);
        this.name = 'RemoteIncludeError';
        this.url = sanitizedUrl;
    }
}

/**
 * Returns the absolute external URL from a preprocessor include directive line.
 *
 * @param line Line to check.
 *
 * @returns Include URL or `null` if the line is not a remote include.
 */
export const getRemoteIncludeUrl = (line: string): string | null => {
    const trimmedLine = line.trim();

    if (!trimmedLine.startsWith(INCLUDE_DIRECTIVE)) {
        return null;
    }

    const url = trimmedLine.substring(INCLUDE_DIRECTIVE.length).trim();

    return ABSOLUTE_EXTERNAL_URL.test(url) ? url : null;
};

/**
 * Checks if a line is a preprocessor include directive.
 *
 * @param line Line to check.
 *
 * @returns `true` if the trimmed line starts with `!#include`.
 */
export const isIncludeDirective = (line: string): boolean => line.trim().startsWith(INCLUDE_DIRECTIVE);

/**
 * Returns the target of a preprocessor include directive line.
 *
 * @param line Include directive line.
 *
 * @returns Trimmed target of the directive.
 */
const getIncludeTarget = (line: string): string => line.trim().substring(INCLUDE_DIRECTIVE.length).trim();

/**
 * Checks if a local include target has a scheme-less userinfo component.
 *
 * The downloader rejects such a target before it resolves the path, so a
 * deferred line with this target must stay unchanged: the rejection must still
 * happen before any file access.
 *
 * @param target Include target.
 *
 * @returns `true` if the target starts with a scheme-less userinfo component.
 */
const isSchemalessUserinfoTarget = (target: string): boolean => /^[^/\\?#]*:[^/\\?#]*@/.test(target);

/**
 * Rewrites a deferred include target against the origin that resolves it later.
 *
 * A local target must resolve to the same file from the filter directory as it
 * would from the origin of the included body. A relative target in a remote
 * body must become an absolute URL. A target outside the original directory is
 * dropped, as the downloader would drop it.
 *
 * @param line Include directive line.
 * @param defaultOrigin Origin of the included body.
 * @param deferredOrigin Origin that resolves the deferred directive later.
 *
 * @returns Deferred directive line, or `null` when the downloader would drop
 * the target.
 */
const deferIncludeLine = (
    line: string,
    defaultOrigin: string,
    deferredOrigin?: string,
): string | null => {
    const trimmedLine = line.trim();

    if (deferredOrigin === undefined || deferredOrigin === defaultOrigin) {
        return trimmedLine;
    }

    const target = getIncludeTarget(trimmedLine);

    // An absolute URL and a scheme-less userinfo target resolve or fail the
    // same way from any origin.
    if (ABSOLUTE_EXTERNAL_URL.test(target) || isSchemalessUserinfoTarget(target)) {
        return trimmedLine;
    }

    const resolvedTarget = resolveIncludePath(target, defaultOrigin);

    if (resolvedTarget === null) {
        return null;
    }

    if (ABSOLUTE_EXTERNAL_URL.test(defaultOrigin)) {
        return `${INCLUDE_DIRECTIVE} ${resolvedTarget}`;
    }

    const absoluteTarget = path.resolve(defaultOrigin, resolvedTarget);
    const relativeTarget = path.relative(deferredOrigin, absoluteTarget);

    return `${INCLUDE_DIRECTIVE} ${relativeTarget}`;
};

/**
 * Options for include resolution.
 */
export interface ResolveIncludesOptions {
    /**
     * The default origin comes from a remote `@include` URL. The caller must
     * set this flag because a remote URL with no path cannot be parsed into a
     * valid origin.
     */
    remoteOrigin?: boolean;

    /**
     * Leave a remote `!#include` in place for a later resolution after the
     * conditions are resolved. The caller must set this flag for a single line
     * that belongs to a conditional block.
     */
    deferRemoteIncludes?: boolean;

    /**
     * Leave any `!#include` inside a conditional block in place, both remote
     * and local, for a later resolution after the conditions are resolved. The
     * caller must set this flag for an `@include` body, so an inactive platform
     * never fetches the target.
     */
    deferConditionalIncludes?: boolean;

    /**
     * Origin that resolves a deferred include later. The target of a deferred
     * include is rewritten against this origin, so it resolves to the same file
     * or URL as it would from the origin of the included body.
     */
    deferredOrigin?: string;
}

/**
 * Resolves preprocessor `!#include` directives.
 *
 * When the default origin is a local path, an absolute external include uses
 * its own origin, so the include validation accepts it and relative nested
 * includes resolve against the remote directory. All other lines use the
 * default origin. A remote include inside a conditional block is left in place
 * for the caller to resolve after the conditions, so an inactive branch is
 * never fetched. With `deferConditionalIncludes`, a local include inside a
 * conditional block is left in place too. A deferred target is rewritten
 * against `deferredOrigin`, so it resolves to the same file or URL later.
 * When the default origin is a remote URL, the directives are delegated
 * unchanged, so the downloader keeps its same-origin validation, unless
 * `deferConditionalIncludes` requires a walk over the lines.
 *
 * @param lines Lines with rules and preprocessor directives.
 * @param defaultOrigin Origin for local and relative includes.
 * @param definedExpressions Defined expressions for condition resolution.
 * @param options Resolution options.
 *
 * @returns Resolved lines in the original order.
 *
 * @throws {RemoteIncludeError} If a local-path remote include cannot be resolved.
 */
export const resolveIncludes = async (
    lines: string[],
    defaultOrigin: string,
    definedExpressions?: DefinedExpressions,
    options?: ResolveIncludesOptions,
): Promise<string[]> => {
    const isRemoteOrigin = options?.remoteOrigin ?? ABSOLUTE_URL.test(defaultOrigin);

    if (isRemoteOrigin && !options?.deferConditionalIncludes) {
        return FiltersDownloader.resolveIncludes(lines, defaultOrigin, definedExpressions);
    }

    let result: string[] = [];
    let batch: string[] = [];
    let conditionDepth = 0;

    const resolveBatch = async (): Promise<void> => {
        if (batch.length === 0) {
            return;
        }

        const resolved = await FiltersDownloader.resolveIncludes(batch, defaultOrigin, definedExpressions);
        result = result.concat(resolved);
        batch = [];
    };

    // eslint-disable-next-line no-restricted-syntax
    for (const line of lines) {
        const trimmedLine = line.trim();
        const remoteUrl = getRemoteIncludeUrl(trimmedLine);
        const includeDirective = isIncludeDirective(trimmedLine);

        if (!includeDirective) {
            if (trimmedLine.startsWith(CONDITION_START_DIRECTIVE)) {
                conditionDepth += 1;
            } else if (trimmedLine.startsWith(CONDITION_END_DIRECTIVE)) {
                conditionDepth = Math.max(0, conditionDepth - 1);
            }

            batch.push(trimmedLine);
            continue;
        }

        // The generator resolves a conditional include after the per-platform
        // conditions: this keeps an inactive branch out of the network and does
        // not stop the build for platforms that never use the include.
        // See https://github.com/AdguardTeam/FiltersCompiler/issues/84.
        const shouldDefer = remoteUrl
            ? Boolean(options?.deferRemoteIncludes) || conditionDepth > 0
            : Boolean(options?.deferConditionalIncludes) && conditionDepth > 0;

        if (shouldDefer) {
            // eslint-disable-next-line no-await-in-loop
            await resolveBatch();

            const deferredLine = deferIncludeLine(trimmedLine, defaultOrigin, options?.deferredOrigin);

            if (deferredLine !== null) {
                result.push(deferredLine);
            }
            continue;
        }

        if (!remoteUrl) {
            // A local include is resolved together with the surrounding lines,
            // so the downloader keeps its containment check and error context.
            batch.push(trimmedLine);
            continue;
        }

        // eslint-disable-next-line no-await-in-loop
        await resolveBatch();

        try {
            // A remote body keeps its same-origin validation: the include must
            // stay on the origin of the containing file.
            const includeOrigin = isRemoteOrigin
                ? defaultOrigin
                : FiltersDownloader.getFilterUrlOrigin(remoteUrl);

            // eslint-disable-next-line no-await-in-loop
            const resolved = await FiltersDownloader.resolveIncludes(
                [trimmedLine],
                includeOrigin,
                definedExpressions,
            );
            result = result.concat(resolved);
        } catch (e) {
            throw new RemoteIncludeError(remoteUrl, e);
        }
    }

    await resolveBatch();

    return result;
};
