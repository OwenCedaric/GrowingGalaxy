import { visit } from 'unist-util-visit';
import { toString } from 'hast-util-to-string';
import { toViewTransitionIdent } from './view-transition';

type HastRoot = Parameters<typeof toString>[0] & { children?: unknown[] };

interface HastText {
    type: 'text';
    value: string;
}

interface HastElement {
    type: 'element';
    tagName: string;
    properties?: Record<string, unknown>;
    children: HastNode[];
}

type HastNode = HastElement | HastText | { type: string };

interface VFileLike {
    path?: string;
    history?: string[];
}

export default function rehypeTracesBrutalism() {
    return (tree: HastRoot, file: VFileLike) => {
        const filePath = file.path || (file.history && file.history[0]) || '';
        const normalizedPath = filePath.replace(/\\/g, '/');
        // Only run for traces
        if (!normalizedPath.includes('/content/traces/')) {
            return;
        }
        const traceSlug = normalizedPath.split('/content/traces/')[1]?.replace(/\.(?:md|mdx)$/i, '') ?? '';
        let firstImageMarked = false;

        // 1. Hijack Headers
        visit(tree, 'element', (rawNode) => {
            const node = rawNode as HastElement;
            if (node.tagName === 'h2' || node.tagName === 'h3') {
                const text = toString(node as Parameters<typeof toString>[0]);
                const cleanedText = text.replace(/^\[\s*/, '').replace(/\s*\]$/, '');
                node.children = [{ type: 'text', value: cleanedText }];

                node.properties = node.properties || {};
                const existingClasses = Array.isArray(node.properties.className) ? node.properties.className : [];
                node.properties.className = [
                    ...existingClasses,
                    'font-sans',
                    'border-b',
                    'border-black/10',
                    'dark:border-white/10',
                    'pb-2',
                    'mb-6',
                    'mt-10',
                    'text-lg',
                    'font-bold',
                ];
            }
        });

        // 2. Hijack Images and their wrapper <p>
        visit(tree, 'element', (rawNode) => {
            const node = rawNode as HastElement;
            if (node.tagName === 'p') {
                // Check if this <p> contains exactly one <img> and maybe some whitespace text
                const imgChild = node.children.find(
                    (c): c is HastElement => c.type === 'element' && 'tagName' in c && c.tagName === 'img',
                );
                const hasTextContent = node.children.some(
                    (c): c is HastText => c.type === 'text' && 'value' in c && c.value.trim() !== '',
                );

                if (imgChild && !hasTextContent) {
                    // It's an image wrapper <p>. We change it to a <div>
                    const wrapperProps: Record<string, unknown> = {
                        className: ['relative', 'block', 'w-full', 'mb-2', 'traces-image-wrapper'], // traces-image-wrapper used as a marker
                    };
                    if (!firstImageMarked && traceSlug) {
                        firstImageMarked = true;
                        wrapperProps.style = `view-transition-name: ${toViewTransitionIdent('trace-img-container', traceSlug)}`;
                    }
                    node.tagName = 'div';
                    node.properties = wrapperProps;

                    const newImgNode: HastElement = {
                        type: 'element',
                        tagName: 'img',
                        properties: {
                            ...imgChild.properties,
                            className: ['w-full', 'h-auto', 'object-cover', 'rounded-lg'],
                        },
                        children: [],
                    };

                    node.children = [newImgNode];
                }
            }
        });

        // 3. Hijack Paragraphs following images
        visit(tree, 'element', (rawNode, index, parent) => {
            const node = rawNode as HastElement;
            if (node.tagName === 'p' && index !== undefined && index > 0 && parent && 'children' in parent) {
                const siblings = (parent as { children: HastNode[] }).children;
                // find the previous element sibling
                let prevIndex = index - 1;
                while (prevIndex >= 0 && siblings[prevIndex].type !== 'element') {
                    prevIndex--;
                }

                if (prevIndex >= 0) {
                    const prevNode = siblings[prevIndex] as HastElement;
                    if (
                        prevNode.properties &&
                        prevNode.properties.className &&
                        Array.isArray(prevNode.properties.className) &&
                        prevNode.properties.className.includes('traces-image-wrapper')
                    ) {
                        node.properties = node.properties || {};
                        const existingClasses = Array.isArray(node.properties.className)
                            ? node.properties.className
                            : [];
                        node.properties.className = [...existingClasses, 'font-sans', 'text-sm', 'mb-10', 'opacity-70'];
                    }
                }
            }
        });
    };
}
