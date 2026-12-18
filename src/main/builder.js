import fs from 'fs';
import path from 'path';
import md5 from 'md5';

import { FiltersDownloader, resolveIncludePath, stripUrlCredentials } from '@adguard/filters-downloader';
import { convertRulesToAdgSyntax } from './converter';
import { validateAndFilterRules, checkAffinityDirectives } from './validator';
import { init, generate } from './platforms/generator';
import { logger } from './utils/log';
import { skipFilter, addFilter, create } from './utils/report';
import { RuleMasks } from './rule/rule-masks';
import { fixVersionComments, removeAdblockVersion } from './utils/workaround';
import {
    downloadFile, sanitizeError, sanitizeText, sanitizeUrl,
} from './utils/webutils';
import { getFilterIdFromDirName } from './utils/utils';
import {
    isDeferredIncludeGroupMarker,
    isDeferredIncludeMetadataMarker,
    stripDeferredIncludeMarkers,
} from './utils/deferred-include-marker';
import {
    createDeferredIncludeGroupEndMarker,
    createDeferredIncludeGroupStartMarker,
    createDeferredIncludeMarker,
    getRemoteIncludeUrl,
    isIncludeDirective,
    parseDeferredIncludeGroupMarker,
    RemoteIncludeError,
    resolveIncludes,
} from './utils/include-resolver';
import {
    ADD_MODIFIERS_OPTION,
    addNotOptimizedHints,
    applyIncludeOptions,
    EXCLUDE_OPTION,
    hasIgnoreTrustLevelOption,
    IGNORE_TRUST_LEVEL_OPTION,
    NOT_OPTIMIZED_OPTION,
    OPTIMIZE_DOMAIN_BLOCKING_RULES,
    STRIP_COMMENTS_OPTION,
} from './utils/include-options';
import { exclude, getTrustLevelExclusionsFile } from './utils/rule-exclusions';
import { makeRevision } from './utils/revision';

export { addNotOptimizedHints };

const TEMPLATE_FILE = 'template.txt';
const FILTER_FILE = 'filter.txt';
const REVISION_FILE = 'revision.json';
const EXCLUDE_FILE = 'exclude.txt';
const EXCLUDED_LINES_FILE = 'diff.txt';
const METADATA_FILE = 'metadata.json';
const ADGUARD_FILTERS_SERVER_URL = 'https://filters.adtidy.org/';

const SLASH = '/';
const EQUAL_SIGN = '=';
const INCLUDE_DIRECTIVE = '@include ';
const CONDITION_START_DIRECTIVE = '!#if';
const CONDITION_END_DIRECTIVE = '!#endif';

/**
 * Matches a preprocessor include directive line.
 */
const PREPROCESSOR_INCLUDE_REGEXP = /^!#include\s+(.+)$/;

/**
 * Matches a redirect directive line and captures its keyword and target.
 *
 * The target is a download source, so it can be sanitized with the known-URL
 * pass, which the text pass cannot safely run on arbitrary line text.
 */
const REDIRECT_DIRECTIVE_REGEXP = /^(!\s?[Rr]edirect:)\s*(.*)$/;

/**
 * Filter header tag for diff path which is needed for patch updates.
 */
const DIFF_PATH_TAG = 'Diff-Path:';

/**
 * Sync reads file content
 *
 * @param {string} path Path to the file.
 * @returns {string|null} File content, or `null` if the file does not exist.
 */
const readFile = function (path) {
    if (!fs.existsSync(path)) {
        return null;
    }

    return fs.readFileSync(path, { encoding: 'utf-8' });
};

/**
 * Sync writes content to file
 *
 * @param path
 * @param data
 */
const writeFile = function (path, data) {
    fs.writeFileSync(path, data, 'utf8');
};

/**
 * Splits lines
 *
 * @param string
 */
const splitLines = function (string) {
    return string.split(/\r?\n/);
};

/**
 * Strips leading and trailing quotes from string
 *
 * @param s
 * @returns {*}
 */
const stripEndQuotes = function (s) {
    let t = s.length;
    if (s.charAt(0) === '"') {
        s = s.substring(1, t -= 1);
    }
    // eslint-disable-next-line no-plusplus
    if (s.charAt(--t) === '"') {
        s = s.substring(0, t);
    }
    return s;
};

/**
 * Extracts the value of an attribute.
*
* @param {string} attribute - The input attribute string.
* @returns {string} The extracted attribute value without quotes if it is not empty.
* @throws {Error} If the attribute value is empty.
*/
const getOptionValue = (attribute) => {
    const quotedValue = attribute.substring(attribute.indexOf(EQUAL_SIGN) + 1);
    const value = stripEndQuotes(quotedValue).trim();
    if (value.length === 0) {
        throw new Error(`Include directive value cannot be empty: '${attribute}'`);
    }
    return value;
};

