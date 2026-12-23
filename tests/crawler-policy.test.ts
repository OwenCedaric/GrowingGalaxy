import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { arbArray, arbBool, arbInt, arbOneOf, arbRecord, arbString, assertProperty } from './prop';
import { SITE_CONFIG } from '../src/config.ts';
import { GET as getRobotsTxt } from '../src/pages/robots.txt.ts';
import worker from '../workers/index.ts';
import {
    buildRobotsTxt,
    DEFAULT_AI_CRAWLERS,
    DEFAULT_BLOCKED_USER_AGENTS,
    DEFAULT_CRAWLER_POLICY,
    DEFAULT_SEARCH_CRAWLERS,
    evaluateCrawlerRequest,
    matchBlockedCrawler,
    normalizeBlockedUserAgents,
    normalizeCrawlerPolicy,
    resolveCrawlerConfig,
} from '../src/utils/crawler-policy.ts';

test('SITE_CONFIG.crawlers and wrangler.json restrict Baidu and Anthropic-family crawlers across search & AI groups', () => {
    const policy = resolveCrawlerConfig(SITE_CONFIG);
    assert.equal(policy.enabled, true);
    assert.equal(policy.blockAtEdge, true);
    assert.equal(policy.allowRobotsTxt, true);
    assert.equal(policy.statusCode, 403);
    assert.deepEqual(policy.disallowPaths, []);

    for (const expectedBot of [...DEFAULT_SEARCH_CRAWLERS, ...DEFAULT_AI_CRAWLERS]) {
        assert.ok(policy.blockedUserAgents.includes(expectedBot), `Missing default crawler token: ${expectedBot}`);
    }

    const wrangler = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'wrangler.json'), 'utf8')) as {
        assets?: { run_worker_first?: boolean };
    };
    assert.equal(
        wrangler.assets?.run_worker_first,
        true,
        'run_worker_first must be enabled so Worker blocks static assets',
    );
});

test('normalizeCrawlerPolicy handles omitted config, group toggles, disallowPaths, duplicates, and invalid status codes safely', () => {
    // Omitted crawlers section falls back to default Baidu + Anthropic policy
    const fallback = resolveCrawlerConfig({});
    assert.deepEqual(fallback, DEFAULT_CRAWLER_POLICY);

    // Explicit empty array disables blocking without falling back to defaults
    const empty = normalizeCrawlerPolicy({ blockedUserAgents: [] });
    assert.deepEqual(empty.blockedUserAgents, []);
    assert.deepEqual(empty.blockedGroups, []);

    // Group toggles: disable search while keeping AI crawlers active, plus custom blockedUserAgents & disallowPaths
    const aiOnly = normalizeCrawlerPolicy({
        disallowPaths: ['search', '/raw/*', '/search', '/raw/*\n'],
        groups: {
            search: { enabled: false, userAgents: DEFAULT_SEARCH_CRAWLERS },
            ai: { enabled: true, userAgents: DEFAULT_AI_CRAWLERS },
        },
        blockedUserAgents: ['GPTBot', 'ClaudeBot'], // ClaudeBot already in ai group -> deduplicated
    });
    assert.deepEqual(aiOnly.disallowPaths, ['/search', '/raw/*']);
    assert.equal(aiOnly.blockedUserAgents.includes('Baiduspider'), false);
    assert.ok(aiOnly.blockedUserAgents.includes('ERNIEBot'));
    assert.ok(aiOnly.blockedUserAgents.includes('YiyanBot'));
    assert.ok(aiOnly.blockedUserAgents.includes('ClaudeBot'));
    assert.ok(aiOnly.blockedUserAgents.includes('Claude-Agent'));
    assert.ok(aiOnly.blockedUserAgents.includes('claude-code'));
    assert.ok(aiOnly.blockedUserAgents.includes('GPTBot'));
    assert.equal(aiOnly.blockedGroups.map((g) => g.id).join(','), 'ai,custom');
    assert.deepEqual(aiOnly.blockedGroups[1].userAgents, ['GPTBot']);

    // Duplicates, whitespace, newlines, and empty strings are cleaned cleanly
    const cleaned = normalizeBlockedUserAgents(['  ClaudeBot ', '', '   ', 'claudebot', 'GPTBot\n', 'Baiduspider']);
    assert.deepEqual(cleaned, ['ClaudeBot', 'GPTBot', 'Baiduspider']);

    // Invalid HTTP status codes clamp/fallback to 403; valid 4xx/5xx codes are preserved
    assert.equal(normalizeCrawlerPolicy({ statusCode: 200 }).statusCode, 403);
    assert.equal(normalizeCrawlerPolicy({ statusCode: Number.NaN }).statusCode, 403);
    assert.equal(normalizeCrawlerPolicy({ statusCode: 451 }).statusCode, 451);
});

