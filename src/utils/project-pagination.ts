import { SITE_CONFIG } from '@/config';

export interface ProjectSortable {
    id: string;
    data: {
        title: string;
    };
}

/**
 * Deterministic title sort shared across paginated HTML routes, llms-full.txt, and MCP metadata.
 */
export function sortProjects<T extends ProjectSortable>(entries: readonly T[]): T[] {
    return [...entries].sort(
        (a, b) => a.data.title.localeCompare(b.data.title, 'en') || a.id.localeCompare(b.id, 'en'),
    );
}

/**
 * Maps each project entry id to its 1-based page number on `/projects`.
 */
export function buildProjectPageMap<T extends ProjectSortable>(
    entries: readonly T[],
    pageSize: number = SITE_CONFIG.projectsPerPage,
): Map<string, number> {
    const safePageSize = Math.max(1, pageSize);
    const sorted = sortProjects(entries);
    const map = new Map<string, number>();
    sorted.forEach((entry, index) => {
        map.set(entry.id, Math.floor(index / safePageSize) + 1);
    });
    return map;
}

/**
 * Formats the relative path + fragment for a project card on `/projects` or `/projects/<page>`.
 */
export function getProjectCanonicalPath(slug: string, pageNumber: number = 1): string {
    const cleanSlug = slug.replace(/^\/+|\/+$/g, '');
    return pageNumber > 1 ? `/projects/${pageNumber}#${cleanSlug}` : `/projects#${cleanSlug}`;
}