/**
 * @typedef {object} IncludeOption
 * @property {string} name Option name
 * @property {boolean|string} value Option value
 */

/**
 * @typedef {object} ParsedIncludeData
 * @property {string} url Parsed url of file to include
 * @property {IncludeOption[]} options Array of parsed include directive options
 */

/**
 * Parses an include directive line to extract the URL and options.
 *
 * @param {string} lineWithDirective - The input line with directive to parse.
 * @returns {ParsedIncludeData} Parsed result containing the URL and options.
 */
const parseIncludeDirective = function (lineWithDirective) {
    const parts = lineWithDirective.trim().split(/\s+/);
    let url = (parts[1] ?? '').trim();
    url = stripEndQuotes(url);
    // Initialize an options array to store the parsed options.
    const options = [];
    // Stack options into the array in the sequence in which they found in the string
    for (let i = 1; i < parts.length; i += 1) {
        const attribute = parts[i].trim();
        if (attribute.startsWith(`${SLASH}${STRIP_COMMENTS_OPTION}`)) {
            options.push({ name: STRIP_COMMENTS_OPTION, value: true });
        } else if (attribute.startsWith(`${SLASH}${OPTIMIZE_DOMAIN_BLOCKING_RULES}`)) {
            options.push({ name: OPTIMIZE_DOMAIN_BLOCKING_RULES, value: true });
        } else if (attribute.startsWith(`${SLASH}${NOT_OPTIMIZED_OPTION}`)) {
            options.push({ name: NOT_OPTIMIZED_OPTION, value: true });
        } else if (attribute.startsWith(`${SLASH}${EXCLUDE_OPTION}${EQUAL_SIGN}`)) {
            options.push({ name: EXCLUDE_OPTION, value: getOptionValue(attribute) });
        } else if (attribute.startsWith(`${SLASH}${ADD_MODIFIERS_OPTION}${EQUAL_SIGN}`)) {
            options.push({ name: ADD_MODIFIERS_OPTION, value: getOptionValue(attribute) });
        } else if (attribute.startsWith(`${SLASH}${IGNORE_TRUST_LEVEL_OPTION}`)) {
            options.push({ name: IGNORE_TRUST_LEVEL_OPTION, value: true });
        }
    }
    return { url, options };
};

/**
 * Checks that an external include URL uses HTTP or HTTPS.
 *
 * The `@include` directive treats any value with a colon as an external URL
 * and passes it to curl. A scheme-less credential form, for example
 * `user:pass@example.org/filter.txt`, is not an HTTP(S) URL. Curl versions
 * differ in how they read that form: some send the userinfo as Basic auth and
 * download the file, while others read `user:` as a protocol and fail. The
 * compiler accepts only HTTP(S) here, so the value is rejected before the log
 * and the download, and the password cannot reach either. This is a
 * deliberate behavior change: a scheme-less value that some curl versions
 * downloaded is now rejected.
 *
 * @param {string} url Include URL.
 * @returns {boolean} `true` if the URL uses HTTP or HTTPS.
 */
const isHttpUrl = function (url) {
    try {
        const { protocol } = new URL(url);
        return protocol === 'http:' || protocol === 'https:';
    } catch {
        return false;
    }
};

/**
 * Removes credentials from a download source in a directive.
 *
 * The target of an `!#include` or a `! Redirect:` directive is a download
 * source, so the known-URL pass is safe for it. That pass also covers a
 * scheme-less password that starts with a space, which the text pass leaves
 * unchanged: a colon followed by a space is an ordinary sentence shape in
 * arbitrary text.
 *
 * @param {string} target Directive target.
 * @returns {string} Target without credentials.
 */
const sanitizeDirectiveTarget = function (target) {
    return sanitizeUrl(target.trim()).trim().split(/\s+/).join(' ');
};

/**
 * Removes credentials from an arbitrary include directive line.
 *
 * The text sanitizer covers URLs with a scheme and scheme-less download
 * sources, but it leaves a scheme-less password that starts with a space. A
 * line whose target is a known download source must sanitize the target with
 * {@link sanitizeDirectiveTarget} instead. The line is normalized to a single
 * line with single spaces.
 *
 * @param {string} line Include directive line.
 * @returns {string} Directive line without credentials.
 */
const sanitizeDirectiveLine = function (line) {
    return sanitizeText(line).trim().split(/\s+/).join(' ');
};

