import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import { SITE_CONFIG } from '@/config';
import { supplementMCPMeta } from '@/utils/mcp-meta';

/**
 * Strips MDX-specific syntax (ESM imports/exports, JSX comments, custom JSX component tags)
 * from markdown body while preserving fenced code blocks and inline code.
 */
export function stripMdxToMarkdown(body: string): string {
    // Split on fenced code blocks (``` or ~~~) so code examples are never modified
    const segments = body.split(/(^```[\s\S]*?^```|^~~~[\s\S]*?^~~~)/gm);

    const cleanedSegments = segments.map((segment, index) => {
        // Odd indices are fenced code blocks
        if (index % 2 === 1) {
            return segment;
        }

        // Temporarily protect inline code spans
        const inlineCodes: string[] = [];
        let text = segment.replace(/`[^`\n]+`/g, (match) => {
            inlineCodes.push(match);
            return `\u0000INLINE_CODE_${inlineCodes.length - 1}\u0000`;
        });

        // Remove multi-line and single-line ESM import statements
        text = text.replace(/^[ \t]*import\s+(?:[\s\S]*?\s+from\s+)?['"][^'"]+['"];?[ \t]*$/gm, '');

        // Remove top-level ESM export statements (e.g., export const meta = ...; export default ...)
        text = text.replace(
            /^[ \t]*export\s+(?:default\s+|const\s+|let\s+|var\s+|function\s+|type\s+|interface\s+)[^\n]*$/gm,
            '',
        );

        // Remove JSX comments {/* ... */}
        text = text.replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

        // Convert self-closing image/MDXImage components with src/alt into standard Markdown images
        text = text.replace(/<(?:MDXImage|img)\b([^>]*?)\/?\s*>/gi, (_match, attrs: string) => {
            const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/);
            if (!srcMatch) return '';
            const altMatch = attrs.match(/\balt\s*=\s*["']([^"']*)["']/);
            const alt = altMatch ? altMatch[1] : '';
            return `![${alt}](${srcMatch[1]})`;
        });

        // Remove self-closing PascalCase JSX components: <Component ... />
        text = text.replace(/<[A-Z][A-Za-z0-9.]*(?:\s+[^>]*)?\s*\/>/g, '');

        // Remove opening and closing PascalCase JSX component tags while keeping inner content
        text = text.replace(/<\/?[A-Z][A-Za-z0-9.]*(?:\s+[^>]*)?>/g, '');

        // Restore inline code spans
        // eslint-disable-next-line no-control-regex
        text = text.replace(/\u0000INLINE_CODE_(\d+)\u0000/g, (_m, idx) => inlineCodes[Number(idx)]);

        return text;
    });

    return (
        cleanedSegments
            .join('')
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

    // Strip MDX/JSX syntax from the markdown body while preserving frontmatter
    const { data, content: body } = matter(rawContent);
    const cleanedBody = stripMdxToMarkdown(body);
    const cleanMarkdown = matter.stringify(cleanedBody, data);

    // Supplement MCP metadata using .md extension
    const supplementedContent = supplementMCPMeta(cleanMarkdown, entry.id, collection, '.md');

    const site = SITE_CONFIG.site;
    const id = entry.id;
    let canonicalUrl: string;
    if (collection === 'blog') {
        canonicalUrl = `${site}/blog/${id}`;
    } else if (collection === 'traces') {
        canonicalUrl = `${site}/traces/${id}`;
    } else if (collection === 'projects') {
        canonicalUrl = `${site}/projects#${id}`;
    } else {
        canonicalUrl = `${site}/${id}`;
    }
    canonicalUrl = canonicalUrl.replace(/\/+/g, '/').replace(':/', '://');

    return new Response('\uFEFF' + supplementedContent, {
        headers: {
            'Content-Type': 'text/markdown; charset=utf-8',
            'X-Robots-Tag': 'noindex, follow',
            Link: `<${canonicalUrl}>; rel="canonical"`,
        },
    });
}
