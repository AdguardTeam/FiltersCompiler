import {
    AdblockSyntaxError,
    CommentParser,
    CosmeticRuleType,
    DomainUtils,
    RuleConverter,
    RuleParser,
    RuleGenerator,
    RuleCategory,
    RegExpUtils,
} from '@adguard/agtree';
import { defaultParserOptions } from '@adguard/agtree/parser';

import { parse } from '@adguard/ecss-tree';

import {
    RuleFactory,
    CosmeticRule,
    NetworkRule,
} from '@adguard/tsurlfilter';
import { getErrorMessage } from '@adguard/logger';

import {
    hasHint,
    filterWithHints,
    NOT_CONVERT_HINT,
    NOT_VALIDATE_HINT,
} from './rule/rule-masks';
import { logger } from './utils/log';
import { validateCssSelector } from './utils/extended-css-validator';

/**
 * @typedef {import('@adguard/agtree').AnyRule} AnyRule
 */

const AFFINITY_DIRECTIVE = '!#safari_cb_affinity'; // used as closing directive
const AFFINITY_DIRECTIVE_OPEN = `${AFFINITY_DIRECTIVE}(`;

/**
 * Push rule with warning message to excluded
 * @param {array} excluded
 * @param {string} warning
 * @param {string} rule
 */
const excludeRule = (excluded, warning, rule) => {
    if (excluded) {
        excluded.push(warning);
        excluded.push(rule);
    }
};

/**
 * @typedef {object} ValidationResult
 * @property {boolean} valid Whether the rule is valid.
 * @property {string|null} error Error message if the rule is invalid.
 */

/**
 * Class to validate filter rules.
 */
class RuleValidator {
    /**
     * Creates validation result for rule.
     *
     * @param {boolean} valid Whether the rule is valid.
     * @param {string} [error] Error message if the rule is invalid.
     */
    static createValidationResult(valid, error) {
        if (error) {
            return { valid, error };
        }

        return { valid, error: null };
    }

    /**
     * Validates regexp pattern.
     *
     * @param {string} pattern Regexp pattern to validate.
     * @param {string} ruleText Rule text.
     *
     * @throws {SyntaxError} If the pattern is invalid, otherwise nothing.
     */
    static validateRegexp(pattern, ruleText) {
        if (!RegExpUtils.isRegexPattern(pattern)) {
            return;
        }

        try {
            // eslint-disable-next-line no-new
            new RegExp(pattern.slice(1, -1));
        } catch {
            throw new SyntaxError(`Rule has invalid regex pattern: "${ruleText}"`);
        }
    }

