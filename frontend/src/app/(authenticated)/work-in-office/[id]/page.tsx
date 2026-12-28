"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import {
  deleteWorkInOffice,
  getWorkInOffice,
  getWorkInOfficeTimeline,
  type WorkInOfficeRecordDetail,
} from "@/features/work-in-office/api";
import {
  auditActionLabel,
  auditStateLabel,
} from "@/features/work-in-office/audit-labels";
import { AppPage } from "@/features/app-shell/app-page";
import { EndorsementPanel } from "@/features/endorsements/endorsement-panel";
import { userFacingError } from "@/lib/errors";
import { roleLabel } from "@/lib/labels";
import { RecordForm } from "@/features/work-in-office/record-form";
import { languageFromDocument, messagesFor } from "@/lib/i18n";

type WorkInOfficeCopy = ReturnType<typeof messagesFor>["workInOffice"];

function auditLocationLabel(
  location: string | number | null,
  copy: WorkInOfficeCopy,
) {
  if (location === "in_office") return copy.inOffice;
  if (location === "not_in_office") return copy.notInOffice;
  return copy.auditEmptyValue;
}

function auditText(value: string | number | null, copy: WorkInOfficeCopy) {
  return value === null || value === "" ? copy.auditEmptyValue : String(value);
}

export default function WorkInOfficeDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const language = languageFromDocument();
  const copy = messagesFor(language).workInOffice;
  const router = useRouter();
  const [record, setRecord] = useState<WorkInOfficeRecordDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  useEffect(() => {
    void params.then(({ id }) =>
      getWorkInOffice(id, copy.loadRecordFailed)
        .then(setRecord)
        .catch((reason) =>
          setError(userFacingError(reason, copy.loadRecordFailed)),
        ),
    );
  }, [copy.loadRecordFailed, params]);
  async function deleteDraft() {
    if (!record) return;
    try {
      await deleteWorkInOffice(
        String(record.id),
        record.version,
        copy.deleteDraftFailed,
      );
      router.replace("/work-in-office");
    } catch (reason) {
      setError(userFacingError(reason, copy.deleteDraftFailed));
    }
  }

  async function loadOlderHistory() {
    if (!record?.audit_timeline_next_page) return;
    setHistoryError(null);
    setHistoryLoading(true);
    try {
      const page = await getWorkInOfficeTimeline(
        String(record.id),
        record.audit_timeline_next_page,
        copy.historyLoadFailed,
      );
      setRecord((current) =>
        current
          ? {
              ...current,
              audit_timeline: [...current.audit_timeline, ...page.results],
              audit_timeline_next_page: page.next_page,
            }
          : current,
      );
    } catch (reason) {
      setHistoryError(userFacingError(reason, copy.historyLoadFailed));
    } finally {
      setHistoryLoading(false);
    }
  }
  return (
    <AppPage contentWidth="narrow">
      <section>
        <Link className="btn btn-ghost mb-5" href="/work-in-office">
          {copy.backToRecords}
        </Link>
        {error ? (
          <div className="alert alert-error" role="alert">
            <span>{error}</span>
          </div>
        ) : null}
        {record ? (
          <>
            <RecordForm
              onReloaded={(latest) => setRecord({ ...record, ...latest })}
              record={record}
            />
            {record.review_state === "draft" ? (
              <div className="mt-4 text-right">
                <button
                  className="btn btn-error btn-outline"
                  onClick={() => void deleteDraft()}
                  type="button"
                >
                  {copy.deleteDraft}
                </button>
              </div>
            ) : null}
            {record.location_choice === "in_office" ? (
              <EndorsementPanel recordId={record.id} />
            ) : null}
            <section className="card bg-base-200 mt-6 shadow-sm">
              <div className="card-body">
                <h2 className="card-title">{copy.recordHistory}</h2>
                <ul className="timeline timeline-vertical timeline-compact">
                  {record.audit_timeline.map((event) => (
                    <li key={event.id}>
                      <div aria-hidden="true" className="timeline-middle">
                        •
                      </div>
                      <div className="timeline-end timeline-box">
                        {auditActionLabel(event.event_type, copy)}
                        <p className="text-base-content/70 mt-1 text-sm">
                          {new Date(event.created_at).toLocaleString(
                            language === "vi" ? "vi-VN" : "en-US",
                          )}
                        </p>
                        <dl className="text-base-content/70 mt-2 grid gap-1 text-sm">
                          {event.metadata.actor_role ? (
                            <div>
                              <dt className="inline font-semibold">
                                {copy.auditActorRole}:{" "}
                              </dt>
                              <dd className="inline">
                                {roleLabel(event.metadata.actor_role)}
                              </dd>
                            </div>
                          ) : null}
                          {event.metadata.reason ? (
                            <div>
                              <dt className="inline font-semibold">
                                {copy.auditReason}:{" "}
                              </dt>
                              <dd className="inline">
                                {event.metadata.reason}
                              </dd>
                            </div>
                          ) : null}
                          {event.metadata.revision ? (
                            <div>
                              <dt className="inline font-semibold">
                                {copy.auditRevision}:{" "}
                              </dt>
                              <dd className="inline">
                                {event.metadata.revision}
                              </dd>
                            </div>
                          ) : null}
                          {event.metadata.from_state &&
                          event.metadata.to_state ? (
                            <div>
                              <dt className="inline font-semibold">
                                {copy.auditTransition}:{" "}
                              </dt>
                              <dd className="inline">
                                {auditStateLabel(
                                  event.metadata.from_state,
                                  copy,
                                )}{" "}
                                →{" "}
                                {auditStateLabel(event.metadata.to_state, copy)}
                              </dd>
                            </div>
                          ) : null}
                          {event.metadata.previous_location_choice !==
                          undefined ? (
                            <div>
                              <dt className="inline font-semibold">
                                {copy.auditPreviousLocation}:{" "}
                              </dt>
                              <dd className="inline">
                                {auditLocationLabel(
                                  event.metadata.previous_location_choice,
                                  copy,
                                )}
                              </dd>
                            </div>
                          ) : null}
                          {event.metadata.location_choice !== undefined ? (
                            <div>
                              <dt className="inline font-semibold">
                                {copy.auditCurrentLocation}:{" "}
                              </dt>
                              <dd className="inline">
                                {auditLocationLabel(
                                  event.metadata.location_choice,
                                  copy,
                                )}
                              </dd>
                            </div>
                          ) : null}
                          {event.metadata.previous_note !== undefined ? (
                            <div>
                              <dt className="inline font-semibold">
                                {copy.auditPreviousNote}:{" "}
                              </dt>
                              <dd className="inline">
                                {auditText(event.metadata.previous_note, copy)}
                              </dd>
                            </div>
                          ) : null}
                          {event.metadata.note !== undefined ? (
                            <div>
                              <dt className="inline font-semibold">
                                {copy.auditCurrentNote}:{" "}
                              </dt>
                              <dd className="inline">
                                {auditText(event.metadata.note, copy)}
                              </dd>
                            </div>
                          ) : null}
                          {event.metadata.rejection_reason ? (
                            <div>
                              <dt className="inline font-semibold">
                                {copy.auditRejectionReason}:{" "}
                              </dt>
                              <dd className="inline">
                                {event.metadata.rejection_reason}
                              </dd>
                            </div>
                          ) : null}
                          {event.metadata.previous_correction_deadline ? (
                            <div>
                              <dt className="inline font-semibold">
                                {copy.auditPreviousDeadline}:{" "}
                              </dt>
                              <dd className="inline">
                                {new Date(
                                  String(
                                    event.metadata.previous_correction_deadline,
                                  ),
                                ).toLocaleString(
                                  language === "vi" ? "vi-VN" : "en-US",
                                )}
                              </dd>
                            </div>
                          ) : null}
                        </dl>
                      </div>
                    </li>
                  ))}
                </ul>
                {historyError ? (
                  <p className="text-error text-sm" role="alert">
                    {historyError}
                  </p>
                ) : null}
                {record.audit_timeline_next_page ? (
                  <button
                    className="btn btn-sm btn-ghost self-start"
                    disabled={historyLoading}
                    onClick={() => void loadOlderHistory()}
                    type="button"
                  >
                    {historyLoading ? (
                      <span
                        aria-hidden="true"
                        className="loading loading-spinner loading-sm"
                      />
                    ) : null}
                    {copy.loadOlderHistory}
                  </button>
                ) : null}
              </div>
            </section>
          </>
        ) : !error ? (
          <span
            className="loading loading-spinner"
            aria-label={copy.loadingRecord}
          />
        ) : null}
      </section>
    </AppPage>
  );
}
