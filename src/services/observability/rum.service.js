// src/services/observability/rum.service.js
import mongoose from "mongoose";
import { RumMetric } from "../../model/observability/rumMetric.model.js";
import { isObservabilityDbEnabled } from "../../config/observabilityFlag.js";

const VALID_APPS = new Set(["admin", "landing", "super-admin"]);
const VALID_METRICS = new Set(["LCP", "INP", "CLS", "FCP", "TTFB"]);
const VALID_RATINGS = new Set(["good", "needs-improvement", "poor"]);

function computeRating(metric, value) {
    if (metric === "LCP") return value <= 2500 ? "good" : value <= 4000 ? "needs-improvement" : "poor";
    if (metric === "INP") return value <= 200 ? "good" : value <= 500 ? "needs-improvement" : "poor";
    if (metric === "CLS") return value <= 0.1 ? "good" : value <= 0.25 ? "needs-improvement" : "poor";
    if (metric === "FCP") return value <= 1800 ? "good" : value <= 3000 ? "needs-improvement" : "poor";
    if (metric === "TTFB") return value <= 800 ? "good" : value <= 1800 ? "needs-improvement" : "poor";
    return "good";
}

function normalizeRoute(route = "/") {
    return String(route || "/")
        .split("?")[0]
        .replace(/[a-fA-F0-9]{24}/g, ":id")
        .replace(/\/EMP-[A-Z0-9-]+/gi, "/:empId")
        .slice(0, 120);
}

const rumBuffer = [];
let flushScheduled = false;

async function flushRumBuffer() {
    flushScheduled = false;
    if (!isObservabilityDbEnabled() || rumBuffer.length === 0 || mongoose.connection?.readyState !== 1) {
        if (!isObservabilityDbEnabled()) rumBuffer.length = 0;
        return;
    }
    const docs = rumBuffer.splice(0, 200);
    await RumMetric.insertMany(docs, { ordered: false }).catch(() => {});
}

export function ingestRumMetrics(payload) {
    if (!isObservabilityDbEnabled()) {
        return { accepted: 0, paused: true };
    }
    const items = Array.isArray(payload) ? payload : [payload];
    let accepted = 0;

    for (const raw of items.slice(0, 20)) {
        if (!raw || typeof raw !== "object") continue;
        const app = VALID_APPS.has(raw.app) ? raw.app : "admin";
        const metric = String(raw.metric || "").toUpperCase();
        const value = Number(raw.value);
        if (!VALID_METRICS.has(metric) || !Number.isFinite(value) || value < 0) continue;

        const rating = VALID_RATINGS.has(raw.rating)
            ? raw.rating
            : computeRating(metric, value);

        rumBuffer.push({
            app,
            route: normalizeRoute(raw.route),
            metric,
            value: metric === "CLS" ? Math.round(value * 1000) / 1000 : Math.round(value * 10) / 10,
            rating,
            effectiveType: String(raw.effectiveType || "unknown").slice(0, 20),
            rttMs: Number.isFinite(Number(raw.rttMs)) ? Number(raw.rttMs) : null,
            downlinkMbps: Number.isFinite(Number(raw.downlinkMbps)) ? Number(raw.downlinkMbps) : null,
            deviceMemoryGb: Number.isFinite(Number(raw.deviceMemoryGb)) ? Number(raw.deviceMemoryGb) : null,
            viewportWidth: Number.isFinite(Number(raw.viewportWidth)) ? Number(raw.viewportWidth) : null,
            timestamp: new Date(),
        });
        accepted += 1;
    }

    if (rumBuffer.length >= 25) {
        void flushRumBuffer();
    } else if (!flushScheduled && rumBuffer.length > 0) {
        flushScheduled = true;
        setTimeout(() => void flushRumBuffer(), 2000).unref?.();
    }

    return { accepted };
}

function percentile(sorted, p) {
    if (!sorted.length) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
}

