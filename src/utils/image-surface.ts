export type ImageSurfaceMode = 'auto' | 'paper' | 'invert' | 'none';
export type ResolvedImageSurface = 'paper' | 'paper-fallback' | 'invert' | 'none';

const SURFACE_TOKEN_RE = /(?:^|\s)#(paper|invert|none|raw|photo)(?=$|\s)/gi;
const OPAQUE_FORMAT_RE = /\.(?:jpe?g|jfif)(?:$|[?#])/i;

/**
 * Parses optional `#paper`, `#invert`, or `#none` hints out of an image alt string
 * and returns a clean human-readable `alt` plus the requested surface mode.
 */
export function parseImageAltAndSurface(
    rawAlt?: string | null,
    explicitSurface?: ImageSurfaceMode,
): { alt: string; surface: ImageSurfaceMode } {
    let detected: ImageSurfaceMode | undefined;
    const cleanedAlt = (rawAlt ?? '')
        .replace(SURFACE_TOKEN_RE, (_match, token: string) => {
            const normalized = token.toLowerCase();
            if (normalized === 'paper') detected = 'paper';
            else if (normalized === 'invert') detected = 'invert';
            else if (normalized === 'none' || normalized === 'raw' || normalized === 'photo') {
                detected = 'none';
            }
            return ' ';
        })
        .replace(/\s{2,}/g, ' ')
        .trim();

    if (explicitSurface && explicitSurface !== 'auto') {
        return { alt: cleanedAlt, surface: explicitSurface };
    }
    return { alt: cleanedAlt, surface: detected ?? 'auto' };
}

/**
 * Formats that cannot carry alpha transparency should never receive a light paper mount.
 */
export function shouldSkipPaperFallback(src?: string | null): boolean {
    if (!src) return false;
    const trimmed = src.trim();
    if (/^data:image\/(?:jpe?g)/i.test(trimmed)) return true;
    return OPAQUE_FORMAT_RE.test(trimmed);
}

/**
 * Classifies a sampled RGBA pixel buffer (e.g. 16x16 offscreen canvas):
 * - Transparent + predominantly dark ink -> `'paper'` (warm low-glare backing in dark mode)
 * - Opaque photos, or light-ink transparent assets meant for dark backgrounds -> `'none'`
 */
export function classifySampledPixels(rgba: ArrayLike<number>): 'paper' | 'none' {
    const totalPixels = Math.floor(rgba.length / 4);
    if (totalPixels === 0) return 'none';

    let transparentCount = 0;
    let visibleCount = 0;
    let darkInkCount = 0;

    for (let i = 0; i < totalPixels * 4; i += 4) {
        const r = rgba[i] ?? 0;
        const g = rgba[i + 1] ?? 0;
        const b = rgba[i + 2] ?? 0;
        const a = rgba[i + 3] ?? 255;

        if (a < 235) {
            transparentCount++;
        }
        if (a >= 32) {
            visibleCount++;
            const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            if (luminance < 120) {
                darkInkCount++;
            }
        }
    }

    const transparentRatio = transparentCount / totalPixels;
    if (transparentRatio < 0.08) {
        return 'none';
    }

    if (visibleCount === 0) {
        return 'none';
    }

    const darkInkRatio = darkInkCount / visibleCount;
    return darkInkRatio >= 0.18 ? 'paper' : 'none';
}
