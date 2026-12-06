import { SuperAdmin } from "../../model/superAdmin/superAdmin.model.js";
import { sendMail } from "../../config/mailer.js";
import { escapeHtml } from "../../utils/security.js";
import { env } from "../../config/env.js";

/**
 * Resolves the Super Admin owner inbox so operational alerts and public inquiries
 * always reach the platform owner instead of the SMTP relay sender address.
 */
export async function resolveSuperAdminOwnerEmail() {
    const explicitOwner = String(
        process.env.SUPER_ADMIN_OWNER_EMAIL || process.env.SUPER_ADMIN_EMAIL || ""
    ).trim();
    if (explicitOwner) return explicitOwner;

    try {
        const owner = await SuperAdmin.findOne({ role: "superadmin", status: "active" })
            .sort({ createdAt: 1 })
            .select("email")
            .lean();
        if (owner?.email) return owner.email;
    } catch {
        // Fallback safely below
    }

    return "corpilance.org@gmail.com";
}

function getSuperAdminPortalUrl() {
    return String(env.cors.superAdminUrl || "http://localhost:3003").replace(/\/$/, "");
}

export async function notifySuperAdminCustomerSignup({ user, ipAddress = "" }) {
    if (!user) return;
    try {
        const ownerInbox = await resolveSuperAdminOwnerEmail();
        const portalUrl = getSuperAdminPortalUrl();
        const name = user.fullName || "Customer";
        const company = user.company || "Pending Setup";
        const email = user.email || "";
        const role = user.role || "Founder / CEO";
        const size = user.companySize || "Not specified";
        const timestamp = new Date().toUTCString();

        await sendMail({
            to: ownerInbox,
            replyTo: email || ownerInbox,
            subject: `[CorpiLance Signup] ${name} (${company}) created an account`,
            html: `
                <div style="font-family: Arial, sans-serif; color: #0f172a; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
                    <p style="margin: 0 0 6px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #2563eb;">New Customer Signup</p>
                    <h2 style="margin: 0 0 16px; color: #0f172a;">${escapeHtml(name)} just signed up on CorpiLance</h2>
                    <table style="width: 100%; border-collapse: collapse; font-size: 14px; color: #334155;">
                        <tr><td style="padding: 6px 0; color: #64748b; width: 140px;">Full Name</td><td style="padding: 6px 0; font-weight: 600;">${escapeHtml(name)}</td></tr>
                        <tr><td style="padding: 6px 0; color: #64748b;">Email</td><td style="padding: 6px 0; font-weight: 600;">${escapeHtml(email)}</td></tr>
                        <tr><td style="padding: 6px 0; color: #64748b;">Company</td><td style="padding: 6px 0; font-weight: 600;">${escapeHtml(company)}</td></tr>
                        <tr><td style="padding: 6px 0; color: #64748b;">Company Size</td><td style="padding: 6px 0;">${escapeHtml(size)}</td></tr>
                        <tr><td style="padding: 6px 0; color: #64748b;">Role</td><td style="padding: 6px 0;">${escapeHtml(role)}</td></tr>
                        ${ipAddress ? `<tr><td style="padding: 6px 0; color: #64748b;">IP Address</td><td style="padding: 6px 0;">${escapeHtml(ipAddress)}</td></tr>` : ""}
                        <tr><td style="padding: 6px 0; color: #64748b;">Timestamp</td><td style="padding: 6px 0;">${escapeHtml(timestamp)}</td></tr>
                    </table>
                    <div style="margin-top: 20px;">
                        <a href="${portalUrl}" style="display: inline-block; background: #1d4ed8; color: #ffffff; text-decoration: none; padding: 10px 20px; border-radius: 8px; font-weight: 600; font-size: 13px;">Open Super Admin Portal</a>
                    </div>
                </div>
            `,
            text: `New Customer Signup on CorpiLance\nName: ${name}\nEmail: ${email}\nCompany: ${company}\nCompany Size: ${size}\nRole: ${role}\nTime: ${timestamp}\nPortal: ${portalUrl}`,
        });
    } catch (err) {
        console.warn("[superAdminNotify] Failed to send signup notification:", err?.message || err);
    }
}

