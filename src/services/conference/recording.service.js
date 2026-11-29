// src/services/conference/recording.service.js
import mongoose from "mongoose";
import { Conference } from "../../model/conference/conference.model.js";
import { ConferenceRecording } from "../../model/conference/recording.model.js";
import { User } from "../../model/auth/auth.model.js";
import { getWorkspaceOrThrow } from "../workspace/workspace.service.js";
import { determineUserCategory, findEmployeeForUser } from "../chat/chat.service.js";
import {
    assertMeetingRecordingAllowed,
    reserveStorageBytes,
    commitStorageReservation,
    releaseStorageReservation,
    decrementWorkspaceS3Storage,
    getWorkspacePlanUsage,
} from "../workspace/plan.service.js";
import {
    createRecordingEnvelopeKey,
    encryptRecordingChunkWithDek,
    decryptRecordingChunkWithDek,
} from "../storage/document-crypto.service.js";
import {
    uploadEncryptedBlob,
    getEncryptedBlob,
    deleteEncryptedBlob,
    getConferenceRecordingChunkPath,
} from "../storage/s3.service.js";
import { ApiError } from "../../utils/ApiError.js";

function formatRecordingDoc(rec, userMap, confMap, currentUserId, currentCategory) {
    const recUser = userMap.get(rec.recordedBy?.toString()) || null;
    const conf = confMap.get(rec.conference?.toString()) || null;
    const isRecorder = rec.recordedBy?.toString() === currentUserId.toString();
    const isConfHost = conf?.host?.toString() === currentUserId.toString();
    const canDelete = isRecorder || isConfHost || currentCategory === "CEO" || currentCategory === "HR";

    return {
        id: rec._id.toString(),
        conferenceId: rec.conference?.toString(),
        roomCode: rec.roomCode,
        title: rec.title,
        mimeType: rec.mimeType || "video/webm",
        status: rec.status,
        stopReason: rec.stopReason || "",
        fileSize: rec.fileSize || 0,
        durationSec: rec.durationSec || 0,
        chunkCount: Array.isArray(rec.chunks) ? rec.chunks.length : 0,
        endedAt: rec.endedAt,
        createdAt: rec.createdAt,
        canDelete,
        recordedBy: recUser
            ? {
                  id: recUser._id.toString(),
                  name: recUser.fullName || recUser.name || recUser.email,
                  avatar: recUser.avatar || "",
              }
            : { id: rec.recordedBy?.toString() || "", name: "Team Member", avatar: "" },
    };
}

async function formatRecordingSingle(rec, currentUserId, category) {
    const [recUser, conf] = await Promise.all([
        User.findById(rec.recordedBy).select("fullName name email avatar").lean(),
        Conference.findById(rec.conference).select("host title roomCode").lean(),
    ]);
    const userMap = new Map(recUser ? [[recUser._id.toString(), recUser]] : []);
    const confMap = new Map(conf ? [[conf._id.toString(), conf]] : []);
    return formatRecordingDoc(rec, userMap, confMap, currentUserId, category);
}

/**
 * Starts a new server-tracked encrypted recording session on Paid Pro / Business Scale plans.
 */
