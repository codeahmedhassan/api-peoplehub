import { Router } from "express";
import { requireAuth } from "../../middleware/auth/auth.middleware.js";
import { validate } from "../../middleware/validate/validate.middleware.js";
import {
    updateWelcomeSchema,
    updateChecklistSchema,
    updateTourProgressSchema,
    resetOnboardingSchema,
} from "../../validators/onboarding/onboarding.validator.js";
import {
    getOnboardingStateController,
    updateWelcomeController,
    updateChecklistController,
    updateTourProgressController,
    resetOnboardingController,
} from "../../controllers/onboarding/onboarding.controller.js";

const router = Router();

router.use(requireAuth);

router.get("/state", getOnboardingStateController);
router.patch("/welcome", validate(updateWelcomeSchema), updateWelcomeController);
router.patch("/checklist", validate(updateChecklistSchema), updateChecklistController);
router.put("/tours/:tourId", validate(updateTourProgressSchema), updateTourProgressController);
router.post("/reset", validate(resetOnboardingSchema), resetOnboardingController);

export default router;
