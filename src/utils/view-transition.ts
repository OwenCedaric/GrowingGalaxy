/**
 * Generates a CSS-safe `view-transition-name` identifier.
 * Astro `<ClientRouter />` requires identifiers without slashes, spaces, or leading digits.
 */
export function toViewTransitionIdent(prefix: string, raw: string): string {
    const cleanPrefix = prefix.trim().replace(/[^a-zA-Z0-9_-]/g, '-');
    const cleanSuffix = raw
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return cleanSuffix ? `${cleanPrefix}-${cleanSuffix}` : cleanPrefix;
}