export async function startConferenceRecording(userId, roomCode, { mimeType = "video/webm", title = "" } = {}) {
    const workspace = await getWorkspaceOrThrow(userId);
    const config = await assertMeetingRecordingAllowed(workspace._id);

    const code = String(roomCode || "").trim().toLowerCase();
    const conf = await Conference.findOne({ roomCode: code, workspace: workspace._id }).lean();
    if (!conf) throw ApiError.notFound("Meeting room not found.");
    if (conf.status === "ended") throw ApiError.badRequest("Cannot record an ended meeting.");

    const isHost = conf.host.toString() === userId.toString();
    const isInvited =
        conf.allowAllWorkspace ||
        (Array.isArray(conf.invitedUsers) && conf.invitedUsers.some((u) => u.toString() === userId.toString()));

    if (!isHost && !isInvited) {
        throw ApiError.forbidden("You do not have access to this conference room.");
    }
    if (!isHost && !conf.settings?.allowParticipantRecording) {
        throw ApiError.forbidden("Only the meeting host can record unless participant recording is enabled.");
    }

    // Immediate non-blocking check so user cannot even begin recording when storage is already exhausted
    const usage = await reserveStorageBytes(workspace._id, 0, { enforceFileSizeLimit: false });
    if (usage.remainingBytes < 64 * 1024) {
        throw ApiError.forbidden(
            "Organization storage is full. Free up space or upgrade your plan before recording.",
            "STORAGE_LIMIT_REACHED"
        );
    }

    const { wrappedDek, kekVersion } = createRecordingEnvelopeKey();
    const recording = await ConferenceRecording.create({
        workspace: workspace._id,
        conference: conf._id,
        roomCode: conf.roomCode,
        title: String(title || `${conf.title} Recording`).trim().slice(0, 180),
        recordedBy: userId,
        mimeType: String(mimeType || "video/webm").slice(0, 80),
        status: "recording",
        fileSize: 0,
        durationSec: 0,
        chunks: [],
        wrappedDek,
        kekVersion,
    });

    const emp = await findEmployeeForUser(userId, workspace._id);
    const userDoc = await User.findById(userId).lean();
    const category = await determineUserCategory(userDoc, workspace, emp);

    return {
        recording: await formatRecordingSingle(recording.toObject(), userId, category),
        remainingStorageBytes: usage.remainingBytes,
        storageLimitBytes: config.storageLimitBytes,
    };
}

/**
 * Atomically reserves quota and saves an encrypted video recording chunk to S3 + MongoDB.
 * If remaining workspace storage hits 0 or cannot fit this chunk, the recording is
 * automatically finalized & saved right away in real time (`storageFull: true`).
 */
