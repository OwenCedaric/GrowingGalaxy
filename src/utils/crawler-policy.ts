export interface CrawlerGroupConfig {
    enabled: boolean;
    comment?: string;
    userAgents: readonly string[];
}

export interface CrawlerGroupsConfig {
    /** Traditional search & site monitoring crawlers (e.g. Baiduspider). */
    search?: Partial<CrawlerGroupConfig> | null;
    /** AI training, search, and assistant fetchers (e.g. ERNIEBot, ClaudeBot). */
    ai?: Partial<CrawlerGroupConfig> | null;
    [groupName: string]: Partial<CrawlerGroupConfig> | null | undefined;
}

export interface ResolvedCrawlerGroup {
    id: string;
    comment: string;
    userAgents: readonly string[];
}

export interface CrawlerPolicyConfig {
    /** Whether crawler restriction is active across the site (robots.txt + edge Worker). */
    enabled: boolean;
    /** Whether the Cloudflare Worker actively blocks matched crawlers at the edge. */
    blockAtEdge: boolean;
    /** Whether matched crawlers can still read /robots.txt (200 OK) to discover Disallow rules. */
    allowRobotsTxt: boolean;
    /** HTTP status code returned to blocked crawlers at the edge (400-599, default 403). */
    statusCode: number;
    /** Global paths disallowed for `User-agent: *` in robots.txt (empty => `Allow: /`). */
    disallowPaths: readonly string[];
    /** Grouped User-Agent rules used to render structured robots.txt blocks. */
    blockedGroups: readonly ResolvedCrawlerGroup[];
    /** Effective flattened User-Agent tokens/substrings blocked from crawling the site. */
    blockedUserAgents: readonly string[];
}

export interface CrawlerConfigInput {
    enabled?: boolean;
    blockAtEdge?: boolean;
    allowRobotsTxt?: boolean;
    statusCode?: number;
    disallowPaths?: readonly string[];
    groups?: CrawlerGroupsConfig | null;
    blockedUserAgents?: readonly string[];
}

export interface SiteConfigWithCrawlers {
    crawlers?: CrawlerConfigInput | null;
}

export const DEFAULT_SEARCH_CRAWLERS = [
    // Baidu search & monitoring crawlers
    'Baiduspider',
    'Baiduspider-render',
    'Baiduspider-image',
    'Baiduspider-video',
    'Baiduspider-news',
    'Baiduspider-favo',
    'Baiduspider-cpro',
    'Baiduspider-ads',
    'Baiduspider-mobile',
    'Baidu-YunGuanCe',
    'Baidu-Transcoder',
] as const;

export const DEFAULT_AI_CRAWLERS = [
    // Baidu AI / ERNIE crawlers
    'ERNIEBot',
    'YiyanBot',
    // Anthropic / Claude crawlers & fetchers
    'ClaudeBot',
    'Claude-User',
    'Claude-SearchBot',
    'Claude-Agent',
    'Claude-Web',
    'claude-code',
    'anthropic-ai',
] as const;

const DEFAULT_GROUP_COMMENTS: Record<string, string> = {
    search: 'Block search & monitoring crawlers',
    ai: 'Block AI crawlers & fetchers',
    custom: 'Block custom crawlers',
};

export const DEFAULT_BLOCKED_GROUPS: readonly ResolvedCrawlerGroup[] = [
    {
        id: 'search',
        comment: DEFAULT_GROUP_COMMENTS.search,
        userAgents: [...DEFAULT_SEARCH_CRAWLERS],
    },
    {
        id: 'ai',
        comment: DEFAULT_GROUP_COMMENTS.ai,
        userAgents: [...DEFAULT_AI_CRAWLERS],
    },
];

export const DEFAULT_BLOCKED_USER_AGENTS = [...DEFAULT_SEARCH_CRAWLERS, ...DEFAULT_AI_CRAWLERS] as const;

export const DEFAULT_CRAWLER_POLICY: CrawlerPolicyConfig = {
    enabled: true,
    blockAtEdge: true,
    allowRobotsTxt: true,
    statusCode: 403,
    disallowPaths: [],
    blockedGroups: DEFAULT_BLOCKED_GROUPS.map((group) => ({
        ...group,
        userAgents: [...group.userAgents],
    })),
    blockedUserAgents: [...DEFAULT_BLOCKED_USER_AGENTS],
};

function resolveStatusCode(raw: unknown): number {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 400 || raw > 599) {
        return DEFAULT_CRAWLER_POLICY.statusCode;
    }
    return raw;
}

/**
 * Sanitizes, trims, drops empty entries, and case-insensitively deduplicates
 * configured User-Agent tokens while preserving first-seen casing.
 */
