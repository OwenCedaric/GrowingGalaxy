/// <reference types="astro/client" />
import type { APIContext } from 'astro';
import { getCollection } from 'astro:content';
import { buildRawMarkdownResponse } from '@/utils/raw-markdown';

export async function getStaticPaths() {
    const collectionsToExport = [
        { name: 'blog', baseDir: 'src/content/blog', entries: await getCollection('blog') },
        { name: 'pages', baseDir: 'src/content/pages', entries: await getCollection('pages') },
        { name: 'projects', baseDir: 'src/content/projects', entries: await getCollection('projects') },
        { name: 'traces', baseDir: 'src/content/traces', entries: await getCollection('traces') },
    ];

    const paths = [];

    for (const { name, baseDir, entries } of collectionsToExport) {
        for (const entry of entries) {
            paths.push({
                params: { collection: name, slug: `${entry.id}.md` },
                props: { entry, baseDir, collection: name },
            });
        }
    }

    return paths;
}

export async function GET({ props }: APIContext) {
    const { entry, baseDir, collection } = props;
    return buildRawMarkdownResponse(entry, baseDir, collection);
}
