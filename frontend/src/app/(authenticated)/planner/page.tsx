"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";

import { AppPage } from "@/features/app-shell/app-page";
import { coverageSentence, type Projection } from "@/features/planner/coverage";
import {
  type EditScope,
  type Intention,
  IntentionEditor,
  intentionLine,
} from "@/features/planner/intention-editor";
import {
  IntentionFields,
  type IntentionValues,
} from "@/features/planner/intention-fields";
import { MonthCalendar } from "@/features/planner/month-calendar";
import {
  dateReason,
  formatDate,
  type HeatmapDay,
} from "@/features/work-in-office/heatmap";
import { apiFetch, getCsrfToken } from "@/lib/api";
import { responseDetail, userFacingError } from "@/lib/errors";
import { formatMessage, languageFromDocument, messagesFor } from "@/lib/i18n";
import { useLatestRequest } from "@/lib/use-latest-request";

type PreviewDay = {
  date: string;
  eligible: boolean;
  existing: boolean;
  reason: string | null;
};
type PlannerPreference = {
  planner_location: "" | "office" | "home";
  planner_commitment: "" | "firm" | "flexible";
  week_start: 0 | 1;
};
type CompanyContext = {
  company_date: string;
  fiscal_period?: { end_date: string } | null;
};
type Mode = "single" | "bulk" | "recurring";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// The delete must still leave the browser when the employee closes or leaves the page.
function deleteRequest(intention: Intention) {
  return apiFetch(
    `/api/v1/planner/${intention.id}/?version=${intention.version}`,
    { method: "DELETE", keepalive: true },
  );
}

