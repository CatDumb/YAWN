"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { AppPage } from "@/features/app-shell/app-page";
import { coverageSentence, type Projection } from "@/features/planner/coverage";
import { AuditStreamComparison } from "@/features/work-in-office/audit-stream-comparison";
import {
  dateReason,
  formatDate,
  type HeatmapDay,
  heatmapState,
  heatmapVisual,
  intentionLabel,
  leadingDays,
  legendStates,
  reviewStateLabel,
  shiftMonth,
  stateLabel,
} from "@/features/work-in-office/heatmap";
import { apiFetch } from "@/lib/api";
import { apiErrorFromResponse, userFacingError } from "@/lib/errors";
import { formatMessage, languageFromDocument, messagesFor } from "@/lib/i18n";
import { useLatestRequest } from "@/lib/use-latest-request";

type DashboardCopy = ReturnType<typeof messagesFor>["dashboard"];

type CompanyContext = {
  company_date: string;
};
type Today = {
  date: string;
  record_id: number | null;
  review_state: string | null;
  eligibility_reason: string | null;
  attention: Array<{ id: number; date: string; state: string }>;
};
type Ratio = {
  available: boolean;
  message?: string;
  approved_days: string;
  self_submitted_days: string;
  expected_display: string;
  ratio_display: string;
  balance: string;
  self_submitted_ratio_display: string;
  self_submitted_balance: string;
  self_approval_applies: boolean;
  remaining_eligible_days: number | null;
  pending_count: number;
  pending_assignment_count: number;
  period_state: string;
  reconciliation_cutoff: string | null;
  revision: number | null;
};
type Activity = {
  records: Array<{ id: number; date: string; state: string }>;
  intentions: Array<{
    id: number;
    date: string;
    location: string;
    commitment: string;
  }>;
};

function heatmapAction(day: HeatmapDay, copy: DashboardCopy) {
  if (day.action === "open" && day.record_id)
    return { href: `/work-in-office/${day.record_id}`, label: copy.openWio };
  if (day.action === "create")
    return {
      href: `/work-in-office/new?date=${day.date}`,
      label: copy.recordWio,
    };
  if (day.action === "plan")
    return { href: `/planner?date=${day.date}`, label: copy.planThisDay };
  if (day.action === "edit_plan")
    return { href: `/planner?date=${day.date}`, label: copy.editPlan };
  return null;
}

function Module({
  children,
  error,
  loading,
  loadingLabel,
  retry,
  retryLabel,
  preserveContent = false,
}: {
  children: React.ReactNode;
  error: string | null;
  loading: boolean;
  loadingLabel: string;
  retry: () => void;
  retryLabel: string;
  preserveContent?: boolean;
}) {
  if (loading && !preserveContent)
    return <div className="skeleton h-40 w-full" aria-label={loadingLabel} />;
  if (error)
    return (
      <div className="alert alert-error" role="alert">
        <span>{error}</span>
        <button className="btn btn-sm" onClick={() => retry()} type="button">
          {retryLabel}
        </button>
      </div>
    );
  return (
    <div
      aria-busy={loading || undefined}
      className={loading ? "opacity-60" : undefined}
    >
      {children}
    </div>
  );
}

