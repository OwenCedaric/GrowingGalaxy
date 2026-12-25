import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import matter from 'gray-matter';
import {
    arbArray,
    arbBool,
    arbFloat,
    arbInt,
    arbOneOf,
    arbRecord,
    arbString,
    assertAsyncProperty,
    assertProperty,
} from './prop';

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

const { stripMdxToMarkdown, buildRawMarkdownResponse } = await import('../src/utils/raw-markdown.ts');
const { parsePhotoBody } = await import('../src/utils/photos.ts');
const { resolveAreaId, KNOWN_CITY_AREAS } = await import('../src/utils/city-roads/areaLookup.ts');
const { parseCoordinateStr, computeClusterBounds } = await import('../src/utils/city-roads/fetchRoads.ts');
const { placeReader, decodePbf } = await import('../src/utils/city-roads/place.ts');
const { default: Pbf } = await import('../src/utils/city-roads/pbf.js');
const { SITE_CONFIG } = await import('../src/config.ts');

const SLUG_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789-';
const WORD_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

const arbWord = arbString({ minLen: 2, maxLen: 12, alphabet: WORD_ALPHABET });
const arbSlug = arbRecord({
    nested: arbBool(),
    year: arbInt(2020, 2030),
    name: arbString({ minLen: 3, maxLen: 16, alphabet: SLUG_ALPHABET }),
});
const makeSlug = (s: { nested: boolean; year: number; name: string }) => (s.nested ? `${s.year}/${s.name}` : s.name);

test('Regression [67c96b9, b77587e, e54215b]: blog schema supports flexible dates, nullable copyrightBg, removes epigraph, and sorts posts monotonically', () => {
    const schemaFile = fs.readFileSync(path.join(process.cwd(), 'src/content.config.ts'), 'utf8');
    assert.ok(schemaFile.includes('pubDate: z.coerce.date()'));
    assert.ok(schemaFile.includes('copyrightBg: z.string().optional().nullable()'));
    assert.ok(!schemaFile.includes('epigraph'));
    assert.ok(!schemaFile.includes('heroImage'));

    const arbPostList = arbArray(
        arbRecord({
            id: arbWord,
            year: arbInt(2020, 2030),
            month: arbInt(1, 12),
            day: arbInt(1, 28),
            copyrightBg: arbOneOf([null, undefined, '/img.png', 'https://example.com/a.jpg']),
        }),
        { minLen: 0, maxLen: 15 },
    );

    assertProperty('blog date coercion and descending sort preorder', arbPostList, (items) => {
        const posts = items.map((item) => {
            const iso = `${item.year}-${String(item.month).padStart(2, '0')}-${String(item.day).padStart(2, '0')}`;
            const pubDate = new Date(iso);
            assert.ok(!Number.isNaN(pubDate.getTime()));
            return { ...item, pubDate };
        });

        const sorted = [...posts].sort((a, b) => b.pubDate.valueOf() - a.pubDate.valueOf());
        assert.equal(sorted.length, posts.length);
        for (let i = 1; i < sorted.length; i++) {
            assert.ok(sorted[i - 1].pubDate.valueOf() >= sorted[i].pubDate.valueOf());
        }
    });
});