export async function appendRecordingChunk(userId, recordingId, buffer, { durationSec = 0 } = {}) {
    const workspace = await getWorkspaceOrThrow(userId);
    await assertMeetingRecordingAllowed(workspace._id);

    const rec = await ConferenceRecording.findOne({ _id: recordingId, workspace: workspace._id });
    if (!rec) throw ApiError.notFound("Recording session not found.");
    if (rec.recordedBy.toString() !== userId.toString()) {
        throw ApiError.forbidden("Only the recording creator can upload chunks.");
    }

    const userDoc = await User.findById(userId).lean();
    const emp = await findEmployeeForUser(userId, workspace._id);
    const category = await determineUserCategory(userDoc, workspace, emp);

    if (rec.status === "ready") {
        return {
            storageFull: rec.stopReason === "storage_full",
            finalized: true,
            recording: await formatRecordingSingle(rec.toObject(), userId, category),
        };
    }

    const chunkSize = buffer?.length || 0;
    if (chunkSize === 0) {
        return {
            storageFull: false,
            finalized: false,
            fileSize: rec.fileSize,
            durationSec: rec.durationSec,
        };
    }

    // Strict atomic reservation against workspace storage limit
    try {
        var reservation = await reserveStorageBytes(workspace._id, chunkSize, {
            enforceFileSizeLimit: false,
        });
    } catch (err) {
        if (err?.code === "STORAGE_LIMIT_REACHED" || err?.statusCode === 403) {
            // Storage hit full mid-recording: finalize all chunks saved so far cleanly!
            rec.status = "ready";
            rec.stopReason = "storage_full";
            rec.endedAt = new Date();
            if (durationSec > rec.durationSec) rec.durationSec = Math.round(durationSec);
            await rec.save();

            return {
                storageFull: true,
                finalized: true,
                remainingStorageBytes: 0,
                recording: await formatRecordingSingle(rec.toObject(), userId, category),
            };
        }
        throw err;
    }

    const chunkIndex = rec.chunks.length;
    const offsetStart = rec.fileSize;
    const offsetEnd = offsetStart + chunkSize - 1;
    let s3Key = getConferenceRecordingChunkPath(
        workspace._id.toString(),
        rec.roomCode,
        rec._id.toString(),
        chunkIndex
    );

    try {
        const encrypted = encryptRecordingChunkWithDek(buffer, {
            wrappedDek: rec.wrappedDek,
            workspaceId: workspace._id.toString(),
            recordingId: rec._id.toString(),
            chunkIndex,
        });

        try {
            await uploadEncryptedBlob(s3Key, encrypted.ciphertext);
        } catch (s3Err) {
            if (/AccessDenied|not authorized/i.test(s3Err?.message)) {
                s3Key = `employees/${workspace._id}/documents/rec-${rec._id.toString()}-${chunkIndex}.enc`;
                await uploadEncryptedBlob(s3Key, encrypted.ciphertext);
            } else {
                throw s3Err;
            }
        }

        const updated = await ConferenceRecording.findByIdAndUpdate(
            rec._id,
            {
                $push: {
                    chunks: {
                        index: chunkIndex,
                        s3Key,
                        size: chunkSize,
                        offsetStart,
                        offsetEnd,
                        iv: encrypted.iv,
                        authTag: encrypted.authTag,
                    },
                },
                $inc: { fileSize: chunkSize },
                $set: {
                    durationSec: Math.max(rec.durationSec || 0, Math.round(Number(durationSec) || 0)),
                },
            },
            { new: true }
        ).lean();

        await commitStorageReservation(workspace._id, {
            reservedBytes: chunkSize,
            s3BytesDelta: chunkSize,
        });

        return {
            storageFull: false,
            finalized: false,
            fileSize: updated?.fileSize || offsetEnd + 1,
            durationSec: updated?.durationSec || rec.durationSec,
            remainingStorageBytes: reservation.remainingBytes,
        };
    } catch (err) {
        await releaseStorageReservation(workspace._id, chunkSize).catch(() => {});
        throw err;
    }
}

/**
 * Finalizes an active recording (manual stop or meeting ended).
 */
export async function finalizeConferenceRecording(userId, recordingId, { durationSec = 0, reason = "manual" } = {}) {
    const workspace = await getWorkspaceOrThrow(userId);
    const rec = await ConferenceRecording.findOne({ _id: recordingId, workspace: workspace._id });
    if (!rec) throw ApiError.notFound("Recording not found.");
    if (rec.recordedBy.toString() !== userId.toString()) {
        throw ApiError.forbidden("Only the recording creator can finalize this recording.");
    }

    if (rec.chunks.length === 0) {
        await ConferenceRecording.deleteOne({ _id: rec._id });
        return { empty: true, recording: null };
    }

    if (rec.status !== "ready") {
        rec.status = "ready";
        rec.stopReason = rec.stopReason || (reason === "storage_full" ? "storage_full" : reason === "host_ended" ? "host_ended" : "manual");
        rec.endedAt = rec.endedAt || new Date();
        if (Number(durationSec) > (rec.durationSec || 0)) {
            rec.durationSec = Math.round(Number(durationSec));
        }
        await rec.save();
    }

    const userDoc = await User.findById(userId).lean();
    const emp = await findEmployeeForUser(userId, workspace._id);
    const category = await determineUserCategory(userDoc, workspace, emp);

    return {
        empty: false,
        recording: await formatRecordingSingle(rec.toObject(), userId, category),
    };
}

/**
 * Lists meeting recordings accessible to the current user + real-time storage summary.
 */
