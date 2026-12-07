import { parse } from 'tldts';

import {
    RuleMasks,
    filterWithHints,
    hasHint,
    isHint,
    NOT_OPTIMIZED_HINT,
} from '../rule/rule-masks';

const DOT = '.';

/**
 * Removes the base rule markers from a filter line.
 *
 * Expects a line that `shouldOptimize()` accepts: the leading `||` and the
 * trailing `^` are removed by position, so a `^` inside the path is kept.
 *
 * @param {string} line - Filter line in base adblock syntax.
 * @returns {string} - Rule body: the line without the leading `||` and the
 * trailing `^`. The body can contain a path.
 */
const getRuleBody = (line) => line.slice(
    RuleMasks.MASK_BASE_RULE.length,
    -RuleMasks.MASK_RULE_SEPARATOR.length,
);

/**
 * Checks if the line is in base rule style syntax with no modifier, i.e.,
 * starts with `||` and ends with `^`.
 *
 * @param {string} line - Filter line to check.
 * @returns {boolean} - True if the line is in base rule style syntax.
 */
const shouldOptimize = (line) => {
    return line.startsWith(RuleMasks.MASK_BASE_RULE)
        && line.endsWith(RuleMasks.MASK_RULE_SEPARATOR);
};

/**
 * Returns the key that groups rule bodies by their registrable domain.
 *
 * @param {string} ruleBody - Rule body to get the group key from.
 *
 * @returns {string} - Registrable domain (eTLD+1) of the rule body, or the
 * rule body itself if `tldts` cannot parse a domain, for example, for an IP
 * address or a single-label host.
 */
const getDomainGroupKey = (ruleBody) => {
    const registrableDomain = parse(ruleBody).domain;
    return typeof registrableDomain === 'string' ? registrableDomain : ruleBody;
};

/**
 * Finds the widest rule bodies in the given set.
 *
 * The function drops a rule body if it ends with a dot and a body that is
 * already kept. For example, `example.com`, `sub1.example.com` and
 * `abc.sub2.example.com` give `example.com`.
 *
 * This is a string suffix test, not a subdomain test. The function compares a
 * body that contains a path by its end too.
 *
 * @param {Set<string>} ruleBodies - Set of rule bodies to find the widest
 * bodies from.
 *
 * @returns {Set<string>} - Set of widest rule bodies.
 *
 * @example
 * - example.com, sub1.example.com, abc.sub2.example.com -> example.com
 * - example.org, example.com -> example.org, example.com
 */
const findWidestRuleBodies = (ruleBodies) => {
    const sortedBodies = [...ruleBodies].sort((a, b) => {
        return a.split(DOT).length - b.split(DOT).length;
    });

    const widestBodies = new Set();

    sortedBodies.forEach((ruleBody) => {
        let isCovered = false;
        widestBodies.forEach((parentBody) => {
            if (ruleBody.endsWith(`${DOT}${parentBody}`)) {
                isCovered = true;
            }
        });

        if (!isCovered) {
            widestBodies.add(ruleBody);
        }
    });

    return widestBodies;
};

/**
 * Checks if a rule body ends with a dot and one of the given widest rule
 * bodies.
 *
 * @param {string} ruleBody - Rule body to check.
 * @param {Set<string>} widestBodies - Set of widest rule bodies.
 *
 * @returns {boolean} - `true` if `ruleBody` is covered by one of the widest
 * rule bodies.
 */
const isCoveredByWiderBody = (ruleBody, widestBodies) => {
    let isCovered = false;

    widestBodies.forEach((widerBody) => {
        if (ruleBody.endsWith(`${DOT}${widerBody}`)) {
            isCovered = true;
        }
    });

    return isCovered;
};

/**
 * Removes redundant rules from lines
 * @param {string[]} lines - An array of text lines.
 * @returns {string[]} - An array of of text lines with redundant rules removed.
 */
export const optimizeDomainBlockingRules = async (lines) => {
    const linesToSkipOptimization = new Set();
    const hintedRuleIndexes = new Set();
    const keptRuleIndexes = new Set();
    const ruleBodiesToOptimize = new Set();

    let pendingHint = null;

    lines.forEach((line, index) => {
        if (isHint(line)) {
            pendingHint = line;
            return;
        }

        const hint = pendingHint;
        pendingHint = null;

        if (!shouldOptimize(line)) {
            linesToSkipOptimization.add(line);
            return;
        }

        // `NOT_OPTIMIZED` asks to keep the rule. Other hints mark where the
        // rule exists or how to process it, so such a rule may still be
        // dropped when an unhinted wider rule covers it.
        if (hint && hasHint(hint, NOT_OPTIMIZED_HINT)) {
            keptRuleIndexes.add(index);
            return;
        }

        // A hinted rule may not exist on every platform, so it must not make
        // other rules redundant. It is still kept unless an unhinted wider
        // rule covers it.
        if (hint) {
            hintedRuleIndexes.add(index);
            return;
        }

        const ruleBody = getRuleBody(line);
        ruleBodiesToOptimize.add(ruleBody);
    });

    /**
     * Rule bodies grouped by their domain group key.
     *
     * @type {Map<string, Set<string>>}
     *
     * A hinted rule must be compared only with the rule bodies of its own
     * group. Therefore the groups are built before the lines are filtered.
     */
    const ruleBodiesByGroup = new Map();

    ruleBodiesToOptimize.forEach((ruleBody) => {
        const groupKey = getDomainGroupKey(ruleBody);

        if (!ruleBodiesByGroup.has(groupKey)) {
            ruleBodiesByGroup.set(groupKey, new Set([ruleBody]));
        } else {
            ruleBodiesByGroup.get(groupKey).add(ruleBody);
        }
    });

    /**
     * Map of the widest rule bodies for each group.
     *
     * A hinted rule must be compared only with the widest rule bodies of its
     * own group, as `findWidestRuleBodies()` does.
     *
     * @type {Map<string, Set<string>>}
     */
    const widestBodiesByGroup = new Map();

    ruleBodiesByGroup.forEach((ruleBodies, groupKey) => {
        widestBodiesByGroup.set(groupKey, findWidestRuleBodies(ruleBodies));
    });

    // return lines in the order they were given
    return filterWithHints(lines, (line, index) => {
        if (linesToSkipOptimization.has(line) || keptRuleIndexes.has(index)) {
            return true;
        }

        const ruleBody = getRuleBody(line);
        const groupKey = getDomainGroupKey(ruleBody);
        const widestBodies = widestBodiesByGroup.get(groupKey);

        if (!widestBodies) {
            // Only hinted rules can lack a group: every unhinted optimizable
            // rule creates one for its own group key.
            return true;
        }

        if (widestBodies.has(ruleBody)) {
            return true;
        }

        return hintedRuleIndexes.has(index) && !isCoveredByWiderBody(ruleBody, widestBodies);
    });
};
