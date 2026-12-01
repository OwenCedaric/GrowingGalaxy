/// <reference types="@cloudflare/workers-types" />
import { MCP_CONFIG } from '../mcp.config';
import { SITE_CONFIG } from '../src/config';

export interface Env {
    VECTORIZE: VectorizeIndex;
    AI: any;
    ASSETS: Fetcher;
}

export default {
    async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
        const url = new URL(request.url);

        // MCP 路由分发
        if (url.pathname.startsWith(MCP_CONFIG.routes.base)) {
            if (request.method === 'OPTIONS') {
                return handleCors();
            }
            return (await handleMcpRequest(url, request, env)).clone();
        }

        if (request.method === 'GET' || request.method === 'HEAD') {
            // 1. 兼容常见 .md 路径约定 (<article-URL>.md 与 <article-URL>/index.md)
            const mdAssetPath = resolveMarkdownAssetPath(url.pathname);
            if (mdAssetPath) {
                const mdResponse = await fetchMarkdownAsset(request, env, mdAssetPath, false);
                if (mdResponse) {
                    return mdResponse;
                }
            }

            // 2. 在原文章/页面 URL 上支持 Accept: text/markdown 内容协商
            if (prefersMarkdown(request.headers.get('Accept'))) {
                const negotiatedPath = resolveContentNegotiationPath(url.pathname);
                if (negotiatedPath) {
                    const mdResponse = await fetchMarkdownAsset(request, env, negotiatedPath, true);
                    if (mdResponse) {
                        return mdResponse;
                    }
                }
            }
        }

        // 默认回退到静态资源
        const response = await env.ASSETS.fetch(request);

        if (request.method === 'GET' && response.status === 200) {
            const pathname = url.pathname.toLowerCase();
            const contentType = (response.headers.get('content-type') || '').toLowerCase();

            const newHeaders = new Headers(response.headers);
            let modified = false;

            if (
                pathname.endsWith('.js') ||
                pathname.endsWith('.css') ||
                pathname.match(/\.(woff2?|eot|ttf|otf)$/) ||
                pathname.match(/\.(avif|webp|png|jpe?g|gif|svg|ico)$/) ||
                contentType.includes('application/javascript') ||
                contentType.includes('text/css') ||
                contentType.startsWith('image/') ||
                contentType.includes('font/')
            ) {
                newHeaders.set('Cache-Control', 'public, max-age=31536000, immutable');
                modified = true;
            } else if (pathname.endsWith('.md')) {
                newHeaders.set('Content-Type', 'text/markdown; charset=utf-8');
                newHeaders.set('Cache-Control', 'public, max-age=3600, must-revalidate');
                modified = true;
            } else if (contentType.includes('text/html') || pathname.endsWith('/') || pathname.endsWith('.html')) {
                newHeaders.set('Cache-Control', 'public, max-age=3600, must-revalidate');
                newHeaders.append('Vary', 'Accept');
                modified = true;
            }

            if (modified) {
                return new Response(response.body, {
                    status: response.status,
                    statusText: response.statusText,
                    headers: newHeaders,
                });
            }
        }

        return response;
    },
};

/**
 * Checks whether the request Accept header prefers text/markdown over text/html.
 */
function prefersMarkdown(acceptHeader: string | null): boolean {
    if (!acceptHeader) return false;
    const lower = acceptHeader.toLowerCase();
    if (!lower.includes('text/markdown')) return false;

    // Parse q-values if both text/markdown and text/html are present
    let mdQ = 1;
    let htmlQ = 0;
    let hasHtml = false;

    for (const part of lower.split(',')) {
        const [mediaRaw, ...params] = part.trim().split(';');
        const media = mediaRaw.trim();
        let q = 1;
        for (const param of params) {
            const match = param.trim().match(/^q=([0-9.]+)$/);
            if (match) q = parseFloat(match[1]);
        }
        if (media === 'text/markdown') mdQ = q;
        if (media === 'text/html') {
            hasHtml = true;
            htmlQ = q;
        }
    }

    return mdQ > 0 && (!hasHtml || mdQ >= htmlQ);
}

