import mongoose from "mongoose";

const checklistItemSchema = new mongoose.Schema(
    {
        id: { type: String, required: true, trim: true },
        text: { type: String, required: true, trim: true, maxlength: 400 },
        done: { type: Boolean, default: false },
    },
    { _id: false }
);

const noteSchema = new mongoose.Schema(
    {
        workspace: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Workspace",
            default: null,
            index: true,
        },
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            index: true,
        },
        title: {
            type: String,
            required: true,
            trim: true,
            maxlength: 240,
        },
        content: {
            type: String,
            trim: true,
            default: "",
            maxlength: 15000,
        },
        category: {
            type: String,
            enum: ["Future Plan", "Task", "Meeting Follow-up", "Idea", "Reminder"],
            default: "Future Plan",
        },
        priority: {
            type: String,
            enum: ["low", "medium", "high"],
            default: "medium",
        },
        // YYYY-MM-DD date string used to place synced items on the Dashboard Tasks & Agenda calendar
        targetDate: {
            type: String,
            trim: true,
            default: "",
            index: true,
        },
        syncToDashboard: {
            type: Boolean,
            default: true,
            index: true,
        },
        completed: {
            type: Boolean,
            default: false,
        },
        completedAt: {
            type: Date,
            default: null,
        },
        pinned: {
            type: Boolean,
            default: false,
        },
        color: {
            type: String,
            enum: ["slate", "blue", "lime", "amber", "rose"],
            default: "slate",
        },
        checklist: {
            type: [checklistItemSchema],
            default: [],
        },
        clientKey: {
            type: String,
            trim: true,
            default: "",
        },
        deletedAt: {
            type: Date,
            default: null,
            index: true,
        },
    },
    {
        timestamps: true,
    }
);

noteSchema.index({ user: 1, deletedAt: 1, pinned: -1, updatedAt: -1 });
noteSchema.index({ user: 1, clientKey: 1 }, { sparse: true });

export const Note = mongoose.models.Note || mongoose.model("Note", noteSchema);
