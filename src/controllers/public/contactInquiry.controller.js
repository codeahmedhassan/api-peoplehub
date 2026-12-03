import mongoose from "mongoose";
import { ContactInquiry } from "../../model/public/contactInquiry.model.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { ApiResponse } from "../../utils/ApiResponse.js";
import { ApiError } from "../../utils/ApiError.js";
import { escapeRegex } from "../../utils/security.js";

const VALID_STATUSES = new Set(["new", "in_progress", "resolved", "archived"]);

export const superAdminListContactsController = asyncHandler(async (req, res) => {
    const status = String(req.query?.status || "all").trim();
    const search = String(req.query?.search || "").trim();
    const page = Math.max(1, Number(req.query?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query?.limit) || 25));
    const skip = (page - 1) * limit;

    const filter = {};
    if (status && status !== "all" && VALID_STATUSES.has(status)) {
        filter.status = status;
    }
    if (search) {
        const rx = new RegExp(escapeRegex(search), "i");
        filter.$or = [
            { name: rx },
            { email: rx },
            { company: rx },
            { topic: rx },
            { message: rx },
        ];
    }

    const [contacts, total, aggStats] = await Promise.all([
        ContactInquiry.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        ContactInquiry.countDocuments(filter),
        ContactInquiry.aggregate([
            { $group: { _id: "$status", count: { $sum: 1 } } },
        ]),
    ]);

    const counts = { new: 0, in_progress: 0, resolved: 0, archived: 0 };
    for (const row of aggStats) {
        if (row?._id && Object.prototype.hasOwnProperty.call(counts, row._id)) {
            counts[row._id] = row.count || 0;
        }
    }

    const stats = {
        totalAll: counts.new + counts.in_progress + counts.resolved + counts.archived,
        newCount: counts.new,
        inProgress: counts.in_progress,
        resolved: counts.resolved,
        archived: counts.archived,
    };

    return res.status(200).json(
        new ApiResponse(
            200,
            {
                contacts: contacts.map((c) => ({ ...c, id: c._id.toString() })),
                total,
                page,
                limit,
                totalPages: Math.max(1, Math.ceil(total / limit)),
                stats,
            },
            "Contact inquiries loaded"
        )
    );
});

export const superAdminUpdateContactController = asyncHandler(async (req, res) => {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
        throw ApiError.badRequest("Invalid inquiry ID");
    }

    const { status, adminNotes } = req.body || {};
    const update = {
        handledBy: req.superAdminId,
        handledAt: new Date(),
    };

    if (status !== undefined) {
        const cleanStatus = String(status).trim();
        if (!VALID_STATUSES.has(cleanStatus)) {
            throw ApiError.badRequest("Invalid status value");
        }
        update.status = cleanStatus;
    }

    if (adminNotes !== undefined) {
        update.adminNotes = String(adminNotes).trim().slice(0, 2000);
    }

    const updated = await ContactInquiry.findByIdAndUpdate(
        id,
        { $set: update },
        { new: true }
    ).lean();

    if (!updated) {
        throw ApiError.notFound("Contact inquiry not found");
    }

    return res.status(200).json(
        new ApiResponse(
            200,
            { contact: { ...updated, id: updated._id.toString() } },
            "Contact inquiry updated"
        )
    );
});
