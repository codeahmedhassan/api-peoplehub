import crypto from "node:crypto";
import { Note } from "../../model/note/note.model.js";
import { User } from "../../model/auth/auth.model.js";
import { Workspace } from "../../model/workspace/workspace.model.js";
import { ApiError } from "../../utils/ApiError.js";

const VALID_CATEGORIES = new Set(["Future Plan", "Task", "Meeting Follow-up", "Idea", "Reminder"]);
const VALID_PRIORITIES = new Set(["low", "medium", "high"]);
const VALID_COLORS = new Set(["slate", "blue", "lime", "amber", "rose"]);

function toTodayDateString() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function normalizeDateString(val) {
    if (!val || typeof val !== "string") return "";
    const trimmed = val.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    return "";
}

function sanitizeChecklist(list) {
    if (!Array.isArray(list)) return [];
    const cleaned = [];
    for (const item of list.slice(0, 50)) {
        const text = String(item?.text || "").trim();
        if (!text) continue;
        cleaned.push({
            id: String(item?.id || "").trim() || `chk-${crypto.randomBytes(4).toString("hex")}`,
            text: text.slice(0, 400),
            done: Boolean(item?.done),
        });
    }
    return cleaned;
}

async function resolveUserWorkspaceId(userId) {
    const user = await User.findById(userId).select("workspaceId").lean();
    if (!user) {
        throw ApiError.unauthorized("User not found.");
    }
    if (user.workspaceId) return user.workspaceId;
    const owned = await Workspace.findOne({ owner: userId }).select("_id").lean();
    return owned?._id || null;
}

function formatNote(doc) {
    return {
        id: doc._id.toString(),
        title: doc.title,
        content: doc.content || "",
        category: doc.category || "Future Plan",
        priority: doc.priority || "medium",
        targetDate: doc.targetDate || "",
        syncToDashboard: Boolean(doc.syncToDashboard),
        completed: Boolean(doc.completed),
        completedAt: doc.completedAt ? doc.completedAt.toISOString() : null,
        pinned: Boolean(doc.pinned),
        color: doc.color || "slate",
        checklist: Array.isArray(doc.checklist) ? doc.checklist : [],
        createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : new Date().toISOString(),
        updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : new Date().toISOString(),
    };
}

export async function listUserNotes(userId, { dashboardOnly = false, page, limit } = {}) {
    const query = { user: userId, deletedAt: null };
    if (dashboardOnly) {
        query.syncToDashboard = true;
    }

    const hasPagination = page !== undefined || limit !== undefined;
    const p = hasPagination ? Math.max(1, Number(page) || 1) : 1;
    const lim = hasPagination ? Math.min(200, Math.max(1, Number(limit) || 50)) : 200;
    const skip = (p - 1) * lim;

    const [docs, total] = await Promise.all([
        Note.find(query)
            .sort({ pinned: -1, completed: 1, updatedAt: -1 })
            .skip(hasPagination ? skip : 0)
            .limit(lim)
            .lean(),
        Note.countDocuments(query),
    ]);

    return {
        notes: docs.map(formatNote),
        pagination: { page: p, limit: lim, total, totalPages: Math.max(1, Math.ceil(total / lim)) },
    };
}

export async function createUserNote(userId, payload = {}) {
    const title = String(payload.title || "").trim();
    if (!title) {
        throw ApiError.badRequest("Title is required.");
    }

    const workspaceId = await resolveUserWorkspaceId(userId);
    const syncToDashboard = payload.syncToDashboard !== undefined ? Boolean(payload.syncToDashboard) : true;
    let targetDate = normalizeDateString(payload.targetDate ?? payload.date);
    if (syncToDashboard && !targetDate) {
        targetDate = toTodayDateString();
    }

    const category = VALID_CATEGORIES.has(payload.category) ? payload.category : "Future Plan";
    const priority = VALID_PRIORITIES.has(payload.priority) ? payload.priority : "medium";
    const color = VALID_COLORS.has(payload.color) ? payload.color : "slate";
    const completed = Boolean(payload.completed);

    const doc = await Note.create({
        workspace: workspaceId,
        user: userId,
        title: title.slice(0, 240),
        content: String(payload.content ?? payload.subtitle ?? "").trim().slice(0, 15000),
        category,
        priority,
        targetDate,
        syncToDashboard,
        completed,
        completedAt: completed ? new Date() : null,
        pinned: Boolean(payload.pinned),
        color,
        checklist: sanitizeChecklist(payload.checklist),
        clientKey: String(payload.clientKey || "").trim().slice(0, 120),
    });

    return { note: formatNote(doc) };
}

