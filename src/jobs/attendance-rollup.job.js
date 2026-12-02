// src/jobs/attendance-rollup.job.js
import cron from "node-cron";
import { runHourlyRollupSweep } from "../services/attendance/attendance.service.js";
import { ROLLUP_INTERVAL_CRON } from "../constants/attendance.js";

/**
 * Starts the scheduled attendance rollup cron.
 * Called once at server boot from src/index.js.
 *
 * Runs every 5 minutes. For each workspace:
 *  - Checks if its local midnight has passed since last processed (past days rollup).
 *  - Checks if its configured endOfDayTime / autoAbsentTime has passed today (same-day auto-absent).
 */
export function startAttendanceRollupJob() {
    const task = cron.schedule(ROLLUP_INTERVAL_CRON, async () => {
        try {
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