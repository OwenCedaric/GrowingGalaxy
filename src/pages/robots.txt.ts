/// <reference types="astro/client" />
import type { APIRoute } from 'astro';
import { SITE_CONFIG } from '@/config';
import { buildRobotsTxt, resolveCrawlerConfig } from '@/utils/crawler-policy';

export const GET: APIRoute = ({ site }) => {
    const siteUrl = site?.toString() || import.meta.env?.SITE || SITE_CONFIG.site;
    const robotsTxt = buildRobotsTxt(siteUrl, resolveCrawlerConfig(SITE_CONFIG));

    return new Response(robotsTxt, {
        headers: {
            'Content-Type': 'text/plain; charset=utf-8',
        },
    });
};