function Planner() {
  const requestedDate = useSearchParams()?.get("date") ?? "";
  const [language] = useState(languageFromDocument);
  const copy = messagesFor(language).planner;
  const dayCopy = messagesFor(language).dashboard;
  const [today, setToday] = useState("");
  const [periodEnd, setPeriodEnd] = useState<string | undefined>();
  const [companyDateError, setCompanyDateError] = useState<string | null>(null);
  const [companyDateLoading, setCompanyDateLoading] = useState(true);
  const [weekStart, setWeekStart] = useState<0 | 1>(1);
  const [month, setMonth] = useState("");
  const [monthDays, setMonthDays] = useState<HeatmapDay[]>([]);
  const [monthError, setMonthError] = useState(false);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [pickingEnd, setPickingEnd] = useState(false);
  const [mode, setMode] = useState<Mode>("single");
  const [values, setValues] = useState<IntentionValues>({
    location: "",
    commitment: "",
    note: "",
  });
  const [selectedWeekdays, setSelectedWeekdays] = useState<number[]>([]);
  const [replace, setReplace] = useState(false);
  const [preview, setPreview] = useState<PreviewDay[] | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [message, setMessage] = useState<{
    text: string;
    failed: boolean;
  } | null>(null);
  const [intentions, setIntentions] = useState<Intention[]>([]);
  const [intentionsFailed, setIntentionsFailed] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Intention | null>(null);
  const [projection, setProjection] = useState<Projection | null>(null);
  const [projectionError, setProjectionError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Intention | null>(null);
  // Intentions whose delete is waiting or on its way to the server.
  const [hiddenIds, setHiddenIds] = useState<number[]>([]);
  const [failedDeletes, setFailedDeletes] = useState<Intention[]>([]);
  const unsentDelete = useRef<Intention | null>(null);
  const sentDeletes = useRef<Promise<unknown>>(Promise.resolve());
  const mounted = useRef(true);
  const begin = useLatestRequest();
  const openOnLoad = useRef(requestedDate);
  const panelRef = useRef<HTMLElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);

  const visibleIntentions = intentions.filter(
    (item) => !hiddenIds.includes(item.id),
  );
  const upcoming = visibleIntentions.filter((item) => item.date >= today);
  const planByDate = new Map(
    visibleIntentions.map((item) => [item.date, item]),
  );
  // This calendar shows plans only, so work records are left out.
  const days = new Map(
    monthDays.map((day) => {
      const plan = planByDate.get(day.date);
      return [
        day.date,
        {
          ...day,
          review_state: null,
          intention: plan?.location ?? null,
          commitment: (plan?.commitment ?? null) as HeatmapDay["commitment"],
        },
      ];
    }),
  );
  const weekdayLabels = [
    copy.mondayShort,
    copy.tuesdayShort,
    copy.wednesdayShort,
    copy.thursdayShort,
    copy.fridayShort,
    copy.saturdayShort,
    copy.sundayShort,
  ];
  const weekdayOrder =
    weekStart === 1 ? [0, 1, 2, 3, 4, 5, 6] : [6, 0, 1, 2, 3, 4, 5];

  const payload = {
    start_date: startDate,
    end_date: mode === "single" ? startDate : endDate,
    ...values,
    weekdays: mode === "recurring" ? selectedWeekdays : undefined,
  };
  const choicesMade = Boolean(values.location && values.commitment);
  const canPreview =
    Boolean(startDate) &&
    choicesMade &&
    (mode !== "recurring" || selectedWeekdays.length > 0);
  const payloadKey = JSON.stringify(payload);
  const selectedDay = mode === "single" ? days.get(startDate) : undefined;
  const dateProblem =
    selectedDay && startDate < today
      ? copy.pastDate
      : selectedDay?.unavailable_reason
        ? dateReason(selectedDay.unavailable_reason, dayCopy)
        : null;

  const loadIntentions = useCallback(async () => {
    const isLatest = begin("intentions");
    try {
      const response = await apiFetch("/api/v1/planner/");
      if (!response.ok)
        throw new Error(messagesFor(language).planner.loadIntentionsFailed);
      const saved = (await response.json()) as Intention[];
      if (!isLatest()) return;
      setIntentions(saved);
      setIntentionsFailed(false);
      const requested = saved.find((item) => item.date === openOnLoad.current);
      if (requested) setEditing(requested);
      openOnLoad.current = "";
    } catch {
      if (isLatest()) setIntentionsFailed(true);
    }
  }, [begin, language]);
  const loadProjection = useCallback(async () => {
    const isLatest = begin("projection");
    const coverageFailed = messagesFor(language).planner.coverageFailed;
    try {
      const response = await apiFetch("/api/v1/planner/projection/");
      const error = response.ok
        ? null
        : await responseDetail(response, coverageFailed);
      const loaded = response.ok
        ? ((await response.json()) as Projection)
        : null;
      if (!isLatest()) return;
      if (loaded) setProjection(loaded);
      setProjectionError(error);
    } catch {
      if (isLatest()) setProjectionError(coverageFailed);
    }
  }, [begin, language]);
  const loadMonth = useCallback(async () => {
    const isLatest = begin("month");
    setMonthError(false);
    try {
      const response = await apiFetch(
        `/api/v1/dashboard/heatmap/?year=${month.slice(0, 4)}&month=${month.slice(5)}`,
      );
      if (!response.ok)
        throw new Error(messagesFor(language).planner.calendarFailed);
      const loaded = (await response.json()) as HeatmapDay[];
      if (isLatest()) setMonthDays(loaded);
    } catch {
      if (isLatest()) setMonthError(true);
    }
  }, [begin, language, month]);
  const loadCompanyDate = useCallback(async () => {
    setCompanyDateLoading(true);
    setCompanyDateError(null);
    try {
      const response = await apiFetch("/api/v1/work-in-office/meta/");
      if (!response.ok) {
        setCompanyDateError(
          await responseDetail(
            response,
            messagesFor(language).planner.companyDateFailed,
          ),
        );
        return;
      }
      const context = (await response.json()) as CompanyContext;
      if (!ISO_DATE.test(context.company_date)) {
        setCompanyDateError(messagesFor(language).planner.companyDateFailed);
        return;
      }
      const initial =
        ISO_DATE.test(requestedDate) && !Number.isNaN(Date.parse(requestedDate))
          ? requestedDate
          : context.company_date;
      setToday(context.company_date);
      setPeriodEnd(context.fiscal_period?.end_date);
      setStartDate(initial);
      setEndDate(initial);
      setMonth(initial.slice(0, 7));
    } catch {
      setCompanyDateError(messagesFor(language).planner.companyDateFailed);
    } finally {
      setCompanyDateLoading(false);
    }
  }, [language, requestedDate]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadIntentions();
      void loadProjection();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadIntentions, loadProjection]);
  useEffect(() => {
    const timer = window.setTimeout(() => void loadCompanyDate(), 0);
    return () => window.clearTimeout(timer);
  }, [loadCompanyDate]);
  useEffect(() => {
    if (!month) return;
    const timer = window.setTimeout(() => void loadMonth(), 0);
    return () => window.clearTimeout(timer);
  }, [loadMonth, month]);
  useEffect(() => {
    void apiFetch("/api/v1/preferences/")
      .then(async (response) => {
        if (!response.ok) return;
        const preference = (await response.json()) as PlannerPreference;
        setWeekStart(preference.week_start === 0 ? 0 : 1);
        setValues((current) => ({
          ...current,
          location: current.location || preference.planner_location,
          commitment: current.commitment || preference.planner_commitment,
        }));
      })
      .catch(() => undefined);
  }, []);

  /** Send the delete that can still be undone, if there is one. */
  const sendDelete = useCallback(() => {
    const intention = unsentDelete.current;
    if (!intention) return;
    unsentDelete.current = null;
    // Undo is about to disappear, so keep the keyboard position on the page.
    if (document.activeElement === undoRef.current)
      panelRef.current?.focus({ preventScroll: true });
    setPendingDelete(null);
    const finish = async () => {
      const deleted = await deleteRequest(intention).then(
        (response) => response.ok || response.status === 404,
        () => false,
      );
      if (!mounted.current) return;
      if (deleted) {
        setIntentions((current) =>
          current.filter((item) => item.id !== intention.id),
        );
        setMessage({
          text: messagesFor(language).planner.deleted,
          failed: false,
        });
      } else setFailedDeletes((current) => [...current, intention]);
      setHiddenIds((current) => current.filter((id) => id !== intention.id));
      void loadIntentions();
      void loadProjection();
    };
    sentDeletes.current = Promise.all([sentDeletes.current, finish()]);
  }, [language, loadIntentions, loadProjection]);
  useEffect(() => {
    if (!pendingDelete) return;
    const timer = window.setTimeout(sendDelete, 5_000);
    return () => window.clearTimeout(timer);
  }, [pendingDelete, sendDelete]);
  useEffect(() => {
    mounted.current = true;
    window.addEventListener("pagehide", sendDelete);
    return () => {
      mounted.current = false;
      window.removeEventListener("pagehide", sendDelete);
      sendDelete();
    };
  }, [sendDelete]);

  /** Send a change and report a failure. A pending delete goes first, so the server has it. */
  async function send(
    path: string,
    method: string,
    body: unknown,
    failed: string,
  ) {
    sendDelete();
    await sentDeletes.current;
    setMessage(null);
    try {
      const response = await apiFetch(path, {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (response.ok) return response;
      if (response.status === 409) void loadIntentions();
      setMessage({
        text:
          response.status === 409
            ? copy.editChanged
            : await responseDetail(response, failed),
        failed: true,
      });
    } catch (error) {
      setMessage({ text: userFacingError(error, failed), failed: true });
    }
    return null;
  }

  function closeEditor() {
    setEditing(null);
    panelRef.current?.focus();
  }

  async function previewChanges() {
    const response = await send(
      "/api/v1/planner/preview/",
      "POST",
      payload,
      copy.saveFailed,
    );
    if (!response) return;
    setPreview((await response.json()) as PreviewDay[]);
    setPreviewKey(payloadKey);
  }

  async function save() {
    const response = await send(
      "/api/v1/planner/",
      "POST",
      { ...payload, replace },
      copy.saveFailed,
    );
    if (!response) return;
    const { created } = (await response.json()) as { created?: number };
    setMessage({
      text: formatMessage(copy.savedCount, { count: created ?? 0 }),
      failed: false,
    });
    setPreview(null);
    setPreviewKey(null);
    void loadIntentions();
    void loadProjection();
  }

  async function saveEdit(
    intention: Intention,
    changes: IntentionValues,
    scope: EditScope,
  ) {
    const response = await send(
      `/api/v1/planner/${intention.id}/`,
      "PATCH",
      { version: intention.version, scope, ...changes },
      copy.saveFailed,
    );
    if (!response) return;
    closeEditor();
    setMessage({ text: copy.updated, failed: false });
    void loadIntentions();
    void loadProjection();
  }

  async function deleteSeries(intention: Intention) {
    const response = await send(
      `/api/v1/planner/${intention.id}/?version=${intention.version}&scope=series&confirm=true`,
      "DELETE",
      null,
      copy.deleteSeriesFailed,
    );
    if (!response) return;
    closeEditor();
    setMessage({ text: copy.seriesDeleted, failed: false });
    void loadIntentions();
    void loadProjection();
  }

  function scheduleDelete(intention: Intention) {
    sendDelete();
    unsentDelete.current = intention;
    // Leaving the page gives no time to fetch the token, so have it ready.
    void getCsrfToken().catch(() => undefined);
    setPendingDelete(intention);
    setHiddenIds((current) => [...current, intention.id]);
    setFailedDeletes((current) =>
      current.filter((item) => item.id !== intention.id),
    );
    setMessage(null);
    setEditing(null);
  }

  function undoDelete() {
    const intention = unsentDelete.current;
    if (!intention) return;
    unsentDelete.current = null;
    setPendingDelete(null);
    setHiddenIds((current) => current.filter((id) => id !== intention.id));
    setMessage({ text: copy.deleteUndone, failed: false });
    panelRef.current?.focus();
  }

  function changeMode(next: Mode) {
    setMode(next);
    setEditing(null);
    setPickingEnd(false);
    if (next === "single") setEndDate(startDate);
  }

  function selectDate(date: string) {
    setMessage(null);
    setEditing(mode === "single" ? (planByDate.get(date) ?? null) : null);
    if (mode !== "single" && pickingEnd && date >= startDate) {
      setEndDate(date);
      setPickingEnd(false);
      return;
    }
    setStartDate(date);
    setEndDate(date);
    setPickingEnd(mode !== "single");
  }

  function editFromList(intention: Intention) {
    setMessage(null);
    changeMode("single");
    setStartDate(intention.date);
    setEndDate(intention.date);
    setMonth(intention.date.slice(0, 7));
    setEditing(intention);
    panelRef.current?.focus();
  }

  return (
    <AppPage contentWidth="medium">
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
            <h2 className="card-title">{copy.coverageTitle}</h2>
            <p className="text-base-content/70 text-sm">{copy.coverageIntro}</p>
            {projectionError ? (
              <div className="alert alert-error" role="alert">
                <span>{projectionError}</span>
                <button
                  className="btn btn-sm"
                  onClick={() => void loadProjection()}
                  type="button"
                >
                  {copy.retry}
                </button>
              </div>
            ) : projection ? (
              <>
                <p className="font-medium">
                  {coverageSentence(projection, copy)}
                </p>
                <dl className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <dt className="text-base-content/70 text-sm">
                      {copy.rawExpectedFraction}
                    </dt>
                    <dd>{projection.expected_fraction_sum}</dd>
                  </div>
                  <div>
                    <dt className="text-base-content/70 text-sm">
                      {copy.firmMinimum}
                    </dt>
                    <dd>
                      {formatMessage(copy.firmMinimumValue, {
                        approved: projection.approved_days,
                        days: projection.firm_office_days,
                      })}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-base-content/70 text-sm">
                      {copy.flexibleMaximum}
                    </dt>
                    <dd>
                      {formatMessage(copy.flexibleMaximumValue, {
                        days: projection.flexible_office_days,
                      })}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-base-content/70 text-sm">
                      {copy.unplannedEligibleDays}
                    </dt>
                    <dd>
                      {formatMessage(copy.unplannedGapValue, {
                        days: projection.unplanned_eligible_days,
                        gap: projection.gap_after_maximum,
                      })}
                    </dd>
                  </div>
                </dl>
              </>
            ) : (
              <div
                className="skeleton h-24 w-full"
                aria-label={copy.loadingCoverage}
              />
            )}
          </div>
        </section>

        <fieldset className="fieldset">
          <legend className="fieldset-legend">{copy.planningMode}</legend>
          <div className="flex flex-wrap gap-2">
            {(
              [
                ["single", copy.singleDate],
                ["bulk", copy.bulkRange],
                ["recurring", copy.selectedWeekdays],
              ] as const
            ).map(([item, label]) => (
              <input
                aria-label={label}
                checked={mode === item}
                className="btn"
                key={item}
                name="planner-mode"
                onChange={() => changeMode(item)}
                type="radio"
              />
            ))}
          </div>
        </fieldset>

        {failedDeletes.length ? (
          <div className="alert alert-error" role="alert">
            <ul>
              {failedDeletes.map((item) => (
                <li key={item.id}>
                  {formatMessage(copy.deleteFailed, {
                    date: formatDate(item.date),
                  })}
                </li>
              ))}
            </ul>
            <button
              className="btn btn-sm"
              onClick={() => setFailedDeletes([])}
              type="button"
            >
              {copy.close}
            </button>
          </div>
        ) : null}

        {companyDateLoading ? (
          <div
            aria-label={copy.loadingCompanyDate}
            className="skeleton h-96 w-full"
          />
        ) : companyDateError ? (
          <div className="alert alert-error" role="alert">
            <span>{companyDateError}</span>
            <button
              className="btn btn-sm"
              onClick={() => void loadCompanyDate()}
              type="button"
            >
              {copy.retry}
            </button>
          </div>
        ) : (
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <section
              aria-labelledby="planner-calendar-title"
              className="card bg-base-200 shadow-sm"
            >
              <div className="card-body p-4">
                <h2 className="card-title" id="planner-calendar-title">
                  {copy.calendarTitle}
                </h2>
                <MonthCalendar
                  days={days}
                  end={mode === "single" ? startDate : endDate}
                  help={
                    mode === "single"
                      ? copy.calendarHelp
                      : copy.calendarRangeHelp
                  }
                  month={month}
                  onMonthChange={setMonth}
                  onSelect={selectDate}
                  start={startDate}
                  today={today}
                  weekStart={weekStart}
                />
                {monthError ? (
                  <div className="alert alert-error" role="alert">
                    <span>{copy.calendarFailed}</span>
                    <button
                      className="btn btn-sm"
                      onClick={() => void loadMonth()}
                      type="button"
                    >
                      {copy.retry}
                    </button>
                  </div>
                ) : null}
              </div>
            </section>
            <section
              aria-labelledby="planner-panel-title"
              className="card bg-base-200 shadow-sm"
              ref={panelRef}
              tabIndex={-1}
            >
              <div className="card-body p-4">
                {editing ? (
                  <IntentionEditor
                    intention={editing}
                    key={`${editing.id}-${editing.version}`}
                    onCancel={closeEditor}
                    onDelete={() => scheduleDelete(editing)}
                    onDeleteSeries={() => void deleteSeries(editing)}
                    onSave={(changes, scope) =>
                      void saveEdit(editing, changes, scope)
                    }
                    today={today}
                  />
                ) : (
                  <>
                    <h2 className="card-title" id="planner-panel-title">
                      {copy.newPlan}
                    </h2>
                    <div className="grid gap-3">
                      <label className="fieldset">
                        <span className="fieldset-legend">
                          {copy.startDate}
                        </span>
                        <input
                          className="input w-full"
                          max={periodEnd}
                          min={today}
                          onChange={(event) => {
                            const date = event.target.value;
                            setStartDate(date);
                            setPickingEnd(false);
                            if (mode === "single") setEndDate(date);
                            if (date >= today) setMonth(date.slice(0, 7));
                          }}
                          type="date"
                          value={startDate}
                        />
                      </label>
                      <label className="fieldset">
                        <span className="fieldset-legend">{copy.endDate}</span>
                        <input
                          className="input w-full"
                          disabled={mode === "single"}
                          max={periodEnd}
                          min={startDate}
                          onChange={(event) => {
                            setEndDate(event.target.value);
                            setPickingEnd(false);
                          }}
                          type="date"
                          value={endDate}
                        />
                      </label>
                      {dateProblem ? (
                        <p className="alert alert-warning" role="status">
                          {dateProblem}
                        </p>
                      ) : null}
                      {mode === "recurring" ? (
                        <fieldset className="fieldset">
                          <legend className="fieldset-legend">
                            {copy.repeatOnWeekdays}
                          </legend>
                          <div className="flex flex-wrap gap-3">
                            {weekdayOrder.map((index) => (
                              <label
                                className="label cursor-pointer gap-2"
                                key={index}
                              >
                                <input
                                  className="checkbox"
                                  checked={selectedWeekdays.includes(index)}
                                  onChange={() =>
                                    setSelectedWeekdays((current) =>
                                      current.includes(index)
                                        ? current.filter((day) => day !== index)
                                        : [...current, index],
                                    )
                                  }
                                  type="checkbox"
                                />
                                <span>{weekdayLabels[index]}</span>
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      ) : null}
                      <IntentionFields
                        copy={copy}
                        onChange={setValues}
                        values={values}
                      />
                    </div>
                    <label className="label cursor-pointer justify-start gap-3 whitespace-normal">
                      <input
                        className="checkbox"
                        checked={replace}
                        onChange={(event) => setReplace(event.target.checked)}
                        type="checkbox"
                      />
                      <span>{copy.replaceExisting}</span>
                    </label>
                    {choicesMade ? null : (
                      <p className="text-sm">{copy.choicesRequired}</p>
                    )}
                    <div className="card-actions">
                      <button
                        className="btn"
                        disabled={!canPreview}
                        onClick={() => void previewChanges()}
                        type="button"
                      >
                        {copy.previewChanges}
                      </button>
                      <button
                        className="btn btn-primary"
                        disabled={
                          !preview || previewKey !== payloadKey || !canPreview
                        }
                        onClick={() => void save()}
                        type="button"
                      >
                        {copy.saveIntentions}
                      </button>
                    </div>
                    {preview && previewKey !== payloadKey ? (
                      <p className="alert alert-warning" role="status">
                        {copy.previewStale}
                      </p>
                    ) : null}
                  </>
                )}
                {message ? (
                  <p
                    className={`alert ${message.failed ? "alert-error" : "alert-info"}`}
                    role={message.failed ? "alert" : "status"}
                  >
                    {message.text}
                  </p>
                ) : null}
                {preview && !editing ? (
                  <section>
                    <h3 className="font-semibold">{copy.previewTitle}</h3>
                    <ul className="list">
                      {preview.map((day) => (
                        <li className="list-row px-0" key={day.date}>
                          <span>{formatDate(day.date)}</span>
                          <span className="text-base-content/70">
                            {day.eligible
                              ? day.existing
                                ? copy.existingIntention
                                : copy.readyToSave
                              : dateReason(day.reason ?? "", dayCopy)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}
              </div>
            </section>
          </div>
        )}

        <section className="card bg-base-200 shadow-sm">
          <div className="card-body">
            <h2 className="card-title">{copy.upcomingTitle}</h2>
            <p className="text-base-content/70 text-sm">{copy.upcomingIntro}</p>
            {intentionsFailed ? (
              <div className="alert alert-error" role="alert">
                <span>{copy.loadIntentionsFailed}</span>
                <button
                  className="btn btn-sm"
                  onClick={() => void loadIntentions()}
                  type="button"
                >
                  {copy.retry}
                </button>
              </div>
            ) : upcoming.length ? (
              <ul className="list">
                {upcoming.map((intention) => (
                  <li
                    className="border-base-300 flex flex-wrap items-center gap-x-4 gap-y-1 border-b py-2 last:border-b-0"
                    key={intention.id}
                  >
                    <span className="grow" id={`plan-${intention.id}`}>
                      <span className="mr-4 inline-block">
                        {formatDate(intention.date)}
                      </span>
                      <span className="inline-block">
                        {intentionLine(intention, copy)}
                        {intention.excluded_reason
                          ? formatMessage(copy.excludedSuffix, {
                              reason: dateReason(
                                intention.excluded_reason,
                                dayCopy,
                              ),
                            })
                          : ""}
                      </span>
                    </span>
                    <div className="flex">
                      <button
                        aria-describedby={`plan-${intention.id}`}
                        className="btn btn-ghost btn-sm"
                        disabled={Boolean(
                          pendingDelete || intention.excluded_reason,
                        )}
                        onClick={() => editFromList(intention)}
                        type="button"
                      >
                        {copy.edit}
                      </button>
                      <button
                        aria-describedby={`plan-${intention.id}`}
                        className="btn btn-ghost btn-sm"
                        onClick={() => scheduleDelete(intention)}
                        type="button"
                      >
                        {copy.delete}
                      </button>
                    </div>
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
        {pendingDelete ? (
          <div className="toast toast-center z-20 w-full max-w-md whitespace-normal">
            <div className="alert" role="status">
              <span>{copy.deleteScheduled}</span>
              <button
                autoFocus
                ref={undoRef}
                className="btn btn-sm"
                onClick={undoDelete}
                type="button"
              >
                {copy.undo}
              </button>
            </div>
          </div>
        ) : null}
      </section>
    </AppPage>
  );
}

export default function PlannerPage() {
  return (
    <Suspense fallback={<div className="skeleton h-96 w-full" />}>
      <Planner />
    </Suspense>
  );
}
