import { useState, useEffect, useRef, useMemo, useSyncExternalStore } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import SpotlightCard from '@/components/ui/SpotlightCard';
import FadeContent from '@/components/ui/FadeContent';
import {
    RiArrowDownSLine,
    RiArrowRightUpLine,
    RiCloseLine,
    RiFileSearchLine,
    RiSearchLine,
    RiSparkling2Line,
} from '@remixicon/react';
import {
    filterAiDocumentGroups,
    filterAiSearchResults,
    groupAiResultsByDocument,
    type AiScopeFilter,
    type AiSortMode,
    type McpSearchResult,
} from '@/utils/ai-search';

export { filterAiSearchResults };

interface PagefindModule {
    search(query: string): Promise<{ results: { data(): Promise<PagefindResult> }[] }>;
}

declare global {
    interface Window {
        pagefind?: PagefindModule;
    }
}

const SEARCH_URL_EVENT = 'search-url-change';

const subscribeSearchUrl = (onStoreChange: () => void) => {
    document.addEventListener('astro:page-load', onStoreChange);
    window.addEventListener('popstate', onStoreChange);
    window.addEventListener(SEARCH_URL_EVENT, onStoreChange);
    return () => {
        document.removeEventListener('astro:page-load', onStoreChange);
        window.removeEventListener('popstate', onStoreChange);
        window.removeEventListener(SEARCH_URL_EVENT, onStoreChange);
    };
};

const getSearchUrlSnapshot = () => window.location.search;
const getSearchUrlServerSnapshot = () => '';

type SearchTab = 'keyword' | 'ai';

export interface SearchRecentEntry {
    title: string;
    url: string;
    date: string;
}

interface SearchResultsProps {
    suggestedTags?: string[];
    recentPosts?: SearchRecentEntry[];
}

export function parseSearchParams(search: string): { query: string; mode: SearchTab } {
    const params = new URLSearchParams(search);
    const query = params.get('q') || '';
    const mode: SearchTab = params.get('mode') === 'ai' ? 'ai' : 'keyword';
    return { query, mode };
}

const SEARCH_TABS: readonly { id: SearchTab; label: string; icon: typeof RiFileSearchLine }[] = [
    { id: 'keyword', label: 'Keyword', icon: RiFileSearchLine },
    { id: 'ai', label: 'AI Intel', icon: RiSparkling2Line },
];

interface PagefindResult {
    url: string;
    meta: {
        title: string;
    };
    excerpt: string;
}

export function getCategoryFromUrl(url: string): string {
    if (url.includes('/gallery/')) return 'Gallery';
    if (url.includes('/traces/')) return 'Traces';
    if (url.includes('/projects')) return 'Projects';
    if (url.includes('/about')) return 'About';
    if (url.includes('/blog/')) return 'Blog';
    return 'Page';
}

export function splitHighlightParts(text: string, q: string): { text: string; match: boolean }[] {
    if (!q.trim() || !text) return [{ text, match: false }];
    const words = Array.from(new Set(q.trim().split(/\s+/).filter(Boolean)));
    if (words.length === 0) return [{ text, match: false }];
    const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const pattern = new RegExp(`(${escaped})`, 'gi');
    const parts = text.split(pattern);
    return parts
        .filter((part) => part.length > 0)
        .map((part) => ({
            text: part,
            match: words.some((w) => w.toLowerCase() === part.toLowerCase()),
        }));
}

const HIGH_RELEVANCE_THRESHOLD = 0.5;
const AI_FETCH_TOP_K = 15;
const EXCERPT_PREVIEW_LIMIT = 260;

