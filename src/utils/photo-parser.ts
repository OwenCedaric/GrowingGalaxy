import type { PhotoImage } from '@/types/photo';

/**
 * Extracts markdown images `![alt](url)` with balanced parenthesis support in URLs,
 * attaching any non-empty text between consecutive images as the preceding image's description.
 */
export function parsePhotoBody(body: string): PhotoImage[] {
    if (!body) return [];

    const images: PhotoImage[] = [];
    let lastIndex = 0;
    let i = 0;

    while (i < body.length) {
        if (body[i] === '!' && body[i + 1] === '[') {
            const matchStart = i;
            let altEnd = i + 2;
            while (altEnd < body.length && body[altEnd] !== ']') {
                if (body[altEnd] === '\\' && altEnd + 1 < body.length) altEnd += 2;
                else altEnd++;
            }

            if (altEnd < body.length && body[altEnd] === ']' && body[altEnd + 1] === '(') {
                const alt = body.slice(i + 2, altEnd);
                const parenStart = altEnd + 2;
                let depth = 1;
                let j = parenStart;
                let inQuotes: '"' | "'" | null = null;

                while (j < body.length && depth > 0) {
                    const ch = body[j];
                    if (ch === '\\' && j + 1 < body.length) {
                        j += 2;
                        continue;
                    }
                    if (inQuotes) {
                        if (ch === inQuotes) inQuotes = null;
                    } else if (ch === '"' || ch === "'") {
                        inQuotes = ch;
                    } else if (ch === '(') {
                        depth++;
                    } else if (ch === ')') {
                        depth--;
                        if (depth === 0) break;
                    } else if (ch === '\n') {
                        break;
                    }
                    j++;
                }

                if (depth === 0) {
                    const inner = body.slice(parenStart, j).trim();
                    const url = inner.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '').trim();
                    if (url) {
                        if (images.length > 0) {
                            const descText = body.slice(lastIndex, matchStart).trim();
                            if (descText) {
                                images[images.length - 1].description = descText;
                            }
                        }

                        images.push({
                            url,
                            alt: alt || undefined,
                            description: undefined,
                        });

                        lastIndex = j + 1;
                        i = j + 1;
                        continue;
                    }
                }
            }
        }
        i++;
    }

    if (images.length > 0) {
        const trailingText = body.slice(lastIndex).trim();
        if (trailingText) {
            images[images.length - 1].description = trailingText;
        }
    }

    return images;
}
