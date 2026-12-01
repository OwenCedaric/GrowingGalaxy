import { SITE_CONFIG } from '@/config';

export async function GET() {
    const site = SITE_CONFIG.site;
    const title = SITE_CONFIG.title;
    const description = SITE_CONFIG.description;

    const content = `\uFEFF# ${title}

> ${description}

## Core Resources

- [Homepage](${site}/)
- [Blog](${site}/blog)
- [Projects](${site}/projects)
- [Gallery](${site}/gallery)
- [Traces](${site}/traces)
- [About](${site}/about)

## LLM & AI Services

- [MCP Server](${site}/mcp) - Model Context Protocol entry point (\`GET\` for SSE stream, \`POST\` for JSON-RPC 2.0).
- [MCP Document Index](${site}/mcp/list_docs) - \`GET\` endpoint returning JSON metadata catalog of all searchable documents.
- [MCP Search](${site}/mcp/search) - Semantic search endpoint (\`POST\` JSON body: \`{"query": string, "top_k"?: number}\`).
- [MCP Context](${site}/mcp/context) - Content retrieval endpoint (\`POST\` JSON body: \`{"chunk_ids": string[]}\`).
- [LLMs Full Index](${site}/llms-full.txt) - Complete index of all documents with clean Markdown (\`.md\`) links.

`;

    return new Response(content, {
        headers: {
            'Content-Type': 'text/plain; charset=utf-8',
        },
    });
}
