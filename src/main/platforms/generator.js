import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import md5 from 'md5';
import { format } from 'date-fns';
import { utc } from '@date-fns/utc';

import { FiltersDownloader } from '@adguard/filters-downloader';
import { logger } from '../utils/log';
import { sanitizeError } from '../utils/webutils';
import { cleanupAndOptimizeRules, cleanupRules } from './filter';
import {
    rewriteRules,
    rewriteHeader,
    removeScriptletRules,
    rewriteMetadataForOldMacV1,
    rewriteMetadataForOldMacV2,
    modifyBaseFilterHeader,
    fixVersionComments,
    removeAdblockVersion,
} from '../utils/workaround';
import { convertToUbo, convertRulesToAdgSyntax } from '../converter';
import { validateAndFilterRules } from '../validator';
import { getOptimizationStatistics } from '../optimization';
import { RuleMasks } from '../rule/rule-masks';
import { LEGACY_PLATFORMS, MAC_V1_PLATFORM, MAC_V2_PLATFORM } from '../platforms-config';
import { ENTITY_KINDS, KEY_PREFIXES, parseLocaleMessages } from '../utils/locale-messages';
import { readJsonOrNull } from '../utils/read-json';
import {
    isDeferredIncludeGroupMarker,
    isDeferredIncludeMarker,
    stripDeferredIncludeMarkers,
} from '../utils/deferred-include-marker';
import {
    isIncludeDirective,
    parseDeferredIncludeGroupMarker,
    parseDeferredIncludeMarker,
    resolveIncludes,
} from '../utils/include-resolver';
import {
    applyIncludeOptions,
    hasIgnoreTrustLevelOption,
} from '../utils/include-options';
import { exclude, getTrustLevelExclusionsFile } from '../utils/rule-exclusions';
import { makeRevision } from '../utils/revision';
import { addFilterDetails } from '../utils/report';
import {
    FILTERS_I18N_METADATA_FILE_JS,
    FILTERS_I18N_METADATA_FILE_JSON,
    FILTERS_METADATA_FILE_JS,
    FILTERS_METADATA_FILE_JSON,
} from '../utils/metadata-file-names';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const RULES_SEPARATOR = '\r\n';
let filterIdsPool = [];
let metadataFilterIdsPool = [];

// Plain ids, not read from platformsConfig: compile() lets a platformsConfigPatch
// override its entries, which must not change this behaviour.
const OPTIMIZED_PLATFORMS_LIST = ['ext_safari', 'android', 'ios', 'ext_android_cb'];
const UBLOCK_PLATFORM = 'ext_ublock';

const PLATFORM_FILTERS_DIR = 'filters';
const EXCLUDE_FILE = 'exclude.txt';
const EXCLUDED_LINES_FILE = 'diff.txt';

/**
 * Tag id for obsolete filters.
 *
 * @see {@link https://github.com/AdguardTeam/FiltersRegistry/blob/85f2e9f6f5f7c04797017e713dc5986b22a78840/tags/metadata.json#L184}
 */
const OBSOLETE_TAG_ID = 46;

/**
 * From 1 to 99 we have AdGuard filters
 *
 * @type {number}
 */
const LAST_ADGUARD_FILTER_ID = 99;
const LOCAL_SCRIPT_RULES_FILE = 'local_script_rules.txt';
const LOCAL_SCRIPT_RULES_FILE_JSON = 'local_script_rules.json';

const LOCAL_SCRIPT_RULES_COMMENT = 'By the rules of AMO and addons.opera.com we cannot use remote scripts'
    + '(and our JS injection rules could be counted as remote scripts).\r\n'
    + 'So what we do:\r\n'
    + '1. We gather all current JS rules in the DEFAULT_SCRIPT_RULES object'
    + '(see lib/utils/local-script-rules.js)\r\n'
    + '2. We disable JS rules got from remote server\r\n'
    + '3. We allow only custom rules got from the User filter (which user creates manually)'
    + 'or from this DEFAULT_SCRIPT_RULES object';

const ONE_HOUR_SEC = 60 * 60;
const ONE_DAY_SEC = 24 * ONE_HOUR_SEC;

/**
 * Default value of filter expiration time
 * if impossible to parse a value specified in platforms.json or in filter metadata.
 *
 * Defaults to 1 day (or 86400 in seconds).
 */
const DEFAULT_EXPIRES_SEC = 1 * ONE_DAY_SEC;

/**
 * Platforms configurations
 */
let platformPathsConfig = null;
let filterFile = null;
let metadataFile = null;
let revisionFile = null;
let adguardFiltersServerUrl = null;

/**
 * Sync reads file content
 *
 * @param path
 * @returns {*}
 */
const readFile = function (path) {
    try {
        return fs.readFileSync(path, { encoding: 'utf-8' });
    } catch {
        return null;
    }
};

/**
 * Creates header contents
 *
 * @param metadataFile
 * @param revisionFile
 * @param platformsJsonExpires
 * @returns {[*,*,*,*,string]}
 */
export const makeHeader = function (metadataFile, revisionFile, platformsJsonExpires) {
    const metadataString = readFile(metadataFile);
    if (!metadataString) {
        throw new Error('Error reading metadata');
    }

    const metadata = JSON.parse(metadataString);

    const revisionString = readFile(revisionFile);
    if (!revisionString) {
        throw new Error('Error reading revision');
    }

    const revision = JSON.parse(revisionString);

    const expires = typeof platformsJsonExpires !== 'undefined'
        ? platformsJsonExpires
        : metadata.expires;

    return [
        `! Title: ${metadata.name}`,
        `! Description: ${metadata.description}`,
        `! Version: ${revision.version}`,
        `! TimeUpdated: ${format(revision.timeUpdated, 'yyyy-MM-dd\'T\'HH:mm:ssxxx', { in: utc })}`,
        `! Expires: ${expires} (update frequency)`,
    ];
};

/**
 * Strips spec character from end of string
 *
 * @param string
 * @param char
 */
const stripEnd = function (string, char) {
    if (string.endsWith(char)) {
        return stripEnd(string.substring(0, string.length - 1), char);
    }
    return string;
};

/**
 * Checks if filter id is unique
 *
 * @param pool
 * @param filterId
 */
