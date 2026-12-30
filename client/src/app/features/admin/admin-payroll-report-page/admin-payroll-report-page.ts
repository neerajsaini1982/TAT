import { Component, OnInit, ViewChild, computed, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSelectModule } from '@angular/material/select';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatTable, MatTableModule } from '@angular/material/table';
import { MatDialog } from '@angular/material/dialog';
import { Observable } from 'rxjs';

import { DailyHoursDto, EmployeeHoursReportDto, ReportsApi, SickRecordDto } from '../../../core/reports-api';
import { SickTimeEntriesApi } from '../../../core/sick-time-entries-api';
import { ShiftAssignmentsApi } from '../../../core/shift-assignments-api';
import { formatDurationOrDash } from '../../../core/duration-format';
import { addDays, dayOfWeekLabel, formatDate, toMmDdYyyy } from '../../../core/week-utils';
import { Auth } from '../../../core/auth';
import { SickHoursDialog } from '../sick-hours-dialog/sick-hours-dialog';
import { PayrollHoursChart } from '../payroll-hours-chart/payroll-hours-chart';

@Component({
  selector: 'app-admin-payroll-report-page',
  imports: [
    FormsModule,
    MatCardModule,
    MatFormFieldModule,
    MatInputModule,
    MatButtonModule,
    MatIconModule,
    MatSelectModule,
    MatTableModule,
    MatButtonToggleModule,
    PayrollHoursChart,
  ],
  templateUrl: './admin-payroll-report-page.html',
  styleUrl: './admin-payroll-report-page.scss',
  // Wide table — opts out of the shell's 960px column (styles.scss).
  host: { class: 'full-width-page' },
})
export class AdminPayrollReportPage implements OnInit {
  private readonly reportsApi = inject(ReportsApi);
  private readonly route = inject(ActivatedRoute);
  private readonly dialog = inject(MatDialog);
  private readonly auth = inject(Auth);
  private readonly sickTimeEntriesApi = inject(SickTimeEntriesApi);
  private readonly shiftAssignmentsApi = inject(ShiftAssignmentsApi);
  protected readonly locationCode = this.route.snapshot.paramMap.get('locationCode')!;

  // This page is reachable by Lead and Employee as well as Admin/Sa (see
  // adminGuard/employeeGuard), but POST /api/sick-time-entries is Admin/Sa-only
  // server-side — hide the "Add Sick Hours" button rather than let a
  // Lead/Employee open a dialog that can only 403 on save. Also gates
  // removing sick hours, which has the same server-side rule.
  protected readonly canAddSickHours = this.auth.role() === 'Admin' || this.auth.role() === 'Sa';
  // Same Admin/Sa-only rule for emailing hours (POST /api/reports/hours/email).
  protected readonly canEmailHours = this.canAddSickHours;

  // CdkTable only re-evaluates matRowDef's `when` predicate when it
  // re-renders rows, which a plain signal update elsewhere doesn't trigger
  // on its own — renderRows() after toggling forces that re-check.
  @ViewChild(MatTable) private matTable?: MatTable<EmployeeHoursReportDto>;

  protected readonly columns = [
    'expand',
    'fullName',
    'netWorkedTime',
    'overtimeTime',
    'doubleTimeTime',
    'sickTime',
    'paidTimeOff',
    'unpaidTimeOff',
    'totalTime',
    'notes',
  ];

  // Defaults to the trailing week, same as the report is most often run.
  protected startDate = formatDate(addDays(new Date(), -6));
  protected endDate = formatDate(new Date());
  // The range the loaded report actually covers — startDate/endDate are the
  // inputs, which the admin can change without re-running.
  private ranStartDate = this.startDate;
  private ranEndDate = this.endDate;

  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly report = signal<EmployeeHoursReportDto[]>([]);
  private readonly expandedIds = signal<ReadonlySet<number>>(new Set());

  // 'all' or one employeeId — deliberately not reset by run(), so switching
  // date ranges keeps the admin looking at the same employee. Options are
  // always derived from the full (unfiltered) report so the dropdown itself
  // doesn't shrink to just the one currently selected.
  protected readonly selectedEmployeeId = signal<number | 'all'>('all');

  protected readonly viewMode = signal<'table' | 'chart'>('table');

