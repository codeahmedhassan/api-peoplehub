// src/services/cache/cache.service.js
import Redis from "ioredis";
import { getTtlValue, setTtlValue, clearTtlByPrefixes } from "../../utils/ttlCache.js";

const REDIS_URL = String(process.env.REDIS_URL || "").trim();
let redisClient = null;
let redisReady = false;
let initAttempted = false;

export function getCacheBackendStatus() {
    return {
        provider: redisClient && redisReady ? "redis" : "memory-lru",
        redisConfigured: Boolean(REDIS_URL),
        redisConnected: Boolean(redisClient && redisReady),
    };
}

function getRedisClient() {
    if (!REDIS_URL) return null;
    if (redisClient) return redisClient;
    if (initAttempted) return null;
    initAttempted = true;

    try {
        redisClient = new Redis(REDIS_URL, {
            lazyConnect: true,
            maxRetriesPerRequest: 1,
            enableOfflineQueue: false,
            connectTimeout: 2500,
            retryStrategy: (times) => (times <= 3 ? Math.min(times * 500, 2000) : null),
        });

        redisClient.on("ready", () => {
            redisReady = true;
            console.log("[cache] Connected to Redis");
        });
        redisClient.on("error", (err) => {
            if (redisReady) {
                console.warn("[cache] Redis error, falling back to memory TTL:", err.message);
            }
            redisReady = false;
        });
        redisClient.on("end", () => {
            redisReady = false;
        });

        redisClient.connect().catch(() => {
            redisReady = false;
        });
    } catch {
        redisClient = null;
        redisReady = false;
    }

    return redisClient;
}

// Kick off optional non-blocking connection on import when REDIS_URL is present
if (REDIS_URL) {
    getRedisClient();
}

export async function cacheGet(key) {
    const client = getRedisClient();
    if (client && redisReady) {
        try {
            const raw = await client.get(key);
            if (raw !== null) {
                return JSON.parse(raw);
            }
        } catch {
            // Fall through to in-process cache
        }
    }
    return getTtlValue(key);
}

export async function cacheSet(key, value, ttlMs = 15_000) {
    setTtlValue(key, value, ttlMs);
    const client = getRedisClient();
    if (client && redisReady) {
        try {
            const ttlSec = Math.max(1, Math.ceil(ttlMs / 1000));
            await client.set(key, JSON.stringify(value), "EX", ttlSec);
        } catch {
            // Memory cache already populated cleanly
        }
    }
}

export async function cacheGetOrLoad(key, ttlMs, loader) {
    const hit = await cacheGet(key);
    if (hit !== undefined) return hit;

    const value = await loader();
    await cacheSet(key, value, ttlMs);
    return value;
}

export async function cacheInvalidatePrefixes(prefixes = []) {
    clearTtlByPrefixes(prefixes);
    const client = getRedisClient();
    if (!client || !redisReady || !Array.isArray(prefixes) || prefixes.length === 0) {
        return;
    }
    try {
        for (const prefix of prefixes) {
            let cursor = "0";
            do {
                const [nextCursor, keys] = await client.scan(
                    cursor,
                    "MATCH",
                    `${prefix}*`,
                    "COUNT",
                    100
                );
                cursor = nextCursor;
                if (Array.isArray(keys) && keys.length > 0) {
                    await client.del(...keys);
                }
            } while (cursor !== "0");
        }
    } catch {
        // Non-fatal
    }
}

export async function closeCache() {
    if (redisClient) {
        try {
            await redisClient.quit();
        } catch {
            redisClient.disconnect();
        }
        redisClient = null;
        redisReady = false;
    }
}