export default function SearchResults({ suggestedTags = [], recentPosts = [] }: SearchResultsProps) {
    const searchString = useSyncExternalStore(subscribeSearchUrl, getSearchUrlSnapshot, getSearchUrlServerSnapshot);
    const { query, mode: activeTab } = parseSearchParams(searchString);
    const trimmedQuery = query.trim();
    const [draftInput, setDraftInput] = useState<string | null>(null);
    const displayInput = draftInput ?? query;
    const searchInputRef = useRef<HTMLInputElement>(null);

    const [filterState, setFilterState] = useState<{
        query: string;
        scope: AiScopeFilter;
        minScore: number;
        sortBy: AiSortMode;
    }>({ query: '', scope: 'all', minScore: 0, sortBy: 'relevance' });

    const [expandedState, setExpandedState] = useState<{
        query: string;
        map: Record<string, boolean>;
    }>({ query: '', map: {} });

    const aiScopeFilter: AiScopeFilter = filterState.query === trimmedQuery ? filterState.scope : 'all';
    const minScoreFilter = filterState.query === trimmedQuery ? filterState.minScore : 0;
    const aiSortMode: AiSortMode = filterState.query === trimmedQuery ? filterState.sortBy : 'relevance';
    const expandedDocs = expandedState.query === trimmedQuery ? expandedState.map : {};

    const updateAiFilter = (patch: Partial<{ scope: AiScopeFilter; minScore: number; sortBy: AiSortMode }>) => {
        setFilterState((prev) => {
            const base =
                prev.query === trimmedQuery
                    ? prev
                    : { query: trimmedQuery, scope: 'all' as const, minScore: 0, sortBy: 'relevance' as const };
            return { ...base, ...patch, query: trimmedQuery };
        });
    };

    const resetAiFilters = () => {
        setFilterState({ query: trimmedQuery, scope: 'all', minScore: 0, sortBy: 'relevance' });
        setExpandedState({ query: trimmedQuery, map: {} });
    };

    const updateUrlParams = (nextQuery: string, nextMode: SearchTab) => {
        if (typeof window === 'undefined') return;
        const url = new URL(window.location.href);
        const cleanQuery = nextQuery.trim();
        if (cleanQuery) url.searchParams.set('q', cleanQuery);
        else url.searchParams.delete('q');
        if (nextMode === 'ai') url.searchParams.set('mode', 'ai');
        else url.searchParams.delete('mode');
        window.history.replaceState({}, '', url);
        window.dispatchEvent(new CustomEvent(SEARCH_URL_EVENT));
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        setDraftInput(null);
        resetAiFilters();
        updateUrlParams(displayInput, activeTab);
    };

    const handleTagClick = (tag: string) => {
        setDraftInput(null);
        resetAiFilters();
        updateUrlParams(tag, activeTab);
    };

    const handleModeSwitch = (tab: SearchTab) => {
        updateUrlParams(displayInput, tab);
    };

    const [keywordState, setKeywordState] = useState<{
        query: string;
        results: PagefindResult[];
    }>({ query: '', results: [] });

    const [aiState, setAiState] = useState<{
        query: string;
        results: McpSearchResult[];
        error?: string;
    }>({ query: '', results: [] });

    const keywordResults = trimmedQuery && keywordState.query === trimmedQuery ? keywordState.results : [];
    const isKeywordLoading = Boolean(trimmedQuery) && keywordState.query !== trimmedQuery;
    const isAiReady = Boolean(trimmedQuery) && aiState.query === trimmedQuery;
    const aiError = isAiReady ? aiState.error : undefined;
    const isAiLoading = activeTab === 'ai' && Boolean(trimmedQuery) && aiState.query !== trimmedQuery;

    // Perform Keyword Search (Pagefind) asynchronously without synchronous setState in effect
    useEffect(() => {
        if (!trimmedQuery) return;
        let cancelled = false;

        (async () => {
            try {
                if (typeof window.pagefind === 'undefined') {
                    const path = '/pagefind/pagefind.js';
                    window.pagefind = (await import(/* @vite-ignore */ path)) as PagefindModule;
                }
                const search = await window.pagefind.search(trimmedQuery);
                const resultsData = await Promise.all(search.results.map((r) => r.data()));
                if (!cancelled) {
                    setKeywordState({ query: trimmedQuery, results: resultsData.slice(0, 8) });
                }
            } catch (e) {
                console.error('Pagefind error:', e);
                if (!cancelled) {
                    setKeywordState({ query: trimmedQuery, results: [] });
                }
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [trimmedQuery]);

    // Perform AI Search (MCP) when AI tab is active for the current query
    useEffect(() => {
        if (activeTab !== 'ai' || !trimmedQuery || aiState.query === trimmedQuery) return;
        let cancelled = false;

        (async () => {
            try {
                const response = await fetch('/mcp/search', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ query: trimmedQuery, top_k: AI_FETCH_TOP_K }),
                });
                if (response.ok) {
                    const data = (await response.json()) as { results?: McpSearchResult[]; error?: string };
                    if (!cancelled) {
                        setAiState({
                            query: trimmedQuery,
                            results: data.results ? filterAiSearchResults(data.results).slice(0, AI_FETCH_TOP_K) : [],
                            error: data.error,
                        });
                    }
                    return;
                }
                if (!cancelled) {
                    setAiState({
                        query: trimmedQuery,
                        results: [],
                        error: `Search service returned HTTP ${response.status}`,
                    });
                }
                return;
            } catch (e) {
                console.error('AI Search error:', e);
            }
            if (!cancelled) {
                setAiState({
                    query: trimmedQuery,
                    results: [],
                    error: 'AI search service is temporarily unavailable.',
                });
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [activeTab, trimmedQuery, aiState.query]);

    const allAiGroups = useMemo(
        () => (isAiReady ? groupAiResultsByDocument(aiState.results) : []),
        [isAiReady, aiState.results],
    );

    const aiFilterCounts = useMemo(() => {
        let postCount = 0;
        let aboutCount = 0;
        let highCount = 0;
        for (const group of allAiGroups) {
            if (group.scope === 'post') postCount++;
            else aboutCount++;
            if (group.bestScore >= HIGH_RELEVANCE_THRESHOLD) highCount++;
        }
        return { total: allAiGroups.length, postCount, aboutCount, highCount };
    }, [allAiGroups]);

    const visibleAiGroups = useMemo(
        () =>
            filterAiDocumentGroups(allAiGroups, {
                scope: aiScopeFilter,
                minScore: minScoreFilter,
                sortBy: aiSortMode,
            }),
        [allAiGroups, aiScopeFilter, minScoreFilter, aiSortMode],
    );

    const visibleAiFragmentCount = useMemo(
        () => visibleAiGroups.reduce((sum, g) => sum + g.fragments.length, 0),
        [visibleAiGroups],
    );

    const hasActiveAiFilter = aiScopeFilter !== 'all' || minScoreFilter > 0 || aiSortMode !== 'relevance';
    const isLoading = activeTab === 'keyword' ? isKeywordLoading : isAiLoading;
    const hasRawResults = activeTab === 'keyword' ? keywordResults.length > 0 : allAiGroups.length > 0;

    const statusSummary = (() => {
        if (!trimmedQuery) return 'Archive Ready';
        if (isLoading) return 'Querying...';
        if (activeTab === 'keyword') {
            return `${keywordResults.length} ${keywordResults.length === 1 ? 'match' : 'matches'}`;
        }
        if (aiError) return 'Search Unavailable';
        if (allAiGroups.length === 0) return '0 matches';
        const fragmentNoun = visibleAiFragmentCount === 1 ? 'fragment' : 'fragments';
        if (aiScopeFilter !== 'all' || minScoreFilter > 0) {
            return `${visibleAiGroups.length} / ${allAiGroups.length} sources · ${visibleAiFragmentCount} ${fragmentNoun}`;
        }
        return `${allAiGroups.length} ${allAiGroups.length === 1 ? 'source' : 'sources'} · ${visibleAiFragmentCount} ${fragmentNoun}`;
    })();

    return (
        <div className="w-full">
            <header className="mb-8 md:mb-10 space-y-6">
                {/* Direct Search Bar */}
                <form
                    onSubmit={handleSubmit}
                    className="flex items-center gap-3 pb-3 border-b border-black/15 dark:border-white/20 focus-within:border-black/60 dark:focus-within:border-white/70 transition-colors"
                >
                    <RiSearchLine className="w-4 h-4 text-secondary-text dark:text-zinc-400 shrink-0" />
                    <input
                        ref={searchInputRef}
                        type="text"
                        value={displayInput}
                        onChange={(e) => setDraftInput(e.target.value)}
                        placeholder={
                            activeTab === 'ai'
                                ? 'Ask a question or search posts & about...'
                                : 'Search essays, traces, notes...'
                        }
                        aria-label="Search archive"
                        className="flex-1 bg-transparent border-none outline-none font-sans text-lg sm:text-xl text-primary-text dark:text-white placeholder:text-secondary-text/60 dark:placeholder:text-zinc-500 min-w-0"
                        autoComplete="off"
                    />
                    {displayInput && (
                        <button
                            type="button"
                            onClick={() => {
                                setDraftInput('');
                                resetAiFilters();
                                updateUrlParams('', activeTab);
                                searchInputRef.current?.focus();
                            }}
                            aria-label="Clear search query"
                            className="p-1 rounded-full text-secondary-text hover:text-primary-text dark:text-zinc-400 dark:hover:text-white transition-colors cursor-pointer"
                        >
                            <RiCloseLine className="w-4 h-4" />
                        </button>
                    )}
                    <button
                        type="submit"
                        className="px-3.5 py-1.5 rounded-full text-[11px] font-mono uppercase tracking-widest bg-primary-text text-canvas dark:bg-primary-text-dark dark:text-canvas-dark hover:opacity-85 transition-opacity cursor-pointer shrink-0"
                    >
                        Query
                    </button>
                </form>

                <div className="flex items-center justify-between gap-4">
                    <FadeContent delay={100} duration={600}>
                        <p className="text-secondary-text dark:text-zinc-400 font-mono text-[10px] md:text-xs tracking-widest uppercase whitespace-nowrap tabular-nums">
                            {statusSummary}
                        </p>
                    </FadeContent>

                    {/* Tab Switcher */}
                    <div className="flex p-1 bg-black/5 dark:bg-white/10 rounded-full backdrop-blur-md shrink-0 border border-black/5 dark:border-white/5">
                        {SEARCH_TABS.map((tab) => (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => handleModeSwitch(tab.id)}
                                className={`relative flex items-center gap-2 px-3 md:px-4 py-1.5 text-xs font-mono uppercase tracking-widest transition-all cursor-pointer ${
                                    activeTab === tab.id
                                        ? 'text-primary-text dark:text-white'
                                        : 'text-secondary-text dark:text-zinc-400 hover:text-primary-text dark:hover:text-white'
                                }`}
                            >
                                {activeTab === tab.id && (
                                    <motion.div
                                        layoutId="search-tab-bg"
                                        className="absolute inset-0 bg-white dark:bg-white/15 rounded-full shadow-sm"
                                        transition={{ type: 'spring', bounce: 0.2, duration: 0.6 }}
                                    />
                                )}
                                <tab.icon
                                    className={`w-3.5 h-3.5 relative z-10 ${activeTab === tab.id ? 'text-accent dark:text-white' : ''}`}
                                />
                                <span className="relative z-10 hidden md:block">{tab.label}</span>
                            </button>
                        ))}
                    </div>
                </div>

                {/* AI Screening & Filter Toolbar */}
                {activeTab === 'ai' && trimmedQuery !== '' && !isLoading && allAiGroups.length > 0 && (
                    <div className="pt-4 border-t border-black/[0.08] dark:border-white/10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                        {/* Scope Filter Pills */}
                        <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Filter by source">
                            {(
                                [
                                    { id: 'all', label: 'All', count: aiFilterCounts.total },
                                    { id: 'post', label: 'Posts', count: aiFilterCounts.postCount },
                                    { id: 'about', label: 'About', count: aiFilterCounts.aboutCount },
                                ] as const
                            ).map((scope) => {
                                const isSelected = aiScopeFilter === scope.id;
                                const isDisabled = scope.id !== 'all' && scope.count === 0;
                                return (
                                    <button
                                        key={scope.id}
                                        type="button"
                                        disabled={isDisabled}
                                        aria-pressed={isSelected}
                                        onClick={() => updateAiFilter({ scope: scope.id })}
                                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-mono uppercase tracking-wider transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black/40 dark:focus-visible:ring-white/50 ${
                                            isSelected
                                                ? 'bg-primary-text text-canvas dark:bg-white dark:text-canvas-dark'
                                                : 'bg-black/[0.04] hover:bg-black/[0.08] dark:bg-white/[0.07] dark:hover:bg-white/[0.14] text-secondary-text dark:text-zinc-300'
                                        }`}
                                    >
                                        <span>{scope.label}</span>
                                        <span
                                            className={`tabular-nums ${
                                                isSelected ? 'opacity-75' : 'text-secondary-text/75 dark:text-zinc-400'
                                            }`}
                                        >
                                            {scope.count}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>

                        {/* Relevance Threshold & Sort Controls */}
                        <div className="flex items-center gap-2 flex-wrap">
                            <button
                                type="button"
                                disabled={aiFilterCounts.highCount === 0}
                                aria-pressed={minScoreFilter > 0}
                                onClick={() =>
                                    updateAiFilter({ minScore: minScoreFilter > 0 ? 0 : HIGH_RELEVANCE_THRESHOLD })
                                }
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-mono uppercase tracking-wider transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black/40 dark:focus-visible:ring-white/50 ${
                                    minScoreFilter > 0
                                        ? 'bg-primary-text text-canvas dark:bg-white dark:text-canvas-dark'
                                        : 'border border-black/10 dark:border-white/15 hover:border-black/25 dark:hover:border-white/30 text-secondary-text dark:text-zinc-300'
                                }`}
                            >
                                <span>≥ 50%</span>
                                <span className="tabular-nums opacity-75">{aiFilterCounts.highCount}</span>
                            </button>

                            <button
                                type="button"
                                aria-pressed={aiSortMode === 'fragments'}
                                onClick={() =>
                                    updateAiFilter({
                                        sortBy: aiSortMode === 'relevance' ? 'fragments' : 'relevance',
                                    })
                                }
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-mono uppercase tracking-wider border border-black/10 dark:border-white/15 hover:border-black/25 dark:hover:border-white/30 text-secondary-text dark:text-zinc-300 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black/40 dark:focus-visible:ring-white/50"
                                title="Toggle sort order"
                            >
                                <span>Sort: {aiSortMode === 'relevance' ? 'Score' : 'Hits'}</span>
                            </button>

                            {hasActiveAiFilter && (
                                <button
                                    type="button"
                                    onClick={resetAiFilters}
                                    className="px-2 py-1 text-[11px] font-mono uppercase tracking-wider text-secondary-text hover:text-primary-text dark:text-zinc-400 dark:hover:text-white transition-colors cursor-pointer"
                                >
                                    Reset
                                </button>
                            )}
                        </div>
                    </div>
                )}
            </header>

            <div className="w-full pb-28">
                <AnimatePresence mode="wait">
                    {isLoading ? (
                        <motion.div
                            key="loading"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="flex flex-col gap-4 w-full"
                        >
                            {[1, 2, 3].map((i) => (
                                <div
                                    key={i}
                                    className="w-full h-36 rounded-2xl p-6 animate-pulse bg-black/[0.04] dark:bg-white/[0.05] border border-black/5 dark:border-white/5"
                                />
                            ))}
                        </motion.div>
                    ) : trimmedQuery !== '' && hasRawResults ? (
                        <motion.div
                            key={activeTab}
                            initial={{ opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -8 }}
                            transition={{ duration: 0.3 }}
                            className="flex flex-col gap-4 sm:gap-5 w-full"
                        >
                            {activeTab === 'keyword' ? (
                                (keywordResults as PagefindResult[]).map((r, index) => (
                                    <FadeContent key={r.url} delay={index * 60} duration={500} className="w-full">
                                        <SpotlightCard className="p-5 sm:p-6 border border-black/[0.07] dark:border-white/10 hover:border-black/20 dark:hover:border-white/20 transition-all duration-300">
                                            <article className="flex flex-col gap-3 group relative z-10 w-full">
                                                <div className="flex items-center justify-between gap-3">
                                                    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-mono uppercase tracking-widest bg-black/[0.05] dark:bg-white/[0.08] text-secondary-text dark:text-zinc-300">
                                                        {getCategoryFromUrl(r.url)}
                                                    </span>
                                                    <RiArrowRightUpLine className="w-4 h-4 text-secondary-text/60 dark:text-zinc-400 group-hover:text-primary-text dark:group-hover:text-white group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all duration-200" />
                                                </div>
                                                <a
                                                    href={r.url}
                                                    className="block group/link after:absolute after:inset-0 after:z-20 after:cursor-pointer"
                                                >
                                                    <h2 className="text-lg sm:text-xl font-semibold tracking-tight text-primary-text dark:text-white leading-snug">
                                                        {r.meta?.title || 'Untitled'}
                                                    </h2>
                                                </a>
                                                <div
                                                    className="search-excerpt text-[13px] sm:text-sm text-primary-text/75 dark:text-zinc-300 leading-relaxed prose dark:prose-invert prose-p:my-0 line-clamp-3"
                                                    dangerouslySetInnerHTML={{ __html: r.excerpt }}
                                                />
                                            </article>
                                        </SpotlightCard>
                                    </FadeContent>
                                ))
                            ) : visibleAiGroups.length > 0 ? (
                                visibleAiGroups.map((doc, index) => {
                                    const isExpanded = Boolean(expandedDocs[doc.key]);
                                    const visibleFragments = isExpanded ? doc.fragments : doc.fragments.slice(0, 1);
                                    const extraCount = doc.fragments.length - 1;
                                    const scorePercent = (doc.bestScore * 100).toFixed(1);
                                    const barWidth = Math.max(8, Math.min(100, Math.round(doc.bestScore * 100)));
                                    const isHighMatch = doc.bestScore >= HIGH_RELEVANCE_THRESHOLD;

                                    return (
                                        <FadeContent key={doc.key} delay={index * 50} duration={450} className="w-full">
                                            <SpotlightCard className="p-5 sm:p-6 border border-black/[0.08] dark:border-white/10 hover:border-black/20 dark:hover:border-white/25 bg-white/50 dark:bg-white/[0.02] group transition-all duration-300">
                                                {/* Full-card clickable overlay link */}
                                                <a
                                                    href={doc.canonicalUrl}
                                                    className="absolute inset-0 z-10 rounded-2xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black/50 dark:focus-visible:ring-white/60"
                                                    aria-label={`Open ${doc.title}`}
                                                />

                                                <article className="flex flex-col gap-3.5 relative z-20 pointer-events-none w-full">
                                                    {/* Zone 1: Clean Metadata Strip */}
                                                    <div className="flex items-center justify-between gap-3">
                                                        <div className="flex items-center gap-2.5 flex-wrap text-[11px] font-mono">
                                                            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] uppercase tracking-widest bg-black/[0.05] dark:bg-white/[0.09] text-primary-text dark:text-zinc-200">
                                                                <RiSparkling2Line className="w-2.5 h-2.5 text-accent dark:text-white" />
                                                                <span>{doc.scopeLabel}</span>
                                                            </span>
                                                            {doc.year && (
                                                                <span className="text-secondary-text dark:text-zinc-400 tabular-nums">
                                                                    {doc.year}
                                                                </span>
                                                            )}
                                                            {doc.fragments.length > 1 && (
                                                                <span className="text-secondary-text dark:text-zinc-400 tabular-nums">
                                                                    · {doc.fragments.length} fragments
                                                                </span>
                                                            )}
                                                        </div>

                                                        <div className="flex items-center gap-2 shrink-0">
                                                            <div
                                                                className="hidden sm:block w-12 h-1 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden"
                                                                aria-hidden="true"
                                                            >
                                                                <div
                                                                    className={`h-full rounded-full transition-all duration-300 ${
                                                                        isHighMatch
                                                                            ? 'bg-primary-text dark:bg-white'
                                                                            : 'bg-black/40 dark:bg-white/45'
                                                                    }`}
                                                                    style={{ width: `${barWidth}%` }}
                                                                />
                                                            </div>
                                                            <span
                                                                className={`text-[11px] font-mono tabular-nums tracking-wider ${
                                                                    isHighMatch
                                                                        ? 'text-primary-text dark:text-white font-medium'
                                                                        : 'text-secondary-text dark:text-zinc-400'
                                                                }`}
                                                            >
                                                                {scorePercent}%
                                                            </span>
                                                        </div>
                                                    </div>

                                                    {/* Zone 2: Clean Document Title */}
                                                    <div className="flex items-start justify-between gap-3">
                                                        <h2 className="text-lg sm:text-xl font-semibold tracking-tight text-primary-text dark:text-white leading-snug group-hover:text-black dark:group-hover:text-white transition-colors">
                                                            {doc.title}
                                                        </h2>
                                                        <RiArrowRightUpLine className="w-4 h-4 shrink-0 mt-1 text-secondary-text/60 dark:text-zinc-400 group-hover:text-primary-text dark:group-hover:text-white group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all duration-200" />
                                                    </div>

                                                    {/* Zone 3: Structured Fragment Previews */}
                                                    <div className="pt-3 border-t border-black/[0.06] dark:border-white/[0.08] space-y-3">
                                                        {visibleFragments.map((frag) => {
                                                            const clipped = frag.excerpt.slice(
                                                                0,
                                                                EXCERPT_PREVIEW_LIMIT,
                                                            );
                                                            const isClipped =
                                                                frag.excerpt.length > EXCERPT_PREVIEW_LIMIT;
                                                            return (
                                                                <div key={frag.chunkId} className="space-y-1.5">
                                                                    {(frag.section ||
                                                                        (isExpanded && doc.fragments.length > 1)) && (
                                                                        <div className="flex items-center justify-between gap-3 text-[11px] font-mono">
                                                                            <span className="text-secondary-text dark:text-zinc-300 truncate">
                                                                                § {frag.section || 'Overview'}
                                                                            </span>
                                                                            {isExpanded && doc.fragments.length > 1 && (
                                                                                <span className="text-[10px] tabular-nums text-secondary-text/80 dark:text-zinc-400 shrink-0">
                                                                                    {(frag.score * 100).toFixed(1)}%
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                    )}
                                                                    <p className="search-excerpt text-[13px] sm:text-sm text-primary-text/80 dark:text-zinc-300 leading-relaxed border-l-2 border-black/10 dark:border-white/15 pl-3.5 line-clamp-3">
                                                                        {splitHighlightParts(clipped, query).map(
                                                                            (part, i) =>
                                                                                part.match ? (
                                                                                    <mark key={i}>{part.text}</mark>
                                                                                ) : (
                                                                                    part.text
                                                                                ),
                                                                        )}
                                                                        {isClipped ? '...' : ''}
                                                                    </p>
                                                                </div>
                                                            );
                                                        })}

                                                        {extraCount > 0 && (
                                                            <button
                                                                type="button"
                                                                aria-expanded={isExpanded}
                                                                onClick={() =>
                                                                    setExpandedState((prev) => {
                                                                        const base =
                                                                            prev.query === trimmedQuery ? prev.map : {};
                                                                        return {
                                                                            query: trimmedQuery,
                                                                            map: { ...base, [doc.key]: !base[doc.key] },
                                                                        };
                                                                    })
                                                                }
                                                                className="relative z-20 pointer-events-auto inline-flex items-center gap-1 pt-0.5 text-[11px] font-mono uppercase tracking-wider text-secondary-text hover:text-primary-text dark:text-zinc-400 dark:hover:text-white transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black/40 dark:focus-visible:ring-white/50 rounded"
                                                            >
                                                                <span>
                                                                    {isExpanded
                                                                        ? 'Show less'
                                                                        : `+ ${extraCount} more ${extraCount === 1 ? 'fragment' : 'fragments'}`}
                                                                </span>
                                                                <RiArrowDownSLine
                                                                    className={`w-3.5 h-3.5 transition-transform duration-200 ${
                                                                        isExpanded ? 'rotate-180' : ''
                                                                    }`}
                                                                />
                                                            </button>
                                                        )}
                                                    </div>
                                                </article>
                                            </SpotlightCard>
                                        </FadeContent>
                                    );
                                })
                            ) : (
                                <div className="py-16 px-6 rounded-2xl border border-dashed border-black/10 dark:border-white/15 text-center space-y-4">
                                    <p className="font-serif text-2xl italic text-primary-text dark:text-white">
                                        No results match the current filter.
                                    </p>
                                    <p className="text-xs sm:text-sm font-sans text-secondary-text dark:text-zinc-400">
                                        {allAiGroups.length}{' '}
                                        {allAiGroups.length === 1 ? 'source matched' : 'sources matched'} outside the
                                        active filter criteria.
                                    </p>
                                    <button
                                        type="button"
                                        onClick={resetAiFilters}
                                        className="px-4 py-1.5 rounded-full text-[11px] font-mono uppercase tracking-widest bg-primary-text text-canvas dark:bg-white dark:text-canvas-dark hover:opacity-85 transition-opacity cursor-pointer"
                                    >
                                        Reset filters
                                    </button>
                                </div>
                            )}
                        </motion.div>
                    ) : activeTab === 'ai' && aiError ? (
                        <motion.div
                            key="ai-error"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            className="py-16 px-6 rounded-2xl border border-dashed border-black/15 dark:border-white/15 max-w-2xl space-y-4"
                        >
                            <p className="text-primary-text dark:text-white font-serif text-2xl md:text-3xl italic">
                                AI search is temporarily unavailable.
                            </p>
                            <p className="text-xs sm:text-sm font-sans text-secondary-text dark:text-zinc-300 leading-relaxed">
                                {aiError}. You can retry or switch to Keyword search for instant local results.
                            </p>
                            <div className="flex items-center gap-3 pt-1">
                                <button
                                    type="button"
                                    onClick={() => setAiState({ query: '', results: [] })}
                                    className="px-4 py-1.5 rounded-full text-[11px] font-mono uppercase tracking-widest bg-primary-text text-canvas dark:bg-white dark:text-canvas-dark hover:opacity-85 transition-opacity cursor-pointer"
                                >
                                    Retry
                                </button>
                                <button
                                    type="button"
                                    onClick={() => handleModeSwitch('keyword')}
                                    className="px-4 py-1.5 rounded-full text-[11px] font-mono uppercase tracking-widest border border-black/15 dark:border-white/20 text-secondary-text hover:text-primary-text dark:text-zinc-300 dark:hover:text-white transition-colors cursor-pointer"
                                >
                                    Use Keyword
                                </button>
                            </div>
                        </motion.div>
                    ) : trimmedQuery !== '' ? (
                        <motion.div
                            key="empty"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            className="py-24 flex flex-col justify-center max-w-2xl"
                        >
                            <p className="text-primary-text font-serif text-3xl md:text-4xl italic mb-6">
                                The archive returns nothing.
                            </p>
                            <p className="text-sm md:text-base font-sans font-light text-secondary-text dark:text-zinc-300 leading-relaxed">
                                No fragments or articles match your inquiry. Try switching to{' '}
                                {activeTab === 'keyword' ? 'AI Intel' : 'Keyword'} search for a different perspective.
                            </p>
                        </motion.div>
                    ) : (
                        <motion.div
                            key="idle"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            className="py-8 md:py-12 space-y-12"
                        >
                            {suggestedTags.length > 0 && (
                                <section className="space-y-4">
                                    <h2 className="text-xs font-mono uppercase tracking-widest text-secondary-text dark:text-zinc-400">
                                        Popular Topics
                                    </h2>
                                    <div className="flex flex-wrap gap-2.5">
                                        {suggestedTags.map((tag) => (
                                            <button
                                                key={tag}
                                                type="button"
                                                onClick={() => handleTagClick(tag)}
                                                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-mono bg-black/[0.04] hover:bg-black/[0.08] dark:bg-white/[0.08] dark:hover:bg-white/[0.15] text-primary-text dark:text-zinc-200 border border-black/[0.06] dark:border-white/10 transition-colors cursor-pointer"
                                            >
                                                <span className="text-secondary-text dark:text-zinc-400">#</span>
                                                <span>{tag}</span>
                                            </button>
                                        ))}
                                    </div>
                                </section>
                            )}

                            {recentPosts.length > 0 && (
                                <section className="space-y-4">
                                    <h2 className="text-xs font-mono uppercase tracking-widest text-secondary-text dark:text-zinc-400">
                                        Recent Writing
                                    </h2>
                                    <ul className="divide-y divide-black/5 dark:divide-white/10 border-t border-b border-black/5 dark:border-white/10">
                                        {recentPosts.map((post) => (
                                            <li key={post.url}>
                                                <a
                                                    href={post.url}
                                                    className="flex items-baseline justify-between gap-4 py-3.5 group hover:bg-black/[0.02] dark:hover:bg-white/[0.02] px-2 -mx-2 rounded-lg transition-colors"
                                                >
                                                    <span className="text-sm sm:text-base font-medium text-primary-text dark:text-zinc-100 group-hover:underline">
                                                        {post.title}
                                                    </span>
                                                    <span className="text-xs font-mono text-secondary-text dark:text-zinc-400 shrink-0 tabular-nums">
                                                        {post.date}
                                                    </span>
                                                </a>
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                            )}
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
        </div>
    );
}