export async function updateUserNote(userId, noteId, patch = {}) {
    const doc = await Note.findOne({ _id: noteId, user: userId, deletedAt: null });
    if (!doc) {
        throw ApiError.notFound("Note not found.");
    }

    if (patch.title !== undefined) {
        const nextTitle = String(patch.title || "").trim();
        if (!nextTitle) throw ApiError.badRequest("Title cannot be empty.");
        doc.title = nextTitle.slice(0, 240);
    }

    if (patch.content !== undefined || patch.subtitle !== undefined) {
        doc.content = String(patch.content ?? patch.subtitle ?? "").trim().slice(0, 15000);
    }

    if (patch.category !== undefined && VALID_CATEGORIES.has(patch.category)) {
        doc.category = patch.category;
    }

    if (patch.priority !== undefined && VALID_PRIORITIES.has(patch.priority)) {
        doc.priority = patch.priority;
    }

    if (patch.color !== undefined && VALID_COLORS.has(patch.color)) {
        doc.color = patch.color;
    }

    if (patch.pinned !== undefined) {
        doc.pinned = Boolean(patch.pinned);
    }

    if (patch.syncToDashboard !== undefined) {
        doc.syncToDashboard = Boolean(patch.syncToDashboard);
    }

    if (patch.targetDate !== undefined || patch.date !== undefined) {
        doc.targetDate = normalizeDateString(patch.targetDate ?? patch.date);
    }

    if (doc.syncToDashboard && !doc.targetDate) {
        doc.targetDate = toTodayDateString();
    }

    if (patch.completed !== undefined) {
        const nextCompleted = Boolean(patch.completed);
        doc.completed = nextCompleted;
        doc.completedAt = nextCompleted ? new Date() : null;
    }

    if (patch.checklist !== undefined) {
        doc.checklist = sanitizeChecklist(patch.checklist);
    }

    await doc.save();
    return { note: formatNote(doc) };
}

export async function deleteUserNote(userId, noteId) {
    const doc = await Note.findOne({ _id: noteId, user: userId, deletedAt: null });
    if (!doc) {
        throw ApiError.notFound("Note not found.");
    }

    doc.deletedAt = new Date();
    await doc.save();
    return { id: doc._id.toString() };
}

/**
 * Idempotently imports any legacy localStorage Dashboard Tasks into MongoDB once per clientKey.
 */
export async function importLegacyDashboardTasks(userId, items = []) {
    if (!Array.isArray(items) || items.length === 0) {
        return listUserNotes(userId);
    }

    const workspaceId = await resolveUserWorkspaceId(userId);
    const limited = items.slice(0, 200);
    const clientKeys = limited.map((item) => String(item?.id || "").trim()).filter(Boolean);

    const existing = clientKeys.length > 0
        ? await Note.find({ user: userId, clientKey: { $in: clientKeys } }).select("clientKey").lean()
        : [];
    const existingSet = new Set(existing.map((e) => e.clientKey));

    const docsToInsert = [];
    for (const item of limited) {
        const clientKey = String(item?.id || "").trim();
        const title = String(item?.title || "").trim();
        if (!title || (clientKey && existingSet.has(clientKey))) continue;
        if (clientKey) existingSet.add(clientKey);

        const targetDate = normalizeDateString(item?.date) || toTodayDateString();
        const completed = Boolean(item?.completed);
        docsToInsert.push({
            workspace: workspaceId,
            user: userId,
            title: title.slice(0, 240),
            content: String(item?.subtitle || "").trim().slice(0, 15000),
            category: "Task",
            priority: "medium",
            targetDate,
            syncToDashboard: true,
            completed,
            completedAt: completed ? new Date() : null,
            pinned: false,
            color: "slate",
            checklist: [],
            clientKey,
        });
    }

    if (docsToInsert.length > 0) {
        await Note.insertMany(docsToInsert, { ordered: false });
    }

    return listUserNotes(userId);
}
