export interface McpSearchResult {
    chunk_id: string;
    score: number;
    metadata: {
        doc_id: string;
        url: string;
        canonical_url: string;
        namespace: string;
        text: string;
    };
}

export type AiScope = 'post' | 'about';
export type AiScopeFilter = 'all' | AiScope;
export type AiSortMode = 'relevance' | 'fragments';

export interface ParsedChunkText {
    title: string | null;
    section: string | null;
    excerpt: string;
}

export interface AiFragmentItem {
    chunkId: string;
    score: number;
    section: string | null;
    excerpt: string;
}

export interface AiDocumentGroup {
    key: string;
    docId: string;
    namespace: string;
    scope: AiScope;
    scopeLabel: string;
    year: string | null;
    title: string;
    canonicalUrl: string;
    bestScore: number;
    fragments: AiFragmentItem[];
}

const ALLOWED_AI_NAMESPACES = new Set(['blog', 'pages']);
const CONTEXT_HEADER_RE = /^Context:\s*\[(.+?)\]\s*>\s*\[(.+?)\](?:\r?\n|$)/;
const YEAR_PREFIX_RE = /^(20\d{2})\//;

/**
 * Restricts AI Intel results strictly to blog posts and static pages (About).
 */
export function filterAiSearchResults(results: readonly McpSearchResult[]): McpSearchResult[] {
    return results.filter((r) => ALLOWED_AI_NAMESPACES.has(r.metadata?.namespace));
}

/**
 * Derives a clean fallback display title from a raw document ID when no Context header is present.
 */
export function formatFallbackDocTitle(docId?: string): string {
    if (!docId || !docId.trim()) return 'Untitled';
    const withoutYear = docId.trim().replace(YEAR_PREFIX_RE, '');
    const leaf = withoutYear.split('/').pop() || withoutYear;
    const spaced = leaf.replace(/[-_]+/g, ' ').trim();
    return spaced || docId;
}

/**
 * Extracts a 4-digit year segment from a blog doc_id prefix (e.g. "2026/post-slug" -> "2026").
 */
export function extractDocYear(docId?: string): string | null {
    if (!docId) return null;
    const match = docId.trim().match(YEAR_PREFIX_RE);
    return match ? match[1] : null;
}

/**
 * Maps internal namespace/docId into user-facing scope key and badge label.
 */
export function resolveAiScope(namespace: string, docId?: string): { scope: AiScope; label: string } {
    if (namespace === 'pages') {
        const cleanId = (docId || '').trim().toLowerCase();
        return {
            scope: 'about',
            label: cleanId === 'about' || cleanId === '' ? 'About' : 'Page',
        };
    }
    return {
        scope: 'post',
        label: 'Post',
    };
}

/**
 * Strips raw Markdown syntax from a chunk body so excerpts read like clean editorial prose.
 */
