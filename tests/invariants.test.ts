import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { registerHooks } from 'node:module';
import { SITE_CONFIG } from '../src/config.ts';
import { MCP_CONFIG } from '../mcp.config.ts';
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
const { getCanonicalUrl } = await import('../src/utils/mcp-meta.ts');
const { buildProjectPageMap, getProjectCanonicalPath } = await import('../src/utils/project-pagination.ts');
const { parseCoordinateStr } = await import('../src/utils/city-roads/fetchRoads.ts');
const { projectMercator, getProjectedWays } = await import('../src/utils/city-roads/renderRoadsCanvas.ts');
const { structuralChunkText, getSearchIndexInputs, buildIndex, computeDocFingerprint, hashText } =
    await import('../scripts/build_index.ts');
const { escapeXml, extractEntryDate, findContentFile } = await import('../astro.config.mjs');
const { getCategoryFromUrl, splitHighlightParts, filterAiSearchResults } =
    await import('../src/components/ui/SearchResults.tsx');
const { parseAiChunkText, groupAiResultsByDocument, filterAiDocumentGroups } =
    await import('../src/utils/ai-search.ts');
const { resolveTraceSelection } = await import('../src/components/traces/TracesExplorer.tsx');
const {
    default: worker,
    prefersMarkdown,
    resolveMarkdownAssetPath,
    resolveContentNegotiationPath,
} = await import('../workers/index.ts');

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

test('Invariant (Proven): resolveMarkdownAssetPath never double-prefixes /raw/ and always returns null or /raw/.../*.md', () => {
    assertProperty(
        'resolveMarkdownAssetPath output domain & /raw/ exclusion',
        arbString({ minLen: 0, maxLen: 40, alphabet: 'abcdefghijklmnopqrstuvwxyz0123456789/-_.' }),
        (rawPath) => {
            const p = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
            const res = resolveMarkdownAssetPath(p);
            if (p.startsWith('/raw/')) {
                assert.equal(res, null);
            } else if (res !== null) {
                assert.ok(res.startsWith('/raw/'));
                assert.ok(res.endsWith('.md'));
                assert.equal(resolveMarkdownAssetPath(res), null);
            }
        },
        { numRuns: 300 },
    );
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

test('Fixed Bug 8: Worker JSON-RPC id:0, batches, strict array chunk_ids, /projects negotiation, and RFC Accept wildcards', async () => {
    const env = {
        ASSETS: {
            fetch: async (req: Request) => {
                const p = new URL(req.url).pathname;
                if (p === '/mcp/chunks.json') {
                    return new Response(
                        JSON.stringify([{ id: 'doc-chunk-0', text: 'secret', url: '/u', canonical_url: '/c' }]),
                        { status: 200 },
                    );
                }
                if (p === '/raw/projects/galaxycedais.md') {
                    return new Response('# Project', { status: 200 });
                }
                return new Response('miss', { status: 404 });
            },
        },
        VECTORIZE: { query: async () => ({ matches: [] }) },
        AI: { run: async () => ({ data: [[0.1]] }) },
    } as unknown as Parameters<typeof worker.fetch>[1];

    // 8a: id: 0 MUST return 200 JSON-RPC response with id === 0
    const resIdZero = await worker.fetch(
        new Request('https://galaxy.ceda.is/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'tools/list' }),
        }),
        env,
        {} as ExecutionContext,
    );
    assert.equal(resIdZero.status, 200);
    const jsonIdZero = (await resIdZero.json()) as { id: number; result: { tools: unknown[] } };
    assert.equal(jsonIdZero.id, 0);
    assert.ok(Array.isArray(jsonIdZero.result.tools));

    // 8b: valid JSON-RPC batch with requests returns JSON array response
    const resBatch = await worker.fetch(
        new Request('https://galaxy.ceda.is/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify([
                { jsonrpc: '2.0', id: 0, method: 'tools/list' },
                { jsonrpc: '2.0', method: 'notifications/initialized' },
                { jsonrpc: '2.0', id: 'two', method: 'resources/list' },
            ]),
        }),
        env,
        {} as ExecutionContext,
    );
    assert.equal(resBatch.status, 200);
    const batchArr = (await resBatch.json()) as { id: number | string }[];
    assert.equal(batchArr.length, 2);
    assert.equal(batchArr[0].id, 0);
    assert.equal(batchArr[1].id, 'two');

    // 8c: non-array string chunk_ids rejected with JSON-RPC -32602 error
    const resCtx = await worker.fetch(
        new Request('https://galaxy.ceda.is/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: { name: 'get_context', arguments: { chunk_ids: 'prefix-doc-chunk-0-suffix' } },
            }),
        }),
        env,
        {} as ExecutionContext,
    );
    const ctxJson = (await resCtx.json()) as { error?: { code: number } };
    assert.equal(ctxJson.error?.code, -32602);

    // 8d: resolveContentNegotiationPath maps /projects/... consistently with resolveMarkdownAssetPath
    assert.equal(resolveContentNegotiationPath('/projects/galaxycedais'), '/raw/projects/galaxycedais.md');
    assert.equal(resolveContentNegotiationPath('/blog/v1.0-release'), '/raw/blog/v1.0-release.md');

    // 8e: prefersMarkdown handles wildcards and malformed q-params cleanly
    assert.equal(prefersMarkdown('text/markdown;q=0.5, text/*;q=0.9'), false);
    assert.equal(prefersMarkdown('text/markdown;q=abc, text/html;q=0.9'), false);
    assert.equal(prefersMarkdown('text/markdown;q=0.9, text/*;q=0.5'), true);
});

