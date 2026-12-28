import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { ChevronLeft, ChevronRight } from "lucide-react";

import {
  addDays,
  formatDate,
  type HeatmapDay,
  heatmapState,
  heatmapVisual,
  joinClassNames,
  leadingDays,
  shiftMonth,
  stateLabel,
} from "../work-in-office/heatmap";
import {
  formatMessage,
  languageFromDocument,
  messagesFor,
} from "../../lib/i18n";

type MonthCalendarProps = {
  /** Details for the days of this month. Days still loading are missing. */
  days: Map<string, HeatmapDay>;
  end: string;
  help: string;
  month: string;
  onMonthChange: (month: string) => void;
  onSelect: (date: string) => void;
  start: string;
  today: string;
  weekStart: 0 | 1;
};

function sameDayInMonth(date: string, month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  const lastDay = new Date(year, monthNumber, 0).getDate();
  const day = Math.min(Number(date.slice(8)), lastDay);
  return `${month}-${String(day).padStart(2, "0")}`;
}

export function MonthCalendar({
  days,
  end,
  help,
  month,
  onMonthChange,
  onSelect,
  start,
  today,
  weekStart,
}: MonthCalendarProps) {
  const language = languageFromDocument();
  const copy = messagesFor(language).planner;
  const dayCopy = messagesFor(language).dashboard;
  const gridRef = useRef<HTMLTableElement>(null);
  const moveFocus = useRef(false);
  const [cursor, setCursor] = useState(start);

  // Only one day is in the tab order. The arrow keys reach the others.
  const activeDate =
    [cursor, start].find((date) => date.startsWith(month)) ?? `${month}-01`;
  const lastDay = Number(sameDayInMonth(`${month}-31`, month).slice(8));
  const cells: Array<string | null> = [
    ...Array.from({ length: leadingDays(month, weekStart) }, () => null),
    ...Array.from({ length: lastDay }, (_, index) =>
      addDays(`${month}-01`, index),
    ),
  ];
  const weeks = Array.from({ length: Math.ceil(cells.length / 7) }, (_, week) =>
    cells.slice(week * 7, week * 7 + 7),
  );
  const mondayFirst = [
    copy.mondayShort,
    copy.tuesdayShort,
    copy.wednesdayShort,
    copy.thursdayShort,
    copy.fridayShort,
    copy.saturdayShort,
    copy.sundayShort,
  ];
  const weekdays =
    weekStart === 1
      ? mondayFirst
      : [mondayFirst[6], ...mondayFirst.slice(0, 6)];

  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    gridRef.current
      ?.querySelector<HTMLButtonElement>(`[data-date="${activeDate}"]`)
      ?.focus();
  }, [activeDate]);

  function onKeyDown(event: KeyboardEvent, date: string) {
    // Leave browser shortcuts alone, such as Alt+Left to go back.
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const weekday = (new Date(`${date}T00:00:00`).getDay() - weekStart + 7) % 7;
    const moves: Record<string, (() => string) | undefined> = {
      ArrowLeft: () => addDays(date, -1),
      ArrowRight: () => addDays(date, 1),
      ArrowUp: () => addDays(date, -7),
      ArrowDown: () => addDays(date, 7),
      Home: () => addDays(date, -weekday),
      End: () => addDays(date, 6 - weekday),
      PageUp: () => sameDayInMonth(date, shiftMonth(month, -1)),
      PageDown: () => sameDayInMonth(date, shiftMonth(month, 1)),
    };
    const target = moves[event.key]?.();
    if (!target) return;
    event.preventDefault();
    moveFocus.current = target !== date;
    setCursor(target);
    if (!target.startsWith(month)) onMonthChange(target.slice(0, 7));
  }

  function dayLabel(date: string, day: HeatmapDay | undefined) {
    if (!day) return formatDate(date);
    const planned = day.intention || day.ineligible_reason;
    const state =
      date < today && !planned
        ? copy.pastDate
        : planned || day.unavailable_reason
          ? stateLabel(day, dayCopy)
          : copy.noPlan;
    return formatMessage(dayCopy.heatmapDayLabel, {
      date: formatDate(date),
      state,
    });
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <button
          aria-label={copy.previousMonth}
          className="btn btn-square"
          onClick={() => onMonthChange(shiftMonth(month, -1))}
          type="button"
        >
          <ChevronLeft aria-hidden="true" className="size-5" />
        </button>
        <h3 aria-live="polite" className="font-semibold" id="planner-month">
          {new Intl.DateTimeFormat(language, {
            month: "long",
            year: "numeric",
          }).format(new Date(`${month}-01T00:00:00`))}
        </h3>
        <button
          aria-label={copy.nextMonth}
          className="btn btn-square"
          onClick={() => onMonthChange(shiftMonth(month, 1))}
          type="button"
        >
          <ChevronRight aria-hidden="true" className="size-5" />
        </button>
      </div>
      <p className="text-base-content/70 my-2 text-sm" id="planner-month-help">
        {help}
      </p>
      <table
        aria-describedby="planner-month-help"
        aria-labelledby="planner-month"
        className="w-full table-fixed border-separate border-spacing-1"
        ref={gridRef}
        role="grid"
      >
        <thead>
          <tr>
            {weekdays.map((weekday) => (
              <th className="text-xs font-semibold" key={weekday} scope="col">
                {weekday}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week, index) => (
            <tr key={index}>
              {week.map((date, column) => {
                if (!date) return <td key={`blank-${column}`} />;
                const day = days.get(date);
                const selected = date >= start && date <= end;
                const blocked =
                  day &&
                  !day.intention &&
                  (date < today || day.unavailable_reason);
                const visual =
                  day &&
                  heatmapVisual(
                    blocked ? { key: "ineligible" } : heatmapState(day),
                    dayCopy,
                  );
                return (
                  <td
                    aria-selected={selected}
                    className="p-0"
                    key={date}
                    role="gridcell"
                  >
                    <button
                      aria-current={date === today ? "date" : undefined}
                      aria-label={dayLabel(date, day)}
                      className={joinClassNames(
                        "btn",
                        "btn-sm",
                        "min-h-11",
                        "w-full",
                        "flex-col",
                        "gap-0",
                        "border",
                        "p-0",
                        visual?.className ?? "border-base-300",
                        date === today ? "underline" : "",
                        selected ? "ring-primary" : "",
                        selected ? "ring-3" : "",
                      )}
                      data-date={date}
                      onClick={() => {
                        setCursor(date);
                        onSelect(date);
                      }}
                      onKeyDown={(event) => onKeyDown(event, date)}
                      tabIndex={date === activeDate ? 0 : -1}
                      type="button"
                    >
                      <span>{Number(date.slice(8))}</span>
                      <span aria-hidden="true" className="text-xs font-bold">
                        {visual?.symbol}
                      </span>
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