export function normalizeBlockedUserAgents(agents: readonly unknown[]): string[] {
    const normalized: string[] = [];
    const seen = new Set<string>();

    for (const raw of agents) {
        if (typeof raw !== 'string') continue;
        const token = raw.replace(/[\r\n]+/g, ' ').trim();
        if (!token) continue;
        const key = token.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        normalized.push(token);
    }

    return normalized;
}

function normalizeDisallowPaths(paths: readonly unknown[] | undefined): string[] {
    if (!Array.isArray(paths)) return [];
    const normalized: string[] = [];
    const seen = new Set<string>();

    for (const raw of paths) {
        if (typeof raw !== 'string') continue;
        const clean = raw.replace(/[\r\n]+/g, '').trim();
        if (!clean) continue;
        const withSlash = clean.startsWith('/') ? clean : `/${clean}`;
        if (seen.has(withSlash)) continue;
        seen.add(withSlash);
        normalized.push(withSlash);
    }

    return normalized;
}

function resolveGroupComment(groupName: string, explicitComment?: string): string {
    if (typeof explicitComment === 'string') {
        const clean = explicitComment.replace(/[\r\n]+/g, ' ').trim();
        if (clean) return clean;
    }
    return DEFAULT_GROUP_COMMENTS[groupName] ?? `Block ${groupName} crawlers`;
}

function resolveRawGroups(groups: CrawlerGroupsConfig): ResolvedCrawlerGroup[] {
    const resolved: ResolvedCrawlerGroup[] = [];

    for (const [groupName, group] of Object.entries(groups)) {
        if (!group) continue;
        const groupEnabled = group.enabled ?? true;
        if (!groupEnabled) continue;

        let rawAgents: readonly string[];
        if (Array.isArray(group.userAgents)) {
            rawAgents = group.userAgents;
        } else if (groupName === 'search') {
            rawAgents = DEFAULT_SEARCH_CRAWLERS;
        } else if (groupName === 'ai') {
            rawAgents = DEFAULT_AI_CRAWLERS;
        } else {
            rawAgents = [];
        }

        const userAgents = normalizeBlockedUserAgents(rawAgents);
        if (userAgents.length === 0) continue;

        resolved.push({
            id: groupName,
            comment: resolveGroupComment(groupName, group.comment),
            userAgents,
        });
    }

    return resolved;
}

function deduplicateGroups(groups: readonly ResolvedCrawlerGroup[]): {
    groups: ResolvedCrawlerGroup[];
    flattened: string[];
} {
    const dedupedGroups: ResolvedCrawlerGroup[] = [];
    const flattened: string[] = [];
    const seen = new Set<string>();

    for (const group of groups) {
        const uniqueAgents: string[] = [];
        for (const agent of normalizeBlockedUserAgents(group.userAgents)) {
            const key = agent.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            uniqueAgents.push(agent);
            flattened.push(agent);
        }
        if (uniqueAgents.length > 0) {
            dedupedGroups.push({
                id: group.id,
                comment: group.comment,
                userAgents: uniqueAgents,
            });
        }
    }

    return { groups: dedupedGroups, flattened };
}

/**
 * Normalizes a partial or grouped crawler configuration against safe defaults.
 */
export function normalizeCrawlerPolicy(raw?: CrawlerConfigInput | null): CrawlerPolicyConfig {
    if (!raw) {
        return {
            ...DEFAULT_CRAWLER_POLICY,
            disallowPaths: [],
            blockedGroups: DEFAULT_BLOCKED_GROUPS.map((group) => ({
                ...group,
                userAgents: [...group.userAgents],
            })),
            blockedUserAgents: [...DEFAULT_BLOCKED_USER_AGENTS],
        };
    }

    const hasGroups = Boolean(raw.groups && typeof raw.groups === 'object');
    let candidateGroups: ResolvedCrawlerGroup[];

    if (hasGroups) {
        candidateGroups = resolveRawGroups(raw.groups as CrawlerGroupsConfig);
        if (Array.isArray(raw.blockedUserAgents)) {
            const extra = normalizeBlockedUserAgents(raw.blockedUserAgents);
            if (extra.length > 0) {
                candidateGroups.push({
                    id: 'custom',
                    comment: DEFAULT_GROUP_COMMENTS.custom,
                    userAgents: extra,
                });
            }
        }
    } else if (Array.isArray(raw.blockedUserAgents)) {
        const explicit = normalizeBlockedUserAgents(raw.blockedUserAgents);
        candidateGroups =
            explicit.length > 0
                ? [
                      {
                          id: 'custom',
                          comment: 'Block configured crawlers',
                          userAgents: explicit,
                      },
                  ]
                : [];
    } else {
        candidateGroups = DEFAULT_BLOCKED_GROUPS.map((group) => ({
            ...group,
            userAgents: [...group.userAgents],
        }));
    }

    const { groups, flattened } = deduplicateGroups(candidateGroups);

    return {
        enabled: raw.enabled ?? DEFAULT_CRAWLER_POLICY.enabled,
        blockAtEdge: raw.blockAtEdge ?? DEFAULT_CRAWLER_POLICY.blockAtEdge,
        allowRobotsTxt: raw.allowRobotsTxt ?? DEFAULT_CRAWLER_POLICY.allowRobotsTxt,
        statusCode: resolveStatusCode(raw.statusCode),
        disallowPaths: normalizeDisallowPaths(raw.disallowPaths),
        blockedGroups: groups,
        blockedUserAgents: flattened,
    };
}