test('Fixed Bug 9: structuralChunkText ignores # inside fenced code and splits unpunctuated oversized paragraphs', () => {
    const md = ['## Real', '', '```python', '# Not a heading', 'print(1)', '```'].join('\n');
    const chunks = structuralChunkText(md, 'Doc', 500);
    assert.equal(
        chunks.some((c) => c.includes('> [Not a heading]')),
        false,
    );
    assert.ok(chunks.some((c) => c.includes('# Not a heading')));

    assertProperty(
        'structuralChunkText bounds UTF-8 byte length <= 8192 and splits long unpunctuated spans',
        arbRecord({
            words: arbArray(arbString({ minLen: 4, maxLen: 10, alphabet: 'abcdefghij' }), { minLen: 10, maxLen: 40 }),
            targetSize: arbInt(30, 120),
        }),
        ({ words, targetSize }) => {
            const para = words.join(' ');
            const out = structuralChunkText(para, 'Doc', targetSize);
            assert.ok(out.length >= 1);
            const prefixLen = 'Context: [Doc] > [Intro]\n\n'.length;
            for (const chunk of out) {
                assert.ok(Buffer.byteLength(chunk, 'utf8') <= 8192);
                assert.ok(chunk.length <= prefixLen + Math.max(20, targetSize));
            }
        },
    );
});

