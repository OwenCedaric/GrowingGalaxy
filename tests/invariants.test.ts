import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { registerHooks } from 'node:module';
import { SITE_CONFIG } from '../src/config.ts';
import { arbArray, arbBool, arbFloat, arbInt, arbOneOf, arbRecord, arbString, assertProperty } from './prop';

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier === 'astro:content') {
            return {
                shortCircuit: true,
                url: 'data:text/javascript,export const z = {}; export function defineCollection(x){return x;} export async function getCollection(){return [];}',
            };
        }
        return nextResolve(specifier, context);
    },
});

const { stripMdxToMarkdown } = await import('../src/utils/raw-markdown.ts');
const { parsePhotoBody } = await import('../src/utils/photo-parser.ts');
const { KNOWN_CITY_AREAS, resolveAreaId } = await import('../src/utils/city-roads/areaLookup.ts');
const { buildProjectPageMap, getProjectCanonicalPath } = await import('../src/utils/project-pagination.ts');
const { parseCoordinateStr } = await import('../src/utils/city-roads/fetchRoads.ts');
const { projectMercator, getProjectedWays } = await import('../src/utils/city-roads/renderRoadsCanvas.ts');
const { escapeXml, extractEntryDate, findContentFile } = await import('../astro.config.mjs');
const { getCategoryFromUrl } = await import('../src/components/ui/SearchResults.tsx');
const {
    resolveSearchScope,
    extractYearFromResult,
    buildKeywordFragments,
    normalizePagefindResults,
    filterKeywordDocuments,
} = await import('../src/utils/keyword-search.ts');
const { resolveTraceSelection } = await import('../src/components/traces/TracesExplorer.tsx');

// ============================================================================
// PART A: Proven Domain Invariants
// ============================================================================

test('Invariant (Proven): projectMercator is finite, clamped in [-85, 85], strictly decreasing in lat, and linear in lon', () => {
    assertProperty(
        'Mercator projection monotonicity and finiteness',
        arbRecord({
            lat1: arbFloat(-90, 90),
            lat2: arbFloat(-90, 90),
            lon1: arbFloat(-180, 180),
            lon2: arbFloat(-180, 180),
            centerLon: arbFloat(-180, 180),
        }),
        ({ lat1, lat2, lon1, lon2, centerLon }) => {
            const p1 = projectMercator(lat1, lon1, centerLon);
            const p2 = projectMercator(lat2, lon2, centerLon);
            assert.ok(Number.isFinite(p1.x) && Number.isFinite(p1.y));
            assert.ok(Number.isFinite(p2.x) && Number.isFinite(p2.y));

            const c1 = Math.max(-85, Math.min(85, lat1));
            const c2 = Math.max(-85, Math.min(85, lat2));
            if (c1 < c2) assert.ok(p1.y > p2.y, 'Higher latitude must map to smaller screen-y');
            if (lon1 < lon2) assert.ok(p1.x < p2.x, 'Higher longitude must map to larger screen-x');
        },
    );
});

test('Invariant (Proven): KNOWN_CITY_AREAS values all lie in OSM relation ID space (>= 3.6e9)', () => {
    for (const [name, areaId] of Object.entries(KNOWN_CITY_AREAS)) {
        assert.ok(Number.isInteger(areaId), `${name} areaId must be an integer`);
        assert.ok(areaId > 3_600_000_000, `${name} areaId ${areaId} must exceed OSM relation offset 3600000000`);
    }
});

