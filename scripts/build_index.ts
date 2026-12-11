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
const { inputs, outputs, namespaces } = MCP_CONFIG.build;

const MAX_METADATA_TEXT_BYTES = 8192;

export function hashText(text: string): string {
    return crypto.createHash('sha256').update(text).digest('hex');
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

async function main() {
    console.log(`Building index from distribution output (${inputs.blogDir})...`);

    const stateDir = path.join(process.cwd(), 'state');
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

    const candidateConfigs = [
        { dirPath: inputs.blogDir, namespace: namespaces.blog },
        { dirPath: inputs.pagesDir, namespace: namespaces.pages },
        { dirPath: (inputs as any).projectsDir, namespace: (namespaces as any).projects },
        { dirPath: (inputs as any).tracesDir, namespace: (namespaces as any).traces },
    ];

    const inputConfigs = candidateConfigs
        .filter((item): item is { dirPath: string; namespace: string } => Boolean(item.dirPath && item.namespace))
        .map(({ dirPath, namespace }) => ({
            dir: path.join(process.cwd(), dirPath),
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

    const mcpDir = path.join(process.cwd(), outputs.mcpDir);
    await fs.mkdir(mcpDir, { recursive: true });

    let extractor: any = null;
    const getExtractor = async () => {
        if (!extractor) {
            console.log(`Loading embedding model (${localModel} to match Cloudflare Workers AI)...`);
            extractor = await pipeline('feature-extraction', localModel, { dtype: dtype as any });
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

        const currentHash = hashText(rawContent);
        const url = `/raw/${namespace}/${filename}.md`;
        const canonicalHref =
            typeof parsed.data.canonical_url === 'string' && parsed.data.canonical_url.trim().length > 0
                ? parsed.data.canonical_url.trim()
                : namespace === namespaces.blog
                  ? getCanonicalUrl('blog', filename)
                  : namespace === namespaces.traces
                    ? getCanonicalUrl('traces', filename)
                    : namespace === namespaces.projects
                      ? getCanonicalUrl('projects', filename)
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

        let contentToChunk = parsed.content || '';
        if (namespace === namespaces.traces) {
            const metaParts: string[] = [];
            if (parsed.data.site_name) metaParts.push(`Location: ${parsed.data.site_name}`);
            if (parsed.data.baseline?.coordinates) metaParts.push(`Coordinates: ${parsed.data.baseline.coordinates}`);
            if (parsed.data.baseline?.environment) metaParts.push(`Environment: ${parsed.data.baseline.environment}`);
            if (parsed.data.date) metaParts.push(`Date: ${parsed.data.date}`);
            if (parsed.data.tags?.length) metaParts.push(`Tags: ${parsed.data.tags.join(', ')}`);
            if (metaParts.length > 0) {
                contentToChunk = `[Trace Spatial Context: ${metaParts.join(' | ')}]\n\n` + contentToChunk;
            }
        } else if (namespace === namespaces.projects) {
            const metaParts: string[] = [];
            if (parsed.data.description) metaParts.push(`Description: ${parsed.data.description}`);
            if (parsed.data.github) metaParts.push(`GitHub: ${parsed.data.github}`);
            if (parsed.data.url) metaParts.push(`Demo URL: ${parsed.data.url}`);
            if (metaParts.length > 0) {
                contentToChunk = `[Project Context: ${metaParts.join(' | ')}]\n\n` + contentToChunk;
            }
        }

        const effectiveChunkSize = parsed.data.ai?.chunk_size || CHUNK_SIZE;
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

        if (existingEntry) {
            idsToDelete.push(...existingEntry.chunk_ids);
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

    const currentKeys = new Set(Object.keys(newManifest));
    for (const [oldKey, oldData] of Object.entries(manifest)) {
        if (!currentKeys.has(oldKey)) {
            idsToDelete.push(...oldData.chunk_ids);
        }
    }

    const writeAsset = async (filename: string, content: string) => {
        await fs.writeFile(path.join(mcpDir, filename), content);
        const distMcpDir = path.join(process.cwd(), 'dist', 'mcp');
        try {
            await fs.mkdir(distMcpDir, { recursive: true });
            await fs.writeFile(path.join(distMcpDir, filename), content);
            console.log(`Synced ${filename} to dist/mcp`);
        } catch {}
    };

    const uniqueChunks = Array.from(new Map(allChunksOut.map((c) => [c.id, c])).values());

    if (indexJson.length > 0) await writeAsset(outputs.indexFile, JSON.stringify(indexJson, null, 2));
    if (uniqueChunks.length > 0) await writeAsset(outputs.chunksFile, JSON.stringify(uniqueChunks, null, 2));

    if (vectorsNdjson.length > 0) {
        await fs.writeFile(path.join(process.cwd(), outputs.vectorsFile), vectorsNdjson.join('\n'));
    } else {
        console.log('No vectors to update in this build run.');
        await fs.rm(path.join(process.cwd(), outputs.vectorsFile)).catch(() => {});
    }

    await fs.writeFile(manifestPath, JSON.stringify(newManifest, null, 2));
    await fs.writeFile(path.join(process.cwd(), 'deletions.json'), JSON.stringify(idsToDelete));

    console.log(`\n✨ MCP Index Build Complete`);
    console.log(`--------------------------------`);
    console.log(`- New Chunks: ${newVectorChunksCount}`);
    console.log(`- Deleted Chunks: ${idsToDelete.length}`);
    console.log(`- Dimensions: ${dimensions}`);
    console.log(`- Assets generated in: ${outputs.mcpDir} and dist/mcp`);
    console.log(`--------------------------------\n`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
    main().catch(console.error);
}
