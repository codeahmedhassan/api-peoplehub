import { platformAnalyticsService } from "../../services/observability/platformAnalytics.service.js";
import { errorTracker } from "../../services/observability/errorTracker.service.js";
import { apmService } from "../../services/observability/apm.service.js";
import { logger } from "../../services/observability/structuredLogger.service.js";
import { aiDataIntelligenceService } from "../../services/observability/aiDataIntelligence.service.js";
import { getOtelTraceOverview } from "../../observability/otel.js";
import { getRumAnalytics } from "../../services/observability/rum.service.js";
import { getQueueStats } from "../../services/queue/jobQueue.service.js";
import { getCacheBackendStatus } from "../../services/cache/cache.service.js";
import { ApiError } from "../../utils/ApiError.js";

/**
 * Super Admin Overview: Combined platform analytics and health
 */
export async function getObservabilityOverviewController(_req, res, next) {
    try {
        const [platformOverview, errorSummary, apmRealtime] = await Promise.all([
            platformAnalyticsService.getPlatformOverview(),
            errorTracker.getDashboardSummary(),
            apmService.getRealtimeTelemetry(),
        ]);

        res.json({
            success: true,
            data: {
                platform: platformOverview,
                errors: errorSummary,
                apm: apmRealtime,
            },
        });
    } catch (err) {
        next(err);
    }
}

/**
 * Error Tracking: List & summary
 */
export async function getErrorsListController(req, res, next) {
    try {
        const { status, severity, search, page, limit } = req.query;
        const result = await errorTracker.listErrors({
            status,
            severity,
            search,
            page: parseInt(page || "1", 10),
            limit: parseInt(limit || "20", 10),
        });
        res.json({ success: true, data: result });
    } catch (err) {
        next(err);
    }
}

export async function getErrorDetailController(req, res, next) {
    try {
        const { fingerprint } = req.params;
        const error = await errorTracker.getErrorDetail(fingerprint);
        if (!error) {
            throw ApiError.notFound("Error fingerprint not found");
        }
        res.json({ success: true, data: error });
    } catch (err) {
        next(err);
    }
}

export async function updateErrorStatusController(req, res, next) {
    try {
        const { fingerprint } = req.params;
        const { status, resolutionNotes } = req.body;
        if (!status || !["unresolved", "investigating", "resolved", "ignored"].includes(status)) {
            throw ApiError.badRequest("Invalid status provided");
        }

        const adminIdentifier = req.superAdmin?.email || "SuperAdmin";
        const updated = await errorTracker.updateErrorStatus(
            fingerprint,
            status,
            adminIdentifier,
            resolutionNotes || ""
        );

        if (!updated) {
            throw ApiError.notFound("Error record not found");
        }

        res.json({ success: true, data: updated });
    } catch (err) {
        next(err);
    }
}

/**
 * APM: Real-time & historical
 */
export async function getApmRealtimeController(_req, res, next) {
    try {
        const data = await apmService.getRealtimeTelemetry();
        res.json({ success: true, data });
    } catch (err) {
        next(err);
    }
}

export async function getApmHistoryController(req, res, next) {
    try {
        const hours = parseInt(req.query.hours || "24", 10);
        const data = await apmService.getHistoricalSnapshots(hours);
        res.json({ success: true, data });
    } catch (err) {
        next(err);
    }
}

export async function getApmSlowEndpointsController(req, res, next) {
    try {
        const limit = parseInt(req.query.limit || "10", 10);
        const data = await apmService.getSlowestEndpoints(limit);
        res.json({ success: true, data });
    } catch (err) {
        next(err);
    }
}

/**
 * Structured Logs Explorer
 */
export async function getStructuredLogsController(req, res, next) {
    try {
        const { level, search, requestId, workspaceId, module, startDate, endDate, page, limit } = req.query;
        const result = await logger.queryLogs({
            level,
            search,
            requestId,
            workspaceId,
            module,
            startDate,
            endDate,
            page: parseInt(page || "1", 10),
            limit: parseInt(limit || "50", 10),
        });
        res.json({ success: true, data: result });
    } catch (err) {
        next(err);
    }
}

/**
 * AI Data Intelligence
 */
export async function listAiDatasetsController(_req, res, next) {
    try {
        const datasets = await aiDataIntelligenceService.listDatasets();
        res.json({ success: true, data: datasets });
    } catch (err) {
        next(err);
    }
}

export async function generateAiDatasetController(req, res, next) {
    try {
        const { datasetName, version = "v1.0" } = req.body;
        let record = null;

        switch (datasetName) {
            case "attendance_anomalies":
                record = await aiDataIntelligenceService.extractAttendanceAnomalies(version);
                break;
            case "payroll_anomalies":
                record = await aiDataIntelligenceService.extractPayrollAnomalies(version);
                break;
            case "workforce_forecast":
                record = await aiDataIntelligenceService.extractWorkforceForecast(version);
                break;
            case "leave_trends":
                record = await aiDataIntelligenceService.extractLeaveTrends(version);
                break;
            case "attrition_research":
                record = await aiDataIntelligenceService.extractAttritionResearch(version);
                break;
            default:
                throw ApiError.badRequest(`Unknown dataset name: ${datasetName}`);
        }

        res.json({ success: true, data: record });
    } catch (err) {
        next(err);
    }
}

