import rss from '@astrojs/rss';
import { getCollection } from 'astro:content';
import { SITE_CONFIG } from '@/config';
import type { APIContext } from 'astro';

export async function GET(context: APIContext) {
    const posts = await getCollection('blog');
    const traces = await getCollection('traces');
    const photos = await getCollection('photos');

    const allItems = [
        ...posts.map((post) => ({
            title: post.data.title,
            pubDate: post.data.pubDate,
            description: post.data.description,
            link: `/blog/${post.id}/`,
        })),
        ...traces.map((trace) => ({
            title: `Trace: ${trace.data.title.replace(/^SYS_TRACE:\s*/i, '')}`,
            pubDate: trace.data.endDate,
            description: trace.data.baseline.environment,
            link: `/traces/${trace.id}/`,
        })),
        ...photos.map((photo) => ({
            title: `Gallery: ${photo.data.name}`,
            pubDate: photo.data.date,
            description: photo.data.location || photo.data.name,
            link: `/gallery/${photo.id}/`,
        })),
    ];

    allItems.sort((a, b) => new Date(b.pubDate).valueOf() - new Date(a.pubDate).valueOf());

    return rss({
        title: SITE_CONFIG.title,
        description: SITE_CONFIG.description,
        site: context.site?.toString() || SITE_CONFIG.site,
        items: allItems,
    });
}
