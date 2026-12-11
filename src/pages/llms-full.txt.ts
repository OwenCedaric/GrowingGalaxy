import { getCollection } from 'astro:content';
import { SITE_CONFIG } from '@/config';
import { buildProjectPageMap, getProjectCanonicalPath } from '@/utils/project-pagination';

export async function GET() {
    const site = SITE_CONFIG.site;
    const blogs = await getCollection('blog');
    const pages = await getCollection('pages');
    const projects = await getCollection('projects');
    const projectPages = buildProjectPageMap(projects);
    const photos = await getCollection('photos');
    const traces = await getCollection('traces');

    const content = `\uFEFF# ${SITE_CONFIG.title} Full Content Index

> This manifest provides a comprehensive index of all content on ${SITE_CONFIG.title}, with links to both the web version and the raw markdown version for optimized AI consumption.

## Blog Posts

${blogs.map((entry) => `- [${entry.data.title}](${site}/blog/${entry.id}) ([Raw Markdown](${site}/raw/blog/${entry.id}.md))`).join('\n')}

## Pages

${pages.map((entry) => `- [${entry.data.title}](${site}/${entry.id}) ([Raw Markdown](${site}/raw/pages/${entry.id}.md))`).join('\n')}

## Projects

${projects.map((entry) => `- [${entry.data.title}](${site}${getProjectCanonicalPath(entry.id, projectPages.get(entry.id))}) ([Raw Markdown](${site}/raw/projects/${entry.id}.md)) - ${entry.data.description || ''}`).join('\n')}

## Gallery & Photos (Web Only)

${photos.map((entry) => `- [${entry.data.name}](${site}/gallery/${entry.id.toLowerCase()})`).join('\n')}

## Traces

${traces.map((entry) => `- [Trace: ${entry.data.title.replace(/^SYS_TRACE:\s*/i, '')}](${site}/traces/${entry.id}) ([Raw Markdown](${site}/raw/traces/${entry.id}.md))`).join('\n')}

## Elsewhere (External Channels)

${(SITE_CONFIG.elsewhere || []).map((entry) => `- [${entry.name}${entry.handle ? ` (${entry.handle})` : ''}](${entry.url})`).join('\n')}
`;

    return new Response(content, {
        headers: {
            'Content-Type': 'text/plain; charset=utf-8',
        },
    });
}