const checkFilterId = function (pool, filterId) {
    if (pool.indexOf(filterId) >= 0) {
        throw new Error(`Invalid filters: Filter identifier is not unique: ${filterId}`);
    }

    pool.push(filterId);
};

/**
 * Replaces newlines
 *
 * @param message
 * @returns {XML|string|*}
 */
const normalizeData = function (message) {
    message = message.replace(/\r/g, '');
    message = message.replace(/\n+/g, '\n');
    return message;
};

/**
 * Calculates checksum
 * See:
 * https://adblockplus.org/en/filters#special-comments
 * https://hg.adblockplus.org/adblockplus/file/tip/addChecksum.py
 *
 * @param header Header lines
 * @param rules  Rules lines
 */
const calculateChecksum = function (header, rules) {
    let content = header.concat(rules).join('\n');
    content = normalizeData(content);
    const checksum = crypto.createHash('md5').update(content).digest('base64');

    return `! Checksum: ${stripEnd(checksum.trim(), '=')}`;
};

/**
 * This will create a dir given a path such as './folder/subfolder'
 * @param {string} dir - The path of the directory to create. Can be absolute or relative.
 * @returns {string} The path of the last directory created or the existing directory.
 * @throws {Error} Throws an error if there is a permission issue or if the directory cannot be created.
 */
const createDir = (dir) => {
    const { sep } = path;
    const initDir = path.isAbsolute(dir) ? sep : '';
    const baseDir = __dirname;

    return dir.split(sep).reduce((parentDir, childDir) => {
        const curDir = path.resolve(baseDir, parentDir, childDir);
        try {
            fs.mkdirSync(curDir);
        } catch (err) {
            if (err.code === 'EEXIST') { // curDir already exists!
                return curDir;
            }

            // To avoid `EISDIR` error on Mac and `EACCES`-->`ENOENT` and `EPERM` on Windows.
            if (err.code === 'ENOENT') { // Throw the original parentDir error on curDir `ENOENT` failure.
                throw new Error(`EACCES: permission denied, mkdir '${parentDir}'`);
            }

            if (curDir === path.resolve(dir)) {
                throw err; // Throw if it's just the last created dir.
            }
        }

        return curDir;
    }, initDir);
};

/**
 * Replaces tag keywords in the provided filters with their corresponding tag IDs.
 *
 * @param {Array<Object>} rawFilters - The array of filter objects to process.
 * @param {Array<Object>} tags - The array of tag objects.
 * @returns {Array<Object>} A new array of filter objects with tag keywords replaced by their corresponding tag IDs.
 * @throws {Error} If any tag keyword in the filters does not have a corresponding tag in the `tags` array.
 */
const replaceTagKeywords = function (rawFilters, tags) {
    const tagsMap = new Map();

    tags.forEach((tag) => {
        tagsMap.set(tag.keyword, tag.tagId);
    });

    // create new variable to avoid mutation of input parameters
    const filters = [];
    const lostTags = [];
    // eslint-disable-next-line no-restricted-syntax
    for (const filter of rawFilters) {
        const newFilter = { ...filter };
        if (newFilter.tags) {
            const ids = [];
            // eslint-disable-next-line no-restricted-syntax
            for (const t of newFilter.tags) {
                const id = tagsMap.get(t);
                if (id) {
                    ids.push(id);
                } else {
                    logger.error(`Missing tag with keyword: ${t}`);
                    lostTags.push(t);
                }
            }

            delete newFilter.tags;
            newFilter.tags = ids;
        }
        filters.push(newFilter);
    }

    if (lostTags.length > 0) {
        throw new Error(`Missing tag with keyword: ${lostTags.join(', ')}`);
    }

    return filters;
};

/**
 * Converts `rawExpires` with `day` marker into **seconds**.
 *
 * @param {any} rawExpires Raw `expires` value from filter metadata or platforms.json.
 *
 * @returns {number} Parsed expires value from days to seconds,
 * or {@link DEFAULT_EXPIRES_SEC} if it cannot be parsed.
 */
const convertExpiresDaysToSeconds = (rawExpires) => {
    const expiresDays = parseInt(rawExpires, 10);
    if (Number.isNaN(expiresDays)) {
        return DEFAULT_EXPIRES_SEC;
    }
    return expiresDays * ONE_DAY_SEC;
};

/**
 * Converts `rawExpires` with `hour` marker into **seconds**.
 *
 * @param {any} rawExpires Raw `expires` value from filter metadata or platforms.json.
 *
 * @returns {number} Parsed expires value from hours to seconds,
 * or {@link DEFAULT_EXPIRES_SEC} if it cannot be parsed.
 */
const convertExpiresHoursToSeconds = (rawExpires) => {
    const expiresHours = parseInt(rawExpires, 10);
    if (Number.isNaN(expiresHours)) {
        return DEFAULT_EXPIRES_SEC;
    }
    return expiresHours * ONE_HOUR_SEC;
};

/**
 * Overrides filter metadata `expires` property with platforms.json's `expires` property.
 *
 * Then parses the value and converts it to **seconds**.
 * If it cannot be parsed or not set at all, the default value {@link DEFAULT_EXPIRES_SEC} is used.
 *
 * @example
 * `12 hours` → 43200
 * `1 day`    → 86400
 * `2 days`   → 172800
 *
 * @param rawFilters Input filters' metadata.
 * @param platformsJsonExpires Platforms.json's `expires` property to override filters' `expires`.
 *
 * @returns {Array<object>} Updated filters' metadata with `expires` property in **seconds**.
 */
const replaceExpires = function (rawFilters, platformsJsonExpires) {
    const filters = [];
    // eslint-disable-next-line no-restricted-syntax
    for (const filter of rawFilters) {
        // do not mutate input parameters
        const newFilter = { ...filter };
        // expires value which is set in platforms.json has higher priority
        // https://github.com/AdguardTeam/FiltersCompiler/issues/198
        if (typeof platformsJsonExpires !== 'undefined') {
            newFilter.expires = platformsJsonExpires;
        }

        if (newFilter.expires) {
            if (newFilter.expires.indexOf('day') > 0) {
                newFilter.expires = convertExpiresDaysToSeconds(newFilter.expires);
            } else if (newFilter.expires.indexOf('hour') > 0) {
                newFilter.expires = convertExpiresHoursToSeconds(newFilter.expires);
            }
        } else {
            // use default value if 'expires' is not set either in platforms.json or in filter metadata
            newFilter.expires = DEFAULT_EXPIRES_SEC;
        }
        filters.push(newFilter);
    }

    return filters;
};

