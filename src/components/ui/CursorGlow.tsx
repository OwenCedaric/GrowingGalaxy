import { useEffect, useRef } from 'react';

export default function CursorGlow() {
    const glowRef = useRef<HTMLDivElement>(null);
    const mouse = useRef({ x: -500, y: -500 });
    const pos = useRef({ x: -500, y: -500 });

    useEffect(() => {
        if (
            window.matchMedia('(hover: none)').matches ||
            window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ) {
            return;
        }

        let raf = 0;
        const animate = () => {
            const dx = mouse.current.x - pos.current.x;
            const dy = mouse.current.y - pos.current.y;
            pos.current.x += dx * 0.08;
            pos.current.y += dy * 0.08;

            if (glowRef.current) {
                glowRef.current.style.transform = `translate3d(${pos.current.x}px, ${pos.current.y}px, 0) translate(-50%, -50%)`;
            }

            if (Math.abs(dx) > 0.1 || Math.abs(dy) > 0.1) {
                raf = requestAnimationFrame(animate);
            } else {
                raf = 0;
            }
        };

        const onMove = (e: MouseEvent) => {
            mouse.current.x = e.clientX;
            mouse.current.y = e.clientY;
            if (!raf) {
                raf = requestAnimationFrame(animate);
            }
        };

        document.addEventListener('mousemove', onMove, { passive: true });

        return () => {
            document.removeEventListener('mousemove', onMove);
            if (raf) cancelAnimationFrame(raf);
        };
    }, []);

    return (
        <div
            ref={glowRef}
            style={{
                position: 'fixed',
                top: 0,
                left: 0,
                width: '300px',
                height: '300px',
                borderRadius: '50%',
                background: 'radial-gradient(circle, rgba(100,100,255,0.05), transparent 70%)',
                pointerEvents: 'none',
                zIndex: 0,
                transform: 'translate3d(-500px, -500px, 0) translate(-50%, -50%)',
                willChange: 'transform',
                transition: 'opacity 0.3s',
            }}
        />
    );
}
