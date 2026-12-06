// src/services/conference/conference.service.js
import crypto from "node:crypto";
import mongoose from "mongoose";
import { Conference } from "../../model/conference/conference.model.js";
import { Conversation } from "../../model/chat/conversation.model.js";
import { ChatMessage } from "../../model/chat/message.model.js";
import { User } from "../../model/auth/auth.model.js";
import { Employee } from "../../model/employee/employee.model.js";
import { getWorkspaceOrThrow } from "../workspace/workspace.service.js";
import { createNotification } from "../notification/notification.service.js";
import {
    resolvePlanConfig,
    assertVideoConferencingAllowed,
} from "../workspace/plan.service.js";
import { createWsToken } from "../../utils/tokens.js";
import { ApiError } from "../../utils/ApiError.js";
import {
    emitToUsers,
    emitToRoom,
    getActiveRoomCount,
    getActiveRoomUserIds,
} from "../realtime/rtcSignaling.service.js";
import { determineUserCategory, findEmployeeForUser } from "../chat/chat.service.js";

const DEFAULT_STUN_SERVERS = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" },
];

/**
 * Builds WebRTC ICE servers (STUN + optional TURN/Coturn ephemeral HMAC credentials).
 */
export function buildIceServers(userId) {
    const iceServers = [...DEFAULT_STUN_SERVERS];

    const rawTurnUrls = String(process.env.TURN_URLS || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (rawTurnUrls.length > 0) {
        if (process.env.TURN_STATIC_SECRET) {
            const ttl = 12 * 3600;
            const unixTs = Math.floor(Date.now() / 1000) + ttl;
            const username = `${unixTs}:${userId.toString()}`;
            const credential = crypto
                .createHmac("sha1", process.env.TURN_STATIC_SECRET)
                .update(username)
                .digest("base64");
            iceServers.push({ urls: rawTurnUrls, username, credential });
        } else if (process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
            iceServers.push({
                urls: rawTurnUrls,
                username: process.env.TURN_USERNAME,
                credential: process.env.TURN_CREDENTIAL,
            });
        }
    }

    return iceServers;
}

/**
 * Checks if caller can host/create video conferences:
 * CEO, HR, Managers (by role, designation, or direct reports), or explicit `conferences.host` permission.
 */
async function resolveConferenceAuthority(userId, workspace) {
    const user = await User.findById(userId).lean();
    if (!user) throw ApiError.unauthorized("User not found");

    const emp = await findEmployeeForUser(userId, workspace._id);
    const category = await determineUserCategory(user, workspace, emp);

    const perms = (emp?.permissions && Object.keys(emp.permissions).length > 0)
        ? emp.permissions
        : (user.permissions || {});

    if (category === "CEO") {
        return { user, emp, category, canHost: true };
    }

    const explicitHostPerm = perms?.conferences?.host;
    const isLeadership = ["CEO", "HR", "Manager"].includes(category);
    const canHost = explicitHostPerm !== undefined ? Boolean(explicitHostPerm) : isLeadership;

    return { user, emp, category, canHost };
}

function generateRoomCode() {
    return `conf-${crypto.randomBytes(4).toString("hex")}`;
}

async function formatConference(conf, currentUserId, workspaceId) {
    const userIds = new Set();
    if (conf.host) userIds.add(conf.host.toString());
    for (const u of conf.invitedUsers || []) {
        userIds.add(u.toString());
    }
    const activeIds = getActiveRoomUserIds(conf.roomCode);
    for (const u of activeIds) {
        userIds.add(u.toString());
    }

    const users = await User.find({ _id: { $in: Array.from(userIds) } })
        .select("fullName name email avatar role systemRole")
        .lean();
    const userMap = new Map(users.map((u) => [u._id.toString(), u]));

    const hostUser = userMap.get(conf.host.toString());
    const invited = (conf.invitedUsers || []).map((uid) => {
        const u = userMap.get(uid.toString());
        return u
            ? {
                  id: u._id.toString(),
                  name: u.fullName || u.name || u.email,
                  email: u.email,
                  avatar: u.avatar || "",
                  role: u.systemRole || u.role || "Employee",
              }
            : null;
    }).filter(Boolean);

    const liveCount = getActiveRoomCount(conf.roomCode);

    return {
        id: conf._id.toString(),
        roomCode: conf.roomCode,
        title: conf.title,
        description: conf.description || "",
        status: conf.status,
        allowAllWorkspace: Boolean(conf.allowAllWorkspace),
        conversationId: conf.conversation ? conf.conversation.toString() : null,
        host: hostUser
            ? {
                  id: hostUser._id.toString(),
                  name: hostUser.fullName || hostUser.name || hostUser.email,
                  email: hostUser.email,
                  avatar: hostUser.avatar || "",
              }
            : { id: conf.host.toString(), name: "Host", email: "", avatar: "" },
        isHost: conf.host.toString() === currentUserId.toString(),
        invitedUsers: invited,
        activeParticipantCount: liveCount > 0 ? liveCount : (conf.activeParticipantIds?.length || 0),
        maxConcurrentReached: conf.maxConcurrentReached || 0,
        scheduledFor: conf.scheduledFor,
        startedAt: conf.startedAt,
        endedAt: conf.endedAt,
        settings: {
            muteOnEntry: Boolean(conf.settings?.muteOnEntry),
            allowScreenShare: conf.settings?.allowScreenShare !== false,
            allowInCallChat: conf.settings?.allowInCallChat !== false,
            allowParticipantRecording: Boolean(conf.settings?.allowParticipantRecording),
        },
        createdAt: conf.createdAt,
        workspaceId: workspaceId.toString(),
    };
}

/**
 * Returns WebRTC bootstrap credentials (ICE/STUN/TURN, signed WS token, and plan quotas).
 */
export async function getRtcBootstrapConfig(userId) {
    const workspace = await getWorkspaceOrThrow(userId);
    const config = resolvePlanConfig(workspace.subscription);
    const { canHost, category } = await resolveConferenceAuthority(userId, workspace);

    return {
        wsToken: createWsToken(userId, workspace._id),
        iceServers: buildIceServers(userId),
        canHost,
        userCategory: category,
        quota: {
            plan: config.plan,
            planName: config.planName,
            isPaid: config.isPaid,
            videoConferencing: config.features.videoConferencing,
            meetingRecording: config.features.meetingRecording,
            maxMeetingParticipants: config.maxMeetingParticipants,
            groupChat: config.features.groupChat,
            maxGroupChatMembers: config.maxGroupChatMembers,
        },
        livekitConfigured: Boolean(process.env.LIVEKIT_URL && process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET),
    };
}

/**
 * Lists live/scheduled/recent conferences visible to the current user + directory of workspace users for inviting.
 */
export async function listConferences(userId) {
    const workspace = await getWorkspaceOrThrow(userId);
    const config = resolvePlanConfig(workspace.subscription);
    const { canHost, category } = await resolveConferenceAuthority(userId, workspace);

    const visibilityFilter =
        category === "CEO"
            ? { workspace: workspace._id }
            : {
                  workspace: workspace._id,
                  $or: [
                      { host: userId },
                      { invitedUsers: userId },
                      { allowAllWorkspace: true },
                  ],
              };

    const [confs, allUsers, allEmps] = await Promise.all([
        Conference.find(visibilityFilter).sort({ status: -1, createdAt: -1 }).limit(40).lean(),
        User.find({
            $or: [{ _id: workspace.owner }, { workspaceId: workspace._id }],
            status: { $ne: "suspended" },
        })
            .select("fullName name email avatar role systemRole")
            .lean(),
        Employee.find({ workspace: workspace._id })
            .select("linkedUser loginEmail workEmail personalEmail designation department systemRole avatar")
            .lean(),
    ]);

    const empByUser = new Map();
    const empByEmail = new Map();
    for (const e of allEmps) {
        if (e.linkedUser) empByUser.set(e.linkedUser.toString(), e);
        if (e.loginEmail) empByEmail.set(e.loginEmail.toLowerCase(), e);
        if (e.workEmail) empByEmail.set(e.workEmail.toLowerCase(), e);
    }

    const directory = allUsers
        .filter((u) => u._id.toString() !== userId.toString())
        .map((u) => {
            const emp = empByUser.get(u._id.toString()) || empByEmail.get((u.email || "").toLowerCase());
            return {
                id: u._id.toString(),
                name: u.fullName || u.name || u.email,
                email: u.email,
                avatar: u.avatar || emp?.avatar || "",
                role: emp?.systemRole || u.systemRole || u.role || "Employee",
                designation: emp?.designation || u.systemRole || u.role || "",
                department: emp?.department || "",
            };
        });

    const formatted = await Promise.all(confs.map((c) => formatConference(c, userId, workspace._id)));

    return {
        conferences: formatted,
        directory,
        canHost,
        userCategory: category,
        quota: {
            plan: config.plan,
            planName: config.planName,
            isPaid: config.isPaid,
            videoConferencing: config.features.videoConferencing,
            meetingRecording: config.features.meetingRecording,
            maxMeetingParticipants: config.maxMeetingParticipants,
        },
    };
}

/**
 * Creates a new live or scheduled video conference (or launches one directly inside a Chat / Group Chat).
 */
export async function createConference(userId, body = {}) {
    const workspace = await getWorkspaceOrThrow(userId);
    const { user, canHost } = await resolveConferenceAuthority(userId, workspace);

    if (!canHost) {
        throw ApiError.forbidden("Only CEO, HR, Managers, or authorized hosts can start new video conferences.");
    }

    let invitedUserIds = Array.isArray(body.invitedUserIds)
        ? Array.from(new Set(body.invitedUserIds.map(String).filter((id) => mongoose.isValidObjectId(id) && id !== userId.toString())))
        : [];

    let linkedConversation = null;
    if (body.conversationId && mongoose.isValidObjectId(body.conversationId)) {
        linkedConversation = await Conversation.findOne({
            _id: body.conversationId,
            workspace: workspace._id,
            participants: userId,
        });
        if (!linkedConversation) {
            throw ApiError.notFound("Conversation not found.");
        }
        // If there's already an active live conference in this conversation, return it cleanly!
        if (linkedConversation.activeConference) {
            const existingConf = await Conference.findOne({
                _id: linkedConversation.activeConference,
                status: { $ne: "ended" },
            }).lean();
            if (existingConf) {
                return await formatConference(existingConf, userId, workspace._id);
            }
        }
        const convMemberIds = linkedConversation.participants
            .map((p) => p.toString())
            .filter((id) => id !== userId.toString());
        invitedUserIds = Array.from(new Set([...invitedUserIds, ...convMemberIds]));
    }

    const totalExpected = 1 + invitedUserIds.length;
    const planConfig = await assertVideoConferencingAllowed(workspace._id, body.allowAllWorkspace ? 1 : totalExpected);

    if (body.allowParticipantRecording && !planConfig.features.meetingRecording) {
        throw ApiError.forbidden(
            "Encrypted Cloud Meeting Recording is available exclusively on the Paid Pro (PKR 13,499/mo) and Business Scale (PKR 32,999/mo) plans.",
            "PLAN_UPGRADE_REQUIRED"
        );
    }

    const isScheduled = Boolean(body.scheduledFor);
    const title = String(body.title || "").trim() ||
        (linkedConversation?.type === "group" && linkedConversation?.name
            ? `${linkedConversation.name} Meeting`
            : "Team Video Meeting");

    const conf = await Conference.create({
        workspace: workspace._id,
        roomCode: generateRoomCode(),
        title,
        description: String(body.description || "").trim(),
        host: userId,
        conversation: linkedConversation ? linkedConversation._id : null,
        invitedUsers: invitedUserIds,
        allowAllWorkspace: Boolean(body.allowAllWorkspace),
        status: isScheduled ? "scheduled" : "live",
        scheduledFor: isScheduled ? new Date(body.scheduledFor) : null,
        startedAt: isScheduled ? null : new Date(),
        settings: {
            muteOnEntry: Boolean(body.muteOnEntry),
            allowScreenShare: body.allowScreenShare !== false,
            allowInCallChat: body.allowInCallChat !== false,
            allowParticipantRecording: planConfig.features.meetingRecording
                ? Boolean(body.allowParticipantRecording)
                : false,
        },
    });

    if (linkedConversation) {
        linkedConversation.activeConference = conf._id;
        const callText = `Started a video meeting: "${title}"`;
        await ChatMessage.create({
            workspace: workspace._id,
            conversation: linkedConversation._id,
            sender: userId,
            messageType: "call",
            text: callText,
            deliveredTo: [{ user: userId, deliveredAt: new Date() }],
            readBy: [{ user: userId, readAt: new Date() }],
        });
        for (const uid of invitedUserIds) {
            const cur = (linkedConversation.unreadCounts?.get(uid) || 0) + 1;
            linkedConversation.unreadCounts.set(uid, cur);
        }
        linkedConversation.unreadCounts.set(userId.toString(), 0);
        linkedConversation.lastMessage = {
            text: callText,
            sender: userId,
            createdAt: new Date(),
        };
        await linkedConversation.save();
    }

    const formatted = await formatConference(conf.toObject(), userId, workspace._id);

    // Push instant real-time WebSocket ring + notification to invited team members
    if (!isScheduled && invitedUserIds.length > 0) {
        emitToUsers(invitedUserIds, "conference:incoming", {
            conference: formatted,
            callerName: user.fullName || user.email,
        });

        for (const targetId of invitedUserIds) {
            createNotification({
                workspaceId: workspace._id,
                recipientId: targetId,
                title: `Video meeting started: ${title}`,
                message: `${user.fullName || "A teammate"} invited you to join a live video meeting.`,
                type: "conference_invite",
                link: `/conferences/${conf.roomCode}`,
                metadata: { roomCode: conf.roomCode, conferenceId: conf._id.toString() },
            }).catch(() => {});
        }
    }

    return formatted;
}

/**
 * Fetches a conference room by roomCode after verifying workspace membership, invite access, and plan limits.
 */
export async function getConferenceByRoomCode(userId, roomCode) {
    const workspace = await getWorkspaceOrThrow(userId);
    const code = String(roomCode || "").trim().toLowerCase();

    const conf = await Conference.findOne({ roomCode: code, workspace: workspace._id }).lean();
    if (!conf) {
        throw ApiError.notFound("Meeting room not found.");
    }

    const config = await assertVideoConferencingAllowed(workspace._id, 1);

    const isHost = conf.host.toString() === userId.toString();
    const isInvited =
        conf.allowAllWorkspace ||
        (Array.isArray(conf.invitedUsers) && conf.invitedUsers.some((u) => u.toString() === userId.toString()));

    if (!isHost && !isInvited) {
        throw ApiError.forbidden("You are not invited to join this video meeting.");
    }

    const formatted = await formatConference(conf, userId, workspace._id);
    return {
        conference: formatted,
        wsToken: createWsToken(userId, workspace._id),
        iceServers: buildIceServers(userId),
        maxMeetingParticipants: config.maxMeetingParticipants,
        meetingRecordingEnabled: Boolean(config.features.meetingRecording),
    };
}

/**
 * Updates live conference settings (host or CEO), including allowParticipantRecording, and notifies room in real time.
 */
export async function updateConferenceSettings(userId, roomCode, settingsPatch = {}) {
    const workspace = await getWorkspaceOrThrow(userId);
    const { category } = await resolveConferenceAuthority(userId, workspace);
    const code = String(roomCode || "").trim().toLowerCase();

    const conf = await Conference.findOne({ roomCode: code, workspace: workspace._id });
    if (!conf) throw ApiError.notFound("Meeting not found.");
    if (conf.host.toString() !== userId.toString() && category !== "CEO") {
        throw ApiError.forbidden("Only the meeting host can change meeting settings.");
    }

    if (typeof settingsPatch.allowParticipantRecording === "boolean") {
        if (settingsPatch.allowParticipantRecording) {
            const planCfg = resolvePlanConfig(workspace.subscription);
            if (!planCfg.features.meetingRecording) {
                throw ApiError.forbidden(
                    "Encrypted Cloud Meeting Recording is available exclusively on the Paid Pro (PKR 13,499/mo) and Business Scale (PKR 32,999/mo) plans.",
                    "PLAN_UPGRADE_REQUIRED"
                );
            }
        }
        conf.settings.allowParticipantRecording = settingsPatch.allowParticipantRecording;
    }
    if (typeof settingsPatch.muteOnEntry === "boolean") {
        conf.settings.muteOnEntry = settingsPatch.muteOnEntry;
    }
    await conf.save();

    emitToRoom(conf.roomCode, "recording-policy", {
        allowParticipantRecording: Boolean(conf.settings.allowParticipantRecording),
        updatedBy: userId.toString(),
    });

    return await formatConference(conf.toObject(), userId, workspace._id);
}

/**
 * Ends an active conference (host or CEO).
 */
export async function endConference(userId, idOrCode) {
    const workspace = await getWorkspaceOrThrow(userId);
    const { category } = await resolveConferenceAuthority(userId, workspace);

    const query = mongoose.isValidObjectId(idOrCode)
        ? { _id: idOrCode, workspace: workspace._id }
        : { roomCode: String(idOrCode).toLowerCase(), workspace: workspace._id };

    const conf = await Conference.findOne(query);
    if (!conf) throw ApiError.notFound("Meeting not found.");

    if (conf.host.toString() !== userId.toString() && category !== "CEO") {
        throw ApiError.forbidden("Only the meeting host or CEO can end this meeting.");
    }

    conf.status = "ended";
    conf.endedAt = new Date();
    conf.activeParticipantIds = [];
    await conf.save();

    if (conf.conversation) {
        await Conversation.updateOne(
            { _id: conf.conversation, activeConference: conf._id },
            { $set: { activeConference: null } }
        );
    }

    emitToRoom(conf.roomCode, "room-ended", { byHost: "Host" });

    return await formatConference(conf.toObject(), userId, workspace._id);
}

/**
 * Updates invited participants for an active or scheduled meeting within plan bounds.
 */
export async function updateConferenceInvites(userId, idOrCode, { invitedUserIds = [] } = {}) {
    const workspace = await getWorkspaceOrThrow(userId);
    const { user, category } = await resolveConferenceAuthority(userId, workspace);

    const query = mongoose.isValidObjectId(idOrCode)
        ? { _id: idOrCode, workspace: workspace._id }
        : { roomCode: String(idOrCode).toLowerCase(), workspace: workspace._id };

    const conf = await Conference.findOne(query);
    if (!conf) throw ApiError.notFound("Meeting not found.");
    if (conf.host.toString() !== userId.toString() && category !== "CEO") {
        throw ApiError.forbidden("Only the meeting host or CEO can invite additional participants.");
    }

    const cleanIds = Array.from(
        new Set(invitedUserIds.map(String).filter((id) => mongoose.isValidObjectId(id) && id !== conf.host.toString()))
    );
    await assertVideoConferencingAllowed(workspace._id, 1 + cleanIds.length);

    const prevSet = new Set((conf.invitedUsers || []).map((id) => id.toString()));
    const newlyAdded = cleanIds.filter((id) => !prevSet.has(id));

    conf.invitedUsers = cleanIds;
    await conf.save();

    const formatted = await formatConference(conf.toObject(), userId, workspace._id);
    if (conf.status === "live" && newlyAdded.length > 0) {
        emitToUsers(newlyAdded, "conference:incoming", {
            conference: formatted,
            callerName: user.fullName || user.email,
        });
    }
    return formatted;
}