/**
 * First step of processing filters metadata
 *
 * @param filtersMetadata
 */
const processFiltersFromMetadata = function (filtersMetadata) {
    // do not mutate input parameters
    const filters = [];
    // eslint-disable-next-line no-restricted-syntax
    for (const filter of filtersMetadata) {
        const newFilter = {
            ...filter,
            deprecated: Boolean(filter.deprecated),
        };

        /**
         * In case of backward compatibility
         * Adds 'languages' metadata field parsed from 'lang:' tags
         */
        if (newFilter.tags) {
            const filterLanguages = [];
            let hasRecommended = false;
            // eslint-disable-next-line no-restricted-syntax
            for (const t of newFilter.tags) {
                if (!hasRecommended && t === 'recommended') {
                    hasRecommended = true;
                }

                if (t.startsWith('lang:')) {
                    filterLanguages.push(t.substring(5));
                }
            }

            // Languages will be added for recommended filters only
            newFilter.languages = hasRecommended ? filterLanguages : [];
        }

        filters.push(newFilter);
    }

    return filters;
};

/**
 * Does several things with filters URLs:
 * 1. Rewrites subscription urls for specified platform config
 * 2. Adds downloadUrl field to the filter
 *
 * @param metadata
 * @param config
 */
export const postProcessUrls = (metadata, config) => {
    const useOptimized = OPTIMIZED_PLATFORMS_LIST.includes(config.platform);

    const result = {};

    result.groups = metadata.groups.slice(0);
    result.tags = metadata.tags.slice(0);
    result.filters = [];

    const platformPath = config.path;
    // eslint-disable-next-line no-restricted-syntax
    for (const f of metadata.filters) {
        const fileName = `${f.filterId}${useOptimized ? '_optimized' : ''}.txt`;
        const downloadUrl = `${adguardFiltersServerUrl}${platformPath}/filters/${fileName}`;

        const copy = { ...f, downloadUrl };

        if (copy.subscriptionUrl && copy.subscriptionUrl.startsWith(adguardFiltersServerUrl)) {
            copy.subscriptionUrl = downloadUrl;
        }

        result.filters.push(copy);
    }

    return result;
};

/**
 * Checks whether the filter should be built for the specified platform.
 *
 * @param {object} metadata Filter metadata.
 * @param {string} platform Platform.
 *
 * @returns True if
 * - both `platformsIncluded` and `platformsExcluded` properties are not defined in the `metadata`,
 * - `platformsExcluded` does not contain the specified `platform`,
 * - `platformsIncluded` contains the specified `platform`.
 *
 * @throws {Error} If both `platformsIncluded` and `platformsExcluded` are defined.
 */
export const shouldBuildFilterForPlatform = (metadata, platform) => {
    const { filterId, platformsExcluded, platformsIncluded } = metadata;

    if (platformsExcluded && platformsIncluded) {
        let errorMessage = 'Both platformsIncluded and platformsExcluded cannot be defined simultaneously';
        if (filterId) {
            errorMessage += ` for filter ${filterId}`;
        }
        throw new Error(errorMessage);
    }

    if (platformsExcluded && platformsExcluded.includes(platform)) {
        return false;
    }

    if (!platformsIncluded) {
        return true;
    }

    return platformsIncluded.includes(platform);
};

/**
 * Removes the metadata of filters that the platform does not build.
 *
 * Uses `shouldBuildFilterForPlatform`.
 *
 * @param metadata
 * @param platform
 *
 * @returns {object} Metadata with filtered `filters` array due to the `platform`.
 */
const removeRedundantFiltersMetadata = (metadata, platform) => {
    // Keep only the metadata of the filters built for this platform
    metadata.filters = metadata.filters.filter((filter) => shouldBuildFilterForPlatform(filter, platform));

    return metadata;
};

/**
 * Loads messages for one entity kind from a locale file and adds them to the target collection.
 *
 * @param {string} localeDir - The directory that contains the locale file.
 * @param {string} localeName - The locale name used as a key in the target collection.
 * @param {string} fileName - The name of the JSON file to load.
 * @param {string} keyPrefix - The message key prefix, for example `group`.
 * @param {Object} target - The collection to add the messages to.
 * @returns {void}
 */
const loadLocaleMessages = (localeDir, localeName, fileName, keyPrefix, target) => {
    const localePath = path.join(localeDir, fileName);
    const entries = readJsonOrNull(localePath);
    const messages = parseLocaleMessages(entries, keyPrefix, localePath);

    Object.entries(messages).forEach(([id, fields]) => {
        target[id] = target[id] || {};
        target[id][localeName] = target[id][localeName] || {};
        Object.assign(target[id][localeName], fields);
    });
};

/**
 * Loads locale data from a specified directory and organizes it into groups, tags, and filters.
 *
 * @param {string} dir - The directory containing locale subdirectories with JSON files.
 * @returns {Object} An object containing the loaded locale data.
 */
const loadLocales = function (dir) {
    const result = {
        groups: {},
        tags: {},
        filters: {},
    };

    const locales = fs.readdirSync(dir);
    // eslint-disable-next-line no-restricted-syntax
    for (const directory of locales) {
        const localeDir = path.join(dir, directory);
        if (fs.lstatSync(localeDir).isDirectory()) {
            ENTITY_KINDS.forEach((kind) => {
                loadLocaleMessages(localeDir, directory, `${kind}.json`, KEY_PREFIXES[kind], result[kind]);
            });
        }
    }

    return result;
};

/**
 * Excludes obsolete filters data from localizations
 * @param {object} localizationsFilters
 * @param {array} obsoleteFilters
 * @return {object} result
 */
const excludeObsoleteFilters = (localizationsFilters, obsoleteFilters) => {
    const result = { ...localizationsFilters };
    obsoleteFilters.forEach((filter) => {
        delete result[filter.filterId];
    });
    return result;
};

/**
 * Removes obsolete filters metadata
 * @param {object} metadata
 * @return {object} result
 */