test('Property: empty/whitespace entries in blockedUserAgents never match arbitrary User-Agent headers', () => {
    assertProperty(
        'empty entries never cause false-positive matches',
        arbRecord({
            userAgent: arbString({ minLen: 1, maxLen: 40 }),
            blanks: arbArray(arbOneOf(['', ' ', '\t', '\n']), { minLen: 1, maxLen: 5 }),
        }),
        ({ userAgent, blanks }) => {
            const policy = normalizeCrawlerPolicy({
                enabled: true,
                blockedUserAgents: blanks,
            });
            assert.equal(matchBlockedCrawler(userAgent, policy), null);
        },
        { numRuns: 100 },
    );
});

test('Property: matchBlockedCrawler is case-insensitive and respects policy.enabled', () => {
    assertProperty(
        'case-insensitive matching across arbitrary prefix/suffix wrappers',
        arbRecord({
            token: arbOneOf(DEFAULT_BLOCKED_USER_AGENTS),
            prefix: arbString({ minLen: 0, maxLen: 15, alphabet: 'Mozilla/5.0 (); ' }),
            suffix: arbString({ minLen: 0, maxLen: 15, alphabet: '/1.0 +https://x.y' }),
            lowercase: arbBool(),
            enabled: arbBool(),
        }),
        ({ token, prefix, suffix, lowercase, enabled }) => {
            const renderedToken = lowercase ? token.toLowerCase() : token.toUpperCase();
            const ua = `${prefix}${renderedToken}${suffix}`;
            const policy = normalizeCrawlerPolicy({
                enabled,
                blockedUserAgents: [token],
            });
            const matched = matchBlockedCrawler(ua, policy);
            if (!enabled) {
                assert.equal(matched, null);
            } else {
                assert.equal(matched, token);
            }
        },
        { numRuns: 100 },
    );
});

