/**
 * Deterministic, zero-dependency property-based testing primitives with shrinking.
 */

export interface Random {
    next(): number;
    int(min: number, max: number): number;
    bool(prob?: number): boolean;
    pick<T>(arr: readonly T[]): T;
}

export function createRng(seed: number): Random {
    let s = seed >>> 0;
    const next = () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
        next,
        int(min: number, max: number) {
            return min + Math.floor(next() * (max - min + 1));
        },
        bool(prob = 0.5) {
            return next() < prob;
        },
        pick<T>(arr: readonly T[]): T {
            return arr[Math.floor(next() * arr.length)];
        },
    };
}

export interface Arbitrary<T> {
    generate(rng: Random): T;
    shrink?(value: T): Iterable<T>;
}

export function arbInt(min: number, max: number): Arbitrary<number> {
    return {
        generate: (rng) => rng.int(min, max),
        *shrink(v) {
            if (v > min) yield min;
            let cur = v;
            while (Math.abs(cur - min) > 1) {
                cur = min + Math.trunc((cur - min) / 2);
                yield cur;
            }
        },
    };
}

export function arbFloat(min: number, max: number): Arbitrary<number> {
    return {
        generate: (rng) => min + rng.next() * (max - min),
        *shrink(v) {
            const mid = Math.round(v * 100) / 100;
            if (mid !== v && mid >= min && mid <= max) yield mid;
            if (0 >= min && 0 <= max && v !== 0) yield 0;
        },
    };
}

export function arbBool(): Arbitrary<boolean> {
    return {
        generate: (rng) => rng.bool(),
        *shrink(v) {
            if (v) yield false;
        },
    };
}

export function arbOneOf<T>(choices: readonly T[]): Arbitrary<T> {
    return {
        generate: (rng) => rng.pick(choices),
        *shrink(v) {
            if (choices.length > 0 && v !== choices[0]) yield choices[0];
        },
    };
}

const DEFAULT_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-./:#@';

export function arbString(options: { minLen?: number; maxLen?: number; alphabet?: string } = {}): Arbitrary<string> {
    const minLen = options.minLen ?? 0;
    const maxLen = options.maxLen ?? 24;
    const alphabet = options.alphabet ?? DEFAULT_ALPHABET;
    return {
        generate(rng) {
            const len = rng.int(minLen, maxLen);
            let out = '';
            for (let i = 0; i < len; i++) {
                out += alphabet[rng.int(0, alphabet.length - 1)];
            }
            return out;
        },
        *shrink(v) {
            if (v.length > minLen) {
                const half = v.slice(0, Math.max(minLen, Math.floor(v.length / 2)));
                if (half !== v) yield half;
                const dropLast = v.slice(0, -1);
                if (dropLast.length >= minLen && dropLast !== half) yield dropLast;
            }
        },
    };
}

export function arbArray<T>(item: Arbitrary<T>, options: { minLen?: number; maxLen?: number } = {}): Arbitrary<T[]> {
    const minLen = options.minLen ?? 0;
    const maxLen = options.maxLen ?? 12;
    return {
        generate(rng) {
            const len = rng.int(minLen, maxLen);
            const arr: T[] = [];
            for (let i = 0; i < len; i++) arr.push(item.generate(rng));
            return arr;
        },
        *shrink(arr) {
            if (arr.length > minLen) {
                yield arr.slice(0, Math.max(minLen, Math.floor(arr.length / 2)));
                yield arr.slice(0, -1);
            }
        },
    };
}

export function arbRecord<T extends Record<string, Arbitrary<unknown>>>(
    shape: T,
): Arbitrary<{ [K in keyof T]: T[K] extends Arbitrary<infer V> ? V : never }> {
    const keys = Object.keys(shape) as (keyof T)[];
    return {
        generate(rng) {
            const out = {} as { [K in keyof T]: T[K] extends Arbitrary<infer V> ? V : never };
            for (const k of keys) {
                out[k] = shape[k].generate(rng) as (typeof out)[typeof k];
            }
            return out;
        },
        *shrink(val) {
            for (const k of keys) {
                const arb = shape[k];
                if (!arb.shrink) continue;
                for (const s of arb.shrink(val[k])) {
                    yield { ...val, [k]: s };
                }
            }
        },
    };
}

export function assertProperty<T>(
    name: string,
    arb: Arbitrary<T>,
    predicate: (value: T) => void | boolean,
    options: { numRuns?: number; seed?: number } = {},
): void {
    const numRuns = options.numRuns ?? 150;
    const seed = options.seed ?? 0x20261211;
    const rng = createRng(seed);

    const check = (val: T): { ok: true } | { ok: false; err: unknown } => {
        try {
            const res = predicate(val);
            if (res === false) return { ok: false, err: new Error('Predicate returned false') };
            return { ok: true };
        } catch (err) {
            return { ok: false, err };
        }
    };

    for (let run = 0; run < numRuns; run++) {
        const sample = arb.generate(rng);
        const result = check(sample);
        if (!result.ok) {
            let minimal = sample;
            let minimalErr = result.err;
            if (arb.shrink) {
                let improved = true;
                let steps = 0;
                while (improved && steps < 50) {
                    improved = false;
                    steps++;
                    for (const candidate of arb.shrink(minimal)) {
                        const r = check(candidate);
                        if (!r.ok) {
                            minimal = candidate;
                            minimalErr = r.err;
                            improved = true;
                            break;
                        }
                    }
                }
            }
            const reason = minimalErr instanceof Error ? minimalErr.message : String(minimalErr);
            throw new Error(
                `Property "${name}" failed on run ${run + 1}/${numRuns} (seed=${seed}).\nMinimal counterexample: ${JSON.stringify(minimal)}\nReason: ${reason}`,
            );
        }
    }
}

export async function assertAsyncProperty<T>(
    name: string,
    arb: Arbitrary<T>,
    predicate: (value: T) => Promise<void | boolean>,
    options: { numRuns?: number; seed?: number } = {},
): Promise<void> {
    const numRuns = options.numRuns ?? 80;
    const seed = options.seed ?? 0x20261211;
    const rng = createRng(seed);

    const check = async (val: T): Promise<{ ok: true } | { ok: false; err: unknown }> => {
        try {
            const res = await predicate(val);
            if (res === false) return { ok: false, err: new Error('Predicate returned false') };
            return { ok: true };
        } catch (err) {
            return { ok: false, err };
        }
    };

    for (let run = 0; run < numRuns; run++) {
        const sample = arb.generate(rng);
        const result = await check(sample);
        if (!result.ok) {
            let minimal = sample;
            let minimalErr = result.err;
            if (arb.shrink) {
                let improved = true;
                let steps = 0;
                while (improved && steps < 30) {
                    improved = false;
                    steps++;
                    for (const candidate of arb.shrink(minimal)) {
                        const r = await check(candidate);
                        if (!r.ok) {
                            minimal = candidate;
                            minimalErr = r.err;
                            improved = true;
                            break;
                        }
                    }
                }
            }
            const reason = minimalErr instanceof Error ? minimalErr.message : String(minimalErr);
            throw new Error(
                `Async property "${name}" failed on run ${run + 1}/${numRuns} (seed=${seed}).\nMinimal counterexample: ${JSON.stringify(minimal)}\nReason: ${reason}`,
            );
        }
    }
}
