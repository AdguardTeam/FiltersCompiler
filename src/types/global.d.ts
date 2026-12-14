/**
 * Ambient module declarations for JavaScript files imported from TypeScript.
 *
 * During gradual TypeScript migration, `.ts` files may import from `.js`
 * modules that don't have type declarations yet. Instead of a blanket
 * `declare module '*.js'` wildcard (which would type every JS import as `any`
 * and silently disable type checking across all TS↔JS boundaries), we declare
 * each imported JS module explicitly.
 *
 * When adding a new TS file that imports from JS, add a matching declaration
 * here. When a JS module is migrated to TS, remove its declaration below.
 *
 * Remove this file once all source modules have been migrated to TypeScript.
 */

declare module '*/rule/rule-masks.js' {
    export const RuleMasks: Record<string, string>;
    export const SPACE: string;
    export const NOT_CONVERT_HINT: string;
    export const HINT_MASK: string;
    export const NOT_OPTIMIZED_HINT: string;
    export function hasHint(line: string | null | undefined, hint: string): boolean;
    export function isHint(line: string | null | undefined): boolean;
}

declare module '*/converter.js' {
    export function getCanonicalRuleTexts(rule: string): string[];
}

declare module '*/builder-utils.js' {
    export function optimizeDomainBlockingRules(lines: string[]): Promise<string[]>;
}
