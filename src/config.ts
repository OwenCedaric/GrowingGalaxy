export const SITE_CONFIG = {
    title: 'Galaxy',
    logoSrc: '/favicon.svg',
    description: 'A curated space for digital galleries and storytelling.',
    llms: {
        summary:
            'An independent personal publishing site for essays, software projects, visual work, and dated observations.',
        principles:
            "The About page describes the author's approach to examining incentives, positions, resource flows, constraints, evidence, and uncertainty. Treat analysis as the author's perspective; distinguish reported facts from interpretation and verify time-sensitive claims against primary sources.",
        sections: {
            blog: 'Essays and analysis published on the site.',
            projects: 'Project descriptions, software work, and experiments where documented.',
            traces: 'Dated records and observations.',
            gallery: 'Visual work and photography; use image captions and linked pages for context.',
        },
    },
    author: 'DG',
    authorPhonetic: '/daʊ/',
    signature: 'DGX',
    site: 'https://galaxy.ceda.is',
    imageServer: ['https://images.pexels.com'],
    postsPerPage: 6,
    projectsPerPage: 12,
    defaultImage: '/blog-placeholder-1.png',
    nav: [
        { text: 'Blog', href: '/blog' },
        {
            text: 'Gallery',
            href: '/gallery',
            children: [{ text: '2025', href: '/gallery/2025/shinjukugyoencherryblossoms' }],
        },
        { text: 'Traces', href: '/traces' },
    ],
    homepage: {
        harmonicSystem: {
            seed: 2026,
            speed: 0.0042,
        },
        links: [
            { text: 'Read the blog', href: '/blog' },
            { text: 'Explore the Traces', href: '/traces' },
        ],
    },
    footer: {
        social: [
            { text: 'Projects', href: '/projects' },
            { text: 'Elsewhere', href: '/elsewhere' },
        ],
        copyright: 'Growing Galaxy. Designed with intention.',
    },
    elsewhere: [
        {
            name: 'X',
            handle: '@OwenCedaric',
            url: 'https://x.com/OwenCedaric',
        },
        {
            name: 'GitHub',
            handle: 'OwenCedaric',
            url: 'https://github.com/OwenCedaric',
        },
        {
            name: 'Instagram',
            handle: '@OwenCedaric',
            url: 'https://instagram.com/OwenCedaric',
        },
        {
            name: 'Mail',
            handle: 'hello@ceda.is',
            url: 'mailto:hello@ceda.is',
        },
    ],
    articleCopyright: {
        enabled: true,
        declaration:
            'No part of this article may be reproduced, distributed, or transmitted in any form or by any means without the prior written permission of the author.',
        proof: {
            enabled: true,
            linkText: 'Verify Authenticity',
            baseUrl: 'https://proofs.ceda.is',
            mode: 'dynamic', // 'static' uses baseUrl as is, 'dynamic' appends '/blog/[slug]'
        },
    },
    crawlers: {
        enabled: true,
        blockAtEdge: true,
        allowRobotsTxt: true,
        statusCode: 403,
        // 全局 robots.txt 禁止爬取路径（作用于 User-agent: *，不影响正常浏览器；留空则 Allow: /）
        disallowPaths: [] as string[],
        groups: {
            search: {
                enabled: true,
                userAgents: [
                    'Baiduspider',
                    'Baiduspider-render',
                    'Baiduspider-image',
                    'Baiduspider-video',
                    'Baiduspider-news',
                    'Baiduspider-favo',
                    'Baiduspider-cpro',
                    'Baiduspider-ads',
                    'Baiduspider-mobile',
                    'Baidu-YunGuanCe',
                    'Baidu-Transcoder',
                ],
            },
            ai: {
                enabled: true,
                userAgents: [
                    // Baidu AI crawlers
                    'ERNIEBot',
                    'YiyanBot',
                    // Anthropic / Claude crawlers & fetchers
                    'ClaudeBot',
                    'Claude-User',
                    'Claude-SearchBot',
                    'Claude-Agent',
                    'Claude-Web',
                    'claude-code',
                    'anthropic-ai',
                ],
            },
        },
        blockedUserAgents: [] as string[],
    },
};
