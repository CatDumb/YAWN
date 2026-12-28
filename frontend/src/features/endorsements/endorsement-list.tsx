import type { ReactNode } from "react";

import { languageFromDocument, messagesFor } from "../../lib/i18n";
import type { Endorsement } from "./api";

function historyLabels({ history }: Endorsement) {
  const copy = messagesFor(languageFromDocument()).endorsements;
  const endorsedAt = history.findIndex((step) => step.state === "endorsed");
  return history.map((step, index) => {
    if (step.state === "requested") return copy.stateRequested;
    if (step.state === "endorsed") return copy.stateEndorsed;
    // "Withdrawn" would claim an endorsement that never existed.
    return endorsedAt === -1 || index < endorsedAt
      ? copy.stateDeclined
      : copy.stateWithdrawn;
  });
}

/** Names, states and history for the record owner and the approving manager. */
export function EndorsementList<T extends Endorsement>({
  action,
  endorsements,
}: {
  action?: (endorsement: T, name: string) => ReactNode;
  endorsements: T[];
}) {
  const language = languageFromDocument();
  const copy = messagesFor(language).endorsements;
  const dateTime = new Intl.DateTimeFormat(
    language === "vi" ? "vi-VN" : "en-US",
    { dateStyle: "medium", timeStyle: "short" },
  );
  return (
    <ul className="space-y-3">
      {endorsements.map((endorsement) => {
        const name = endorsement.colleague_name || copy.unnamedColleague;
        const labels = historyLabels(endorsement);
        return (
          <li
            className="flex flex-wrap items-start justify-between gap-2"
            key={endorsement.id}
          >
            <div className="min-w-0">
              <p className="font-medium break-words">{name}</p>
              <p className="text-sm">{labels.at(-1)}</p>
              <details className="text-base-content/70 text-sm">
                <summary className="cursor-pointer">{copy.history}</summary>
                <ol>
                  {endorsement.history.map((step, index) => (
                    <li key={index}>
                      {labels[index]}: {dateTime.format(new Date(step.at))}
                    </li>
                  ))}
                </ol>
              </details>
            </div>
            {action?.(endorsement, name)}
          </li>
        );
      })}
    </ul>
  );
}
