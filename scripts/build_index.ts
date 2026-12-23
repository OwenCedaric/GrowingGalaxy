import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import matter from 'gray-matter';
import { pipeline, env } from '@huggingface/transformers';
import { MCP_CONFIG } from '../mcp.config';
import { getCanonicalUrl } from '../src/utils/mcp-meta';

// 注入环境约束
env.localModelPath = MCP_CONFIG.ai.localModelPath;
env.allowRemoteModels = true;

const { size: CHUNK_SIZE } = MCP_CONFIG.chunking;
const { localModel, dtype, pooling, normalize, dimensions } = MCP_CONFIG.ai;

export const INDEX_STATE_VERSION = 2;
const MAX_METADATA_TEXT_BYTES = 8192;

export function hashText(text: string): string {
    return crypto.createHash('sha256').update(text).digest('hex');
}

/**
 * Computes a versioned content + embedding configuration fingerprint so model/chunking
 * updates or state schema migrations trigger clean re-embedding across all active documents.
 */
export function computeDocFingerprint(
    rawContent: string,
    options: {
        localModel?: string;
        pooling?: string;
        normalize?: boolean;
        chunkSize?: number;
    } = {},
): string {
    return hashText(
        JSON.stringify({
            v: INDEX_STATE_VERSION,
            model: options.localModel ?? localModel,
            pooling: options.pooling ?? pooling,
            normalize: options.normalize ?? normalize,
            chunkSize: options.chunkSize ?? CHUNK_SIZE,
            rawContent,
        }),
    );
}

async function walkDir(dir: string, fileList: string[] = []) {
    try {
        const files = await fs.readdir(dir);
        for (const file of files) {
            const filePath = path.join(dir, file);
            const stat = await fs.stat(filePath);
            if (stat.isDirectory()) {
                await walkDir(filePath, fileList);
            } else if (filePath.endsWith('.md') || filePath.endsWith('.mdx')) {
                fileList.push(filePath);
            }
        }
    } catch {
        // Directory may not exist yet
    }
    return fileList;
}

