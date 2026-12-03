// api/scripts/cleanup_observability_collections.js
// Frees MongoDB Atlas storage occupied by telemetry/logging collections ONLY.
// Usage:
//   Preview (safe dry-run): node --env-file=api/.env api/scripts/cleanup_observability_collections.js
//   Execute cleanup:        node --env-file=api/.env api/scripts/cleanup_observability_collections.js --confirm

import mongoose from "mongoose";

const TARGET_COLLECTIONS = [
    "apm_metrics",
    "apm_snapshots",
    "structured_logs",
    "system_errors",
    "oteltraces",
    "rummetrics",
    "analytics_events",
    "analytics_outbox",
    "ai_dataset_records",
];

const confirmed = process.argv.includes("--confirm");
const mongoUri = process.env.MONGODB_URI;

if (!mongoUri) {
    console.error("Error: MONGODB_URI environment variable is missing. Run with --env-file=api/.env");
    process.exit(1);
}

await mongoose.connect(mongoUri);
const db = mongoose.connection.db;

try {
    const existingInfos = await db.listCollections().toArray();
    const existingSet = new Set(existingInfos.map((c) => c.name));

    let totalReclaimedBytes = 0;

    for (const name of TARGET_COLLECTIONS) {
        if (!existingSet.has(name)) {
            console.log(`- ${name}: not present (0 docs)`);
            continue;
        }

        const coll = db.collection(name);
        const count = await coll.countDocuments();
        let sizeBytes = 0;
        try {
            const stats = await db.command({ collStats: name });
            sizeBytes = (stats.storageSize || 0) + (stats.totalIndexSize || 0);
        } catch {
            // collStats may not be supported on all serverless tiers; fallback cleanly
        }
        const sizeMb = (sizeBytes / (1024 * 1024)).toFixed(2);
        totalReclaimedBytes += sizeBytes;

        if (confirmed) {
            await coll.drop();
            console.log(`✓ Dropped "${name}" (${count} docs, ~${sizeMb} MB reclaimed)`);
        } else {
            console.log(`[DRY RUN] Would drop "${name}" (${count} docs, ~${sizeMb} MB)`);
        }
    }

    const totalMb = (totalReclaimedBytes / (1024 * 1024)).toFixed(2);
    if (confirmed) {
        console.log(`\nCleanup complete. Reclaimed approximately ${totalMb} MB.`);
    } else {
        console.log(`\nDry run complete (~${totalMb} MB reclaimable). Re-run with --confirm to delete these telemetry collections.`);
    }
} finally {
    await mongoose.disconnect();
}
