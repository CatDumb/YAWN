"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, userFacingError } from "../../lib/errors";
import {
  formatMessage,
  languageFromDocument,
  messagesFor,
} from "../../lib/i18n";
import {
  getRecordEndorsements,
  MAX_COLLEAGUES,
  removeEndorsement,
  tagColleagues,
  type RecordEndorsements,
} from "./api";
import { ColleaguePicker } from "./colleague-picker";
import { EndorsementList } from "./endorsement-list";

/** The record owner's view: tag colleagues, follow their answers, take back a request. */
export function EndorsementPanel({ recordId }: { recordId: number }) {
  const messages = messagesFor(languageFromDocument());
  const copy = messages.endorsements;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [summary, setSummary] = useState<RecordEndorsements | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get("tagging") === "failed"
      ? copy.tagAfterSaveFailed
      : null,
  );

  const load = useCallback(
    () =>
      getRecordEndorsements(recordId, copy.loadFailed)
        .then(setSummary)
        .catch((reason) => setError(userFacingError(reason, copy.loadFailed))),
    [copy.loadFailed, recordId],
  );
  useEffect(() => void load(), [load]);

  async function change(request: Promise<unknown>, failure: string) {
    setError(null);
    setBusy(true);
    try {
      await request;
    } catch (reason) {
      setError(
        reason instanceof ApiError && reason.status === 409
          ? copy.alreadyAnswered
          : userFacingError(reason, failure),
      );
    }
    await load();
    setBusy(false);
  }

  return (
    <section className="card bg-base-200 mt-6 shadow-sm">
      <div className="card-body">
        <h2 className="card-title" ref={headingRef} tabIndex={-1}>
          {copy.panelTitle}
        </h2>
        <p className="text-base-content/70 text-sm">{copy.ownerIntro}</p>
        {error ? (
          <div className="alert alert-error" role="alert">
            <span>{error}</span>
            {summary ? null : (
              <button
                className="btn btn-sm"
                onClick={() => {
                  setError(null);
                  void load();
                }}
                type="button"
              >
                {messages.common.retry}
              </button>
            )}
          </div>
        ) : null}
        {summary ? (
          <>
            {summary.results.length ? (
              <EndorsementList
                action={(endorsement, name) =>
                  endorsement.can_remove ? (
                    <button
                      aria-label={formatMessage(copy.removeLabel, { name })}
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      onClick={() => {
                        headingRef.current?.focus();
                        void change(
                          removeEndorsement(
                            recordId,
                            endorsement.id,
                            copy.removeFailed,
                          ),
                          copy.removeFailed,
                        );
                      }}
                      type="button"
                    >
                      {copy.remove}
                    </button>
                  ) : null
                }
                endorsements={summary.results}
              />
            ) : (
              <p className="text-sm" role="status">
                {copy.noneTagged}
              </p>
            )}
            {summary.can_tag ? (
              <ColleaguePicker
                excludedIds={summary.results.map((item) => item.colleague_id)}
                onPick={(colleague) => {
                  if (busy) return;
                  void change(
                    tagColleagues(recordId, [colleague.id], copy.tagFailed),
                    copy.tagFailed,
                  );
                }}
              />
            ) : summary.results.length >= MAX_COLLEAGUES ? (
              <p className="text-base-content/70 text-sm">
                {copy.limitReached}
              </p>
            ) : null}
          </>
        ) : !error ? (
          <span
            aria-label={messages.common.loading}
            className="loading loading-spinner"
            role="status"
          />
        ) : null}
      </div>
    </section>
  );
}
