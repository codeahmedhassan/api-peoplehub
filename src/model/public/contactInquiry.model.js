import mongoose from "mongoose";

const { Schema, model } = mongoose;

const contactInquirySchema = new Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
            maxlength: 120,
        },
        email: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
            maxlength: 254,
            index: true,
        },
        company: {
            type: String,
            required: true,
            trim: true,
            maxlength: 160,
        },
        companySize: {
            type: String,
            default: "Not specified",
            trim: true,
            maxlength: 60,
        },
        topic: {
            type: String,
            required: true,
            trim: true,
            maxlength: 120,
        },
        message: {
            type: String,
            required: true,
            trim: true,
            maxlength: 4000,
        },
        status: {
            type: String,
            enum: ["new", "in_progress", "resolved", "archived"],
            default: "new",
            index: true,
        },
        adminNotes: {
            type: String,
            default: "",
            trim: true,
            maxlength: 2000,
        },
        ipAddress: {
            type: String,
            default: "",
            trim: true,
        },
        handledBy: {
            type: Schema.Types.ObjectId,
            ref: "SuperAdmin",
            default: null,
        },
        handledAt: {
            type: Date,
            default: null,
        },
    },
    { timestamps: true }
);

contactInquirySchema.index({ status: 1, createdAt: -1 });
contactInquirySchema.index({ createdAt: -1 });

export const ContactInquiry = model("ContactInquiry", contactInquirySchema);
