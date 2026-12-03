// src/config/observabilityFlag.js
/**
 * Controls whether observability telemetry (APM metrics/snapshots, structured logs,
 * system errors, analytics events, OTel traces, and RUM vitals) persists to MongoDB.
 *
 * Defaults to OFF (false) to conserve MongoDB Atlas free-tier storage.
 * Set ENABLE_OBSERVABILITY_DB_WRITES=true in api/.env to re-enable persistence later.
 */
export function isObservabilityDbEnabled() {
    return String(process.env.ENABLE_OBSERVABILITY_DB_WRITES || "").trim().toLowerCase() === "true";
}
