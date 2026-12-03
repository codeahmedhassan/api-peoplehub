import mongoose from "mongoose";

const { Schema, model } = mongoose;

const rumMetricSchema = new Schema(
    {
        app: {
            type: String,
            enum: ["admin", "landing", "super-admin"],
            required: true,
            index: true,
        },
        route: { type: String, required: true, index: true },
        metric: {
            type: String,
            enum: ["LCP", "INP", "CLS", "FCP", "TTFB"],
            required: true,
            index: true,
        },
        value: { type: Number, required: true },
        rating: {
            type: String,
            enum: ["good", "needs-improvement", "poor"],
            default: "good",
            index: true,
        },
        effectiveType: { type: String, default: "unknown", index: true }, // 4g, 3g, 2g, slow-2g
        rttMs: { type: Number, default: null },
        downlinkMbps: { type: Number, default: null },
        deviceMemoryGb: { type: Number, default: null },
        viewportWidth: { type: Number, default: null },
        timestamp: { type: Date, default: Date.now },
    },
    { timestamps: false }
);

rumMetricSchema.index({ app: 1, metric: 1, timestamp: -1 });
rumMetricSchema.index({ route: 1, metric: 1, timestamp: -1 });
rumMetricSchema.index({ timestamp: 1 }, { expireAfterSeconds: 1209600 }); // Retain 14 days

export const RumMetric =
    mongoose.models.RumMetric || model("RumMetric", rumMetricSchema);
