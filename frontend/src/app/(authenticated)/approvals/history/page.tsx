"use client";

import { Suspense, useEffect, useState } from "react";

import { AppPage } from "@/features/app-shell/app-page";
import {
  ApprovalViews,
  ClaimFilters,
  localizedDateTime,
  QueuePagination,
} from "@/features/approvals/list-controls";
import { useQueryState } from "@/features/approvals/query-state";
import { EndorsementSummary } from "@/features/endorsements/endorsement-summary";
import { EvidenceViewer } from "@/features/evidence/evidence-viewer";
import { auditActionLabel } from "@/features/work-in-office/audit-labels";
import { apiFetch } from "@/lib/api";
import { apiErrorFromResponse, userFacingError } from "@/lib/errors";
import { languageFromDocument, messagesFor } from "@/lib/i18n";
import { formatDay } from "@/lib/labels";

type Decision = {
  id: number;
  /** Null when the claim no longer belongs to this manager. */
  record_id: number | null;
  employee_name: string;
  employee_email: string;
  work_date: string;
  outcome: "approved" | "rejected";
  reason: string;
  decided_at: string;
  ended_by: string | null;
};
type DecisionPage = { results: Decision[]; next_page: number | null };

function DecisionHistory() {
  const language = languageFromDocument();
  const messages = messagesFor(language);
  const copy = messages.approvals;
  const { apiQuery, applyFilters, filtered, filters, page, showPage } =
    useQueryState();
  const [reloadToken, setReloadToken] = useState(0);
  const [loaded, setLoaded] = useState<{
    key: string;
    data?: DecisionPage;
    error?: string;
  } | null>(null);
  const key = `${apiQuery}#${reloadToken}`;

  useEffect(() => {
    let superseded = false;
    void (async () => {
      let result: { data?: DecisionPage; error?: string };
      try {
        const response = await apiFetch(
          `/api/v1/approvals/history/?${apiQuery}`,
        );
        if (!response.ok)
          throw await apiErrorFromResponse(response, copy.decisionsLoadFailed);
        result = { data: (await response.json()) as DecisionPage };
      } catch (reason) {
        result = { error: userFacingError(reason, copy.decisionsLoadFailed) };
      }
      if (!superseded) setLoaded({ key, ...result });
    })();
    return () => {
      superseded = true;
    };
  }, [apiQuery, copy.decisionsLoadFailed, key]);

  const current = loaded?.key === key ? loaded : null;
  const decisions = current?.data?.results;
  return (
    <AppPage>
      <section className="space-y-6">
        <header>
          <p className="text-primary font-semibold">{copy.eyebrow}</p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight">
            {copy.decisionsTitle}
          </h1>
          <p className="text-base-content/70 mt-2">{copy.decisionsIntro}</p>
        </header>
        <ApprovalViews copy={copy} current="history" />
        <ClaimFilters
          copy={copy}
          filters={filters}
          onApply={applyFilters}
          withOutcome
        />
        {!current ? (
          <div aria-label={copy.loading} role="status">
            <div className="skeleton h-32 w-full" />
          </div>
        ) : null}
        {current?.error ? (
          <div className="alert alert-error" role="alert">
            <span>{current.error}</span>
            <button
              className="btn btn-sm"
              onClick={() => setReloadToken((token) => token + 1)}
              type="button"
            >
              {messages.common.retry}
            </button>
          </div>
        ) : null}
        {decisions?.length ? (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>{copy.decidedAt}</th>
                  <th>{copy.employee}</th>
                  <th>{copy.workDate}</th>
                  <th>{copy.outcome}</th>
                  <th>{copy.laterChange}</th>
                  <th>{copy.supporting}</th>
                </tr>
              </thead>
              <tbody>
                {decisions.map((decision) => (
                  <tr key={decision.id}>
                    <td>{localizedDateTime(decision.decided_at, language)}</td>
                    <td>
                      <span className="font-medium">
                        {decision.employee_name}
                      </span>
                      <span className="text-base-content/60 block text-xs">
                        {decision.employee_email}
                      </span>
                    </td>
                    <td>{formatDay(decision.work_date)}</td>
                    <td>
                      <span
                        className={`badge ${decision.outcome === "approved" ? "badge-success" : "badge-error"}`}
                      >
                        {decision.outcome === "approved"
                          ? copy.outcomeApproved
                          : copy.outcomeRejected}
                      </span>
                      {decision.reason ? (
                        <p className="mt-1 min-w-40 wrap-anywhere">
                          {decision.reason}
                        </p>
                      ) : null}
                    </td>
                    <td>
                      {decision.ended_by
                        ? auditActionLabel(
                            decision.ended_by,
                            messages.workInOffice,
                          )
                        : copy.noLaterChange}
                    </td>
                    <td>
                      {decision.record_id === null ? (
                        copy.noAccess
                      ) : (
                        <>
                          <EvidenceViewer recordId={decision.record_id} />
                          <EndorsementSummary claimId={decision.record_id} />
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : decisions ? (
          <div className="alert alert-info alert-soft" role="status">
            <span>
              {page > 1
                ? copy.noPageResults
                : filtered
                  ? copy.noFilterResults
                  : copy.noDecisions}
            </span>
          </div>
        ) : null}
        {decisions ? (
          <QueuePagination
            copy={copy}
            hasNext={current?.data?.next_page != null}
            onNext={() => showPage(page + 1)}
            onPrevious={() => showPage(page - 1)}
            page={page}
          />
        ) : null}
      </section>
    </AppPage>
  );
}

export default function DecisionHistoryPage() {
  return (
    <Suspense fallback={<div className="skeleton h-96 w-full" />}>
      <DecisionHistory />
    </Suspense>
  );
}
