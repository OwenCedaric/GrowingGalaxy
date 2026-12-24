import { useState, useEffect, useRef, useMemo, useSyncExternalStore, type SyntheticEvent } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import SpotlightCard from '@/components/ui/SpotlightCard';
import FadeContent from '@/components/ui/FadeContent';
import {
    RiArrowDownSLine,
    RiArrowRightUpLine,
    RiArticleLine,
    RiCloseLine,
    RiCodeBoxLine,
    RiCompass3Line,
    RiFileTextLine,
    RiImageLine,
    RiSearchLine,
} from '@remixicon/react';
import {
    filterKeywordDocuments,
    normalizePagefindResults,
    resolveSearchScope,
    type PagefindResultData,
    type RawPagefindHit,
    type SearchScope,
    type SearchScopeFilter,
    type SearchSortMode,
} from '@/utils/keyword-search';

interface PagefindSearchHit {
    score?: number;
    words?: number[];
    data(): Promise<PagefindResultData>;
}

interface PagefindModule {
    search(query: string): Promise<{ results: PagefindSearchHit[] }>;
}

declare global {
    interface Window {
        pagefind?: PagefindModule;
    }
}

const SEARCH_URL_EVENT = 'search-url-change';
const KEYWORD_FETCH_LIMIT = 12;
const HIGH_MATCH_RATIO = 0.7;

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

export interface SearchRecentEntry {
    title: string;
    url: string;
    date: string;
}

interface SearchResultsProps {
    suggestedTags?: string[];
    recentPosts?: SearchRecentEntry[];
}

export function parseSearchParams(search: string): { query: string } {
    const params = new URLSearchParams(search);
    const query = params.get('q') || '';
    return { query };
}

export function getCategoryFromUrl(url: string): string {
    return resolveSearchScope(url).label;
}

function getScopeIcon(scope: SearchScope) {
    switch (scope) {
        case 'blog':
            return RiArticleLine;
        case 'traces':
            return RiCompass3Line;
        case 'gallery':
            return RiImageLine;
        case 'projects':
            return RiCodeBoxLine;
        default:
            return RiFileTextLine;
    }
}