/**
 * Resolves effective crawler policy from SITE_CONFIG (safe when `crawlers` is omitted).
 */
export function resolveCrawlerConfig(siteConfig?: SiteConfigWithCrawlers | null): CrawlerPolicyConfig {
    return normalizeCrawlerPolicy(siteConfig?.crawlers);
}

/**
 * Returns the matching blocked User-Agent rule if the header belongs to a restricted crawler.
 */
export function matchBlockedCrawler(userAgent: string | null | undefined, policy: CrawlerPolicyConfig): string | null {
    if (!policy.enabled || !userAgent) return null;
    const normalizedUa = userAgent.trim().toLowerCase();
    if (!normalizedUa) return null;

    for (const token of normalizeBlockedUserAgents(policy.blockedUserAgents)) {
        if (normalizedUa.includes(token.toLowerCase())) {
            return token;
        }
    }

    return null;
}

/**
 * Evaluates an incoming edge request against the configured crawler policy.
 * Returns a blocking HTTP response if denied, or null to allow normal processing.
 */
export function evaluateCrawlerRequest(request: Request, url: URL, policy: CrawlerPolicyConfig): Response | null {
    if (!policy.enabled || !policy.blockAtEdge) return null;

    if (
        policy.allowRobotsTxt &&
        url.pathname === '/robots.txt' &&
        (request.method === 'GET' || request.method === 'HEAD')
    ) {
        return null;
    }

    const matched = matchBlockedCrawler(request.headers.get('User-Agent'), policy);
    if (!matched) return null;

    const status = resolveStatusCode(policy.statusCode);
    return new Response(request.method === 'HEAD' ? null : `Access denied for crawler (${matched}).`, {
        status,
        headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'private, no-store',
            Vary: 'User-Agent',
            'X-Robots-Tag': 'noindex, nofollow',
            'X-Content-Type-Options': 'nosniff',
        },
    });
}

/**
 * Builds /robots.txt content using grouped multi-User-agent blocks sharing a single Disallow: / rule.
 */
export function buildRobotsTxt(siteUrl: string, policy: CrawlerPolicyConfig): string {
    const cleanSite = siteUrl.replace(/\/+$/, '');
    const blocks: string[] = [];

    const sourceGroups: readonly ResolvedCrawlerGroup[] = !policy.enabled
        ? []
        : policy.blockedGroups?.length
          ? policy.blockedGroups
          : policy.blockedUserAgents.length
            ? [
                  {
                      id: 'custom',
                      comment: 'Block configured crawlers',
                      userAgents: normalizeBlockedUserAgents(policy.blockedUserAgents),
                  },
              ]
            : [];

    const { groups, flattened } = deduplicateGroups(sourceGroups);
    const hasWildcard = flattened.includes('*');
    const disallowPaths = policy.enabled ? normalizeDisallowPaths(policy.disallowPaths) : [];

    if (hasWildcard) {
        blocks.push('User-agent: *\nDisallow: /');
    } else if (disallowPaths.length > 0) {
        blocks.push(['User-agent: *', ...disallowPaths.map((p) => `Disallow: ${p}`)].join('\n'));
    } else {
        blocks.push('User-agent: *\nAllow: /');
    }

    for (const group of groups) {
        const agents = group.userAgents.filter((agent) => agent !== '*');
        if (agents.length === 0) continue;

        const lines = [
            ...(group.comment ? [`# ${group.comment}`] : []),
            ...agents.map((agent) => `User-agent: ${agent}`),
            'Disallow: /',
        ];
        blocks.push(lines.join('\n'));
    }

    blocks.push(`Sitemap: ${cleanSite}/sitemap.xml\n# LLM Context: ${cleanSite}/llms.txt`);

    return blocks.join('\n\n');
}
