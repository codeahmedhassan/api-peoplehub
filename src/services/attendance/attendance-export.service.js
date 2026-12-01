// src/services/attendance/attendance-export.service.js
import { AttendanceRecord } from "../../model/attendance/attendance.model.js";
import { Employee } from "../../model/employee/employee.model.js";
import { getWorkspaceOrThrow } from "../workspace/workspace.service.js";
import { getCallerRoleContext, buildManagerDirectReportsMongoFilter, calculateRecordHours } from "../employee/employee.service.js";
import { buildCsvBuffer, buildXlsxBuffer, matchesEmployeeBranch } from "../../utils/export.js";

const ATTENDANCE_FALLBACK_HEADERS = [
    "Date", "EmployeeID", "Name", "Branch", "Department", "Designation",
    "WorkArrangement", "EmploymentType", "Status", "Source", "CheckIn", "CheckOut",
    "HoursWorked", "RequiredHours", "ShortHours", "DeviceMarkedPresent", "MarkedBy", "Note",
];

/**
 * Build the list of rows for export. Does not paginate.
 */
async function buildRows(workspace, query, userId = null) {
    const filter = { workspace: workspace._id };
    if (query.from && query.to) {
        filter.date = { $gte: query.from, $lte: query.to };
    }
    if (query.status && query.status !== "all") filter.status = query.status;

    if (userId) {
        const { caller, callerEmployee, isManager } = await getCallerRoleContext(userId, workspace);
        if (isManager) {
            const teamFilter = buildManagerDirectReportsMongoFilter(workspace._id, caller, callerEmployee, { includeSelf: false });
            const teamEmployees = await Employee.find(teamFilter).select("_id").lean();
            filter.employee = { $in: teamEmployees.map((e) => e._id) };
        }
    }

    let records = await AttendanceRecord.find(filter)
        .populate("employee", "firstName lastName employeeId department designation branch workLocation workArrangement employmentType workingHours joiningDate createdAt")
        .populate("markedBy", "fullName")
        .sort({ date: -1, createdAt: -1 })
        .lean();

    records = records.filter((r) => {
        const emp = r.employee;
        if (!emp || typeof emp !== "object") return true;
        const jd = emp.joiningDate || emp.createdAt;
        if (jd) {
            const hireDateStr = jd instanceof Date ? jd.toISOString().slice(0, 10) : String(jd).slice(0, 10);
            if (r.date < hireDateStr && r.source === "auto") {
                return false;
            }
        }
        return true;
    });

    if (query.branch && query.branch !== "all") {
        records = records.filter((r) => matchesEmployeeBranch(r.employee, query.branch));
    }
    if (query.department && query.department !== "all") {
        const targetDept = String(query.department).trim().toLowerCase();
        records = records.filter(
            (r) => r.employee && String(r.employee.department || "").trim().toLowerCase() === targetDept
        );
    }
    if (query.employmentType && query.employmentType !== "all") {
        const targetType = String(query.employmentType).trim().toLowerCase();
        records = records.filter(
            (r) => r.employee && String(r.employee.employmentType || "").trim().toLowerCase() === targetType
        );
    }
    if (query.workArrangement && query.workArrangement !== "all") {
        const targetArr = String(query.workArrangement).trim().toLowerCase();
        records = records.filter(
            (r) => r.employee && String(r.employee.workArrangement || "").trim().toLowerCase() === targetArr
        );
    }
    if (query.q) {
        const q = query.q.toLowerCase();
        records = records.filter((r) => {
            const emp = r.employee || {};
            const hay = `${emp.firstName ?? ""} ${emp.lastName ?? ""} ${emp.employeeId ?? ""}`.toLowerCase();
            return hay.includes(q);
        });
    }

    return records.map((r) => {
        const emp = r.employee || {};
        const markedBy = r.markedBy ? r.markedBy.fullName : "";
        const reqHours = Number(r.requiredHours) || Number(emp.workingHours) || 8;
        const hrs = calculateRecordHours(r, reqHours);
        return {
            Date: r.date,
            EmployeeID: emp.employeeId ?? "",
            Name: `${emp.firstName ?? ""} ${emp.lastName ?? ""}`.trim(),
            Branch: emp.branch || emp.workLocation || "",
            Department: emp.department ?? "",
            Designation: emp.designation ?? "",
            WorkArrangement: emp.workArrangement ?? "",
            EmploymentType: emp.employmentType ?? "",
            Status: r.status,
            Source: r.source,
            CheckIn: r.checkIn ? new Date(r.checkIn).toISOString() : "",
            CheckOut: r.checkOut ? new Date(r.checkOut).toISOString() : "",
            HoursWorked: hrs,
            RequiredHours: reqHours,
            ShortHours: r.shortHours ?? 0,
            DeviceMarkedPresent: r.deviceMarkedPresent ? "yes" : "",
            MarkedBy: markedBy,
            Note: r.note ?? "",
        };
    });
}

/**
 * CSV export (returns a Buffer of UTF-8 CSV with BOM for Excel compatibility).
 */
export async function exportAttendanceCsv(userId, query) {
    const workspace = await getWorkspaceOrThrow(userId);
    const rows = await buildRows(workspace, query, userId);
    return buildCsvBuffer(rows, ATTENDANCE_FALLBACK_HEADERS);
}

/**
 * XLSX export (returns a Buffer).
 */
export async function exportAttendanceXlsx(userId, query) {
    const workspace = await getWorkspaceOrThrow(userId);
    const rows = await buildRows(workspace, query, userId);
    return buildXlsxBuffer(rows, "Attendance", ATTENDANCE_FALLBACK_HEADERS);
}