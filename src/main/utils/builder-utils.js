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
 * Modifies string to handle domains without rule markers
 *
 * @param {string} rule - Rule in base adblock syntax.
 * @returns {string} - Domain without base rule markers.
 */
const removeRuleMarkers = (rule) => rule
    .replace(RuleMasks.MASK_BASE_RULE, '')
    .replace(RuleMasks.MASK_RULE_SEPARATOR, '');

/**
 * Checks if the line is in base rule style syntax with no modifier, i.e.,
 * starts with `||` and ends with `^`.
 *
 * @param {string} rule - Rule to check.
 * @returns {boolean} - True if the rule is in base rule style syntax.
 */
const shouldOptimize = (rule) => {
    return rule.startsWith(RuleMasks.MASK_BASE_RULE)
        && rule.endsWith(RuleMasks.MASK_RULE_SEPARATOR);
};

/**
 * Returns the top level domain of the given domain.
 *
 * @param {string} domain Domain to get the top level domain from.
 *
 * @returns {string} Top level domain.
 */
const getTopLevelDomain = (domain) => {
    const parsedDomain = parse(domain).domain;
    return typeof parsedDomain === 'string' ? parsedDomain : domain;
};

/**
 * Finds the widest domains in the given list.
 *
 * @param {Set<string>} domains Set of domains to find the widest domains from.
 *
 * @returns {Set<string>} Set of widest domains.
 *
 * @example
 * - example.com, sub1.example.com, abc.sub2.example.com -> example.com
 * - example.org, example.com -> example.org, example.com
 */
const findWidestDomains = (domains) => {
    const sortedDomains = [...domains].sort((a, b) => {
        return a.split(DOT).length - b.split(DOT).length;
    });

    const result = new Set();

    sortedDomains.forEach((domain) => {
        let isSubdomain = false;
        result.forEach((parent) => {
            if (domain.endsWith(`${DOT}${parent}`)) {
                isSubdomain = true;
            }
        });

        if (!isSubdomain) {
            result.add(domain);
        }
    });

    return result;
};

/**
 * Checks whether a domain is a subdomain of one of the given wider domains.
 *
 * @param {string} domain Domain to check.
 * @param {Set<string>} widerDomains Set of wider domains.
 *
 * @returns {boolean} `true` if `domain` is a subdomain of a wider domain.
 */
const isCoveredByWiderDomain = (domain, widerDomains) => {
    let isCovered = false;

    widerDomains.forEach((widerDomain) => {
        if (domain.endsWith(`${DOT}${widerDomain}`)) {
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
    const rawDomainsToOptimize = new Set();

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

        const rawDomain = removeRuleMarkers(line);
        rawDomainsToOptimize.add(rawDomain);
    });

    /**
     * Map of tld for all raw domains
     * @type {Map<string, Set<string>>}
     *
     * It is needed to group rawDomains by top level domain
     * so groups of related rawDomains can be optimized in parallel.
     */
    const topDomainsMap = new Map();

    rawDomainsToOptimize.forEach((rawDomain) => {
        const topLevelDomain = getTopLevelDomain(rawDomain);

        if (!topDomainsMap.has(topLevelDomain)) {
            topDomainsMap.set(topLevelDomain, new Set([rawDomain]));
        } else {
            topDomainsMap.get(topLevelDomain).add(rawDomain);
        }
    });

    /**
     * Map of the widest domains for each top level domain group.
     *
     * A hinted rule must be compared only with the wider domains of its own
     * group, as `findWidestDomains()` does.
     *
     * @type {Map<string, Set<string>>}
     */
    const widerDomainsByTopLevelDomain = new Map();

    topDomainsMap.forEach((rawDomains, topLevelDomain) => {
        widerDomainsByTopLevelDomain.set(topLevelDomain, findWidestDomains(rawDomains));
    });

    // return lines in the order they were given
    return filterWithHints(lines, (line, index) => {
        if (linesToSkipOptimization.has(line) || keptRuleIndexes.has(index)) {
            return true;
        }

        const domain = removeRuleMarkers(line);
        const topLevelDomain = getTopLevelDomain(domain);
        const widerDomains = widerDomainsByTopLevelDomain.get(topLevelDomain);

        if (!widerDomains) {
            // Only hinted rules can lack a group: every unhinted optimizable
            // rule creates one for its own top level domain.
            return true;
        }

        if (widerDomains.has(domain)) {
            return true;
        }

        return hintedRuleIndexes.has(index) && !isCoveredByWiderDomain(domain, widerDomains);
    });
};
