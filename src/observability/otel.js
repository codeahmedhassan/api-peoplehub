// src/observability/otel.js
import { AsyncLocalStorage } from "node:async_hooks";
import { trace, SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";
import mongoose from "mongoose";
import { OtelTrace } from "../model/observability/otelTrace.model.js";
import { isObservabilityDbEnabled } from "../config/observabilityFlag.js";

export const SLOW_REQUEST_THRESHOLD_MS = Number(process.env.OTEL_SLOW_THRESHOLD_MS) || 200;

const requestSpanStorage = new AsyncLocalStorage();
let initialized = false;
let tracer = trace.getTracer("corpilance-api", "1.0.0");

const traceBuffer = [];
let flushTimer = null;

async function flushOtelBuffer() {
    if (!isObservabilityDbEnabled() || traceBuffer.length === 0 || mongoose.connection?.readyState !== 1) {
        if (!isObservabilityDbEnabled()) traceBuffer.length = 0;
        return;
    }
    const batch = traceBuffer.splice(0, 100);
    try {
        await OtelTrace.insertMany(batch, { ordered: false });
    } catch {
        // Non-fatal
    }
}

class MongoSlowTraceExporter {
    export(spans, resultCallback) {
        if (!isObservabilityDbEnabled()) {
            resultCallback?.({ code: 0 });
            return;
        }
        try {
            for (const span of spans) {
                const attrs = span.attributes || {};
                // Only export HTTP root spans to OtelTrace collection (child spans are embedded on the root record)
                if (span.kind !== SpanKind.SERVER) continue;

                const hrDur = span.duration;
                const durationMs = Math.round((hrDur[0] * 1e3 + hrDur[1] / 1e6) * 100) / 100;
                const statusCode = Number(attrs["http.status_code"] || 200);
                const isSlow = durationMs >= SLOW_REQUEST_THRESHOLD_MS || statusCode >= 500;

                // Record all slow/error traces + 5% baseline sample of fast requests
                if (!isSlow && Math.random() > 0.05) continue;

                let childSpans = [];
                try {
                    if (typeof attrs["corpilance.child_spans"] === "string") {
                        childSpans = JSON.parse(attrs["corpilance.child_spans"]);
                    }
                } catch {}

                traceBuffer.push({
                    traceId: span.spanContext().traceId,
                    spanId: span.spanContext().spanId,
                    name: span.name,
                    method: String(attrs["http.method"] || "GET"),
                    endpoint: String(attrs["http.route"] || "unknown"),
                    statusCode,
                    durationMs,
                    dbTimeMs: Number(attrs["corpilance.db_time_ms"] || 0),
                    dbQueryCount: Number(attrs["corpilance.db_query_count"] || 0),
                    isSlow,
                    workspaceId: attrs["corpilance.workspace_id"] || null,
                    requestId: String(attrs["corpilance.request_id"] || ""),
                    attributes: {
                        thresholdMs: SLOW_REQUEST_THRESHOLD_MS,
                        userAgent: attrs["user_agent.original"] || "",
                    },
                    childSpans,
                    timestamp: new Date(),
                });
            }
            if (traceBuffer.length >= 25) {
                void flushOtelBuffer();
            }
        } catch {
            // Ignore exporter errors
        }
        resultCallback?.({ code: 0 });
    }

    shutdown() {
        return flushOtelBuffer();
    }
}

export function initOpenTelemetry() {
    if (initialized) return;
    initialized = true;

    const provider = new NodeTracerProvider({
        resource: resourceFromAttributes({
            [ATTR_SERVICE_NAME]: "corpilance-api",
            [ATTR_SERVICE_VERSION]: "1.0.0",
        }),
        spanProcessors: [new SimpleSpanProcessor(new MongoSlowTraceExporter())],
    });

    provider.register();
    tracer = trace.getTracer("corpilance-api", "1.0.0");

    // Wrap Mongoose Query & Aggregate execution once so EVERY query traces under active OTel span regardless of import order
    if (!mongoose.Query.prototype.__otelWrapped) {
        mongoose.Query.prototype.__otelWrapped = true;
        const origExec = mongoose.Query.prototype.exec;
        mongoose.Query.prototype.exec = async function wrappedOtelQueryExec(...args) {
            const store = requestSpanStorage.getStore();
            if (!store) return origExec.apply(this, args);
            const startNs = process.hrtime.bigint();
            try {
                return await origExec.apply(this, args);
            } finally {
                const durMs = Math.round((Number(process.hrtime.bigint() - startNs) / 1e6) * 100) / 100;
                const modelName = this.model?.modelName || "Mongoose";
                const op = this.op || "query";
                store.dbTimeMs = Math.round((store.dbTimeMs + durMs) * 100) / 100;
                store.dbQueryCount += 1;
                if (store.childSpans.length < 30 && (durMs >= 3 || store.childSpans.length < 10)) {
                    store.childSpans.push({
                        spanId: Math.random().toString(16).slice(2, 18),
                        name: `db.${modelName}.${op}`,
                        kind: "db",
                        durationMs: durMs,
                        offsetMs: Math.round((Number(process.hrtime.bigint() - store.requestStartNs) / 1e6) * 100) / 100,
                        attributes: { model: modelName, operation: op },
                    });
                }
            }
        };
    }

    if (!mongoose.Aggregate.prototype.__otelWrapped) {
        mongoose.Aggregate.prototype.__otelWrapped = true;
        const origAggExec = mongoose.Aggregate.prototype.exec;
        mongoose.Aggregate.prototype.exec = async function wrappedOtelAggExec(...args) {
            const store = requestSpanStorage.getStore();
            if (!store) return origAggExec.apply(this, args);
            const startNs = process.hrtime.bigint();
            try {
                return await origAggExec.apply(this, args);
            } finally {
                const durMs = Math.round((Number(process.hrtime.bigint() - startNs) / 1e6) * 100) / 100;
                const modelName = this._model?.modelName || "Mongoose";
                store.dbTimeMs = Math.round((store.dbTimeMs + durMs) * 100) / 100;
                store.dbQueryCount += 1;
                if (store.childSpans.length < 30 && (durMs >= 3 || store.childSpans.length < 10)) {
                    store.childSpans.push({
                        spanId: Math.random().toString(16).slice(2, 18),
                        name: `db.${modelName}.aggregate`,
                        kind: "db",
                        durationMs: durMs,
                        offsetMs: Math.round((Number(process.hrtime.bigint() - store.requestStartNs) / 1e6) * 100) / 100,
                        attributes: { model: modelName, operation: "aggregate" },
                    });
                }
            }
        };
    }

    flushTimer = setInterval(() => {
        void flushOtelBuffer();
    }, 5000);
    flushTimer.unref?.();

    console.log(`[otel] OpenTelemetry tracer initialized (slow threshold: ${SLOW_REQUEST_THRESHOLD_MS}ms)`);
}

export function runWithOtelRequestSpan({ method, endpoint, requestId, userAgent }, fn) {
    if (!initialized) initOpenTelemetry();

    const span = tracer.startSpan(`${method} ${endpoint}`, {
        kind: SpanKind.SERVER,
        attributes: {
            "http.method": method,
            "http.route": endpoint,
            "corpilance.request_id": requestId || "",
            "user_agent.original": String(userAgent || "").slice(0, 120),
        },
    });

    const store = {
        span,
        traceId: span.spanContext().traceId,
        requestStartNs: process.hrtime.bigint(),
        dbTimeMs: 0,
        dbQueryCount: 0,
        childSpans: [],
    };

    const finish = ({ statusCode, workspaceId }) => {
        span.setAttribute("http.status_code", statusCode);
        span.setAttribute("corpilance.db_time_ms", store.dbTimeMs);
        span.setAttribute("corpilance.db_query_count", store.dbQueryCount);
        if (workspaceId) {
            span.setAttribute("corpilance.workspace_id", String(workspaceId));
        }
        if (store.childSpans.length > 0) {
            span.setAttribute("corpilance.child_spans", JSON.stringify(store.childSpans));
        }
        if (statusCode >= 500) {
            span.setStatus({ code: SpanStatusCode.ERROR });
        } else {
            span.setStatus({ code: SpanStatusCode.OK });
        }
        span.end();
    };

    return {
        traceId: store.traceId,
        finish,
        run: () => requestSpanStorage.run(store, fn),
    };
}

export async function getOtelTraceOverview({ minDurationMs = 0, limit = 50, onlySlow = true } = {}) {
    if (mongoose.connection?.readyState !== 1) {
        return { traces: [], summary: { totalSlow: 0, avgSlowMs: 0, maxMs: 0, avgDbMs: 0, thresholdMs: SLOW_REQUEST_THRESHOLD_MS } };
    }

    const filter = {};
    if (onlySlow && minDurationMs <= 0) {
        filter.isSlow = true;
    } else if (minDurationMs > 0) {
        filter.durationMs = { $gte: Number(minDurationMs) };
    }

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [traces, slowAgg] = await Promise.all([
        OtelTrace.find(filter)
            .sort({ timestamp: -1 })
            .limit(Math.min(100, Math.max(1, Number(limit) || 50)))
            .lean(),
        OtelTrace.aggregate([
            { $match: { isSlow: true, timestamp: { $gte: since24h } } },
            {
                $group: {
                    _id: null,
                    totalSlow: { $sum: 1 },
                    avgSlowMs: { $avg: "$durationMs" },
                    maxMs: { $max: "$durationMs" },
                    avgDbMs: { $avg: "$dbTimeMs" },
                },
            },
        ]),
    ]);

    const agg = slowAgg[0] || {};
    return {
        traces: traces.map((t) => ({
            id: t._id.toString(),
            traceId: t.traceId,
            spanId: t.spanId,
            method: t.method,
            endpoint: t.endpoint,
            statusCode: t.statusCode,
            durationMs: t.durationMs,
            dbTimeMs: t.dbTimeMs,
            dbQueryCount: t.dbQueryCount,
            isSlow: t.isSlow,
            childSpans: t.childSpans || [],
            timestamp: t.timestamp,
        })),
        summary: {
            totalSlow: agg.totalSlow || 0,
            avgSlowMs: Math.round((agg.avgSlowMs || 0) * 10) / 10,
            maxMs: Math.round((agg.maxMs || 0) * 10) / 10,
            avgDbMs: Math.round((agg.avgDbMs || 0) * 10) / 10,
            thresholdMs: SLOW_REQUEST_THRESHOLD_MS,
        },
    };
}
