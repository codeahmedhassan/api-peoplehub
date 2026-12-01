import XLSX from "xlsx";
import { sanitizeCsvCell } from "./security.js";

/**
 * Sanitize a filter label for safe inclusion in a Content-Disposition filename.
 */
export function sanitizeFilenameSlug(value, fallback = "") {
    const cleaned = String(value || "")
        .trim()
        .replace(/[^a-zA-Z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "");
    return cleaned || fallback;
}

/**
 * Match an employee's branch/location case-insensitively against a filter value.
 * Supports employees stored with either `branch` or `workLocation`.
 */
export function matchesEmployeeBranch(emp, branchFilter) {
    if (!branchFilter) return true;
    if (!emp || typeof emp !== "object") return false;
    const target = String(branchFilter).trim().toLowerCase();
    if (!target || target === "all") return true;
    const b = String(emp.branch || "").trim().toLowerCase();
    const wl = String(emp.workLocation || "").trim().toLowerCase();
    return b === target || wl === target;
}

/**
 * Build a formula-safe UTF-8 BOM CSV buffer suitable for Excel and Sheets.
 */
export function buildCsvBuffer(rows, fallbackHeaders = []) {
    const headers = rows.length > 0 ? Object.keys(rows[0]) : fallbackHeaders;

    const escapeCell = (val) => {
        const safe = String(sanitizeCsvCell(val ?? ""));
        if (safe.includes(",") || safe.includes('"') || safe.includes("\n") || safe.includes("\r")) {
            return `"${safe.replace(/"/g, '""')}"`;
        }
        return safe;
    };

    const lines = [headers.map(escapeCell).join(",")];
    for (const row of rows) {
        lines.push(headers.map((h) => escapeCell(row[h])).join(","));
    }

    return Buffer.from("\uFEFF" + lines.join("\n"), "utf8");
}

/**
 * Build an XLSX workbook buffer with sanitized cells.
 */
export function buildXlsxBuffer(rows, sheetName = "Export", fallbackHeaders = []) {
    const safeRows = rows.map((row) => {
        const out = {};
        for (const [k, v] of Object.entries(row)) {
            out[k] = typeof v === "number" ? v : sanitizeCsvCell(v ?? "");
        }
        return out;
    });

    const ws = safeRows.length > 0
        ? XLSX.utils.json_to_sheet(safeRows)
        : XLSX.utils.aoa_to_sheet([fallbackHeaders]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, String(sheetName).slice(0, 31) || "Export");
    return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
}