    /**
     * Validates rule node.
     *
     * @param {AnyRule} ruleNode Rule node to validate.
     * @param {string} [ruleText] Pre-generated rule text.
     * If not provided, generated from rule node.
     *
     * @returns {ValidationResult} Validation result.
     */
    static validate(ruleNode, ruleText) {
        if (ruleNode.category === RuleCategory.Invalid) {
            return RuleValidator.createValidationResult(
                false,
                ruleNode.error.message,
            );
        }

        if (ruleNode.category === RuleCategory.Empty || ruleNode.category === RuleCategory.Comment) {
            return RuleValidator.createValidationResult(true);
        }

        const text = ruleText ?? RuleGenerator.generate(ruleNode);

        try {
            // Validate cosmetic rules
            if (ruleNode.category === RuleCategory.Cosmetic) {
                try {
                    // eslint-disable-next-line no-new
                    new CosmeticRule(text, 0);
                } catch (error) {
                    // HTML filtering rules with unparseable bodies (e.g. `:contains()`
                    // with an unbalanced parenthesis or an unterminated string in the
                    // argument) are kept as-is by the AGTree identity fallback during
                    // conversion. tsurlfilter's CosmeticRule parses the rule body as a
                    // CSS selector list and throws for such rules, but they are valid
                    // in CoreLibs apps (the only consumers of HTML filtering rules),
                    // so we skip the tsurlfilter validation for them.
                    // Only body syntax errors (AdblockSyntaxError) are forgiven;
                    // other errors (e.g. invalid domains) must not be forgiven.
                    if (
                        ruleNode.type !== CosmeticRuleType.HtmlFilteringRule
                        || !(error instanceof AdblockSyntaxError)
                    ) {
                        throw error;
                    }

                    // CosmeticRule throws on the unparseable body before
                    // validating the domains, so forgiving the body syntax
                    // error here would also accept invalid domains (e.g.
                    // `bad..domain$$...`). Validate the domains the same way
                    // CosmeticRule does before forgiving the body error.
                    const invalidDomain = (ruleNode.domains?.children || []).find(
                        ({ value: domain }) => !RegExpUtils.isRegexPattern(domain)
                            && !DomainUtils.isValidDomainOrHostname(domain),
                    );
                    if (invalidDomain) {
                        throw new Error(`'${invalidDomain.value}' is not a valid domain name or regexp pattern`);
                    }

                    // eslint-disable-next-line max-len
                    logger.warn(`Skipped tsurlfilter validation for the HTML filtering rule with unparseable body kept as-is: "${text}"`);
                }
                return RuleValidator.createValidationResult(true);
            }

            // Validate network rules
            const rule = new NetworkRule(text, 0);
            RuleValidator.validateRegexp(rule.getPattern(), text);
        } catch (error) {
            // TODO: add getErrorMessage as a helper
            const message = error instanceof Error ? error.message : String(error);
            const errorMessage = `Error: "${message}" in the rule: "${text}"`;
            return RuleValidator.createValidationResult(false, errorMessage);
        }

        return RuleValidator.createValidationResult(true);

        // TODO: validate host rules
    }
}

/**
 * Universal function for validating CSS context.
 *
 * @param {string} input - string to be validated.
 * @param {string} contextName - context (e.g., 'selectorList', 'declarationList', 'mediaQueryList').
 * @throws {Error} Throws an error if parsing fails.
 */
const validateCssContext = (input, contextName) => {
    parse(input, {
        context: contextName,
        onParseError(error) {
            throw error;
        },
    });
};

/**
 * Removes invalid rules from the list of rules
 * and logs process in the excluded list.
 *
 * @param {string[]} list List of rule texts.
 * @param {string[]} excluded List of messages with validation results.
 * @param {string[]} invalid List of messages with validation errors.
 * @param {string} filterName Name of the filter.
 * @param {string|null} [previousLine] Line preceding the first rule of `list`,
 * so a hint on a separate line is honored for the first rule.
 *
 * @returns {string[]} List of valid rules.
 */