function cleanExcerptBody(body: string, sectionHeader: string | null): string {
    const text = body
        .replace(/^\[(?:Project|Trace Spatial) Context:[^\n]*\]\s*/i, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/^\s*[-*_]{3,}\s*$/gm, '')
        .replace(/```[\s\S]*?```/g, (block) => block.replace(/^```[^\n]*\n?|\n?```$/g, ''))
        .replace(/`([^`]+)`/g, '$1')
        .replace(/(\*\*|__)(.*?)\1/g, '$2')
        .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,!?;:)]|$)/g, '$1$2');

    // Drop a leading markdown heading that duplicates the extracted section breadcrumb
    const lines = text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);

    if (lines.length > 0) {
        const headingMatch = lines[0].match(/^#{1,6}\s+(.+)$/);
        if (headingMatch) {
            const headingText = headingMatch[1].trim();
            if (!sectionHeader || headingText.toLowerCase() === sectionHeader.toLowerCase()) {
                lines.shift();
            } else {
                lines[0] = headingText;
            }
        }
    }

    return lines
        .map((line) => line.replace(/^#{1,6}\s+/, '').replace(/^>\s?/, ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Parses `Context: [Title] > [Section]` metadata out of a vector chunk into structured UI fields.
 */
export function parseAiChunkText(rawText: string, fallbackDocId?: string): ParsedChunkText {
    const normalized = (rawText || '').trim();
    if (!normalized) {
        return {
            title: fallbackDocId ? formatFallbackDocTitle(fallbackDocId) : null,
            section: null,
            excerpt: 'No preview available',
        };
    }

    const headerMatch = normalized.match(CONTEXT_HEADER_RE);
    let parsedTitle: string | null = null;
    let parsedSection: string | null = null;
    let body = normalized;

    if (headerMatch) {
        parsedTitle = headerMatch[1].trim() || null;
        const rawSection = headerMatch[2].trim();
        parsedSection = rawSection && rawSection.toLowerCase() !== 'intro' ? rawSection : null;
        body = normalized.slice(headerMatch[0].length).trim();
    }

    const cleanedBody = cleanExcerptBody(body, parsedSection);
    const excerpt = cleanedBody || (parsedSection ? `${parsedSection}.` : parsedTitle || 'No preview available');

    return {
        title: parsedTitle || (fallbackDocId ? formatFallbackDocTitle(fallbackDocId) : null),
        section: parsedSection,
        excerpt,
    };
}

/**
 * Groups chunk-level AI search hits by document so duplicate fragments from the same post
 * collapse into a single scannable card sorted by best relevance score.
 */
export function groupAiResultsByDocument(results: readonly McpSearchResult[]): AiDocumentGroup[] {
    const allowed = filterAiSearchResults(results);
    const groupsMap = new Map<string, AiDocumentGroup>();

    for (const item of allowed) {
        const docId = item.metadata?.doc_id || '';
        const canonicalUrl = item.metadata?.canonical_url || '#';
        const namespace = item.metadata?.namespace || 'blog';
        const groupKey = canonicalUrl !== '#' ? canonicalUrl : `${namespace}:${docId || item.chunk_id}`;

        const parsed = parseAiChunkText(item.metadata?.text || '', docId);
        const { scope, label } = resolveAiScope(namespace, docId);
        const fragment: AiFragmentItem = {
            chunkId: item.chunk_id,
            score: item.score,
            section: parsed.section,
            excerpt: parsed.excerpt,
        };

        const existing = groupsMap.get(groupKey);
        if (existing) {
            existing.fragments.push(fragment);
            if (item.score > existing.bestScore) {
                existing.bestScore = item.score;
            }
            if (!existing.title && parsed.title) {
                existing.title = parsed.title;
            }
        } else {
            groupsMap.set(groupKey, {
                key: groupKey,
                docId,
                namespace,
                scope,
                scopeLabel: label,
                year: namespace === 'blog' ? extractDocYear(docId) : null,
                title: parsed.title || formatFallbackDocTitle(docId),
                canonicalUrl,
                bestScore: item.score,
                fragments: [fragment],
            });
        }
    }

    const groups = Array.from(groupsMap.values());
    for (const group of groups) {
        group.fragments.sort((a, b) => b.score - a.score);
    }
    groups.sort((a, b) => b.bestScore - a.bestScore);
    return groups;
}

/**
 * Applies user scope, minimum similarity score, and sort order filters to grouped AI results.
 */
export function filterAiDocumentGroups(
    groups: readonly AiDocumentGroup[],
    options: { scope?: AiScopeFilter; minScore?: number; sortBy?: AiSortMode } = {},
): AiDocumentGroup[] {
    const scope = options.scope ?? 'all';
    const minScore = options.minScore ?? 0;
    const sortBy = options.sortBy ?? 'relevance';

    const filtered = groups
        .filter((group) => (scope === 'all' ? true : group.scope === scope))
        .map((group) => {
            if (minScore <= 0) return group;
            const matchingFragments = group.fragments.filter((f) => f.score >= minScore);
            if (matchingFragments.length === 0) return null;
            return {
                ...group,
                bestScore: matchingFragments[0].score,
                fragments: matchingFragments,
            };
        })
        .filter((group): group is AiDocumentGroup => group !== null);

    return [...filtered].sort((a, b) => {
        if (sortBy === 'fragments') {
            return b.fragments.length - a.fragments.length || b.bestScore - a.bestScore;
        }
        return b.bestScore - a.bestScore;
    });
}
