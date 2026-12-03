// src/utils/turnstile.js
import { ApiError } from "./ApiError.js";

const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/**
 * Verifies a Cloudflare Turnstile response token when TURNSTILE_SECRET_KEY is configured.
 * If TURNSTILE_SECRET_KEY is not set in the environment, returns { verified: true, skipped: true }
 * so deployments do not hard-fail before keys are provisioned.
 */
export async function verifyTurnstileToken(token, remoteIp = null) {
    const secret = String(process.env.TURNSTILE_SECRET_KEY || "").trim();
    if (!secret) {
        return { verified: true, skipped: true };
    }

    const cleanToken = String(token || "").trim();
    if (!cleanToken) {
        throw ApiError.badRequest("Please complete the Cloudflare Turnstile security check.");
    }

    const params = new URLSearchParams();
    params.set("secret", secret);
    params.set("response", cleanToken);
    if (remoteIp) {
        params.set("remoteip", String(remoteIp));
    }

    let payload = null;
    try {
        const res = await fetch(TURNSTILE_VERIFY_URL, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: params.toString(),
            signal: AbortSignal.timeout(8000),
        });
        payload = await res.json();
    } catch {
        throw ApiError.serviceUnavailable("Unable to verify security check right now. Please try again.");
    }

    if (!payload?.success) {
        throw ApiError.badRequest("Security verification failed or expired. Please complete the check again.");
    }

    return { verified: true, skipped: false };
}
