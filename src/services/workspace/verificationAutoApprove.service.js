import { Workspace } from "../../model/workspace/workspace.model.js";
import { User } from "../../model/auth/auth.model.js";
import { SuperAdminAuditLog } from "../../model/superAdmin/superAdminAuditLog.model.js";
import { sendMail } from "../../config/mailer.js";
import { escapeHtml } from "../../utils/security.js";
import { env } from "../../config/env.js";
import { cacheInvalidatePrefixes } from "../cache/cache.service.js";
import { clearTtlByPrefixes } from "../../utils/ttlCache.js";

const DEFAULT_AUTO_APPROVE_MINUTES = 15;

export function getWorkspaceAutoApproveMinutes() {
    const raw = Number(process.env.WORKSPACE_AUTO_APPROVE_MINUTES);
    if (Number.isFinite(raw) && raw >= 1) {
        return Math.min(1440, Math.round(raw));
    }
    return DEFAULT_AUTO_APPROVE_MINUTES;
}

export function getWorkspaceAutoApproveDelayMs() {
    return getWorkspaceAutoApproveMinutes() * 60 * 1000;
}

export function computeWorkspaceAutoApproveAt(baseDate = new Date()) {
    return new Date(baseDate.getTime() + getWorkspaceAutoApproveDelayMs());
}

export function resolveWorkspaceDeadline(workspace) {
    if (!workspace) return null;
    if (workspace.verificationAutoApproveAt) {
        return new Date(workspace.verificationAutoApproveAt);
    }
    const base = workspace.setupCompletedAt || workspace.createdAt;
    if (!base) return null;
    return computeWorkspaceAutoApproveAt(new Date(base));
}

function invalidateWorkspaceReadCaches() {
    try {
        clearTtlByPrefixes(["ws_ro:", "ws_uid:", "revoked:"]);
        cacheInvalidatePrefixes(["ws_me:", "session:"]).catch(() => {});
    } catch {
        // non-fatal
    }
}

async function sendAutoApprovedOwnerEmail(workspace) {
    try {
        if (!workspace?.owner) return;
        const owner = await User.findById(workspace.owner).select("fullName email").lean();
        if (!owner?.email) return;

        const adminUrl = String(env.cors.adminUrl || "http://localhost:3002").replace(/\/$/, "");
        await sendMail({
            to: owner.email,
            subject: `Your CorpiLance Workspace "${workspace.companyName}" is Now Active!`,
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 540px; margin: 0 auto; padding: 32px 24px; background: #ffffff; color: #1e293b; border-radius: 12px; border: 1px solid #e2e8f0;">
                    <h2 style="margin: 0 0 12px 0; font-size: 22px; color: #059669;">Workspace Activated!</h2>
                    <p style="color: #475569; font-size: 15px; line-height: 1.6; margin: 0 0 16px 0;">
                        Hello <strong>${escapeHtml(owner.fullName || "Admin")}</strong>,
                    </p>
                    <p style="color: #475569; font-size: 15px; line-height: 1.6; margin: 0 0 24px 0;">
                        Your workspace for <strong>${escapeHtml(workspace.companyName)}</strong> has been verified and activated. You now have full access to your HR Management Dashboard.
                    </p>
                    <div style="margin: 24px 0;">
                        <a href="${adminUrl}/" style="display: inline-block; background: #2563eb; color: #ffffff; text-decoration: none; padding: 12px 28px; border-radius: 8px; font-weight: 600; font-size: 14px;">Open Admin Dashboard</a>
                    </div>
                </div>
            `,
            text: `Hello ${owner.fullName || "Admin"}, your CorpiLance workspace "${workspace.companyName}" is now active. Sign in at ${adminUrl}/`,
        });
    } catch (err) {
        console.warn("[workspace-auto-approve] Welcome email failed:", err?.message || err);
    }
}

/**
 * Atomically transitions a single expired pending workspace to approved.
 * Strictly guarded with `{ verificationStatus: "pending" }` so manual rejections/approvals are never overwritten.
 */
export async function approveWorkspaceViaFailSafe(workspaceDocOrLean) {
    if (!workspaceDocOrLean?._id) return null;
    const now = new Date();
    const updated = await Workspace.findOneAndUpdate(
        { _id: workspaceDocOrLean._id, verificationStatus: "pending" },
        {
            $set: {
                verificationStatus: "approved",
                rejectionReason: "",
                verifiedAt: now,
                autoApprovedAt: now,
            },
        },
        { new: true }
    );

    if (!updated) return null;

    invalidateWorkspaceReadCaches();

    await SuperAdminAuditLog.create({
        superAdmin: null,
        superAdminEmail: "system@corpilance.auto-approve",
        action: "WORKSPACE_AUTO_APPROVED",
        status: "success",
        details: {
            workspaceId: updated._id.toString(),
            companyName: updated.companyName,
            autoApprovedAt: now,
            autoApproveMinutes: getWorkspaceAutoApproveMinutes(),
        },
    }).catch(() => {});

    sendAutoApprovedOwnerEmail(updated).catch(() => {});
    return updated;
}

/**
 * Dynamic read-through fail-safe: if a workspace is still `pending` past its deadline,
 * automatically approve it immediately and update the in-memory object.
 */
export async function ensureWorkspaceAutoApproved(workspace) {
    if (!workspace || workspace.verificationStatus !== "pending") return workspace;

    const deadline = resolveWorkspaceDeadline(workspace);
    if (!deadline || Date.now() < deadline.getTime()) {
        return workspace;
    }

    const updated = await approveWorkspaceViaFailSafe(workspace);
    if (updated) {
        workspace.verificationStatus = "approved";
        workspace.rejectionReason = "";
        workspace.verifiedAt = updated.verifiedAt;
        workspace.autoApprovedAt = updated.autoApprovedAt;
    }
    return workspace;
}

/**
 * Periodic sweep across all pending workspaces whose verification deadline has elapsed.
 */
export async function autoApproveExpiredPendingWorkspaces() {
    const now = new Date();
    const fallbackCutoff = new Date(now.getTime() - getWorkspaceAutoApproveDelayMs());

    const candidates = await Workspace.find({
        verificationStatus: "pending",
        $or: [
            { verificationAutoApproveAt: { $lte: now } },
            {
                verificationAutoApproveAt: null,
                $or: [
                    { setupCompletedAt: { $lte: fallbackCutoff } },
                    { setupCompletedAt: null, createdAt: { $lte: fallbackCutoff } },
                ],
            },
        ],
    })
        .select("_id companyName owner verificationStatus verificationAutoApproveAt setupCompletedAt createdAt")
        .lean();

    let approvedCount = 0;
    for (const candidate of candidates) {
        const res = await approveWorkspaceViaFailSafe(candidate);
        if (res) approvedCount += 1;
    }

    return {
        checkedCount: candidates.length,
        approvedCount,
    };
}