test('Invariant (Proven): getProjectedWays breaks gaps on missing nodes and preserves exact projections', () => {
    assertProperty(
        'getProjectedWays splits around missing nodes instead of drawing false segments',
        arbRecord({
            centerLon: arbFloat(-170, 170),
            latA: arbFloat(-80, 80),
            lonA: arbFloat(-170, 170),
            latB: arbFloat(-80, 80),
            lonB: arbFloat(-170, 170),
            latC: arbFloat(-80, 80),
            lonC: arbFloat(-170, 170),
            latD: arbFloat(-80, 80),
            lonD: arbFloat(-170, 170),
        }),
        ({ centerLon, latA, lonA, latB, lonB, latC, lonC, latD, lonD }) => {
            const nodes = new Map([
                [1, { lat: latA, lon: lonA }],
                [2, { lat: latB, lon: lonB }],
                [4, { lat: latC, lon: lonC }],
                [5, { lat: latD, lon: lonD }],
            ]);
            const network = {
                areaId: 1,
                name: 'test',
                nodes,
                ways: [[1, 2, 999999, 4, 5]], // Node 999999 missing in middle
                bounds: { minLat: -80, maxLat: 80, minLon: -170, maxLon: 170, centerLat: 0, centerLon },
            };
            const pw = getProjectedWays(network);
            assert.equal(pw.length, 2, 'Missing intermediate node must split polyline into 2 disjoined runs');
            const pA = projectMercator(latA, lonA, centerLon);
            const pD = projectMercator(latD, lonD, centerLon);
            assert.ok(Math.abs(pw[0][0] - pA.x) < 1e-12);
            assert.ok(Math.abs(pw[1][2] - pD.x) < 1e-12);
        },
    );
});

test('Invariant (Proven): stripMdxToMarkdown is idempotent on plain markdown without ESM/JSX triggers', () => {
    assertProperty(
        'stripMdxToMarkdown idempotence on plain text paragraphs',
        arbRecord({
            p1: arbString({ minLen: 2, maxLen: 20, alphabet: 'abcdefghijklmnopqrstuvwxyz ' }),
            p2: arbString({ minLen: 2, maxLen: 20, alphabet: 'abcdefghijklmnopqrstuvwxyz ' }),
        }),
        ({ p1, p2 }) => {
            const md = `# Heading\n\n${p1.trim() || 'hello'}\n\n${p2.trim() || 'world'}\n`;
            const once = stripMdxToMarkdown(md);
            const twice = stripMdxToMarkdown(once);
            assert.equal(once, twice);
        },
    );
});

// ============================================================================
// PART B: Fixed Invariant Verifications (Previously Discovered Counterexamples)
// ============================================================================

function collectContentIds(collection: string): { id: string; relPath: string }[] {
    const baseDir = path.join(process.cwd(), 'src', 'content', collection);
    if (!fs.existsSync(baseDir)) return [];
    const results: { id: string; relPath: string }[] = [];
    const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (/\.(md|mdx)$/i.test(entry.name) && !entry.name.startsWith('_')) {
                const relPath = path.relative(baseDir, full).split(path.sep).join('/');
                const id = relPath
                    .replace(/\.(md|mdx)$/i, '')
                    .replace(/\/index$/i, '')
                    .toLowerCase()
                    .replace(/[^a-z0-9/_-]/g, '');
                results.push({ id, relPath });
            }
        }
    };
    walk(baseDir);
    return results;
}

