import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { arbArray, arbInt, arbOneOf, arbRecord, arbString, assertProperty } from './prop';
import { classifySampledPixels, parseImageAltAndSurface, shouldSkipPaperFallback } from '../src/utils/image-surface.ts';
import { toViewTransitionIdent } from '../src/utils/view-transition.ts';
import { wrapLightboxIndex } from '../src/components/ui/Lightbox.tsx';
import { parseSearchParams } from '../src/components/ui/SearchResults.tsx';
import rehypeTracesBrutalism from '../src/utils/rehype-traces-brutalism.ts';

const ROOT = path.resolve('.');

test('ImageSurface: parseImageAltAndSurface strips markers and respects explicit override', () => {
    const arbAlt = arbRecord({
        base: arbString({ minLen: 0, maxLen: 24 }),
        token: arbOneOf(['', '#paper', '#invert', '#none', '#raw', '#photo'] as const),
        explicit: arbOneOf([undefined, 'auto', 'paper', 'invert', 'none'] as const),
    });

    assertProperty('parsed alt strips surface tags and resolves deterministic surface mode', arbAlt, (input) => {
        const cleanBase = input.base.replace(/#/g, ' ').trim();
        const rawAlt = input.token ? `${cleanBase} ${input.token}`.trim() : cleanBase;
        const explicit = input.explicit as 'auto' | 'paper' | 'invert' | 'none' | undefined;
        const result = parseImageAltAndSurface(rawAlt, explicit);

        assert.ok(!/#(?:paper|invert|none|raw|photo)\b/i.test(result.alt));
        if (explicit && explicit !== 'auto') {
            assert.equal(result.surface, explicit);
        } else if (input.token === '#paper') {
            assert.equal(result.surface, 'paper');
        } else if (input.token === '#invert') {
            assert.equal(result.surface, 'invert');
        } else if (input.token === '#none' || input.token === '#raw' || input.token === '#photo') {
            assert.equal(result.surface, 'none');
        } else {
            assert.equal(result.surface, 'auto');
        }
    });
});

test('ImageSurface: shouldSkipPaperFallback skips JPEG assets and keeps alpha-capable assets eligible', () => {
    assert.equal(shouldSkipPaperFallback('https://image.ceda.is/photo/hero.jpg'), true);
    assert.equal(shouldSkipPaperFallback('https://image.ceda.is/photo/hero.JPEG?w=1200#frame'), true);
    assert.equal(shouldSkipPaperFallback('data:image/jpeg;base64,abc'), true);
    assert.equal(shouldSkipPaperFallback('https://image.ceda.is/diagram/architecture.png'), false);
    assert.equal(shouldSkipPaperFallback('https://image.ceda.is/diagram/flow.webp?v=2'), false);
    assert.equal(shouldSkipPaperFallback('https://image.ceda.is/diagram/chart.svg'), false);
});

test('ImageSurface: classifySampledPixels separates opaque photos, dark-ink transparent diagrams, and light-ink badges', () => {
    // 1. Opaque photo -> always 'none'
    const opaqueBuffer = new Uint8Array(16 * 16 * 4);
    for (let i = 0; i < opaqueBuffer.length; i += 4) {
        opaqueBuffer[i] = 250;
        opaqueBuffer[i + 1] = 250;
        opaqueBuffer[i + 2] = 250;
        opaqueBuffer[i + 3] = 255;
    }
    assert.equal(classifySampledPixels(opaqueBuffer), 'none');

    // 2. Transparent canvas with dark ink strokes -> 'paper'
    const darkDiagram = new Uint8Array(16 * 16 * 4);
    for (let px = 0; px < 256; px++) {
        const i = px * 4;
        if (px < 64) {
            // dark ink foreground
            darkDiagram[i] = 15;
            darkDiagram[i + 1] = 15;
            darkDiagram[i + 2] = 20;
            darkDiagram[i + 3] = 255;
        } else {
            // transparent background
            darkDiagram[i + 3] = 0;
        }
    }
    assert.equal(classifySampledPixels(darkDiagram), 'paper');

    // 3. Transparent canvas with bright white ink -> 'none' (readable natively in dark mode)
    const whiteDiagram = new Uint8Array(16 * 16 * 4);
    for (let px = 0; px < 256; px++) {
        const i = px * 4;
        if (px < 64) {
            whiteDiagram[i] = 245;
            whiteDiagram[i + 1] = 245;
            whiteDiagram[i + 2] = 250;
            whiteDiagram[i + 3] = 255;
        } else {
            whiteDiagram[i + 3] = 0;
        }
    }
    assert.equal(classifySampledPixels(whiteDiagram), 'none');
    assert.equal(classifySampledPixels(new Uint8Array(0)), 'none');
});

test('ViewTransitions: toViewTransitionIdent produces CSS-valid identifiers consistently', () => {
    const arbRaw = arbRecord({
        prefix: arbOneOf(['trace-title', 'trace-img-container', 'gallery-cover', 'gallery-title'] as const),
        raw: arbString({ minLen: 1, maxLen: 40 }),
    });

    assertProperty('view-transition identifier only contains [a-zA-Z0-9_-]', arbRaw, ({ prefix, raw }) => {
        const ident = toViewTransitionIdent(prefix, raw);
        assert.match(ident, /^[a-zA-Z][a-zA-Z0-9_-]*$/);
    });

    assert.equal(
        toViewTransitionIdent('trace-img-container', '2025/Hangzhou Westlake'),
        'trace-img-container-2025-hangzhou-westlake',
    );
});

test('ViewTransitions: rehypeTracesBrutalism marks only first trace image container for shared transition', () => {
    const transform = rehypeTracesBrutalism();
    const fakeTree = {
        type: 'root',
        children: [
            {
                type: 'element',
                tagName: 'p',
                children: [
                    { type: 'element', tagName: 'img', properties: { src: '/a.webp', alt: 'first' }, children: [] },
                ],
            },
            {
                type: 'element',
                tagName: 'p',
                children: [
                    { type: 'element', tagName: 'img', properties: { src: '/b.webp', alt: 'second' }, children: [] },
                ],
            },
        ],
    };

    transform(fakeTree as unknown as Parameters<typeof transform>[0], {
        path: '/repo/src/content/traces/2025/Hangzhou.md',
    });

    const firstWrapper = fakeTree.children[0] as unknown as {
        tagName: string;
        properties?: { className?: string[]; style?: string };
    };
    const secondWrapper = fakeTree.children[1] as unknown as {
        tagName: string;
        properties?: { className?: string[]; style?: string };
    };

    assert.equal(firstWrapper.tagName, 'div');
    assert.ok(firstWrapper.properties?.className?.includes('traces-image-wrapper'));
    assert.equal(firstWrapper.properties?.style, 'view-transition-name: trace-img-container-2025-hangzhou');
    assert.equal(secondWrapper.properties?.style, undefined);
});

test('Lightbox & Search URL helpers behave deterministically across edge cases', () => {
    const arbIndexStep = arbRecord({
        total: arbInt(1, 50),
        current: arbInt(0, 49),
        delta: arbInt(-100, 100),
    });

    assertProperty(
        'wrapLightboxIndex stays in bounds and invertibility holds',
        arbIndexStep,
        ({ total, current, delta }) => {
            const start = current % total;
            const moved = wrapLightboxIndex(start, delta, total);
            assert.ok(moved >= 0 && moved < total);
            assert.equal(wrapLightboxIndex(moved, -delta, total), start);
        },
    );

    const arbQueries = arbArray(arbString({ minLen: 0, maxLen: 20 }), { minLen: 1, maxLen: 5 });
    assertProperty('parseSearchParams preserves q and ai mode strictly', arbQueries, (parts) => {
        const q = parts.join(' ').trim();
        const urlAi = `?q=${encodeURIComponent(q)}&mode=ai`;
        assert.deepEqual(parseSearchParams(urlAi), { query: q, mode: 'ai' });
        const urlKw = `?q=${encodeURIComponent(q)}&mode=anything`;
        assert.deepEqual(parseSearchParams(urlKw), { query: q, mode: 'keyword' });
    });
});

test('UX & Accessibility Contracts: reduced motion, global.css dark image exclusion, and blog tools', () => {
    const css = fs.readFileSync(path.join(ROOT, 'src/styles/global.css'), 'utf8');
    assert.equal(
        /\.dark\s+\.prose\s+img\s*\{\s*background-color:\s*var\(--color-canvas\)/.test(css),
        false,
        'dark mode must not paint all .prose img elements with bare var(--color-canvas)',
    );
    assert.ok(css.includes("img[data-img-surface='paper']:not(.traces-image-wrapper img)"));
    assert.ok(css.includes("img[data-img-surface='paper-fallback']:not(.traces-image-wrapper img)"));

    const mdxImgSrc = fs.readFileSync(path.join(ROOT, 'src/components/blog/MDXImage.astro'), 'utf8');
    assert.equal(mdxImgSrc.includes('shadow-2xl'), false, 'MDXImage should remain flat without heavy drop shadows');
    assert.equal(mdxImgSrc.includes('glare-hover'), false, 'MDXImage should avoid glossy card hover overlays');
    assert.equal(
        mdxImgSrc.includes('bg-black/[0.03]'),
        false,
        'MDXImage must not tint transparent diagrams in light mode',
    );
    assert.equal(
        mdxImgSrc.includes('crossOrigin'),
        false,
        'MDXImage should not trigger secondary cross-origin CORS probe requests',
    );

    for (const rel of [
        'src/components/ui/FadeContent.tsx',
        'src/components/ui/ScrollFloat.tsx',
        'src/components/ui/ArticleAnimate.tsx',
    ]) {
        const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        assert.ok(src.includes('gsap.matchMedia()'), `${rel} must guard animations with gsap.matchMedia()`);
        assert.ok(src.includes('prefers-reduced-motion'), `${rel} must handle prefers-reduced-motion`);
    }

    const fadeSrc = fs.readFileSync(path.join(ROOT, 'src/components/ui/FadeContent.tsx'), 'utf8');
    const articleSrc = fs.readFileSync(path.join(ROOT, 'src/components/ui/ArticleAnimate.tsx'), 'utf8');
    assert.equal(fadeSrc.includes('onLeaveBack'), false, 'FadeContent should reveal once on scroll');
    assert.equal(articleSrc.includes('reverse'), false, 'ArticleAnimate should reveal once without reversing upward');

    const blogSlugSrc = fs.readFileSync(path.join(ROOT, 'src/pages/blog/[...slug].astro'), 'utf8');
    assert.ok(blogSlugSrc.includes('id="reading-progress"'));
    assert.ok(blogSlugSrc.includes('id="mobile-back-to-top-btn"'));
    assert.ok(blogSlugSrc.includes("window.removeEventListener('scroll', win._tocScrollListener)"));

    const lightboxSrc = fs.readFileSync(path.join(ROOT, 'src/components/ui/Lightbox.tsx'), 'utf8');
    assert.ok(lightboxSrc.includes('role="dialog"'));
    assert.ok(lightboxSrc.includes('aria-modal="true"'));
});
