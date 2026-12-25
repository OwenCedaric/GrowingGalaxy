/// <reference types="astro/client" />
import { getCollection, type CollectionEntry } from 'astro:content';
import type { PhotoEntry } from '@/types/photo';
import { SITE_CONFIG } from '@/config';
import { parsePhotoBody } from '@/utils/photo-parser';

export { parsePhotoBody };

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
