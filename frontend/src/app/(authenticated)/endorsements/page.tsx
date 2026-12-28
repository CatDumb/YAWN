"use client";

import { useCallback, useEffect, useState } from "react";

import { AppPage } from "@/features/app-shell/app-page";
import {
  answerEndorsementRequest,
  ENDORSEMENTS_EVENT,
  listEndorsementRequests,
  type EndorsementRequest,
} from "@/features/endorsements/api";
import { userFacingError } from "@/lib/errors";
import { formatMessage, languageFromDocument, messagesFor } from "@/lib/i18n";

export default function EndorsementsPage() {
  const language = languageFromDocument();
  const messages = messagesFor(language);
  const copy = messages.endorsements;
  const [requests, setRequests] = useState<EndorsementRequest[] | null>(null);
  const [nextPage, setNextPage] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const longDate = new Intl.DateTimeFormat(
    language === "vi" ? "vi-VN" : "en-US",
    { dateStyle: "full" },
  );

  const load = useCallback(
    (page: number, append = false) =>
      listEndorsementRequests(page, copy.loadFailed)
        .then((body) => {
          setRequests((current) =>
            !append || !current
              ? body.results
              : [
                  ...current,
                  ...body.results.filter(
                    (item) => !current.some((known) => known.id === item.id),
                  ),
                ],
          );
          setNextPage(body.next_page);
          return body.next_page !== null;
        })
        .catch((reason) => {
          setError(userFacingError(reason, copy.loadFailed));
          return false;
        }),
    [copy.loadFailed],
  );
  useEffect(() => void load(1), [load]);

  // An answer moves its request down the list, which shifts unread requests onto
  // pages already shown. Reading again from page 1 is what makes sure none is missed.
  async function loadMore(lastPage: number) {
    setError(null);
    setLoadingMore(true);
    for (let page = 1; page <= lastPage; page += 1) {
      if (!(await load(page, true))) break;
    }
    setLoadingMore(false);
  }

  async function answer(
    request: EndorsementRequest,
    action: "endorse" | "withdraw",
  ) {
    setError(null);
    setBusy(request.id);
    try {
      await answerEndorsementRequest(request.id, action, copy.answerFailed);
      setRequests(
        (current) =>
          current?.map((item) =>
            item.id === request.id
              ? {
                  ...item,
                  state: action === "endorse" ? "endorsed" : "withdrawn",
                }
              : item,
          ) ?? null,
      );
    } catch (reason) {
      setError(userFacingError(reason, copy.answerFailed));
      // The request may be gone or closed, so show what is true now.
      await load(1);
    } finally {
      setBusy(null);
      window.dispatchEvent(new Event(ENDORSEMENTS_EVENT));
    }
  }

  const answers = {
    requested: copy.answerRequested,
    endorsed: copy.answerEndorsed,
    withdrawn: copy.answerWithdrawn,
  };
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
        {error ? (
          <div className="alert alert-error" role="alert">
            <span>{error}</span>
            {requests ? null : (
              <button
                className="btn btn-sm"
                onClick={() => {
                  setError(null);
                  void load(1);
                }}
                type="button"
              >
                {messages.common.retry}
              </button>
            )}
          </div>
        ) : null}
        {!requests ? (
          error ? null : (
            <div
              aria-label={messages.common.loading}
              className="skeleton h-32 w-full"
              role="status"
            />
          )
        ) : requests.length ? (
          <ul className="space-y-3">
            {requests.map((request) => {
              const name = request.owner_name || copy.unnamedColleague;
              const date = longDate.format(
                new Date(`${request.work_date}T00:00:00`),
              );
              const buttonLabel = (template: string) =>
                formatMessage(template, { name, date });
              return (
                <li
                  className="card bg-base-200 shadow-sm"
                  key={request.id}
                  tabIndex={-1}
                >
                  <div className="card-body gap-3">
                    <div>
                      <h2 className="text-lg font-semibold break-words">
                        {name}
                      </h2>
                      <p>
                        {date} · {messages.workInOffice.inOffice}
                      </p>
                      <p className="text-base-content/70 text-sm" role="status">
                        {answers[request.state]}
                      </p>
                    </div>
                    {request.can_answer ? (
                      <div className="flex flex-wrap gap-2">
                        {request.state !== "endorsed" ? (
                          <button
                            aria-label={buttonLabel(copy.endorseLabel)}
                            className="btn btn-primary"
                            disabled={busy === request.id || loadingMore}
                            onClick={(event) => {
                              event.currentTarget.closest("li")?.focus();
                              void answer(request, "endorse");
                            }}
                            type="button"
                          >
                            {copy.endorse}
                          </button>
                        ) : null}
                        {request.state !== "withdrawn" ? (
                          <button
                            aria-label={buttonLabel(
                              request.state === "requested"
                                ? copy.declineLabel
                                : copy.withdrawLabel,
                            )}
                            className="btn"
                            disabled={busy === request.id || loadingMore}
                            onClick={(event) => {
                              event.currentTarget.closest("li")?.focus();
                              void answer(request, "withdraw");
                            }}
                            type="button"
                          >
                            {request.state === "requested"
                              ? copy.decline
                              : copy.withdraw}
                          </button>
                        ) : null}
                      </div>
                    ) : (
                      <p className="text-base-content/70 text-sm">
                        {copy.closed}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="alert alert-info alert-soft" role="status">
            <span>{copy.empty}</span>
          </div>
        )}
        {nextPage ? (
          <button
            className="btn"
            disabled={loadingMore || busy !== null}
            onClick={() => void loadMore(nextPage)}
            type="button"
          >
            {copy.loadMore}
          </button>
        ) : null}
      </section>
    </AppPage>
  );
}