test('buildRobotsTxt and /robots.txt endpoint emit grouped multi-User-agent blocks sharing Disallow: /', async () => {
    const robotsTxt = buildRobotsTxt(`${SITE_CONFIG.site}/`, resolveCrawlerConfig(SITE_CONFIG));

    // Top-level wildcard allow rule
    assert.ok(robotsTxt.startsWith('User-agent: *\nAllow: /\n\n'));

    // Grouped blocks share a single Disallow: / per group
    assert.ok(robotsTxt.includes('# Block search & monitoring crawlers\nUser-agent: Baiduspider\n'));
    assert.ok(robotsTxt.includes('\nUser-agent: Baidu-Transcoder\nDisallow: /'));
    assert.ok(robotsTxt.includes('# Block AI crawlers & fetchers\nUser-agent: ERNIEBot\n'));
    assert.ok(robotsTxt.includes('\nUser-agent: anthropic-ai\nDisallow: /'));

    // Exactly two Disallow: / lines (one per group), not repeated per User-agent
    assert.equal(robotsTxt.match(/^Disallow: \/$/gm)?.length, 2);

    for (const token of [
        'Baiduspider',
        'ERNIEBot',
        'YiyanBot',
        'ClaudeBot',
        'Claude-User',
        'Claude-SearchBot',
        'Claude-Agent',
        'claude-code',
        'anthropic-ai',
    ]) {
        assert.ok(robotsTxt.includes(`User-agent: ${token}`), `robots.txt missing ${token}`);
    }
    assert.ok(robotsTxt.includes(`Sitemap: ${SITE_CONFIG.site}/sitemap.xml`));
    assert.ok(robotsTxt.includes(`# LLM Context: ${SITE_CONFIG.site}/llms.txt`));
    assert.equal(robotsTxt.includes(`${SITE_CONFIG.site}//`), false);

    // Custom disallowPaths apply to top-level User-agent: *
    const withPaths = buildRobotsTxt(
        SITE_CONFIG.site,
        normalizeCrawlerPolicy({ disallowPaths: ['/search', '/raw/*'], blockedUserAgents: ['GPTBot'] }),
    );
    assert.ok(withPaths.startsWith('User-agent: *\nDisallow: /search\nDisallow: /raw/*\n\n'));
    assert.equal(withPaths.includes('Allow: /'), false);
    assert.ok(withPaths.includes('# Block configured crawlers\nUser-agent: GPTBot\nDisallow: /'));

    // Disabled policy emits only wildcard allow rule
    const disabledTxt = buildRobotsTxt(
        SITE_CONFIG.site,
        normalizeCrawlerPolicy({ enabled: false, disallowPaths: ['/secret'] }),
    );
    assert.equal(disabledTxt.includes('Disallow:'), false);
    assert.ok(disabledTxt.startsWith('User-agent: *\nAllow: /'));

    // Wildcard '*' in blockedUserAgents replaces Allow: / with Disallow: /
    const wildcardTxt = buildRobotsTxt(SITE_CONFIG.site, normalizeCrawlerPolicy({ blockedUserAgents: ['*'] }));
    assert.equal(wildcardTxt.includes('Allow: /'), false);
    assert.ok(wildcardTxt.includes('User-agent: *\nDisallow: /'));

    // Astro APIRoute GET handler returns valid text/plain grouped response
    const routeRes = await getRobotsTxt({
        site: new URL(SITE_CONFIG.site),
    } as Parameters<typeof getRobotsTxt>[0]);
    assert.equal(routeRes.status, 200);
    assert.equal(routeRes.headers.get('Content-Type'), 'text/plain; charset=utf-8');
    const routeBody = await routeRes.text();
    assert.ok(routeBody.includes('# Block search & monitoring crawlers'));
    assert.ok(routeBody.includes('# Block AI crawlers & fetchers'));
    assert.equal(routeBody.match(/^Disallow: \/$/gm)?.length, 2);
});

