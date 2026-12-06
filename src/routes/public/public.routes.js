import { Router } from "express";
import Joi from "joi";
import rateLimit from "express-rate-limit";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { ApiResponse } from "../../utils/ApiResponse.js";
import { validate } from "../../middleware/validate/validate.middleware.js";
import { sendMail } from "../../config/mailer.js";
import { escapeHtml } from "../../utils/security.js";
import { verifyTurnstileToken } from "../../utils/turnstile.js";
import { ContactInquiry } from "../../model/public/contactInquiry.model.js";
import { resolveSuperAdminOwnerEmail } from "../../services/superAdmin/superAdminNotify.service.js";
import {
    trafficEventSchema,
    trackPageViewController,
    trackHeartbeatController,
} from "../../controllers/analytics/siteTraffic.controller.js";

const router = Router();

const publicFormLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many submissions from this connection. Please wait a few minutes.",
    },
});

const trafficTrackerLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many telemetry events.",
    },
});

const contactSchema = Joi.object({
    name: Joi.string().trim().min(2).max(120).required(),
    email: Joi.string().trim().lowercase().email().max(254).required(),
    company: Joi.string().trim().min(1).max(160).required(),
    companySize: Joi.string().trim().max(60).allow("").optional(),
    topic: Joi.string().trim().min(1).max(120).required(),
    message: Joi.string().trim().min(5).max(4000).required(),
    turnstileToken: Joi.string().trim().max(4096).allow("").optional(),
});

const dpaRequestSchema = Joi.object({
    company: Joi.string().trim().min(2).max(200).required(),
    signatoryName: Joi.string().trim().min(2).max(120).required(),
    signatoryTitle: Joi.string().trim().min(2).max(120).required(),
    email: Joi.string().trim().lowercase().email().max(254).required(),
    plan: Joi.string().trim().min(1).max(60).required(),
    notes: Joi.string().trim().max(3000).allow("").optional(),
    consent: Joi.alternatives().try(Joi.boolean().valid(true), Joi.string().valid("on", "true")).optional(),
});

/**
 * Contact inquiries are persisted and emailed to the resolved Super Admin owner.
 */

