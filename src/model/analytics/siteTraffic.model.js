import mongoose from "mongoose";

const { Schema, model } = mongoose;

const pageViewEventSchema = new Schema(
    {
        app: {
            type: String,
            enum: ["landing", "admin"],
            required: true,
            index: true,
        },
        path: {
            type: String,
            required: true,
            trim: true,
            maxlength: 300,
            index: true,
        },
        title: {
            type: String,
            default: "",
            trim: true,
            maxlength: 200,
        },
        referrer: {
            type: String,
            default: "",
            trim: true,
            maxlength: 500,
        },
        visitorId: {
            type: String,
            required: true,
            trim: true,
            maxlength: 80,
            index: true,
        },
        sessionId: {
            type: String,
            required: true,
            trim: true,
            maxlength: 80,
            index: true,
        },
        userId: {
            type: Schema.Types.ObjectId,
            ref: "User",
            default: null,
            index: true,
        },
        userEmail: {
            type: String,
            default: "",
            trim: true,
            maxlength: 254,
        },
        device: {
            type: String,
            default: "Desktop",
            maxlength: 40,
        },
        browser: {
            type: String,
            default: "Web Browser",
            maxlength: 60,
        },
        os: {
            type: String,
            default: "Unknown OS",
            maxlength: 60,
        },
        ipAddress: {
            type: String,
            default: "",
            maxlength: 64,
        },
    },
    { timestamps: { createdAt: true, updatedAt: false } }
);

pageViewEventSchema.index({ createdAt: -1 });
pageViewEventSchema.index({ app: 1, path: 1, createdAt: -1 });
pageViewEventSchema.index({ sessionId: 1, path: 1, createdAt: -1 });

const liveVisitorSchema = new Schema(
    {
        sessionId: {
            type: String,
            required: true,
            unique: true,
            trim: true,
            maxlength: 80,
        },
        visitorId: {
            type: String,
            required: true,
            trim: true,
            maxlength: 80,
            index: true,
        },
        app: {
            type: String,
            enum: ["landing", "admin"],
            required: true,
            index: true,
        },
        currentPath: {
            type: String,
            default: "/",
            trim: true,
            maxlength: 300,
        },
        pageTitle: {
            type: String,
            default: "",
            trim: true,
            maxlength: 200,
        },
        userId: {
            type: Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
        userName: {
            type: String,
            default: "",
            trim: true,
            maxlength: 120,
        },
        userEmail: {
            type: String,
            default: "",
            trim: true,
            maxlength: 254,
        },
        device: {
            type: String,
            default: "Desktop",
            maxlength: 40,
        },
        browser: {
            type: String,
            default: "Web Browser",
            maxlength: 60,
        },
        os: {
            type: String,
            default: "Unknown OS",
            maxlength: 60,
        },
        ipAddress: {
            type: String,
            default: "",
            maxlength: 64,
        },
        lastSeenAt: {
            type: Date,
            default: Date.now,
            index: true,
        },
    },
    { timestamps: true }
);

liveVisitorSchema.index({ lastSeenAt: -1, visitorId: 1 });

export const PageViewEvent = model("PageViewEvent", pageViewEventSchema);
export const LiveVisitor = model("LiveVisitor", liveVisitorSchema);
