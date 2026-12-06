import Joi from "joi";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { ApiResponse } from "../../utils/ApiResponse.js";
import { COOKIE_NAMES } from "../../constants/index.js";
import { verifyAccessToken } from "../../utils/tokens.js";
import { User } from "../../model/auth/auth.model.js";
import { parseClientIp } from "../../utils/userAgent.js";
import {
    recordPageView,
    recordVisitorHeartbeat,
    getSuperAdminTrafficOverview,
} from "../../services/analytics/siteTraffic.service.js";

export const trafficEventSchema = Joi.object({
    app: Joi.string().valid("landing", "admin").required(),
    path: Joi.string().trim().min(1).max(300).required(),
    title: Joi.string().trim().max(200).allow("").optional(),
    referrer: Joi.string().trim().max(500).allow("").optional(),
    visitorId: Joi.string().trim().min(6).max(80).required(),
    sessionId: Joi.string().trim().min(6).max(80).required(),
});

async function resolveOptionalUser(req) {
    try {
        const token = req.cookies?.[COOKIE_NAMES.ACCESS_TOKEN];
        if (!token) return null;
        const decoded = verifyAccessToken(token);
        if (!decoded?.sub) return null;
        return await User.findById(decoded.sub).select("_id fullName email").lean();
    } catch {
        return null;
    }
}

export const trackPageViewController = asyncHandler(async (req, res) => {
    const user = await resolveOptionalUser(req);
    const clientIp = parseClientIp(req);
    const result = await recordPageView({
        ...req.body,
        userAgent: req.headers["user-agent"] || "",
        ipAddress: typeof clientIp === "string" ? clientIp : clientIp?.ip || "",
        user,
    });
    return res.status(200).json(new ApiResponse(200, result, "Page view tracked"));
});

export const trackHeartbeatController = asyncHandler(async (req, res) => {
    const user = await resolveOptionalUser(req);
    const clientIp = parseClientIp(req);
    const result = await recordVisitorHeartbeat({
        ...req.body,
        userAgent: req.headers["user-agent"] || "",
        ipAddress: typeof clientIp === "string" ? clientIp : clientIp?.ip || "",
        user,
    });
    return res.status(200).json(new ApiResponse(200, result, "Heartbeat recorded"));
});

export const superAdminTrafficViewsController = asyncHandler(async (req, res) => {
    const range = String(req.query?.range || "7d");
    const app = String(req.query?.app || "all");
    const data = await getSuperAdminTrafficOverview({ range, app });
    return res.status(200).json(new ApiResponse(200, data, "Traffic analytics fetched"));
});
