// src/services/realtime/rtcSignaling.service.js
import { WebSocketServer, WebSocket } from "ws";
import { COOKIE_NAMES } from "../../constants/index.js";
import { verifyAccessToken, verifyWsToken } from "../../utils/tokens.js";
import { User } from "../../model/auth/auth.model.js";
import { Workspace } from "../../model/workspace/workspace.model.js";
import { Employee } from "../../model/employee/employee.model.js";
import { Conference } from "../../model/conference/conference.model.js";
import { Conversation } from "../../model/chat/conversation.model.js";
import { resolvePlanConfig } from "../workspace/plan.service.js";

/**
 * In-memory low-latency WebSocket signaling & presence hub.
 * Tracks active WebSockets per userId and active conference rooms per roomCode.
 */
const userSockets = new Map(); // userId -> Set<WebSocket>
const roomPeers = new Map(); // roomCode -> Map<userId, { ws, userInfo, mediaState, joinedAt }>

function parseCookieHeader(cookieStr = "") {
    const out = {};
    for (const part of String(cookieStr).split(";")) {
        const idx = part.indexOf("=");
        if (idx === -1) continue;
        const key = part.slice(0, idx).trim();
        const val = decodeURIComponent(part.slice(idx + 1).trim());
        out[key] = val;
    }
    return out;
}

function safeSend(ws, payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
        ws.send(JSON.stringify(payload));
    } catch {
        // non-fatal
    }
}

export function emitToUser(userId, type, data = {}) {
    if (!userId) return;
    const set = userSockets.get(String(userId));
    if (!set || set.size === 0) return;
    const msg = JSON.stringify({ type, ...data });
    for (const sock of set) {
        if (sock.readyState === WebSocket.OPEN) {
            try {
                sock.send(msg);
            } catch {
                // ignore
            }
        }
    }
}

export function emitToUsers(userIds = [], type, data = {}) {
    for (const uid of userIds) {
        emitToUser(uid, type, data);
    }
}

export function emitToRoom(roomCode, type, data = {}, excludeUserId = null) {
    const room = roomPeers.get(String(roomCode).toLowerCase());
    if (!room) return;
    const msg = JSON.stringify({ type, roomCode, ...data });
    for (const [uid, entry] of room.entries()) {
        if (excludeUserId && uid === String(excludeUserId)) continue;
        if (entry.ws?.readyState === WebSocket.OPEN) {
            try {
                entry.ws.send(msg);
            } catch {
                // ignore
            }
        }
    }
}

export function getActiveRoomCount(roomCode) {
    const room = roomPeers.get(String(roomCode).toLowerCase());
    return room ? room.size : 0;
}

export function getActiveRoomUserIds(roomCode) {
    const room = roomPeers.get(String(roomCode).toLowerCase());
    return room ? Array.from(room.keys()) : [];
}

async function resolveSocketUser(req, reqUrl) {
    const cookies = parseCookieHeader(req.headers.cookie || "");
    const wsToken = reqUrl.searchParams.get("token");
    const accessToken = cookies[COOKIE_NAMES.ACCESS_TOKEN];

    let userId = null;
    if (wsToken) {
        try {
            const decoded = verifyWsToken(wsToken);
            userId = decoded.sub;
        } catch {
            // fallback to cookie
        }
    }
    if (!userId && accessToken) {
        try {
            const decoded = verifyAccessToken(accessToken);
            userId = decoded.sub;
        } catch {
            return null;
        }
    }
    if (!userId) return null;

    const user = await User.findById(userId)
        .select("fullName name email avatar role systemRole workspaceId status")
        .lean();
    if (!user || user.status === "inactive" || user.status === "suspended") return null;

    let workspace = await Workspace.findOne({ owner: user._id }).select("_id companyName subscription accessRevoked").lean();
    if (!workspace && user.workspaceId) {
        workspace = await Workspace.findById(user.workspaceId).select("_id companyName subscription accessRevoked").lean();
    }
    if (!workspace) {
        const emp = await Employee.findOne({
            $or: [{ linkedUser: user._id }, { loginEmail: user.email?.toLowerCase() }],
        }).select("workspace designation department systemRole avatar").lean();
        if (emp?.workspace) {
            workspace = await Workspace.findById(emp.workspace).select("_id companyName subscription accessRevoked").lean();
        }
    }
    if (!workspace || workspace.accessRevoked) return null;

    const empProfile = await Employee.findOne({
        workspace: workspace._id,
        $or: [{ linkedUser: user._id }, { loginEmail: user.email?.toLowerCase() }],
    }).select("designation department systemRole avatar").lean();

    return {
        userId: user._id.toString(),
        workspaceId: workspace._id.toString(),
        subscription: workspace.subscription,
        userInfo: {
            id: user._id.toString(),
            name: user.fullName || user.name || user.email,
            email: user.email,
            avatar: user.avatar || empProfile?.avatar || "",
            role: empProfile?.designation || empProfile?.systemRole || user.systemRole || user.role || "Employee",
        },
    };
}

