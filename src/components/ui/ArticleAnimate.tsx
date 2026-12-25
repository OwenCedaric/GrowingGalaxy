import React, { useEffect, useRef } from 'react';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(ScrollTrigger);

interface ArticleAnimateProps {
    children: React.ReactNode;
    className?: string;
}

export default function ArticleAnimate({ children, className = '' }: ArticleAnimateProps) {
    const containerRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        // Select all text and media block-level elements
        const elements = container.querySelectorAll('p, h2, h3, h4, blockquote, ul, ol, img, pre');
        if (!elements.length) return;

        const mm = gsap.matchMedia();

        mm.add('(prefers-reduced-motion: reduce)', () => {
            gsap.set(elements, { autoAlpha: 1, y: 0, clearProps: 'transform,opacity' });
        });

        mm.add('(prefers-reduced-motion: no-preference)', () => {
            elements.forEach((el) => {
                gsap.fromTo(
                    el,
                    { autoAlpha: 0, y: 20 },
                    {
                        autoAlpha: 1,
                        y: 0,
                        duration: 0.65,
                        ease: 'power3.out',
                        clearProps: 'transform',
                        scrollTrigger: {
                            trigger: el,
                            start: 'top 90%',
                            once: true,
                        },
                    },
                );
            });
        });

        return () => {
            mm.revert();
        };
    }, []);

    return (
        <div ref={containerRef} className={className}>
            {children}
        </div>
    );
}