/**
 * Maps conventional .md paths (e.g. /blog/2026/post.md, /blog/2026/post/index.md,
 * /traces/2025/tokyo-04.md, /about.md) to their /raw/ markdown asset path.
 */
function resolveMarkdownAssetPath(pathname: string): string | null {
    if (pathname.startsWith('/raw/')) return null;

    let cleanPath = pathname;
    if (cleanPath.endsWith('/index.md')) {
        cleanPath = cleanPath.slice(0, -'/index.md'.length) + '.md';
    }

    if (!cleanPath.endsWith('.md')) return null;

    if (cleanPath.startsWith('/blog/') && cleanPath.length > '/blog/.md'.length) {
        return `/raw${cleanPath}`;
    }
    if (cleanPath.startsWith('/traces/') && cleanPath.length > '/traces/.md'.length) {
        return `/raw${cleanPath}`;
    }
    if (cleanPath.startsWith('/projects/') && cleanPath.length > '/projects/.md'.length) {
        return `/raw${cleanPath}`;
    }

    // Top-level page such as /about.md -> /raw/pages/about.md
    const trimmed = cleanPath.slice(1);
    if (!trimmed.includes('/') && trimmed.length > '.md'.length) {
        return `/raw/pages/${trimmed}`;
    }

    return null;
}

/**
 * Maps canonical HTML article/page URLs to their /raw/ markdown asset path for content negotiation.
 */
function resolveContentNegotiationPath(pathname: string): string | null {
    const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
    if (normalized === '/' || normalized.includes('.')) return null;

    if (normalized.startsWith('/blog/') && normalized.length > '/blog/'.length) {
        return `/raw${normalized}.md`;
    }
    if (normalized.startsWith('/traces/') && normalized.length > '/traces/'.length) {
        return `/raw${normalized}.md`;
    }

    // Top-level page such as /about -> /raw/pages/about.md
    const segments = normalized.slice(1).split('/');
    if (segments.length === 1 && segments[0]) {
        return `/raw/pages/${segments[0]}.md`;
    }

    return null;
}

async function fetchMarkdownAsset(
    request: Request,
    env: Env,
    assetPath: string,
    includeVary: boolean,
): Promise<Response | null> {
    const assetUrl = new URL(assetPath, request.url);
    const assetReq = new Request(assetUrl.toString(), { method: request.method });
    const assetRes = await env.ASSETS.fetch(assetReq);
    if (!assetRes.ok) return null;

    const headers = new Headers(assetRes.headers);
    headers.set('Content-Type', 'text/markdown; charset=utf-8');
    headers.set('Cache-Control', 'public, max-age=3600, must-revalidate');
    if (includeVary) {
        headers.set('Vary', 'Accept');
    }

    return new Response(request.method === 'HEAD' ? null : assetRes.body, {
        status: 200,
        headers,
    });
}

function handleCors(): Response {
    return new Response(null, {
        headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
        },
    });
}

function corsHeaders() {
    return {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': 'application/json',
    };
}