/**
 * Logs a warning for each local `!#include` target that the downloader drops.
 *
 * The dependency ignores a target that does not resolve to a file inside the
 * directory of the containing file. Using its path helper keeps the warning in
 * sync with that behavior, including Windows separators, percent-encoded dot
 * segments, and absolute `file:` targets.
 *
 * @param {string} directory Directory of the file that contains the directive.
 * @param {string[]} lines Lines that may contain `!#include` directives.
 */
const warnAboutDroppedPreprocessorIncludes = function (directory, lines) {
    // eslint-disable-next-line no-restricted-syntax
    for (const line of lines) {
        const trimmedLine = line.trim();
        const match = PREPROCESSOR_INCLUDE_REGEXP.exec(trimmedLine);
        if (!match) {
            continue;
        }

        const includePath = match[1].trim();
        if (resolveIncludePath(includePath, directory) === null) {
            const sanitizedLine = `!#include ${sanitizeDirectiveTarget(includePath)}`;
            logger.warn(
                `Ignoring !#include target rejected for the containing file: '${sanitizedLine}'`,
            );
        }
    }
};

/**
 * Checks if lines contains invalid redirect directives
 *
 * @param lines
 * @param url
 */
const checkRedirects = function (lines, url) {
    // eslint-disable-next-line no-restricted-syntax
    for (const line of lines) {
        const match = REDIRECT_DIRECTIVE_REGEXP.exec(line);
        if (match) {
            // Sanitize the download source and the directive target separately.
            const directive = `${match[1]} ${sanitizeDirectiveTarget(match[2])}`.trim();
            throw new Error(
                `Error: include ${sanitizeUrl(url)} contains redirect directive: ${directive}`,
            );
        }
    }
};

/**
 * Returns the target of a preprocessor include directive line.
 *
 * @param {string} line Include directive line.
 *
 * @returns Trimmed directive target, or an empty string.
 */
const getIncludeTarget = function (line) {
    const match = PREPROCESSOR_INCLUDE_REGEXP.exec(line.trim());
    return match ? match[1].trim() : '';
};

/**
 * Checks if an include target can contain credentials.
 *
 * The downloader rejects a scheme-less userinfo target. A body with such a
 * target is resolved before the platform conditions instead of deferred, so
 * the target never reaches a build artifact.
 *
 * @param {string} line Include directive line.
 *
 * @returns `true` if the target can contain credentials.
 */
const hasIncludeCredentials = function (line) {
    const target = getIncludeTarget(line);

    if (!target) {
        return false;
    }

    return sanitizeUrl(target) !== target;
};

/**
 * Writes the origin and options of an `@include` body next to each deferred
 * `!#include` directive. The generator reads the metadata to keep the same
 * origin, same-origin validation, and directive options after the platform
 * conditions.
 *
 * @param {string[]} lines Included lines.
 * @param {string} originUrl Origin of the included body.
 * @param {boolean} remoteOrigin `true` when the origin is a remote URL.
 * @param {Array<{name: string, value: boolean|string}>} options Include options.
 * @param {string} filterDir Filter directory.
 *
 * @returns Lines with marker comments before deferred include directives.
 */
const addDeferredIncludeMarkers = function (
    lines,
    originUrl,
    remoteOrigin,
    options,
    filterDir,
    groupOptions,
) {
    const origin = remoteOrigin
        ? originUrl
        : path.relative(filterDir, originUrl).split(path.sep).join('/');
    const marker = createDeferredIncludeMarker({ origin, remoteOrigin, options });
    const result = [];

    // eslint-disable-next-line no-restricted-syntax
    for (const line of lines) {
        if (isIncludeDirective(line)) {
            result.push(marker);
        }

        result.push(line);
    }

    if (groupOptions !== undefined) {
        return [
            createDeferredIncludeGroupStartMarker(groupOptions),
            ...result,
            createDeferredIncludeGroupEndMarker(),
        ];
    }

    return result;
};

/**
 * @typedef {object} ParsedIncludeResult
 * @property {string[]} includedLines Included rules.
 * @property {boolean} shouldIgnoreTrustLevel Indicates whether the metadata's trust level should be ignored.
 * @property {boolean} deferProcessing Indicates whether the generator must process the deferred group.
 */

/**
 * Creates content from compiler's `@include` directive, not `!#include` preprocessor directive.
 *
 * @param {string} filterDir Filter directory.
 * @param {string} directiveLine The include line containing the URL or file path and optional options.
 * @param {Array<string>} excluded An array of strings representing excluded content.
 * @param {boolean} [deferToGenerator] Leave deferred includes and grouped
 * processing for the platform generator.
 *
 * @returns {Promise<ParsedIncludeResult>} Parsed include data.
 * @throws {Error} Throws an error if there is an issue handling the include operation.
 */
