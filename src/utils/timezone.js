// src/utils/timezone.js
// Small helpers to convert workspace timezone strings (e.g. "UTC+05:00 Pakistan Standard Time")
// into a fixed offset, and compute date strings in that offset.

/**
 * Parse a SETUP_TIMEZONES-style string into an offset in minutes.
 * Returns null if the format isn't recognized.
 *
 * "UTC+05:00 Pakistan Standard Time"  → 300
 * "UTC-08:00 Pacific Time"             → -480
 * "UTC+00:00 Greenwich Mean Time"      → 0
 */
export function parseTimezoneOffsetMinutes(timezoneString) {
    if (typeof timezoneString !== "string") return null;
    const m = timezoneString.match(/^UTC([+-])(\d{2}):(\d{2})/);
    if (!m) return null;
    const sign = m[1] === "+" ? 1 : -1;
    const hours = Number(m[2]);
    const minutes = Number(m[3]);
    return sign * (hours * 60 + minutes);
}

/**
 * Return "YYYY-MM-DD" for the given Date in the given timezone.
 * Falls back to UTC if the timezone string can't be parsed.
 */
export function getDateInTimezone(date, timezoneString) {
    const parsedDate = date instanceof Date ? date : new Date(date ?? Date.now());
    const safeDate = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;

    const offsetMin = parseTimezoneOffsetMinutes(timezoneString);
    if (offsetMin !== null) {
        const shiftMs = offsetMin * 60 * 1000;
        const shifted = new Date(safeDate.getTime() + shiftMs);
        return shifted.toISOString().slice(0, 10);
    }

    // Support standard IANA timezones like "Asia/Karachi" or "America/New_York"
    if (timezoneString && typeof timezoneString === "string") {
        try {
            const parts = new Intl.DateTimeFormat("en-CA", {
                timeZone: timezoneString.trim(),
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
            }).formatToParts(safeDate);
            const y = parts.find((p) => p.type === "year")?.value;
            const m = parts.find((p) => p.type === "month")?.value;
            const day = parts.find((p) => p.type === "day")?.value;
            if (y && m && day) return `${y}-${m}-${day}`;
        } catch {
            // Invalid IANA timezone string — fall back to UTC below
        }
    }

    return safeDate.toISOString().slice(0, 10);
}

/**
 * Return "HH:MM" (24-hour) for the given Date in the given timezone.
 * Falls back to UTC if the timezone string can't be parsed.
 */
export function getTimeHHMMInTimezone(date, timezoneString) {
    const parsedDate = date instanceof Date ? date : new Date(date ?? Date.now());
    const safeDate = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;

    const offsetMin = parseTimezoneOffsetMinutes(timezoneString);
    if (offsetMin !== null) {
        const shiftMs = offsetMin * 60 * 1000;
        const shifted = new Date(safeDate.getTime() + shiftMs);
        return shifted.toISOString().slice(11, 16);
    }

    if (timezoneString && typeof timezoneString === "string") {
        try {
            const parts = new Intl.DateTimeFormat("en-GB", {
                timeZone: timezoneString.trim(),
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
            }).formatToParts(safeDate);
            let h = parts.find((p) => p.type === "hour")?.value || "00";
            const m = parts.find((p) => p.type === "minute")?.value || "00";
            if (h === "24") h = "00";
            return `${h.padStart(2, "0")}:${m.padStart(2, "0")}`;
        } catch {
            // Invalid IANA timezone string — fall back to UTC below
        }
    }

    return safeDate.toISOString().slice(11, 16);
}

/**
 * Validate/normalize an "HH:MM" cut-off string, defaulting to "19:00".
 */
export function normalizeCutoffTime(cutoffTime) {
    const raw = typeof cutoffTime === "string" ? cutoffTime.trim() : "";
    return /^([01]\d|2[0-3]):([0-5]\d)$/.test(raw) ? raw : "19:00";
}

/**
 * Return true if the current local HH:MM is at or past the workspace cutoff HH:MM.
 */
export function hasCutoffTimePassed(nowHHMM, cutoffTime) {
    const normalized = normalizeCutoffTime(cutoffTime);
    if (!nowHHMM || typeof nowHHMM !== "string") return false;
    return nowHHMM >= normalized;
}

/**
 * Return the Date at 00:00:00 in the given timezone, expressed as UTC.
 * Used to compute "the moment a day started" for rollup boundaries.
 */
export function startOfDayInTimezone(dateString, timezoneString) {
    const offsetMin = parseTimezoneOffsetMinutes(timezoneString) ?? 0;
    if (!dateString || typeof dateString !== "string" || !dateString.includes("-")) {
        return new Date();
    }
    const [y, m, d] = dateString.split("-").map(Number);
    const utcMidnight = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
    return new Date(utcMidnight - offsetMin * 60 * 1000);
}

/**
 * Given a "today" (in workspace TZ) and a lookback count, return an array
 * of date strings to process, oldest first, ending on yesterday-in-local-time.
 *
 * The rollup always processes *completed* days, so `today` itself is excluded.
 */
export function getRollupDates(todayLocal, lookbackDays) {
    if (!todayLocal || typeof todayLocal !== "string" || !todayLocal.includes("-")) {
        todayLocal = new Date().toISOString().slice(0, 10);
    }
    const [y, m, d] = todayLocal.split("-").map(Number);
    const out = [];
    for (let i = lookbackDays; i >= 1; i--) {
        const dt = new Date(Date.UTC(y, m - 1, d - i));
        out.push(dt.toISOString().slice(0, 10));
    }
    return out;
}

/**
 * Day of week (0 = Sunday, 6 = Saturday) for a "YYYY-MM-DD" string.
 */
export function dayOfWeek(dateString) {
    if (!dateString || typeof dateString !== "string" || !dateString.includes("-")) {
        return new Date().getUTCDay();
    }
    const [y, m, d] = dateString.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * Return true if the given date is a weekend in the given weekendDays array.
 */
export function isWeekend(dateString, weekendDays) {
    return Array.isArray(weekendDays) && weekendDays.includes(dayOfWeek(dateString));
}

/**
 * Compare two "YYYY-MM-DD" strings. Negative if a < b, zero if equal, positive if a > b.
 */
export function compareDateStrings(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}