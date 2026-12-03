import mongoose from "mongoose";

const { Schema, model } = mongoose;

const childSpanSchema = new Schema(
    {
        spanId: { type: String, required: true },
        name: { type: String, required: true },
        kind: { type: String, default: "internal" }, // db, s3, mail, handler
        durationMs: { type: Number, required: true },
        offsetMs: { type: Number, default: 0 },
        attributes: { type: Schema.Types.Mixed, default: {} },
    },
    { _id: false }
);

const otelTraceSchema = new Schema(
    {
        traceId: { type: String, required: true, index: true },
        spanId: { type: String, required: true },
        name: { type: String, required: true },
        method: { type: String, required: true, index: true },
        endpoint: { type: String, required: true, index: true },
        statusCode: { type: Number, required: true, index: true },
        durationMs: { type: Number, required: true, index: true },
        dbTimeMs: { type: Number, default: 0 },
        dbQueryCount: { type: Number, default: 0 },
        isSlow: { type: Boolean, default: false, index: true },
        workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", default: null },
        requestId: { type: String, default: "" },
        attributes: { type: Schema.Types.Mixed, default: {} },
        childSpans: { type: [childSpanSchema], default: [] },
        timestamp: { type: Date, default: Date.now },
    },
    { timestamps: false }
);

otelTraceSchema.index({ isSlow: 1, timestamp: -1 });
otelTraceSchema.index({ endpoint: 1, durationMs: -1 });
otelTraceSchema.index({ timestamp: 1 }, { expireAfterSeconds: 604800 }); // Retain traces 7 days

export const OtelTrace =
    mongoose.models.OtelTrace || model("OtelTrace", otelTraceSchema);