export const include = async (filterDir, directiveLine, excluded, deferToGenerator = true) => {
    let includedLines = [];
    let shouldIgnoreTrustLevel = false;
    let deferProcessing = false;

    const { url, options } = parseIncludeDirective(directiveLine);

    if (!url) {
        throw new Error(`Invalid include directive: '${sanitizeDirectiveLine(directiveLine.trim())}'`);
    }

    const ignoreTrustLevel = hasIgnoreTrustLevelOption(options);

    const externalInclude = url.includes(':');

    if (externalInclude && !isHttpUrl(url)) {
        throw new Error(`Invalid external include URL: '${sanitizeUrl(url)}'`);
    }

    logger.info(`Applying inclusion from: ${sanitizeUrl(url)}`);

    const included = externalInclude
        ? await downloadFile(url)
        : readFile(path.join(filterDir, url));

    // `readFile()` returns `null` only when a local file is missing, so an
    // existing empty local file is valid content. `downloadFile()` returns a
    // string or throws; an empty remote body still fails, and a whitespace-only
    // one now fails too: a missing remote section is more likely a broken
    // source than an intentional empty list.
    if (included !== null && (!externalInclude || included.trim() !== '')) {
        // Included content is untrusted and must not forge deferred metadata.
        includedLines = stripDeferredIncludeMarkers(splitLines(included));

        checkRedirects(includedLines, url);

        // A local include with `/ignoreTrustLevel` must not pull third-party
        // rules through a remote `!#include`: such rules would skip the
        // trust-level exclusions, which is forbidden for external content.
        if (ignoreTrustLevel) {
            const remoteIncludeUrl = includedLines
                .map((line) => getRemoteIncludeUrl(line))
                .find((remoteUrl) => remoteUrl !== null);

            if (remoteIncludeUrl) {
                throw new Error('Trust level ignoring option is not supported for an @include '
                    + `with a remote !#include: ${sanitizeDirectiveLine(directiveLine)}`);
            }
        }

        // resolved `@include` directive url
        const originUrl = externalInclude
            ? FiltersDownloader.getFilterUrlOrigin(url)
            : path.dirname(path.join(filterDir, url));

        if (!externalInclude) {
            warnAboutDroppedPreprocessorIncludes(originUrl, includedLines);
        }

        // A remote origin with credentials must resolve its nested includes
        // while the credentials are available. A marker in `filter.txt` would
        // copy the userinfo into a build artifact. A credential-bearing target
        // also disables deferral for local and remote conditional includes.
        const originHasCredentials = externalInclude && sanitizeUrl(originUrl) !== originUrl;
        const canDeferConditionalIncludes = !originHasCredentials
            && !includedLines.some((line) => isIncludeDirective(line) && hasIncludeCredentials(line));

        let deferConditionalIncludes;
        if (!deferToGenerator) {
            if (!canDeferConditionalIncludes) {
                deferConditionalIncludes = false;
            } else if (externalInclude) {
                deferConditionalIncludes = true;
            } else {
                deferConditionalIncludes = undefined;
            }
        } else {
            deferConditionalIncludes = canDeferConditionalIncludes;
        }

        try {
            includedLines = await resolveIncludes(includedLines, originUrl, undefined, {
                remoteOrigin: externalInclude,
                deferConditionalIncludes,
            });
        } catch (e) {
            // Keep unknown scheme-less credentials out of upstream and local
            // errors before they reach the caller.
            throw sanitizeError(e);
        }

        // Resolved nested content can also contain marker-like comments.
        includedLines = stripDeferredIncludeMarkers(includedLines);
        includedLines = removeAdblockVersion(includedLines);

        if (ignoreTrustLevel && externalInclude) {
            // eslint-disable-next-line max-len
            throw new Error(stripUrlCredentials(`Trust level ignoring option is not supported for external includes: ${directiveLine}`));
        }

        // The deferred directive keeps the origin and the options of its
        // `@include` body. The generator applies both after the platform
        // conditions. When optimization is present, all options and the
        // compile transformations run over the whole body after deferred
        // includes resolve, so a rule cannot be redundant with a rule that
        // only arrives from a deferred include.
        const hasDeferredIncludes = includedLines.some((line) => isIncludeDirective(line));
        const hasOptimizeOption = options.some(({ name }) => name === OPTIMIZE_DOMAIN_BLOCKING_RULES);
        const useOptimizeGroup = deferToGenerator && hasDeferredIncludes && hasOptimizeOption;
        deferProcessing = useOptimizeGroup;
        const compileOptions = useOptimizeGroup ? [] : options;
        const groupOptions = useOptimizeGroup ? options : undefined;
        const markerOptions = useOptimizeGroup ? [] : compileOptions;

        if (deferToGenerator) {
            includedLines = addDeferredIncludeMarkers(
                includedLines,
                originUrl,
                externalInclude,
                markerOptions,
                filterDir,
                groupOptions,
            );
        }
        includedLines = await applyIncludeOptions(includedLines, compileOptions, filterDir, excluded);

        shouldIgnoreTrustLevel = ignoreTrustLevel;

        if (!useOptimizeGroup) {
            includedLines = fixVersionComments(includedLines);
        }
    } else {
        throw new Error(`Error handling include from: ${sanitizeUrl(url)}`);
    }

    logger.info(`Inclusion lines: ${includedLines.length}`);

    return {
        includedLines,
        shouldIgnoreTrustLevel,
        deferProcessing,
    };
};

