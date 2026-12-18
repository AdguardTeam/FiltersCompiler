/**
 * Prefix of the internal comment that carries the metadata of a deferred
 * include. The generator removes the comment before it writes platform output.
 */
export const DEFERRED_INCLUDE_MARKER = '! [FiltersCompilerDeferredInclude] ';

/**
 * Checks if a line is a deferred include metadata marker.
 *
 * @param line Line to check.
 *
 * @returns `true` if the trimmed line starts with the marker prefix.
 */
export const isDeferredIncludeMarker = (line: string): boolean => {
    return line.trim().startsWith(DEFERRED_INCLUDE_MARKER);
};

/**
 * Removes deferred include metadata marker lines from content.
 *
 * @param lines Lines to process.
 *
 * @returns Lines without marker lines.
 */
export const stripDeferredIncludeMarkers = (lines: string[]): string[] => {
    return lines.filter((line) => !isDeferredIncludeMarker(line));
};