export async function notifySuperAdminCustomerLogin({ user, ipAddress = "", method = "password" }) {
    if (!user) return;
    try {
        const ownerInbox = await resolveSuperAdminOwnerEmail();
        const portalUrl = getSuperAdminPortalUrl();
        const name = user.fullName || "Customer";
        const company = user.company || "Workspace Member";
        const email = user.email || "";
        const role = user.systemRole || user.role || "User";
        const timestamp = new Date().toUTCString();

        await sendMail({
            to: ownerInbox,
            replyTo: email || ownerInbox,
            subject: `[CorpiLance Login] ${name} (${company}) logged in`,
            html: `
                <div style="font-family: Arial, sans-serif; color: #0f172a; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
                    <p style="margin: 0 0 6px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #059669;">Customer Session Activity</p>
                    <h2 style="margin: 0 0 16px; color: #0f172a;">${escapeHtml(name)} logged into CorpiLance</h2>
                    <table style="width: 100%; border-collapse: collapse; font-size: 14px; color: #334155;">
                        <tr><td style="padding: 6px 0; color: #64748b; width: 140px;">User</td><td style="padding: 6px 0; font-weight: 600;">${escapeHtml(name)}</td></tr>
                        <tr><td style="padding: 6px 0; color: #64748b;">Email</td><td style="padding: 6px 0; font-weight: 600;">${escapeHtml(email)}</td></tr>
                        <tr><td style="padding: 6px 0; color: #64748b;">Company</td><td style="padding: 6px 0;">${escapeHtml(company)}</td></tr>
                        <tr><td style="padding: 6px 0; color: #64748b;">Role</td><td style="padding: 6px 0;">${escapeHtml(role)}</td></tr>
                        <tr><td style="padding: 6px 0; color: #64748b;">Auth Method</td><td style="padding: 6px 0;">${escapeHtml(method)}</td></tr>
                        ${ipAddress ? `<tr><td style="padding: 6px 0; color: #64748b;">IP Address</td><td style="padding: 6px 0;">${escapeHtml(ipAddress)}</td></tr>` : ""}
                        <tr><td style="padding: 6px 0; color: #64748b;">Timestamp</td><td style="padding: 6px 0;">${escapeHtml(timestamp)}</td></tr>
                    </table>
                    <div style="margin-top: 20px;">
                        <a href="${portalUrl}" style="display: inline-block; background: #0f172a; color: #ffffff; text-decoration: none; padding: 10px 20px; border-radius: 8px; font-weight: 600; font-size: 13px;">View in Super Admin</a>
                    </div>
                </div>
            `,
            text: `Customer Logged In\nUser: ${name}\nEmail: ${email}\nCompany: ${company}\nRole: ${role}\nMethod: ${method}\nTime: ${timestamp}`,
        });
    } catch (err) {
        console.warn("[superAdminNotify] Failed to send login notification:", err?.message || err);
    }
}

export async function notifySuperAdminPendingVerification({
    workspace,
    owner,
    autoApproveAt = null,
    autoApproveMinutes = 15,
}) {
    if (!workspace) return;
    try {
        const ownerInbox = await resolveSuperAdminOwnerEmail();
        const portalUrl = getSuperAdminPortalUrl();
        const companyName = workspace.companyName || "New Organization";
        const ownerName = owner?.fullName || "Workspace Owner";
        const ownerEmail = owner?.email || "";
        const industry = workspace.industry || "Not specified";
        const teamSize = workspace.teamSize || "Not specified";
        const autoApproveLabel = autoApproveAt ? new Date(autoApproveAt).toUTCString() : `In ${autoApproveMinutes} minutes`;

        await sendMail({
            to: ownerInbox,
            replyTo: ownerEmail || ownerInbox,
            subject: `[Action Required: Pending Verification] ${companyName} is waiting for approval`,
            html: `
                <div style="font-family: Arial, sans-serif; color: #0f172a; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #fde68a; border-radius: 12px; background: #ffffff;">
                    <p style="margin: 0 0 6px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #d97706;">Workspace Verification Hold</p>
                    <h2 style="margin: 0 0 14px; color: #0f172a;">${escapeHtml(companyName)} is waiting for Super Admin verification</h2>
                    <p style="margin: 0 0 16px; font-size: 14px; color: #475569; line-height: 1.6;">
                        A customer completed workspace setup and is currently on the Verification Hold screen. Please review and approve or reject this workspace in Super Admin.
                    </p>
                    <table style="width: 100%; border-collapse: collapse; font-size: 14px; color: #334155;">
                        <tr><td style="padding: 6px 0; color: #64748b; width: 160px;">Company Name</td><td style="padding: 6px 0; font-weight: 600;">${escapeHtml(companyName)}</td></tr>
                        <tr><td style="padding: 6px 0; color: #64748b;">Owner</td><td style="padding: 6px 0; font-weight: 600;">${escapeHtml(ownerName)} (${escapeHtml(ownerEmail)})</td></tr>
                        <tr><td style="padding: 6px 0; color: #64748b;">Industry / Size</td><td style="padding: 6px 0;">${escapeHtml(industry)} · ${escapeHtml(teamSize)}</td></tr>
                        <tr><td style="padding: 6px 0; color: #64748b;">Auto-Approve Fail-Safe</td><td style="padding: 6px 0; color: #b45309; font-weight: 600;">${escapeHtml(autoApproveLabel)} (${autoApproveMinutes} min timeout)</td></tr>
                    </table>
                    <div style="margin: 18px 0; padding: 12px 14px; background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; font-size: 13px; color: #92400e;">
                        <strong>Automatic Fail-Safe Active:</strong> If you are unavailable or unable to verify this workspace within ${autoApproveMinutes} minutes, the system will automatically approve it so the customer can access CorpiLance without interruption.
                    </div>
                    <div style="margin-top: 20px;">
                        <a href="${portalUrl}" style="display: inline-block; background: #d97706; color: #ffffff; text-decoration: none; padding: 12px 22px; border-radius: 8px; font-weight: 700; font-size: 14px;">Review Workspace in Super Admin</a>
                    </div>
                </div>
            `,
            text: `Workspace Waiting for Verification: ${companyName}\nOwner: ${ownerName} (${ownerEmail})\nIndustry: ${industry}\nSize: ${teamSize}\nAuto-Approve Fail-Safe: ${autoApproveLabel} (${autoApproveMinutes} min)\nReview here: ${portalUrl}`,
        });
    } catch (err) {
        console.warn("[superAdminNotify] Failed to send pending verification notification:", err?.message || err);
    }
}