/**
 * Resolves preprocessor `!#include` directives by FiltersDownloader.
 *
 * @param {string} filterDir Filter directory.
 * @param {string} filterName Filter name.
 * @param {string[]} lines Array of lines.
 * @param {boolean} [deferRemoteIncludes] Leave a remote `!#include` for the
 * generator to resolve after the conditions. Set for a line inside a conditional block.
 * @param {boolean} [deferConditionalIncludes] Leave any `!#include` inside a
 * conditional block for the generator to resolve after the conditions. Set for
 * an `@include` body.
 *
 * @returns {Promise<string[]>} Promise which resolves
 * to array of rules as a result of resolving preprocessor `!#include` directives.
 *
 * @throws {Error} Throws an error if unable to resolve `!#include` directives.
 */
const getResolvedPreprocessorIncludes = async function (
    filterDir,
    filterName,
    lines,
    deferRemoteIncludes,
    deferConditionalIncludes,
) {
    warnAboutDroppedPreprocessorIncludes(filterDir, lines);

    try {
        const resolved = await resolveIncludes(lines, filterDir, undefined, {
            deferRemoteIncludes,
            deferConditionalIncludes,
        });

        // Template-level resolution has no compiler markers of its own, so
        // marker-like comments from nested content must not reach the generator.
        return deferConditionalIncludes ? resolved : stripDeferredIncludeMarkers(resolved);
    } catch (e) {
        // remote includes must fail the build: an unresolved directive would be
        // dropped by the converter and never reach the generator
        if (e instanceof RemoteIncludeError) {
            throw new Error(`Error resolving includes in ${filterName}: ${e.message}`, { cause: e });
        }
        // bad local includes are ignored here because they'll be handled in generator after resolving conditions
        // https://github.com/AdguardTeam/FiltersCompiler/issues/84
        logger.error(sanitizeText(`Error resolving includes in ${filterName}: ${e.message}`));
        return lines;
    }
};

/**
 * Resolved preprocessor `!#include` directives and converts rules to Adguard syntax.
 *
 * @param {string} filterDir Filter directory.
 * @param {string} filterName Filter name.
 * @param {string[]} lines Array of raw rules and possibly preprocessor `!#include` directives.
 * @param {string[]} excluded Array of rules to exclude.
 * @param {string[]} invalidRules Invalid rules for the report file.
 * @param {string} [previousLine] Line preceding the first of `lines` in the template.
 * @param {boolean} [deferRemoteIncludes] Leave a remote `!#include` for the
 * generator to resolve after the conditions. Set for a line inside a conditional block.
 * @param {boolean} [deferConditionalIncludes] Leave any `!#include` inside a
 * conditional block for the generator to resolve after the conditions. Set for
 * the lines of an `@include` body.
 *
 * @returns {Promise<string[]>} Promise which resolves to array of AdGuard syntax rules.
 */
const prepareAdgRules = async function (
    filterDir,
    filterName,
    lines,
    excluded,
    invalidRules,
    previousLine,
    deferRemoteIncludes,
    deferConditionalIncludes,
) {
    const resolvedIncludes = await getResolvedPreprocessorIncludes(
        filterDir,
        filterName,
        lines,
        deferRemoteIncludes,
        deferConditionalIncludes,
    );
    return convertRulesToAdgSyntax(resolvedIncludes, excluded, invalidRules, previousLine);
};

/**
 * Checks whether the line contain `Diff-Path` header tag.
 *
 * `Diff-Path` header tag should be removed from the rules
 * because some third-party filters may contain it
 * but @adguard/diff-builder does not support third-party patches.
 * Anyway the `Diff-Path` header tag should be added by the diff-builder during patch building
 * and should not be present in the filter file.
 *
 * @param {string} line Line to check.
 *
 * @returns {boolean} `true` if the line contains `Diff-Path` header tag, `false` otherwise.
 */
