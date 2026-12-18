import path from 'node:path';

import {
    RuleMasks,
    hasHint,
    isHint,
    SPACE,
    HINT_MASK,
    NOT_OPTIMIZED_HINT,
} from '../rule/rule-masks.js';
import { logger } from './log';
import { isDeferredIncludeMetadataMarker } from './deferred-include-marker.js';
import { exclude } from './rule-exclusions';
import { optimizeDomainBlockingRules } from './builder-utils.js';

/**
 * Include directive option names.
 */
export const STRIP_COMMENTS_OPTION = 'stripComments';
export const OPTIMIZE_DOMAIN_BLOCKING_RULES = 'optimizeDomainBlockingRules';
export const NOT_OPTIMIZED_OPTION = 'notOptimized';
export const EXCLUDE_OPTION = 'exclude';
export const ADD_MODIFIERS_OPTION = 'addModifiers';
export const IGNORE_TRUST_LEVEL_OPTION = 'ignoreTrustLevel';

const NOT_OPTIMIZED_SUFFIX = `${SPACE}${NOT_OPTIMIZED_HINT}`;
const NOT_OPTIMIZED_HINT_LINE = `${HINT_MASK}${NOT_OPTIMIZED_HINT}`;

/**
 * An `@include` directive option.
 */
export interface IncludeOption {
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
 * Removes comments from lines.
 *
 * @param lines Lines to process.
 *
 * @returns Lines without comment lines.
 */
export const stripComments = (lines: string[]): string[] => {
    logger.info('Stripping comments..');

    return lines.filter((line, pos) => {
        if (pos > 0 && lines[pos - 1].startsWith(RuleMasks.MASK_HINT)) {
            return true;
        }

        if (
            line.startsWith(RuleMasks.MASK_HINT)
            || line.startsWith(RuleMasks.MASK_DIRECTIVES)
            || isDeferredIncludeMetadataMarker(line)
        ) {
            return true;
        }

        return !line.startsWith(RuleMasks.MASK_COMMENT);
    });
};

/**
 * Adds not optimized hints.
 *
 * A hint applies only to the line that immediately follows it, so consumers
 * read it from the line right before the rule. The token is appended to an
 * existing hint line only when that line directly precedes the rule: a blank
 * line or a comment between them detaches the hint, and a separate hint line
 * is inserted instead.
 *
 * Lines are classified by their trimmed text: this runs on included lines that
 * `compile()` trims only later, so indentation must not hide a hint or a blank
 * line.
 *
 * @param lines Lines to process.
 *
 * @returns Lines with the hints added.
 */
export const addNotOptimizedHints = (lines: string[]): string[] => {
    logger.info('Adding hints..');

    const result: string[] = [];
    let previousLine: string | null = null;

    lines.forEach((line) => {
        const trimmedLine = line.trim();

        if (!trimmedLine) {
            previousLine = trimmedLine;
            return;
        }

        const isRule = !trimmedLine.startsWith(RuleMasks.MASK_COMMENT);
        const isHinted = isHint(previousLine);
        const alreadyMarked = hasHint(previousLine, NOT_OPTIMIZED_HINT);

        if (isRule) {
            if (!isHinted) {
                result.push(NOT_OPTIMIZED_HINT_LINE);
            } else if (!alreadyMarked) {
                const hintIndex = result.length - 1;
                result[hintIndex] = `${result[hintIndex]}${NOT_OPTIMIZED_SUFFIX}`;
            }
        }

        result.push(line);
        previousLine = trimmedLine;
    });

    return result;
};

/**
 * Adds or updates modifiers in each line of the given array of lines.
 *
 * @param lines An array of text lines.
 * @param modifiersStr Modifiers as a string to add.
 *
 * @returns An array of modified lines.
 */
const addModifiers = (lines: string[], modifiersStr: string): string[] => {
    return lines.map((line) => {
        // An empty line becomes a comment mask.
        if (!line || line.trim() === '') {
            return RuleMasks.MASK_COMMENT;
        }
        // A host file comment mask becomes a comment mask.
        if (line.startsWith(RuleMasks.MASK_HOST_FILE_COMMENT)) {
            return line.replace(RuleMasks.MASK_HOST_FILE_COMMENT, RuleMasks.MASK_COMMENT);
        }
        // A comment line stays unchanged.
        if (line.startsWith(RuleMasks.MASK_COMMENT)) {
            return line;
        }
        // A rule without modifiers gets the given modifiers appended.
        if (!line.includes('$')) {
            return `${line}$${modifiersStr}`;
        }
        // Existing modifiers are combined with the new ones without duplicates.
        const [rule, existingModifiersStr] = line.split('$');
        const existingModifiers = existingModifiersStr.split(',');
        const newModifiers = modifiersStr.split(',');
        const combinedModifiers = [...new Set([...existingModifiers, ...newModifiers])].join(',');

        return `${rule}$${combinedModifiers}`;
    });
};

/**
 * Checks if the options include `/ignoreTrustLevel`.
 *
 * @param options Include options.
 *
 * @returns `true` if the trust-level check must be skipped.
 */
export const hasIgnoreTrustLevelOption = (options: IncludeOption[]): boolean => {
    return options.some(({ name }) => name === IGNORE_TRUST_LEVEL_OPTION);
};

/**
 * Applies `@include` directive options to included lines.
 *
 * The caller applies the options in the order they appear in the directive.
 * `/ignoreTrustLevel` does not change the lines; the caller must read it with
 * {@link hasIgnoreTrustLevelOption}.
 *
 * @param lines Included lines.
 * @param options Include options.
 * @param filterDir Filter directory for a relative `/exclude` path.
 * @param excluded Collected excluded rules.
 *
 * @returns Lines with the options applied.
 */
export const applyIncludeOptions = async (
    lines: string[],
    options: IncludeOption[],
    filterDir: string,
    excluded: string[],
): Promise<string[]> => {
    let result = lines;

    // eslint-disable-next-line no-restricted-syntax
    for (const { name, value } of options) {
        switch (name) {
            case EXCLUDE_OPTION:
                result = exclude(result, path.join(filterDir, String(value)), excluded);
                break;
            case STRIP_COMMENTS_OPTION:
                result = stripComments(result);
                break;
            case OPTIMIZE_DOMAIN_BLOCKING_RULES:
                // eslint-disable-next-line no-await-in-loop
                result = await optimizeDomainBlockingRules(result);
                break;
            case NOT_OPTIMIZED_OPTION:
                result = addNotOptimizedHints(result);
                break;
            case ADD_MODIFIERS_OPTION:
                result = addModifiers(result, String(value));
                break;
            default:
                break;
        }
    }

    return result;
};
