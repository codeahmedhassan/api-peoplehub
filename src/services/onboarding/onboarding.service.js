import { User } from "../../model/auth/auth.model.js";
import { ApiError } from "../../utils/ApiError.js";
import { getWorkspaceForUser } from "../workspace/workspace.service.js";

/**
 * Resolves the active workspace key for per-user, per-workspace onboarding isolation.
 */
async function resolveWorkspaceKey(user) {
    try {
        const ws = await getWorkspaceForUser(user._id);
        if (ws?._id) return ws._id.toString();
    } catch {
        // Fallback to user's stored workspaceId if workspace lookup fails
    }
    return user.workspaceId ? String(user.workspaceId) : "default";
}

function ensureOnboardingContainers(user) {
    if (!user.onboarding) {
        user.onboarding = { workspacePrefs: [], tours: [] };
    }
    if (!Array.isArray(user.onboarding.workspacePrefs)) {
        user.onboarding.workspacePrefs = [];
    }
    if (!Array.isArray(user.onboarding.tours)) {
        user.onboarding.tours = [];
    }
}

function formatOnboardingResponse(user, workspaceId) {
    const prefs = (user.onboarding?.workspacePrefs || []).find(
        (p) => p.workspaceId === workspaceId
    );
    const tourMap = {};
    for (const entry of user.onboarding?.tours || []) {
        if (entry.workspaceId !== workspaceId) continue;
        tourMap[entry.tourId] = {
            tourId: entry.tourId,
            version: entry.version ?? 1,
            status: entry.status || "not_started",
            currentStep: entry.currentStep ?? 0,
            completedAt: entry.completedAt || null,
            updatedAt: entry.updatedAt || null,
        };
    }

    return {
        workspaceId,
        welcomeStatus: prefs?.welcomeStatus || "pending",
        welcomeUpdatedAt: prefs?.welcomeUpdatedAt || null,
        checklistDismissed: Boolean(prefs?.checklistDismissed),
        checklistDismissedAt: prefs?.checklistDismissedAt || null,
        tours: tourMap,
    };
}

function findOrCreatePref(user, workspaceId) {
    ensureOnboardingContainers(user);
    let pref = user.onboarding.workspacePrefs.find((p) => p.workspaceId === workspaceId);
    if (!pref) {
        user.onboarding.workspacePrefs.push({
            workspaceId,
            welcomeStatus: "pending",
            welcomeUpdatedAt: null,
            checklistDismissed: false,
            checklistDismissedAt: null,
        });
        pref = user.onboarding.workspacePrefs[user.onboarding.workspacePrefs.length - 1];
    }
    return pref;
}

export async function getOnboardingState(userId) {
    const user = await User.findById(userId).select("onboarding workspaceId");
    if (!user) throw ApiError.unauthorized("User not found");
    const workspaceId = await resolveWorkspaceKey(user);
    return formatOnboardingResponse(user, workspaceId);
}

export async function updateWelcomeState(userId, status) {
    const user = await User.findById(userId).select("onboarding workspaceId");
    if (!user) throw ApiError.unauthorized("User not found");

    const workspaceId = await resolveWorkspaceKey(user);
    const pref = findOrCreatePref(user, workspaceId);
    pref.welcomeStatus = status;
    pref.welcomeUpdatedAt = new Date();

    user.markModified("onboarding");
    await user.save();
    return formatOnboardingResponse(user, workspaceId);
}

export async function updateChecklistState(userId, dismissed) {
    const user = await User.findById(userId).select("onboarding workspaceId");
    if (!user) throw ApiError.unauthorized("User not found");

    const workspaceId = await resolveWorkspaceKey(user);
    const pref = findOrCreatePref(user, workspaceId);
    pref.checklistDismissed = Boolean(dismissed);
    pref.checklistDismissedAt = dismissed ? new Date() : null;

    user.markModified("onboarding");
    await user.save();
    return formatOnboardingResponse(user, workspaceId);
}

export async function updateTourProgress(userId, tourId, { version = 1, status, currentStep = 0 }) {
    const cleanTourId = String(tourId || "").trim();
    if (!cleanTourId || cleanTourId.length > 100) {
        throw ApiError.badRequest("Invalid tour identifier");
    }

    const user = await User.findById(userId).select("onboarding workspaceId");
    if (!user) throw ApiError.unauthorized("User not found");

    const workspaceId = await resolveWorkspaceKey(user);
    ensureOnboardingContainers(user);

    const now = new Date();
    let entry = user.onboarding.tours.find(
        (t) => t.workspaceId === workspaceId && t.tourId === cleanTourId
    );

    // Explicitly keep "skipped" distinct from "completed" and clear stale completedAt when restarting/skipping.
    const nextCompletedAt =
        status === "completed"
            ? entry?.status === "completed" && entry?.completedAt
                ? entry.completedAt
                : now
            : null;

    if (!entry) {
        user.onboarding.tours.push({
            workspaceId,
            tourId: cleanTourId,
            version,
            status,
            currentStep,
            completedAt: nextCompletedAt,
            updatedAt: now,
        });
    } else {
        entry.version = version;
        entry.status = status;
        entry.currentStep = currentStep;
        entry.completedAt = nextCompletedAt;
        entry.updatedAt = now;
    }

    if (cleanTourId === "dashboard-intro" && status === "completed") {
        const pref = findOrCreatePref(user, workspaceId);
        if (pref.welcomeStatus === "pending" || pref.welcomeStatus === "started") {
            pref.welcomeStatus = "completed";
            pref.welcomeUpdatedAt = now;
        }
    }

    user.markModified("onboarding");
    await user.save();
    return formatOnboardingResponse(user, workspaceId);
}

export async function resetOnboardingState(
    userId,
    { tourId = "", includeWelcome = false, includeChecklist = false } = {}
) {
    const user = await User.findById(userId).select("onboarding workspaceId");
    if (!user) throw ApiError.unauthorized("User not found");

    const workspaceId = await resolveWorkspaceKey(user);
    ensureOnboardingContainers(user);
    const now = new Date();
    const cleanTourId = String(tourId || "").trim();

    if (cleanTourId) {
        const entry = user.onboarding.tours.find(
            (t) => t.workspaceId === workspaceId && t.tourId === cleanTourId
        );
        if (entry) {
            entry.status = "not_started";
            entry.currentStep = 0;
            entry.completedAt = null;
            entry.updatedAt = now;
        }
    } else {
        for (const entry of user.onboarding.tours) {
            if (entry.workspaceId !== workspaceId) continue;
            entry.status = "not_started";
            entry.currentStep = 0;
            entry.completedAt = null;
            entry.updatedAt = now;
        }
    }

    if (includeWelcome || includeChecklist) {
        const pref = findOrCreatePref(user, workspaceId);
        if (includeWelcome) {
            pref.welcomeStatus = "pending";
            pref.welcomeUpdatedAt = now;
        }
        if (includeChecklist) {
            pref.checklistDismissed = false;
            pref.checklistDismissedAt = null;
        }
    }

    user.markModified("onboarding");
    await user.save();
    return formatOnboardingResponse(user, workspaceId);
}