const isDiffPathHeaderTag = (line) => {
    // non-comment lines should be kept
    if (
        !line.startsWith(RuleMasks.MASK_COMMENT)
        // ubo supports `#` for comments
        && !line.startsWith(RuleMasks.MASK_HOST_FILE_COMMENT)
    ) {
        return false;
    }

    return line.includes(DIFF_PATH_TAG);
};

/**
 * Applies a transform to lines outside deferred include groups.
 *
 * Group content is raw content that the generator processes after the
 * platform conditions, so compile-stage exclusion and validation must not
 * touch it.
 *
 * @param {string[]} lines Lines to process.
 * @param {(segment: string[]) => string[]} transform Transform for normal lines.
 *
 * @returns Lines with normal segments transformed and group lines unchanged.
 */
const processLinesOutsideDeferredGroups = function (lines, transform) {
    const result = [];
    let segment = [];
    let inGroup = false;
    let depth = 0;

    const flushNormal = () => {
        if (segment.length > 0) {
            const transformed = transform(segment);
            for (let i = 0; i < transformed.length; i += 1) {
                result.push(transformed[i]);
            }
            segment = [];
        }
    };

    // eslint-disable-next-line no-restricted-syntax
    for (const line of lines) {
        if (isDeferredIncludeGroupMarker(line)) {
            const groupMetadata = parseDeferredIncludeGroupMarker(line);

            if (!inGroup && groupMetadata && !groupMetadata.end) {
                flushNormal();
                inGroup = true;
                depth = 1;
                segment.push(line);
                continue;
            }

            if (inGroup) {
                segment.push(line);
                if (groupMetadata?.end) {
                    depth -= 1;
                    if (depth === 0) {
                        segment.forEach((groupLine) => result.push(groupLine));
                        segment = [];
                        inGroup = false;
                    }
                } else if (groupMetadata) {
                    depth += 1;
                }
                continue;
            }
        }

        segment.push(line);
    }

    if (inGroup) {
        segment.forEach((line) => result.push(line));
    } else {
        flushNormal();
    }

    return result;
};

/**
 * @typedef {object} CompileResult
 * @property {string[]} lines Compiled rules.
 * @property {string[]} excluded Excluded rules.
 * @property {string[]} invalid Invalid rules.
 */

/**
 * Compiles filter lines.
 *
 * @param filterDir Filter directory.
 * @param filterName Filter name.
 * @param templateContent Content of template.txt file.
 * @param trustLevelSettings Trust level settings for the filter.
 * @param {boolean} [deferToGenerator] Leave deferred includes for the platform generator.
 *
 * @returns {Promise<CompileResult>} Promise which resolves to compiled data for the filter.
 */