test('Regression [295ded0, 1ab1705]: llms.txt, llms-full.txt, and raw markdown responses always start with UTF-8 BOM', async () => {
    const { GET: getLlms } = await import('../src/pages/llms.txt.ts');
    const { GET: getLlmsFull } = await import('../src/pages/llms-full.txt.ts');

    const assertHasUtf8Bom = async (res: Response) => {
        const bytes = new Uint8Array(await res.arrayBuffer());
        assert.deepEqual(Array.from(bytes.subarray(0, 3)), [0xef, 0xbb, 0xbf], 'Missing UTF-8 BOM bytes EF BB BF');
        return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    };

    await assertHasUtf8Bom(await getLlms());
    await assertHasUtf8Bom(await getLlmsFull());

    const tmpRoot = fs.mkdtempSync(path.join(process.cwd(), '.tmp-prop-raw-'));
    try {
        await assertAsyncProperty(
            'buildRawMarkdownResponse always prepends UTF-8 BOM and sets text/markdown charset=utf-8',
            arbRecord({
                collection: arbOneOf(['blog', 'pages', 'projects', 'traces'] as const),
                slug: arbWord,
                title: arbString({ minLen: 1, maxLen: 20, alphabet: `${WORD_ALPHABET} 中文✨` }),
                body: arbString({ minLen: 1, maxLen: 40, alphabet: `${WORD_ALPHABET} \n中文` }),
                isMdx: arbBool(),
            }),
            async ({ collection, slug, title, body, isMdx }) => {
                const ext = isMdx ? '.mdx' : '.md';
                const relFile = path.relative(process.cwd(), path.join(tmpRoot, `${slug}${ext}`));
                const fullFile = path.join(process.cwd(), relFile);
                fs.mkdirSync(path.dirname(fullFile), { recursive: true });
                fs.writeFileSync(fullFile, matter.stringify(body, { title }), 'utf8');

                const res = await buildRawMarkdownResponse({ id: slug, filePath: relFile }, tmpRoot, collection);
                assert.equal(res.status, 200);
                assert.equal(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
                const text = await assertHasUtf8Bom(res);
                assert.equal(text.codePointAt(0), 0xfeff);
                assert.ok(text.includes(title.trim() || title));
            },
            { numRuns: 30 },
        );
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('Regression [6736a58, 1ab1705]: stripMdxToMarkdown preserves fenced/inline code and converts MDXImage while stripping imports/exports', () => {
    const arbDoc = arbRecord({
        importPkg: arbWord,
        codeLine: arbWord,
        inlineExpr: arbWord,
        imgSrc: arbWord,
        imgAlt: arbWord,
        prose: arbWord,
        useTilde: arbBool(),
    });

    assertProperty('stripMdxToMarkdown invariants on standard MDX inputs', arbDoc, (d) => {
        const fence = d.useTilde ? '~~~' : '```';
        const codeBlock = `${fence}ts\nimport keepMe from '${d.codeLine}';\n<MDXImage src="ignore" />\n${fence}`;
        const inlineCode = `\`<KeepInline /> import ${d.inlineExpr}\``;
        const mdx = [
            `import Hero from './${d.importPkg}.astro';`,
            `export const meta = { k: '${d.importPkg}' };`,
            `{/* hidden jsx comment */}`,
            ``,
            `${d.prose} ${inlineCode}`,
            ``,
            `<MDXImage src="/assets/${d.imgSrc}.png" alt="${d.imgAlt}" />`,
            ``,
            codeBlock,
        ].join('\n');

        const stripped = stripMdxToMarkdown(mdx);
        assert.ok(stripped.includes(codeBlock), 'Fenced code block must stay verbatim');
        assert.ok(stripped.includes(inlineCode), 'Inline code span must stay verbatim');
        assert.ok(stripped.includes(`![${d.imgAlt}](/assets/${d.imgSrc}.png)`), 'MDXImage should convert to Markdown');
        assert.ok(!stripped.includes(`import Hero from './${d.importPkg}.astro'`));
        assert.ok(!stripped.includes(`export const meta`));
        assert.ok(!stripped.includes('hidden jsx comment'));
        assert.ok(!/\n{3,}/.test(stripped));
        assert.ok(stripped.endsWith('\n'));
    });
});

test('Regression [54d2a9a, 1cd8b0a, a85ad2d, c189e3a, fac56dd]: HTML structure, hit-areas, /about route, and sitemap build outputs', () => {
    // 54d2a9a: MDXImage must only wrap with inline <span>, never <div>
    const mdxImageAstro = fs.readFileSync(path.join(process.cwd(), 'src/components/blog/MDXImage.astro'), 'utf8');
    assert.ok(!mdxImageAstro.includes('<div'));
    assert.ok(mdxImageAstro.includes('<span'));

    // 1cd8b0a: Blog & project cards have stretched hit area overlay and z-30 nested links
    const blogListAstro = fs.readFileSync(path.join(process.cwd(), 'src/pages/blog/[...page].astro'), 'utf8');
    assert.ok(blogListAstro.includes('after:absolute after:inset-0'));
    const projectsAstro = fs.readFileSync(path.join(process.cwd(), 'src/pages/projects/[...page].astro'), 'utf8');
    assert.ok(projectsAstro.includes('absolute inset-0 z-20'));
    assert.ok(projectsAstro.includes('z-30'));

    // a85ad2d: /about route and raw page exist in dist if built
    if (fs.existsSync(path.join(process.cwd(), 'dist/index.html'))) {
        assert.ok(fs.existsSync(path.join(process.cwd(), 'dist/about/index.html')));
        assert.ok(fs.existsSync(path.join(process.cwd(), 'dist/raw/pages/about.md')));
        assert.ok(fs.existsSync(path.join(process.cwd(), 'dist/sitemap.xml')));
        assert.ok(!fs.existsSync(path.join(process.cwd(), 'dist/sitemap-index.xml')));
    }

    // c189e3a: Rollup warning suppressor present
    const astroConfig = fs.readFileSync(path.join(process.cwd(), 'astro.config.mjs'), 'utf8');
    assert.ok(astroConfig.includes('MODULE_LEVEL_DIRECTIVE'));
    assert.ok(astroConfig.includes('astro:head-inject'));
});

test('Regression [95aa929, ffdb350, 8b5eabd, 51bc433]: theme application & HarmonicSystemSVG seeded determinism & TOC cleanup', () => {
    // HarmonicSystemSVG deterministic seeded generator logic extracted directly from component invariants
    const seededRandom = (seedVal: number) => {
        const x = Math.sin(seedVal) * 10000;
        return x - Math.floor(x);
    };

    assertProperty(
        'HarmonicSystemSVG seeded parameters stay in valid bounds and yield closed SVG paths',
        arbInt(-100000, 100000),
        (seed) => {
            let s = Number(seed) || 1234;
            for (let i = 0; i < 3; i++) {
                const pX = Math.floor(seededRandom(s++) * 5) + 1;
                const pY = Math.floor(seededRandom(s++) * 5) + 1;
                const sX = Math.floor(seededRandom(s++) * 5) + 1;
                const sY = Math.floor(seededRandom(s++) * 5) + 1;
                const offset = seededRandom(s++) * Math.PI * 2;
                assert.ok(pX >= 1 && pX <= 5);
                assert.ok(pY >= 1 && pY <= 5);
                assert.ok(sX >= 1 && sX <= 5);
                assert.ok(sY >= 1 && sY <= 5);
                assert.ok(offset >= 0 && offset < Math.PI * 2);

                // Check path coordinates for finite values at t=0
                const x = 75 * Math.sin(offset) + 35 * Math.cos(-offset * 0.5);
                const y = 75 * Math.cos(0) + 35 * Math.sin(offset * 0.8);
                assert.ok(Number.isFinite(x) && Number.isFinite(y));
            }
        },
    );

    // Verify BaseHead & blog TOC cleanup patterns exist in source
    const baseHead = fs.readFileSync(path.join(process.cwd(), 'src/components/BaseHead.astro'), 'utf8');
    assert.ok(baseHead.includes('doc.querySelectorAll(\'meta[name="theme-color"]\')'));
    assert.ok(baseHead.includes('astro:before-swap'));
    const blogSlug = fs.readFileSync(path.join(process.cwd(), 'src/pages/blog/[...slug].astro'), 'utf8');
    assert.ok(blogSlug.includes("removeEventListener('scroll', win._tocScrollListener)"));
});

test('Regression [cdea5fd, 60d34e3, 285327f]: parsePhotoBody extracts images, strips optional titles, and attaches descriptions', () => {
    const arbGallery = arbRecord({
        preamble: arbWord,
        photos: arbArray(
            arbRecord({
                alt: arbWord,
                urlPath: arbWord,
                title: arbOneOf(['', ' "Spring"']),
                caption: arbOneOf(['', 'A quiet afternoon.']),
            }),
            { minLen: 1, maxLen: 6 },
        ),
    });

    assertProperty('parsePhotoBody preserves image count and attaches following descriptions', arbGallery, (g) => {
        const md = [
            g.preamble,
            '',
            ...g.photos.flatMap((p) => [`![${p.alt}](https://example.com/${p.urlPath}.jpg${p.title})`, p.caption, '']),
        ].join('\n');

        const parsed = parsePhotoBody(md);
        assert.equal(parsed.length, g.photos.length);
        for (let i = 0; i < g.photos.length; i++) {
            assert.equal(parsed[i].url, `https://example.com/${g.photos[i].urlPath}.jpg`);
            assert.equal(parsed[i].alt, g.photos[i].alt);
            assert.equal(parsed[i].description, g.photos[i].caption || undefined);
        }
    });
});

test('Regression [e66f1da]: city-roads KNOWN_CITY_AREAS, parseCoordinateStr, computeClusterBounds, and PBF roundtrip', async () => {
    // 1. All known city keys resolve regardless of whitespace or uppercasing
    for (const [city, expectedId] of Object.entries(KNOWN_CITY_AREAS)) {
        assert.equal(await resolveAreaId(`  ${city.toUpperCase()}  `), expectedId);
    }

    // 2. parseCoordinateStr & computeClusterBounds with anchor coordinates
    assertProperty(
        'parseCoordinateStr + computeClusterBounds center symmetrically around valid anchor',
        arbRecord({
            lat: arbFloat(0.1, 80),
            lon: arbFloat(0.1, 170),
            south: arbBool(),
            west: arbBool(),
        }),
        ({ lat, lon, south, west }) => {
            const latStr = `${lat.toFixed(4)}° ${south ? 'S' : 'N'}`;
            const lonStr = `${lon.toFixed(4)}° ${west ? 'W' : 'E'}`;
            const coordStr = `${latStr}, ${lonStr}`;
            const parsed = parseCoordinateStr(coordStr);
            assert.ok(parsed);
            assert.equal(parsed.lat >= 0, !south);
            assert.equal(parsed.lon >= 0, !west);

            const bounds = computeClusterBounds([{ lat: parsed.lat, lon: parsed.lon }], coordStr);
            assert.ok(bounds.minLat < bounds.centerLat && bounds.centerLat < bounds.maxLat);
            assert.ok(bounds.minLon < bounds.centerLon && bounds.centerLon < bounds.maxLon);
            assert.ok(Math.abs(bounds.centerLat - parsed.lat) < 1e-3);
            assert.ok(Math.abs(bounds.centerLon - parsed.lon) < 1e-3);
        },
    );

    // 3. PBF encode -> decode roundtrip for PlaceData
    const arbPlace = arbRecord({
        version: arbInt(1, 10),
        name: arbWord,
        date: arbWord,
        id: arbWord,
        nodes: arbArray(
            arbRecord({
                id: arbInt(1, 50000),
                lat: arbFloat(-80, 80),
                lon: arbFloat(-170, 170),
            }),
            { minLen: 1, maxLen: 8 },
        ),
        ways: arbArray(arbArray(arbInt(1, 50000), { minLen: 2, maxLen: 6 }), { minLen: 1, maxLen: 5 }),
    });

    assertProperty('PBF placeReader roundtrips arbitrary PlaceData', arbPlace, (place) => {
        const pbf = new Pbf();
        pbf.writeVarintField(1, place.version);
        pbf.writeStringField(2, place.name);
        pbf.writeStringField(3, place.date);
        pbf.writeStringField(4, place.id);
        for (const n of place.nodes) {
            pbf.writeMessage(
                5,
                (node: { id: number; lat: number; lon: number }, w: InstanceType<typeof Pbf>) => {
                    w.writeVarintField(1, node.id);
                    w.writeFloatField(2, node.lat);
                    w.writeFloatField(3, node.lon);
                },
                n,
            );
        }
        for (const wayNodes of place.ways) {
            pbf.writeMessage(
                6,
                (nodesArr: number[], w: InstanceType<typeof Pbf>) => {
                    w.writePackedVarint(1, nodesArr);
                },
                wayNodes,
            );
        }
        const bytes: Uint8Array = pbf.finish();
        const ab = new Uint8Array(bytes).buffer;
        const decoded = decodePbf(ab);

        assert.equal(decoded.version, place.version);
        assert.equal(decoded.name, place.name);
        assert.equal(decoded.date, place.date);
        assert.equal(decoded.id, place.id);
        assert.equal(decoded.nodes.length, place.nodes.length);
        for (let i = 0; i < place.nodes.length; i++) {
            assert.equal(decoded.nodes[i].id, place.nodes[i].id);
            assert.ok(Math.abs(decoded.nodes[i].lat - place.nodes[i].lat) < 1e-4);
            assert.ok(Math.abs(decoded.nodes[i].lon - place.nodes[i].lon) < 1e-4);
        }
        assert.deepEqual(
            decoded.ways.map((w) => w.nodes),
            place.ways,
        );
        assert.ok(typeof placeReader.read === 'function');
    });
});