const removeObsoleteFilters = (metadata) => {
    const result = { ...metadata };
    result.filters = metadata.filters.filter((filter) => !filter.tags.includes(OBSOLETE_TAG_ID));
    return result;
};

/**
 * Selects the filter localizations for the filters that the platform builds.
 *
 * Localizations without matching metadata are dropped. The function cannot add
 * a missing localization, so a filter without one still fails validation.
 *
 * @param {object} localizationsFilters Filter localizations keyed by filter id.
 * @param {Set<string>} platformFilterIds Ids of the filters listed in filters.json.
 * @returns {object} Selected localizations keyed by filter id.
 */
export const selectLocalizedFilters = (localizationsFilters, platformFilterIds) => {
    return Object.fromEntries(
        Object.entries(localizationsFilters).filter(([filterId]) => platformFilterIds.has(filterId)),
    );
};

/**
 * Sorts metadata's filters by `filterId` property.
 *
 * @param {object} metadata Metadata to sort filters for.
 * @returns {object} Metadata with sorted filters.
 */
export const sortMetadataFilters = (metadata) => {
    const result = { ...metadata };
    result.filters.sort((a, b) => a.filterId - b.filterId);
    return result;
};

/**
 * Removes group descriptions from the input groups.
 *
 * @param {Object} inputGroups Input groups metadata.
 * @returns {Object} Output groups metadata.
 */
const removeGroupDescriptions = (inputGroups) => {
    const result = {};
    Object.keys(inputGroups).forEach((groupId) => {
        result[groupId] = {};

        Object.keys(inputGroups[groupId]).forEach((locale) => {
            const localeData = inputGroups[groupId][locale];
            const cleanedLocaleData = { ...localeData };

            if (cleanedLocaleData.description) {
                delete cleanedLocaleData.description;
            }

            result[groupId][locale] = cleanedLocaleData;
        });
    });

    return result;
};

/**
 * Writes filters metadata and localizations for different platforms.
 *
 * @param {string} platformsPath - The base path where platform-specific directories are located.
 * @param {string} filtersDir - The directory containing filters metadata and related files.
 * @param {Array<Object>} filtersMetadata - The metadata for filters to be processed.
 * @param {Array<string>} obsoleteFilters - A list of obsolete filters to be excluded.
 *
 * @returns {void}
 * @throws {Error} If reading or parsing metadata files fails.
 */
const writeFiltersMetadata = function (platformsPath, filtersDir, filtersMetadata, obsoleteFilters) {
    logger.info('Writing filters metadata');

    const groups = JSON.parse(readFile(path.join(filtersDir, '../groups', 'metadata.json')));
    if (!groups) {
        logger.error('Error reading groups metadata');
        return;
    }

    const tags = JSON.parse(readFile(path.join(filtersDir, '../tags', 'metadata.json')));
    if (!tags) {
        logger.error('Error reading tags metadata');
        return;
    }

    // do not mutate input parameters
    const parsedLangTagsFiltersMetadata = processFiltersFromMetadata(filtersMetadata);
    const replacedTagKeywordsFiltersMetadata = replaceTagKeywords(parsedLangTagsFiltersMetadata, tags);

    const localizations = loadLocales(path.join(filtersDir, '../locales'));

    // eslint-disable-next-line guard-for-in,no-restricted-syntax
    for (const platform in platformPathsConfig) {
        const config = platformPathsConfig[platform];
        const platformDir = path.join(platformsPath, config.path);
        createDir(platformDir);

        logger.info(`Writing filters metadata: ${config.path}`);
        const filtersFileJson = path.join(platformDir, FILTERS_METADATA_FILE_JSON);
        const filtersFileJs = path.join(platformDir, FILTERS_METADATA_FILE_JS);

        const replacedExpiresFiltersMetadata = replaceExpires(replacedTagKeywordsFiltersMetadata, config.expires);

        let metadata = {
            groups,
            tags,
            filters: replacedExpiresFiltersMetadata,
        };

        metadata = postProcessUrls(metadata, config);
        metadata = removeRedundantFiltersMetadata(metadata, config.platform);

        if (platform === MAC_V1_PLATFORM) {
            metadata = rewriteMetadataForOldMacV1(metadata);
        } else if (platform === MAC_V2_PLATFORM) {
            metadata = rewriteMetadataForOldMacV2(metadata);
            metadata = removeObsoleteFilters(metadata);
        } else {
            metadata = removeObsoleteFilters(metadata);
        }

        const filtersContent = JSON.stringify(sortMetadataFilters(metadata), null, '\t');

        fs.writeFileSync(filtersFileJson, filtersContent, 'utf8');
        fs.writeFileSync(filtersFileJs, filtersContent, 'utf8');

        logger.info(`Writing filters localizations: ${config.path}`);
        const filtersI18nFileJson = path.join(platformDir, FILTERS_I18N_METADATA_FILE_JSON);
        const filtersI18nFileJs = path.join(platformDir, FILTERS_I18N_METADATA_FILE_JS);

        let localizedFilters;

        if (LEGACY_PLATFORMS.includes(platform)) {
            // Legacy platforms keep their current behavior: every localization
            // that is not excluded for the platform stays, including ids that
            // have no matching metadata (the frozen schemas require them).
            localizedFilters = { ...localizations.filters };

            filtersMetadata.forEach((filterMetadata) => {
                if (!shouldBuildFilterForPlatform(filterMetadata, config.platform)) {
                    const { filterId } = filterMetadata;
                    // eslint-disable-next-line max-len
                    logger.info(`Adding localization for filter ${filterId} skipped for platform '${config.platform}' due to platformsExcluded or platformsIncluded`);
                    delete localizedFilters[filterId];
                }
            });

            // MAC_V2 additionally drops the localizations of obsolete filters;
            // MAC_V1 keeps them.
            if (platform === MAC_V2_PLATFORM) {
                localizedFilters = excludeObsoleteFilters(localizedFilters, obsoleteFilters);
            }
        } else {
            // Non-legacy platforms: keep the localizations of exactly the
            // filters listed in `filters.json`. The runtime filters_i18n schema
            // requires the `filters.json` ids, so a filter missing its
            // localization still fails validation.
            const platformFilterIds = new Set(metadata.filters.map((filter) => String(filter.filterId)));
            localizedFilters = selectLocalizedFilters(localizations.filters, platformFilterIds);
        }

        const i18nMetadata = {
            groups: localizations.groups,
            tags: localizations.tags,
            filters: localizedFilters,
        };

        let i18nGroups = localizations.groups;

        // no new fields should be added for old 'MAC' platform
        if (platform === MAC_V1_PLATFORM) {
            delete i18nMetadata.tags;
            i18nGroups = removeGroupDescriptions(localizations.groups);
        }

        i18nMetadata.groups = i18nGroups;

        const i18nContent = JSON.stringify(i18nMetadata, null, '\t');

        fs.writeFileSync(filtersI18nFileJson, i18nContent, 'utf8');
        fs.writeFileSync(filtersI18nFileJs, i18nContent, 'utf8');
    }

    logger.info('Writing filters metadata done');
};