test('Fixed Bug 10: SearchResults escapes HTML by React node splitting and classifies /traces & /projects accurately', () => {
    assert.equal(getCategoryFromUrl('/traces/2025/tokyo-04/'), 'Traces');
    assert.equal(getCategoryFromUrl('/projects/'), 'Projects');
    assert.equal(getCategoryFromUrl('/gallery/2025/shinjukugyoencherryblossoms/'), 'Gallery');
    assert.equal(getCategoryFromUrl('/about/'), 'About');
    assert.equal(getCategoryFromUrl('/blog/2026/the-art-of-content-curation/'), 'Blog');

    const src = fs.readFileSync(path.join(process.cwd(), 'src/components/ui/SearchResults.tsx'), 'utf8');
    // AI results must not use dangerouslySetInnerHTML
    assert.equal(src.includes('highlightQueryText'), false);
    const parts = splitHighlightParts('<script>alert(1)</script> hello world', 'hello');
    assert.deepEqual(parts, [
        { text: '<script>alert(1)</script> ', match: false },
        { text: 'hello', match: true },
        { text: ' world', match: false },
    ]);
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

test('Fixed Bug 13: build_index.ts unconditionally populates chunks.json for unchanged docs across clean CI builds', () => {
    const buildIndexSrc = fs.readFileSync(path.join(process.cwd(), 'scripts/build_index.ts'), 'utf8');
    assert.ok(buildIndexSrc.includes('allChunksOut.push({ id: chunkId, doc_id: id'));
    assert.equal(buildIndexSrc.includes('allFiles.find((f) => f.includes('), false);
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
                const full = getCanonicalUrl('projects', entry.id, page);
                if (page === 1) {
                    assert.equal(rel, `/projects#${entry.id}`);
                } else {
                    assert.equal(rel, `/projects/${page}#${entry.id}`);
                }
                assert.ok(full.endsWith(rel));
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

test('Fixed Bug 17: AI search indexes and serves only blog posts and pages (about), excluding projects and traces', async () => {
    // 1. MCP_CONFIG only exposes blog and pages
    assert.deepEqual(Object.keys(MCP_CONFIG.build.inputs).sort(), ['blogDir', 'pagesDir']);
    assert.deepEqual(Object.values(MCP_CONFIG.build.namespaces).sort(), ['blog', 'pages']);

    // 2. getSearchIndexInputs ignores any projectsDir / tracesDir even if supplied
    const inputsFromExtra = getSearchIndexInputs({
        inputs: {
            blogDir: 'dist/raw/blog',
            pagesDir: 'dist/raw/pages',
            projectsDir: 'dist/raw/projects',
            tracesDir: 'dist/raw/traces',
        } as typeof MCP_CONFIG.build.inputs,
        namespaces: {
            blog: 'blog',
            pages: 'pages',
            projects: 'projects',
            traces: 'traces',
        } as typeof MCP_CONFIG.build.namespaces,
    });
    assert.deepEqual(inputsFromExtra, [
        { dirPath: 'dist/raw/blog', namespace: 'blog' },
        { dirPath: 'dist/raw/pages', namespace: 'pages' },
    ]);

    // 3. End-to-end buildIndex excludes projects/traces and emits deletions for stale vectors
    const tmpRoot = fs.mkdtempSync(path.join(process.cwd(), '.tmp-ai-scope-'));
    try {
        const blogRawDir = path.join(tmpRoot, 'dist/raw/blog/2026');
        const pagesRawDir = path.join(tmpRoot, 'dist/raw/pages');
        const projectsRawDir = path.join(tmpRoot, 'dist/raw/projects');
        const tracesRawDir = path.join(tmpRoot, 'dist/raw/traces/2025');
        const stateDir = path.join(tmpRoot, 'state');

        fs.mkdirSync(blogRawDir, { recursive: true });
        fs.mkdirSync(pagesRawDir, { recursive: true });
        fs.mkdirSync(projectsRawDir, { recursive: true });
        fs.mkdirSync(tracesRawDir, { recursive: true });
        fs.mkdirSync(stateDir, { recursive: true });

        const blogMd = matter.stringify('Macro analysis about China and capital flows.', {
            title: 'China Macro',
            id: '2026/china-macro',
        });
        const aboutMd = matter.stringify('Core principles and reasoning framework.', {
            title: 'About',
            id: 'about',
        });
        const projectMd = matter.stringify('Tinge project demo.', {
            title: 'Tinge',
            id: 'tingecedais',
            description: 'An immersive typographic environment.',
        });
        const traceMd = matter.stringify('Observation notes from Tokyo.', {
            title: 'Tokyo',
            id: '2025/tokyo-04',
        });

        fs.writeFileSync(path.join(blogRawDir, 'china-macro.md'), blogMd, 'utf8');
        fs.writeFileSync(path.join(pagesRawDir, 'about.md'), aboutMd, 'utf8');
        fs.writeFileSync(path.join(projectsRawDir, 'tingecedais.md'), projectMd, 'utf8');
        fs.writeFileSync(path.join(tracesRawDir, 'tokyo-04.md'), traceMd, 'utf8');

        // Seed state/manifest.json with legacy unprefixed 'about' + old projects & traces entries
        fs.writeFileSync(
            path.join(stateDir, 'manifest.json'),
            JSON.stringify({
                about: { hash: computeDocFingerprint(aboutMd), chunk_ids: ['about-chunk-0'] },
                'projects:tingecedais': { hash: 'old-proj-hash', chunk_ids: ['tingecedais-chunk-0'] },
                'traces:2025/tokyo-04': { hash: 'old-trace-hash', chunk_ids: ['2025/tokyo-04-chunk-0'] },
            }),
            'utf8',
        );

        await buildIndex({
            rootDir: tmpRoot,
            createExtractor: async () => async (texts) => ({
                data: new Float32Array(texts.length * 4).fill(0.25),
            }),
        });

        const indexDocs = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'public/mcp/index.json'), 'utf8')) as {
            id: string;
            namespace: string;
        }[];
        assert.deepEqual(indexDocs.map((d) => `${d.namespace}:${d.id}`).sort(), [
            'blog:2026/china-macro',
            'pages:about',
        ]);

        const chunks = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'dist/mcp/chunks.json'), 'utf8')) as {
            doc_id: string;
            namespace: string;
        }[];
        assert.equal(
            chunks.every((c) => c.namespace === 'blog' || c.namespace === 'pages'),
            true,
        );
        assert.equal(
            chunks.some((c) => c.doc_id === 'tingecedais' || c.doc_id === '2025/tokyo-04'),
            false,
        );

        const vectors = fs
            .readFileSync(path.join(tmpRoot, 'vectors.ndjson'), 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as { metadata: { namespace: string; doc_id: string } });
        assert.equal(vectors.length, 1);
        assert.equal(vectors[0].metadata.namespace, 'blog');
        assert.equal(vectors[0].metadata.doc_id, '2026/china-macro');

        const deletions = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'deletions.json'), 'utf8')) as string[];
        assert.deepEqual(deletions.sort(), ['2025/tokyo-04-chunk-0', 'tingecedais-chunk-0']);

        const updatedManifest = JSON.parse(fs.readFileSync(path.join(stateDir, 'manifest.json'), 'utf8')) as Record<
            string,
            unknown
        >;
        assert.deepEqual(Object.keys(updatedManifest).sort(), ['blog:2026/china-macro', 'pages:about']);
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }

    // 4. Worker tools/list and vector search filter out projects/traces/non-allowed namespaces
    const envWithMixedMatches = {
        ASSETS: { fetch: async () => new Response('miss', { status: 404 }) },
        AI: { run: async () => ({ data: [[0.1, 0.2]] }) },
        VECTORIZE: {
            query: async () => ({
                matches: [
                    {
                        id: 'tingecedais-chunk-0',
                        score: 0.99,
                        metadata: { namespace: 'projects', doc_id: 'tingecedais' },
                    },
                    {
                        id: '2025/tokyo-04-chunk-0',
                        score: 0.95,
                        metadata: { namespace: 'traces', doc_id: '2025/tokyo-04' },
                    },
                    {
                        id: '2026/china-macro-chunk-0',
                        score: 0.88,
                        metadata: { namespace: 'blog', doc_id: '2026/china-macro' },
                    },
                    { id: 'about-chunk-0', score: 0.82, metadata: { namespace: 'pages', doc_id: 'about' } },
                    { id: 'legacy-chunk-0', score: 0.8, metadata: { doc_id: 'legacy' } },
                ],
            }),
        },
    } as unknown as Parameters<typeof worker.fetch>[1];

    const listRes = await worker.fetch(
        new Request('https://ceda.is/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        }),
        envWithMixedMatches,
        {} as ExecutionContext,
    );
    const listJson = (await listRes.json()) as {
        result: { tools: { name: string; inputSchema: { properties: { namespace: { enum: string[] } } } }[] };
    };
    const searchTool = listJson.result.tools.find((t) => t.name === 'search');
    assert.deepEqual(searchTool?.inputSchema.properties.namespace.enum, ['all', 'blog', 'pages']);

    const legacySearchRes = await worker.fetch(
        new Request('https://ceda.is/mcp/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: '中国', top_k: 5 }),
        }),
        envWithMixedMatches,
        {} as ExecutionContext,
    );
    const legacySearchJson = (await legacySearchRes.json()) as {
        results: { chunk_id: string; metadata: { namespace: string } }[];
    };
    assert.deepEqual(
        legacySearchJson.results.map((r) => r.chunk_id),
        ['2026/china-macro-chunk-0', 'about-chunk-0'],
    );

    const projectScopeRes = await worker.fetch(
        new Request('https://ceda.is/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 2,
                method: 'tools/call',
                params: { name: 'search', arguments: { query: 'tinge', namespace: 'projects' } },
            }),
        }),
        envWithMixedMatches,
        {} as ExecutionContext,
    );
    const projectScopeJson = (await projectScopeRes.json()) as {
        result: { content: { text: string }[] };
    };
    assert.deepEqual(JSON.parse(projectScopeJson.result.content[0].text), { results: [] });

    // 5. Frontend filterAiSearchResults drops projects and traces defensively
    const filteredUi = filterAiSearchResults([
        {
            chunk_id: 'p-0',
            score: 0.9,
            metadata: {
                doc_id: 'tingecedais',
                url: '/raw/projects/tingecedais.md',
                canonical_url: '/projects#tingecedais',
                namespace: 'projects',
                text: 'p',
            },
        },
        {
            chunk_id: 't-0',
            score: 0.85,
            metadata: {
                doc_id: '2025/tokyo-04',
                url: '/raw/traces/2025/tokyo-04.md',
                canonical_url: '/traces/2025/tokyo-04',
                namespace: 'traces',
                text: 't',
            },
        },
        {
            chunk_id: 'b-0',
            score: 0.8,
            metadata: {
                doc_id: '2026/china-macro',
                url: '/raw/blog/2026/china-macro.md',
                canonical_url: '/blog/2026/china-macro',
                namespace: 'blog',
                text: 'b',
            },
        },
        {
            chunk_id: 'a-0',
            score: 0.75,
            metadata: {
                doc_id: 'about',
                url: '/raw/pages/about.md',
                canonical_url: '/about',
                namespace: 'pages',
                text: 'a',
            },
        },
    ]);
    assert.deepEqual(
        filteredUi.map((r) => r.chunk_id),
        ['b-0', 'a-0'],
    );
});

