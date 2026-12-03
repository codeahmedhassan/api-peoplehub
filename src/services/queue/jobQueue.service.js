// src/services/queue/jobQueue.service.js
import os from "node:os";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { BackgroundJob } from "../../model/system/backgroundJob.model.js";
import { SystemLock } from "../../model/system/systemLock.model.js";

const INSTANCE_ID = `${os.hostname()}-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
const POLL_INTERVAL_MS = 3000;
const CONCURRENCY = 4;

const handlers = new Map();
let workerTimer = null;
let activeJobs = 0;

export function registerJobHandler(type, fn) {
    handlers.set(type, fn);
}

/**
 * Enqueue a slow/asynchronous job so HTTP requests return immediately.
 * Falls back cleanly to background setImmediate if MongoDB isn't connected yet.
 */
export async function enqueueJob(type, payload = {}, { delayMs = 0, maxAttempts = 3 } = {}) {
    if (mongoose.connection?.readyState !== 1) {
        const handler = handlers.get(type);
        if (handler) {
            setTimeout(() => {
                Promise.resolve(handler(payload)).catch((err) => {
                    console.error(`[jobQueue] fallback ${type} failed:`, err.message);
                });
            }, delayMs).unref?.();
        }
        return { queued: false, fallback: true };
    }

    const runAt = delayMs > 0 ? new Date(Date.now() + delayMs) : new Date();
    const doc = await BackgroundJob.create({
        type,
        payload,
        status: "pending",
        attempts: 0,
        maxAttempts,
        runAt,
    });

    if (delayMs <= 0) {
        setImmediate(() => {
            void drainQueue();
        });
    }

    return { queued: true, jobId: doc._id.toString() };
}

async function processOneJob() {
    if (activeJobs >= CONCURRENCY || mongoose.connection?.readyState !== 1) {
        return false;
    }

    const now = new Date();
    const staleLockBefore = new Date(now.getTime() - 120_000);

    const job = await BackgroundJob.findOneAndUpdate(
        {
            $or: [
                { status: "pending", runAt: { $lte: now } },
                { status: "processing", lockedAt: { $lt: staleLockBefore } },
            ],
        },
        {
            $set: {
                status: "processing",
                lockedBy: INSTANCE_ID,
                lockedAt: now,
            },
            $inc: { attempts: 1 },
        },
        {
            sort: { runAt: 1 },
            new: true,
        }
    );

    if (!job) return false;

    activeJobs += 1;
    try {
        const handler = handlers.get(job.type);
        if (!handler) {
            throw new Error(`No handler registered for job type "${job.type}"`);
        }
        await handler(job.payload || {});
        await BackgroundJob.updateOne(
            { _id: job._id },
            {
                $set: {
                    status: "completed",
                    completedAt: new Date(),
                    lastError: "",
                },
            }
        );
    } catch (err) {
        const shouldRetry = job.attempts < job.maxAttempts;
        const backoffMs = Math.min(60_000, Math.pow(2, job.attempts) * 2000);
        await BackgroundJob.updateOne(
            { _id: job._id },
            {
                $set: {
                    status: shouldRetry ? "pending" : "failed",
                    runAt: new Date(Date.now() + backoffMs),
                    lockedBy: null,
                    lockedAt: null,
                    lastError: String(err?.message || err || "Unknown job error").slice(0, 500),
                },
            }
        );
    } finally {
        activeJobs = Math.max(0, activeJobs - 1);
    }

    return true;
}

export async function drainQueue() {
    if (mongoose.connection?.readyState !== 1) return;
    while (activeJobs < CONCURRENCY) {
        const processed = await processOneJob().catch(() => false);
        if (!processed) break;
    }
}

/**
 * Acquire an atomic cluster-wide distributed lock (MongoDB lease).
 * Prevents cron tasks from running simultaneously across multiple load-balanced app instances.
 */
export async function acquireDistributedLock(lockName, ttlMs = 240_000) {
    if (mongoose.connection?.readyState !== 1) return true;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs);
    try {
        const doc = await SystemLock.findOneAndUpdate(
            {
                _id: lockName,
                $or: [{ expiresAt: { $lte: now } }, { holder: INSTANCE_ID }],
            },
            {
                $set: { holder: INSTANCE_ID, expiresAt },
            },
            { upsert: true, new: true }
        );
        return doc?.holder === INSTANCE_ID;
    } catch {
        // Duplicate key race cleanly indicates another worker instance won the lock
        return false;
    }
}

export async function getQueueStats() {
    if (mongoose.connection?.readyState !== 1) {
        return { pending: 0, processing: 0, completedLast24h: 0, failedLast24h: 0, activeWorkers: 0 };
    }
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [pending, processing, completedLast24h, failedLast24h] = await Promise.all([
        BackgroundJob.countDocuments({ status: "pending" }),
        BackgroundJob.countDocuments({ status: "processing" }),
        BackgroundJob.countDocuments({ status: "completed", completedAt: { $gte: since } }),
        BackgroundJob.countDocuments({ status: "failed", updatedAt: { $gte: since } }),
    ]);
    return {
        instanceId: INSTANCE_ID,
        pending,
        processing,
        completedLast24h,
        failedLast24h,
        activeWorkers: activeJobs,
    };
}

export function startBackgroundQueueWorker() {
    // Register default workers cleanly via lazy imports
    registerJobHandler("send_mail", async (payload) => {
        const { sendMailDirect } = await import("../../config/mailer.js");
        await sendMailDirect(payload);
    });

    registerJobHandler("delete_s3_keys", async ({ keys = [] }) => {
        if (!Array.isArray(keys) || keys.length === 0) return;
        const { deleteEncryptedBlob } = await import("../storage/s3.service.js");
        await Promise.allSettled(keys.map((k) => deleteEncryptedBlob(k)));
    });

    registerJobHandler("storage_sync", async () => {
        const { syncAllWorkspacesStorage } = await import("../workspace/plan.service.js");
        await syncAllWorkspacesStorage();
    });

    if (workerTimer) return;
    workerTimer = setInterval(() => {
        void drainQueue();
    }, POLL_INTERVAL_MS);
    workerTimer.unref?.();
    console.log(`[job-queue] background worker started (${INSTANCE_ID})`);
}

export function stopBackgroundQueueWorker() {
    if (workerTimer) {
        clearInterval(workerTimer);
        workerTimer = null;
    }
}