/**
 * Separates script rules from AG filters into specified file.
 *
 * @param platformsPath - Path to platforms folder
 */
export const writeLocalScriptRules = function (platformsPath) {
    logger.info('Writing local script rules');

    // eslint-disable-next-line guard-for-in,no-restricted-syntax
    for (const platform in platformPathsConfig) {
        const config = platformPathsConfig[platform];
        const platformDir = path.join(platformsPath, config.path);

        const rulesTxt = [];
        const rulesJson = {
            comment: LOCAL_SCRIPT_RULES_COMMENT,
            rules: [],
        };

        // TODO: find a better way to iterate over ag filters
        // because AdGuard Chinese filter has id 224
        // https://github.com/AdguardTeam/FiltersRegistry/blob/master/filters/filter_224_Chinese/metadata.json
        for (let i = 1; i <= LAST_ADGUARD_FILTER_ID; i += 1) {
            const filterRules = readFile(path.join(platformDir, PLATFORM_FILTERS_DIR, `${i}.txt`));
            if (!filterRules) {
                continue;
            }

            const lines = filterRules.split('\n');
            // eslint-disable-next-line no-restricted-syntax
            for (let rule of lines) {
                rule = rule.trim();

                if (!rule
                    || rule.startsWith(RuleMasks.MASK_COMMENT)) {
                    continue;
                }

                if (rule.includes(RuleMasks.MASK_SCRIPT)) {
                    rulesTxt.push(rule);

                    const m = rule.split(RuleMasks.MASK_SCRIPT);
                    rulesJson.rules.push({
                        domains: m[0],
                        script: m[1],
                    });
                }
            }
        }

        // https://github.com/AdguardTeam/AdguardBrowserExtension/issues/1847
        // remove scriptlet rules in local_script_rules.json
        rulesJson.rules = removeScriptletRules(rulesJson.rules);

        fs.writeFileSync(
            path.join(platformDir, LOCAL_SCRIPT_RULES_FILE),
            rulesTxt.join(RULES_SEPARATOR),
            'utf8',
        );
        fs.writeFileSync(
            path.join(platformDir, LOCAL_SCRIPT_RULES_FILE_JSON),
            JSON.stringify(rulesJson, null, 4),
            'utf8',
        );
    }

    logger.info('Writing local script rules done');
};

/**
 * Loads and processes filter metadata from the specified directory.
 *
 * @param {string} filterDir - The directory containing the filter metadata and revision files.
 * @param {number[]} [includedFilterIds] - An optional array of filter IDs to include.
 * @param {number[]} [excludedFilterIds] - An optional array of filter IDs to exclude.
 * @returns {Object} The processed filter metadata.
 * @throws {Error} If the metadata or revision file cannot be read.
 */
export const loadFilterMetadata = function (filterDir, includedFilterIds, excludedFilterIds) {
    const metadataFilePath = path.join(filterDir, metadataFile);
    const metadataString = readFile(metadataFilePath);
    if (!metadataString) {
        throw new Error(`Error reading filter metadata:${filterDir}`);
    }

    const revisionFilePath = path.join(filterDir, revisionFile);
    const revisionString = readFile(revisionFilePath);
    if (!revisionString) {
        throw new Error(`Error reading filter revision:${filterDir}`);
    }

    const revision = JSON.parse(revisionString);

    const result = JSON.parse(metadataString);
    result.version = revision.version;
    result.timeUpdated = format(revision.timeUpdated, 'yyyy-MM-dd\'T\'HH:mm:ssxx', { in: utc });
    result.timeAdded = format(result.timeAdded, 'yyyy-MM-dd\'T\'HH:mm:ssxx', { in: utc });
    delete result.disabled;

    const { filterId } = result;
    if (
        (includedFilterIds && includedFilterIds.includes(filterId))
        || (excludedFilterIds && !excludedFilterIds.includes(filterId))
    ) {
        checkFilterId(metadataFilterIdsPool, filterId);
    }

    return result;
};

/**
 * Exclude `#%#` and `#@%#` rules from rules list.
 *
 * @param {Array<any>} rules Input list of rules.
 * @return {Array<any>} Filtered list of rules.
 */
const excludeScriptRules = (rules) => {
    return rules.filter((rule) => {
        return rule
            && !rule.includes(RuleMasks.MASK_SCRIPT)
            && !rule.includes(RuleMasks.MASK_SCRIPT_EXCEPTION);
    });
};

/**
 * Calculates checksum and writes filter file
 *
 * @param filterFile
 * @param adbHeader
 * @param rulesHeader
 * @param rules
 */
const writeFilterFile = function (filterFile, adbHeader, rulesHeader, rules) {
    let header = rulesHeader;
    if (adbHeader) {
        // Add Adb Plus compatibility header
        header = [adbHeader].concat(rulesHeader);
    }

    const checksum = calculateChecksum(header, rules);

    let data = [checksum].concat(rulesHeader).concat(rules);
    if (adbHeader) {
        data = [adbHeader].concat(data);
    }

    fs.writeFileSync(filterFile, data.join(RULES_SEPARATOR), 'utf8');
};

/**
 * Writes filter platform build
 */