export async function listConferenceRecordings(userId, { roomCode } = {}) {
    const workspace = await getWorkspaceOrThrow(userId);
    const userDoc = await User.findById(userId).lean();
    const emp = await findEmployeeForUser(userId, workspace._id);
    const category = await determineUserCategory(userDoc, workspace, emp);

    // Find conferences the user can access
    let accessibleConfIds = null;
    if (!["CEO", "HR"].includes(category)) {
        const accessibleConfs = await Conference.find({
            workspace: workspace._id,
            $or: [{ host: userId }, { invitedUsers: userId }, { allowAllWorkspace: true }],
        })
            .select("_id")
            .lean();
        accessibleConfIds = accessibleConfs.map((c) => c._id);
    }

    const query = {
        workspace: workspace._id,
        fileSize: { $gt: 0 },
    };
    if (roomCode) query.roomCode = String(roomCode).toLowerCase();
    if (accessibleConfIds !== null) {
        query.$or = [{ recordedBy: userId }, { conference: { $in: accessibleConfIds } }];
    }

    const recs = await ConferenceRecording.find(query).sort({ createdAt: -1 }).limit(50).lean();

    const userIds = Array.from(new Set(recs.map((r) => r.recordedBy?.toString()).filter(Boolean)));
    const confIds = Array.from(new Set(recs.map((r) => r.conference?.toString()).filter(Boolean)));

    const [users, confs, planUsage] = await Promise.all([
        userIds.length > 0 ? User.find({ _id: { $in: userIds } }).select("fullName name email avatar").lean() : [],
        confIds.length > 0 ? Conference.find({ _id: { $in: confIds } }).select("host title roomCode").lean() : [],
        getWorkspacePlanUsage(workspace._id),
    ]);

    const userMap = new Map(users.map((u) => [u._id.toString(), u]));
    const confMap = new Map(confs.map((c) => [c._id.toString(), c]));

    return {
        recordings: recs.map((r) => formatRecordingDoc(r, userMap, confMap, userId, category)),
        storage: {
            usedBytes: planUsage.storageUsedBytes,
            reservedBytes: planUsage.reservedBytes,
            limitBytes: planUsage.storageLimitBytes,
            remainingBytes: planUsage.storageRemainingBytes,
            percent: planUsage.storagePercent,
            meetingRecordingEnabled: Boolean(planUsage.features?.meetingRecording),
            planName: planUsage.planName,
        },
    };
}

/**
 * Authorizes a user for a recording and streams decrypted byte ranges straight to the HTTP response
 * one chunk at a time so downloads start immediately in the browser without server memory buffering.
 */