export const compile = async function (
    filterDir,
    filterName,
    templateContent,
    trustLevelSettings,
    deferToGenerator = true,
) {
    let result = [];
    const excluded = [];

    // collect invalid rules for report
    // https://github.com/AdguardTeam/FiltersCompiler/issues/87
    const invalid = [];

    const lines = stripDeferredIncludeMarkers(splitLines(templateContent));
    let previousLine;
    let conditionDepth = 0;
    // eslint-disable-next-line no-restricted-syntax
    for (const line of lines) {
        const trimmedLine = line.trim();

        if (trimmedLine.startsWith(CONDITION_START_DIRECTIVE)) {
            conditionDepth += 1;
        }

        if (trimmedLine.startsWith(INCLUDE_DIRECTIVE)) {
            // eslint-disable-next-line no-await-in-loop
            const includedData = await include(filterDir, trimmedLine, excluded, deferToGenerator);
            const {
                includedLines,
                shouldIgnoreTrustLevel,
                deferProcessing,
            } = includedData;

            let includedRules = [];

            includedLines.forEach((line) => includedRules.push(line.trim()));

            if (deferProcessing) {
                // A grouped include keeps raw lines and markers for the
                // generator, which applies all options, conversion, exclusions,
                // and validation once the deferred includes are resolved.
                for (let i = 0; i < includedRules.length; i += 1) {
                    result.push(includedRules[i]);
                }
                previousLine = line.trim();
                if (trimmedLine.startsWith(CONDITION_END_DIRECTIVE)) {
                    conditionDepth = Math.max(0, conditionDepth - 1);
                }
                continue;
            }

            // An `@include` body can contain a conditional `!#include`. Keep it
            // for the generator to resolve after the per-platform conditions, so
            // an inactive platform never fetches the target.
            // eslint-disable-next-line no-await-in-loop
            includedRules = await prepareAdgRules(
                filterDir,
                filterName,
                includedRules,
                excluded,
                invalid,
                undefined,
                undefined,
                true,
            );

            if (shouldIgnoreTrustLevel) {
                // `/ignoreTrustLevel` throws for an external include, so this
                // line can contain only a local path, which has no credentials.
                logger.info(`Ignoring trust level for ${filterName} due to @include directive: ${line}`);
            } else {
                logger.info(stripUrlCredentials(
                    `Applying trust-level exclusions to ${filterName} @include directive: ${line}`,
                ));
                includedRules = exclude(includedRules, trustLevelSettings, excluded);
            }

            // 'for' loop is used in purpose instead of spread operator
            // to avoid 'Maximum call stack size exceeded' error on large number of rules
            for (let i = 0; i < includedRules.length; i += 1) {
                result.push(includedRules[i]);
            }
        } else {
            // A preprocessor directive is not a rule, and `!#include` expands to the rules of
            // another file, so a hint on the line before any `!#` directive (`!#include`,
            // `!#if`, `!#else`, `!#endif`, ...) must not apply to the lines it resolves to.
            const inlinePreviousLine = trimmedLine.startsWith(RuleMasks.MASK_DIRECTIVES)
                ? undefined
                : previousLine;

            let inlineRules = [trimmedLine];

            // eslint-disable-next-line no-await-in-loop
            inlineRules = await prepareAdgRules(
                filterDir,
                filterName,
                inlineRules,
                excluded,
                invalid,
                inlinePreviousLine,
                conditionDepth > 0,
            );

            logger.info('Applying trust-level exclusions to inline template.txt rules...');
            inlineRules = exclude(inlineRules, trustLevelSettings, excluded, inlinePreviousLine);

            // 'for' loop is used in purpose instead of spread operator
            // to avoid 'Maximum call stack size exceeded' error on large number of rules
            for (let i = 0; i < inlineRules.length; i += 1) {
                result.push(inlineRules[i]);
            }
        }

        if (trimmedLine.startsWith(CONDITION_END_DIRECTIVE)) {
            conditionDepth = Math.max(0, conditionDepth - 1);
        }

        previousLine = line.trim();
    }

    result = result.filter((line) => isDeferredIncludeMetadataMarker(line) || !isDiffPathHeaderTag(line));

    const excludeFilePath = path.join(filterDir, EXCLUDE_FILE);
    result = processLinesOutsideDeferredGroups(result, (segment) => {
        let processed = exclude(segment, excludeFilePath, excluded);
        processed = validateAndFilterRules(processed, excluded, invalid, filterName);
        return processed;
    });

    return {
        lines: result,
        excluded,
        invalid,
    };
};

/**
 * Builds filter txt file from directory contents
 *
 * @param {string} filterDir - The path to the directory containing filters.
 * @param {Array<number>|null} [includedFilterIds] - An array of filter IDs to include.
 * @param {Array<number>|null} [excludedFilterIds] - An array of filter IDs to exclude.
 * @param {boolean} [writeRevision] - Write the revision file. Set to `false` when
 * the generator computes the revision from the final platform output.
 * @param {boolean} [deferToGenerator] - Leave deferred includes for the platform generator.
 * @returns {Promise<void>} A promise that resolves when all filters and its subdirectories have been processed.
 */
const buildFilter = async function (
    filterDir,
    includedFilterIds,
    excludedFilterIds,
    writeRevision = true,
    deferToGenerator = true,
) {
    const templateContent = readFile(path.join(filterDir, TEMPLATE_FILE));
    if (!templateContent) {
        throw new Error('Invalid template');
    }

    const metadata = JSON.parse(readFile(path.join(filterDir, METADATA_FILE)));

    const { filterId } = metadata;

    // check whether the filter is disabled after other checks to avoid unnecessary logging
    if (metadata.disabled) {
        logger.warn(`Filter ${filterId} skipped as disabled`);
        skipFilter(metadata);
        return;
    }

    if (includedFilterIds && includedFilterIds.length > 0 && includedFilterIds.indexOf(filterId) < 0) {
        logger.info(`Filter ${filterId} skipped due to '--include' option`);
        return;
    }

    if (excludedFilterIds && excludedFilterIds.length > 0 && excludedFilterIds.indexOf(filterId) >= 0) {
        logger.info(`Filter ${filterId} skipped due to '--skip' option`);
        return;
    }

    const trustLevelSettings = getTrustLevelExclusionsFile(metadata.trustLevel);

    const { name: filterName } = metadata;
    logger.info(`Compiling ${filterName}`);
    const result = await compile(
        filterDir,
        filterName,
        templateContent,
        trustLevelSettings,
        deferToGenerator,
    );

    if (!checkAffinityDirectives(result.lines)) {
        throw new Error(`Error validating !#safari_cb_affinity directive in filter ${filterId}`);
    }

    const compiled = result.lines;
    const { excluded, invalid } = result;

    addFilter(metadata, result, invalid);
    logger.info(`Compiled length:${compiled.length}`);
    logger.info(`Excluded length:${excluded.length}`);

    const compiledData = compiled.join('\r\n');

    logger.info(`Writing filter file, lines:${compiled.length}`);
    writeFile(path.join(filterDir, FILTER_FILE), compiledData);
    logger.info(`Writing excluded file, lines:${excluded.length}`);
    writeFile(path.join(filterDir, EXCLUDED_LINES_FILE), excluded.join('\r\n'));

    if (writeRevision) {
        logger.info('Writing revision file..');
        const hash = Buffer.from(md5(compiledData, { asString: true })).toString('base64').trim();
        const revisionFile = path.join(filterDir, REVISION_FILE);
        const revision = makeRevision(revisionFile, hash);
        writeFile(revisionFile, JSON.stringify(revision, null, '\t'));
    }
};

