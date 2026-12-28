"use client";

import Link from "next/link";
import { Suspense, useEffect, useRef, useState } from "react";

import { AppPage } from "@/features/app-shell/app-page";
import { QueuePagination } from "@/features/approvals/list-controls";
import { useQueryState } from "@/features/approvals/query-state";
import {
  AssignmentCard,
  type AssignmentRow,
  type Manager,
} from "@/features/manager-assignments/assignment-card";
import { apiFetch } from "@/lib/api";
import { apiErrorFromResponse, userFacingError } from "@/lib/errors";
import { formatMessage, messagesFor } from "@/lib/i18n";

type AssignmentPage = {
  company_date: string;
  without_manager_count: number;
  results: AssignmentRow[];
  next_page: number | null;
};

function ManagerAssignments() {
  const messages = messagesFor();
  const copy = messages.managerAssignments;
  const { page, showPage } = useQueryState();
  const [data, setData] = useState<{
    page: number;
    list: AssignmentPage;
    managers: Manager[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ text: string } | null>(null);

  const [reloadToken, setReloadToken] = useState(0);
  const savedRef = useRef<HTMLDivElement>(null);
  const reload = () => setReloadToken((token) => token + 1);

  // Keeps the list on screen while it refreshes, so an open form keeps its input.
  useEffect(() => {
    let superseded = false;
    void (async () => {
      try {
        const [list, managers] = await Promise.all([
          apiFetch(`/api/v1/manager-assignments/?page=${page}`),
          apiFetch("/api/v1/approvals/assignees/"),
        ]);
        for (const response of [list, managers])
          if (!response.ok)
            throw await apiErrorFromResponse(response, copy.loadFailed);
        const next = {
          page,
          list: (await list.json()) as AssignmentPage,
          managers: (await managers.json()) as Manager[],
        };
        if (superseded) return;
        setData(next);
        setError(null);
      } catch (reason) {
        if (!superseded) setError(userFacingError(reason, copy.loadFailed));
      }
    })();
    return () => {
      superseded = true;
    };
  }, [copy.loadFailed, page, reloadToken]);

  // The saved form is gone and its row may move, so focus goes to the confirmation.
  useEffect(() => savedRef.current?.focus(), [saved]);

  const shown = data?.page === page ? data : null;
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
        <div className="alert alert-info alert-soft">
          <span>
            {copy.pendingNotice}{" "}
            <Link className="link" href="/approvals">
              {copy.ownershipLink}
            </Link>
          </span>
        </div>
        {error ? (
          <div className="alert alert-error" role="alert">
            <span>{error}</span>
            <button className="btn btn-sm" onClick={reload} type="button">
              {messages.common.retry}
            </button>
          </div>
        ) : null}
        {saved ? (
          <div
            className="alert alert-success"
            ref={savedRef}
            role="status"
            tabIndex={-1}
          >
            <span>{saved.text}</span>
          </div>
        ) : null}
        {shown ? (
          <>
            <p className="font-medium" role="status">
              {formatMessage(copy.withoutManager, {
                count: shown.list.without_manager_count,
              })}
            </p>
            {shown.managers.length ? null : (
              <div className="alert alert-warning" role="status">
                <span>{messages.approvals.noManagers}</span>
              </div>
            )}
            {shown.list.results.length ? (
              <ul className="space-y-3">
                {shown.list.results.map((row) => (
                  <li key={row.employee_membership_id}>
                    <AssignmentCard
                      managers={shown.managers}
                      onChanged={(changed) => {
                        setSaved(
                          changed
                            ? {
                                text: formatMessage(copy.saved, {
                                  name: row.name,
                                }),
                              }
                            : null,
                        );
                        reload();
                      }}
                      row={row}
                      today={shown.list.company_date}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <div className="alert alert-info alert-soft" role="status">
                <span>{copy.empty}</span>
              </div>
            )}
            <QueuePagination
              copy={copy}
              hasNext={shown.list.next_page !== null}
              onNext={() => showPage(page + 1)}
              onPrevious={() => showPage(page - 1)}
              page={page}
            />
          </>
        ) : error ? null : (
          <div aria-label={copy.loading} className="space-y-3" role="status">
            <div className="skeleton h-32 w-full" />
            <div className="skeleton h-32 w-full" />
          </div>
        )}
      </section>
    </AppPage>
  );
}

export default function ManagerAssignmentsPage() {
  return (
    <Suspense fallback={<div className="skeleton h-96 w-full" />}>
      <ManagerAssignments />
    </Suspense>
  );
}
