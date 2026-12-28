"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";

import { ApiError, userFacingError } from "../../lib/errors";
import {
  formatMessage,
  languageFromDocument,
  messagesFor,
} from "../../lib/i18n";
import {
  forgetUntagged,
  getRecordEndorsements,
  MAX_COLLEAGUES,
  removeEndorsement,
  tagColleagues,
  untaggedNames,
  type RecordEndorsements,
} from "./api";
import { ColleaguePicker } from "./colleague-picker";
import { EndorsementList } from "./endorsement-list";

/** The record owner's view: tag colleagues, follow their answers, take back a request. */
export function EndorsementPanel({ recordId }: { recordId: number }) {
  const messages = messagesFor(languageFromDocument());
  const copy = messages.endorsements;
  const headingId = useId();
  const queue = useRef(Promise.resolve());
  const [summary, setSummary] = useState<RecordEndorsements | null>(null);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string | null>(() => {
    const names = untaggedNames(recordId);
    return names
      ? formatMessage(copy.tagAfterSaveFailed, { names: names.join(", ") })
      : null;
  });

  const load = useCallback(
    () =>
      getRecordEndorsements(recordId, copy.loadFailed)
        .then(setSummary)
        .catch((reason) => setError(userFacingError(reason, copy.loadFailed))),
    [copy.loadFailed, recordId],
  );
  useEffect(() => void load(), [load]);

  /** Run changes one after another, so a quick second pick is neither lost nor overtaken. */
  function change(send: () => unknown, failure: string) {
    forgetUntagged();
    setError(null);
    setPending((count) => count + 1);
    queue.current = queue.current.then(async () => {
      try {
        await send();
      } catch (reason) {
        setError(
          reason instanceof ApiError && reason.status === 409
            ? copy.alreadyAnswered
            : userFacingError(reason, failure),
        );
      }
      await load();
      setPending((count) => count - 1);
    });
  }

  return (
    <section
      aria-labelledby={headingId}
      className="card bg-base-200 mt-6 shadow-sm"
      tabIndex={-1}
    >
      <div className="card-body">
        <h2 className="card-title" id={headingId}>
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
                      disabled={pending > 0}
                      onClick={(event) => {
                        event.currentTarget
                          .closest("section")
                          ?.focus({ preventScroll: true });
                        change(
                          () =>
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
                  const failure = formatMessage(copy.tagFailed, {
                    name: colleague.name,
                  });
                  change(
                    () => tagColleagues(recordId, [colleague.id], failure),
                    failure,
                  );
                }}
              />
            ) : summary.results.length >= MAX_COLLEAGUES ? (
              <p className="text-base-content/70 text-sm" role="status">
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
