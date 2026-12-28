"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { formatMessage, messagesFor } from "../../lib/i18n";
import type { FilterName, FilterValues } from "./query-state";

type ApprovalsCopy = ReturnType<typeof messagesFor>["approvals"];

export function localizedDateTime(value: string, language: "en" | "vi") {
  return new Intl.DateTimeFormat(language === "vi" ? "vi-VN" : "en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export function QueuePagination({
  copy,
  hasNext,
  onNext,
  onPrevious,
  page,
}: {
  copy: Pick<
    ApprovalsCopy,
    "paginationLabel" | "pageLabel" | "previousPage" | "nextPage"
  >;
  hasNext: boolean;
  onNext: () => void;
  onPrevious: () => void;
  page: number;
}) {
  if (page === 1 && !hasNext) return null;
  return (
    <nav
      aria-label={copy.paginationLabel}
      className="flex flex-wrap items-center justify-between gap-3"
    >
      <span className="text-base-content/60 text-sm">
        {formatMessage(copy.pageLabel, { page })}
      </span>
      <div className="join">
        <button
          className="btn btn-sm join-item"
          disabled={page === 1}
          onClick={onPrevious}
          type="button"
        >
          {copy.previousPage}
        </button>
        <button
          className="btn btn-sm join-item"
          disabled={!hasNext}
          onClick={onNext}
          type="button"
        >
          {copy.nextPage}
        </button>
      </div>
    </nav>
  );
}

export function ApprovalViews({
  copy,
  current,
}: {
  copy: ApprovalsCopy;
  current: "queue" | "history";
}) {
  return (
    <nav aria-label={copy.viewsLabel} className="tabs tabs-border">
      <Link
        aria-current={current === "queue" ? "page" : undefined}
        className={`tab ${current === "queue" ? "tab-active" : ""}`}
        href="/approvals"
      >
        {copy.viewQueue}
      </Link>
      <Link
        aria-current={current === "history" ? "page" : undefined}
        className={`tab ${current === "history" ? "tab-active" : ""}`}
        href="/approvals/history"
      >
        {copy.viewDecisions}
      </Link>
    </nav>
  );
}

export function ClaimFilters({
  copy,
  filters,
  onApply,
  withOutcome = false,
}: {
  copy: ApprovalsCopy;
  filters: FilterValues;
  onApply: (filters: FilterValues) => void;
  withOutcome?: boolean;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const applied = new URLSearchParams(filters).toString();
  const [errorAt, setErrorAt] = useState<string | null>(null);
  const rangeError = errorAt === applied;

  // Refill from the address, also after back. Remounting instead would lose keyboard focus.
  useEffect(() => formRef.current?.reset(), [applied]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next: FilterValues = {};
    for (const [name, value] of new FormData(event.currentTarget)) {
      const text = String(value).trim();
      if (text) next[name as FilterName] = text;
    }
    const reversed = Boolean(
      next.start_date && next.end_date && next.start_date > next.end_date,
    );
    setErrorAt(reversed ? applied : null);
    if (reversed)
      event.currentTarget
        .querySelector<HTMLInputElement>("[name=end_date]")
        ?.focus();
    else onApply(next);
  }

  return (
    <form
      aria-label={copy.filtersLabel}
      className="card bg-base-200 shadow-sm"
      onSubmit={submit}
      ref={formRef}
      role="search"
    >
      <div className="card-body gap-4">
        <div className="flex flex-wrap items-end gap-4">
          <label className="min-w-0 flex-1 basis-56 space-y-1">
            <span className="block text-sm">{copy.filterEmployee}</span>
            <input
              autoComplete="off"
              className="input w-full"
              defaultValue={filters.search}
              maxLength={150}
              name="search"
              placeholder={copy.filterEmployeeHint}
              ref={searchRef}
              type="search"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-sm">{copy.filterFrom}</span>
            <input
              className="input"
              defaultValue={filters.start_date}
              name="start_date"
              type="date"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-sm">{copy.filterTo}</span>
            <input
              aria-describedby={rangeError ? "claim-range-error" : undefined}
              aria-invalid={rangeError}
              className="input"
              defaultValue={filters.end_date}
              name="end_date"
              type="date"
            />
          </label>
          {withOutcome ? (
            <label className="space-y-1">
              <span className="block text-sm">{copy.filterOutcome}</span>
              <select
                className="select"
                defaultValue={filters.outcome ?? ""}
                key={filters.outcome}
                name="outcome"
              >
                <option value="">{copy.outcomeAll}</option>
                <option value="approved">{copy.outcomeApproved}</option>
                <option value="rejected">{copy.outcomeRejected}</option>
              </select>
            </label>
          ) : null}
        </div>
        {rangeError ? (
          <p className="text-error text-sm" id="claim-range-error" role="alert">
            {copy.filterRangeError}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex cursor-pointer items-center gap-3 text-sm">
            <input
              className="checkbox"
              defaultChecked={filters.reconciliation_only === "true"}
              name="reconciliation_only"
              type="checkbox"
              value="true"
            />
            <span>{copy.filterReconciliation}</span>
          </label>
          <div className="flex gap-2">
            <button className="btn btn-primary btn-sm" type="submit">
              {copy.applyFilters}
            </button>
            {Object.keys(filters).length ? (
              <button
                className="btn btn-sm"
                onClick={() => {
                  // This button disappears together with the filters.
                  searchRef.current?.focus();
                  onApply({});
                }}
                type="button"
              >
                {copy.clearFilters}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </form>
  );
}