const writeFilterRules = function (filterId, dir, config, rulesHeader, rules, optimized) {
    createDir(dir);

    const filterFile = path.join(dir, `${filterId}${optimized ? '_optimized' : ''}.txt`);
    let rulesList = rules;

    // Convert Adguard scriptlets and redirect rules to UBlock syntax.
    // Exclude script rules
    // and script rules exceptions https://github.com/AdguardTeam/FiltersCompiler/issues/199
    // Modify title for base filter
    if (config.platform === UBLOCK_PLATFORM) {
        rulesList = convertToUbo(rulesList);
        rulesList = excludeScriptRules(rulesList);
        if (filterId === 2) {
            modifyBaseFilterHeader(rulesHeader, optimized);
        }
    }

    writeFilterFile(filterFile, config.configuration.adbHeader, rulesHeader, rulesList);

    // For English filter only we should provide additional filter version.
    if (filterId === 2 && config.platform === UBLOCK_PLATFORM && !optimized) {
        const correctedHeader = rewriteHeader(rulesHeader);
        const correctedRules = rewriteRules(rulesList);

        const correctedFile = path.join(dir, `${filterId}_without_easylist.txt`);
        writeFilterFile(correctedFile, config.configuration.adbHeader, correctedHeader, correctedRules);
    }
};

/**
 * Removes rules array duplicates,
 * ignores comments and hinted rules
 *
 * @param list a list of rules to filter
 * @returns {*} a list of rules without duplicate
 */
const removeRuleDuplicates = function (list) {
    logger.info('Removing duplicates..');

    return list.filter((item, pos) => {
        // Do not remove hinted duplicates
        if (pos > 0) {
            const previous = list[pos - 1];
            if (previous && previous.startsWith(RuleMasks.MASK_HINT)) {
                return true;
            }
        }

        // Do not remove hinted duplicates
        const duplicatePosition = list.indexOf(item, pos > 0 ? pos - 1 : pos);
        if (duplicatePosition !== pos && duplicatePosition > 0) {
            const duplicate = list[duplicatePosition - 1];
            if (duplicate && duplicate.startsWith(RuleMasks.MASK_HINT)) {
                return true;
            }
        }

        // Do not remove commented duplicates
        const result = item.startsWith(RuleMasks.MASK_COMMENT) || duplicatePosition === pos;

        if (!result) {
            logger.info(`${item} removed as duplicate`);
        }

        return result;
    });
};

/**
 * Appends lines to the filter's excluded rules file.
 *
 * The compile stage writes the file before the platform conditions are
 * resolved. Lines excluded from a deferred include are added here. Duplicate
 * lines are skipped, because the same include can be resolved for more than
 * one platform.
 *
 * @param {string} filterDir Path to the filter directory.
 * @param {string[]} lines Excluded rules and their messages.
 */
const appendExcludedLines = (filterDir, lines) => {
    if (lines.length === 0) {
        return;
    }

    const filePath = path.join(filterDir, EXCLUDED_LINES_FILE);
    const current = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
    const knownLines = new Set(current.split(/\r?\n/));

    const additions = lines.filter((line) => {
        if (knownLines.has(line)) {
            return false;
        }

        knownLines.add(line);
        return true;
    });

    if (additions.length === 0) {
        return;
    }

    const separator = current.length > 0 && !current.endsWith('\n') ? RULES_SEPARATOR : '';
    fs.writeFileSync(filePath, current + separator + additions.join(RULES_SEPARATOR), 'utf8');
};

/**
 * Resolves deferred `!#include` directives and processes the included rules.
 *
 * The compile stage converts and filters every include it can resolve. A
 * deferred include is resolved here, after the platform conditions, so its
 * rules must pass the same steps before they reach the platform output.
 *
 * @param {string[]} rules Rules with preprocessor directives.
 * @param {string} filterDir Path to the filter directory.
 * @param {object} defines Defined expressions for the platform.
 * @param {string} filterName Filter name.
 * @param {string} trustLevelSettings Path to the trust-level exclusions file.
 * @param {string} excludeFilePath Path to the filter's own exclusions file.
 * @param {string[]} excluded Collected excluded rules.
 * @param {string[]} invalid Collected invalid rules.
 * @returns {Promise<string[]>} Rules with the deferred includes resolved and processed.
 */
