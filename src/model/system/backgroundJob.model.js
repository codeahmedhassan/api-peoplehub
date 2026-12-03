import mongoose from "mongoose";

const { Schema, model } = mongoose;

const backgroundJobSchema = new Schema(
    {
        type: {
            type: String,
            required: true,
            index: true,
        },
        payload: {
            type: Schema.Types.Mixed,
            default: {},
        },
        status: {
            type: String,
            enum: ["pending", "processing", "completed", "failed"],
            default: "pending",
            index: true,
        },
        attempts: {
            type: Number,
            default: 0,
        },
        maxAttempts: {
            type: Number,
            default: 3,
        },
        runAt: {
            type: Date,
            default: Date.now,
            index: true,
        },
        lockedBy: {
            type: String,
            default: null,
        },
        lockedAt: {
            type: Date,
            default: null,
        },
        completedAt: {
            type: Date,
            default: null,
        },
        lastError: {
            type: String,
            default: "",
        },
    },
    { timestamps: true }
);

backgroundJobSchema.index({ status: 1, runAt: 1 });
// Automatically expire completed/failed job logs after 7 days
backgroundJobSchema.index({ createdAt: 1 }, { expireAfterSeconds: 604800 });

export const BackgroundJob =
    mongoose.models.BackgroundJob || model("BackgroundJob", backgroundJobSchema);