export default function DashboardPage() {
  const [language] = useState(languageFromDocument);
  const messages = messagesFor(language);
  const copy = messages.dashboard;
  const common = messages.common;
  const plannerCopy = messages.planner;
  const [today, setToday] = useState<Today | null>(null);
  const [todayError, setTodayError] = useState<string | null>(null);
  const [todayLoading, setTodayLoading] = useState(true);
  const [ratio, setRatio] = useState<Ratio | null>(null);
  const [ratioError, setRatioError] = useState<string | null>(null);
  const [ratioLoading, setRatioLoading] = useState(true);
  const [projection, setProjection] = useState<Projection | null>(null);
  const [projectionError, setProjectionError] = useState<string | null>(null);
  const [projectionLoading, setProjectionLoading] = useState(true);
  const [activity, setActivity] = useState<Activity | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [activityLoading, setActivityLoading] = useState(true);
  const [heatmap, setHeatmap] = useState<HeatmapDay[] | null>(null);
  const [heatmapError, setHeatmapError] = useState<string | null>(null);
  const [heatmapLoading, setHeatmapLoading] = useState(true);
  const [explainedDate, setExplainedDate] = useState<string | null>(null);
  const [selectedMonth, setSelectedMonth] = useState("");
  const [companyDateError, setCompanyDateError] = useState<string | null>(null);
  const [companyDateLoading, setCompanyDateLoading] = useState(true);
  const begin = useLatestRequest();
  const request = useCallback(
    async <T,>(
      path: string,
      setValue: (value: T) => void,
      setError: (value: string | null) => void,
      setLoading: (value: boolean) => void,
      signal?: AbortSignal,
    ) => {
      const moduleUnavailable =
        messagesFor(language).dashboard.moduleUnavailable;
      const isLatest = begin(path.split("?")[0]);
      const isCurrent = () => isLatest() && !signal?.aborted;
      setLoading(true);
      setError(null);
      try {
        const response = signal
          ? await apiFetch(path, { signal })
          : await apiFetch(path);
        if (!response.ok)
          throw await apiErrorFromResponse(response, moduleUnavailable);
        const payload = (await response.json()) as T;
        if (isCurrent()) setValue(payload);
      } catch (error) {
        if (!isCurrent()) return;
        setError(userFacingError(error, moduleUnavailable));
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [begin, language],
  );
  const monthQuery = selectedMonth
    ? `?year=${selectedMonth.slice(0, 4)}&month=${selectedMonth.slice(5, 7)}`
    : "";
  const loadCompanyDate = useCallback(
    async (signal?: AbortSignal) => {
      const companyDateFailed =
        messagesFor(language).dashboard.companyDateFailed;
      setCompanyDateLoading(true);
      setCompanyDateError(null);
      try {
        const response = signal
          ? await apiFetch("/api/v1/work-in-office/meta/", { signal })
          : await apiFetch("/api/v1/work-in-office/meta/");
        if (!response.ok)
          throw await apiErrorFromResponse(response, companyDateFailed);
        const payload = (await response.json()) as CompanyContext;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.company_date))
          throw new Error(companyDateFailed);
        if (!signal?.aborted)
          setSelectedMonth(payload.company_date.slice(0, 7));
      } catch (error) {
        if (signal?.aborted) return;
        setCompanyDateError(userFacingError(error, companyDateFailed));
      } finally {
        if (!signal?.aborted) setCompanyDateLoading(false);
      }
    },
    [language],
  );
  const loadToday = useCallback(
    (signal?: AbortSignal) =>
      void request<Today>(
        "/api/v1/dashboard/today/",
        setToday,
        setTodayError,
        setTodayLoading,
        signal,
      ),
    [request],
  );
  const loadRatio = useCallback(
    (signal?: AbortSignal) =>
      void request<Ratio>(
        "/api/v1/dashboard/ratio/",
        setRatio,
        setRatioError,
        setRatioLoading,
        signal,
      ),
    [request],
  );
  const loadProjection = useCallback(
    (signal?: AbortSignal) =>
      void request<Projection>(
        "/api/v1/planner/projection/",
        setProjection,
        setProjectionError,
        setProjectionLoading,
        signal,
      ),
    [request],
  );
  const loadActivity = useCallback(
    (signal?: AbortSignal) =>
      void request<Activity>(
        `/api/v1/dashboard/activity/${monthQuery}`,
        setActivity,
        setActivityError,
        setActivityLoading,
        signal,
      ),
    [monthQuery, request],
  );
  const loadHeatmap = useCallback(
    (signal?: AbortSignal) =>
      void request<HeatmapDay[]>(
        `/api/v1/dashboard/heatmap/${monthQuery}`,
        setHeatmap,
        setHeatmapError,
        setHeatmapLoading,
        signal,
      ),
    [monthQuery, request],
  );
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      loadToday(controller.signal);
      loadRatio(controller.signal);
      loadProjection(controller.signal);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [loadProjection, loadRatio, loadToday]);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => loadCompanyDate(controller.signal),
      0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [loadCompanyDate]);
  useEffect(() => {
    if (!selectedMonth) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      loadActivity(controller.signal);
      loadHeatmap(controller.signal);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [loadActivity, loadHeatmap, selectedMonth]);

  const todayHref = today?.record_id
    ? `/work-in-office/${today.record_id}`
    : today?.eligibility_reason
      ? null
      : "/work-in-office/new";
  const todayAction = today?.record_id
    ? today.review_state === "draft"
      ? copy.continueDraft
      : today.review_state === "rejected"
        ? copy.fixRejectedWio
        : copy.openWio
    : copy.recordWio;
  const explainedDay = heatmap?.find((day) => day.date === explainedDate);
  const weekdayLabels = [
    copy.weekdayMonday,
    copy.weekdayTuesday,
    copy.weekdayWednesday,
    copy.weekdayThursday,
    copy.weekdayFriday,
    copy.weekdaySaturday,
    copy.weekdaySunday,
  ];

  return (
    <AppPage>
      <section className="space-y-6">
        <header>
          <p className="text-primary font-semibold">{copy.eyebrow}</p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight">
            {copy.title}
          </h1>
          <p className="text-base-content/70 mt-2 max-w-2xl">{copy.intro}</p>
        </header>

        <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
          <Module
            error={todayError}
            loading={todayLoading}
            loadingLabel={copy.loadingModule}
            retry={loadToday}
            retryLabel={common.retry}
          >
            <section className="card bg-base-200 h-full shadow-sm">
              <div className="card-body">
                <h2 className="card-title">{copy.todayTitle}</h2>
                <p>
                  {today?.eligibility_reason
                    ? formatMessage(copy.unavailableReason, {
                        reason: dateReason(today.eligibility_reason, copy),
                      })
                    : today?.review_state
                      ? formatMessage(copy.currentState, {
                          state: reviewStateLabel(today.review_state, copy),
                        })
                      : copy.noRecordYet}
                </p>
                {todayHref ? (
                  <div className="card-actions">
                    <Link className="btn btn-primary" href={todayHref}>
                      {todayAction}
                    </Link>
                  </div>
                ) : null}
                {today?.attention.length ? (
                  <div className="alert alert-warning mt-2" role="status">
                    <span>{copy.attentionNeeded}</span>
                    <Link className="btn btn-sm" href="/work-in-office">
                      {copy.reviewWio}
                    </Link>
                  </div>
                ) : null}
              </div>
            </section>
          </Module>
          <Module
            error={ratioError}
            loading={ratioLoading}
            loadingLabel={copy.loadingModule}
            retry={loadRatio}
            retryLabel={common.retry}
          >
            <section className="card bg-base-200 h-full shadow-sm">
              <div className="card-body">
                <h2 className="card-title">{copy.ratioTitle}</h2>
                {ratio?.available ? (
                  <>
                    <AuditStreamComparison
                      approved={{
                        days: ratio.approved_days,
                        ratio: ratio.ratio_display,
                        balance: ratio.balance,
                      }}
                      approvedLabel={copy.approvedStream}
                      balanceLabel={copy.deficitOrExcess}
                      expectedLabel={ratio.expected_display}
                      explanation={copy.selfApprovalExplanation}
                      selfApprovalApplies={ratio.self_approval_applies}
                      selfSubmitted={{
                        days: ratio.self_submitted_days,
                        ratio: ratio.self_submitted_ratio_display,
                        balance: ratio.self_submitted_balance,
                      }}
                      selfSubmittedLabel={copy.selfSubmittedStream}
                    />
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                      <div>
                        <dt className="text-base-content/70">
                          {copy.deficitOrExcess}
                        </dt>
                        <dd>{ratio.balance}</dd>
                      </div>
                      <div>
                        <dt className="text-base-content/70">
                          {copy.remainingEligibleDays}
                        </dt>
                        <dd>
                          {ratio.remaining_eligible_days ??
                            copy.policyCoverageIncomplete}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-base-content/70">
                          {copy.pendingClaims}
                        </dt>
                        <dd>{ratio.pending_count}</dd>
                      </div>
                      <div>
                        <dt className="text-base-content/70">
                          {copy.pendingAssignment}
                        </dt>
                        <dd>{ratio.pending_assignment_count}</dd>
                      </div>
                    </dl>
                    <p className="text-base-content/70 text-sm">
                      {ratio.period_state}
                      {ratio.reconciliation_cutoff
                        ? formatMessage(copy.cutoffSuffix, {
                            date: formatDate(
                              ratio.reconciliation_cutoff.slice(0, 10),
                            ),
                          })
                        : ""}
                      {ratio.revision
                        ? formatMessage(copy.revisionSuffix, {
                            revision: ratio.revision,
                          })
                        : ""}
                    </p>
                  </>
                ) : (
                  <p>{ratio?.message}</p>
                )}
                <div className="card-actions">
                  <Link className="btn" href="/reports">
                    {copy.viewRatioDetails}
                  </Link>
                </div>
              </div>
            </section>
          </Module>
          <Module
            error={projectionError}
            loading={projectionLoading}
            loadingLabel={plannerCopy.loadingCoverage}
            retry={loadProjection}
            retryLabel={common.retry}
          >
            <section className="card bg-base-200 h-full shadow-sm">
              <div className="card-body">
                <h2 className="card-title">{plannerCopy.coverageTitle}</h2>
                <p className="text-base-content/70 text-sm">
                  {plannerCopy.coverageIntro}
                </p>
                {projection ? (
                  <>
                    <p className="font-medium">
                      {coverageSentence(projection, plannerCopy)}
                    </p>
                    <div className="stats stats-vertical bg-base-100 sm:stats-horizontal xl:stats-vertical w-full shadow-sm">
                      <div className="stat gap-1 px-4 py-3">
                        <div className="stat-title">
                          {plannerCopy.firmMinimum}
                        </div>
                        <div className="stat-value text-2xl">
                          {projection.minimum_covered_days}
                        </div>
                        <div className="stat-desc">
                          {formatMessage(plannerCopy.firmMinimumValue, {
                            approved: projection.approved_days,
                            days: projection.firm_office_days,
                          })}
                        </div>
                      </div>
                      <div className="stat gap-1 px-4 py-3">
                        <div className="stat-title">
                          {plannerCopy.flexibleMaximum}
                        </div>
                        <div className="stat-value text-2xl">
                          {projection.maximum_covered_days}
                        </div>
                        <div className="stat-desc">
                          {formatMessage(plannerCopy.flexibleMaximumValue, {
                            days: projection.flexible_office_days,
                          })}
                        </div>
                      </div>
                      <div className="stat gap-1 px-4 py-3">
                        <div className="stat-title">
                          {plannerCopy.rawExpectedFraction}
                        </div>
                        <div className="stat-value text-2xl">
                          {projection.expected_fraction_sum}
                        </div>
                        <div className="stat-desc">
                          {projection.period_name}
                        </div>
                      </div>
                    </div>
                    {Number(projection.gap_after_maximum) > 0 ? (
                      <div className="alert alert-warning" role="status">
                        <span>
                          {plannerCopy.unplannedEligibleDays}:{" "}
                          {formatMessage(plannerCopy.unplannedGapValue, {
                            days: projection.unplanned_eligible_days,
                            gap: projection.gap_after_maximum,
                          })}
                        </span>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            </section>
          </Module>
        </div>

        <section className="card bg-base-200 shadow-sm">
          <div className="card-body">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="card-title">{copy.monthlyActivity}</h2>
                <p className="text-base-content/70 text-sm">{copy.monthHelp}</p>
              </div>
              {companyDateLoading ? (
                <div
                  aria-label={copy.loadingCompanyDate}
                  className="skeleton h-10 w-64"
                />
              ) : companyDateError ? null : (
                <div className="join" aria-label={copy.chooseMonth}>
                  <button
                    className="btn join-item"
                    onClick={() =>
                      setSelectedMonth(shiftMonth(selectedMonth, -1))
                    }
                    type="button"
                  >
                    {copy.previous}
                  </button>
                  <input
                    aria-label={copy.dashboardMonth}
                    className="input join-item"
                    onChange={(event) => setSelectedMonth(event.target.value)}
                    type="month"
                    value={selectedMonth}
                  />
                  <button
                    className="btn join-item"
                    onClick={() =>
                      setSelectedMonth(shiftMonth(selectedMonth, 1))
                    }
                    type="button"
                  >
                    {copy.next}
                  </button>
                </div>
              )}
            </div>
            {companyDateError ? (
              <div className="alert alert-error mt-4" role="alert">
                <span>{companyDateError}</span>
                <button
                  className="btn btn-sm"
                  onClick={() => void loadCompanyDate()}
                  type="button"
                >
                  {common.retry}
                </button>
              </div>
            ) : selectedMonth ? (
              <Module
                error={heatmapError}
                loading={heatmapLoading}
                loadingLabel={copy.loadingModule}
                preserveContent={Boolean(heatmap)}
                retry={loadHeatmap}
                retryLabel={common.retry}
              >
                <div
                  className="mt-4 grid grid-cols-7 gap-1"
                  aria-label={copy.heatmapLabel}
                  role="group"
                >
                  {weekdayLabels.map((weekday) => (
                    <span
                      className="min-w-0 px-1 text-center text-xs font-semibold"
                      data-testid="heatmap-weekday"
                      key={weekday}
                    >
                      {weekday}
                    </span>
                  ))}
                  {Array.from(
                    { length: leadingDays(selectedMonth, 1) },
                    (_, index) => (
                      <span
                        aria-hidden="true"
                        className="min-h-11"
                        data-heatmap-leading-day="true"
                        key={`leading-${index}`}
                      />
                    ),
                  )}
                  {heatmap?.map((day) => {
                    const state = heatmapState(day);
                    const visual = heatmapVisual(state, copy);
                    const label = formatMessage(copy.heatmapDayLabel, {
                      date: formatDate(day.date),
                      state: stateLabel(day, copy),
                    });
                    const content = (
                      <>
                        <span>
                          {new Date(`${day.date}T00:00:00`).getDate()}
                        </span>
                        <span aria-hidden="true" className="font-bold">
                          {visual.symbol}
                        </span>
                      </>
                    );
                    const action = heatmapAction(day, copy);
                    return action ? (
                      <Link
                        aria-label={`${label}. ${action.label}`}
                        className={`btn btn-sm min-h-11 border ${visual.className}`}
                        data-heatmap-state={state.key}
                        href={action.href}
                        key={day.date}
                      >
                        {content}
                      </Link>
                    ) : (
                      <button
                        aria-label={label}
                        className={`btn btn-sm min-h-11 border ${visual.className}`}
                        data-heatmap-state={state.key}
                        key={day.date}
                        onClick={() => setExplainedDate(day.date)}
                        type="button"
                      >
                        {content}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-3 min-h-6 text-sm" role="status">
                  {explainedDay ? (
                    <p>
                      {formatMessage(copy.heatmapDayLabel, {
                        date: formatDate(explainedDay.date),
                        state: stateLabel(explainedDay, copy),
                      })}{" "}
                      {explainedDay.intention ? (
                        <Link
                          className="link"
                          href={`/planner?date=${explainedDay.date}`}
                        >
                          {copy.openInPlanner}
                        </Link>
                      ) : null}
                    </p>
                  ) : null}
                </div>
                <section aria-labelledby="heatmap-legend" className="mt-4">
                  <h3 className="text-sm font-semibold" id="heatmap-legend">
                    {copy.legendTitle}
                  </h3>
                  <ul className="mt-2 grid gap-y-2 text-sm">
                    {legendStates().map((state) => {
                      const visual = heatmapVisual(state, copy);
                      return (
                        <li
                          className="grid grid-cols-[1rem_0.75rem_0.5rem_minmax(0,1fr)] items-center gap-x-1.5"
                          key={`${state.key}-${state.commitment ?? ""}`}
                        >
                          <span
                            aria-hidden="true"
                            className={`size-4 shrink-0 rounded-sm border ${visual.className}`}
                            data-heatmap-state={state.key}
                          />
                          <span
                            aria-hidden="true"
                            className="w-3 text-center font-bold"
                          >
                            {visual.symbol}
                          </span>
                          <span aria-hidden="true">:</span>
                          <span>{visual.label}</span>
                        </li>
                      );
                    })}
                  </ul>
                </section>
                <p className="text-base-content/70 mt-1 text-sm">
                  {copy.nonColorHelp}
                </p>
              </Module>
            ) : null}
          </div>
        </section>

        {selectedMonth ? (
          <section className="grid gap-5 lg:grid-cols-2">
            <Module
              error={activityError}
              loading={activityLoading}
              loadingLabel={copy.loadingModule}
              preserveContent={Boolean(activity)}
              retry={loadActivity}
              retryLabel={common.retry}
            >
              <section className="card bg-base-200 shadow-sm">
                <div className="card-body">
                  <h2 className="card-title">{copy.recentRecords}</h2>
                  {activity?.records.length ? (
                    <ul className="list">
                      {activity.records.map((record) => (
                        <li className="list-row" key={record.id}>
                          <span>{formatDate(record.date)}</span>
                          <span className="badge badge-soft">
                            {reviewStateLabel(record.state, copy)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-base-content/70">
                      {copy.noRecordsThisMonth}
                    </p>
                  )}
                </div>
              </section>
            </Module>
            <Module
              error={activity ? null : activityError}
              loading={activity ? false : activityLoading}
              loadingLabel={copy.loadingModule}
              preserveContent={Boolean(activity)}
              retry={loadActivity}
              retryLabel={common.retry}
            >
              <section className="card bg-base-200 shadow-sm">
                <div className="card-body">
                  <h2 className="card-title">{copy.upcomingPlans}</h2>
                  {activity?.intentions.length ? (
                    <ul className="list">
                      {activity.intentions.map((intention) => (
                        <li className="list-row" key={`plan-${intention.id}`}>
                          <span>{formatDate(intention.date)}</span>
                          <span>
                            {intentionLabel(
                              intention.location,
                              intention.commitment,
                              copy,
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-base-content/70">
                      {copy.noUpcomingIntentions}
                    </p>
                  )}
                </div>
              </section>
            </Module>
          </section>
        ) : null}
      </section>
    </AppPage>
  );
}
