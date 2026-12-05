import { asyncHandler } from "../../utils/asyncHandler.js";
import { ApiResponse } from "../../utils/ApiResponse.js";
import {
    getOnboardingState,
    updateWelcomeState,
    updateChecklistState,
    updateTourProgress,
    resetOnboardingState,
} from "../../services/onboarding/onboarding.service.js";

export const getOnboardingStateController = asyncHandler(async (req, res) => {
    const data = await getOnboardingState(req.userId);
    return res.status(200).json(new ApiResponse(200, data, "Onboarding state loaded"));
});

export const updateWelcomeController = asyncHandler(async (req, res) => {
    const data = await updateWelcomeState(req.userId, req.body.status);
    return res.status(200).json(new ApiResponse(200, data, "Welcome state updated"));
});

export const updateChecklistController = asyncHandler(async (req, res) => {
    const data = await updateChecklistState(req.userId, req.body.dismissed);
    return res.status(200).json(new ApiResponse(200, data, "Checklist visibility updated"));
});

export const updateTourProgressController = asyncHandler(async (req, res) => {
    const data = await updateTourProgress(req.userId, req.params.tourId, req.body);
    return res.status(200).json(new ApiResponse(200, data, "Tour progress saved"));
});

export const resetOnboardingController = asyncHandler(async (req, res) => {
    const data = await resetOnboardingState(req.userId, req.body);
    return res.status(200).json(new ApiResponse(200, data, "Onboarding progress reset"));
});
