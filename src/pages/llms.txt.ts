import { SITE_CONFIG } from '@/config';

export async function GET() {
    const site = SITE_CONFIG.site;
    const llms = SITE_CONFIG.llms;

    const content = `\uFEFF# ${SITE_CONFIG.title}

> ${SITE_CONFIG.description}

${llms.summary}

${llms.principles}

## About & Orientation

- [Homepage](${site}/): Main entry point to the site.
- [About](${site}/about): The author's background, reasoning principles, and approach to evidence and uncertainty.

## Publications & Knowledge

- [Blog](${site}/blog): ${llms.sections.blog}
- [Projects](${site}/projects): ${llms.sections.projects}
- [Traces](${site}/traces): ${llms.sections.traces}
- [Gallery](${site}/gallery): ${llms.sections.gallery}
- [Full Content Index](${site}/llms-full.txt): Index of published pages and documents, with direct Markdown links where available.

## AI & Machine-readable Resources

- [MCP Server](${site}/mcp): Model Context Protocol endpoint. \`GET\` opens the server-sent events stream; \`POST\` accepts JSON-RPC 2.0 messages.
- [MCP Document Index](${site}/mcp/list_docs): \`GET\` returns the JSON catalog of indexed documents and metadata.
- [MCP Search](${site}/mcp/search): Semantic search over indexed blog posts and pages. \`POST\` JSON: \`{"query": string, "top_k"?: number}\`.
- [MCP Context](${site}/mcp/context): Retrieves indexed text chunks. \`POST\` JSON: \`{"chunk_ids": string[]}\`; obtain chunk IDs from search results.

## Retrieval Guidance

- Start with Blog for published essays and analysis; use Projects for described implementations and follow their source or live-site links.
- Use Traces for dated observations and Gallery for visual context.
- For a focused question, use MCP Search, then pass its returned \`chunk_id\` values to MCP Context to retrieve the matching passages.
- Use the full index to discover documents and open their linked Markdown sources for complete text. Gallery entries are web pages and do not currently have raw Markdown links in the index.
`;

    return new Response(content, {
        headers: {
            'Content-Type': 'text/plain; charset=utf-8',
        },
    });
}
