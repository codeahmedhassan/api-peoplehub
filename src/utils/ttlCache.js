// Lightweight bounded in-memory TTL cache for hot read-only lookups

const cacheStore = new Map();
const inFlightLoads = new Map();
const MAX_CACHE_ENTRIES = 2000;

export function getTtlValue(key) {
    const entry = cacheStore.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
        cacheStore.delete(key);
        return undefined;
    }
    return entry.value;
}

export function setTtlValue(key, value, ttlMs = 5000) {
    if (cacheStore.size >= MAX_CACHE_ENTRIES) {
        const firstKey = cacheStore.keys().next().value;
        if (firstKey !== undefined) cacheStore.delete(firstKey);
    }
    cacheStore.set(key, { value, expiresAt: Date.now() + ttlMs });
}

export async function getOrLoadTtl(key, ttlMs, loader) {
    const existing = getTtlValue(key);
    if (existing !== undefined) return existing;

    if (inFlightLoads.has(key)) {
        return inFlightLoads.get(key);
    }

    const loadPromise = Promise.resolve()
        .then(loader)
        .then((val) => {
            setTtlValue(key, val, ttlMs);
            return val;
        })
        .finally(() => {
            inFlightLoads.delete(key);
        });

    inFlightLoads.set(key, loadPromise);
    return loadPromise;
}

export function clearTtlByPrefixes(prefixes = []) {
    if (!Array.isArray(prefixes) || prefixes.length === 0) {
        cacheStore.clear();
        return;
    }
    for (const k of cacheStore.keys()) {
        if (prefixes.some((p) => String(k).startsWith(p))) {
            cacheStore.delete(k);
        }
    }
}
