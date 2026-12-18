import {
    FiltersDownloader,
    stripUrlCredentials,
    type DefinedExpressions,
} from '@adguard/filters-downloader';

import {
    DEFERRED_INCLUDE_GROUP_MARKER,
    DEFERRED_INCLUDE_MARKER,
} from './deferred-include-marker';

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
 * An `@include` directive option that must apply to a deferred include.
 */
export interface DeferredIncludeOption {
    /**
     * Option name.
     */
    name: string;

    /**
     * Option value.
     */
    value: boolean | string;
}

/**
 * Metadata of a deferred include.
 *
 * The compile stage writes the metadata as an internal comment before the
 * directive. The generator reads it, resolves the directive with the original
 * origin, and removes the comment.
 */
export interface DeferredIncludeMetadata {
    /**
     * Origin used to resolve the directive. For a local origin this is a path
     * relative to the filter directory. For a remote origin this is the
     * credential-free origin URL.
     */
    origin: string;

    /**
     * `true` when the origin is a remote URL.
     */
    remoteOrigin: boolean;

    /**
     * Options of the parent `@include` directive.
     */
    options: DeferredIncludeOption[];

    /**
     * Hint line directly before the directive inside the included body.
     */
    previousLine?: string;
}

/**
 * Metadata of a deferred include group.
 */
export interface DeferredIncludeGroupMetadata {
    /**
     * `true` for the group end marker.
     */
    end: boolean;

    /**
     * Options applied after the deferred includes in the group resolve.
     */
    options: DeferredIncludeOption[];
}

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
 * Creates the internal comment that carries deferred include metadata.
 *
 * @param metadata Deferred include metadata.
 *
 * @returns Marker comment line.
 */
export const createDeferredIncludeMarker = (metadata: DeferredIncludeMetadata): string => {
    return `${DEFERRED_INCLUDE_MARKER}${JSON.stringify(metadata)}`;
};

/**
 * Checks if a parsed value is a valid deferred include option.
 *
 * @param value Parsed value.
 *
 * @returns `true` if the value has a string name and a boolean or string value.
 */
const isDeferredIncludeOption = (value: unknown): value is DeferredIncludeOption => {
    if (typeof value !== 'object' || value === null) {
        return false;
    }

    const option = value as Partial<DeferredIncludeOption>;

    return typeof option.name === 'string'
        && (typeof option.value === 'boolean' || typeof option.value === 'string');
};

/**
 * Reads deferred include metadata from an internal comment.
 *
 * @param line Line to check.
 *
 * @returns Metadata, or `null` if the line is not a valid marker comment.
 */
export const parseDeferredIncludeMarker = (line: string): DeferredIncludeMetadata | null => {
    const trimmedLine = line.trim();

    if (!trimmedLine.startsWith(DEFERRED_INCLUDE_MARKER)) {
        return null;
    }

    try {
        const parsed: unknown = JSON.parse(trimmedLine.substring(DEFERRED_INCLUDE_MARKER.length));

        if (
            typeof parsed !== 'object'
            || parsed === null
            || typeof (parsed as DeferredIncludeMetadata).origin !== 'string'
            || typeof (parsed as DeferredIncludeMetadata).remoteOrigin !== 'boolean'
            || !Array.isArray((parsed as DeferredIncludeMetadata).options)
        ) {
            return null;
        }

        const metadata = parsed as DeferredIncludeMetadata;

        if (!metadata.options.every(isDeferredIncludeOption)) {
            return null;
        }

        if (metadata.previousLine !== undefined && typeof metadata.previousLine !== 'string') {
            return null;
        }

        return metadata;
    } catch {
        return null;
    }
};

/**
 * Creates the group start marker for deferred include options.
 *
 * @param options Options applied after the deferred includes resolve.
 *
 * @returns Group start marker line.
 */
export const createDeferredIncludeGroupStartMarker = (options: DeferredIncludeOption[]): string => {
    return `${DEFERRED_INCLUDE_GROUP_MARKER}${JSON.stringify({ end: false, options })}`;
};

/**
 * Creates the group end marker.
 *
 * @returns Group end marker line.
 */
export const createDeferredIncludeGroupEndMarker = (): string => {
    return `${DEFERRED_INCLUDE_GROUP_MARKER}${JSON.stringify({ end: true, options: [] })}`;
};

/**
 * Reads deferred include group metadata from an internal comment.
 *
 * @param line Line to check.
 *
 * @returns Group metadata, or `null` if the line is not a valid group marker.
 */
export const parseDeferredIncludeGroupMarker = (line: string): DeferredIncludeGroupMetadata | null => {
    const trimmedLine = line.trim();

    if (!trimmedLine.startsWith(DEFERRED_INCLUDE_GROUP_MARKER)) {
        return null;
    }

    try {
        const parsed: unknown = JSON.parse(trimmedLine.substring(DEFERRED_INCLUDE_GROUP_MARKER.length));

        if (
            typeof parsed !== 'object'
            || parsed === null
            || typeof (parsed as DeferredIncludeGroupMetadata).end !== 'boolean'
            || !Array.isArray((parsed as DeferredIncludeGroupMetadata).options)
        ) {
            return null;
        }

        const metadata = parsed as DeferredIncludeGroupMetadata;

        if (!metadata.options.every(isDeferredIncludeOption)) {
            return null;
        }

        return metadata;
    } catch {
        return null;
    }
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
     * never fetches the target. A `false` value turns off conditional deferral
     * for remote includes too, so the caller can resolve them eagerly.
     */
    deferConditionalIncludes?: boolean;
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
 * conditional block is left in place too. The caller that sets
 * `deferConditionalIncludes` must write the origin and the options next to the
 * deferred directive, so the later resolution keeps them.
 *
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
            ? options?.deferConditionalIncludes !== false
                && (Boolean(options?.deferRemoteIncludes) || conditionDepth > 0)
            : Boolean(options?.deferConditionalIncludes) && conditionDepth > 0;

        if (shouldDefer) {
            // eslint-disable-next-line no-await-in-loop
            await resolveBatch();
            result.push(trimmedLine);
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