export async function getRumAnalytics({ hours = 24, app = "all" } = {}) {
    // Flush pending buffer before querying so Super Admin sees live metrics immediately
    if (rumBuffer.length > 0) await flushRumBuffer();

    if (mongoose.connection?.readyState !== 1) {
        return { vitals: {}, byRoute: [], byNetwork: [], totalSamples: 0 };
    }

    const since = new Date(Date.now() - Math.max(1, Number(hours) || 24) * 60 * 60 * 1000);
    const match = { timestamp: { $gte: since } };
    if (app && app !== "all" && VALID_APPS.has(app)) {
        match.app = app;
    }

    const samples = await RumMetric.find(match)
        .sort({ timestamp: -1 })
        .limit(5000)
        .lean();

    const byMetric = new Map();
    const byRouteMap = new Map();
    const byNetworkMap = new Map();

    for (const s of samples) {
        if (!byMetric.has(s.metric)) byMetric.set(s.metric, []);
        byMetric.get(s.metric).push(s);

        const routeKey = `${s.app}::${s.route}`;
        if (!byRouteMap.has(routeKey)) {
            byRouteMap.set(routeKey, { app: s.app, route: s.route, samples: 0, lcp: [], inp: [], ttfb: [] });
        }
        const rBucket = byRouteMap.get(routeKey);
        rBucket.samples += 1;
        if (s.metric === "LCP") rBucket.lcp.push(s.value);
        if (s.metric === "INP") rBucket.inp.push(s.value);
        if (s.metric === "TTFB") rBucket.ttfb.push(s.value);

        const netKey = s.effectiveType || "unknown";
        if (!byNetworkMap.has(netKey)) {
            byNetworkMap.set(netKey, { effectiveType: netKey, samples: 0, lcp: [], ttfb: [] });
        }
        const nBucket = byNetworkMap.get(netKey);
        nBucket.samples += 1;
        if (s.metric === "LCP") nBucket.lcp.push(s.value);
        if (s.metric === "TTFB") nBucket.ttfb.push(s.value);
    }

    const vitals = {};
    for (const metricName of ["LCP", "INP", "CLS", "FCP", "TTFB"]) {
        const list = byMetric.get(metricName) || [];
        const values = list.map((i) => i.value).sort((a, b) => a - b);
        const goodCount = list.filter((i) => i.rating === "good").length;
        const poorCount = list.filter((i) => i.rating === "poor").length;
        vitals[metricName] = {
            count: list.length,
            p50: percentile(values, 50),
            p75: percentile(values, 75),
            p95: percentile(values, 95),
            goodPercent: list.length ? Math.round((goodCount / list.length) * 100) : 0,
            poorPercent: list.length ? Math.round((poorCount / list.length) * 100) : 0,
        };
    }

    const byRoute = Array.from(byRouteMap.values())
        .map((r) => {
            const lcpSorted = r.lcp.sort((a, b) => a - b);
            const inpSorted = r.inp.sort((a, b) => a - b);
            const ttfbSorted = r.ttfb.sort((a, b) => a - b);
            return {
                app: r.app,
                route: r.route,
                samples: r.samples,
                lcpP75: percentile(lcpSorted, 75),
                inpP75: percentile(inpSorted, 75),
                ttfbP75: percentile(ttfbSorted, 75),
            };
        })
        .sort((a, b) => (b.lcpP75 || b.ttfbP75) - (a.lcpP75 || a.ttfbP75))
        .slice(0, 20);

    const byNetwork = Array.from(byNetworkMap.values()).map((n) => ({
        effectiveType: n.effectiveType,
        samples: n.samples,
        lcpP75: percentile(n.lcp.sort((a, b) => a - b), 75),
        ttfbP75: percentile(n.ttfb.sort((a, b) => a - b), 75),
    }));

    return {
        totalSamples: samples.length,
        vitals,
        byRoute,
        byNetwork,
    };
}
