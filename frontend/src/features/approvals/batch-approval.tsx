"use client";

import { useEffect, useRef } from "react";

import { apiFetch } from "../../lib/api";
import { formatMessage, messagesFor } from "../../lib/i18n";
import { apiMessage, formatDay } from "../../lib/labels";

type ApprovalsCopy = ReturnType<typeof messagesFor>["approvals"];
type BatchClaim = {
  id: number;
  employee_name: string;
  work_date: string;
  version: number;
};
type BatchResult = {
  id: number;
  status: "approved" | "changed" | "refused" | "failed";
  detail?: string;
};
export type BatchReport = {
  approved: number;
  failed: Array<{ claim: BatchClaim; reason: string }>;
  /** No answer arrived, so some claims may be approved. */
  unknown?: boolean;
};

export async function approveClaims(
  claims: BatchClaim[],
  copy: ApprovalsCopy,
): Promise<BatchReport> {
  try {
    const response = await apiFetch("/api/v1/approvals/batch-approve/", {
      method: "POST",
      body: JSON.stringify({
        items: claims.map(({ id, version }) => ({ id, version })),
      }),
    });
    if (!response.ok) return { approved: 0, failed: [], unknown: true };
    const { results } = (await response.json()) as { results: BatchResult[] };
    const reasons = {
      changed: () => copy.batchChanged,
      failed: () => copy.decisionSaveFailed,
      refused: (detail = "") => apiMessage(detail, copy.decisionSaveFailed),
    };
    return {
      approved: results.filter(({ status }) => status === "approved").length,
      failed: results.flatMap(({ id, status, detail }) => {
        const claim = claims.find((item) => item.id === id);
        return status === "approved" || !claim
          ? []
          : [{ claim, reason: reasons[status](detail) }];
      }),
    };
  } catch {
    return { approved: 0, failed: [], unknown: true };
  }
}

export function BatchBar({
  busy,
  copy,
  onApprove,
  onSelectAll,
  selected,
  total,
}: {
  busy: boolean;
  copy: ApprovalsCopy;
  onApprove: () => void;
  onSelectAll: (all: boolean) => void;
  selected: number;
  total: number;
}) {
  return (
    <div className="card bg-base-200 shadow-sm">
      <div className="card-body gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex cursor-pointer items-center gap-3">
            <input
              checked={selected === total}
              className="checkbox"
              disabled={busy}
              onChange={(event) => onSelectAll(event.target.checked)}
              ref={(input) => {
                if (input)
                  input.indeterminate = selected !== 0 && selected !== total;
              }}
              type="checkbox"
            />
            <span>{formatMessage(copy.selectPage, { count: total })}</span>
          </label>
          <button
            aria-describedby="batch-undo-note"
            className="btn btn-primary btn-sm"
            disabled={busy || selected === 0}
            onClick={onApprove}
            type="button"
          >
            {formatMessage(copy.approveSelected, { count: selected })}
          </button>
        </div>
        <p className="text-base-content/70 text-sm" id="batch-undo-note">
          {copy.batchUndoNote}
        </p>
      </div>
    </div>
  );
}

export function BatchOutcome({
  copy,
  report,
}: {
  copy: ApprovalsCopy;
  report: BatchReport;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // The approve button disappears while the list reloads, so focus moves to the outcome.
  useEffect(() => ref.current?.focus(), [report]);
  const complete = !report.unknown && report.failed.length === 0;
  return (
    <div
      className={`alert ${complete ? "alert-success" : "alert-warning"} items-start`}
      ref={ref}
      role={complete ? "status" : "alert"}
      tabIndex={-1}
    >
      <div className="space-y-2">
        {report.unknown ? (
          <p>{copy.batchUnknown}</p>
        ) : (
          <p>{formatMessage(copy.batchApproved, { count: report.approved })}</p>
        )}
        {report.failed.length ? (
          <>
            <p>
              {formatMessage(copy.batchFailed, { count: report.failed.length })}
            </p>
            <ul className="list-disc space-y-1 pl-5">
              {report.failed.map(({ claim, reason }) => (
                <li key={claim.id}>
                  <span className="font-semibold">
                    {claim.employee_name}, {formatDay(claim.work_date)}:
                  </span>{" "}
                  {reason}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {report.approved ? <p>{copy.batchNoUndo}</p> : null}
      </div>
    </div>
  );
}