export async function streamRecordingToResponse(
    userId,
    recordingId,
    { rangeHeader = "", req, res, isDownload = false } = {}
) {
    const workspace = await getWorkspaceOrThrow(userId);
    const rec = await ConferenceRecording.findOne({ _id: recordingId, workspace: workspace._id }).lean();
    if (!rec || !Array.isArray(rec.chunks) || rec.chunks.length === 0) {
        throw ApiError.notFound("Recording not found.");
    }

    const conf = await Conference.findById(rec.conference).lean();
    const userDoc = await User.findById(userId).lean();
    const emp = await findEmployeeForUser(userId, workspace._id);
    const category = await determineUserCategory(userDoc, workspace, emp);

    const isAllowed =
        rec.recordedBy.toString() === userId.toString() ||
        ["CEO", "HR"].includes(category) ||
        conf?.host?.toString() === userId.toString() ||
        conf?.allowAllWorkspace ||
        (Array.isArray(conf?.invitedUsers) && conf.invitedUsers.some((u) => u.toString() === userId.toString()));

    if (!isAllowed) {
        throw ApiError.forbidden("You do not have permission to access this recording.");
    }

    const totalSize = Number(rec.fileSize) || 0;
    if (totalSize <= 0) {
        throw ApiError.notFound("Recording is empty.");
    }

    let start = 0;
    let end = totalSize - 1;
    let isPartial = false;

    if (!isDownload && rangeHeader && typeof rangeHeader === "string" && rangeHeader.startsWith("bytes=")) {
        const parts = rangeHeader.replace("bytes=", "").split("-");
        const parsedStart = Number.parseInt(parts[0], 10);
        const parsedEnd = parts[1] ? Number.parseInt(parts[1], 10) : totalSize - 1;
        if (!Number.isNaN(parsedStart) && parsedStart >= 0 && parsedStart < totalSize) {
            start = parsedStart;
            end = !Number.isNaN(parsedEnd) ? Math.min(totalSize - 1, Math.max(start, parsedEnd)) : totalSize - 1;
            isPartial = true;
        }
    }

    const matchingChunks = rec.chunks.filter(
        (c) => c.offsetEnd >= start && c.offsetStart <= end
    );

    const safeName = String(rec.title || "meeting-recording")
        .replace(/[^a-zA-Z0-9._-]+/g, "-")
        .replace(/^-|-$/g, "");
    const ext = (rec.mimeType || "").includes("mp4") ? "mp4" : "webm";
    const chunkByteLength = Math.max(0, end - start + 1);

    res.status(isPartial ? 206 : 200);
    res.setHeader("Content-Type", rec.mimeType || "video/webm");
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "private, no-store");
    if (isDownload) {
        res.removeHeader("X-Frame-Options");
        res.setHeader("Content-Disposition", `attachment; filename="${safeName || "recording"}.${ext}"`);
        res.setHeader("Content-Length", totalSize);
    } else {
        res.setHeader("Content-Disposition", `inline; filename="${safeName || "recording"}.${ext}"`);
        if (isPartial) {
            res.setHeader("Content-Range", `bytes ${start}-${end}/${totalSize}`);
        }
        res.setHeader("Content-Length", chunkByteLength);
    }

    // Flush response headers immediately so the browser starts native download progress bar without waiting for chunk decryption
    if (typeof res.flushHeaders === "function") {
        res.flushHeaders();
    }

    let aborted = false;
    const onClose = () => {
        aborted = true;
    };
    req?.on?.("close", onClose);
    res.on("close", onClose);

    try {
        for (const chunk of matchingChunks) {
            if (aborted || res.destroyed) break;

            const cipherBuf = await getEncryptedBlob(chunk.s3Key);
            if (aborted || res.destroyed) break;

            const plainBuf = decryptRecordingChunkWithDek(cipherBuf, {
                wrappedDek: rec.wrappedDek,
                iv: chunk.iv,
                authTag: chunk.authTag,
                workspaceId: workspace._id.toString(),
                recordingId: rec._id.toString(),
                chunkIndex: chunk.index,
            });

            const sliceStart = Math.max(0, start - chunk.offsetStart);
            const sliceEnd = Math.min(plainBuf.length, end - chunk.offsetStart + 1);
            if (sliceEnd > sliceStart) {
                const slice = plainBuf.subarray(sliceStart, sliceEnd);
                const canContinue = res.write(slice);
                if (!canContinue && !aborted && !res.destroyed) {
                    await new Promise((resolve) => {
                        const done = () => {
                            res.off("drain", done);
                            res.off("close", done);
                            res.off("error", done);
                            resolve();
                        };
                        res.once("drain", done);
                        res.once("close", done);
                        res.once("error", done);
                    });
                }
            }
        }
        if (!aborted && !res.writableEnded) {
            res.end();
        }
    } finally {
        req?.off?.("close", onClose);
        res.off("close", onClose);
    }
}

/**
 * Verifies permission and returns decrypted byte range stream chunks for viewing or downloading.
 */
