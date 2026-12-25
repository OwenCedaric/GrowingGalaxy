import type { RoadNetwork } from './fetchRoads';

export interface RenderOptions {
    canvas: HTMLCanvasElement;
    network: RoadNetwork;
    isDark?: boolean;
    paddingRatio?: number;
}

const RAD = Math.PI / 180;
const HALF_PI_OVER_2 = Math.PI / 4;

// Cache pre-resolved, pre-projected flat coordinate arrays per way to avoid Map.get + trig/log on redraws.
const projectedWaysCache = new WeakMap<RoadNetwork, Float64Array[]>();

export function projectMercator(lat: number, lon: number, centerLon: number): { x: number; y: number } {
    const lambda = lon * RAD;
    const phi = Math.max(-85, Math.min(85, lat)) * RAD;
    const lambda0 = centerLon * RAD;
    const x = lambda - lambda0;
    const y = -Math.log(Math.tan(HALF_PI_OVER_2 + phi * 0.5));
    return { x, y };
}

export function getProjectedWays(network: RoadNetwork): Float64Array[] {
    const cached = projectedWaysCache.get(network);
    if (cached) return cached;

    const { centerLon } = network.bounds;
    const lambda0 = centerLon * RAD;
    const projNodes = new Map<number, { x: number; y: number }>();

    const out: Float64Array[] = [];
    for (let i = 0; i < network.ways.length; i++) {
        const wayNodes = network.ways[i];
        if (!wayNodes || wayNodes.length < 2) continue;

        let coords: number[] = [];
        for (let j = 0; j < wayNodes.length; j++) {
            const nodeId = wayNodes[j];
            let p = projNodes.get(nodeId);
            if (!p) {
                const node = network.nodes.get(nodeId);
                if (!node) {
                    // Break stroke at missing nodes instead of connecting across gaps
                    if (coords.length >= 4) out.push(Float64Array.from(coords));
                    coords = [];
                    continue;
                }
                const lambda = node.lon * RAD;
                const phi = Math.max(-85, Math.min(85, node.lat)) * RAD;
                p = {
                    x: lambda - lambda0,
                    y: -Math.log(Math.tan(HALF_PI_OVER_2 + phi * 0.5)),
                };
                projNodes.set(nodeId, p);
            }
            coords.push(p.x, p.y);
        }
        if (coords.length >= 4) {
            out.push(Float64Array.from(coords));
        }
    }

    projectedWaysCache.set(network, out);
    return out;
}

export function renderRoadsOnCanvas({ canvas, network, isDark = false, paddingRatio = 0.06 }: RenderOptions): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;

    if (width === 0 || height === 0) return;

    canvas.width = width * dpr;
    canvas.height = height * dpr;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const { bounds } = network;
    const pMin = projectMercator(bounds.minLat, bounds.minLon, bounds.centerLon);
    const pMax = projectMercator(bounds.maxLat, bounds.maxLon, bounds.centerLon);

    const projWidth = Math.abs(pMax.x - pMin.x) || 0.001;
    const projHeight = Math.abs(pMin.y - pMax.y) || 0.001;

    const availWidth = width * (1 - paddingRatio * 2);
    const availHeight = height * (1 - paddingRatio * 2);

    const scale = Math.min(availWidth / projWidth, availHeight / projHeight);
    const projCenterX = (pMin.x + pMax.x) * 0.5;
    const projCenterY = (pMin.y + pMax.y) * 0.5;

    const offsetX = width * 0.5 - projCenterX * scale;
    const offsetY = height * 0.5 - projCenterY * scale;

    const projectedWays = getProjectedWays(network);

    ctx.lineWidth = 0.8;
    ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.85)' : 'rgba(10, 15, 20, 0.75)';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.beginPath();
    let drawnSegments = 0;

    for (let i = 0; i < projectedWays.length; i++) {
        const pts = projectedWays[i];
        ctx.moveTo(pts[0] * scale + offsetX, pts[1] * scale + offsetY);

        for (let j = 2; j < pts.length; j += 2) {
            ctx.lineTo(pts[j] * scale + offsetX, pts[j + 1] * scale + offsetY);
            drawnSegments++;
        }

        // Flush in batches to keep canvas pipeline responsive
        if (drawnSegments > 2000) {
            ctx.stroke();
            ctx.beginPath();
            drawnSegments = 0;
        }
    }

    if (drawnSegments > 0) {
        ctx.stroke();
    }

    ctx.restore();
}
