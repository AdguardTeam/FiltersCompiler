const COMMENT_PREFIX = '!';
const HINT_PREFIX = '!+';

/**
 * Checks whether a line of a built filter is a rule line.
 *
 * @param {string} line Line of a built filter.
 * @returns {boolean} `true` if the line is not empty and does not start with `!`.
 */
const isRuleLine = (line) => line.trim() !== '' && !line.startsWith(COMMENT_PREFIX);

/**
 * Splits built filter content into lines.
 *
 * @param {string} content Content of a built filter.
 * @returns {string[]} Lines of the filter.
 */
export const splitOutput = (content) => content.split(/\r?\n/);

/**
 * Returns the rule lines of a built filter.
 *
 * @param {string[]} lines Lines of a built filter.
 * @returns {string[]} Rule lines without comments, hints, and empty lines.
 */
export const getRules = (lines) => lines.filter(isRuleLine);

/**
 * Returns the hint lines of a built filter.
 *
 * @param {string[]} lines Lines of a built filter.
 * @returns {string[]} Hint lines.
 */
export const getHints = (lines) => lines.filter((line) => line.startsWith(HINT_PREFIX));

/**
 * Returns hints that do not modify a rule.
 *
 * A hint modifies only the next rule line. A hint is orphan when the next line
 * is missing, empty, or is not a rule line, such as another hint or a comment.
 *
 * @param {string[]} lines Lines of a built filter.
 * @returns {string[]} Orphan hint lines.
 */
export const getOrphanHints = (lines) => lines.filter((line, index) => {
    if (!line.startsWith(HINT_PREFIX)) {
        return false;
    }

    const nextLine = lines[index + 1];
    return nextLine === undefined || !isRuleLine(nextLine);
});