async function handleMcpRequest(url: URL, request: Request, env: Env): Promise<Response> {
    const path = url.pathname;
    const { routes, server, ai, search } = MCP_CONFIG;

    // Input validation constants
    const MAX_QUERY_LENGTH = 500;
    const MIN_TOP_K = 1;
    const MAX_TOP_K = 50;

    // 1. 处理 GET 请求 (SSE 握手与元数据)
    if (request.method === 'GET') {
        if (path === routes.version) {
            return new Response(JSON.stringify({ version: server.version }), { headers: corsHeaders() });
        }

        if (path === routes.profile || path === '/mcp/profile' || path === '/mcp/elsewhere') {
            return new Response(
                JSON.stringify(
                    {
                        title: SITE_CONFIG.title,
                        description: SITE_CONFIG.description,
                        author: SITE_CONFIG.author,
                        authorPhonetic: SITE_CONFIG.authorPhonetic,
                        signature: SITE_CONFIG.signature,
                        site: SITE_CONFIG.site,
                        elsewhere: SITE_CONFIG.elsewhere,
                    },
                    null,
                    2,
                ),
                { headers: corsHeaders() },
            );
        }

        if (path === routes.listDocs) {
            const res = await env.ASSETS.fetch(new Request(new URL(routes.indexJson, request.url)));
            if (!res.ok)
                return new Response(JSON.stringify({ error: 'Index Error' }), { status: 500, headers: corsHeaders() });
            return new Response(await res.text(), { headers: corsHeaders() });
        }

        if (path === routes.base) {
            const { readable, writable } = new TransformStream();
            const writer = writable.getWriter();
            const encoder = new TextEncoder();

            const endpoint = new URL(routes.message, request.url).toString();
            writer.write(encoder.encode(`event: endpoint\ndata: ${endpoint}\n\n`));

            return new Response(readable, {
                headers: {
                    'Content-Type': 'text/event-stream',
                    'Cache-Control': 'no-cache',
                    Connection: 'keep-alive',
                    'Access-Control-Allow-Origin': '*',
                },
            });
        }
    }

    // 2. 处理 POST 请求 (JSON-RPC 与遗留 API)
    if (request.method === 'POST') {
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const body = (await request.json()) as any;

            // 处理 batch 请求中全为 Notifications 或 Responses 的场景 (MCP 传输层规范)
            if (Array.isArray(body)) {
                const isNotificationOrResponse = (msg: any) =>
                    msg &&
                    typeof msg === 'object' &&
                    (!msg.id ||
                        msg.method?.startsWith('notifications/') ||
                        (!msg.method && (msg.result !== undefined || msg.error !== undefined)));
                if (body.length > 0 && body.every(isNotificationOrResponse)) {
                    return new Response(null, { status: 202, headers: corsHeaders() });
                }
            }

            const { method, params, id, jsonrpc } = body || {};

            if (method || jsonrpc === '2.0') {
                if (method === 'initialize') {
                    return mcpResponse(id, {
                        protocolVersion: server.protocolVersion,
                        capabilities: { tools: {}, resources: {} },
                        serverInfo: { name: server.name, version: server.version },
                    });
                }

                // MCP Streamable HTTP 规范：当 Server 收到仅包含 Notifications 或 Responses 的 payload 时，必须返回 202 Accepted（且无 body）
                if (
                    !id ||
                    method?.startsWith('notifications/') ||
                    (!method && (body.result !== undefined || body.error !== undefined))
                ) {
                    return new Response(null, { status: 202, headers: corsHeaders() });
                }

                if (method === 'resources/list') {
                    return mcpResponse(id, {
                        resources: [
                            {
                                uri: 'site://profile',
                                name: 'Site & Author Profile',
                                description:
                                    'Basic site metadata, author bio, phonetic pronunciation, and digital garden overview.',
                                mimeType: 'application/json',
                            },
                            {
                                uri: 'site://elsewhere',
                                name: 'Elsewhere (Social & External Channels)',
                                description:
                                    "Author's public social platforms, handles, and communication channels (X, GitHub, Instagram, Email).",
                                mimeType: 'application/json',
                            },
                        ],
                    });
                }

                if (method === 'resources/read') {
                    const { uri } = params || {};
                    if (uri === 'site://elsewhere') {
                        return mcpResponse(id, {
                            contents: [
                                {
                                    uri: 'site://elsewhere',
                                    mimeType: 'application/json',
                                    text: JSON.stringify(
                                        {
                                            author: SITE_CONFIG.author,
                                            elsewhere: SITE_CONFIG.elsewhere,
                                        },
                                        null,
                                        2,
                                    ),
                                },
                            ],
                        });
                    }
                    if (uri === 'site://profile') {
                        return mcpResponse(id, {
                            contents: [
                                {
                                    uri: 'site://profile',
                                    mimeType: 'application/json',
                                    text: JSON.stringify(
                                        {
                                            title: SITE_CONFIG.title,
                                            description: SITE_CONFIG.description,
                                            author: SITE_CONFIG.author,
                                            authorPhonetic: SITE_CONFIG.authorPhonetic,
                                            signature: SITE_CONFIG.signature,
                                            site: SITE_CONFIG.site,
                                            elsewhere: SITE_CONFIG.elsewhere,
                                        },
                                        null,
                                        2,
                                    ),
                                },
                            ],
                        });
                    }
                    return mcpError(id, -32602, `Resource not found: ${uri}`);
                }

                if (method === 'tools/list') {
                    return mcpResponse(id, {
                        tools: [
                            {
                                name: 'search',
                                description: 'Semantically search the blog, projects, traces, and pages.',
                                inputSchema: {
                                    type: 'object',
                                    properties: {
                                        query: {
                                            type: 'string',
                                            description: 'Search query or natural language question.',
                                        },
                                        top_k: {
                                            type: 'number',
                                            default: search.defaultTopK,
                                            description: 'Maximum number of results to return.',
                                        },
                                        namespace: {
                                            type: 'string',
                                            description:
                                                "Filter by content namespace (e.g. 'all', 'blog', 'projects', 'traces', 'pages')",
                                            enum: ['all', 'blog', 'projects', 'traces', 'pages'],
                                            default: 'all',
                                        },
                                    },
                                    required: ['query'],
                                },
                            },
                            {
                                name: 'get_context',
                                description: 'Retrieve original markdown content for specific chunks.',
                                inputSchema: {
                                    type: 'object',
                                    properties: { chunk_ids: { type: 'array', items: { type: 'string' } } },
                                    required: ['chunk_ids'],
                                },
                            },
                        ],
                    });
                }

                if (method === 'tools/call') {
                    const { name, arguments: args } = params || {};
                    if (name === 'search' && args?.query) {
                        // Input validation
                        const query = String(args.query).slice(0, MAX_QUERY_LENGTH);
                        const topK = Math.max(MIN_TOP_K, Math.min(MAX_TOP_K, Number(args.top_k) || search.defaultTopK));

                        const aiResp = await runAiWithRetry(env, ai.cloudflareModel, { text: query });
                        if (!aiResp?.data) {
                            return mcpResponse(id, {
                                content: [
                                    {
                                        type: 'text',
                                        text: JSON.stringify({
                                            results: [],
                                            error: aiResp?.error || 'Embedding failed',
                                        }),
                                    },
                                ],
                            });
                        }

                        const vector = Array.isArray(aiResp.data[0]) ? aiResp.data[0] : aiResp.data;
                        if (!Array.isArray(vector)) {
                            return mcpResponse(id, {
                                content: [
                                    {
                                        type: 'text',
                                        text: JSON.stringify({ results: [], error: 'Invalid vector format' }),
                                    },
                                ],
                            });
                        }

                        const requestedNamespace = args.namespace && args.namespace !== 'all' ? args.namespace : null;
                        const fetchTopK = requestedNamespace ? Math.max(topK * 3, 15) : topK;

                        const m = await env.VECTORIZE.query(vector, { topK: fetchTopK, returnMetadata: true });
                        let matches = m.matches || [];
                        if (requestedNamespace) {
                            matches = matches.filter((x: any) => x.metadata?.namespace === requestedNamespace);
                        }

                        const results = matches.slice(0, topK).map((x: any) => ({
                            chunk_id: x.id,
                            score: x.score,
                            metadata: x.metadata || {},
                        }));
                        return mcpResponse(id, { content: [{ type: 'text', text: JSON.stringify({ results }) }] });
                    }
                    if (name === 'get_context' && args?.chunk_ids) {
                        const chunksPath = (routes as any).chunksJson || '/mcp/chunks.json';
                        const res = await env.ASSETS.fetch(new Request(new URL(chunksPath, request.url)));
                        if (!res.ok)
                            return mcpResponse(id, {
                                content: [{ type: 'text', text: JSON.stringify({ error: 'Chunks Error' }) }],
                            });
                        const allChunks = (await res.json()) as any[];
                        const context = allChunks
                            .filter((c) => args.chunk_ids.includes(c.id))
                            .map((c) => ({ chunk_id: c.id, text: c.text, url: c.url, canonical_url: c.canonical_url }));
                        return mcpResponse(id, { content: [{ type: 'text', text: JSON.stringify({ context }) }] });
                    }
                }

                return mcpResponse(id, {});
            }

            // 处理遗留自定义 POST API
            if (path === routes.search && body.query) {
                const query = String(body.query).slice(0, MAX_QUERY_LENGTH);
                const topK = Math.max(MIN_TOP_K, Math.min(MAX_TOP_K, Number(body.top_k) || search.defaultTopK));

                const aiResp = await runAiWithRetry(env, ai.cloudflareModel, { text: query });
                if (!aiResp?.data) {
                    return new Response(JSON.stringify({ results: [], error: aiResp?.error || 'Embedding failed' }), {
                        headers: corsHeaders(),
                    });
                }

                const vector = Array.isArray(aiResp.data[0]) ? aiResp.data[0] : aiResp.data;
                if (!Array.isArray(vector)) {
                    return new Response(JSON.stringify({ results: [], error: 'Invalid vector format' }), {
                        headers: corsHeaders(),
                    });
                }

                const m = await env.VECTORIZE.query(vector, { topK, returnMetadata: true });
                const results = (m.matches || []).map((x: any) => ({
                    chunk_id: x.id,
                    score: x.score,
                    metadata: x.metadata || {},
                }));
                return new Response(JSON.stringify({ results }), { headers: corsHeaders() });
            }

            if (path === routes.context && body.chunk_ids) {
                const chunksPath = (routes as any).chunksJson || '/mcp/chunks.json';
                const res = await env.ASSETS.fetch(new Request(new URL(chunksPath, request.url)));
                if (!res.ok)
                    return new Response(JSON.stringify({ error: 'Chunks Error' }), {
                        status: 500,
                        headers: corsHeaders(),
                    });
                const allChunks = (await res.json()) as any[];
                const context = allChunks
                    .filter((c) => body.chunk_ids.includes(c.id))
                    .map((c) => ({ chunk_id: c.id, text: c.text, url: c.url, canonical_url: c.canonical_url }));
                return new Response(JSON.stringify({ context }), { headers: corsHeaders() });
            }

            return new Response(JSON.stringify({ error: 'Method not found or invalid body', path, method }), {
                status: 404,
                headers: corsHeaders(),
            });
        } catch (_e: unknown) {
            return new Response(JSON.stringify({ error: 'Invalid request' }), { status: 400, headers: corsHeaders() });
        }
    }

    return new Response('Not Found', { status: 404, headers: corsHeaders() });
}

function mcpResponse(id: any, result: any) {
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
        headers: corsHeaders(),
    });
}

function mcpError(id: any, code: number, message: string) {
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }), {
        headers: corsHeaders(),
    });
}

/**
 * Run Workers AI with a simple retry mechanism to handle capacity errors
 */
async function runAiWithRetry(env: Env, model: string, input: any, retries = 2): Promise<any> {
    let lastError: any = null;
    for (let i = 0; i <= retries; i++) {
        try {
            const resp = await env.AI.run(model, input);
            if (resp && (resp.data || Array.isArray(resp))) return resp;
            throw new Error(JSON.stringify(resp));
        } catch (e: any) {
            lastError = e;
            // If it's a capacity error, wait a bit and retry
            if (e.message?.includes('capacity') || e.message?.includes('429')) {
                await new Promise((resolve) => setTimeout(resolve, 500 * (i + 1)));
                continue;
            }
            break;
        }
    }
    return { error: lastError?.message || 'AI service unavailable' };
}
