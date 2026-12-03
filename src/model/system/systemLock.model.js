import mongoose from "mongoose";

const { Schema, model } = mongoose;

const systemLockSchema = new Schema(
    {
        _id: { type: String, required: true },
        holder: { type: String, required: true },
        expiresAt: { type: Date, required: true, index: true },
    },
    { timestamps: true }
);

export const SystemLock =
    mongoose.models.SystemLock || model("SystemLock", systemLockSchema);
