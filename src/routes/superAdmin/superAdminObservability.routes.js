import { Router } from "express";
import { requireSuperAdminAuth } from "../../middleware/superAdmin/superAdmin.middleware.js";
import {
    getObservabilityOverviewController,
    getErrorsListController,
    getErrorDetailController,
    updateErrorStatusController,
    getApmRealtimeController,
    getApmHistoryController,
    getApmSlowEndpointsController,
    getStructuredLogsController,
    listAiDatasetsController,
    generateAiDatasetController,
    exportAiDatasetJsonlController,
    getOtelTracesController,
    getRumAnalyticsController,
    getInfraStatusController,
    streamAiInsightsController,
} from "../../controllers/superAdmin/superAdminObservability.controller.js";

const router = Router();

// Strict Super Admin Authentication for all observability endpoints
router.use(requireSuperAdminAuth);

// Overview
router.get("/overview", getObservabilityOverviewController);

// Error Tracking
router.get("/errors", getErrorsListController);
router.get("/errors/:fingerprint", getErrorDetailController);
router.patch("/errors/:fingerprint/status", updateErrorStatusController);

// APM & Telemetry
router.get("/apm/realtime", getApmRealtimeController);
router.get("/apm/history", getApmHistoryController);
router.get("/apm/slow-endpoints", getApmSlowEndpointsController);

// OpenTelemetry Slow Traces, RUM Web Vitals, Queue & Cache Infrastructure
router.get("/traces", getOtelTracesController);
router.get("/rum", getRumAnalyticsController);
router.get("/infra", getInfraStatusController);

// Structured Logs Explorer
router.get("/logs", getStructuredLogsController);

// AI Data Intelligence & Token-by-Token SSE Stream
router.get("/ai/datasets", listAiDatasetsController);
router.post("/ai/datasets/generate", generateAiDatasetController);
router.get("/ai/datasets/:name/export", exportAiDatasetJsonlController);
router.get("/ai/stream", streamAiInsightsController);

export default router;
