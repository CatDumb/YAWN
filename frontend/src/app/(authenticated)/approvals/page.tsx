"use client";

import Link from "next/link";
import { Suspense, useEffect, useRef, useState } from "react";

import { AppPage } from "@/features/app-shell/app-page";
import {
  approveClaims,
  BatchBar,
  BatchOutcome,
  type BatchReport,
} from "@/features/approvals/batch-approval";
import {
  ApprovalViews,
  ClaimFilters,
  localizedDateTime,
  QueuePagination,
} from "@/features/approvals/list-controls";
import { useQueryState } from "@/features/approvals/query-state";
import { RejectionForm } from "@/features/approvals/rejection-form";
import {
  auditActionLabel,
  auditStateLabel,
} from "@/features/work-in-office/audit-labels";
import { EndorsementSummary } from "@/features/endorsements/endorsement-summary";
import { EvidenceViewer } from "@/features/evidence/evidence-viewer";
import { apiFetch } from "@/lib/api";
import { responseDetail } from "@/lib/errors";
import { formatMessage, languageFromDocument, messagesFor } from "@/lib/i18n";
import { formatDay } from "@/lib/labels";

type Claim = {
  id: number;
  employee_name: string;
  employee_email: string;
  base_location_name: string | null;
  work_date: string;
  note_present: boolean;
  review_state: "pending" | "pending_assignment";
  version: number;
  submitted_at: string | null;
};

type Assignee = { id: number; name: string; email: string };
type ManagerAuditEvent = {
  id: number;
  event_type: string;
  details: Record<string, string | number | null>;
  created_at: string;
};
type ManagerAuditPage = {
  results: ManagerAuditEvent[];
  next_page: number | null;
};
type Role = "employee" | "manager" | "hr_admin" | null;
type ApprovalsCopy = ReturnType<typeof messagesFor>["approvals"];
type ApprovalCount = { oldest_submitted_at?: string | null };

const DAY_IN_MS = 24 * 60 * 60 * 1000;

function oldestSubmittedTime(claims: Claim[]): number | null {
  let oldest: number | null = null;
  for (const claim of claims) {
    if (!claim.submitted_at) continue;
    const time = Date.parse(claim.submitted_at);
    if (!Number.isFinite(time)) continue;
    if (oldest === null || time < oldest) oldest = time;
  }
  return oldest;
}

function oldestPendingAgeLabel(oldest: number, copy: ApprovalsCopy) {
  const days = Math.max(0, Math.floor((Date.now() - oldest) / DAY_IN_MS));
  if (days === 0) return copy.oldestPendingToday;
  if (days === 1) return copy.oldestPendingOneDay;
  return formatMessage(copy.oldestPendingManyDays, { days });
}

function ClaimNote({
  claimId,
  copy,
}: {
  claimId: number;
  copy: ApprovalsCopy;
}) {
  const [note, setNote] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);

  async function toggle() {
    if (note !== null) {
      setNote(null);
      return;
    }
    setFailed(false);
    setLoading(true);
    try {
      const response = await apiFetch(`/api/v1/approvals/${claimId}/`);
      if (response.ok)
        setNote(((await response.json()) as { note: string }).note);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-w-40 space-y-1">
      <span>{copy.noteAvailable}</span>
      <button
        aria-expanded={note !== null}
        className="btn btn-sm btn-ghost"
        disabled={loading}
        onClick={() => void toggle()}
        type="button"
      >
        {note === null ? copy.readNote : copy.hideNote}
      </button>
      {note !== null ? (
        <p className="wrap-anywhere whitespace-pre-wrap" role="status">
          {note}
        </p>
      ) : null}
      {failed ? (
        <p className="text-error text-sm" role="alert">
          {copy.noteLoadFailed}
        </p>
      ) : null}
    </div>
  );
}

