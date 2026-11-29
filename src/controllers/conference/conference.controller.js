// src/controllers/conference/conference.controller.js
import { asyncHandler } from "../../utils/asyncHandler.js";
import { ApiResponse } from "../../utils/ApiResponse.js";
import {
    getRtcBootstrapConfig,
    listConferences,
    createConference,
    getConferenceByRoomCode,
    endConference,
    updateConferenceInvites,
    updateConferenceSettings,
} from "../../services/conference/conference.service.js";
import {
    startConferenceRecording,
    appendRecordingChunk,
    finalizeConferenceRecording,
    listConferenceRecordings,
    streamRecordingToResponse,
    deleteConferenceRecording,
} from "../../services/conference/recording.service.js";
import { ApiError } from "../../utils/ApiError.js";

export const getIceConfigController = asyncHandler(async (req, res) => {
    const data = await getRtcBootstrapConfig(req.userId);
    return res.status(200).json(new ApiResponse(200, data, "RTC bootstrap configuration loaded"));
});

export const listConferencesController = asyncHandler(async (req, res) => {
    const data = await listConferences(req.userId);
    return res.status(200).json(new ApiResponse(200, data, "Conferences loaded"));
});

export const createConferenceController = asyncHandler(async (req, res) => {
    const conference = await createConference(req.userId, req.body);
    return res.status(201).json(new ApiResponse(201, { conference }, "Conference created"));
});

export const getConferenceRoomController = asyncHandler(async (req, res) => {
    const data = await getConferenceByRoomCode(req.userId, req.params.roomCode);
    return res.status(200).json(new ApiResponse(200, data, "Conference room ready"));
});

export const endConferenceController = asyncHandler(async (req, res) => {
    const conference = await endConference(req.userId, req.params.roomCode);
    return res.status(200).json(new ApiResponse(200, { conference }, "Conference ended"));
});

export const updateConferenceInvitesController = asyncHandler(async (req, res) => {
    const conference = await updateConferenceInvites(req.userId, req.params.roomCode, req.body);
    return res.status(200).json(new ApiResponse(200, { conference }, "Meeting invites updated"));
});

export const updateConferenceSettingsController = asyncHandler(async (req, res) => {
    const conference = await updateConferenceSettings(req.userId, req.params.roomCode, req.body);
    return res.status(200).json(new ApiResponse(200, { conference }, "Meeting settings updated"));
});

export const startRecordingController = asyncHandler(async (req, res) => {
    const data = await startConferenceRecording(req.userId, req.params.roomCode, req.body);
    return res.status(201).json(new ApiResponse(201, data, "Recording started"));
});

export const uploadRecordingChunkController = asyncHandler(async (req, res) => {
    if (!req.file?.buffer) {
        throw ApiError.badRequest("Recording chunk binary is required.");
    }
    const durationSec = Number(req.body?.durationSec || 0);
    const data = await appendRecordingChunk(req.userId, req.params.recordingId, req.file.buffer, {
        durationSec,
    });
    return res.status(200).json(new ApiResponse(200, data, "Recording chunk processed"));
});

export const finalizeRecordingController = asyncHandler(async (req, res) => {
    const data = await finalizeConferenceRecording(req.userId, req.params.recordingId, req.body || {});
    return res.status(200).json(new ApiResponse(200, data, "Recording finalized"));
});

export const listRecordingsController = asyncHandler(async (req, res) => {
    const data = await listConferenceRecordings(req.userId, { roomCode: req.query.roomCode });
    return res.status(200).json(new ApiResponse(200, data, "Recordings loaded"));
});

export const streamRecordingController = asyncHandler(async (req, res) => {
    const isDownload = req.query.download === "1" || req.query.download === "true";
    await streamRecordingToResponse(req.userId, req.params.recordingId, {
        rangeHeader: isDownload ? "" : req.headers.range || "",
        req,
        res,
        isDownload,
    });
});

export const deleteRecordingController = asyncHandler(async (req, res) => {
    const data = await deleteConferenceRecording(req.userId, req.params.recordingId);
    return res.status(200).json(new ApiResponse(200, data, "Recording deleted"));
});
