/**
 * Prefix of the internal comment that carries the metadata of a deferred
 * include. The generator removes the comment before it writes platform output.
 */
export const DEFERRED_INCLUDE_MARKER = '! [FiltersCompilerDeferredInclude] ';

/**
 * Prefix of the internal comments that delimit the content of an `@include`
 * body whose optimization runs after its deferred includes are resolved.
 */
export const DEFERRED_INCLUDE_GROUP_MARKER = '! [FiltersCompilerDeferredIncludeGroup] ';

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
 * Checks if a line is a deferred include group marker.
 *
 * @param line Line to check.
 *
 * @returns `true` if the trimmed line starts with the group marker prefix.
 */
export const isDeferredIncludeGroupMarker = (line: string): boolean => {
    return line.trim().startsWith(DEFERRED_INCLUDE_GROUP_MARKER);
};

/**
 * Checks if a line is any deferred include metadata marker.
 *
 * @param line Line to check.
 *
 * @returns `true` if the line is a deferred include or group marker.
 */
export const isDeferredIncludeMetadataMarker = (line: string): boolean => {
    return isDeferredIncludeMarker(line) || isDeferredIncludeGroupMarker(line);
};

/**
 * Removes deferred include metadata marker lines from content.
 *
 * @param lines Lines to process.
 *
 * @returns Lines without marker lines.
 */
export const stripDeferredIncludeMarkers = (lines: string[]): string[] => {
    return lines.filter((line) => {
        if (isDeferredIncludeMetadataMarker(line)) {
            return false;
        }

        // `/addModifiers` turns a host-file `#` comment into a `!` comment.
        // Remove marker-like lines in that form before options run too.
        const trimmedLine = line.trim();
        if (trimmedLine.startsWith('#')) {
            return !isDeferredIncludeMetadataMarker(`!${trimmedLine.substring(1)}`);
        }

        return true;
    });
};