const resolveDeferredIncludes = async (
    rules,
    filterDir,
    defines,
    filterName,
    trustLevelSettings,
    excludeFilePath,
    excluded,
    invalid,
) => {
    async function resolveRules(ruleList, rawMode = false) {
        const CONTEXT_LINES = 3;
        const result = [];
        let deferredMetadata = null;

        for (let index = 0; index < ruleList.length; index += 1) {
            const rule = ruleList[index];

            if (isDeferredIncludeGroupMarker(rule)) {
                const groupMetadata = parseDeferredIncludeGroupMarker(rule);

                if (!groupMetadata || groupMetadata.end) {
                    continue;
                }

                const groupLines = [];
                let depth = 1;
                index += 1;

                for (; index < ruleList.length; index += 1) {
                    const groupRule = ruleList[index];

                    if (isDeferredIncludeGroupMarker(groupRule)) {
                        const innerMetadata = parseDeferredIncludeGroupMarker(groupRule);

                        if (innerMetadata?.end) {
                            depth -= 1;
                            if (depth === 0) {
                                break;
                            }
                        } else if (innerMetadata) {
                            depth += 1;
                        }
                    }

                    groupLines.push(groupRule);
                }

                // Resolve nested deferred includes to raw lines, then apply
                // all options, conversion, exclusions, and validation to the
                // whole group in the eager order.
                // eslint-disable-next-line no-await-in-loop
                let groupResult = await resolveRules(groupLines, true);
                // eslint-disable-next-line no-await-in-loop
                groupResult = await applyIncludeOptions(groupResult, groupMetadata.options, filterDir, excluded);
                groupResult = fixVersionComments(groupResult);

                let groupRules = convertRulesToAdgSyntax(groupResult, excluded, invalid);

                if (!hasIgnoreTrustLevelOption(groupMetadata.options)) {
                    groupRules = exclude(groupRules, trustLevelSettings, excluded);
                }

                groupRules = exclude(groupRules, excludeFilePath, excluded);
                groupRules = validateAndFilterRules(groupRules, excluded, invalid, filterName);

                for (let i = 0; i < groupRules.length; i += 1) {
                    result.push(groupRules[i]);
                }
                continue;
            }

            if (isDeferredIncludeMarker(rule)) {
                // A malformed marker resets the metadata, so it cannot pass stale
                // metadata to the next directive.
                deferredMetadata = parseDeferredIncludeMarker(rule);
                continue;
            }

            if (!isIncludeDirective(rule)) {
                // A marker must directly precede its directive. Reset it, so a
                // malformed input cannot apply one body's metadata to another line.
                deferredMetadata = null;
                result.push(rule);
                continue;
            }

            const metadata = deferredMetadata;
            deferredMetadata = null;

            let origin = filterDir;

            if (metadata) {
                origin = metadata.remoteOrigin
                    ? metadata.origin
                    : path.resolve(filterDir, metadata.origin);
            }
            const remoteOrigin = metadata?.remoteOrigin ?? false;
            const options = metadata?.options ?? [];

            // Resolve the directive with the previous lines as context, so a
            // failure keeps the same error message as a bulk resolution. Resolved
            // lines never contain an unresolved include, so the context is safe.
            const context = result.slice(-CONTEXT_LINES);
            const previousLine = metadata?.previousLine ?? null;

            // eslint-disable-next-line no-await-in-loop
            const resolved = await resolveIncludes(
                [...context, rule.trim()],
                origin,
                defines,
                { remoteOrigin },
            );
            const included = removeAdblockVersion(
                stripDeferredIncludeMarkers(resolved.slice(context.length)),
            );

            if (rawMode) {
                for (let i = 0; i < included.length; i += 1) {
                    result.push(included[i]);
                }
                continue;
            }

            // The options of the parent `@include` apply to the deferred rules
            // before conversion, as they do in the compile stage.
            // eslint-disable-next-line no-await-in-loop
            const optionedRules = await applyIncludeOptions(included, options, filterDir, excluded);
            const fixedRules = fixVersionComments(optionedRules);

            let includedRules = convertRulesToAdgSyntax(fixedRules, excluded, invalid, previousLine);

            if (!hasIgnoreTrustLevelOption(options)) {
                includedRules = exclude(includedRules, trustLevelSettings, excluded, previousLine);
            }

            includedRules = exclude(includedRules, excludeFilePath, excluded, previousLine);
            includedRules = validateAndFilterRules(
                includedRules,
                excluded,
                invalid,
                filterName,
                previousLine,
            );

            // 'for' loop is used in purpose instead of spread operator
            // to avoid 'Maximum call stack size exceeded' error on large number of rules
            for (let i = 0; i < includedRules.length; i += 1) {
                result.push(includedRules[i]);
            }
        }

        return result;
    }

    return resolveRules(rules);
};

/**
 * Calculates the revision hash from the compiled filter and the platform
 * output content.
 *
 * @param {string[]} originalRules Lines of `filter.txt`.
 * @param {Array<{config: object, rules: string[], optimizedRules: string[]}>} platformOutputs
 * Platform output content.
 * @returns {string} Base64 MD5 hash.
 */
const calculateRevisionHash = (originalRules, platformOutputs) => {
    const platformContent = platformOutputs.map(({ config, rules, optimizedRules }) => [
        config.platform,
        config.path,
        rules.join('\n'),
        optimizedRules.join('\n'),
    ].join('\n'));
    const content = [originalRules.join('\r\n'), ...platformContent].join('\n');

    return Buffer.from(md5(content, { asString: true })).toString('base64').trim();
};

/**
 * Builds platforms for filter
 *
 * @param filterDir - Path to filter directory
 * @param platformsPath - Path to platforms folder
 * @param includedFilterIds - Array of filter ids to include
 * @param excludedFilterIds - Array of filter ids to exclude
 */
const buildFilter = async (filterDir, platformsPath, includedFilterIds, excludedFilterIds) => {
    const originalRules = readFile(path.join(filterDir, filterFile)).split('\r\n');

    const metadataFilePath = path.join(filterDir, metadataFile);
    const revisionFilePath = path.join(filterDir, revisionFile);

    const metadata = JSON.parse(readFile(metadataFilePath));
    const { filterId } = metadata;
    checkFilterId(filterIdsPool, filterId);

    if (includedFilterIds && includedFilterIds.length > 0 && includedFilterIds.indexOf(filterId) < 0) {
        logger.info(`Filter ${filterId} skipped due to '--include' option`);
        return;
    }

    if (excludedFilterIds && excludedFilterIds.length > 0 && excludedFilterIds.indexOf(filterId) >= 0) {
        logger.info(`Filter ${filterId} skipped due to '--skip' option`);
        return;
    }

    const optimizationConfig = await getOptimizationStatistics(filterId);
    const trustLevelSettings = getTrustLevelExclusionsFile(metadata.trustLevel);
    const excludeFilePath = path.join(filterDir, EXCLUDE_FILE);

    const excluded = [];
    const invalid = [];

    // Collect the platform output before writing, so the revision hash covers
    // the content that the generator resolves after the conditions.
    const platformOutputs = [];

    // eslint-disable-next-line guard-for-in,no-restricted-syntax
    for (const platform in platformPathsConfig) {
        const config = platformPathsConfig[platform];

        if (!shouldBuildFilterForPlatform(metadata, config.platform)) {
            // eslint-disable-next-line max-len
            logger.info(`Build of filter ${filterId} skipped for platform '${config.platform}' due to platformsExcluded or platformsIncluded`);
            continue;
        }

        let rules = FiltersDownloader.resolveConditions(originalRules, config.defines);

        // Handle includes after resolving conditions: an inactive branch is
        // never fetched, and the rules of an active one pass the same
        // conversion, exclusion, and validation steps as the compile stage.
        // https://github.com/AdguardTeam/FiltersCompiler/issues/84
        try {
            // eslint-disable-next-line no-await-in-loop
            rules = await resolveDeferredIncludes(
                rules,
                filterDir,
                config.defines,
                metadata.name,
                trustLevelSettings,
                excludeFilePath,
                excluded,
                invalid,
            );
        } catch (e) {
            // The dependency error can carry a scheme-less credential form, so
            // the error leaves the build sanitized here too.
            throw sanitizeError(e);
        }

        rules = cleanupRules(rules, config, filterId);
        rules = removeRuleDuplicates(rules);

        // Apply replacement rules
        if (config.configuration?.replacements) {
            rules = rules.map((rule) => {
                // eslint-disable-next-line no-restricted-syntax
                for (const repl of config.configuration.replacements) {
                    rule = rule.replace(new RegExp(repl.from, 'g'), repl.to);
                }
                return rule;
            });
        }

        const optimizedRules = cleanupAndOptimizeRules(rules, config, optimizationConfig, filterId);
        // eslint-disable-next-line max-len
        logger.info(`Filter ${filterId}. Rules ${originalRules.length} => ${rules.length} => ${optimizedRules.length}. PlatformPath: '${config.path}'`);

        platformOutputs.push({
            config,
            rules,
            optimizedRules,
        });
    }

    if (excluded.length > 0) {
        logger.info(`Filter ${filterId}. Deferred include rules excluded: ${excluded.length}`);
    }

    // The compile stage applies the filter's own exclusions to `filter.txt`,
    // where a deferred include is only a directive. Apply the same exclusions
    // to the resolved content and record the result in `diff.txt` and the report.
    appendExcludedLines(filterDir, excluded);
    addFilterDetails(metadata, excluded, invalid);

    // The builder writes the revision only for a filter-only build. When the
    // platform output is requested, the revision must cover the deferred
    // include content too: `filter.txt` contains only the directives, so its
    // hash does not change when a remote list changes. A disabled filter has
    // no fresh `filter.txt`, so keep its revision unchanged.
    if (!metadata.disabled) {
        const hash = calculateRevisionHash(originalRules, platformOutputs);
        const revision = makeRevision(revisionFilePath, hash);
        fs.writeFileSync(revisionFilePath, JSON.stringify(revision, null, '\t'), 'utf8');
    }

    // eslint-disable-next-line no-restricted-syntax
    for (const { config, rules, optimizedRules } of platformOutputs) {
        const header = makeHeader(metadataFilePath, revisionFilePath, config.expires);

        const platformDir = path.join(platformsPath, config.path, PLATFORM_FILTERS_DIR);
        writeFilterRules(filterId, platformDir, config, header, rules, false);

        // add '(Optimized)' to the '! Title:' for optimized filters
        // https://github.com/AdguardTeam/FiltersCompiler/issues/78
        const optimizedHeader = [...header];
        optimizedHeader[0] += ' (Optimized)';

        writeFilterRules(filterId, platformDir, config, optimizedHeader, optimizedRules, true);
    }
};