export async function getRecordingStreamChunks(userId, recordingId, rangeHeader = "") {
    const workspace = await getWorkspaceOrThrow(userId);
    const rec = await ConferenceRecording.findOne({ _id: recordingId, workspace: workspace._id }).lean();
    if (!rec || !Array.isArray(rec.chunks) || rec.chunks.length === 0) {
        throw ApiError.notFound("Recording not found.");
    }

    const conf = await Conference.findById(rec.conference).lean();
    const userDoc = await User.findById(userId).lean();
    const emp = await findEmployeeForUser(userId, workspace._id);
    const category = await determineUserCategory(userDoc, workspace, emp);

    const isAllowed =
        rec.recordedBy.toString() === userId.toString() ||
        ["CEO", "HR"].includes(category) ||
        conf?.host?.toString() === userId.toString() ||
        conf?.allowAllWorkspace ||
        (Array.isArray(conf?.invitedUsers) && conf.invitedUsers.some((u) => u.toString() === userId.toString()));

    if (!isAllowed) {
        throw ApiError.forbidden("You do not have permission to access this recording.");
    }

    const totalSize = rec.fileSize;
    let start = 0;
    let end = totalSize - 1;
    let isPartial = false;

    if (rangeHeader && typeof rangeHeader === "string" && rangeHeader.startsWith("bytes=")) {
        const parts = rangeHeader.replace("bytes=", "").split("-");
        const parsedStart = Number.parseInt(parts[0], 10);
        const parsedEnd = parts[1] ? Number.parseInt(parts[1], 10) : totalSize - 1;
        if (!Number.isNaN(parsedStart) && parsedStart >= 0 && parsedStart < totalSize) {
            start = parsedStart;
            end = !Number.isNaN(parsedEnd) ? Math.min(totalSize - 1, Math.max(start, parsedEnd)) : totalSize - 1;
            isPartial = true;
        }
    }

    const matchingChunks = rec.chunks.filter(
        (c) => c.offsetEnd >= start && c.offsetStart <= end
    );

    const decryptedParts = [];
    for (const chunk of matchingChunks) {
        const cipherBuf = await getEncryptedBlob(chunk.s3Key);
        const plainBuf = decryptRecordingChunkWithDek(cipherBuf, {
            wrappedDek: rec.wrappedDek,
            iv: chunk.iv,
            authTag: chunk.authTag,
            workspaceId: workspace._id.toString(),
            recordingId: rec._id.toString(),
            chunkIndex: chunk.index,
        });

        const sliceStart = Math.max(0, start - chunk.offsetStart);
        const sliceEnd = Math.min(plainBuf.length, end - chunk.offsetStart + 1);
        if (sliceEnd > sliceStart) {
            decryptedParts.push(plainBuf.subarray(sliceStart, sliceEnd));
        }
    }

    return {
        recording: rec,
        buffer: Buffer.concat(decryptedParts),
        isPartial,
        start,
        end,
        totalSize,
    };
}

/**
 * Permanently deletes a conference recording's encrypted S3 chunks, DB record, and reclaims storage in real time.
 */
export async function deleteConferenceRecording(userId, recordingId) {
    const workspace = await getWorkspaceOrThrow(userId);
    const rec = await ConferenceRecording.findOne({ _id: recordingId, workspace: workspace._id });
    if (!rec) throw ApiError.notFound("Recording not found.");

    const conf = await Conference.findById(rec.conference).select("host").lean();
    const userDoc = await User.findById(userId).lean();
    const emp = await findEmployeeForUser(userId, workspace._id);
    const category = await determineUserCategory(userDoc, workspace, emp);

    const canDelete =
        rec.recordedBy.toString() === userId.toString() ||
        conf?.host?.toString() === userId.toString() ||
        ["CEO", "HR"].includes(category);

    if (!canDelete) {
        throw ApiError.forbidden("You do not have permission to delete this recording.");
    }

    const freedBytes = Number(rec.fileSize) || 0;
    for (const chunk of rec.chunks || []) {
        try {
            await deleteEncryptedBlob(chunk.s3Key);
        } catch (err) {
            console.error(`[deleteConferenceRecording] S3 delete error for ${chunk.s3Key}:`, err.message);
        }
    }

    await ConferenceRecording.deleteOne({ _id: rec._id });
    if (freedBytes > 0) {
        await decrementWorkspaceS3Storage(workspace._id, freedBytes);
    }

    return { id: rec._id.toString(), freedBytes };
}
