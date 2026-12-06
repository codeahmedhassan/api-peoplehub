import cron from "node-cron";
import { autoApproveExpiredPendingWorkspaces } from "../services/workspace/verificationAutoApprove.service.js";
import { acquireDistributedLock } from "../services/queue/jobQueue.service.js";

/**
 * Checks pending workspaces every minute and automatically approves any
 * workspace whose Super Admin verification window elapsed without manual action.
 */
export function startWorkspaceAutoApproveJob() {
    const scheduleExpr = "* * * * *";

    const runSweep = async () => {
        try {
            const acquired = await acquireDistributedLock("workspace-auto-approve-sweep", 50_000);
            if (!acquired) return;
            const result = await autoApproveExpiredPendingWorkspaces();
            if (result.approvedCount > 0) {
                console.log(
                    `[workspace-auto-approve] Auto-approved ${result.approvedCount} pending workspace(s) via fail-safe.`
                );
            }
        } catch (err) {
            console.error("[workspace-auto-approve] sweep failed:", err?.message || err);
        }
    };

    const task = cron.schedule(scheduleExpr, runSweep);
    console.log(`[workspace-auto-approve] scheduled (${scheduleExpr})`);
    return task;
}
