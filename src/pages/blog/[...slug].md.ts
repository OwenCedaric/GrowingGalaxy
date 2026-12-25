/// <reference types="astro/client" />
import type { APIContext } from 'astro';
import { getCollection } from 'astro:content';
import { buildRawMarkdownResponse } from '@/utils/raw-markdown';

export async function getStaticPaths() {
    const posts = await getCollection('blog');

    return posts.map((entry) => ({
        params: { slug: entry.id },
        props: { entry },
    }));
}

export async function GET({ props }: APIContext) {
    return buildRawMarkdownResponse(props.entry, 'src/content/blog', 'blog');
}