  protected readonly employeeOptions = computed(() => {
    const byId = new Map<number, string>();
    for (const row of this.report()) {
      byId.set(row.employeeId, row.fullName);
    }
    return [...byId.entries()]
      .map(([employeeId, fullName]) => ({ employeeId, fullName }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  });

  protected readonly filteredReport = computed(() => {
    const rows = this.report();
    const selected = this.selectedEmployeeId();
    return selected === 'all' ? rows : rows.filter((r) => r.employeeId === selected);
  });

  // Bound via matRowDef's `when` so the detail row simply doesn't render
  // (rather than rendering collapsed/empty) until its employee is expanded.
  protected readonly isExpandedRow = (_index: number, row: EmployeeHoursReportDto): boolean =>
    this.expandedIds().has(row.employeeId);

  // Grand totals across every employee currently visible (i.e. respecting
  // the employee filter) — rendered as a footer row under the table.
  protected readonly totals = computed(() => {
    const rows = this.filteredReport();
    return {
      regularMinutes: rows.reduce((sum, r) => sum + r.totalRegularMinutes, 0),
      overtimeMinutes: rows.reduce((sum, r) => sum + r.totalOvertimeMinutes, 0),
      doubleTimeMinutes: rows.reduce((sum, r) => sum + r.totalDoubleTimeMinutes, 0),
      sickMinutes: rows.reduce((sum, r) => sum + r.totalSickMinutes, 0),
      paidTimeOffMinutes: rows.reduce((sum, r) => sum + r.totalPaidTimeOffMinutes, 0),
      unpaidTimeOffMinutes: rows.reduce((sum, r) => sum + r.totalUnpaidTimeOffMinutes, 0),
      totalMinutes: rows.reduce((sum, r) => sum + this.totalMinutes(r), 0),
      absentDays: rows.reduce((sum, r) => sum + r.absentDays, 0),
      openEntryDays: rows.reduce((sum, r) => sum + r.openEntryDays, 0),
    };
  });

  // Total Hours = regular + overtime + double time + sick, i.e. every paid
  // minute in the range regardless of column. Equivalent to
  // totalNetWorkedMinutes (which already includes the overtime and
  // double-time) + totalSickMinutes. ADP takes each rate as its own entry, so
  // the server splits them (totalRegular/Overtime/DoubleTimeMinutes) under
  // the location's overtime rules.
  totalMinutes(emp: EmployeeHoursReportDto): number {
    // Paid time off counts too; unpaid time off never does.
    return emp.totalNetWorkedMinutes + emp.totalSickMinutes + emp.totalPaidTimeOffMinutes;
  }

  ngOnInit(): void {
    this.run();
  }

  // keepExpanded leaves the open employee rows open, for reloading after an
  // edit made from inside one.
  run(keepExpanded = false): void {
    if (this.endDate < this.startDate) {
      this.error.set('End date must be on or after start date.');
      return;
    }

    this.loading.set(true);
    this.error.set(null);
    const startDate = this.startDate;
    const endDate = this.endDate;
    this.reportsApi.getHoursReport(this.locationCode, startDate, endDate).subscribe({
      next: (report) => {
        this.ranStartDate = startDate;
        this.ranEndDate = endDate;
        this.report.set(report);
        if (!keepExpanded) {
          this.expandedIds.set(new Set());
        }
        this.loading.set(false);
      },
      error: (err) => {
        this.error.set(err?.error ?? 'Failed to load report.');
        this.loading.set(false);
      },
    });
  }

  openAddSickHours(): void {
    this.dialog
      .open(SickHoursDialog, { data: { locationCode: this.locationCode }, autoFocus: 'dialog' })
      .afterClosed()
      .subscribe((saved) => {
        if (saved) {
          this.run();
        }
      });
  }

  removeSickHours(emp: EmployeeHoursReportDto, day: DailyHoursDto, record: SickRecordDto): void {
    const what = `${this.formatDuration(record.minutes)} of sick hours for ${emp.fullName} on ${this.dayLabel(day.date)}`;
    if (!confirm(`Remove ${what}?`)) return;

    const request: Observable<unknown> =
      record.sickTimeEntryId !== null
        ? this.sickTimeEntriesApi.delete(record.sickTimeEntryId)
        : this.shiftAssignmentsApi.setSickMinutes(record.shiftAssignmentId!, 0);
    request.subscribe({
      next: () => this.run(true),
      error: (err) => this.error.set(err?.error ?? 'Failed to remove sick hours.'),
    });
  }

  // Sends exactly what's on screen: the dates the report was last run for
  // (not whatever is sitting unapplied in the date inputs) and the employees
  // the filter currently shows. Loaded on demand (see lazy-dialogs.ts) —
  // only Admin/Sa ever open this.
  async openEmailHours(): Promise<void> {
    const { PayrollEmailDialog } = await import('../lazy-dialogs');
    this.dialog.open(PayrollEmailDialog, {
      data: {
        locationCode: this.locationCode,
        startDate: this.ranStartDate,
        endDate: this.ranEndDate,
        employees: this.filteredReport().map((r) => ({ employeeId: r.employeeId, fullName: r.fullName })),
      },
      autoFocus: 'dialog',
    });
  }

  toggle(employeeId: number): void {
    this.expandedIds.update((current) => {
      const next = new Set(current);
      if (next.has(employeeId)) {
        next.delete(employeeId);
      } else {
        next.add(employeeId);
      }
      return next;
    });
    this.matTable?.renderRows();
  }

  isExpanded(employeeId: number): boolean {
    return this.expandedIds().has(employeeId);
  }

  formatDuration(minutes: number): string {
    return formatDurationOrDash(minutes);
  }

  // Decimal-hours form of a duration (e.g. 72h 15m -> "72.25") — this is
  // the number that actually goes into ADP, which takes hours as a decimal
  // rather than hours-and-minutes.
  formatDecimalHours(minutes: number): string {
    return (minutes / 60).toFixed(2);
  }

  dayLabel(isoDate: string): string {
    return `${dayOfWeekLabel(isoDate)} ${toMmDdYyyy(isoDate)}`;
  }
}
