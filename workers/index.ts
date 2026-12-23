/// <reference types="@cloudflare/workers-types" />
import { MCP_CONFIG } from '../mcp.config';
import { SITE_CONFIG } from '../src/config';
import { evaluateCrawlerRequest, resolveCrawlerConfig } from '../src/utils/crawler-policy';

export interface AiBinding {
    run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface Env {
    VECTORIZE: VectorizeIndex;
    AI: AiBinding;
    ASSETS: Fetcher;
}

interface VectorMatchItem {
    id: string;
    score: number;
    metadata?: Record<string, unknown>;
}

interface AiEmbeddingResult {
    data?: number[] | number[][];
    error?: string;
}

type JsonRpcId = string | number | null;

interface JsonRpcParams {
    uri?: string;
    name?: string;
    arguments?: {
        query?: unknown;
        top_k?: unknown;
        namespace?: unknown;
        chunk_ids?: unknown;
    };
}

interface JsonRpcMessage {
    jsonrpc?: string;
    id?: JsonRpcId;
    method?: string;
    params?: JsonRpcParams;
    result?: unknown;
    error?: unknown;
    query?: unknown;
    top_k?: unknown;
    chunk_ids?: unknown;
}

interface ChunkRecord {
    id: string;
    doc_id?: string;
    text: string;
    url: string;
    canonical_url: string;
}

const chunksIndexCache = new Map<string, { list: ChunkRecord[]; byId: Map<string, ChunkRecord> }>();

export default {
    async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
        const url = new URL(request.url);

        const crawlerPolicy = resolveCrawlerConfig(SITE_CONFIG);
        const blockedResponse = evaluateCrawlerRequest(request, url, crawlerPolicy);
        if (blockedResponse) {
            return blockedResponse;
        }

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
 * Checks whether the request Accept header prefers text/markdown over text/html per RFC 9110 q-values.
 */
export function prefersMarkdown(acceptHeader: string | null): boolean {
    if (!acceptHeader) return false;
    const lower = acceptHeader.toLowerCase();
    if (!lower.includes('text/markdown')) return false;

    let mdQ: number | null = null;
    let htmlQ: number | null = null;
    let textStarQ: number | null = null;
    let starQ: number | null = null;

    for (const part of lower.split(',')) {
        const [mediaRaw, ...params] = part.trim().split(';');
        const media = mediaRaw.trim();
        let q = 1;
        let validQ = true;
        for (const param of params) {
            const trimmed = param.trim();
            if (trimmed.startsWith('q=')) {
                const match = trimmed.match(/^q=(0(?:\.[0-9]{1,3})?|1(?:\.0{1,3})?)$/);
                if (match) {
                    q = parseFloat(match[1]);
                } else {
                    validQ = false;
                }
            }
        }
        if (!validQ) continue;

        if (media === 'text/markdown') mdQ = q;
        else if (media === 'text/html') htmlQ = q;
        else if (media === 'text/*') textStarQ = q;
        else if (media === '*/*') starQ = q;
    }

    if (mdQ === null || mdQ <= 0) return false;
    const effectiveHtmlQ = htmlQ ?? textStarQ ?? starQ;
    return effectiveHtmlQ === null || mdQ >= effectiveHtmlQ;
}

/**
 * Maps conventional .md paths (e.g. /blog/2026/post.md, /blog/2026/post/index.md,
 * /traces/2025/tokyo-04.md, /about.md) to their /raw/ markdown asset path.
 */
export function resolveMarkdownAssetPath(pathname: string): string | null {
    if (pathname.startsWith('/raw/')) return null;

    let cleanPath = pathname;
    if (cleanPath.endsWith('/index.md')) {
        cleanPath = cleanPath.slice(0, -'/index.md'.length) + '.md';
    }

    if (!cleanPath.endsWith('.md')) return null;

    for (const prefix of ['/blog/', '/traces/', '/projects/']) {
        if (cleanPath.startsWith(prefix) && cleanPath.length > prefix.length + '.md'.length) {
            return `/raw${cleanPath}`;
        }
    }

    // Top-level page such as /about.md -> /raw/pages/about.md
    const trimmed = cleanPath.slice(1);
    if (!trimmed.includes('/') && trimmed.length > '.md'.length) {
        return `/raw/pages/${trimmed}`;
    }

    return null;
}

const STATIC_EXT_REGEX = /\.(?:html?|xml|txt|json|css|js|mjs|woff2?|eot|ttf|otf|avif|webp|png|jpe?g|gif|svg|ico|pbf)$/i;

/**
 * Maps canonical HTML article/page URLs to their /raw/ markdown asset path for content negotiation.
 */
export function resolveContentNegotiationPath(pathname: string): string | null {
    const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
    if (normalized === '/' || normalized.startsWith('/raw/') || STATIC_EXT_REGEX.test(normalized)) {
        return null;
    }

    for (const prefix of ['/blog/', '/traces/', '/projects/']) {
        if (normalized.startsWith(prefix) && normalized.length > prefix.length) {
            return `/raw${normalized}.md`;
        }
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

function getProfilePayload() {
    return {
        title: SITE_CONFIG.title,
        description: SITE_CONFIG.description,
        author: SITE_CONFIG.author,
        authorPhonetic: SITE_CONFIG.authorPhonetic,
        signature: SITE_CONFIG.signature,
        site: SITE_CONFIG.site,
        elsewhere: SITE_CONFIG.elsewhere,
    };
}

const MAX_QUERY_LENGTH = 500;
const MIN_TOP_K = 1;
const MAX_TOP_K = 50;

export const ALLOWED_SEARCH_NAMESPACES = Object.values(MCP_CONFIG.build.namespaces) as readonly string[];
const ALLOWED_SEARCH_NAMESPACE_SET = new Set<string>(ALLOWED_SEARCH_NAMESPACES);

function resolveTopK(rawTopK: unknown, defaultTopK: number): number {
    if (rawTopK === undefined || rawTopK === null || rawTopK === '') return defaultTopK;
    const numeric = Number(rawTopK);
    if (!Number.isFinite(numeric)) return defaultTopK;
    return Math.max(MIN_TOP_K, Math.min(MAX_TOP_K, Math.trunc(numeric)));
}

async function performVectorSearch(env: Env, rawQuery: unknown, rawTopK: unknown, namespace?: unknown) {
    const { ai, search } = MCP_CONFIG;
    const query = String(rawQuery).slice(0, MAX_QUERY_LENGTH);
    const topK = resolveTopK(rawTopK, search.defaultTopK);

    const requestedNamespace =
        typeof namespace === 'string' && namespace.trim() !== '' && namespace !== 'all' ? namespace.trim() : null;
    if (requestedNamespace && !ALLOWED_SEARCH_NAMESPACE_SET.has(requestedNamespace)) {
        return { results: [] };
    }

    const aiResp = await runAiWithRetry(env, ai.cloudflareModel, { text: query });
    if (!aiResp?.data) {
        return { results: [], error: aiResp?.error || 'Embedding failed' };
    }

    const rawVec = Array.isArray(aiResp.data[0]) ? aiResp.data[0] : aiResp.data;
    if (!Array.isArray(rawVec) || Array.isArray(rawVec[0])) {
        return { results: [], error: 'Invalid vector format' };
    }
    const vector = rawVec as number[];

    const fetchTopK = requestedNamespace ? Math.max(topK * 3, 15) : topK;

    const m = await env.VECTORIZE.query(vector, { topK: fetchTopK, returnMetadata: true });
    const matches: VectorMatchItem[] = ((m.matches || []) as VectorMatchItem[]).filter((x) => {
        const ns = typeof x.metadata?.namespace === 'string' ? x.metadata.namespace : '';
        if (!ALLOWED_SEARCH_NAMESPACE_SET.has(ns)) return false;
        if (requestedNamespace && ns !== requestedNamespace) return false;
        return true;
    });

    const results = matches.slice(0, topK).map((x) => ({
        chunk_id: x.id,
        score: x.score,
        metadata: x.metadata || {},
    }));
    return { results };
}

async function performContextLookup(request: Request, env: Env, chunkIds: unknown) {
    if (!Array.isArray(chunkIds)) {
        return { invalidParams: 'chunk_ids must be an array of strings' as const };
    }

    const chunksPath = MCP_CONFIG.routes.chunksJson || '/mcp/chunks.json';
    const cacheKey = new URL(chunksPath, request.url).toString();

    let indexed = chunksIndexCache.get(cacheKey);
    if (!indexed) {
        const res = await env.ASSETS.fetch(new Request(cacheKey));
        if (!res.ok) return { error: 'Chunks Error' as const };
        const list = (await res.json()) as ChunkRecord[];
        const byId = new Map<string, ChunkRecord>();
        for (const c of list) byId.set(c.id, c);
        indexed = { list, byId };
        chunksIndexCache.set(cacheKey, indexed);
    }

    const matched: ChunkRecord[] = [];
    for (const cid of chunkIds) {
        if (typeof cid !== 'string') continue;
        const hit = indexed.byId.get(cid);
        if (hit) matched.push(hit);
    }

    return {
        context: matched.map((c) => ({
            chunk_id: c.id,
            text: c.text,
            url: c.url,
            canonical_url: c.canonical_url,
        })),
    };
}

function isNotificationOrResponseMsg(msg: unknown): boolean {
    if (!msg || typeof msg !== 'object') return false;
    const candidate = msg as JsonRpcMessage;
    const hasId = Object.prototype.hasOwnProperty.call(candidate, 'id') && candidate.id !== undefined;
    return (
        !hasId ||
        Boolean(candidate.method?.startsWith('notifications/')) ||
        (!candidate.method && (candidate.result !== undefined || candidate.error !== undefined))
    );
}

async function processJsonRpcMessage(
    msg: unknown,
    request: Request,
    env: Env,
): Promise<Record<string, unknown> | null> {
    if (!msg || typeof msg !== 'object') {
        return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }

    const { server, search } = MCP_CONFIG;
    const { method, params, id } = msg as JsonRpcMessage;

    if (method === 'initialize') {
        return {
            jsonrpc: '2.0',
            id,
            result: {
                protocolVersion: server.protocolVersion,
                capabilities: { tools: {}, resources: {} },
                serverInfo: { name: server.name, version: server.version },
            },
        };
    }

    if (isNotificationOrResponseMsg(msg)) {
        return null;
    }

    if (method === 'resources/list') {
        return {
            jsonrpc: '2.0',
            id,
            result: {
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
            },
        };
    }

    if (method === 'resources/read') {
        const { uri } = params || {};
        if (uri === 'site://elsewhere') {
            return {
                jsonrpc: '2.0',
                id,
                result: {
                    contents: [
                        {
                            uri: 'site://elsewhere',
                            mimeType: 'application/json',
                            text: JSON.stringify(
                                { author: SITE_CONFIG.author, elsewhere: SITE_CONFIG.elsewhere },
                                null,
                                2,
                            ),
                        },
                    ],
                },
            };
        }
        if (uri === 'site://profile') {
            return {
                jsonrpc: '2.0',
                id,
                result: {
                    contents: [
                        {
                            uri: 'site://profile',
                            mimeType: 'application/json',
                            text: JSON.stringify(getProfilePayload(), null, 2),
                        },
                    ],
                },
            };
        }
        return { jsonrpc: '2.0', id, error: { code: -32602, message: `Resource not found: ${uri}` } };
    }

    if (method === 'tools/list') {
        return {
            jsonrpc: '2.0',
            id,
            result: {
                tools: [
                    {
                        name: 'search',
                        description: 'Semantically search blog posts and pages.',
                        inputSchema: {
                            type: 'object',
                            properties: {
                                query: { type: 'string', description: 'Search query or natural language question.' },
                                top_k: {
                                    type: 'number',
                                    default: search.defaultTopK,
                                    description: 'Maximum number of results to return.',
                                },
                                namespace: {
                                    type: 'string',
                                    description: `Filter by content namespace (${['all', ...ALLOWED_SEARCH_NAMESPACES].map((ns) => `'${ns}'`).join(', ')})`,
                                    enum: ['all', ...ALLOWED_SEARCH_NAMESPACES],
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
            },
        };
    }

    if (method === 'tools/call') {
        const { name, arguments: args } = params || {};
        if (name === 'search') {
            if (!args?.query || typeof args.query !== 'string') {
                return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params: query is required' } };
            }
            const payload = await performVectorSearch(env, args.query, args.top_k, args.namespace);
            return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } };
        }
        if (name === 'get_context') {
            const payload = await performContextLookup(request, env, args?.chunk_ids);
            if ('invalidParams' in payload) {
                return { jsonrpc: '2.0', id, error: { code: -32602, message: payload.invalidParams } };
            }
            return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } };
        }
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${name}` } };
    }

    return { jsonrpc: '2.0', id, result: {} };
}

export async function handleMcpRequest(url: URL, request: Request, env: Env): Promise<Response> {
    const path = url.pathname;
    const { routes, server } = MCP_CONFIG;

    // 1. 处理 GET 请求 (SSE 握手与元数据)
    if (request.method === 'GET') {
        if (path === routes.version) {
            return new Response(JSON.stringify({ version: server.version }), { headers: corsHeaders() });
        }

        if (path === routes.profile || path === '/mcp/profile' || path === '/mcp/elsewhere') {
            return new Response(JSON.stringify(getProfilePayload(), null, 2), { headers: corsHeaders() });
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
            const body = (await request.json()) as JsonRpcMessage | JsonRpcMessage[];

            if (Array.isArray(body)) {
                if (body.length === 0) {
                    return mcpError(null, -32600, 'Invalid Request: empty batch');
                }
                if (body.every(isNotificationOrResponseMsg)) {
                    return new Response(null, { status: 202, headers: corsHeaders() });
                }
                const responses = [];
                for (const item of body) {
                    const resObj = await processJsonRpcMessage(item, request, env);
                    if (resObj !== null) responses.push(resObj);
                }
                if (responses.length === 0) {
                    return new Response(null, { status: 202, headers: corsHeaders() });
                }
                return new Response(JSON.stringify(responses), { headers: corsHeaders() });
            }

            if (body && typeof body === 'object' && (body.method || body.jsonrpc === '2.0')) {
                const resObj = await processJsonRpcMessage(body, request, env);
                if (resObj === null) {
                    return new Response(null, { status: 202, headers: corsHeaders() });
                }
                return new Response(JSON.stringify(resObj), { headers: corsHeaders() });
            }

            // 处理遗留自定义 POST API
            if (path === routes.search && body?.query) {
                const payload = await performVectorSearch(
                    env,
                    body.query,
                    body.top_k,
                    (body as { namespace?: unknown }).namespace,
                );
                return new Response(JSON.stringify(payload), { headers: corsHeaders() });
            }

            if (path === routes.context && body?.chunk_ids) {
                const payload = await performContextLookup(request, env, body.chunk_ids);
                if ('invalidParams' in payload) {
                    return new Response(JSON.stringify({ error: payload.invalidParams }), {
                        status: 400,
                        headers: corsHeaders(),
                    });
                }
                if ('error' in payload) {
                    return new Response(JSON.stringify(payload), { status: 500, headers: corsHeaders() });
                }
                return new Response(JSON.stringify(payload), { headers: corsHeaders() });
            }

            return new Response(
                JSON.stringify({ error: 'Method not found or invalid body', path, method: body?.method }),
                {
                    status: 404,
                    headers: corsHeaders(),
                },
            );
        } catch {
            return new Response(JSON.stringify({ error: 'Invalid request' }), { status: 400, headers: corsHeaders() });
        }
    }

    return new Response('Not Found', { status: 404, headers: corsHeaders() });
}

function mcpError(id: JsonRpcId, code: number, message: string) {
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }), {
        headers: corsHeaders(),
    });
}

/**
 * Run Workers AI with a simple retry mechanism to handle capacity errors
 */
export async function runAiWithRetry(
    env: Env,
    model: string,
    input: Record<string, unknown>,
    retries = 2,
): Promise<AiEmbeddingResult> {
    let lastError: Error | null = null;
    for (let i = 0; i <= retries; i++) {
        try {
            const resp = (await env.AI.run(model, input)) as AiEmbeddingResult | number[];
            if (resp && (Array.isArray(resp) || resp.data)) {
                return Array.isArray(resp) ? { data: resp } : resp;
            }
            throw new Error(JSON.stringify(resp));
        } catch (e: unknown) {
            const err = e instanceof Error ? e : new Error(String(e));
            lastError = err;
            if (err.message.includes('capacity') || err.message.includes('429')) {
                await new Promise((resolve) => setTimeout(resolve, 500 * (i + 1)));
                continue;
            }
            break;
        }
    }
    return { error: lastError?.message || 'AI service unavailable' };
}