test('Fixed Bug 18: AI search parses Context metadata, groups fragments by document, and supports scope/score filtering', async () => {
    // 1. parseAiChunkText extracts title + section and removes raw Context/Markdown clutter
    const parsedBlog = parseAiChunkText(
        'Context: [2026年中国一季度宏观经济数据拆解] > [固定资产投资]\n\n## 固定资产投资\n\n![](https://image.ceda.is/x.avif)\n\n在全国**固定资产投资**微增 [1.7%](https://example.com) 的背景下。',
        '2026/china-q1-2026-macroeconomic-data-analysis',
    );
    assert.equal(parsedBlog.title, '2026年中国一季度宏观经济数据拆解');
    assert.equal(parsedBlog.section, '固定资产投资');
    assert.equal(parsedBlog.excerpt, '在全国固定资产投资微增 1.7% 的背景下。');

    const parsedIntro = parseAiChunkText('Context: [About] > [Intro]\n\n---\n\nCore statement.', 'about');
    assert.equal(parsedIntro.title, 'About');
    assert.equal(parsedIntro.section, null);
    assert.equal(parsedIntro.excerpt, 'Core statement.');

    const parsedFallback = parseAiChunkText('Plain snippet without context header.', '2026/my-post-slug');
    assert.equal(parsedFallback.title, 'my post slug');
    assert.equal(parsedFallback.section, null);
    assert.equal(parsedFallback.excerpt, 'Plain snippet without context header.');

    // 2. groupAiResultsByDocument consolidates multi-chunk hits per document and drops projects/traces
    const grouped = groupAiResultsByDocument([
        {
            chunk_id: '2026/china-macro-chunk-2',
            score: 0.42,
            metadata: {
                doc_id: '2026/china-macro',
                url: '/raw/blog/2026/china-macro.md',
                canonical_url: '/blog/2026/china-macro',
                namespace: 'blog',
                text: 'Context: [2026年中国一季度宏观经济数据拆解] > [民间投资]\n\n民间投资同比下降。',
            },
        },
        {
            chunk_id: 'tinge-chunk-0',
            score: 0.99,
            metadata: {
                doc_id: 'tingecedais',
                url: '/raw/projects/tingecedais.md',
                canonical_url: '/projects#tingecedais',
                namespace: 'projects',
                text: 'Context: [Tinge] > [Intro]\n\nProject noise',
            },
        },
        {
            chunk_id: 'about-chunk-0',
            score: 0.56,
            metadata: {
                doc_id: 'about',
                url: '/raw/pages/about.md',
                canonical_url: '/about',
                namespace: 'pages',
                text: 'Context: [About] > [Core principle]\n\n**I question why you say it.**',
            },
        },
        {
            chunk_id: '2026/china-macro-chunk-1',
            score: 0.68,
            metadata: {
                doc_id: '2026/china-macro',
                url: '/raw/blog/2026/china-macro.md',
                canonical_url: '/blog/2026/china-macro',
                namespace: 'blog',
                text: 'Context: [2026年中国一季度宏观经济数据拆解] > [固定资产投资]\n\n政府投资提供增长稳定性。',
            },
        },
        {
            chunk_id: '2026/ai-fanatics-chunk-0',
            score: 0.48,
            metadata: {
                doc_id: '2026/ai-fanatics',
                url: '/raw/blog/2026/ai-fanatics.md',
                canonical_url: '/blog/2026/ai-fanatics',
                namespace: 'blog',
                text: 'Context: [AI 的狂热信徒] > [Intro]\n\n基础设施折旧周期。',
            },
        },
    ]);

    assert.equal(grouped.length, 3);
    assert.equal(grouped[0].title, '2026年中国一季度宏观经济数据拆解');
    assert.equal(grouped[0].scopeLabel, 'Post');
    assert.equal(grouped[0].year, '2026');
    assert.equal(grouped[0].bestScore, 0.68);
    assert.deepEqual(
        grouped[0].fragments.map((f) => f.section),
        ['固定资产投资', '民间投资'],
    );
    assert.equal(grouped[1].scopeLabel, 'About');
    assert.equal(grouped[1].year, null);

    // 3. filterAiDocumentGroups handles scope, score threshold, and sort mode
    const aboutOnly = filterAiDocumentGroups(grouped, { scope: 'about' });
    assert.deepEqual(
        aboutOnly.map((g) => g.docId),
        ['about'],
    );

    const highOnly = filterAiDocumentGroups(grouped, { minScore: 0.5 });
    assert.deepEqual(
        highOnly.map((g) => g.docId),
        ['2026/china-macro', 'about'],
    );
    assert.equal(highOnly[0].fragments.length, 1);

    const sortedByHits = filterAiDocumentGroups(grouped, { sortBy: 'fragments' });
    assert.equal(sortedByHits[0].docId, '2026/china-macro');
    assert.equal(sortedByHits[0].fragments.length, 2);

    // 4. SearchResults UI no longer renders 'Fragment from Content' boilerplate
    const searchUiSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/ui/SearchResults.tsx'), 'utf8');
    assert.equal(searchUiSrc.includes('Fragment from Content'), false);
    assert.ok(searchUiSrc.includes('groupAiResultsByDocument'));
});

