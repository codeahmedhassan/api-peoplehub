// src/model/conference/conference.model.js
import mongoose from "mongoose";

const { Schema, model } = mongoose;

const conferenceSchema = new Schema(
    {
        workspace: {
            type: Schema.Types.ObjectId,
            ref: "Workspace",
            required: true,
            index: true,
        },
        roomCode: {
            type: String,
            required: true,
            unique: true,
            trim: true,
            lowercase: true,
            index: true,
        },
        title: {
            type: String,
            required: true,
            trim: true,
            maxlength: 140,
        },
        description: {
            type: String,
            trim: true,
            default: "",
            maxlength: 500,
        },
        host: {
            type: Schema.Types.ObjectId,
            ref: "User",
            required: true,
            index: true,
        },
        conversation: {
            type: Schema.Types.ObjectId,
            ref: "Conversation",
            default: null,
            index: true,
        },
        invitedUsers: [
            {
                type: Schema.Types.ObjectId,
                ref: "User",
            },
        ],
        allowAllWorkspace: {
            type: Boolean,
            default: false,
        },
        status: {
            type: String,
            enum: ["scheduled", "live", "ended"],
            default: "live",
            index: true,
        },
        scheduledFor: {
            type: Date,
            default: null,
        },
        startedAt: {
            type: Date,
            default: Date.now,
        },
        endedAt: {
            type: Date,
            default: null,
        },
        activeParticipantIds: [
            {
                type: Schema.Types.ObjectId,
                ref: "User",
            },
        ],
        maxConcurrentReached: {
            type: Number,
            default: 0,
        },
        settings: {
            muteOnEntry: { type: Boolean, default: false },
            allowScreenShare: { type: Boolean, default: true },
            allowInCallChat: { type: Boolean, default: true },
            allowParticipantRecording: { type: Boolean, default: false },
        },
    },
    { timestamps: true }
);

conferenceSchema.index({ workspace: 1, status: 1, createdAt: -1 });
conferenceSchema.index({ workspace: 1, host: 1, createdAt: -1 });
conferenceSchema.index({ workspace: 1, invitedUsers: 1, status: 1 });

export const Conference = model("Conference", conferenceSchema);