function ClaimSummary({
  claim,
  copy,
  language,
}: {
  claim: Claim;
  copy: ApprovalsCopy;
  language: "en" | "vi";
}) {
  return (
    <dl className="grid gap-1 text-sm sm:grid-cols-2 lg:grid-cols-5">
      <div>
        <dt className="text-base-content/60">{copy.employee}</dt>
        <dd className="font-medium">{claim.employee_name}</dd>
        <dd className="text-base-content/60 text-xs">{claim.employee_email}</dd>
      </div>
      <div>
        <dt className="text-base-content/60">{copy.baseLocation}</dt>
        <dd>{claim.base_location_name ?? "—"}</dd>
      </div>
      <div>
        <dt className="text-base-content/60">{copy.workDate}</dt>
        <dd className="font-medium">{formatDay(claim.work_date)}</dd>
      </div>
      <div>
        <dt className="text-base-content/60">{copy.submitted}</dt>
        <dd>
          {claim.submitted_at
            ? localizedDateTime(claim.submitted_at, language)
            : "—"}
        </dd>
      </div>
      <div>
        <dt className="text-base-content/60">{copy.note}</dt>
        <dd>{claim.note_present ? copy.noteAvailable : "—"}</dd>
      </div>
    </dl>
  );
}

function ApprovalsContent() {
  const language = languageFromDocument();
  const messages = messagesFor(language);
  const copy = messages.approvals;
  const common = messages.common;
  const [claims, setClaims] = useState<Claim[]>([]);
  const [pendingAssignments, setPendingAssignments] = useState<Claim[]>([]);
  const [assignees, setAssignees] = useState<Assignee[]>([]);
  const [role, setRole] = useState<Role>(null);
  const [error, setError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [assigning, setAssigning] = useState<number | null>(null);
  const [assigneeId, setAssigneeId] = useState("");
  const [assignmentReason, setAssignmentReason] = useState("");
  const [undo, setUndo] = useState<Claim | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyClaim, setBusyClaim] = useState<number | null>(null);
  const { apiQuery, applyFilters, filtered, filters, page, showPage } =
    useQueryState();
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [batchReport, setBatchReport] = useState<BatchReport | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [hasNext, setHasNext] = useState(false);
  const [oldestPendingTime, setOldestPendingTime] = useState<number | null>(
    null,
  );
  const [timelineClaim, setTimelineClaim] = useState<number | null>(null);
  const [timelineEvents, setTimelineEvents] = useState<ManagerAuditEvent[]>([]);
  const [timelineNextPage, setTimelineNextPage] = useState<number | null>(null);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const timelineClaimRef = useRef<number | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [shownQuery, setShownQuery] = useState(apiQuery);

  // Another page or filter shows other claims, also after the browser's back button.
  if (shownQuery !== apiQuery) {
    setShownQuery(apiQuery);
    setLoading(true);
    setClaims([]);
    setPendingAssignments([]);
    setSelected(new Set());
    setBatchReport(null);
    setRejecting(null);
    setReason("");
    setAssigning(null);
    setAssigneeId("");
    setAssignmentReason("");
    setTimelineClaim(null);
    setTimelineEvents([]);
    setTimelineNextPage(null);
    setTimelineError(null);
  }

  useEffect(() => {
    let superseded = false;
    async function load() {
      const loadMessages = messagesFor(language);
      const loadCopy = loadMessages.approvals;
      setError(null);
      setLoading(true);
      try {
        const current = await apiFetch("/api/v1/users/me/");
        if (superseded) return;
        if (!current.ok) {
          setError(loadCopy.notAuthorized);
          return;
        }
        const user = (await current.json()) as {
          memberships: Array<{ role: Role }>;
        };
        if (superseded) return;
        const currentRole = user.memberships[0]?.role ?? null;
        setRole(currentRole);
        if (currentRole === "manager") {
          const [response, countResponse] = await Promise.all([
            apiFetch(`/api/v1/approvals/?${apiQuery}`),
            apiFetch("/api/v1/approvals/count/"),
          ]);
          if (superseded) return;
          if (!response.ok) {
            setError(loadCopy.loadClaimsFailed);
            return;
          }
          const nextClaims = (await response.json()) as Claim[];
          if (superseded) return;
          setClaims(nextClaims);
          setHasNext(response.headers.get("X-Has-Next") === "true");
          if (countResponse.ok) {
            const body = (await countResponse.json()) as ApprovalCount;
            const oldest = body.oldest_submitted_at
              ? Date.parse(body.oldest_submitted_at)
              : NaN;
            setOldestPendingTime(Number.isFinite(oldest) ? oldest : null);
          } else {
            setOldestPendingTime(oldestSubmittedTime(nextClaims));
          }
          return;
        }
        if (currentRole === "hr_admin") {
          setOldestPendingTime(null);
          const [pending, managers] = await Promise.all([
            apiFetch(`/api/v1/approvals/ownership/?page=${page}`),
            apiFetch("/api/v1/approvals/assignees/"),
          ]);
          if (superseded) return;
          if (!pending.ok || !managers.ok) {
            setError(loadCopy.loadAssignmentsFailed);
            return;
          }
          setPendingAssignments((await pending.json()) as Claim[]);
          setHasNext(pending.headers.get("X-Has-Next") === "true");
          setAssignees((await managers.json()) as Assignee[]);
          return;
        }
        setOldestPendingTime(null);
        setError(loadCopy.notAuthorized);
      } catch {
        if (!superseded) setError(loadMessages.shell.serviceError);
      } finally {
        if (!superseded) setLoading(false);
      }
    }

    const timer = window.setTimeout(() => void load(), 0);
    return () => {
      superseded = true;
      window.clearTimeout(timer);
    };
  }, [apiQuery, language, page, reloadToken]);

  const chosen = claims.filter((claim) => selected.has(claim.id));

  function toggleSelected(claimId: number) {
    const next = new Set(selected);
    if (!next.delete(claimId)) next.add(claimId);
    setSelected(next);
  }

  async function approveSelected() {
    setError(null);
    setBatchReport(null);
    setBatchBusy(true);
    const report = await approveClaims(chosen, copy);
    setBatchReport(report);
    if (!report.unknown)
      setSelected(new Set(report.failed.map(({ claim }) => claim.id)));
    setBatchBusy(false);
    window.dispatchEvent(new Event("yawn:approvals"));
    setReloadToken((current) => current + 1);
  }

  async function decide(claim: Claim, action: "approve" | "reject") {
    setError(null);
    setBatchReport(null);
    setBusyClaim(claim.id);
    try {
      const response = await apiFetch(
        `/api/v1/approvals/${claim.id}/${action}/`,
        {
          method: "POST",
          body: JSON.stringify(
            action === "reject"
              ? { version: claim.version, reason }
              : { version: claim.version },
          ),
        },
      );
      if (!response.ok) {
        setError(
          response.status === 409
            ? copy.decisionChanged
            : await responseDetail(response, copy.decisionSaveFailed),
        );
        return;
      }
      const result = (await response.json()) as Claim;
      if (action === "approve") setUndo({ ...claim, version: result.version });
      setRejecting(null);
      setReason("");
      window.dispatchEvent(new Event("yawn:approvals"));
      setReloadToken((current) => current + 1);
    } catch {
      setError(copy.decisionSaveFailed);
    } finally {
      setBusyClaim(null);
    }
  }

  async function assign(claim: Claim) {
    setError(null);
    setBusyClaim(claim.id);
    try {
      const response = await apiFetch(`/api/v1/approvals/${claim.id}/assign/`, {
        method: "POST",
        body: JSON.stringify({
          version: claim.version,
          manager_membership_id: Number(assigneeId),
          reason: assignmentReason,
        }),
      });
      if (!response.ok) {
        setError(
          response.status === 409
            ? copy.assignmentChanged
            : await responseDetail(response, copy.assignmentSaveFailed),
        );
        return;
      }
      setAssigning(null);
      setAssigneeId("");
      setAssignmentReason("");
      window.dispatchEvent(new Event("yawn:approvals"));
      setReloadToken((current) => current + 1);
    } catch {
      setError(copy.assignmentSaveFailed);
    } finally {
      setBusyClaim(null);
    }
  }

  async function loadTimeline(claimId: number, timelinePage: number) {
    setTimelineLoading(true);
    setTimelineError(null);
    try {
      const response = await apiFetch(
        `/api/v1/approvals/${claimId}/timeline/?page=${timelinePage}`,
      );
      if (!response.ok) {
        if (timelineClaimRef.current === claimId) {
          setTimelineError(copy.historyLoadFailed);
        }
        return;
      }
      const body = (await response.json()) as ManagerAuditPage;
      if (timelineClaimRef.current !== claimId) return;
      setTimelineEvents((current) =>
        timelinePage === 1 ? body.results : [...current, ...body.results],
      );
      setTimelineNextPage(body.next_page);
    } catch {
      if (timelineClaimRef.current === claimId) {
        setTimelineError(copy.historyLoadFailed);
      }
    } finally {
      if (timelineClaimRef.current === claimId) {
        setTimelineLoading(false);
      }
    }
  }

  function toggleTimeline(claimId: number) {
    if (timelineClaim === claimId) {
      timelineClaimRef.current = null;
      setTimelineClaim(null);
      setTimelineEvents([]);
      setTimelineNextPage(null);
      setTimelineError(null);
      return;
    }
    timelineClaimRef.current = claimId;
    setTimelineClaim(claimId);
    setTimelineEvents([]);
    setTimelineNextPage(null);
    void loadTimeline(claimId, 1);
  }

  async function undoApproval() {
    if (!undo) return;
    setError(null);
    try {
      const response = await apiFetch(`/api/v1/approvals/${undo.id}/undo/`, {
        method: "POST",
        body: JSON.stringify({ version: undo.version }),
      });
      if (response.status >= 500) {
        setError(copy.decisionSaveFailed);
        return;
      }
      setUndo(null);
      if (!response.ok) {
        setError(copy.undoExpired);
        return;
      }
      window.dispatchEvent(new Event("yawn:approvals"));
      setReloadToken((current) => current + 1);
    } catch {
      setError(copy.decisionSaveFailed);
    }
  }

  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), 10_000);
    return () => window.clearTimeout(timer);
  }, [undo]);

  const oldestPending = role === "manager" ? oldestPendingTime : null;
  return (
    <AppPage>
      <section className="space-y-6">
        <header>
          <p className="text-primary font-semibold">{copy.eyebrow}</p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight">
            {role === "hr_admin" ? copy.assignmentTitle : copy.pendingTitle}
          </h1>
          <p className="text-base-content/70 mt-2">
            {role === "hr_admin" ? copy.assignmentIntro : copy.pendingIntro}
          </p>
          {oldestPending !== null ? (
            <p className="text-base-content/60 mt-2 text-sm" role="status">
              {oldestPendingAgeLabel(oldestPending, copy)}
            </p>
          ) : null}
        </header>
        {role === "manager" ? (
          <>
            <ApprovalViews copy={copy} current="queue" />
            <ClaimFilters
              copy={copy}
              filters={filters}
              key={apiQuery}
              onApply={applyFilters}
            />
          </>
        ) : null}
        {role === "hr_admin" ? (
          <Link className="link" href="/manager-assignments">
            {copy.assignmentsLink}
          </Link>
        ) : null}
        {batchReport ? <BatchOutcome copy={copy} report={batchReport} /> : null}
        {error ? (
          <div className="alert alert-error" role="alert">
            <span>{error}</span>
          </div>
        ) : null}
        {undo ? (
          <div className="alert alert-info" role="status">
            <span>{copy.approvalSaved}</span>
            <button
              className="btn btn-sm"
              onClick={() => void undoApproval()}
              type="button"
            >
              {copy.undoApproval}
            </button>
          </div>
        ) : null}
        {loading ? (
          <div className="space-y-3" aria-label={copy.loading} role="status">
            <div className="skeleton h-32 w-full" />
            <div className="skeleton h-20 w-full" />
          </div>
        ) : null}
        {!loading && role === "manager" && claims.length ? (
          <BatchBar
            busy={batchBusy || busyClaim !== null}
            copy={copy}
            onApprove={() => void approveSelected()}
            onSelectAll={(all) =>
              setSelected(new Set(all ? claims.map(({ id }) => id) : []))
            }
            selected={chosen.length}
            total={claims.length}
          />
        ) : null}
        {!loading && role === "manager" && claims.length ? (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>
                    <span className="sr-only">{copy.select}</span>
                  </th>
                  <th>{copy.employee}</th>
                  <th>{copy.baseLocation}</th>
                  <th>{copy.workDate}</th>
                  <th>{copy.submitted}</th>
                  <th>{copy.note}</th>
                  <th>{copy.decision}</th>
                </tr>
              </thead>
              <tbody>
                {claims.map((claim) => (
                  <tr key={claim.id}>
                    <td>
                      <input
                        aria-label={formatMessage(copy.selectClaim, {
                          name: claim.employee_name,
                          date: formatDay(claim.work_date),
                        })}
                        checked={selected.has(claim.id)}
                        className="checkbox"
                        disabled={batchBusy}
                        onChange={() => toggleSelected(claim.id)}
                        type="checkbox"
                      />
                    </td>
                    <td>
                      <span className="font-medium">{claim.employee_name}</span>
                      <span className="text-base-content/60 block text-xs">
                        {claim.employee_email}
                      </span>
                    </td>
                    <td>{claim.base_location_name ?? "—"}</td>
                    <td>{formatDay(claim.work_date)}</td>
                    <td>
                      {claim.submitted_at
                        ? localizedDateTime(claim.submitted_at, language)
                        : "—"}
                    </td>
                    <td>
                      {claim.note_present ? (
                        <ClaimNote claimId={claim.id} copy={copy} />
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      <div className="space-y-3">
                        <EvidenceViewer recordId={claim.id} />
                        {rejecting === claim.id ? (
                          <RejectionForm
                            busy={batchBusy || busyClaim === claim.id}
                            common={common}
                            copy={copy}
                            onCancel={() => {
                              setRejecting(null);
                              setReason("");
                            }}
                            onConfirm={() => void decide(claim, "reject")}
                            onReasonChange={setReason}
                            reason={reason}
                          />
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            <button
                              className="btn btn-sm btn-primary"
                              disabled={batchBusy || busyClaim === claim.id}
                              onClick={() => void decide(claim, "approve")}
                              type="button"
                            >
                              {copy.approve}
                            </button>
                            <button
                              className="btn btn-sm"
                              disabled={batchBusy || busyClaim === claim.id}
                              onClick={() => setRejecting(claim.id)}
                              type="button"
                            >
                              {copy.reject}
                            </button>
                            <button
                              aria-controls={`claim-history-${claim.id}`}
                              aria-expanded={timelineClaim === claim.id}
                              className="btn btn-sm btn-ghost"
                              onClick={() => toggleTimeline(claim.id)}
                              type="button"
                            >
                              {timelineClaim === claim.id
                                ? copy.hideHistory
                                : copy.viewHistory}
                            </button>
                          </div>
                        )}
                        <EndorsementSummary claimId={claim.id} />
                        {timelineClaim === claim.id ? (
                          <div
                            className="border-base-300 min-w-64 border-t pt-3"
                            id={`claim-history-${claim.id}`}
                          >
                            {timelineError ? (
                              <p className="text-error text-sm" role="alert">
                                {timelineError}
                              </p>
                            ) : null}
                            {timelineEvents.length ? (
                              <ol className="space-y-3">
                                {timelineEvents.map((event) => (
                                  <li className="text-sm" key={event.id}>
                                    <p className="font-medium">
                                      {auditActionLabel(
                                        event.event_type,
                                        messages.workInOffice,
                                      )}
                                    </p>
                                    <p className="text-base-content/60">
                                      {localizedDateTime(
                                        event.created_at,
                                        language,
                                      )}
                                    </p>
                                    {event.details.reason ? (
                                      <p>
                                        <span className="font-semibold">
                                          {copy.auditReason}:{" "}
                                        </span>
                                        {event.details.reason}
                                      </p>
                                    ) : null}
                                    {event.details.revision ? (
                                      <p>
                                        <span className="font-semibold">
                                          {copy.auditRevision}:{" "}
                                        </span>
                                        {event.details.revision}
                                      </p>
                                    ) : null}
                                    {event.details.from_state &&
                                    event.details.to_state ? (
                                      <p>
                                        <span className="font-semibold">
                                          {copy.auditTransition}:{" "}
                                        </span>
                                        {auditStateLabel(
                                          event.details.from_state,
                                          messages.workInOffice,
                                        )}{" "}
                                        →{" "}
                                        {auditStateLabel(
                                          event.details.to_state,
                                          messages.workInOffice,
                                        )}
                                      </p>
                                    ) : null}
                                  </li>
                                ))}
                              </ol>
                            ) : !timelineLoading && !timelineError ? (
                              <p className="text-base-content/60 text-sm">
                                {copy.historyEmpty}
                              </p>
                            ) : null}
                            {timelineLoading ? (
                              <span
                                aria-label={copy.loading}
                                className="loading loading-spinner loading-sm"
                                role="status"
                              />
                            ) : null}
                            {timelineNextPage && !timelineLoading ? (
                              <button
                                className="btn btn-sm btn-ghost mt-2"
                                onClick={() =>
                                  void loadTimeline(claim.id, timelineNextPage)
                                }
                                type="button"
                              >
                                {copy.loadOlderHistory}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : !loading && !error && role === "manager" ? (
          <div className="alert alert-info alert-soft" role="status">
            <span>
              {page > 1
                ? copy.noPageResults
                : filtered
                  ? copy.noFilterResults
                  : copy.noAssigned}
            </span>
          </div>
        ) : null}
        {!loading && role === "manager" ? (
          <QueuePagination
            copy={copy}
            hasNext={hasNext}
            onNext={() => showPage(page + 1)}
            onPrevious={() => showPage(page - 1)}
            page={page}
          />
        ) : null}
        {!loading && role === "hr_admin" && pendingAssignments.length ? (
          <div className="space-y-3">
            {pendingAssignments.map((claim) => (
              <article className="card bg-base-200 shadow-sm" key={claim.id}>
                <div className="card-body gap-4">
                  <ClaimSummary claim={claim} copy={copy} language={language} />
                  <EvidenceViewer recordId={claim.id} />
                  {assigning === claim.id ? (
                    <div className="flex flex-wrap items-end gap-3">
                      <label className="form-control min-w-56 flex-1">
                        <span className="label-text">{copy.activeManager}</span>
                        <select
                          className="select select-bordered"
                          onChange={(event) =>
                            setAssigneeId(event.target.value)
                          }
                          value={assigneeId}
                        >
                          <option value="">{copy.chooseManager}</option>
                          {assignees.map((manager) => (
                            <option key={manager.id} value={manager.id}>
                              {manager.name} ({manager.email})
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="form-control min-w-56 flex-1">
                        <span className="label-text">
                          {copy.assignmentReason}
                        </span>
                        <input
                          className="input input-bordered"
                          onChange={(event) =>
                            setAssignmentReason(event.target.value)
                          }
                          value={assignmentReason}
                        />
                      </label>
                      <button
                        className="btn btn-primary"
                        disabled={
                          !assigneeId ||
                          !assignmentReason.trim() ||
                          busyClaim === claim.id
                        }
                        onClick={() => void assign(claim)}
                        type="button"
                      >
                        {claim.review_state === "pending"
                          ? copy.reassignManager
                          : copy.assignManager}
                      </button>
                      <button
                        className="btn"
                        disabled={busyClaim === claim.id}
                        onClick={() => {
                          setAssigning(null);
                          setAssigneeId("");
                          setAssignmentReason("");
                        }}
                        type="button"
                      >
                        {common.cancel}
                      </button>
                    </div>
                  ) : assignees.length ? (
                    <button
                      className="btn btn-outline self-start"
                      onClick={() => setAssigning(claim.id)}
                      type="button"
                    >
                      {claim.review_state === "pending"
                        ? copy.reassignManager
                        : copy.assignManager}
                    </button>
                  ) : (
                    <p className="text-sm font-semibold" role="status">
                      {copy.noManagers}
                    </p>
                  )}
                </div>
              </article>
            ))}
          </div>
        ) : !loading && !error && role === "hr_admin" ? (
          <div className="alert alert-info alert-soft" role="status">
            <span>{page > 1 ? copy.noPageResults : copy.noAssignments}</span>
          </div>
        ) : null}
        {!loading && role === "hr_admin" ? (
          <QueuePagination
            copy={copy}
            hasNext={hasNext}
            onNext={() => showPage(page + 1)}
            onPrevious={() => showPage(page - 1)}
            page={page}
          />
        ) : null}
      </section>
    </AppPage>
  );
}

export default function ApprovalsPage() {
  return (
    <Suspense fallback={<div className="skeleton h-96 w-full" />}>
      <ApprovalsContent />
    </Suspense>
  );
}
