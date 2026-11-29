import { Router } from "express";
import { requireAuth } from "../../middleware/auth/auth.middleware.js";
import {
    listNotesController,
    createNoteController,
    updateNoteController,
    deleteNoteController,
    importLegacyTasksController,
} from "../../controllers/note/note.controller.js";

const router = Router();

router.use(requireAuth);

router.get("/", listNotesController);
router.post("/", createNoteController);
router.post("/import-legacy", importLegacyTasksController);
router.patch("/:id", updateNoteController);
router.delete("/:id", deleteNoteController);

export default router;