async function leaveRoomInternal(ws, roomCode) {
    const code = String(roomCode || "").toLowerCase();
    if (!code) return;
    const room = roomPeers.get(code);
    if (!room) return;

    const uid = ws._auth?.userId;
    if (!uid) return;
    const existing = room.get(uid);
    if (!existing || existing.ws !== ws) return;

    room.delete(uid);
    ws._joinedRooms?.delete(code);

    emitToRoom(code, "peer-left", { userId: uid });

    if (room.size === 0) {
        roomPeers.delete(code);
    }

    // Persist activeParticipantIds cleanly without blocking signaling
    const remainingIds = Array.from(room.keys());
    Conference.updateOne(
        { roomCode: code },
        { $set: { activeParticipantIds: remainingIds } }
    ).catch(() => {});
}

export function initRtcSignalingServer(httpServer, { allowedOrigins = new Set(), isProd = false } = {}) {
    const wss = new WebSocketServer({
        noServer: true,
        perMessageDeflate: false, // Zero compression latency for sub-50ms RTC signaling frames
        maxPayload: 256 * 1024,
    });

    httpServer.on("upgrade", async (req, socket, head) => {
        try {
            const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
            if (reqUrl.pathname !== "/ws/rtc") {
                return;
            }

            const origin = String(req.headers.origin || "").replace(/\/$/, "");
            if (origin) {
                const originOk =
                    allowedOrigins.has(origin) ||
                    (!isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));
                if (!originOk) {
                    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
                    socket.destroy();
                    return;
                }
            }

            const auth = await resolveSocketUser(req, reqUrl);
            if (!auth) {
                socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
                socket.destroy();
                return;
            }

            wss.handleUpgrade(req, socket, head, (ws) => {
                ws._auth = auth;
                ws._joinedRooms = new Set();
                ws.isAlive = true;
                wss.emit("connection", ws, req);
            });
        } catch {
            socket.destroy();
        }
    });

    wss.on("connection", (ws) => {
        const { userId, workspaceId, userInfo } = ws._auth;

        if (!userSockets.has(userId)) {
            userSockets.set(userId, new Set());
        }
        userSockets.get(userId).add(ws);

        safeSend(ws, { type: "connected", userId, workspaceId });

        ws.on("pong", () => {
            ws.isAlive = true;
        });

        ws.on("message", async (raw) => {
            let msg;
            try {
                msg = JSON.parse(raw.toString("utf8"));
            } catch {
                return;
            }
            if (!msg || typeof msg.type !== "string") return;

            if (msg.type === "ping") {
                safeSend(ws, { type: "pong", ts: msg.ts || Date.now() });
                return;
            }

            if (msg.type === "join-room") {
                const code = String(msg.roomCode || "").trim().toLowerCase();
                if (!code) return;

                const conf = await Conference.findOne({ roomCode: code, workspace: workspaceId }).lean();
                if (!conf) {
                    safeSend(ws, { type: "room-error", roomCode: code, message: "Meeting room not found." });
                    return;
                }
                if (conf.status === "ended") {
                    safeSend(ws, { type: "room-error", roomCode: code, message: "This meeting has already ended." });
                    return;
                }

                const isHost = conf.host.toString() === userId;
                const isInvited =
                    conf.allowAllWorkspace ||
                    (Array.isArray(conf.invitedUsers) && conf.invitedUsers.some((u) => u.toString() === userId));

                if (!isHost && !isInvited) {
                    safeSend(ws, { type: "room-error", roomCode: code, message: "You are not invited to this meeting." });
                    return;
                }

                // Refresh workspace plan limit from DB on room join
                const wsDoc = await Workspace.findById(workspaceId).select("subscription").lean();
                const planConfig = resolvePlanConfig(wsDoc?.subscription);
                if (!planConfig.features.videoConferencing) {
                    safeSend(ws, { type: "room-error", roomCode: code, message: "Video conferencing requires an upgraded plan." });
                    return;
                }

                if (!roomPeers.has(code)) {
                    roomPeers.set(code, new Map());
                }
                const room = roomPeers.get(code);

                const alreadyInRoom = room.has(userId);
                if (!alreadyInRoom && room.size >= planConfig.maxMeetingParticipants) {
                    safeSend(ws, {
                        type: "room-error",
                        roomCode: code,
                        code: "MEETING_CAPACITY_REACHED",
                        message: `Meeting is at your ${planConfig.planName} capacity (${planConfig.maxMeetingParticipants} participants).`,
                    });
                    return;
                }

                // Close duplicate socket in same room cleanly if user rejoined from another tab
                if (alreadyInRoom && room.get(userId).ws !== ws) {
                    const prevWs = room.get(userId).ws;
                    safeSend(prevWs, { type: "kicked", roomCode: code, reason: "Joined from another window" });
                    prevWs._joinedRooms?.delete(code);
                }

                const mediaState = {
                    audio: msg.mediaState?.audio !== false,
                    video: msg.mediaState?.video !== false,
                    screen: Boolean(msg.mediaState?.screen),
                    speaking: false,
                };

                // Snapshot current peers BEFORE adding self
                const existingPeers = Array.from(room.entries())
                    .filter(([uid]) => uid !== userId)
                    .map(([uid, entry]) => ({
                        userId: uid,
                        userInfo: entry.userInfo,
                        mediaState: entry.mediaState,
                        isHost: conf.host.toString() === uid,
                    }));

                room.set(userId, { ws, userInfo, mediaState, joinedAt: Date.now() });
                ws._joinedRooms.add(code);

                safeSend(ws, {
                    type: "room-joined",
                    roomCode: code,
                    conferenceId: conf._id.toString(),
                    title: conf.title,
                    hostId: conf.host.toString(),
                    maxParticipants: planConfig.maxMeetingParticipants,
                    peers: existingPeers,
                });

                emitToRoom(
                    code,
                    "peer-joined",
                    {
                        userId,
                        userInfo,
                        mediaState,
                        isHost,
                    },
                    userId
                );

                // Transition scheduled -> live & track participants asynchronously
                const activeIds = Array.from(room.keys());
                const maxReached = Math.max(conf.maxConcurrentReached || 0, activeIds.length);
                Conference.updateOne(
                    { _id: conf._id },
                    {
                        $set: {
                            status: "live",
                            ...(conf.startedAt ? {} : { startedAt: new Date() }),
                            activeParticipantIds: activeIds,
                            maxConcurrentReached: maxReached,
                        },
                    }
                ).catch(() => {});
                return;
            }

            if (msg.type === "leave-room") {
                await leaveRoomInternal(ws, msg.roomCode);
                return;
            }

            // Ultra-fast O(1) WebRTC SDP / ICE forwarding
            if (msg.type === "rtc-signal") {
                const code = String(msg.roomCode || "").trim().toLowerCase();
                const toUserId = String(msg.toUserId || "");
                const room = roomPeers.get(code);
                if (!room || !room.has(userId) || !room.has(toUserId)) return;

                const target = room.get(toUserId);
                safeSend(target.ws, {
                    type: "rtc-signal",
                    roomCode: code,
                    fromUserId: userId,
                    fromUserInfo: userInfo,
                    signalType: msg.signalType,
                    payload: msg.payload,
                });
                return;
            }

            if (msg.type === "media-state") {
                const code = String(msg.roomCode || "").trim().toLowerCase();
                const room = roomPeers.get(code);
                const self = room?.get(userId);
                if (!self) return;
                self.mediaState = {
                    ...self.mediaState,
                    ...(msg.mediaState || {}),
                };
                emitToRoom(code, "media-state", { userId, mediaState: self.mediaState }, userId);
                return;
            }

            if (msg.type === "recording-state") {
                const code = String(msg.roomCode || "").trim().toLowerCase();
                const room = roomPeers.get(code);
                if (!room || !room.has(userId)) return;
                emitToRoom(
                    code,
                    "recording-state",
                    {
                        userId,
                        userName: userInfo.name,
                        isRecording: Boolean(msg.isRecording),
                    },
                    userId
                );
                return;
            }

            if (msg.type === "in-call-chat") {
                const code = String(msg.roomCode || "").trim().toLowerCase();
                const text = String(msg.text || "").trim().slice(0, 2000);
                const room = roomPeers.get(code);
                if (!room || !room.has(userId) || !text) return;
                emitToRoom(code, "in-call-chat", {
                    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                    sender: userInfo,
                    text,
                    createdAt: new Date().toISOString(),
                });
                return;
            }

            if (msg.type === "host-action") {
                const code = String(msg.roomCode || "").trim().toLowerCase();
                const room = roomPeers.get(code);
                if (!room || !room.has(userId)) return;
                const conf = await Conference.findOne({ roomCode: code, workspace: workspaceId }).select("host conversation").lean();
                if (!conf || conf.host.toString() !== userId) return;

                if (msg.action === "mute-all") {
                    emitToRoom(code, "force-mute", { byHost: userInfo.name }, userId);
                } else if (msg.action === "mute-peer" && msg.targetUserId) {
                    const target = room.get(String(msg.targetUserId));
                    if (target) {
                        safeSend(target.ws, { type: "force-mute", roomCode: code, byHost: userInfo.name });
                    }
                } else if (msg.action === "end-room") {
                    emitToRoom(code, "room-ended", { byHost: userInfo.name });
                    for (const entry of room.values()) {
                        entry.ws._joinedRooms?.delete(code);
                    }
                    roomPeers.delete(code);
                    await Conference.updateOne(
                        { _id: conf._id },
                        { $set: { status: "ended", endedAt: new Date(), activeParticipantIds: [] } }
                    );
                    if (conf.conversation) {
                        await Conversation.updateOne(
                            { _id: conf.conversation, activeConference: conf._id },
                            { $set: { activeConference: null } }
                        );
                    }
                }
            }
        });

        ws.on("close", async () => {
            const set = userSockets.get(userId);
            if (set) {
                set.delete(ws);
                if (set.size === 0) {
                    userSockets.delete(userId);
                }
            }
            if (ws._joinedRooms && ws._joinedRooms.size > 0) {
                for (const code of Array.from(ws._joinedRooms)) {
                    await leaveRoomInternal(ws, code);
                }
            }
        });
    });

    // Heartbeat keep-alive every 25s (prevents Nginx/ALB idle WebSocket timeouts)
    const heartbeat = setInterval(() => {
        for (const ws of wss.clients) {
            if (ws.isAlive === false) {
                ws.terminate();
                continue;
            }
            ws.isAlive = false;
            try {
                ws.ping();
            } catch {
                // ignore
            }
        }
    }, 25000);

    if (heartbeat.unref) heartbeat.unref();

    return wss;
}