/**
 * Asynchronously parses a directory and processes filters based on the provided included/excluded filter IDs.
 *
 * @param {string} filtersDir - The path to the directory containing filters.
 * @param {Array<number>|null} [includedFilterIds] - An array of filter IDs to include.
 * @param {Array<number>|null} [excludedFilterIds] - An array of filter IDs to exclude.
 * @param {boolean} [writeRevision] - Write revision files during compilation.
 * @param {boolean} [deferToGenerator] - Leave deferred includes for the platform generator.
 * @returns {Promise<void>} A promise that resolves when all filters and its subdirectories have been processed.
 */
const parseDirectory = async function (
    filtersDir,
    includedFilterIds,
    excludedFilterIds,
    writeRevision = true,
    deferToGenerator = true,
) {
    const items = fs.readdirSync(filtersDir)
        .sort((a, b) => getFilterIdFromDirName(a) - getFilterIdFromDirName(b));

    // eslint-disable-next-line no-restricted-syntax
    for (const directory of items) {
        const filterDir = path.join(filtersDir, directory);
        if (fs.lstatSync(filterDir).isDirectory()) {
            const template = path.join(filterDir, TEMPLATE_FILE);
            if (fs.existsSync(template)) {
                logger.info(`Building filter ${directory}...`);
                // eslint-disable-next-line no-await-in-loop
                await buildFilter(
                    filterDir,
                    includedFilterIds,
                    excludedFilterIds,
                    writeRevision,
                    deferToGenerator,
                );
                logger.info(`Filter ${directory} ok`);
            } else {
                // eslint-disable-next-line no-await-in-loop
                await parseDirectory(
                    filterDir,
                    includedFilterIds,
                    excludedFilterIds,
                    writeRevision,
                    deferToGenerator,
                );
            }
        }
    }
};

/**
 * Asynchronously builds and processes filter files, generates platform data, and creates a report.
 *
 * @async
 * @function build
 * @param {string} filtersDir - The directory containing filter files to be processed.
 * @param {string} logFile - The path to the log file where logs will be written.
 * @param {string} reportFile - The path to the report file to be created.
 * @param {string|null} platformsPath - The path where platform data will be generated; `null` skips platform output.
 * @param {Object} platformsConfig - The configuration object for platforms.
 * @param {Array<number>|null} [includedFilterIds] - A list of filter IDs to include in processing.
 * @param {Array<number>|null} [excludedFilterIds] - A list of filter IDs to exclude from processing.
 * @param {string[]} [platformsConfigPatchLog] - Log lines that describe the applied platform
 *   configuration patch; they are logged after the logger is initialized.
 * @returns {Promise<void>} A promise that resolves when the build process is complete.
 */
export const build = async (
    filtersDir,
    logFile,
    reportFile,
    platformsPath,
    platformsConfig,
    includedFilterIds,
    excludedFilterIds,
    platformsConfigPatchLog = [],
) => {
    logger.initialize(logFile);
    platformsConfigPatchLog.forEach((message) => logger.info(message));
    init(FILTER_FILE, METADATA_FILE, REVISION_FILE, platformsConfig, ADGUARD_FILTERS_SERVER_URL);

    await parseDirectory(
        filtersDir,
        includedFilterIds,
        excludedFilterIds,
        !platformsPath,
        Boolean(platformsPath),
    );

    logger.info('Generating platforms');
    await generate(filtersDir, platformsPath, includedFilterIds, excludedFilterIds);
    logger.info('Generating platforms done');
    create(reportFile);
};