export const validateAndFilterRules = (
    list,
    excluded,
    // eslint-disable-next-line default-param-last
    invalid = [],
    filterName,
    previousLine = null,
) => {
    if (!list) {
        return [];
    }

    return filterWithHints(list, (ruleText, index, array) => {
        if (CommentParser.isCommentRule(ruleText)) {
            return true;
        }

        const previousRule = index > 0 ? array[index - 1] : previousLine;
        // Skip validation if "ruleText" is preceded by a hint that makes it
        // intentionally non-standard.
        if (hasHint(previousRule, NOT_VALIDATE_HINT)) {
            return true;
        }

        // A rule kept as-is by the `NOT_CONVERT` hint cannot be validated against
        // the canonical syntax either, so it reaches the build output unchecked.
        // Unlike `NOT_VALIDATE`, which is an explicit opt-out, report such rules.
        if (hasHint(previousRule, NOT_CONVERT_HINT)) {
            logger.warn(`Rule "${ruleText}" is kept as-is by the NOT_CONVERT hint and is not validated`);
            return true;
        }

        let convertedRuleNodes;
        try {
            const ruleNode = RuleParser.parse(ruleText, {
                ...defaultParserOptions,
                // tolerant mode is used for rather quick syntax validation
                tolerant: true,
                isLocIncluded: false,
                includeRaws: false,
                parseAbpSpecificRules: false,
                parseUboSpecificRules: false,
            });

            const conversionResult = RuleConverter.convertToAdg(ruleNode);
            convertedRuleNodes = conversionResult.result;
            // eslint-disable-next-line no-restricted-syntax
            for (const convertedRuleNode of convertedRuleNodes) {
                if (convertedRuleNode.category !== RuleCategory.Cosmetic) {
                    continue;
                }
                switch (convertedRuleNode.type) {
                    case CosmeticRuleType.ElementHidingRule: {
                        validateCssContext(convertedRuleNode.body.selectorList.value, 'selectorList');
                        break;
                    }
                    case CosmeticRuleType.CssInjectionRule: {
                        validateCssContext(convertedRuleNode.body.selectorList.value, 'selectorList');
                        if (convertedRuleNode.body.remove === true) {
                            break;
                        }
                        validateCssContext(convertedRuleNode.body.declarationList.value, 'declarationList');
                        if (convertedRuleNode.body.mediaQueryList && convertedRuleNode.body.mediaQueryList.value) {
                            validateCssContext(convertedRuleNode.body.mediaQueryList.value, 'mediaQueryList');
                        }
                        break;
                    }
                    default:
                        break;
                }
            }
        } catch (e) {
            const message = `Error: Invalid rule in ${filterName}: "${ruleText}" due to error: ${getErrorMessage(e)}`;
            logger.error(message);
            excludeRule(excluded, message, ruleText);
            invalid.push(message);
            return false;
        }

        // optional chaining is needed for the length property because convertedRules can be undefined
        // if RuleParser.parse() or RuleConverter.convertToAdg() throws an error
        if (!convertedRuleNodes || convertedRuleNodes.length === 0) {
            return false;
        }

        for (let i = 0; i < convertedRuleNodes.length; i += 1) {
            const convertedRuleNode = convertedRuleNodes[i];
            const convertedRuleText = RuleGenerator.generate(convertedRuleNode);

            let validationResult = RuleValidator.validate(convertedRuleNode, convertedRuleText);

            // TODO: remove this checking when $header is fixed
            // https://github.com/AdguardTeam/AdguardBrowserExtension/issues/2942
            if (
                !validationResult.valid
                && validationResult.error.includes('$header rules are not compatible with some other modifiers')
            ) {
                // $header rules are not compatible with other modifiers ONLY in the tsurlfilter
                // but it is fine for corelibs
                validationResult = { valid: true };
            }

            if (!validationResult.valid) {
                // log source rule text to the excluded log
                logger.error(`Invalid rule in ${filterName}: ${ruleText}`);
                // save warning as comment
                excludeRule(excluded, `! ${validationResult.error}`, ruleText);
                // ruleText should be already included into the error text
                invalid.push(validationResult.error);
                return false;
            }

            const rule = RuleFactory.createRule(convertedRuleText);

            // It is impossible to bundle jsdom into tsurlfilter, so we check if rules are valid in the compiler
            if (rule instanceof CosmeticRule && rule.getType() === CosmeticRuleType.ElementHidingRule) {
                const validationResult = validateCssSelector(rule.getContent());
                if (!validationResult.ok) {
                    // TODO: rule selector can be validated by agtree
                    logger.error(`Invalid rule selector in ${filterName}: ${ruleText}`);
                    // log source rule text to the excluded log
                    excludeRule(excluded, `! ${validationResult.error} in rule:`, ruleText);
                    invalid.push(`${validationResult.error} in rule: ${ruleText}`);
                    return false;
                }
            }
        }

        return true;
    });
};

/**
 * Validates !#safari_cb_affinity directives
 *
 * @param lines
 */
export const checkAffinityDirectives = (lines) => {
    if (!(lines && lines.length)) {
        // skip empty filter
        return true;
    }
    const stack = [];

    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (line.startsWith(AFFINITY_DIRECTIVE_OPEN)) {
            stack.push(line);
            continue;
        }
        if (line === AFFINITY_DIRECTIVE) {
            const pop = stack.pop();
            if (!(pop && pop.startsWith(AFFINITY_DIRECTIVE_OPEN))) {
                return false;
            }
        }
    }

    return !stack.length;
};