export async function exportAiDatasetJsonlController(req, res, next) {
    try {
        const { name } = req.params;
        const jsonlContent = await aiDataIntelligenceService.exportDatasetJsonl(name);
        res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${name}_export.jsonl"`);
        res.setHeader("Transfer-Encoding", "chunked");

        const lines = String(jsonlContent || "").split("\n");
        for (let i = 0; i < lines.length; i++) {
            const suffix = i < lines.length - 1 ? "\n" : "";
            res.write(lines[i] + suffix);
        }
        res.end();
    } catch (err) {
        next(err);
    }
}

/**
 * OpenTelemetry Slow Request Traces
 */
export async function getOtelTracesController(req, res, next) {
    try {
        const { minDurationMs = 0, limit = 50, onlySlow = "true" } = req.query;
        const data = await getOtelTraceOverview({
            minDurationMs: Number(minDurationMs) || 0,
            limit: Number(limit) || 50,
            onlySlow: onlySlow !== "false",
        });
        res.json({ success: true, data });
    } catch (err) {
        next(err);
    }
}

/**
 * Real User Monitoring (Core Web Vitals)
 */
export async function getRumAnalyticsController(req, res, next) {
    try {
        const { hours = 24, app = "all" } = req.query;
        const data = await getRumAnalytics({
            hours: Number(hours) || 24,
            app,
        });
        res.json({ success: true, data });
    } catch (err) {
        next(err);
    }
}

/**
 * Runtime Infrastructure Status (Redis Cache, Background Job Queue)
 */
export async function getInfraStatusController(_req, res, next) {
    try {
        const [queue, cache] = await Promise.all([
            getQueueStats(),
            Promise.resolve(getCacheBackendStatus()),
        ]);
        res.json({ success: true, data: { queue, cache } });
    } catch (err) {
        next(err);
    }
}

/**
 * Stream live AI Platform & Performance Insights token by token over SSE
 */
export async function streamAiInsightsController(req, res) {
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    let closed = false;
    req.on("close", () => {
        closed = true;
    });

    try {
        const [overview, traces, rum, datasets] = await Promise.all([
            platformAnalyticsService.getPlatformOverview().catch(() => null),
            getOtelTraceOverview({ limit: 10, onlySlow: true }).catch(() => null),
            getRumAnalytics({ hours: 24 }).catch(() => null),
            aiDataIntelligenceService.listDatasets().catch(() => []),
        ]);

        const slowestEp = traces?.traces?.[0]?.endpoint || "none recorded";
        const slowestMs = traces?.traces?.[0]?.durationMs ?? 0;
        const lcpP75 = rum?.vitals?.LCP?.p75 ?? 0;
        const totalOrgs = overview?.totalWorkspaces ?? overview?.totalOrganizations ?? 0;
        const totalEmps = overview?.totalEmployees ?? 0;

        const narrative = [
            `Platform Intelligence Summary: Tracking ${totalOrgs} organizations and ${totalEmps} active employees.`,
            `\n\nBackend Telemetry (OpenTelemetry): ${traces?.summary?.totalSlow || 0} slow requests flagged over ${traces?.summary?.thresholdMs || 200}ms in the last 24h.`,
            slowestMs > 0
                ? ` Highest latency route is ${slowestEp} at ${slowestMs}ms (avg DB time ${traces?.summary?.avgDbMs || 0}ms).`
                : ` All sampled API routes are currently operating below slow-trace thresholds.`,
            `\n\nFrontend Real User Speed (RUM): ${rum?.totalSamples || 0} Core Web Vitals samples collected.`,
            lcpP75 > 0
                ? ` 75th-percentile LCP is ${lcpP75}ms (${rum?.vitals?.LCP?.goodPercent || 0}% rated Good) and INP P75 is ${rum?.vitals?.INP?.p75 || 0}ms.`
                : ` Collect Web Vitals as users navigate Landing, Admin, and Super Admin portals.`,
            `\n\nAI Datasets Ready: ${Array.isArray(datasets) ? datasets.length : 0} anomaly/forecast models indexed for JSONL streaming export.`,
        ].join("");

        const tokens = narrative.match(/\S+\s*|\n+/g) || [narrative];
        for (const token of tokens) {
            if (closed) break;
            res.write(`data: ${JSON.stringify({ token, done: false })}\n\n`);
            await new Promise((r) => setTimeout(r, 25));
        }

        if (!closed) {
            res.write(`data: ${JSON.stringify({ token: "", done: true })}\n\n`);
            res.end();
        }
    } catch (err) {
        if (!closed) {
            res.write(`data: ${JSON.stringify({ error: err.message || "Stream interrupted", done: true })}\n\n`);
            res.end();
        }
    }
}