function splitSectionsOutsideFences(text: string): { header: string; body: string }[] {
    const lines = text.split('\n');
    const sections: { header: string; body: string }[] = [];
    let currentHeader = 'Intro';
    let buffer: string[] = [];
    let openFenceChar = '';
    let openFenceLen = 0;

    for (const line of lines) {
        if (!openFenceChar) {
            const fenceOpen = line.match(/^[ \t]*(`{3,}|~{3,})/);
            if (fenceOpen) {
                openFenceChar = fenceOpen[1][0];
                openFenceLen = fenceOpen[1].length;
                buffer.push(line);
                continue;
            }
            const hMatch = line.match(/^#{1,3}\s+(.+)$/);
            if (hMatch) {
                if (buffer.some((l) => l.trim().length > 0)) {
                    sections.push({ header: currentHeader, body: buffer.join('\n') });
                }
                currentHeader = hMatch[1].trim();
                buffer = [line];
                continue;
            }
            buffer.push(line);
        } else {
            buffer.push(line);
            const fenceClose = line.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
            if (fenceClose && fenceClose[1][0] === openFenceChar && fenceClose[1].length >= openFenceLen) {
                openFenceChar = '';
                openFenceLen = 0;
            }
        }
    }

    if (buffer.some((l) => l.trim().length > 0)) {
        sections.push({ header: currentHeader, body: buffer.join('\n') });
    }
    return sections;
}

function splitLongSpan(text: string, maxChars: number): string[] {
    const pieces: string[] = [];
    let remaining = text.trim();
    while (remaining.length > maxChars) {
        let cut = remaining.lastIndexOf(' ', maxChars);
        if (cut < Math.floor(maxChars * 0.4)) {
            cut = maxChars;
        }
        pieces.push(remaining.slice(0, cut).trim());
        remaining = remaining.slice(cut).trim();
    }
    if (remaining) pieces.push(remaining);
    return pieces;
}

function truncateToUtf8Bytes(text: string, maxBytes: number): string {
    if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= maxBytes) lo = mid;
        else hi = mid - 1;
    }
    return text.slice(0, lo);
}

export function structuralChunkText(text: string, title: string, targetSize: number) {
    const chunks: string[] = [];
    const safeTarget = Math.max(1, targetSize);
    const sections = splitSectionsOutsideFences(text);

    for (const section of sections) {
        const prefix = `Context: [${title}] > [${section.header}]\n\n`;
        const bodyBudget = Math.max(20, safeTarget);
        const paragraphs = section.body.split(/\n{2,}/);
        let currentChunkText = '';

        const commit = (content: string) => {
            const trimmed = content.trim();
            if (!trimmed) return;
            chunks.push(truncateToUtf8Bytes(prefix + trimmed, MAX_METADATA_TEXT_BYTES));
        };

        for (const paragraph of paragraphs) {
            const cleanPara = paragraph.trim();
            if (!cleanPara) continue;

            if (currentChunkText.length + cleanPara.length > bodyBudget && currentChunkText.length > 0) {
                commit(currentChunkText);
                currentChunkText = '';
            }

            if (cleanPara.length > bodyBudget) {
                if (currentChunkText.length > 0) {
                    commit(currentChunkText);
                    currentChunkText = '';
                }

                const sentences = cleanPara.split(/([。！？.!?])\s*/);
                let sentenceBuffer = '';

                for (let i = 0; i < sentences.length; i += 2) {
                    const sentence = (sentences[i] + (sentences[i + 1] || '')).trim();
                    if (!sentence) continue;
                    if (sentence.length > bodyBudget) {
                        if (sentenceBuffer) {
                            commit(sentenceBuffer);
                            sentenceBuffer = '';
                        }
                        for (const sub of splitLongSpan(sentence, bodyBudget)) {
                            commit(sub);
                        }
                        continue;
                    }
                    if (sentenceBuffer.length + sentence.length + 1 > bodyBudget && sentenceBuffer.length > 0) {
                        commit(sentenceBuffer);
                        sentenceBuffer = '';
                    }
                    sentenceBuffer += (sentenceBuffer ? ' ' : '') + sentence;
                }
                if (sentenceBuffer) currentChunkText = sentenceBuffer;
            } else {
                currentChunkText += (currentChunkText ? '\n\n' : '') + cleanPara;
            }
        }

        if (currentChunkText) {
            commit(currentChunkText);
        }
    }

    return chunks;
}

interface ManifestEntry {
    hash: string;
    chunk_ids: string[];
}

export interface SearchIndexInput {
    dirPath: string;
    namespace: string;
}

export type EmbeddingExtractor = (
    texts: string[],
    options: { pooling: string; normalize: boolean },
) => Promise<{ data: Float32Array | number[] }>;

export interface BuildIndexOptions {
    rootDir?: string;
    buildConfig?: {
        inputs: { blogDir: string; pagesDir: string };
        outputs: typeof MCP_CONFIG.build.outputs;
        namespaces: { blog: string; pages: string };
    };
    createExtractor?: () => Promise<EmbeddingExtractor>;
}

/**
 * Returns only the AI-searchable input directories (blog posts and pages/about).
 */
export function getSearchIndexInputs(
    buildConfig: {
        inputs: { blogDir?: string; pagesDir?: string };
        namespaces: { blog?: string; pages?: string };
    } = MCP_CONFIG.build,
): SearchIndexInput[] {
    const candidateConfigs = [
        { dirPath: buildConfig.inputs.blogDir, namespace: buildConfig.namespaces.blog },
        { dirPath: buildConfig.inputs.pagesDir, namespace: buildConfig.namespaces.pages },
    ];

    return candidateConfigs.filter((item): item is SearchIndexInput => Boolean(item.dirPath && item.namespace));
}

/**
 * Builds the static MCP document/chunk indexes and incremental Vectorize delta payloads.
 */
export async function buildIndex(options: BuildIndexOptions = {}) {
    const rootDir = options.rootDir ?? process.cwd();
    const buildConfig = options.buildConfig ?? MCP_CONFIG.build;
    const { inputs: activeInputs, outputs: activeOutputs, namespaces: activeNamespaces } = buildConfig;

    console.log(`Building index from distribution output (${activeInputs.blogDir})...`);

    const stateDir = path.join(rootDir, 'state');
    const manifestPath = path.join(stateDir, 'manifest.json');
    let manifest: Record<string, ManifestEntry> = {};

    try {
        await fs.access(stateDir);
        const data = await fs.readFile(manifestPath, 'utf-8');
        manifest = JSON.parse(data);
        console.log(`Loaded state manifest with ${Object.keys(manifest).length} entries.`);
    } catch {
        console.log('No state manifest found, initializing empty state.');
        await fs.mkdir(stateDir, { recursive: true });
    }

    const inputConfigs = getSearchIndexInputs(buildConfig).map(({ dirPath, namespace }) => ({
        dir: path.resolve(rootDir, dirPath),
        namespace,
    }));

    const fileEntries: { file: string; namespace: string; baseDir: string }[] = [];
    for (const { dir, namespace } of inputConfigs) {
        try {
            await fs.access(dir);
            const files = await walkDir(dir);
            for (const file of files) {
                fileEntries.push({ file, namespace, baseDir: dir });
            }
        } catch {
            console.warn(`[Warn] Input directory not found: ${dir}`);
        }
    }

    console.log(`Found ${fileEntries.length} markdown files across collections.`);

    const mcpDir = path.resolve(rootDir, activeOutputs.mcpDir);
    await fs.mkdir(mcpDir, { recursive: true });

    let extractor: EmbeddingExtractor | null = null;
    const getExtractor = async () => {
        if (!extractor) {
            if (options.createExtractor) {
                extractor = await options.createExtractor();
            } else {
                console.log(`Loading embedding model (${localModel} to match Cloudflare Workers AI)...`);
                extractor = (await pipeline('feature-extraction', localModel, {
                    dtype: dtype as any,
                })) as unknown as EmbeddingExtractor;
            }
        }
        return extractor;
    };

    const newManifest: Record<string, ManifestEntry> = {};
    const idsToDelete: string[] = [];

    const allChunksOut = [];
    const indexJson = [];
    const vectorsNdjson = [];
    let newVectorChunksCount = 0;

    for (const { file, namespace, baseDir } of fileEntries) {
        const rawContent = await fs.readFile(file, 'utf-8');
        const parsed = matter(rawContent);

        const filename = path
            .relative(baseDir, file)
            .replace(/\.(md|mdx)$/, '')
            .split(path.sep)
            .join('/');

        let { id } = parsed.data;
        if (!id) id = filename;
        const manifestKey = `${namespace}:${id}`;

        const { ai } = parsed.data;
        if (ai?.searchable === false) continue;

        const effectiveChunkSize = parsed.data.ai?.chunk_size || CHUNK_SIZE;
        const currentHash = computeDocFingerprint(rawContent, {
            localModel,
            pooling,
            normalize,
            chunkSize: effectiveChunkSize,
        });
        const url = `/raw/${namespace}/${filename}.md`;
        const canonicalHref =
            typeof parsed.data.canonical_url === 'string' && parsed.data.canonical_url.trim().length > 0
                ? parsed.data.canonical_url.trim()
                : namespace === activeNamespaces.blog
                  ? getCanonicalUrl('blog', filename)
                  : getCanonicalUrl('pages', filename);
        const fullCanonical = new URL(canonicalHref);
        const canonical_url = `${fullCanonical.pathname}${fullCanonical.hash}`;

        indexJson.push({
            id,
            title: parsed.data.title || path.basename(filename),
            url,
            canonical_url,
            namespace,
        });

        const contentToChunk = parsed.content || '';
        const textChunks = structuralChunkText(contentToChunk, parsed.data.title || filename, effectiveChunkSize);
        const chunkIds: string[] = [];

        for (let i = 0; i < textChunks.length; i++) {
            const chunkId = `${id}-chunk-${i}`;
            const text = textChunks[i];
            chunkIds.push(chunkId);
            allChunksOut.push({ id: chunkId, doc_id: id, text, tokens: text.length, url, canonical_url, namespace });
        }

        const existingEntry = manifest[manifestKey] || manifest[id];
        if (existingEntry && existingEntry.hash === currentHash) {
            newManifest[manifestKey] = existingEntry;
            continue;
        }

        if (textChunks.length > 0) {
            const modelExtractor = await getExtractor();
            const batchOutput = await modelExtractor(textChunks, { pooling, normalize });
            const rawData = batchOutput.data as Float32Array | number[];
            const stride = rawData.length / textChunks.length;

            for (let i = 0; i < textChunks.length; i++) {
                const chunkId = chunkIds[i];
                const text = textChunks[i];
                const vector = Array.from(rawData.slice(i * stride, (i + 1) * stride));
                vectorsNdjson.push(
                    JSON.stringify({
                        id: chunkId,
                        values: vector,
                        metadata: { doc_id: id, url, canonical_url, namespace, text },
                    }),
                );
                newVectorChunksCount++;
            }
        }

        newManifest[manifestKey] = { hash: currentHash, chunk_ids: chunkIds };
        console.log(`Processed ${file} -> ${textChunks.length} chunks`);
    }

    const retainedChunkIds = new Set<string>();
    for (const entry of Object.values(newManifest)) {
        for (const chunkId of entry.chunk_ids) {
            retainedChunkIds.add(chunkId);
        }
    }
    const deletionSet = new Set<string>();
    for (const oldData of Object.values(manifest)) {
        for (const chunkId of oldData.chunk_ids) {
            if (!retainedChunkIds.has(chunkId)) {
                deletionSet.add(chunkId);
            }
        }
    }
    idsToDelete.push(...deletionSet);

    const writeAsset = async (filename: string, content: string) => {
        await fs.writeFile(path.join(mcpDir, filename), content);
        const distMcpDir = path.join(rootDir, 'dist', 'mcp');
        try {
            await fs.mkdir(distMcpDir, { recursive: true });
            await fs.writeFile(path.join(distMcpDir, filename), content);
            console.log(`Synced ${filename} to dist/mcp`);
        } catch {}
    };

    const uniqueChunks = Array.from(new Map(allChunksOut.map((c) => [c.id, c])).values());

    await writeAsset(activeOutputs.indexFile, JSON.stringify(indexJson, null, 2));
    await writeAsset(activeOutputs.chunksFile, JSON.stringify(uniqueChunks, null, 2));

    if (vectorsNdjson.length > 0) {
        await fs.writeFile(path.join(rootDir, activeOutputs.vectorsFile), vectorsNdjson.join('\n'));
    } else {
        console.log('No vectors to update in this build run.');
        await fs.rm(path.join(rootDir, activeOutputs.vectorsFile)).catch(() => {});
    }

    await fs.writeFile(manifestPath, JSON.stringify(newManifest, null, 2));
    await fs.writeFile(path.join(rootDir, 'deletions.json'), JSON.stringify(idsToDelete));

    console.log(`\n✨ MCP Index Build Complete`);
    console.log(`--------------------------------`);
    console.log(`- New Chunks: ${newVectorChunksCount}`);
    console.log(`- Deleted Chunks: ${idsToDelete.length}`);
    console.log(`- Dimensions: ${dimensions}`);
    console.log(`- Assets generated in: ${activeOutputs.mcpDir} and dist/mcp`);
    console.log(`--------------------------------\n`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
    buildIndex().catch(console.error);
}
