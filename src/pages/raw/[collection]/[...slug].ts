/// <reference types="astro/client" />
import type { APIContext } from 'astro';
import { getCollection } from 'astro:content';
import { buildRawMarkdownResponse } from '@/utils/raw-markdown';
import { buildProjectPageMap } from '@/utils/project-pagination';

export async function getStaticPaths() {
    const projectEntries = await getCollection('projects');
    const projectPages = buildProjectPageMap(projectEntries);

    const collectionsToExport = [
        { name: 'blog', baseDir: 'src/content/blog', entries: await getCollection('blog') },
        { name: 'pages', baseDir: 'src/content/pages', entries: await getCollection('pages') },
        { name: 'projects', baseDir: 'src/content/projects', entries: projectEntries },
        { name: 'traces', baseDir: 'src/content/traces', entries: await getCollection('traces') },
    ];

    const paths = [];

    for (const { name, baseDir, entries } of collectionsToExport) {
        for (const entry of entries) {
            paths.push({
                params: { collection: name, slug: `${entry.id}.md` },
                props: {
                    entry,
                    baseDir,
                    collection: name,
                    projectPage: name === 'projects' ? projectPages.get(entry.id) : undefined,
                },
            });
        }
    }

    return paths;
}

export async function GET({ props }: APIContext) {
    const { entry, baseDir, collection, projectPage } = props;
    return buildRawMarkdownResponse(entry, baseDir, collection, projectPage);
}
