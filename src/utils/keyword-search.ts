export type SearchScope = 'blog' | 'traces' | 'gallery' | 'projects' | 'about' | 'page';
export type SearchScopeFilter = 'all' | 'blog' | 'traces' | 'gallery' | 'projects' | 'about';
export type SearchSortMode = 'relevance' | 'hits';

export interface PagefindSubResult {
    title: string;
    url: string;
    excerpt: string;
}

export interface PagefindResultData {
    url: string;
    meta?: {
        title?: string;
        year?: string;
    };
    excerpt: string;
    sub_results?: PagefindSubResult[];
}

export interface RawPagefindHit {
    score?: number;
    words?: number[];
    data: PagefindResultData;
}

export interface KeywordFragmentItem {
    key: string;
    url: string;
    section: string | null;
    excerpt: string;
}

export interface KeywordDocumentItem {
    key: string;
    url: string;
    title: string;
    scope: SearchScope;
    scopeLabel: string;
    year: string | null;
    score: number;
    relativeScore: number;
    matchCount: number;
    fragments: KeywordFragmentItem[];
}

const URL_YEAR_RE = /(?:^|\/)(?:blog|traces|gallery)\/(20\d{2})(?:\/|$)/;
const STRICT_YEAR_RE = /^(20\d{2})$/;

/**
 * Classifies a site URL into its editorial collection scope and user-facing badge label.
 */
export function resolveSearchScope(url: string): { scope: SearchScope; label: string } {
    if (url.includes('/gallery/')) return { scope: 'gallery', label: 'Gallery' };
    if (url.includes('/traces/')) return { scope: 'traces', label: 'Traces' };
    if (url.includes('/projects')) return { scope: 'projects', label: 'Projects' };
    if (url.includes('/about')) return { scope: 'about', label: 'About' };
    if (url.includes('/blog/')) return { scope: 'blog', label: 'Blog' };
    return { scope: 'page', label: 'Page' };
}

/**
 * Extracts a 4-digit publication year from Pagefind metadata or URL path segments.
 */
export function extractYearFromResult(url: string, metaYear?: string): string | null {
    if (metaYear) {
        const cleanMeta = metaYear.trim();
        if (STRICT_YEAR_RE.test(cleanMeta)) return cleanMeta;
    }
    const urlMatch = url.match(URL_YEAR_RE);
    return urlMatch ? urlMatch[1] : null;
}

/**
 * Builds structured section fragments from Pagefind `sub_results`, deduplicating identical
 * snippets and omitting redundant section headers when the match sits in the document lead.
 */
export function buildKeywordFragments(data: PagefindResultData): KeywordFragmentItem[] {
    const docUrl = data.url || '#';
    const docTitle = (data.meta?.title || '').trim();
    const fragments: KeywordFragmentItem[] = [];
    const seen = new Set<string>();

    if (Array.isArray(data.sub_results)) {
        for (let i = 0; i < data.sub_results.length; i++) {
            const sub = data.sub_results[i];
            const excerpt = (sub?.excerpt || '').trim();
            if (!excerpt) continue;

            const fragUrl = (sub.url || '').trim() || docUrl;
            const rawTitle = (sub.title || '').trim();
            const hasSectionAnchor = fragUrl.includes('#') && fragUrl !== docUrl;
            const isSameAsDocTitle = docTitle !== '' && rawTitle.toLowerCase() === docTitle.toLowerCase();
            const section = rawTitle && (hasSectionAnchor || !isSameAsDocTitle) ? rawTitle : null;

            const dedupKey = `${section ?? ''}::${excerpt}`;
            if (seen.has(dedupKey)) continue;
            seen.add(dedupKey);

            fragments.push({
                key: `${fragUrl}::${i}`,
                url: fragUrl,
                section,
                excerpt,
            });
        }
    }

    if (fragments.length === 0) {
        fragments.push({
            key: `${docUrl}::overview`,
            url: docUrl,
            section: null,
            excerpt: (data.excerpt || '').trim() || 'No preview available',
        });
    }

    return fragments;
}

/**
 * Normalizes raw Pagefind search results into editorial document cards with relative match
 * strength and section-level fragments.
 */
export function normalizePagefindResults(hits: readonly RawPagefindHit[]): KeywordDocumentItem[] {
    if (hits.length === 0) return [];

    let maxScore = 0;
    for (const hit of hits) {
        if (typeof hit.score === 'number' && Number.isFinite(hit.score) && hit.score > maxScore) {
            maxScore = hit.score;
        }
    }

    return hits.map((hit, index) => {
        const url = hit.data.url || '#';
        const title = (hit.data.meta?.title || '').trim() || 'Untitled';
        const { scope, label } = resolveSearchScope(url);
        const year = extractYearFromResult(url, hit.data.meta?.year);
        const fragments = buildKeywordFragments(hit.data);
        const rawScore = typeof hit.score === 'number' && Number.isFinite(hit.score) && hit.score > 0 ? hit.score : 0;
        const relativeScore =
            maxScore > 0 ? Math.max(0.08, Math.min(1, rawScore / maxScore)) : Math.max(0.25, 1 - index * 0.1);
        const matchCount = Array.isArray(hit.words) && hit.words.length > 0 ? hit.words.length : fragments.length;

        return {
            key: `${url}::${index}`,
            url,
            title,
            scope,
            scopeLabel: label,
            year,
            score: rawScore,
            relativeScore,
            matchCount,
            fragments,
        };
    });
}

/**
 * Filters normalized Pagefind documents by archive scope and applies sort order.
 */
export function filterKeywordDocuments(
    items: readonly KeywordDocumentItem[],
    options: { scope?: SearchScopeFilter; sortBy?: SearchSortMode } = {},
): KeywordDocumentItem[] {
    const scope = options.scope ?? 'all';
    const sortBy = options.sortBy ?? 'relevance';

    const filtered = items.filter((item) => (scope === 'all' ? true : item.scope === scope));

    if (sortBy === 'hits') {
        return [...filtered].sort(
            (a, b) => b.fragments.length - a.fragments.length || b.matchCount - a.matchCount || b.score - a.score,
        );
    }

    return [...filtered];
}