/**
 * Initializes service
 *
 * @param filterFileName output filter file name.
 * @param metadataFileName output metadata file name.
 * @param revisionFileName output revision file name.
 * @param platformsConfig platforms configuration object.
 * @param adguardFiltersServer server that will serve the filters that're being built.
 */
export const init = function (
    filterFileName,
    metadataFileName,
    revisionFileName,
    platformsConfig,
    adguardFiltersServer,
) {
    filterFile = filterFileName;
    metadataFile = metadataFileName;
    revisionFile = revisionFileName;

    adguardFiltersServerUrl = adguardFiltersServer;

    if (!platformsConfig) {
        throw new Error('Platforms config is not defined');
    }

    platformPathsConfig = platformsConfig;
};

/**
 * Checks if filter has 'obsolete' tag
 * @param {object} metadata
 * @returns {boolean}
 */
const isObsoleteFilter = (metadata) => metadata.tags && metadata.tags.some((tag) => tag === 'obsolete');

/**
 * Parses directory recursive
 *
 * @param filtersDir
 * @param filtersMetadata
 * @param platformsPath
 * @param includedFilterIds
 * @param excludedFilterIds
 * @param obsoleteFiltersMetadata
 */
export const parseDirectory = async (
    filtersDir,
    filtersMetadata,
    platformsPath,
    includedFilterIds,
    excludedFilterIds,
    obsoleteFiltersMetadata,
) => {
    const items = fs.readdirSync(filtersDir);
    // eslint-disable-next-line no-restricted-syntax
    for (const directory of items) {
        const filterDir = path.join(filtersDir, directory);
        if (fs.lstatSync(filterDir).isDirectory()) {
            const metadataFilePath = path.join(filterDir, metadataFile);
            if (fs.existsSync(metadataFilePath)) {
                logger.info(`Building filter platforms: ${directory}`);
                // eslint-disable-next-line no-await-in-loop
                await buildFilter(filterDir, platformsPath, includedFilterIds, excludedFilterIds);
                logger.info(`Building filter platforms: ${directory} done`);
                const filterMetadata = loadFilterMetadata(filterDir, includedFilterIds, excludedFilterIds);
                filtersMetadata.push(filterMetadata);
                if (isObsoleteFilter(filterMetadata)) {
                    obsoleteFiltersMetadata.push(filterMetadata);
                }
            } else {
                // eslint-disable-next-line no-await-in-loop
                await parseDirectory(
                    filterDir,
                    filtersMetadata,
                    platformsPath,
                    includedFilterIds,
                    excludedFilterIds,
                    obsoleteFiltersMetadata,
                );
            }
        }
    }
};

/**
 * Generates platform-specific files and metadata based on the provided filters and configurations.
 *
 * @async
 * @param {string} filtersDir - The directory containing filter files to be processed.
 * @param {string|null} platformsPath - The path where platform data will be generated; `null` skips platform output.
 * @param {Array<number>|null} [includedFilterIds] - A list of filter IDs to include.
 * @param {Array<number>|null} [excludedFilterIds] - A list of filter IDs to exclude.
 * @returns {Promise<void>} Resolves when the generation process is complete.
 */
export const generate = async (filtersDir, platformsPath, includedFilterIds, excludedFilterIds) => {
    if (!platformsPath) {
        logger.warn('Platforms build output path is not specified');
        return;
    }

    if (!platformPathsConfig) {
        logger.warn('Platforms configuration is not specified');
        return;
    }

    createDir(platformsPath);

    const filtersMetadata = [];
    const obsoleteFiltersMetadata = [];

    await parseDirectory(
        filtersDir,
        filtersMetadata,
        platformsPath,
        includedFilterIds,
        excludedFilterIds,
        obsoleteFiltersMetadata,
    );

    writeFiltersMetadata(platformsPath, filtersDir, filtersMetadata, obsoleteFiltersMetadata);
    writeLocalScriptRules(platformsPath);

    // reset af the end
    // TODO: find out better way to reset
    filterIdsPool = [];
    metadataFilterIdsPool = [];
};
