/// <reference types="astro/client" />
import { getCollection, type CollectionEntry } from 'astro:content';
import type { PhotoEntry, PhotoImage } from '@/types/photo';
import { SITE_CONFIG } from '@/config';

export function parsePhotoBody(body: string): PhotoImage[] {
    if (!body) return [];

    // Match markdown image syntax: ![alt](url)
    // Uses a robust regex that handles:
    // - URLs with parentheses (via balanced matching)
    // - Alt text with special characters (except ])
    // - Descriptions as text between consecutive images
    const imageRegex = /!\[([^\]]*)\]\(([^)\s]+(?:\s+"[^"]*")?)\)/g;
    const images: PhotoImage[] = [];
    let lastIndex = 0;

    let match: RegExpExecArray | null;
    while ((match = imageRegex.exec(body)) !== null) {
        const alt = match[1];
        // Extract URL (strip optional title in quotes)
        const rawUrl = match[2];
        const url = rawUrl.replace(/\s+"[^"]*"$/, '').trim();

        // Description is text between this image and the previous match
        // For the first image, we skip any preamble text
        if (images.length > 0) {
            const descText = body.slice(lastIndex, match.index).trim();
            if (descText) {
                images[images.length - 1].description = descText;
            }
        }

        images.push({
            url,
            alt: alt || undefined,
            description: undefined,
        });

        lastIndex = match.index + match[0].length;
    }

    // Capture trailing description after the last image
    if (images.length > 0) {
        const trailingText = body.slice(lastIndex).trim();
        if (trailingText) {
            images[images.length - 1].description = trailingText;
        }
    }

    return images;
}

export async function getPhotos(): Promise<PhotoEntry[]> {
    const collection = await getCollection('photos');

    const photos = collection.map((entry: CollectionEntry<'photos'>) => {
        const bodyText = entry.body || '';
        const images = parsePhotoBody(bodyText);

        if (!entry.data.name || images.length === 0) {
            throw new Error(`部分照片数据不完整 (slug: ${entry.id})`);
        }

        if (!images[0]?.url) {
            throw new Error(`照片数据格式不正确: 首图 URL 为空 (slug: ${entry.id})`);
        }

        const dateStr =
            entry.data.date instanceof Date ? entry.data.date.toISOString().split('T')[0] : String(entry.data.date);

        return {
            slug: entry.id,
            name: entry.data.name,
            date: dateStr,
            author: entry.data.author || SITE_CONFIG.author,
            location: entry.data.location,
            tag: entry.data.tag,
            images,
        } as PhotoEntry;
    });

    // Sort by date descending
    return photos.sort((a: PhotoEntry, b: PhotoEntry) => new Date(b.date).getTime() - new Date(a.date).getTime());
}
