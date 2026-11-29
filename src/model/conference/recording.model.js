// src/model/conference/recording.model.js
import mongoose from "mongoose";

const { Schema, model } = mongoose;

const recordingChunkSchema = new Schema(
    {
        index: { type: Number, required: true },
        s3Key: { type: String, required: true },
        size: { type: Number, required: true },
        offsetStart: { type: Number, required: true },
        offsetEnd: { type: Number, required: true },
        iv: { type: String, required: true },
        authTag: { type: String, required: true },
    },
    { _id: false }
);

const conferenceRecordingSchema = new Schema(
    {
        workspace: {
            type: Schema.Types.ObjectId,
            ref: "Workspace",
            required: true,
            index: true,
        },
        conference: {
            type: Schema.Types.ObjectId,
            ref: "Conference",
            required: true,
            index: true,
        },
        roomCode: {
            type: String,
            required: true,
            trim: true,
            lowercase: true,
            index: true,
        },
        title: {
            type: String,
            required: true,
            trim: true,
            maxlength: 180,
        },
        recordedBy: {
            type: Schema.Types.ObjectId,
            ref: "User",
            required: true,
            index: true,
        },
        mimeType: {
            type: String,
            default: "video/webm",
        },
        status: {
            type: String,
            enum: ["recording", "ready", "failed"],
            default: "recording",
            index: true,
        },
        stopReason: {
            type: String,
            enum: ["", "manual", "storage_full", "host_ended"],
            default: "",
        },
        fileSize: {
            type: Number,
            default: 0,
        },
        durationSec: {
            type: Number,
            default: 0,
        },
        chunks: {
            type: [recordingChunkSchema],
            default: [],
        },
        wrappedDek: {
            type: String,
            required: true,
        },
        kekVersion: {
            type: Number,
            default: 1,
        },
        endedAt: {
            type: Date,
            default: null,
        },
    },
    { timestamps: true }
);

conferenceRecordingSchema.index({ workspace: 1, createdAt: -1 });
conferenceRecordingSchema.index({ workspace: 1, conference: 1, createdAt: -1 });

export const ConferenceRecording = model("ConferenceRecording", conferenceRecordingSchema);
