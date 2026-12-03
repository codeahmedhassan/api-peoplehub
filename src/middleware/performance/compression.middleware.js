import zlib from "node:zlib";

const MIN_COMPRESS_BYTES = 1024;

function pickEncoding(acceptEncoding = "") {
    const ae = String(acceptEncoding || "").toLowerCase();
    if (!ae) return null;
    // Prefer Brotli (smallest), then Gzip, then Deflate
    if (/\bbr\b/.test(ae)) return "br";
    if (/\bgzip\b/.test(ae)) return "gzip";
    if (/\bdeflate\b/.test(ae)) return "deflate";
    return null;
}

function isBinaryContentType(ct = "") {
    const lower = String(ct).toLowerCase();
    if (!lower) return false;
    return (
        lower.includes("text/event-stream") ||
        lower.includes("application/octet-stream") ||
        lower.includes("application/vnd.") ||
        lower.includes("application/zip") ||
        lower.includes("application/pdf") ||
        lower.startsWith("image/") ||
        lower.startsWith("video/") ||
        lower.startsWith("audio/")
    );
}

function compressAsync(buffer, encoding, callback) {
    if (encoding === "br") {
        zlib.brotliCompress(
            buffer,
            { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } },
            callback
        );
    } else if (encoding === "gzip") {
        zlib.gzip(buffer, { level: 5 }, callback);
    } else {
        zlib.deflate(buffer, { level: 5 }, callback);
    }
}

/**
 * Non-blocking async Brotli / Gzip / Deflate response compression middleware
 * for JSON, CSV, JSONL, XML, and text payloads >= 1 KB.
 */
export function jsonCompressionMiddleware(req, res, next) {
    const encoding = pickEncoding(req.headers["accept-encoding"]);
    if (!encoding) return next();

    const originalJson = res.json.bind(res);
    const originalSend = res.send.bind(res);

    const sendCompressed = (rawBuffer, fallback) => {
        if (
            res.headersSent ||
            res.getHeader("Content-Encoding") ||
            isBinaryContentType(res.getHeader("Content-Type")) ||
            rawBuffer.length < MIN_COMPRESS_BYTES
        ) {
            return fallback();
        }
        compressAsync(rawBuffer, encoding, (err, compressed) => {
            if (err || !compressed || res.headersSent) {
                return fallback();
            }
            res.setHeader("Content-Encoding", encoding);
            res.setHeader("Vary", "Accept-Encoding");
            res.setHeader("Content-Length", String(compressed.length));
            return originalSend(compressed);
        });
        return res;
    };

    res.json = function compressedJson(body) {
        if (res.headersSent || res.getHeader("Content-Encoding")) {
            return originalJson(body);
        }
        try {
            const jsonStr = JSON.stringify(body);
            if (!jsonStr) return originalJson(body);
            const rawBuffer = Buffer.from(jsonStr, "utf8");
            if (rawBuffer.length < MIN_COMPRESS_BYTES) {
                return originalJson(body);
            }
            if (!res.getHeader("Content-Type")) {
                res.setHeader("Content-Type", "application/json; charset=utf-8");
            }
            return sendCompressed(rawBuffer, () => originalJson(body));
        } catch {
            return originalJson(body);
        }
    };

    res.send = function compressedSend(body) {
        if (
            res.headersSent ||
            res.getHeader("Content-Encoding") ||
            isBinaryContentType(res.getHeader("Content-Type"))
        ) {
            return originalSend(body);
        }
        if (typeof body === "string") {
            const rawBuffer = Buffer.from(body, "utf8");
            return sendCompressed(rawBuffer, () => originalSend(body));
        }
        if (Buffer.isBuffer(body)) {
            const ct = String(res.getHeader("Content-Type") || "").toLowerCase();
            const isTextLike =
                !ct ||
                ct.includes("text/") ||
                ct.includes("json") ||
                ct.includes("csv") ||
                ct.includes("xml") ||
                ct.includes("svg");
            if (isTextLike) {
                return sendCompressed(body, () => originalSend(body));
            }
        }
        return originalSend(body);
    };

    return next();
}
