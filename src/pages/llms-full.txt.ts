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

    const content = `\uFEFF# ${SITE_CONFIG.title} Content Index

> This index lists the published content on ${SITE_CONFIG.title}. Blog posts, pages, projects, and traces link to both their web page and raw Markdown source. Gallery entries link to their web pages.

## Blog Posts

${blogs
    .sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf() || a.id.localeCompare(b.id))
    .map(
        (entry) =>
            `- [${entry.data.title}](${site}/blog/${entry.id}) ([Markdown](${site}/raw/blog/${entry.id}.md)) — ${entry.data.pubDate.toISOString().slice(0, 10)}${entry.data.author ? `; ${entry.data.author}` : ''}${entry.data.category ? `; ${entry.data.category}` : ''}${entry.data.description ? ` — ${entry.data.description}` : ''}`,
    )
    .join('\n')}

## Pages

${pages.map((entry) => `- [${entry.data.title}](${site}/${entry.id}) ([Markdown](${site}/raw/pages/${entry.id}.md))${entry.data.description ? ` — ${entry.data.description}` : ''}`).join('\n')}

## Projects

${projects.map((entry) => `- [${entry.data.title}](${site}${getProjectCanonicalPath(entry.id, projectPages.get(entry.id))}) ([Markdown](${site}/raw/projects/${entry.id}.md))${entry.data.description ? ` — ${entry.data.description}` : ''}`).join('\n')}

## Gallery & Photos (Web Pages)

${photos
    .sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf() || a.id.localeCompare(b.id))
    .map(
        (entry) =>
            `- [${entry.data.name}](${site}/gallery/${entry.id.toLowerCase()}) — ${entry.data.date.toISOString().slice(0, 10)}${entry.data.location ? `; ${entry.data.location}` : ''}${entry.data.tag?.length ? `; ${entry.data.tag.join(', ')}` : ''}`,
    )
    .join('\n')}

## Traces

${traces
    .sort((a, b) => b.data.date.localeCompare(a.data.date) || a.id.localeCompare(b.id))
    .map(
        (entry) =>
            `- [${entry.data.title.replace(/^SYS_TRACE:\s*/i, '')}](${site}/traces/${entry.id}) ([Markdown](${site}/raw/traces/${entry.id}.md)) — ${entry.data.date}${entry.data.site_name ? `; ${entry.data.site_name}` : ''}${entry.data.tags?.length ? `; ${entry.data.tags.join(', ')}` : ''}`,
    )
    .join('\n')}

## Elsewhere (External Channels)

${(SITE_CONFIG.elsewhere || []).map((entry) => `- [${entry.name}${entry.handle ? ` (${entry.handle})` : ''}](${entry.url})`).join('\n')}
`;

    return new Response(content, {
        headers: {
            'Content-Type': 'text/plain; charset=utf-8',
        },
    });
}
