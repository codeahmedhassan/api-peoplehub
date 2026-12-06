import { PageViewEvent, LiveVisitor } from "../../model/analytics/siteTraffic.model.js";
import { parseUserAgent } from "../../utils/userAgent.js";

const LIVE_WINDOW_MS = 90 * 1000;
const RELOAD_DEDUPE_WINDOW_MS = 3000;

function normalizePath(rawPath = "/") {
    const clean = String(rawPath || "/").split("?")[0].split("#")[0].trim() || "/";
    return clean.slice(0, 300);
}

function resolveRangeStart(range = "7d") {
    const now = new Date();
    switch (range) {
        case "24h":
            return new Date(now.getTime() - 24 * 60 * 60 * 1000);
        case "30d":
            return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        case "all":
            return null;
        case "7d":
        default:
            return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    }
}

export async function recordPageView({
    app = "landing",
    path = "/",
    title = "",
    referrer = "",
    visitorId,
    sessionId,
    userAgent = "",
    ipAddress = "",
    user = null,
}) {
    const cleanApp = app === "admin" ? "admin" : "landing";
    const cleanPath = normalizePath(path);
    const { browser, os, device } = parseUserAgent(userAgent);
    const now = new Date();

    // Prevent double-counting rapid React StrictMode mounts on the exact same route
    const dedupeCutoff = new Date(now.getTime() - RELOAD_DEDUPE_WINDOW_MS);
    const recentHit = await PageViewEvent.findOne({
        sessionId,
        app: cleanApp,
        path: cleanPath,
        createdAt: { $gte: dedupeCutoff },
    })
        .select("_id")
        .lean();

    if (!recentHit) {
        await PageViewEvent.create({
            app: cleanApp,
            path: cleanPath,
            title: String(title || "").trim().slice(0, 200),
            referrer: String(referrer || "").trim().slice(0, 500),
            visitorId: String(visitorId).trim().slice(0, 80),
            sessionId: String(sessionId).trim().slice(0, 80),
            userId: user?._id || null,
            userEmail: user?.email || "",
            device,
            browser,
            os,
            ipAddress: String(ipAddress || "").slice(0, 64),
        });
    }

    await LiveVisitor.findOneAndUpdate(
        { sessionId: String(sessionId).trim().slice(0, 80) },
        {
            $set: {
                visitorId: String(visitorId).trim().slice(0, 80),
                app: cleanApp,
                currentPath: cleanPath,
                pageTitle: String(title || "").trim().slice(0, 200),
                ...(user?._id ? { userId: user._id } : {}),
                ...(user?.fullName ? { userName: user.fullName } : {}),
                ...(user?.email ? { userEmail: user.email } : {}),
                device,
                browser,
                os,
                ipAddress: String(ipAddress || "").slice(0, 64),
                lastSeenAt: now,
            },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    return { recorded: !recentHit, path: cleanPath, app: cleanApp };
}

export async function recordVisitorHeartbeat({
    app = "landing",
    path = "/",
    title = "",
    visitorId,
    sessionId,
    userAgent = "",
    ipAddress = "",
    user = null,
}) {
    const cleanApp = app === "admin" ? "admin" : "landing";
    const cleanPath = normalizePath(path);
    const { browser, os, device } = parseUserAgent(userAgent);
    const now = new Date();

    await LiveVisitor.findOneAndUpdate(
        { sessionId: String(sessionId).trim().slice(0, 80) },
        {
            $set: {
                visitorId: String(visitorId).trim().slice(0, 80),
                app: cleanApp,
                currentPath: cleanPath,
                pageTitle: String(title || "").trim().slice(0, 200),
                ...(user?._id ? { userId: user._id } : {}),
                ...(user?.fullName ? { userName: user.fullName } : {}),
                ...(user?.email ? { userEmail: user.email } : {}),
                device,
                browser,
                os,
                ipAddress: String(ipAddress || "").slice(0, 64),
                lastSeenAt: now,
            },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    return { ok: true, lastSeenAt: now };
}

export async function getSuperAdminTrafficOverview({ range = "7d", app = "all" } = {}) {
    const start = resolveRangeStart(range);
    const now = new Date();
    const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const liveCutoff = new Date(now.getTime() - LIVE_WINDOW_MS);

    const matchStage = {};
    if (start) matchStage.createdAt = { $gte: start };
    if (app === "landing" || app === "admin") matchStage.app = app;

    const liveFilter = { lastSeenAt: { $gte: liveCutoff } };
    if (app === "landing" || app === "admin") liveFilter.app = app;

    const [
        liveDocs,
        allTimeViews,
        rangeViews,
        todayViews,
        uniqueVisitorsAgg,
        viewsByAppAgg,
        topPagesAgg,
        dailyTrendAgg,
        recentViewsDocs,
    ] = await Promise.all([
        LiveVisitor.find(liveFilter).sort({ lastSeenAt: -1 }).limit(60).lean(),
        PageViewEvent.countDocuments(app === "landing" || app === "admin" ? { app } : {}),
        PageViewEvent.countDocuments(matchStage),
        PageViewEvent.countDocuments({
            ...(app === "landing" || app === "admin" ? { app } : {}),
            createdAt: { $gte: todayStart },
        }),
        PageViewEvent.aggregate([
            { $match: matchStage },
            { $group: { _id: "$visitorId" } },
            { $count: "total" },
        ]),
        PageViewEvent.aggregate([
            { $match: start ? { createdAt: { $gte: start } } : {} },
            { $group: { _id: "$app", views: { $sum: 1 }, visitors: { $addToSet: "$visitorId" } } },
        ]),
        PageViewEvent.aggregate([
            { $match: matchStage },
            {
                $group: {
                    _id: { app: "$app", path: "$path" },
                    views: { $sum: 1 },
                    visitors: { $addToSet: "$visitorId" },
                    lastViewedAt: { $max: "$createdAt" },
                },
            },
            { $sort: { views: -1 } },
            { $limit: 30 },
        ]),
        PageViewEvent.aggregate([
            { $match: matchStage },
            {
                $group: {
                    _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
                    views: { $sum: 1 },
                    visitors: { $addToSet: "$visitorId" },
                },
            },
            { $sort: { _id: 1 } },
            { $limit: 31 },
        ]),
        PageViewEvent.find(matchStage)
            .sort({ createdAt: -1 })
            .limit(30)
            .select("app path title device browser os userEmail visitorId createdAt")
            .lean(),
    ]);

    const liveByVisitor = new Map();
    for (const row of liveDocs) {
        if (!liveByVisitor.has(row.visitorId)) {
            liveByVisitor.set(row.visitorId, row);
        }
    }

    const liveVisitors = Array.from(liveByVisitor.values()).map((v) => ({
        sessionId: v.sessionId,
        visitorId: v.visitorId,
        app: v.app,
        currentPath: v.currentPath,
        pageTitle: v.pageTitle || "",
        userName: v.userName || "",
        userEmail: v.userEmail || "",
        device: v.device || "Desktop",
        browser: v.browser || "Web Browser",
        lastSeenAt: v.lastSeenAt,
        secondsAgo: Math.max(0, Math.round((now.getTime() - new Date(v.lastSeenAt).getTime()) / 1000)),
    }));

    const viewsByApp = { landing: 0, admin: 0, landingUnique: 0, adminUnique: 0 };
    for (const item of viewsByAppAgg) {
        if (item._id === "landing") {
            viewsByApp.landing = item.views || 0;
            viewsByApp.landingUnique = Array.isArray(item.visitors) ? item.visitors.length : 0;
        } else if (item._id === "admin") {
            viewsByApp.admin = item.views || 0;
            viewsByApp.adminUnique = Array.isArray(item.visitors) ? item.visitors.length : 0;
        }
    }

    return {
        range,
        app,
        liveVisitorsCount: liveVisitors.length,
        liveWindowSeconds: Math.round(LIVE_WINDOW_MS / 1000),
        liveVisitors,
        allTimeViews,
        rangeViews,
        todayViews,
        uniqueVisitors: uniqueVisitorsAgg[0]?.total || 0,
        viewsByApp,
        topPages: topPagesAgg.map((p) => ({
            app: p._id.app,
            path: p._id.path,
            views: p.views,
            uniqueVisitors: Array.isArray(p.visitors) ? p.visitors.length : 0,
            lastViewedAt: p.lastViewedAt,
        })),
        dailyTrend: dailyTrendAgg.map((d) => ({
            date: d._id,
            views: d.views,
            uniqueVisitors: Array.isArray(d.visitors) ? d.visitors.length : 0,
        })),
        recentViews: recentViewsDocs.map((v) => ({
            id: v._id.toString(),
            app: v.app,
            path: v.path,
            title: v.title || "",
            device: v.device || "Desktop",
            browser: v.browser || "Web Browser",
            userEmail: v.userEmail || "",
            visitorId: v.visitorId,
            createdAt: v.createdAt,
        })),
    };
}
