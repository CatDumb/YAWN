"use client";

import {
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";

import { AppPage } from "@/features/app-shell/app-page";
import { AuditStreamComparison } from "@/features/work-in-office/audit-stream-comparison";
import { apiFetch } from "@/lib/api";
import { responseDetail, userFacingError } from "@/lib/errors";
import { formatMessage, languageFromDocument, messagesFor } from "@/lib/i18n";
import {
  assignmentLabel,
  formatDay,
  localeFor,
  periodStateLabel,
  reasonLabel,
} from "@/lib/labels";

type LedgerRow = {
  date: string;
  eligible: boolean;
  reason: string | null;
  assignment_status: string;
  rule_version: number | null;
  expected_fraction: string;
  approval_credit: string;
  self_submitted_credit: string;
  review_state: string | null;
  approval_method: string | null;
  location_choice: string | null;
};
type Period = {
  id: number;
  name: string;
  state: string;
  start_date: string;
  end_date: string;
};
type PeriodChoices = { company_date: string; periods: Period[] };
type Report = PeriodChoices & {
  approved_days: string;
  self_submitted_days: string;
  expected_fraction_sum: string;
  expected_display: string;
  ratio_display: string;
  balance: string;
  self_submitted_ratio_display: string;
  self_submitted_balance: string;
  percentage: string | null;
  unrounded_percentage: string | null;
  pending_count: number;
  pending_assignment_count: number;
  remaining_eligible_days: number | null;
  timezone: string;
  period_id: number;
  period_state: string;
  reconciliation_cutoff: string;
  revision: number | null;
  corrects_revision: number | null;
  start_date: string;
  end_date: string;
  ledger: LedgerRow[];
};
type Range = { start: string; end: string };
type RangeMode = "period" | "month" | "custom";
type ReportsCopy = ReturnType<typeof messagesFor>["reports"];

const narrowScreen = "(max-width: 47.99rem)";

function subscribeToWidth(callback: () => void) {
  const media = window.matchMedia(narrowScreen);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

function visualProgress(percentage: string | null) {
  return percentage === null
    ? 0
    : Math.min(100, Math.max(0, Number(percentage)));
}

function reviewLabel(value: string | null, copy: ReportsCopy) {
  if (value === null) return copy.noRecord;
  if (value === "draft") return copy.reviewDraft;
  if (value === "pending") return copy.reviewPending;
  if (value === "pending_assignment") return copy.reviewPendingAssignment;
  if (value === "approved") return copy.reviewApproved;
  if (value === "rejected") return copy.reviewRejected;
  if (value === "not_required") return copy.reviewNotRequired;
  if (value === "expired_pending") return copy.reviewExpiredPending;
  return value;
}

function locationLabel(value: string | null) {
  const copy = messagesFor().workInOffice;
  if (value === "in_office") return copy.inOffice;
  if (value === "not_in_office") return copy.notInOffice;
  return "—";
}

function earlier(first: string, second: string) {
  return first < second ? first : second;
}

function monthsOf(period: Period, today: string) {
  const last = earlier(period.end_date, today).slice(0, 7);
  const months: string[] = [];
  for (let month = period.start_date.slice(0, 7); month <= last;) {
    months.push(month);
    const [year, number] = month.split("-").map(Number);
    month =
      number === 12
        ? `${year + 1}-01`
        : `${year}-${String(number + 1).padStart(2, "0")}`;
  }
  return months;
}

function monthRange(period: Period, month: string, today: string): Range {
  const [year, number] = month.split("-").map(Number);
  const lastDay = new Date(year, number, 0).getDate();
  const first = `${month}-01`;
  return {
    start: first > period.start_date ? first : period.start_date,
    end: earlier(`${month}-${lastDay}`, earlier(period.end_date, today)),
  };
}

function monthLabel(month: string) {
  return new Intl.DateTimeFormat(localeFor(), {
    month: "long",
    year: "numeric",
  }).format(new Date(`${month}-01T00:00:00`));
}

/** Ordinary weekends carry no information unless something was recorded on them. */
function isNotable(row: LedgerRow) {
  return row.eligible || row.review_state !== null || row.reason !== "Weekend";
}

function DeficitNotice({
  copy,
  report,
}: {
  copy: ReportsCopy;
  report: Report;
}) {
  if (Number(report.balance) >= 0) return null;
  const days = report.balance.replace("-", "");
  if (report.period_state !== "final")
    return (
      <div className="alert alert-warning" role="status">
        <span>{formatMessage(copy.deficitOpen, { days })}</span>
      </div>
    );
  // Part of a final period can be short while the period itself met its target.
  const period = report.periods.find(({ id }) => id === report.period_id);
  const coversPeriod =
    report.start_date === period?.start_date &&
    report.end_date === period?.end_date;
  return coversPeriod ? (
    <div className="alert alert-error" role="status">
      <span>{formatMessage(copy.deficitFinal, { days })}</span>
    </div>
  ) : null;
}

function Ledger({ copy, report }: { copy: ReportsCopy; report: Report }) {
  const [showAll, setShowAll] = useState(false);
  const narrow = useSyncExternalStore(
    subscribeToWidth,
    () => window.matchMedia(narrowScreen).matches,
    () => false,
  );
  const rows = showAll ? report.ledger : report.ledger.filter(isNotable);
  const cells = (row: LedgerRow) => [
    [
      copy.eligibility,
      row.reason === null ? copy.eligible : reasonLabel(row.reason),
    ],
    [copy.assignment, assignmentLabel(row.assignment_status)],
    [
      copy.rule,
      row.rule_version === null
        ? copy.noRule
        : formatMessage(copy.ruleVersion, { version: row.rule_version }),
    ],
    [copy.workLocation, locationLabel(row.location_choice)],
    [copy.wioReview, reviewLabel(row.review_state, copy)],
    [copy.expected, row.expected_fraction],
    [copy.approved, row.approval_credit],
    [copy.selfSubmitted, row.self_submitted_credit],
  ];

  return (
    <section aria-label={copy.ledgerLabel} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-base-content/70 text-sm" role="status">
          {formatMessage(copy.daysShown, {
            shown: rows.length,
            total: report.ledger.length,
          })}
        </p>
        <label className="label cursor-pointer gap-3">
          <input
            checked={showAll}
            className="checkbox"
            onChange={(event) => setShowAll(event.target.checked)}
            type="checkbox"
          />
          <span>{copy.showAllDays}</span>
        </label>
      </div>
      {narrow ? (
        <ul className="space-y-2">
          {rows.map((row) => (
            <li key={row.date}>
              <details className="collapse-arrow bg-base-200 collapse">
                <summary className="collapse-title">
                  <span className="font-medium">{formatDay(row.date)}</span>
                  <span className="text-base-content/70 block text-sm">
                    {row.reason === null
                      ? formatMessage(copy.dayCredit, {
                          expected: row.expected_fraction,
                          approved: row.approval_credit,
                        })
                      : reasonLabel(row.reason)}
                  </span>
                </summary>
                <dl className="collapse-content grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  {cells(row).map(([label, value]) => (
                    <div key={label}>
                      <dt className="text-base-content/70">{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            </li>
          ))}
        </ul>
      ) : (
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{copy.date}</th>
                <th scope="col">{copy.eligibility}</th>
                <th scope="col">{copy.assignment}</th>
                <th scope="col">{copy.rule}</th>
                <th scope="col">{copy.workLocation}</th>
                <th scope="col">{copy.wioReview}</th>
                <th scope="col">{copy.expected}</th>
                <th scope="col">{copy.approved}</th>
                <th scope="col">{copy.selfSubmitted}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.date}>
                  <td className="whitespace-nowrap">{formatDay(row.date)}</td>
                  {cells(row).map(([label, value]) => (
                    <td key={label}>{value}</td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={6} scope="row">
                  {copy.total}
                </th>
                <td>{report.expected_fraction_sum}</td>
                <td>{report.approved_days}</td>
                <td>{report.self_submitted_days}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}

export default function ReportsPage() {
  const language = languageFromDocument();
  const copy = messagesFor(language).reports;
  const [choices, setChoices] = useState<PeriodChoices | null>(null);
  const [periodId, setPeriodId] = useState<number | null>(null);
  const [mode, setMode] = useState<RangeMode>("period");
  const [month, setMonth] = useState("");
  const [custom, setCustom] = useState<Range>({ start: "", end: "" });
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async (range?: Range) => {
    const { calculateFailed } = messagesFor().reports;
    setLoading(true);
    setError(null);
    const query = range
      ? `?start_date=${range.start}&end_date=${range.end}`
      : "";
    try {
      const response = await apiFetch(`/api/v1/reports/${query}`);
      if (!response.ok) {
        setError(await responseDetail(response.clone(), calculateFailed));
        if (response.status !== 400) return;
        // The first report can fail because no period covers today; others stay selectable.
        const available = (await response.json()) as PeriodChoices;
        setChoices(available);
        setPeriodId((current) => current ?? available.periods[0]?.id ?? null);
        return;
      }
      const data = (await response.json()) as Report;
      setReport(data);
      setChoices(data);
      setPeriodId(data.period_id);
      setCustom({ start: data.start_date, end: data.end_date });
    } catch (reason) {
      setError(userFacingError(reason, calculateFailed));
    } finally {
      setLoading(false);
    }
  }, []);

  async function exportCsv() {
    if (!report) return;
    setExporting(true);
    setError(null);
    try {
      const response = await apiFetch(
        `/api/v1/reports/csv/?start_date=${report.start_date}&end_date=${report.end_date}&language=${language}`,
      );
      if (!response.ok) {
        setError(await responseDetail(response, copy.exportFailed));
        return;
      }
      const href = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = href;
      link.download = "work-in-office-report.csv";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 0);
    } catch (reason) {
      setError(userFacingError(reason, copy.exportFailed));
    } finally {
      setExporting(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const today = choices?.company_date ?? "";
  const period = choices?.periods.find(({ id }) => id === periodId);
  const months = period ? monthsOf(period, today) : [];
  const selectedMonth = months.includes(month) ? month : (months.at(-1) ?? "");
  const lastDay = period ? earlier(period.end_date, today) : undefined;

  function calculate(event: FormEvent) {
    event.preventDefault();
    if (!period || mode === "custom") void load(custom);
    else if (mode === "month")
      void load(monthRange(period, selectedMonth, today));
    else
      void load({
        start: period.start_date,
        end: earlier(period.end_date, today),
      });
  }

  return (
    <AppPage>
      <section className="space-y-6">
        <header>
          <p className="text-primary font-semibold">{copy.eyebrow}</p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight">
            {copy.title}
          </h1>
          <p className="text-base-content/70 mt-2">{copy.intro}</p>
        </header>

        <section className="card bg-base-200 shadow-sm">
          <div className="card-body">
            <form
              className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
              onSubmit={calculate}
            >
              <label className="fieldset">
                <span className="fieldset-legend">{copy.fiscalPeriod}</span>
                <select
                  className="select w-full"
                  disabled={!choices?.periods.length}
                  onChange={(event) => {
                    const id = Number(event.target.value);
                    const next = choices?.periods.find(
                      (item) => item.id === id,
                    );
                    setPeriodId(id);
                    if (next)
                      setCustom({
                        start: next.start_date,
                        end: earlier(next.end_date, today),
                      });
                  }}
                  value={periodId ?? ""}
                >
                  {choices?.periods.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} ({periodStateLabel(item.state)})
                    </option>
                  ))}
                </select>
              </label>
              <label className="fieldset">
                <span className="fieldset-legend">{copy.range}</span>
                <select
                  className="select w-full"
                  onChange={(event) => setMode(event.target.value as RangeMode)}
                  value={mode}
                >
                  <option value="period">{copy.rangePeriod}</option>
                  <option value="month">{copy.rangeMonth}</option>
                  <option value="custom">{copy.rangeCustom}</option>
                </select>
              </label>
              {mode === "month" ? (
                <label className="fieldset">
                  <span className="fieldset-legend">{copy.month}</span>
                  <select
                    className="select w-full"
                    onChange={(event) => setMonth(event.target.value)}
                    value={selectedMonth}
                  >
                    {months.map((item) => (
                      <option key={item} value={item}>
                        {monthLabel(item)}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {mode === "custom" ? (
                <>
                  <label className="fieldset">
                    <span className="fieldset-legend">{copy.from}</span>
                    <input
                      className="input w-full"
                      max={custom.end || lastDay}
                      min={period?.start_date}
                      onChange={(event) =>
                        setCustom({ ...custom, start: event.target.value })
                      }
                      required
                      type="date"
                      value={custom.start}
                    />
                  </label>
                  <label className="fieldset">
                    <span className="fieldset-legend">{copy.to}</span>
                    <input
                      className="input w-full"
                      max={period?.end_date}
                      min={custom.start || period?.start_date}
                      onChange={(event) =>
                        setCustom({ ...custom, end: event.target.value })
                      }
                      required
                      type="date"
                      value={custom.end}
                    />
                  </label>
                </>
              ) : null}
              <div className="flex flex-wrap gap-2 self-end pb-1">
                <button
                  className="btn btn-primary"
                  disabled={loading || !period}
                  type="submit"
                >
                  {loading ? copy.calculating : copy.calculate}
                </button>
                <button
                  className="btn"
                  disabled={!report || loading || exporting}
                  onClick={() => void exportCsv()}
                  type="button"
                >
                  {exporting ? copy.exporting : copy.exportCsv}
                </button>
              </div>
            </form>
            <p className="text-base-content/70 text-sm">{copy.rangeHelp}</p>
            {error ? (
              <div className="alert alert-error mt-4" role="alert">
                <span>{error}</span>
              </div>
            ) : null}
          </div>
        </section>

        {report ? (
          <>
            <section className="card bg-base-200 shadow-sm">
              <div className="card-body">
                <h2 className="card-title">
                  {formatMessage(copy.resultRange, {
                    start: formatDay(report.start_date),
                    end: formatDay(report.end_date),
                  })}
                </h2>
                <AuditStreamComparison
                  approved={{
                    days: report.approved_days,
                    ratio: report.ratio_display,
                    balance: report.balance,
                  }}
                  approvedLabel={copy.approvedStream}
                  balanceLabel={copy.balanceLabel}
                  expectedLabel={report.expected_display}
                  selfSubmitted={{
                    days: report.self_submitted_days,
                    ratio: report.self_submitted_ratio_display,
                    balance: report.self_submitted_balance,
                  }}
                  selfSubmittedLabel={copy.selfSubmittedStream}
                />
                <progress
                  aria-label={formatMessage(copy.visualProgressLabel, {
                    ratio: report.ratio_display,
                  })}
                  className="progress progress-primary w-full"
                  max="100"
                  value={visualProgress(report.percentage)}
                />
                <p>
                  {formatMessage(copy.equation, {
                    approved: report.approved_days,
                    expected: report.expected_display,
                    ratio: report.ratio_display,
                  })}
                  {report.unrounded_percentage ? (
                    <span className="text-base-content/70 block text-sm">
                      {formatMessage(copy.rounding, {
                        raw: report.unrounded_percentage,
                      })}
                    </span>
                  ) : null}
                </p>
                <DeficitNotice copy={copy} report={report} />
                <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
                  {[
                    [copy.pendingClaims, report.pending_count],
                    [copy.pendingAssignment, report.pending_assignment_count],
                    [
                      copy.remainingDays,
                      report.remaining_eligible_days ?? copy.policyIncomplete,
                    ],
                    [copy.periodState, periodStateLabel(report.period_state)],
                    [
                      copy.cutoff,
                      new Intl.DateTimeFormat(localeFor(language), {
                        dateStyle: "medium",
                        timeStyle: "short",
                        timeZone: report.timezone,
                      }).format(new Date(report.reconciliation_cutoff)),
                    ],
                    [
                      copy.calculation,
                      report.revision
                        ? formatMessage(copy.finalizedRevision, {
                            revision: report.revision,
                          })
                        : copy.liveCalculation,
                    ],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <dt className="text-base-content/70">{label}</dt>
                      <dd className="font-medium">{value}</dd>
                    </div>
                  ))}
                </dl>
                {report.corrects_revision ? (
                  <p className="text-sm font-medium">
                    {formatMessage(copy.correctsRevision, {
                      revision: report.corrects_revision,
                    })}
                  </p>
                ) : null}
              </div>
            </section>
            <Ledger copy={copy} report={report} />
          </>
        ) : !error ? (
          <div className="alert alert-info alert-soft" role="status">
            <span>{copy.loadingInitial}</span>
          </div>
        ) : null}
      </section>
    </AppPage>
  );
}