test('Worker blocks configured Baidu and Anthropic crawlers across entire site while allowing normal traffic', async () => {
    const mockEnv = {
        ASSETS: {
            fetch: async (req: Request) => {
                const pathname = new URL(req.url).pathname;
                if (pathname === '/robots.txt') {
                    return new Response('User-agent: Baiduspider\nDisallow: /\n', {
                        status: 200,
                        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
                    });
                }
                return new Response('<html>ok</html>', {
                    status: 200,
                    headers: { 'Content-Type': 'text/html; charset=utf-8' },
                });
            },
        },
        VECTORIZE: { query: async () => ({ matches: [] }) },
        AI: { run: async () => ({ data: [[0.1]] }) },
    } as unknown as Parameters<typeof worker.fetch>[1];

    const blockedAgents = [
        'Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 9_1 like Mac OS X) AppleWebKit/601.1.46 (KHTML, like Gecko) Version/9.0 Mobile/13B143 Safari/601.1 (compatible; Baiduspider-render/2.0; +http://www.baidu.com/search/spider.html)',
        'Baiduspider-image+(+http://www.baidu.com/search/spider.htm)',
        'Baidu-YunGuanCe-Bot(ce.baidu.com)',
        'Mozilla/5.0 (compatible; ERNIEBot/1.0; +https://yiyan.baidu.com/bot)',
        'Mozilla/5.0 (compatible; YiyanBot/1.0; +https://yiyan.baidu.com)',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +Claude-SearchBot@anthropic.com)',
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-Agent/1.0)',
        'claude-code/2.1.131 (cli)',
        'anthropic-ai',
        'Claude-Web/1.0',
    ];

    const protectedPaths = [
        '/',
        '/about',
        '/blog/2026/sample-post/',
        '/gallery/2025/album/',
        '/traces/2025/tokyo-04/',
        '/projects/',
        '/raw/blog/2026/sample-post.md',
        '/llms.txt',
        '/llms-full.txt',
        '/rss.xml',
        '/sitemap.xml',
        '/mcp',
        '/mcp/list_docs',
        '/assets/app.js',
    ];

    for (const ua of blockedAgents) {
        for (const p of protectedPaths) {
            const res = await worker.fetch(
                new Request(`https://galaxy.ceda.is${p}`, {
                    method: p === '/mcp' ? 'POST' : 'GET',
                    headers: { 'User-Agent': ua },
                }),
                mockEnv,
                {} as ExecutionContext,
            );
            assert.equal(res.status, 403, `Expected 403 for UA="${ua}" on path="${p}"`);
            assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
            assert.equal(res.headers.get('Vary'), 'User-Agent');
            assert.equal(res.headers.get('X-Robots-Tag'), 'noindex, nofollow');
        }

        // HEAD requests return 403 with empty body
        const headRes = await worker.fetch(
            new Request('https://galaxy.ceda.is/', { method: 'HEAD', headers: { 'User-Agent': ua } }),
            mockEnv,
            {} as ExecutionContext,
        );
        assert.equal(headRes.status, 403);
        assert.equal((await headRes.text()).length, 0);

        // /robots.txt remains readable (200 OK) so compliant bots read Disallow rules
        const robotsRes = await worker.fetch(
            new Request('https://galaxy.ceda.is/robots.txt', { headers: { 'User-Agent': ua } }),
            mockEnv,
            {} as ExecutionContext,
        );
        assert.equal(robotsRes.status, 200);
    }

    // Normal browsers, allowed search bots, and Baidu App human browser UA are NOT blocked
    for (const allowedUa of [
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 baiduboxapp/13.0',
    ]) {
        const res = await worker.fetch(
            new Request('https://galaxy.ceda.is/blog/2026/sample-post/', { headers: { 'User-Agent': allowedUa } }),
            mockEnv,
            {} as ExecutionContext,
        );
        assert.equal(res.status, 200, `Allowed UA should receive 200: ${allowedUa}`);
    }
});

test('evaluateCrawlerRequest respects allowRobotsTxt=false, blockAtEdge=false, and custom statusCode', () => {
    const reqRobots = new Request('https://ceda.is/robots.txt', { headers: { 'User-Agent': 'ClaudeBot/1.0' } });
    const urlRobots = new URL(reqRobots.url);

    // allowRobotsTxt: false blocks /robots.txt too
    const blockRobotsRes = evaluateCrawlerRequest(
        reqRobots,
        urlRobots,
        normalizeCrawlerPolicy({ allowRobotsTxt: false, statusCode: 410 }),
    );
    assert.ok(blockRobotsRes);
    assert.equal(blockRobotsRes.status, 410);

    // blockAtEdge: false lets requests through even for matching UAs
    const reqPage = new Request('https://ceda.is/blog/post', { headers: { 'User-Agent': 'Baiduspider/2.0' } });
    const allowEdgeRes = evaluateCrawlerRequest(
        reqPage,
        new URL(reqPage.url),
        normalizeCrawlerPolicy({ blockAtEdge: false }),
    );
    assert.equal(allowEdgeRes, null);

    // Property: arbitrary custom statusCode in [400, 599] is honored
    assertProperty(
        'custom status codes in 400..599 are preserved',
        arbInt(400, 599),
        (code) => {
            const res = evaluateCrawlerRequest(
                reqPage,
                new URL(reqPage.url),
                normalizeCrawlerPolicy({ statusCode: code, blockedUserAgents: ['Baiduspider'] }),
            );
            assert.ok(res);
            assert.equal(res.status, code);
        },
        { numRuns: 30 },
    );
});
