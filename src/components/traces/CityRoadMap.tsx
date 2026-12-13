import { useEffect, useRef, useState } from 'react';
import { getRoadNetwork, type RoadNetwork } from '@/utils/city-roads/fetchRoads';
import { renderRoadsOnCanvas } from '@/utils/city-roads/renderRoadsCanvas';

interface CityRoadMapProps {
    siteName?: string;
    coordinates?: string;
    className?: string;
}

export default function CityRoadMap({ siteName, coordinates = '', className = '' }: CityRoadMapProps) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [retryNonce, setRetryNonce] = useState(0);
    const requestKey = `${siteName ?? ''}|${coordinates}|${retryNonce}`;
    const [loadState, setLoadState] = useState<{
        key: string;
        network: RoadNetwork | null;
        failed: boolean;
    }>({ key: '', network: null, failed: false });
    const [drawnNetwork, setDrawnNetwork] = useState<RoadNetwork | null>(null);

    const network = siteName && loadState.key === requestKey ? loadState.network : null;
    const failed = !siteName || (loadState.key === requestKey && loadState.failed);
    const isDrawn = Boolean(network && drawnNetwork === network);

    useEffect(() => {
        if (!siteName) return;
        let active = true;

        getRoadNetwork(siteName, coordinates)
            .then((net) => {
                if (!active) return;
                if (net && net.ways.length > 0) {
                    setLoadState({ key: requestKey, network: net, failed: false });
                } else {
                    setLoadState({ key: requestKey, network: null, failed: true });
                }
            })
            .catch((err) => {
                if (!active) return;
                console.warn('[CityRoadMap] Failed to load road network:', err);
                setLoadState({ key: requestKey, network: null, failed: true });
            });

        return () => {
            active = false;
        };
    }, [requestKey, siteName, coordinates]);

    // Render roads on canvas whenever network, resize, or theme changes
    useEffect(() => {
        if (!network || !canvasRef.current || !containerRef.current) return;

        const canvas = canvasRef.current;
        const checkDark = () => document.documentElement.classList.contains('dark');

        const draw = () => {
            if (!canvas) return;
            renderRoadsOnCanvas({
                canvas,
                network,
                isDark: checkDark(),
            });
            setDrawnNetwork(network);
        };

        // Render on next animation frame to ensure container bounds are calculated
        const frameId = requestAnimationFrame(() => {
            draw();
        });

        // Handle window / container resize
        const resizeObserver = new ResizeObserver(() => {
            requestAnimationFrame(() => draw());
        });
        resizeObserver.observe(containerRef.current);

        // Handle light/dark theme switch
        const mutationObserver = new MutationObserver(() => {
            draw();
        });
        mutationObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['class'],
        });

        return () => {
            cancelAnimationFrame(frameId);
            resizeObserver.disconnect();
            mutationObserver.disconnect();
        };
    }, [network]);

    return (
        <div ref={containerRef} className={`relative w-full h-full overflow-hidden ${className}`}>
            {/* Real OpenStreetMap Road Network Canvas */}
            <canvas
                ref={canvasRef}
                className={`w-full h-full block pointer-events-none transition-opacity duration-700 ${
                    isDrawn ? 'opacity-100' : 'opacity-0'
                }`}
            />

            {/* Coordinate Docket Label */}
            {coordinates && (
                <div className="absolute bottom-3 left-3 text-[9px] font-mono uppercase tracking-widest text-black/65 dark:text-zinc-400 pointer-events-none leading-none select-none flex items-center gap-2">
                    <span>
                        <span className="opacity-65">SYS_LOC //</span> {siteName ? `${siteName.toUpperCase()} — ` : ''}
                        {coordinates}
                    </span>
                    {!isDrawn && !failed && (
                        <span className="animate-pulse text-[8px] opacity-80">[SYNCING_ROADS...]</span>
                    )}
                    {failed && siteName && (
                        <button
                            type="button"
                            onClick={() => setRetryNonce((n) => n + 1)}
                            className="pointer-events-auto cursor-pointer text-[8px] underline underline-offset-2 opacity-80 hover:opacity-100"
                        >
                            [ROADMAP_OFFLINE · RETRY]
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