test('Fixed Bug 19: buildIndex re-embeds v1 legacy hashes without deleting active chunks and only deletes shrunk trailing chunks', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(process.cwd(), '.tmp-ai-reembed-'));
    try {
        const blogRawDir = path.join(tmpRoot, 'dist/raw/blog/2026');
        const pagesRawDir = path.join(tmpRoot, 'dist/raw/pages');
        const stateDir = path.join(tmpRoot, 'state');
        fs.mkdirSync(blogRawDir, { recursive: true });
        fs.mkdirSync(pagesRawDir, { recursive: true });
        fs.mkdirSync(stateDir, { recursive: true });

        const drugPost = matter.stringify('药品监管与审批制度分析。', {
            title: '医药帝国',
            id: '2026/drug-empire',
        });
        const aboutPage = matter.stringify('Core principles.', {
            title: 'About',
            id: 'about',
        });

        fs.writeFileSync(path.join(blogRawDir, 'drug-empire.md'), drugPost, 'utf8');
        fs.writeFileSync(path.join(pagesRawDir, 'about.md'), aboutPage, 'utf8');

        // Simulate legacy v1 manifest (raw sha256 hash) where blog post previously had 3 chunks and now has 1
        fs.writeFileSync(
            path.join(stateDir, 'manifest.json'),
            JSON.stringify({
                'blog:2026/drug-empire': {
                    hash: hashText(drugPost),
                    chunk_ids: ['2026/drug-empire-chunk-0', '2026/drug-empire-chunk-1', '2026/drug-empire-chunk-2'],
                },
                'pages:about': {
                    hash: hashText(aboutPage),
                    chunk_ids: ['about-chunk-0'],
                },
            }),
            'utf8',
        );

        await buildIndex({
            rootDir: tmpRoot,
            createExtractor: async () => async (texts) => ({
                data: new Float32Array(texts.length * 4).fill(0.5),
            }),
        });

        const vectors = fs
            .readFileSync(path.join(tmpRoot, 'vectors.ndjson'), 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as { id: string; metadata: { namespace: string } });
        assert.deepEqual(vectors.map((v) => v.id).sort(), ['2026/drug-empire-chunk-0', 'about-chunk-0']);

        const deletions = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'deletions.json'), 'utf8')) as string[];
        // Retained/upserted chunk-0 and about-chunk-0 MUST NOT be deleted; only obsolete trailing chunks are deleted
        assert.deepEqual(deletions.sort(), ['2026/drug-empire-chunk-1', '2026/drug-empire-chunk-2']);
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});
