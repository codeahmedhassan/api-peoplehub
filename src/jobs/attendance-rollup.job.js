// src/jobs/attendance-rollup.job.js
import cron from "node-cron";
import { runHourlyRollupSweep } from "../services/attendance/attendance.service.js";
import { ROLLUP_INTERVAL_CRON } from "../constants/attendance.js";
import { acquireDistributedLock } from "../services/queue/jobQueue.service.js";

/**
 * Starts the scheduled attendance rollup cron.
 * Called once at server boot from src/index.js.
 *
 * Runs every 5 minutes with a distributed cluster lock so multi-instance
 * deployments do not duplicate rollups across nodes.
 */
export function startAttendanceRollupJob() {
    const task = cron.schedule(ROLLUP_INTERVAL_CRON, async () => {
        try {
            const acquired = await acquireDistributedLock("attendance-rollup-sweep", 240_000);
            if (!acquired) return;
            const result = await runHourlyRollupSweep();
            if (result.workspacesProcessed > 0) {
                console.log(
                    `[attendance-rollup] processed ${result.workspacesProcessed}/${result.totalWorkspaces} workspaces`
                );
            }
        } catch (err) {
            console.error("[attendance-rollup] sweep failed:", err.message);
        }
    });

    console.log(
        `[attendance-rollup] scheduled (${ROLLUP_INTERVAL_CRON})`
    );

    return task;
}