router.post(
    "/contact",
    publicFormLimiter,
    validate(contactSchema),
    asyncHandler(async (req, res) => {
        const {
            name,
            email,
            company,
            companySize = "Not specified",
            topic,
            message,
            turnstileToken,
        } = req.body;

        await verifyTurnstileToken(turnstileToken, req.ip);

        const inquiry = await ContactInquiry.create({
            name,
            email,
            company,
            companySize: companySize || "Not specified",
            topic,
            message,
            ipAddress: String(req.ip || "").slice(0, 64),
        });

        const ownerInbox = await resolveSuperAdminOwnerEmail();

        const ownerEmailPromise = sendMail({
            to: ownerInbox,
            replyTo: email,
            subject: `[CorpiLance Contact] ${topic} — ${company}`,
            html: `
                <div style="font-family: Arial, sans-serif; color: #0f172a; max-width: 600px; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
                    <h2 style="margin: 0 0 16px; color: #1d4ed8;">New Contact Inquiry</h2>
                    <p><strong>Reference ID:</strong> ${escapeHtml(inquiry._id.toString())}</p>
                    <p><strong>Name:</strong> ${escapeHtml(name)}</p>
                    <p><strong>Email:</strong> ${escapeHtml(email)}</p>
                    <p><strong>Company:</strong> ${escapeHtml(company)}</p>
                    <p><strong>Company Size:</strong> ${escapeHtml(companySize || "Not specified")}</p>
                    <p><strong>Topic:</strong> ${escapeHtml(topic)}</p>
                    <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 16px 0;" />
                    <p style="white-space: pre-wrap; line-height: 1.6;">${escapeHtml(message)}</p>
                </div>
            `,
            text: `New Contact Inquiry (${inquiry._id})\nName: ${name}\nEmail: ${email}\nCompany: ${company}\nSize: ${companySize}\nTopic: ${topic}\n\n${message}`,
        });

        const userConfirmPromise = sendMail({
            to: email,
            replyTo: ownerInbox,
            subject: `We received your inquiry — CorpiLance`,
            html: `
                <div style="font-family: Arial, sans-serif; color: #0f172a; max-width: 600px; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
                    <h2 style="margin: 0 0 12px; color: #1d4ed8;">Thanks for contacting CorpiLance, ${escapeHtml(name)}</h2>
                    <p style="line-height: 1.6; color: #334155;">
                        We have received your message regarding <strong>${escapeHtml(topic)}</strong> for <strong>${escapeHtml(company)}</strong>.
                        Our team will review your inquiry and get back to you shortly.
                    </p>
                    <div style="margin: 16px 0; padding: 14px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px;">
                        <p style="margin: 0 0 6px; font-size: 13px; color: #475569;"><strong>Reference ID:</strong> ${escapeHtml(inquiry._id.toString())}</p>
                        <p style="margin: 0; font-size: 13px; color: #475569; white-space: pre-wrap;">${escapeHtml(message)}</p>
                    </div>
                    <p style="font-size: 13px; color: #64748b; margin-top: 16px;">
                        Need urgent assistance? Reply directly to this email or reach us at ${escapeHtml(ownerInbox)}.
                    </p>
                </div>
            `,
            text: `Hi ${name},\n\nWe received your inquiry regarding "${topic}" for ${company} (Ref: ${inquiry._id}).\nOur team will get back to you shortly.\n\nYour message:\n${message}\n\nCorpiLance Support (${ownerInbox})`,
        }).catch((err) => {
            console.warn("[contact] Confirmation email to submitter failed:", err?.message || err);
        });

        await Promise.all([ownerEmailPromise, userConfirmPromise]);

        return res.status(200).json(
            new ApiResponse(
                200,
                { received: true, inquiryId: inquiry._id.toString() },
                "Message sent successfully."
            )
        );
    })
);

router.post(
    "/dpa-request",
    publicFormLimiter,
    validate(dpaRequestSchema),
    asyncHandler(async (req, res) => {
        const { company, signatoryName, signatoryTitle, email, plan, notes = "" } = req.body;
        const ownerInbox = await resolveSuperAdminOwnerEmail();

        await sendMail({
            to: ownerInbox,
            replyTo: email,
            subject: `[CorpiLance DPA Request] ${company} (${plan})`,
            html: `
                <div style="font-family: Arial, sans-serif; color: #0f172a; max-width: 600px; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
                    <h2 style="margin: 0 0 16px; color: #1d4ed8;">Data Processing Addendum (DPA) Request</h2>
                    <p><strong>Company Legal Name:</strong> ${escapeHtml(company)}</p>
                    <p><strong>Signatory Name:</strong> ${escapeHtml(signatoryName)}</p>
                    <p><strong>Signatory Title:</strong> ${escapeHtml(signatoryTitle)}</p>
                    <p><strong>Work Email:</strong> ${escapeHtml(email)}</p>
                    <p><strong>Plan:</strong> ${escapeHtml(plan)}</p>
                    <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 16px 0;" />
                    <p><strong>Special Requirements:</strong></p>
                    <p style="white-space: pre-wrap; line-height: 1.6;">${escapeHtml(notes || "None specified")}</p>
                </div>
            `,
            text: `DPA Request\nCompany: ${company}\nSignatory: ${signatoryName} (${signatoryTitle})\nEmail: ${email}\nPlan: ${plan}\nNotes: ${notes || "None"}`,
        });

        return res.status(200).json(new ApiResponse(200, { received: true }, "DPA request submitted successfully."));
    })
);

router.post(
    "/analytics/pageview",
    trafficTrackerLimiter,
    validate(trafficEventSchema),
    trackPageViewController
);

router.post(
    "/analytics/heartbeat",
    trafficTrackerLimiter,
    validate(trafficEventSchema),
    trackHeartbeatController
);

export default router;