export default function SearchResults({ suggestedTags = [], recentPosts = [] }: SearchResultsProps) {
    const searchString = useSyncExternalStore(subscribeSearchUrl, getSearchUrlSnapshot, getSearchUrlServerSnapshot);
    const { query } = parseSearchParams(searchString);
    const trimmedQuery = query.trim();
    const [draftInput, setDraftInput] = useState<string | null>(null);
    const displayInput = draftInput ?? query;
    const searchInputRef = useRef<HTMLInputElement>(null);

    const [filterState, setFilterState] = useState<{
        query: string;
        scope: SearchScopeFilter;
        sortBy: SearchSortMode;
    }>({ query: '', scope: 'all', sortBy: 'relevance' });

    const [expandedState, setExpandedState] = useState<{
        query: string;
        map: Record<string, boolean>;
    }>({ query: '', map: {} });

    const scopeFilter: SearchScopeFilter = filterState.query === trimmedQuery ? filterState.scope : 'all';
    const sortMode: SearchSortMode = filterState.query === trimmedQuery ? filterState.sortBy : 'relevance';
    const expandedDocs = expandedState.query === trimmedQuery ? expandedState.map : {};

    const updateFilter = (patch: Partial<{ scope: SearchScopeFilter; sortBy: SearchSortMode }>) => {
        setFilterState((prev) => {
            const base =
                prev.query === trimmedQuery
                    ? prev
                    : { query: trimmedQuery, scope: 'all' as const, sortBy: 'relevance' as const };
            return { ...base, ...patch, query: trimmedQuery };
        });
    };

    const resetFilters = () => {
        setFilterState({ query: trimmedQuery, scope: 'all', sortBy: 'relevance' });
        setExpandedState({ query: trimmedQuery, map: {} });
    };

    const updateUrlParams = (nextQuery: string) => {
        if (typeof window === 'undefined') return;
        const url = new URL(window.location.href);
        const cleanQuery = nextQuery.trim();
        if (cleanQuery) url.searchParams.set('q', cleanQuery);
        else url.searchParams.delete('q');
        url.searchParams.delete('mode');
        window.history.replaceState({}, '', url);
        window.dispatchEvent(new CustomEvent(SEARCH_URL_EVENT));
    };

    const handleSubmit = (e: SyntheticEvent<HTMLFormElement>) => {
        e.preventDefault();
        setDraftInput(null);
        resetFilters();
        updateUrlParams(displayInput);
    };

    const handleTagClick = (tag: string) => {
        setDraftInput(null);
        resetFilters();
        updateUrlParams(tag);
    };

    const [keywordState, setKeywordState] = useState<{
        query: string;
        hits: RawPagefindHit[];
    }>({ query: '', hits: [] });

    const isReady = Boolean(trimmedQuery) && keywordState.query === trimmedQuery;
    const isLoading = Boolean(trimmedQuery) && !isReady;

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
                const topResults = search.results.slice(0, KEYWORD_FETCH_LIMIT);
                const hits = await Promise.all(
                    topResults.map(async (r) => ({
                        score: r.score,
                        words: r.words,
                        data: await r.data(),
                    })),
                );
                if (!cancelled) {
                    setKeywordState({ query: trimmedQuery, hits });
                }
            } catch (e) {
                console.error('Pagefind error:', e);
                if (!cancelled) {
                    setKeywordState({ query: trimmedQuery, hits: [] });
                }
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [trimmedQuery]);

    const allDocs = useMemo(
        () => (isReady ? normalizePagefindResults(keywordState.hits) : []),
        [isReady, keywordState.hits],
    );

    const scopeCounts = useMemo(() => {
        const counts = {
            all: allDocs.length,
            blog: 0,
            traces: 0,
            gallery: 0,
            projects: 0,
            about: 0,
        };
        for (const doc of allDocs) {
            if (doc.scope in counts) {
                counts[doc.scope as keyof typeof counts]++;
            }
        }
        return counts;
    }, [allDocs]);

    const visibleDocs = useMemo(
        () => filterKeywordDocuments(allDocs, { scope: scopeFilter, sortBy: sortMode }),
        [allDocs, scopeFilter, sortMode],
    );

    const visibleFragmentCount = useMemo(
        () => visibleDocs.reduce((sum, doc) => sum + doc.fragments.length, 0),
        [visibleDocs],
    );

    const hasActiveFilter = scopeFilter !== 'all' || sortMode !== 'relevance';

    const statusSummary = (() => {
        if (!trimmedQuery) return 'Archive Ready';
        if (isLoading) return 'Querying...';
        if (allDocs.length === 0) return '0 matches';
        const sectionNoun = visibleFragmentCount === 1 ? 'section' : 'sections';
        if (scopeFilter !== 'all') {
            return `${visibleDocs.length} / ${allDocs.length} sources · ${visibleFragmentCount} ${sectionNoun}`;
        }
        return `${allDocs.length} ${allDocs.length === 1 ? 'source' : 'sources'} · ${visibleFragmentCount} ${sectionNoun}`;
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
                        placeholder="Search essays, traces, notes..."
                        aria-label="Search archive"
                        className="flex-1 bg-transparent border-none outline-none font-sans text-lg sm:text-xl text-primary-text dark:text-white placeholder:text-secondary-text/60 dark:placeholder:text-zinc-500 min-w-0"
                        autoComplete="off"
                    />
                    {displayInput && (
                        <button
                            type="button"
                            onClick={() => {
                                setDraftInput('');
                                resetFilters();
                                updateUrlParams('');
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
                </div>

                {/* Editorial Scope Filter & Sort Toolbar */}
                {trimmedQuery !== '' && !isLoading && allDocs.length > 0 && (
                    <div className="pt-4 border-t border-black/[0.08] dark:border-white/10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                        {/* Scope Filter Pills */}
                        <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Filter by source">
                            {(
                                [
                                    { id: 'all', label: 'All', count: scopeCounts.all },
                                    { id: 'blog', label: 'Blog', count: scopeCounts.blog },
                                    { id: 'traces', label: 'Traces', count: scopeCounts.traces },
                                    { id: 'gallery', label: 'Gallery', count: scopeCounts.gallery },
                                    { id: 'projects', label: 'Projects', count: scopeCounts.projects },
                                    { id: 'about', label: 'About', count: scopeCounts.about },
                                ] as const
                            ).map((scope) => {
                                const isSelected = scopeFilter === scope.id;
                                const isDisabled = scope.id !== 'all' && scope.count === 0;
                                return (
                                    <button
                                        key={scope.id}
                                        type="button"
                                        disabled={isDisabled}
                                        aria-pressed={isSelected}
                                        onClick={() => updateFilter({ scope: scope.id })}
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

                        {/* Sort & Reset Controls */}
                        <div className="flex items-center gap-2 flex-wrap">
                            <button
                                type="button"
                                aria-pressed={sortMode === 'hits'}
                                onClick={() =>
                                    updateFilter({
                                        sortBy: sortMode === 'relevance' ? 'hits' : 'relevance',
                                    })
                                }
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-mono uppercase tracking-wider border border-black/10 dark:border-white/15 hover:border-black/25 dark:hover:border-white/30 text-secondary-text dark:text-zinc-300 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black/40 dark:focus-visible:ring-white/50"
                                title="Toggle sort order"
                            >
                                <span>Sort: {sortMode === 'relevance' ? 'Match' : 'Hits'}</span>
                            </button>

                            {hasActiveFilter && (
                                <button
                                    type="button"
                                    onClick={resetFilters}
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
                    ) : trimmedQuery !== '' && allDocs.length > 0 ? (
                        <motion.div
                            key="results"
                            initial={{ opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -8 }}
                            transition={{ duration: 0.3 }}
                            className="flex flex-col gap-4 sm:gap-5 w-full"
                        >
                            {visibleDocs.length > 0 ? (
                                visibleDocs.map((doc, index) => {
                                    const ScopeIcon = getScopeIcon(doc.scope);
                                    const isExpanded = Boolean(expandedDocs[doc.key]);
                                    const visibleFragments = isExpanded ? doc.fragments : doc.fragments.slice(0, 1);
                                    const extraCount = doc.fragments.length - 1;
                                    const barWidth = Math.max(12, Math.min(100, Math.round(doc.relativeScore * 100)));
                                    const isHighMatch = doc.relativeScore >= HIGH_MATCH_RATIO;

                                    return (
                                        <FadeContent key={doc.key} delay={index * 50} duration={450} className="w-full">
                                            <SpotlightCard className="p-5 sm:p-6 border border-black/[0.08] dark:border-white/10 hover:border-black/20 dark:hover:border-white/25 bg-white/50 dark:bg-white/[0.02] group transition-all duration-300">
                                                {/* Full-card clickable overlay link */}
                                                <a
                                                    href={doc.url}
                                                    className="absolute inset-0 z-10 rounded-2xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black/50 dark:focus-visible:ring-white/60"
                                                    aria-label={`Open ${doc.title}`}
                                                />

                                                <article className="flex flex-col gap-3.5 relative z-20 pointer-events-none w-full">
                                                    {/* Zone 1: Clean Metadata Strip */}
                                                    <div className="flex items-center justify-between gap-3">
                                                        <div className="flex items-center gap-2.5 flex-wrap text-[11px] font-mono">
                                                            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] uppercase tracking-widest bg-black/[0.05] dark:bg-white/[0.09] text-primary-text dark:text-zinc-200">
                                                                <ScopeIcon className="w-2.5 h-2.5 text-accent dark:text-white" />
                                                                <span>{doc.scopeLabel}</span>
                                                            </span>
                                                            {doc.year && (
                                                                <span className="text-secondary-text dark:text-zinc-400 tabular-nums">
                                                                    {doc.year}
                                                                </span>
                                                            )}
                                                            {doc.fragments.length > 1 && (
                                                                <span className="text-secondary-text dark:text-zinc-400 tabular-nums">
                                                                    · {doc.fragments.length} sections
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
                                                                {doc.matchCount} {doc.matchCount === 1 ? 'hit' : 'hits'}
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
                                                        {visibleFragments.map((frag) => (
                                                            <div key={frag.key} className="space-y-1.5">
                                                                {(frag.section ||
                                                                    (isExpanded && doc.fragments.length > 1)) && (
                                                                    <div className="flex items-center justify-between gap-3 text-[11px] font-mono">
                                                                        {frag.url !== doc.url ? (
                                                                            <a
                                                                                href={frag.url}
                                                                                className="relative z-20 pointer-events-auto text-secondary-text hover:text-primary-text dark:text-zinc-300 dark:hover:text-white hover:underline truncate"
                                                                            >
                                                                                § {frag.section || 'Overview'}
                                                                            </a>
                                                                        ) : (
                                                                            <span className="text-secondary-text dark:text-zinc-300 truncate">
                                                                                § {frag.section || 'Overview'}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                )}
                                                                <div
                                                                    className="search-excerpt text-[13px] sm:text-sm text-primary-text/80 dark:text-zinc-300 leading-relaxed prose dark:prose-invert prose-p:my-0 border-l-2 border-black/10 dark:border-white/15 pl-3.5 line-clamp-3"
                                                                    dangerouslySetInnerHTML={{ __html: frag.excerpt }}
                                                                />
                                                            </div>
                                                        ))}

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
                                                                        : `+ ${extraCount} more ${extraCount === 1 ? 'section' : 'sections'}`}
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
                                        {allDocs.length} {allDocs.length === 1 ? 'source matched' : 'sources matched'}{' '}
                                        outside the active filter criteria.
                                    </p>
                                    <button
                                        type="button"
                                        onClick={resetFilters}
                                        className="px-4 py-1.5 rounded-full text-[11px] font-mono uppercase tracking-widest bg-primary-text text-canvas dark:bg-white dark:text-canvas-dark hover:opacity-85 transition-opacity cursor-pointer"
                                    >
                                        Reset filters
                                    </button>
                                </div>
                            )}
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
                                No fragments or articles match your inquiry. Try different keywords or clear the query
                                to browse popular topics.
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
