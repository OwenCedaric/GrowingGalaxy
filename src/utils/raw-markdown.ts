import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import { SITE_CONFIG } from '@/config';

function getCanonicalUrl(collection: string, id: string, projectPage?: number): string {
    const baseUrl = SITE_CONFIG.site.replace(/\/+$/, '');
    if (collection === 'pages') {
        return id === 'index' || id === 'home' ? baseUrl : `${baseUrl}/${id}`;
    }
    if (collection === 'projects') {
        return projectPage && projectPage > 1
            ? `${baseUrl}/projects/${projectPage}#${id}`
            : `${baseUrl}/projects#${id}`;
    }
    return `${baseUrl}/${collection}/${id}`;
}

interface Segment {
    isCode: boolean;
    content: string;
}

function splitByFences(body: string): Segment[] {
    const lines = body.split('\n');
    const segments: Segment[] = [];
    let buffer: string[] = [];
    let openFenceChar = '';
    let openFenceLen = 0;

    const flush = (isCode: boolean) => {
        if (buffer.length > 0) {
            segments.push({ isCode, content: buffer.join('\n') });
            buffer = [];
        }
    };

    for (const line of lines) {
        if (!openFenceChar) {
            const openMatch = line.match(/^[ \t]*(`{3,}|~{3,})/);
            if (openMatch) {
                flush(false);
                openFenceChar = openMatch[1][0];
                openFenceLen = openMatch[1].length;
                buffer.push(line);
                continue;
            }
            buffer.push(line);
        } else {
            buffer.push(line);
            const closeMatch = line.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
            if (closeMatch && closeMatch[1][0] === openFenceChar && closeMatch[1].length >= openFenceLen) {
                flush(true);
                openFenceChar = '';
                openFenceLen = 0;
            }
        }
    }

    flush(Boolean(openFenceChar));
    return segments;
}

function scanTagEnd(text: string, startIndex: number): number {
    let braceDepth = 0;
    let quote: '"' | "'" | '`' | null = null;
    for (let i = startIndex + 1; i < text.length; i++) {
        const ch = text[i];
        if (ch === '\\' && quote) {
            i++;
            continue;
        }
        if (quote) {
            if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'" || ch === '`') {
            quote = ch;
        } else if (ch === '{') {
            braceDepth++;
        } else if (ch === '}' && braceDepth > 0) {
            braceDepth--;
        } else if (ch === '>' && braceDepth === 0) {
            return i;
        }
    }
    return -1;
}

function stripJsxAndConvertImages(text: string): string {
    let out = '';
    let i = 0;

    while (i < text.length) {
        if (text[i] === '<') {
            const rest = text.slice(i);
            const openMatch = rest.match(/^<(\/?)(MDXImage|img|[A-Z][A-Za-z0-9.]*)(?=[\s/>])/i);
            if (openMatch) {
                const isClosing = openMatch[1] === '/';
                const tagName = openMatch[2];
                const isImg = tagName.toLowerCase() === 'mdximage' || tagName.toLowerCase() === 'img';
                const isPascal = /^[A-Z]/.test(tagName);

                if (isImg || isPascal) {
                    const endIdx = scanTagEnd(text, i);
                    if (endIdx !== -1) {
                        const rawTag = text.slice(i, endIdx + 1);
                        if (isImg && !isClosing) {
                            const srcMatch = rawTag.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/);
                            if (srcMatch) {
                                const altMatch = rawTag.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/);
                                const src = srcMatch[1] ?? srcMatch[2] ?? '';
                                const alt = altMatch ? (altMatch[1] ?? altMatch[2] ?? '') : '';
                                out += `![${alt}](${src})`;
                            }
                        }
                        i = endIdx + 1;
                        continue;
                    }
                }
            }
        }
        out += text[i];
        i++;
    }

    return out;
}

/**
 * Strips MDX-specific syntax (ESM imports/exports, JSX comments, custom JSX component tags)
 * from markdown body while preserving fenced code blocks and inline code.
 */
export function stripMdxToMarkdown(body: string): string {
    const segments = splitByFences(body);

    const cleanedSegments = segments.map((segment) => {
        if (segment.isCode) {
            return segment.content;
        }

        // Protect inline code spans (including multi-backtick spans)
        const inlineCodes: string[] = [];
        let text = segment.content.replace(/(`+)([^\n]*?)\1/g, (match) => {
            inlineCodes.push(match);
            return `\u0000INLINE_CODE_${inlineCodes.length - 1}\u0000`;
        });

        // Remove single-line ESM imports and braced multiline ESM imports without matching across prose
        text = text.replace(/^[ \t]*import\s+(?:[^\n]*?\s+from\s+)?['"][^'"\n]+['"];?[ \t]*$/gm, '');
        text = text.replace(
            /^[ \t]*import\s+(?:[A-Za-z0-9_$]+\s*,\s*)?\{[^}]*\}\s+from\s+['"][^'"\n]+['"];?[ \t]*$/gm,
            '',
        );

        // Remove top-level ESM export statements
        text = text.replace(
            /^[ \t]*export\s+(?:default\s+|const\s+|let\s+|var\s+|function\s+|type\s+|interface\s+)[^\n]*$/gm,
            '',
        );

        // Remove JSX comments {/* ... */}
        text = text.replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

        // Convert MDXImage/img and strip PascalCase JSX tags cleanly respecting quotes and {} expressions
        text = stripJsxAndConvertImages(text);

        // Restore inline code spans
        // eslint-disable-next-line no-control-regex
        text = text.replace(/\u0000INLINE_CODE_(\d+)\u0000/g, (_m, idx) => inlineCodes[Number(idx)]);

        return text;
    });

    return (
        cleanedSegments
            .join('\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim() + '\n'
    );
}

export interface RawMarkdownEntry {
    id: string;
    filePath?: string;
}

/**
 * Reads a collection entry's source file (.md or .mdx), strips MDX/JSX syntax,
 * supplements MCP metadata with `.md` URLs, and returns a standard text/markdown Response.
 */
export async function buildRawMarkdownResponse(
    entry: RawMarkdownEntry,
    baseDir: string,
    collection: string,
    projectPage?: number,
): Promise<Response> {
    let rawContent: string | undefined;

    const candidates = entry.filePath
        ? [path.join(process.cwd(), entry.filePath)]
        : [path.join(process.cwd(), baseDir, `${entry.id}.mdx`), path.join(process.cwd(), baseDir, `${entry.id}.md`)];

    for (const candidate of candidates) {
        try {
            rawContent = await fs.readFile(candidate, 'utf-8');
            break;
        } catch {
            // Try next candidate
        }
    }

    if (!rawContent) {
        try {
            const dirPath = path.join(process.cwd(), baseDir);
            const files = await fs.readdir(dirPath);
            const targetClean = entry.id.toLowerCase().replace(/[^a-z0-9]/g, '');
            for (const file of files) {
                const fileBase = file
                    .replace(/\.(md|mdx)$/i, '')
                    .toLowerCase()
                    .replace(/[^a-z0-9]/g, '');
                if (fileBase === targetClean) {
                    rawContent = await fs.readFile(path.join(dirPath, file), 'utf-8');
                    break;
                }
            }
        } catch {
            // Ignore directory read errors
        }
    }

    if (!rawContent) {
        return new Response('File not found', { status: 404 });
    }

    const { data, content: body } = matter(rawContent);
    const cleanedBody = stripMdxToMarkdown(body);
    const cleanMarkdown = matter.stringify(cleanedBody, data);
    const canonicalUrl = getCanonicalUrl(collection, entry.id, projectPage);

    return new Response('\uFEFF' + cleanMarkdown, {
        headers: {
            'Content-Type': 'text/markdown; charset=utf-8',
            'X-Robots-Tag': 'noindex, follow',
            Link: `<${canonicalUrl}>; rel="canonical"`,
        },
    });
}
