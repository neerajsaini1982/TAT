namespace Server.Dtos;

// One calendar day within an employee's hours report — either a worked day
// (WorkedMinutes set), an absence (IsAbsent, from ShiftAssignment.IsAbsent),
// or neither if the employee was scheduled but hasn't clocked in yet and
// hasn't been marked absent. StillClockedIn covers an entry with no
// ClockOutAt yet, where worked/net time can't be computed.
public record DailyHoursDto(
    DateOnly Date,
    int? WorkedMinutes,
    int BreakMinutes,
    int LunchMinutes,
    int? NetWorkedMinutes,
    // What the day's published shift(s) called for: shift span less scheduled
    // lunch (breaks aren't subtracted, same as NetWorkedMinutes). Null on a
    // day with no assignment at all (sick-only day). Still set on an absent
    // day, so the missed time shows up as variance.
    int? ScheduledMinutes,
    // NetWorkedMinutes split by pay rate under the location's overtime rules
    // (see OvertimeCalculator): RegularMinutes + OvertimeMinutes (1.5x) +
    // DoubleTimeMinutes (2x) = NetWorkedMinutes. All 0 on days
    // NetWorkedMinutes is null (not yet clocked out). Weekly and seventh-day
    // rules can make a day overtime even when it's short.
    int RegularMinutes,
    int OvertimeMinutes,
    int DoubleTimeMinutes,
    bool IsAbsent,
    string? AbsenceNote,
    bool LeftEarly,
    string? LeftEarlyNote,
    bool StillClockedIn,
    bool HasLongBreak,
    bool HasLongLunch,
    List<string> Notes,
    // Manually entered by an admin, not derived from a clock — the sum of
    // ShiftAssignment.SickMinutes (via SetSickMinutes, for a day the
    // employee was scheduled) and any SickTimeEntry rows (via
    // SickTimeEntriesController, for a day they weren't). ShiftAssignmentId
    // is the target for the former write — usually the day's only
    // assignment (see BuildDay for the rare multiple-assignment case) — and
    // is null on a day with no assignment at all, i.e. sick time entered
    // entirely through SickTimeEntriesController. SickRecords lists each
    // source of SickMinutes separately so an admin can remove just the one
    // recorded by mistake.
    int SickMinutes,
    int? ShiftAssignmentId,
    List<SickRecordDto> SickRecords,
    // Approved time off on this date (TimeOffRequestDay rows), split by
    // whether it was paid when approved. Paid counts in Total Paid; unpaid
    // is shown for information only. Neither is worked time, so neither
    // feeds overtime. Breakdown is "Vacation 8h"-style labels per type.
    int PaidTimeOffMinutes = 0,
    int UnpaidTimeOffMinutes = 0,
    List<string>? TimeOffBreakdown = null);

// One source of a day's sick minutes. Exactly one of the ids is set:
// SickTimeEntryId for a manually added entry, ShiftAssignmentId for sick
// hours stored on a scheduled shift.
public record SickRecordDto(
    int? SickTimeEntryId,
    int? ShiftAssignmentId,
    int Minutes,
    string? Note);

// Consolidated totals for one employee across the requested date range — the
// top level of the drill-down report (see ReportsController). Days is the
// per-date breakdown an admin expands into.
//
// OpenEntryDays is called out at this level (not just per-day) because it's
// exactly what explains an otherwise-mysterious "–" in TotalWorkedMinutes/
// TotalNetWorkedMinutes: those totals only sum the days that have a
// ClockOutAt, so an employee who took a break/lunch but never clocked out
// can show real break/lunch totals alongside a blank worked/net total —
// this is the flag that tells the admin why, instead of it looking broken.
public record EmployeeHoursReportDto(
    int EmployeeId,
    string FullName,
    // Account.IsOvertimeExempt — all of this employee's worked time is
    // regular, whatever the location's overtime rules say.
    bool IsOvertimeExempt,
    int TotalWorkedMinutes,
    int TotalBreakMinutes,
    int TotalLunchMinutes,
    int TotalNetWorkedMinutes,
    int TotalScheduledMinutes,
    int TotalRegularMinutes,
    int TotalOvertimeMinutes,
    int TotalDoubleTimeMinutes,
    int AbsentDays,
    int OpenEntryDays,
    int TotalSickMinutes,
    List<DailyHoursDto> Days,
    int TotalPaidTimeOffMinutes = 0,
    int TotalUnpaidTimeOffMinutes = 0);

// See ReportsController.EmailHoursReport. EmployeeIds null = everyone in the
// report; TestToAddress set = send one [TEST] copy there instead.
public record EmailHoursReportRequest(
    string? LocationCode,
    DateOnly StartDate,
    DateOnly EndDate,
    List<int>? EmployeeIds,
    string? TestToAddress);

// Full names in each bucket, so the admin sees exactly who didn't get one.
public record EmailHoursReportResultDto(List<string> Sent, List<string> SkippedNoEmail, List<string> Failed);

// One absence in the call-out report. CoveredByName is null when nobody was
// put on the shift.
public record CallOutDetailDto(
    DateOnly Date,
    string ShiftName,
    TimeOnly ShiftStartTime,
    TimeOnly ShiftEndTime,
    string? Note,
    string? CoveredByName);

// One shift an employee covered for someone else — described by the absent
// employee's shift, not the longer combined one the cover employee may have
// ended up on. WasAlreadyWorking is true when they had a shift of their own
// that day and stayed on.
public record CoverDetailDto(
    DateOnly Date,
    string ShiftName,
    TimeOnly ShiftStartTime,
    TimeOnly ShiftEndTime,
    string CoveredForName,
    bool WasAlreadyWorking);

// One employee's reliability picture over a date range: how often they were
// scheduled, how often they were marked absent (and whether cover was
// found), and how often they stepped in for someone else. Only posted
// shifts count, as in the hours report.
public record EmployeeCallOutReportDto(
    int EmployeeId,
    string FullName,
    int ScheduledShifts,
    int CallOuts,
    int CallOutsCovered,
    int ShiftsCovered,
    List<CallOutDetailDto> CallOutDetails,
    List<CoverDetailDto> CoverDetails);

// One posted shift in the employee schedule report. ScheduledMinutes is the
// shift span less scheduled lunch, as in DailyHoursDto.
public record ScheduledShiftDto(
    DateOnly Date,
    string ShiftName,
    TimeOnly ShiftStartTime,
    TimeOnly ShiftEndTime,
    int ScheduledMinutes);