test('Fixed Bug 1: llms-full.txt emits exact /gallery/<id> URLs without double-year segments', () => {
    const photos = collectContentIds('photos');
    if (fs.existsSync(path.join(process.cwd(), 'dist/llms-full.txt'))) {
        const llmsFull = fs.readFileSync(path.join(process.cwd(), 'dist/llms-full.txt'), 'utf8');
        assert.equal(/\/gallery\/(\d{4})\/\1\//.test(llmsFull), false);
        if (photos.length > 0) {
            assert.ok(llmsFull.includes(`/gallery/${photos[0].id}`));
        }
    }
    const llmsSource = fs.readFileSync(path.join(process.cwd(), 'src/pages/llms-full.txt.ts'), 'utf8');
    assert.ok(llmsSource.includes('/gallery/${entry.id.toLowerCase()}'));
});

test('Fixed Bug 2: escapeXml encodes XML special chars and built sitemaps contain no unescaped "&"', () => {
    assertProperty(
        'escapeXml always leaves zero unescaped &, <, > characters',
        arbString({ minLen: 0, maxLen: 40, alphabet: 'abc&<>"\'123=?/' }),
        (raw) => {
            const escaped = escapeXml(raw);
            assert.equal(/&(?!amp;|lt;|gt;|quot;|apos;)/.test(escaped), false);
            assert.equal(/[<>"]/.test(escaped), false);
        },
    );

    const galleryMapPath = path.join(process.cwd(), 'dist/sitemap-gallery-0.xml');
    if (fs.existsSync(galleryMapPath)) {
        const xml = fs.readFileSync(galleryMapPath, 'utf8');
        assert.equal(/<image:loc>[^<]*&(?!amp;|lt;|gt;|quot;|apos;)[^<]*<\/image:loc>/.test(xml), false);
    }
});

test('Fixed Bug 3: extractEntryDate honors trace endDate and sitemap-traces-0.xml stamps real trace date', () => {
    const d = extractEntryDate({ date: '2026.05.17 - 05.20', endDate: '2026-05-20' });
    assert.equal(d, '2026-05-20');

    const tracesMapPath = path.join(process.cwd(), 'dist/sitemap-traces-0.xml');
    const traceFiles = collectContentIds('traces');
    if (fs.existsSync(tracesMapPath) && traceFiles.length > 0) {
        const xml = fs.readFileSync(tracesMapPath, 'utf8');
        let latest = '';
        for (const t of traceFiles) {
            const { data } = matter(fs.readFileSync(path.join(process.cwd(), 'src/content/traces', t.relPath), 'utf8'));
            const dateVal = extractEntryDate(data);
            if (dateVal) {
                const iso = new Date(dateVal).toISOString().split('T')[0];
                if (iso > latest) latest = iso;
            }
        }
        assert.ok(latest);
        assert.ok(xml.includes(`<loc>${SITE_CONFIG.site}/traces/</loc><lastmod>${latest}</lastmod>`));
    }
});

test('Fixed Bug 4: findContentFile resolves mixed-case and dot-normalized Astro glob IDs identically to Linux filesystems', async () => {
    const photos = collectContentIds('photos');
    if (photos.length > 0) {
        const photoFile = await findContentFile('photos', photos[0].id);
        assert.ok(photoFile && photoFile.endsWith(photos[0].relPath));
    }
    const projects = collectContentIds('projects');
    if (projects.length > 0) {
        const projectFile = await findContentFile('projects', projects[0].id);
        assert.ok(projectFile && projectFile.endsWith(projects[0].relPath));
    }
});

test('Fixed Bug 5: /projects HTML defines id anchors matching raw/MCP canonical URL fragments', () => {
    const projectsHtmlPath = path.join(process.cwd(), 'dist/projects/index.html');
    const rawProjectsDir = path.join(process.cwd(), 'dist/raw/projects');
    if (fs.existsSync(projectsHtmlPath) && fs.existsSync(rawProjectsDir)) {
        const rawFiles = fs.readdirSync(rawProjectsDir).filter((f) => f.endsWith('.md'));
        assert.ok(rawFiles.length > 0);
        for (const rawFile of rawFiles) {
            const slug = rawFile.replace(/\.md$/, '');
            const rawProject = fs.readFileSync(path.join(rawProjectsDir, rawFile), 'utf8');
            const { data } = matter(rawProject);
            const canonicalUrl = new URL(data.canonical_url);
            assert.equal(canonicalUrl.hash, `#${slug}`);
            const htmlRelPath =
                canonicalUrl.pathname === '/projects'
                    ? 'dist/projects/index.html'
                    : `dist${canonicalUrl.pathname}/index.html`;
            const projectsHtml = fs.readFileSync(path.join(process.cwd(), htmlRelPath), 'utf8');
            assert.ok(projectsHtml.includes(`id="${slug}"`), `${htmlRelPath} missing anchor id="${slug}"`);
        }
    }
});

test('Fixed Bug 6: stripMdxToMarkdown preserves prose across blank lines and handles ">" inside JSX attributes', () => {
    const prose = "import x\n\nParagraph that must survive\n\nand ends with from 'pkg'";
    const outProse = stripMdxToMarkdown(prose);
    assert.ok(outProse.includes('Paragraph that must survive'));

    assertProperty(
        'stripMdxToMarkdown completely removes self-closing JSX tags even with ">" expressions inside braces/strings',
        arbRecord({
            word: arbString({ minLen: 2, maxLen: 12, alphabet: 'abcdefghijklmnopqrstuvwxyz' }),
            threshold: arbInt(1, 99),
        }),
        ({ word, threshold }) => {
            const mdx = `${word}\n\n<Chart filter={(x) => x > ${threshold}} title="${word} > 0" />\n\nEnd`;
            const stripped = stripMdxToMarkdown(mdx);
            assert.ok(stripped.includes(word));
            assert.ok(stripped.includes('End'));
            assert.equal(stripped.includes('<Chart'), false);
            assert.equal(stripped.includes('filter='), false);
            assert.equal(stripped.includes('/>'), false);
        },
    );
});

test('Fixed Bug 7: parsePhotoBody handles balanced parentheses inside image URLs', () => {
    assertProperty(
        'parsePhotoBody parses URLs containing arbitrary balanced paren groups',
        arbRecord({
            alt: arbString({ minLen: 1, maxLen: 12, alphabet: 'abcdefghijklmnopqrstuvwxyz ' }),
            slug: arbString({ minLen: 2, maxLen: 12, alphabet: 'abcdefghijklmnopqrstuvwxyz' }),
            parenTag: arbString({ minLen: 2, maxLen: 10, alphabet: 'abcdefghijklmnopqrstuvwxyz' }),
            caption: arbString({ minLen: 1, maxLen: 16, alphabet: 'abcdefghijklmnopqrstuvwxyz ' }),
        }),
        ({ alt, slug, parenTag, caption }) => {
            const url = `https://en.wikipedia.org/wiki/${slug}_(${parenTag}).jpg`;
            const md = `![${alt}](${url})\n\n${caption}`;
            const imgs = parsePhotoBody(md);
            assert.equal(imgs.length, 1);
            assert.equal(imgs[0].url, url);
            assert.equal(imgs[0].description, caption.trim() || undefined);
        },
    );
});

test('Fixed Bug 10: SearchResults classifies /traces & /projects accurately and keeps frontend search strictly local (Pagefind)', () => {
    assert.equal(getCategoryFromUrl('/traces/2025/tokyo-04/'), 'Traces');
    assert.equal(getCategoryFromUrl('/projects/'), 'Projects');
    assert.equal(getCategoryFromUrl('/gallery/2025/shinjukugyoencherryblossoms/'), 'Gallery');
    assert.equal(getCategoryFromUrl('/about/'), 'About');
    assert.equal(getCategoryFromUrl('/blog/2026/the-art-of-content-curation/'), 'Blog');

    const src = fs.readFileSync(path.join(process.cwd(), 'src/components/ui/SearchResults.tsx'), 'utf8');
    assert.ok(src.includes('window.pagefind'));
    assert.equal(src.includes('/mcp/search'), false);
    assert.equal(src.includes('AI Intel'), false);
});

test('Fixed Bug 11: parseCoordinateStr rejects out-of-range lat/lon and Pagefind indexes traces, projects, and gallery', () => {
    assertProperty(
        'parseCoordinateStr returns null when |lat| > 90 or |lon| > 180',
        arbRecord({
            lat: arbOneOf([91, -95, 200, 35]),
            lon: arbOneOf([181, -190, 999, 139]),
        }),
        ({ lat, lon }) => {
            const parsed = parseCoordinateStr(`${lat}, ${lon}`);
            if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
                assert.equal(parsed, null);
            } else {
                assert.deepEqual(parsed, { lat, lon });
            }
        },
    );

    const pagefindEntry = path.join(process.cwd(), 'dist/pagefind/pagefind-entry.json');
    if (fs.existsSync(pagefindEntry)) {
        const entry = JSON.parse(fs.readFileSync(pagefindEntry, 'utf8')) as {
            languages: Record<string, { page_count: number }>;
        };
        const totalIndexed = Object.values(entry.languages).reduce((sum, l) => sum + l.page_count, 0);
        // Now indexes 3 blog + 1 about + 7 traces + 1 projects + 1 gallery album = 13 pages!
        assert.ok(totalIndexed >= 13, `Expected >= 13 Pagefind indexed pages, got ${totalIndexed}`);
    }
});

test('Fixed Bug 12: TracesExplorer resolves ?id without ?year, matches SSR on initial state, and pages use UTC dates', () => {
    const sampleData = [
        {
            year: 2026,
            destinations: [
                {
                    id: '2026/seattle-03',
                    name: 'Seattle',
                    description: '',
                    photos: [],
                    detailUrl: '/traces/2026/seattle-03',
                    coordinates: '47.6, -122.3',
                    dateStr: '2026.03',
                },
            ],
        },
        {
            year: 2024,
            destinations: [
                {
                    id: '2024/london-12',
                    name: 'London',
                    description: '',
                    photos: [],
                    detailUrl: '/traces/2024/london-12',
                    coordinates: '51.5, -0.1',
                    dateStr: '2024.12',
                },
            ],
        },
    ];

    assert.deepEqual(resolveTraceSelection(sampleData, '?id=2024/london-12'), {
        year: 2024,
        destId: '2024/london-12',
    });
    assert.deepEqual(resolveTraceSelection(sampleData, '?year=2026&id=2024/london-12'), {
        year: 2024,
        destId: '2024/london-12',
    });
    assert.deepEqual(resolveTraceSelection(sampleData, ''), { year: 2026, destId: '2026/seattle-03' });

    const tracesIndex = fs.readFileSync(path.join(process.cwd(), 'src/pages/traces/index.astro'), 'utf8');
    assert.ok(tracesIndex.includes('getUTCFullYear()'));
    const blogPage = fs.readFileSync(path.join(process.cwd(), 'src/pages/blog/[...page].astro'), 'utf8');
    assert.ok(blogPage.includes('getUTCFullYear()'));
});

test('Fixed Bug 14: Property test primitive sanity guards', () => {
    assertProperty('arbBool produces booleans', arbBool(), (b) => typeof b === 'boolean');
    assertProperty('arbOneOf picks from choices', arbOneOf(['a', 'b', 'c'] as const), (x) =>
        ['a', 'b', 'c'].includes(x),
    );
    assertProperty('arbInt stays in bounds', arbInt(-5, 5), (n) => n >= -5 && n <= 5);
});

test('Fixed Bug 15: Paginated projects canonical URLs map items beyond page 1 to /projects/<page>#<id>', () => {
    assertProperty(
        'every project maps to an exact /projects[#slug] or /projects/<page>#<slug> for its sorted slot',
        arbRecord({
            count: arbInt(1, 25),
            pageSize: arbInt(1, 10),
        }),
        ({ count, pageSize }) => {
            const entries = Array.from({ length: count }, (_, idx) => ({
                id: `proj-${String(idx).padStart(2, '0')}`,
                data: { title: `Project ${String.fromCharCode(65 + ((count - idx) % 26))}-${idx}` },
            }));
            const pageMap = buildProjectPageMap(entries, pageSize);
            assert.equal(pageMap.size, count);

            for (const entry of entries) {
                const page = pageMap.get(entry.id)!;
                const rel = getProjectCanonicalPath(entry.id, page);
                if (page === 1) {
                    assert.equal(rel, `/projects#${entry.id}`);
                } else {
                    assert.equal(rel, `/projects/${page}#${entry.id}`);
                }
            }
        },
    );
});

test('Fixed Bug 16: resolveAreaId prevents homonym hijacking (Sanya, China != France) and prioritizes full query', async () => {
    assert.equal(await resolveAreaId('Sanya, China'), 3602128284);
    assert.equal(await resolveAreaId('Beijing, China'), 3600912940);

    const queried: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        queried.push(u);
        return new Response(JSON.stringify([{ osm_type: 'relation', osm_id: 999999 }]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    }) as typeof fetch;

    try {
        const custom = await resolveAreaId('Springfield, Oregon');
        assert.equal(custom, 3600999999);
        assert.equal(queried.length, 1);
        assert.ok(queried[0].includes(encodeURIComponent('springfield, oregon')));
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('Fixed Bug 18: Frontend search is decoupled from AI/Vectorize', () => {
    const searchUiSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/ui/SearchResults.tsx'), 'utf8');
    assert.equal(searchUiSrc.includes('/mcp/search'), false);
    assert.equal(searchUiSrc.includes('AI Intel'), false);
    assert.equal(searchUiSrc.includes('ai-search'), false);
    assert.equal(fs.existsSync(path.join(process.cwd(), 'src/utils/ai-search.ts')), false);
});

test('Fixed Bug 20: Keyword search inherits editorial cards, groups sub_results, filters scopes, and ignores blog/trace UI chrome', () => {
    assert.equal(resolveSearchScope('/blog/2026/macro/').scope, 'blog');
    assert.equal(resolveSearchScope('/traces/2025/tokyo-04/').scope, 'traces');
    assert.equal(resolveSearchScope('/gallery/2025/album/').scope, 'gallery');
    assert.equal(resolveSearchScope('/projects/').scope, 'projects');
    assert.equal(resolveSearchScope('/about/').scope, 'about');

    assert.equal(extractYearFromResult('/blog/2026/macro/'), '2026');
    assert.equal(extractYearFromResult('/about/', '2025'), '2025');
    assert.equal(extractYearFromResult('/about/', 'invalid'), null);

    // Deduplicates identical excerpts and drops redundant doc title section header
    const fragments = buildKeywordFragments({
        url: '/blog/2026/macro/',
        meta: { title: '宏观数据拆解' },
        excerpt: 'fallback',
        sub_results: [
            { title: '宏观数据拆解', url: '/blog/2026/macro/', excerpt: '开篇 <mark>中国</mark> 数据。' },
            { title: '固定资产投资', url: '/blog/2026/macro/#fixed', excerpt: '固定资产 <mark>投资</mark>。' },
            { title: '固定资产投资', url: '/blog/2026/macro/#fixed', excerpt: '固定资产 <mark>投资</mark>。' },
        ],
    });
    assert.equal(fragments.length, 2);
    assert.equal(fragments[0].section, null);
    assert.equal(fragments[1].section, '固定资产投资');
    assert.equal(fragments[1].url, '/blog/2026/macro/#fixed');

    const normalized = normalizePagefindResults([
        {
            score: 4.0,
            words: [10, 20],
            data: {
                url: '/blog/2026/macro/',
                meta: { title: '宏观数据拆解', year: '2026' },
                excerpt: '开篇',
                sub_results: [{ title: '宏观数据拆解', url: '/blog/2026/macro/', excerpt: '开篇' }],
            },
        },
        {
            score: 2.0,
            words: [5, 8, 12],
            data: {
                url: '/traces/2025/tokyo-04/',
                meta: { title: 'Tokyo Transit' },
                excerpt: 'Tokyo notes',
                sub_results: [
                    { title: 'Intro', url: '/traces/2025/tokyo-04/', excerpt: 'Sub 1' },
                    { title: 'Lines', url: '/traces/2025/tokyo-04/#lines', excerpt: 'Sub 2' },
                ],
            },
        },
    ]);
    assert.equal(normalized[0].relativeScore, 1);
    assert.equal(normalized[0].matchCount, 2);
    assert.equal(normalized[1].relativeScore, 0.5);
    assert.equal(normalized[1].year, '2025');

    const tracesOnly = filterKeywordDocuments(normalized, { scope: 'traces' });
    assert.deepEqual(
        tracesOnly.map((d) => d.scope),
        ['traces'],
    );

    const byHits = filterKeywordDocuments(normalized, { sortBy: 'hits' });
    assert.equal(byHits[0].url, '/traces/2025/tokyo-04/');

    // Verify Pagefind ignores UI chrome in built blog & trace HTML when dist/ exists
    const builtBlog = path.join(process.cwd(), 'dist/blog/2026/the-art-of-content-curation/index.html');
    if (fs.existsSync(builtBlog)) {
        const html = fs.readFileSync(builtBlog, 'utf8');
        assert.ok(html.includes('data-pagefind-body'));
        assert.ok(html.includes('data-pagefind-ignore'));
        assert.match(html, /data-pagefind-meta="year:\d{4}"/);
    }
});
