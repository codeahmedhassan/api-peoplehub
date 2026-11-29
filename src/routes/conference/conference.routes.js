// src/routes/conference/conference.routes.js
import { Router } from "express";
import multer from "multer";
import { requireAuth } from "../../middleware/auth/auth.middleware.js";
import {
    getIceConfigController,
    listConferencesController,
    createConferenceController,
    getConferenceRoomController,
    endConferenceController,
    updateConferenceInvitesController,
    updateConferenceSettingsController,
    startRecordingController,
    uploadRecordingChunkController,
    finalizeRecordingController,
    listRecordingsController,
    streamRecordingController,
    deleteRecordingController,
} from "../../controllers/conference/conference.controller.js";

const router = Router();
const recordingChunkUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 20 * 1024 * 1024, // 20 MB max per streamed chunk
    },
}).single("chunk");

router.use(requireAuth);

router.get("/ice-config", getIceConfigController);
router.get("/recordings", listRecordingsController);
router.post("/recordings/:recordingId/chunk", recordingChunkUpload, uploadRecordingChunkController);
router.post("/recordings/:recordingId/finalize", finalizeRecordingController);
router.get("/recordings/:recordingId/stream", streamRecordingController);
router.delete("/recordings/:recordingId", deleteRecordingController);

router.get("/", listConferencesController);
router.post("/", createConferenceController);
router.get("/:roomCode", getConferenceRoomController);
router.post("/:roomCode/end", endConferenceController);
router.patch("/:roomCode/invites", updateConferenceInvitesController);
router.patch("/:roomCode/settings", updateConferenceSettingsController);
router.post("/:roomCode/recordings/start", startRecordingController);

export default router;
