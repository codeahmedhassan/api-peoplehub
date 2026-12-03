import { asyncHandler } from "../../utils/asyncHandler.js";
import { ApiResponse } from "../../utils/ApiResponse.js";
import {
    listUserNotes,
    createUserNote,
    updateUserNote,
    deleteUserNote,
    importLegacyDashboardTasks,
} from "../../services/note/note.service.js";

export const listNotesController = asyncHandler(async (req, res) => {
    const dashboardOnly = req.query.dashboardOnly === "1" || req.query.dashboardOnly === "true";
    const data = await listUserNotes(req.userId, {
        dashboardOnly,
        page: req.query.page,
        limit: req.query.limit,
    });
    return res.status(200).json(new ApiResponse(200, data, "Notes loaded"));
});

export const createNoteController = asyncHandler(async (req, res) => {
    const data = await createUserNote(req.userId, req.body || {});
    return res.status(201).json(new ApiResponse(201, data, "Note saved"));
});

export const updateNoteController = asyncHandler(async (req, res) => {
    const data = await updateUserNote(req.userId, req.params.id, req.body || {});
    return res.status(200).json(new ApiResponse(200, data, "Note updated"));
});

export const deleteNoteController = asyncHandler(async (req, res) => {
    const data = await deleteUserNote(req.userId, req.params.id);
    return res.status(200).json(new ApiResponse(200, data, "Note deleted"));
});

export const importLegacyTasksController = asyncHandler(async (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const data = await importLegacyDashboardTasks(req.userId, items);
    return res.status(200).json(new ApiResponse(200, data, "Legacy tasks synchronized"));
});
