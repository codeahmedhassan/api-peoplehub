import Joi from "joi";

export const updateWelcomeSchema = Joi.object({
    status: Joi.string().valid("pending", "started", "skipped", "completed").required(),
});

export const updateChecklistSchema = Joi.object({
    dismissed: Joi.boolean().required(),
});

export const updateTourProgressSchema = Joi.object({
    version: Joi.number().integer().min(1).default(1),
    status: Joi.string().valid("not_started", "in_progress", "completed", "skipped").required(),
    currentStep: Joi.number().integer().min(0).default(0),
});

export const resetOnboardingSchema = Joi.object({
    tourId: Joi.string().trim().max(100).optional().allow("", null),
    includeWelcome: Joi.boolean().default(false),
    includeChecklist: Joi.boolean().default(false),
});
