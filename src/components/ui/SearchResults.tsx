import { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import SpotlightCard from '@/components/ui/SpotlightCard';
import ScrollFloat from '@/components/ui/ScrollFloat';
import FadeContent from '@/components/ui/FadeContent';
import { RiCloseLine, RiFileSearchLine, RiSearchLine, RiSparkling2Line } from '@remixicon/react';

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

interface McpResult {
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

export default function SearchResults({ suggestedTags = [], recentPosts = [] }: SearchResultsProps) {
    const searchString = useSyncExternalStore(subscribeSearchUrl, getSearchUrlSnapshot, getSearchUrlServerSnapshot);
    const { query, mode: activeTab } = parseSearchParams(searchString);
    const trimmedQuery = query.trim();
    const [draftInput, setDraftInput] = useState<string | null>(null);
    const displayInput = draftInput ?? query;
    const searchInputRef = useRef<HTMLInputElement>(null);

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
        updateUrlParams(displayInput, activeTab);
    };

    const handleTagClick = (tag: string) => {
        setDraftInput(null);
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
        results: McpResult[];
    }>({ query: '', results: [] });

    const keywordResults = trimmedQuery && keywordState.query === trimmedQuery ? keywordState.results : [];
    const isKeywordLoading = Boolean(trimmedQuery) && keywordState.query !== trimmedQuery;
    const aiResults = trimmedQuery && aiState.query === trimmedQuery ? aiState.results : [];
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
                    setKeywordState({ query: trimmedQuery, results: resultsData.slice(0, 5) });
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
                    body: JSON.stringify({ query: trimmedQuery, top_k: 5 }),
                });
                if (response.ok) {
                    const data = (await response.json()) as { results?: McpResult[] };
                    if (!cancelled) {
                        setAiState({
                            query: trimmedQuery,
                            results: data.results ? data.results.slice(0, 5) : [],
                        });
                    }
                    return;
                }
            } catch (e) {
                console.error('AI Search error:', e);
            }
            if (!cancelled) {
                setAiState({ query: trimmedQuery, results: [] });
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [activeTab, trimmedQuery, aiState.query]);

    const currentResults = activeTab === 'keyword' ? keywordResults : aiResults;
    const isLoading = activeTab === 'keyword' ? isKeywordLoading : isAiLoading;

    return (
        <div className="w-full">
            <header className="mb-12 md:mb-16 space-y-8">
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
                        <p className="text-secondary-text dark:text-zinc-400 font-mono text-[10px] md:text-sm tracking-widest uppercase whitespace-nowrap">
                            {trimmedQuery
                                ? isLoading
                                    ? 'Querying...'
                                    : `${currentResults.length} matches`
                                : 'Archive Ready'}
                        </p>
                    </FadeContent>

                    {/* Tab Switcher */}
                    <div className="flex p-1 bg-black/5 dark:bg-white/10 rounded-full backdrop-blur-md shrink-0 border border-black/5 dark:border-white/5">
                        {SEARCH_TABS.map((tab) => (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => handleModeSwitch(tab.id)}
                                className={`relative flex items-center gap-2 px-3 md:px-4 py-2 text-xs font-mono uppercase tracking-widest transition-all cursor-pointer ${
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
            </header>

            <div className="w-full pb-32">
                <AnimatePresence mode="wait">
                    {isLoading ? (
                        <motion.div
                            key="loading"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="flex flex-col gap-24 w-full"
                        >
                            {[1, 2].map((i) => (
                                <div
                                    key={i}
                                    className="w-full min-h-[300px] rounded-3xl p-6 md:p-8 animate-pulse bg-black/5 dark:bg-white/5 border border-black/5 dark:border-white/5"
                                />
                            ))}
                        </motion.div>
                    ) : query.trim() !== '' && currentResults.length > 0 ? (
                        <motion.div
                            key={activeTab}
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -10 }}
                            transition={{ duration: 0.5 }}
                            className="flex flex-col gap-24 w-full"
                        >
                            {activeTab === 'keyword'
                                ? (keywordResults as PagefindResult[]).map((r, index) => (
                                      <FadeContent key={r.url} delay={index * 100} duration={800} className="w-full">
                                          <SpotlightCard className="p-6 md:p-12 border border-black/5 dark:border-white/10">
                                              <article className="flex flex-col gap-6 group relative z-10 w-full">
                                                  <div className="space-y-4">
                                                      <a
                                                          href={r.url}
                                                          className="block group/link after:absolute after:inset-0 after:z-20 after:cursor-pointer"
                                                      >
                                                          <h2 className="text-2xl md:text-3xl font-bold tracking-tight text-primary-text dark:text-white group-hover/link:text-black dark:group-hover/link:text-white transition-colors leading-tight">
                                                              <ScrollFloat
                                                                  text={r.meta?.title || 'Untitled'}
                                                                  className="text-2xl md:text-3xl font-bold tracking-tight"
                                                                  stagger={0.03}
                                                              />
                                                          </h2>
                                                      </a>
                                                      <div className="flex items-center gap-3 text-[10px] font-mono uppercase tracking-[0.2em] text-secondary-text dark:text-zinc-400">
                                                          <span>{getCategoryFromUrl(r.url)}</span>
                                                      </div>
                                                  </div>
                                                  <div
                                                      className="search-excerpt text-sm md:text-base text-primary-text/70 dark:text-primary-text/80 leading-relaxed prose dark:prose-invert prose-p:my-0 line-clamp-3"
                                                      dangerouslySetInnerHTML={{ __html: r.excerpt }}
                                                  />
                                              </article>
                                          </SpotlightCard>
                                      </FadeContent>
                                  ))
                                : (aiResults as McpResult[]).map((r, index) => (
                                      <FadeContent
                                          key={r.chunk_id}
                                          delay={index * 100}
                                          duration={800}
                                          className="w-full"
                                      >
                                          <SpotlightCard className="p-6 md:p-12 border border-black/5 dark:border-white/10 border-l-2 border-l-accent/20">
                                              <article className="flex flex-col gap-6 group relative z-10 w-full">
                                                  <div className="space-y-4">
                                                      <a
                                                          href={r.metadata?.canonical_url || '#'}
                                                          className="block group/link after:absolute after:inset-0 after:z-20 after:cursor-pointer"
                                                      >
                                                          <h2 className="text-2xl md:text-3xl font-bold tracking-tight text-primary-text dark:text-white group-hover/link:text-black dark:group-hover/link:text-white transition-colors leading-tight">
                                                              <ScrollFloat
                                                                  text="Fragment from Content"
                                                                  className="text-xl md:text-2xl font-serif italic mb-2 block text-secondary-text dark:text-zinc-400"
                                                                  stagger={0.03}
                                                              />
                                                              <span>
                                                                  {r.metadata?.doc_id?.replace(/-/g, ' ') ||
                                                                      'Untitled Fragment'}
                                                              </span>
                                                          </h2>
                                                      </a>
                                                      <div className="flex items-center gap-4">
                                                          <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-[0.2em] text-secondary-text dark:text-zinc-300">
                                                              <RiSparkling2Line className="w-3 h-3 text-accent dark:text-white" />
                                                              <span>{r.metadata.namespace}</span>
                                                          </div>
                                                          <div className="text-[10px] font-mono text-secondary-text dark:text-zinc-400 tracking-widest uppercase">
                                                              Similarity: {(r.score * 100).toFixed(1)}%
                                                          </div>
                                                      </div>
                                                  </div>
                                                  <div className="search-excerpt text-sm md:text-base text-primary-text/80 dark:text-primary-text/90 leading-relaxed font-light italic border-l border-black/10 dark:border-white/10 pl-6 line-clamp-4">
                                                      &ldquo;
                                                      {splitHighlightParts(
                                                          r.metadata?.text?.slice(0, 400) || 'No preview available',
                                                          query,
                                                      ).map((part, i) =>
                                                          part.match ? <mark key={i}>{part.text}</mark> : part.text,
                                                      )}
                                                      ...&rdquo;
                                                  </div>
                                              </article>
                                          </SpotlightCard>
                                      </FadeContent>
                                  ))}
                        </motion.div>
                    ) : query.trim() !== '' ? (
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
